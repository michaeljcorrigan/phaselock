import { DurableObject } from "cloudflare:workers";
import {
  generateRandomSignal,
  generateValidPatch,
  hashSeed,
  toPublicSignal,
} from "../shared/dailyGenerator";
import {
  evaluateCapture,
  invertPatchForJam,
  isValidTxSignal,
  scoreStage,
  synthesizePatch,
  validatePatch,
} from "../shared/dsp";
import {
  MAX_CAPTURES,
  type ClientRoomMessage,
  type DailySignalPublic,
  type DifficultyTier,
  type RoomMode,
  type RoomPhase,
  type RoomPlayerState,
  type RoomStateSnapshot,
  type RoundReveal,
  type ServerRoomMessage,
  type SynthPatch,
} from "../shared/types";
import { ensureSchema, recordMatchResult } from "./db";

const BOT_ID = "bot-bench-01";
const BOT_CALLSIGN = "BENCH-BOT v2";
const RACE_ROUND_MS = 60_000;
const RACE_SCRAMBLE_MS = 15_000;
const TX_BUILD_MS = 25_000;
const JAM_PHASE_MS = 45_000;
const INTERMISSION_MS = 5_000;

interface SocketMeta {
  playerId: string;
  callsign: string;
}

interface InternalRoomState {
  roomCode: string;
  mode: RoomMode;
  isPublic: boolean;
  phase: RoomPhase;
  roundIndex: number;
  totalRounds: number;
  difficulty: DifficultyTier;
  roundTitle: string;
  roundStartedAt: number | null;
  deadlineMs: number | null;
  botNextActionAt: number | null;
  scrambleTriggered: boolean;
  txPlayerId: string | null;
  jammerPlayerId: string | null;
  targetPatch: SynthPatch | null;
  targetPublic: DailySignalPublic | null;
  lastJamCaptureSamples: number[] | null;
  lastJamResidual: number[] | null;
  lastJamStats: RoomStateSnapshot["lastJamStats"];
  players: RoomPlayerState[];
  lastReveal: RoundReveal | null;
  winnerCallsign: string | null;
  matchRecorded: boolean;
  seedNonce: number;
  updatedAt: number;
}

export class GameRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          json TEXT NOT NULL
        )
      `);
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    });
  }

  private loadState(): InternalRoomState | null {
    const rows = this.ctx.storage.sql
      .exec<{ json: string }>("SELECT json FROM room_state WHERE id = 1")
      .toArray();
    if (rows.length === 0) return null;
    try {
      return JSON.parse(rows[0].json) as InternalRoomState;
    } catch {
      return null;
    }
  }

  private saveState(state: InternalRoomState): void {
    state.updatedAt = Date.now();
    this.ctx.storage.sql.exec(
      "INSERT INTO room_state (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      JSON.stringify(state)
    );
  }

  private maxPlayers(mode: RoomMode): number {
    return mode === "jammer" ? 2 : 12;
  }

  private toSnapshot(state: InternalRoomState): RoomStateSnapshot {
    return {
      roomCode: state.roomCode,
      mode: state.mode,
      isPublic: state.isPublic,
      phase: state.phase,
      roundIndex: state.roundIndex,
      totalRounds: state.totalRounds,
      difficulty: state.difficulty,
      roundTitle: state.roundTitle,
      deadlineMs: state.deadlineMs,
      scrambleTriggered: state.scrambleTriggered,
      txPlayerId: state.txPlayerId,
      jammerPlayerId: state.jammerPlayerId,
      targetPublic: state.targetPublic,
      lastJamCaptureSamples: state.lastJamCaptureSamples,
      lastJamResidual: state.lastJamResidual,
      lastJamStats: state.lastJamStats,
      players: state.players,
      lastReveal: state.lastReveal,
      winnerCallsign: state.winnerCallsign,
    };
  }

  private sendJson(ws: WebSocket, msg: ServerRoomMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore dead sockets
    }
  }

  private broadcastState(state: InternalRoomState): void {
    const snapshot = this.toSnapshot(state);
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() as SocketMeta | null;
      this.sendJson(ws, {
        type: "state",
        state: snapshot,
        youId: meta?.playerId ?? "",
      });
    }
  }

  private async syncLobbyDirectory(state: InternalRoomState): Promise<void> {
    if (!state.isPublic) return;
    try {
      const stub = this.env.LOBBY_DIRECTORY.getByName("global");
      const status =
        state.phase === "lobby"
          ? "lobby"
          : state.phase === "finished"
          ? "finished"
          : "playing";
      const host = state.players.find((p) => p.isHost) ?? state.players[0];
      const humanCount = state.players.filter((p) => !p.isBot && p.connected).length;
      if (humanCount === 0 || status === "finished") {
        await stub.removeLobby(state.roomCode);
      } else {
        await stub.upsertLobby({
          roomCode: state.roomCode,
          mode: state.mode,
          hostCallsign: host?.callsign ?? "HOST",
          playerCount: state.players.length,
          maxPlayers: this.maxPlayers(state.mode),
          status,
        });
      }
    } catch (err) {
      console.error(JSON.stringify({ component: "GameRoom", event: "lobby_sync_failed", error: String(err) }));
    }
  }

  private async scheduleNextAlarm(state: InternalRoomState): Promise<void> {
    const candidates: number[] = [];
    const now = Date.now();
    if (state.deadlineMs !== null && state.deadlineMs > now - 100) {
      candidates.push(Math.max(now + 50, state.deadlineMs));
    }
    if (state.botNextActionAt !== null && state.botNextActionAt > now - 100) {
      candidates.push(Math.max(now + 50, state.botNextActionAt));
    }
    if (candidates.length > 0) {
      await this.ctx.storage.setAlarm(Math.min(...candidates));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  private resetPlayerRoundCounters(state: InternalRoomState): void {
    for (const p of state.players) {
      p.roundScore = 0;
      p.capturesUsed = 0;
      p.bestPct = 0;
      p.lastPct = 0;
      p.lastDb = 0;
      p.locked = false;
    }
  }

  private startRaceRound(state: InternalRoomState, roundIndex: number): void {
    const tiers: DifficultyTier[] = ["warmup", "harmonic", "blackbox"];
    const difficulty = tiers[roundIndex % tiers.length];
    const seed = hashSeed(`phaselock:race:${state.roomCode}:${state.seedNonce}:${roundIndex}`);
    const generated = generateRandomSignal(difficulty, seed);
    const now = Date.now();

    state.phase = "race_active";
    state.roundIndex = roundIndex;
    state.totalRounds = 3;
    state.difficulty = difficulty;
    state.roundTitle = `R${roundIndex + 1}/3 · ${generated.meta.title}`;
    state.roundStartedAt = now;
    state.deadlineMs = now + RACE_ROUND_MS;
    state.scrambleTriggered = false;
    state.txPlayerId = null;
    state.jammerPlayerId = null;
    state.targetPatch = generated.patch;
    state.targetPublic = {
      ...toPublicSignal(generated),
      meta: {
        ...generated.meta,
        index: roundIndex,
        title: state.roundTitle,
      },
    };
    state.lastJamCaptureSamples = null;
    state.lastJamResidual = null;
    state.lastJamStats = null;
    state.lastReveal = null;
    this.resetPlayerRoundCounters(state);

    const hasBot = state.players.some((p) => p.isBot);
    state.botNextActionAt = hasBot ? now + 6500 : null;
  }

  private startJammerRound(state: InternalRoomState, roundIndex: number): void {
    const ordered = state.players.slice(0, 2);
    const tx = ordered[roundIndex % 2];
    const jammer = ordered[(roundIndex + 1) % 2];
    const difficulty: DifficultyTier = roundIndex < 2 ? "harmonic" : "blackbox";
    const now = Date.now();

    state.phase = "tx_build";
    state.roundIndex = roundIndex;
    state.totalRounds = 4;
    state.difficulty = difficulty;
    state.roundTitle = `R${roundIndex + 1}/4 · TX vs JAMMER`;
    state.roundStartedAt = now;
    state.deadlineMs = now + TX_BUILD_MS;
    state.scrambleTriggered = false;
    state.txPlayerId = tx.id;
    state.jammerPlayerId = jammer.id;
    state.targetPatch = null;
    state.targetPublic = null;
    state.lastJamCaptureSamples = null;
    state.lastJamResidual = null;
    state.lastJamStats = null;
    state.lastReveal = null;
    this.resetPlayerRoundCounters(state);

    state.botNextActionAt = tx.isBot ? now + 2200 : null;
  }

  private enterJamPhase(state: InternalRoomState, patch: SynthPatch): void {
    const valid = validatePatch(patch);
    const synth = synthesizePatch(valid);
    const now = Date.now();

    state.phase = "jam_phase";
    state.targetPatch = valid;
    state.targetPublic = {
      meta: {
        index: state.roundIndex,
        id: `${state.roomCode}-R${state.roundIndex + 1}`,
        title: `R${state.roundIndex + 1}/4 · ACTIVE JAM`,
        difficulty: state.difficulty,
        subtitle: "Cancel CH1 to 0V using CH1 + CH2 ≈ 0 (remember INV ±1!)",
        hintTags: ["180° CANCEL", "CH1 + CH2 → 0V"],
      },
      samples: synth.samples,
      spectrum: synth.spectrum,
      fftRe: synth.fftRe,
      fftIm: synth.fftIm,
      rms: synth.rms,
      vpp: synth.vpp,
      dcMean: synth.dcMean,
    };
    state.roundStartedAt = now;
    state.deadlineMs = now + JAM_PHASE_MS;
    state.botNextActionAt = state.jammerPlayerId === BOT_ID ? now + 6000 : null;
  }

  private finishRoundToIntermission(state: InternalRoomState, note: string): void {
    const now = Date.now();
    if (state.mode === "jammer" && state.targetPatch) {
      const tx = state.players.find((p) => p.id === state.txPlayerId);
      const jammer = state.players.find((p) => p.id === state.jammerPlayerId);
      const bestAtt = jammer?.bestPct ?? 0;
      const bestDb = jammer?.lastDb ?? 0;
      const jamCaps = jammer?.capturesUsed ?? 0;
      const jammerPts = jammer
        ? Math.round(bestAtt * 7) + (jammer.locked ? Math.max(20, 250 - (jamCaps - 1) * 50) : 0)
        : 0;
      const txPts = Math.round((100 - bestAtt) * 6) + jamCaps * 60;

      if (jammer) {
        jammer.roundScore = jammerPts;
        jammer.totalScore += jammerPts;
      }
      if (tx) {
        tx.roundScore = txPts;
        tx.totalScore += txPts;
      }

      state.lastReveal = {
        roundIndex: state.roundIndex,
        mode: "jammer",
        targetPatch: state.targetPatch,
        optimalJamPatch: invertPatchForJam(state.targetPatch),
        txPlayerId: tx?.id,
        jammerPlayerId: jammer?.id,
        bestAttenuationPct: bestAtt,
        bestAttenuationDb: bestDb,
        jammerPoints: jammerPts,
        txPoints: txPts,
        note,
      };
    } else if (state.targetPatch) {
      state.lastReveal = {
        roundIndex: state.roundIndex,
        mode: "race",
        targetPatch: state.targetPatch,
        note,
      };
    }

    state.phase = "intermission";
    state.deadlineMs = now + INTERMISSION_MS;
    state.botNextActionAt = null;
  }

  private async finishMatch(state: InternalRoomState): Promise<void> {
    const sorted = [...state.players].sort((a, b) => b.totalScore - a.totalScore || b.locks - a.locks);
    state.phase = "finished";
    state.deadlineMs = null;
    state.botNextActionAt = null;
    state.winnerCallsign = sorted[0]?.callsign ?? null;

    if (!state.matchRecorded) {
      state.matchRecorded = true;
      try {
        await ensureSchema(this.env.DB);
        await recordMatchResult(this.env.DB, {
          roomCode: state.roomCode,
          mode: state.mode,
          isPublic: state.isPublic,
          standings: sorted.map((p) => ({
            playerId: p.id,
            callsign: p.callsign,
            score: p.totalScore,
            locks: p.locks,
            isBot: p.isBot,
          })),
        });
      } catch (err) {
        console.error(JSON.stringify({ component: "GameRoom", event: "record_match_failed", error: String(err) }));
      }
    }

    this.saveState(state);
    this.broadcastState(state);
    await this.syncLobbyDirectory(state);
    await this.scheduleNextAlarm(state);
  }

  private makeBotAttemptPatch(target: SynthPatch, step: number, isJam: boolean): SynthPatch {
    const exact = isJam ? invertPatchForJam(target) : { ...target, oscA: { ...target.oscA }, oscB: { ...target.oscB } };
    if (step >= 5) return exact;

    const p: SynthPatch = {
      oscA: { ...exact.oscA },
      oscB: { ...exact.oscB },
      stage: exact.stage,
      stageParam: exact.stageParam,
      invert: exact.invert,
      dcOffset: exact.dcOffset,
    };

    if (step === 1) {
      p.oscB.enabled = false;
      p.stage = "bypass";
      p.dcOffset = 0;
      p.oscA.phase = (p.oscA.phase + 90) % 360;
    } else if (step === 2) {
      p.oscB.enabled = false;
      p.oscA.phase = (p.oscA.phase + 45) % 360;
      p.dcOffset = 0;
    } else if (step === 3) {
      p.stage = exact.stage;
      p.dcOffset = 0;
      if (p.oscB.enabled) {
        p.oscB.phase = (p.oscB.phase + 90) % 360;
      }
    } else if (step === 4) {
      if (p.oscA.amp >= 0.5) p.oscA.amp = Math.max(0.25, p.oscA.amp - 0.25);
    }
    return validatePatch(p);
  }

  private applyCapture(
    state: InternalRoomState,
    player: RoomPlayerState,
    rawPatch: SynthPatch,
    usedFft: boolean
  ): {
    patch: SynthPatch;
    playerSynth: ReturnType<typeof synthesizePatch>;
    evalRes: ReturnType<typeof evaluateCapture>;
    roundEnded: boolean;
  } | null {
    if (!state.targetPublic || !state.targetPatch) return null;
    if (player.locked || player.capturesUsed >= MAX_CAPTURES) return null;

    const mode = state.mode === "jammer" ? "jam" : "match";
    const patch = validatePatch(rawPatch);
    const playerSynth = synthesizePatch(patch);
    const evalRes = evaluateCapture(state.targetPublic, playerSynth, mode);

    player.capturesUsed += 1;
    player.lastPct = evalRes.matchPct;
    player.lastDb = evalRes.attenuationDb;
    if (evalRes.matchPct > player.bestPct) {
      player.bestPct = evalRes.matchPct;
    }

    let roundEnded = false;
    const now = Date.now();

    if (mode === "jam") {
      state.lastJamCaptureSamples = playerSynth.samples;
      state.lastJamResidual = evalRes.residual;
      state.lastJamStats = {
        matchPct: evalRes.matchPct,
        attenuationDb: evalRes.attenuationDb,
        dcDelta: evalRes.dcDelta,
        capturesUsed: player.capturesUsed,
        vppPlayer: evalRes.vppPlayer,
      };
      if (evalRes.isLocked) {
        player.locked = true;
        player.locks += 1;
        roundEnded = true;
        this.finishRoundToIntermission(
          state,
          `${player.callsign} jammed the channel to ${evalRes.attenuationDb.toFixed(1)} dB!`
        );
      } else if (player.capturesUsed >= MAX_CAPTURES) {
        roundEnded = true;
        this.finishRoundToIntermission(
          state,
          `${player.callsign} ran out of captures — TX survived!`
        );
      }
    } else {
      const elapsed = state.roundStartedAt ? now - state.roundStartedAt : 0;
      const candidateScore = scoreStage(
        evalRes.matchPct,
        evalRes.isLocked,
        player.capturesUsed,
        usedFft,
        elapsed
      );
      if (candidateScore > player.roundScore) {
        player.totalScore += candidateScore - player.roundScore;
        player.roundScore = candidateScore;
      }
      if (evalRes.isLocked) {
        player.locked = true;
        player.locks += 1;
        if (!state.scrambleTriggered && state.deadlineMs !== null) {
          state.scrambleTriggered = true;
          state.deadlineMs = Math.min(state.deadlineMs, now + RACE_SCRAMBLE_MS);
        }
      }
      const allDone = state.players.every((p) => p.locked || p.capturesUsed >= MAX_CAPTURES);
      if (allDone) {
        roundEnded = true;
        const firstLocker = state.players.find((p) => p.locked);
        this.finishRoundToIntermission(
          state,
          firstLocker
            ? `All benches locked or capped! Best signal from ${firstLocker.callsign}.`
            : "Round complete — inspect the schematic!"
        );
      }
    }

    return { patch, playerSynth, evalRes, roundEnded };
  }

  /** RPC called from worker/index.ts when creating a room */
  async initRoom(params: {
    roomCode: string;
    mode: RoomMode;
    isPublic: boolean;
    hostId: string;
    hostCallsign: string;
  }): Promise<RoomStateSnapshot> {
    const existing = this.loadState();
    if (existing) return this.toSnapshot(existing);

    const state: InternalRoomState = {
      roomCode: params.roomCode,
      mode: params.mode,
      isPublic: params.isPublic,
      phase: "lobby",
      roundIndex: 0,
      totalRounds: params.mode === "jammer" ? 4 : 3,
      difficulty: "warmup",
      roundTitle: "STAGING BENCH",
      roundStartedAt: null,
      deadlineMs: null,
      botNextActionAt: null,
      scrambleTriggered: false,
      txPlayerId: null,
      jammerPlayerId: null,
      targetPatch: null,
      targetPublic: null,
      lastJamCaptureSamples: null,
      lastJamResidual: null,
      lastJamStats: null,
      players: [
        {
          id: params.hostId,
          callsign: params.hostCallsign,
          isHost: true,
          isBot: false,
          connected: false,
          ready: true,
          totalScore: 0,
          roundScore: 0,
          locks: 0,
          capturesUsed: 0,
          bestPct: 0,
          lastPct: 0,
          lastDb: 0,
          locked: false,
        },
      ],
      lastReveal: null,
      winnerCallsign: null,
      matchRecorded: false,
      seedNonce: Math.floor(Math.random() * 1_000_000),
      updatedAt: Date.now(),
    };

    this.saveState(state);
    await this.syncLobbyDirectory(state);
    return this.toSnapshot(state);
  }

  async getSnapshot(): Promise<RoomStateSnapshot | null> {
    const state = this.loadState();
    return state ? this.toSnapshot(state) : null;
  }

  async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get("Upgrade");
    if (upgradeHeader !== "websocket") {
      const state = this.loadState();
      if (!state) return Response.json({ error: "Room not found" }, { status: 404 });
      return Response.json({ state: this.toSnapshot(state) });
    }

    const state = this.loadState();
    if (!state) {
      return Response.json({ error: "Room not found" }, { status: 404 });
    }

    const playerId = request.headers.get("X-Player-Id") ?? "";
    const callsign = request.headers.get("X-Player-Callsign") ?? "ENGINEER";
    if (!playerId) {
      return Response.json({ error: "Missing player identity" }, { status: 401 });
    }

    let player = state.players.find((p) => p.id === playerId);
    if (!player) {
      if (state.players.length >= this.maxPlayers(state.mode)) {
        return Response.json({ error: "Room is full" }, { status: 409 });
      }
      if (state.phase !== "lobby") {
        return Response.json({ error: "Match already in progress" }, { status: 409 });
      }
      player = {
        id: playerId,
        callsign,
        isHost: false,
        isBot: false,
        connected: true,
        ready: true,
        totalScore: 0,
        roundScore: 0,
        locks: 0,
        capturesUsed: 0,
        bestPct: 0,
        lastPct: 0,
        lastDb: 0,
        locked: false,
      };
      state.players.push(player);
    } else {
      player.connected = true;
      player.callsign = callsign;
    }

    // Close any prior socket for this same player cleanly
    for (const oldWs of this.ctx.getWebSockets(playerId)) {
      try {
        oldWs.close(1000, "replaced");
      } catch {
        // ignore
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [playerId]);
    server.serializeAttachment({ playerId, callsign } satisfies SocketMeta);

    this.saveState(state);
    this.broadcastState(state);
    await this.syncLobbyDirectory(state);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    if (typeof rawMessage !== "string") return;
    const meta = ws.deserializeAttachment() as SocketMeta | null;
    if (!meta?.playerId) return;

    const state = this.loadState();
    if (!state) return;
    const player = state.players.find((p) => p.id === meta.playerId);
    if (!player) return;

    let msg: ClientRoomMessage;
    try {
      msg = JSON.parse(rawMessage) as ClientRoomMessage;
    } catch {
      this.sendJson(ws, { type: "error", message: "Invalid message format" });
      return;
    }

    switch (msg.type) {
      case "toggle_ready":
        if (state.phase === "lobby") {
          player.ready = msg.ready ?? !player.ready;
          this.saveState(state);
          this.broadcastState(state);
        }
        return;

      case "add_bot":
        if (state.phase !== "lobby" || !player.isHost) return;
        if (state.players.some((p) => p.isBot)) return;
        if (state.players.length >= this.maxPlayers(state.mode)) {
          this.sendJson(ws, { type: "error", message: "Room is already full." });
          return;
        }
        state.players.push({
          id: BOT_ID,
          callsign: BOT_CALLSIGN,
          isHost: false,
          isBot: true,
          connected: true,
          ready: true,
          totalScore: 0,
          roundScore: 0,
          locks: 0,
          capturesUsed: 0,
          bestPct: 0,
          lastPct: 0,
          lastDb: 0,
          locked: false,
        });
        this.saveState(state);
        this.broadcastState(state);
        await this.syncLobbyDirectory(state);
        return;

      case "remove_bot":
        if (state.phase !== "lobby" || !player.isHost) return;
        state.players = state.players.filter((p) => !p.isBot);
        this.saveState(state);
        this.broadcastState(state);
        await this.syncLobbyDirectory(state);
        return;

      case "start_match":
        if (state.phase !== "lobby" || !player.isHost) return;
        if (state.mode === "jammer" && state.players.length < 2) {
          this.sendJson(ws, { type: "error", message: "Need 2 players (or add the Test Bench Bot) for TX vs Jammer." });
          return;
        }
        for (const p of state.players) {
          p.totalScore = 0;
          p.locks = 0;
        }
        state.matchRecorded = false;
        state.winnerCallsign = null;
        if (state.mode === "jammer") {
          this.startJammerRound(state, 0);
        } else {
          this.startRaceRound(state, 0);
        }
        this.saveState(state);
        this.broadcastState(state);
        await this.syncLobbyDirectory(state);
        await this.scheduleNextAlarm(state);
        return;

      case "tx_lock": {
        if (state.phase !== "tx_build" || state.txPlayerId !== player.id) return;
        const clean = validatePatch(msg.patch);
        const synth = synthesizePatch(clean);
        const check = isValidTxSignal(synth);
        if (!check.valid) {
          this.sendJson(ws, { type: "error", message: check.reason ?? "Invalid TX waveform." });
          return;
        }
        this.sendJson(ws, { type: "tx_accepted", patch: clean, synth });
        this.enterJamPhase(state, clean);
        this.saveState(state);
        this.broadcastState(state);
        await this.scheduleNextAlarm(state);
        return;
      }

      case "submit_capture": {
        if (state.phase === "jam_phase" && state.jammerPlayerId !== player.id) {
          this.sendJson(ws, { type: "error", message: "Only the active Jammer can capture now." });
          return;
        }
        if (state.phase !== "race_active" && state.phase !== "jam_phase") return;
        const result = this.applyCapture(state, player, msg.patch, Boolean(msg.usedFft));
        if (!result) return;

        this.saveState(state);
        this.sendJson(ws, {
          type: "capture_result",
          patch: result.patch,
          playerSynth: result.playerSynth,
          eval: result.evalRes,
          capturesUsed: player.capturesUsed,
          roundScore: player.roundScore,
        });
        this.broadcastState(state);
        await this.scheduleNextAlarm(state);
        return;
      }

      case "rematch":
        if (state.phase !== "finished") return;
        state.phase = "lobby";
        state.roundIndex = 0;
        state.deadlineMs = null;
        state.botNextActionAt = null;
        state.targetPatch = null;
        state.targetPublic = null;
        state.lastReveal = null;
        state.lastJamCaptureSamples = null;
        state.lastJamResidual = null;
        state.lastJamStats = null;
        state.winnerCallsign = null;
        state.seedNonce += 1;
        state.matchRecorded = false;
        for (const p of state.players) {
          p.totalScore = 0;
          p.roundScore = 0;
          p.locks = 0;
          p.capturesUsed = 0;
          p.bestPct = 0;
          p.lastPct = 0;
          p.lastDb = 0;
          p.locked = false;
          p.ready = true;
        }
        this.saveState(state);
        this.broadcastState(state);
        await this.syncLobbyDirectory(state);
        await this.scheduleNextAlarm(state);
        return;

      case "leave_room":
        ws.close(1000, "left");
        return;
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    const meta = ws.deserializeAttachment() as SocketMeta | null;
    try {
      ws.close(code, "closed");
    } catch {
      // ignore
    }
    if (!meta?.playerId) return;

    const state = this.loadState();
    if (!state) return;
    const activeSockets = this.ctx.getWebSockets(meta.playerId).filter((s) => s !== ws);
    if (activeSockets.length > 0) return;

    const p = state.players.find((pl) => pl.id === meta.playerId);
    if (p) {
      if (state.phase === "lobby" && !p.isHost) {
        state.players = state.players.filter((pl) => pl.id !== meta.playerId);
      } else {
        p.connected = false;
      }
      this.saveState(state);
      this.broadcastState(state);
      await this.syncLobbyDirectory(state);
    }
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error(JSON.stringify({ component: "GameRoom", event: "ws_error", error: String(error) }));
    try {
      ws.close(1011, "error");
    } catch {
      // ignore
    }
  }

  async alarm(): Promise<void> {
    const state = this.loadState();
    if (!state) return;
    const now = Date.now();
    let changed = false;

    // 1. Bot action handler
    if (state.botNextActionAt !== null && now >= state.botNextActionAt) {
      const bot = state.players.find((p) => p.isBot);
      if (!bot) {
        state.botNextActionAt = null;
      } else if (state.phase === "tx_build" && state.txPlayerId === BOT_ID) {
        const autoPatch = generateValidPatch(state.difficulty, hashSeed(`bot-tx:${state.roomCode}:${state.seedNonce}:${state.roundIndex}`));
        this.enterJamPhase(state, autoPatch);
        changed = true;
      } else if (state.phase === "jam_phase" && state.jammerPlayerId === BOT_ID && state.targetPatch) {
        const step = bot.capturesUsed + 1;
        const patch = this.makeBotAttemptPatch(state.targetPatch, step, true);
        const res = this.applyCapture(state, bot, patch, false);
        changed = true;
        if (!res?.roundEnded && !bot.locked && bot.capturesUsed < MAX_CAPTURES) {
          state.botNextActionAt = now + 7500;
        } else {
          state.botNextActionAt = null;
        }
      } else if (state.phase === "race_active" && state.targetPatch) {
        const step = bot.capturesUsed + 1;
        const patch = this.makeBotAttemptPatch(state.targetPatch, step, false);
        const res = this.applyCapture(state, bot, patch, false);
        changed = true;
        if (!res?.roundEnded && !bot.locked && bot.capturesUsed < MAX_CAPTURES) {
          state.botNextActionAt = now + 7000;
        } else {
          state.botNextActionAt = null;
        }
      } else {
        state.botNextActionAt = null;
      }
    }

    // 2. Round/phase deadline handler
    if (state.deadlineMs !== null && now >= state.deadlineMs) {
      changed = true;
      if (state.phase === "tx_build") {
        const autoPatch = generateValidPatch(
          state.difficulty,
          hashSeed(`tx-timeout:${state.roomCode}:${state.seedNonce}:${state.roundIndex}`)
        );
        this.enterJamPhase(state, autoPatch);
      } else if (state.phase === "jam_phase") {
        this.finishRoundToIntermission(state, "Time expired — TX waveform held the line!");
      } else if (state.phase === "race_active") {
        const leader = [...state.players].sort((a, b) => b.roundScore - a.roundScore)[0];
        this.finishRoundToIntermission(
          state,
          leader ? `Round time! ${leader.callsign} leads with ${leader.roundScore} pts.` : "Round time!"
        );
      } else if (state.phase === "intermission") {
        const nextIdx = state.roundIndex + 1;
        if (nextIdx >= state.totalRounds) {
          await this.finishMatch(state);
          return;
        }
        if (state.mode === "jammer") {
          this.startJammerRound(state, nextIdx);
        } else {
          this.startRaceRound(state, nextIdx);
        }
      }
    }

    if (changed) {
      this.saveState(state);
      this.broadcastState(state);
      await this.syncLobbyDirectory(state);
    }
    await this.scheduleNextAlarm(state);
  }
}
