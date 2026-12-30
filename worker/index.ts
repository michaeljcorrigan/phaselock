import {
  buildShareCard,
  getArchiveDateKeys,
  getDailySignals,
  getDayNumber,
  getUtcDateKey,
  isValidDateKey,
  toPublicSignal,
} from "../shared/dailyGenerator";
import {
  evaluateCapture,
  getRankTier,
  scoreStage,
  synthesizePatch,
  validatePatch,
} from "../shared/dsp";
import {
  MAX_CAPTURES,
  type RoomMode,
  type StageSubmission,
  type VerifiedStageResult,
} from "../shared/types";
import {
  createSession,
  resolveSessionRow,
  restoreSession,
  sanitizeCallsign,
} from "./auth";
import {
  ensureSchema,
  getDailyLeaderboard,
  getDailyRunForPlayer,
  getPlayerDailyHistory,
  getRecentMatches,
  recordDailyRun,
  rowToProfile,
  updatePlayerProfile,
} from "./db";
import { GameRoom } from "./gameRoom";
import { LobbyDirectory } from "./lobbyDirectory";

export { GameRoom, LobbyDirectory };

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateRoomCode(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < 4; i++) {
    code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return code;
}

function jsonError(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}

function parseJsonBody<T>(request: Request): Promise<T> {
  return request.json() as Promise<T>;
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const isHttps = url.protocol === "https:";

    try {
      // Health check
      if (path === "/api/health" && request.method === "GET") {
        const dateKey = getUtcDateKey();
        return Response.json({ ok: true, dateKey, dayNumber: getDayNumber(dateKey) });
      }

      // Live public lobbies WebSocket
      if (path === "/ws/lobbies") {
        const upgradeHeader = request.headers.get("Upgrade");
        if (upgradeHeader !== "websocket") {
          return jsonError("Expected WebSocket upgrade", 426);
        }
        const stub = env.LOBBY_DIRECTORY.getByName("global");
        return stub.fetch(request);
      }

      // Active room WebSocket
      const wsRoomMatch = path.match(/^\/ws\/room\/([A-Z0-9]{4})$/i);
      if (wsRoomMatch) {
        const upgradeHeader = request.headers.get("Upgrade");
        if (upgradeHeader !== "websocket") {
          return jsonError("Expected WebSocket upgrade", 426);
        }
        const roomCode = wsRoomMatch[1].toUpperCase();
        await ensureSchema(env.DB);
        const session = await resolveSessionRow(request, env.DB);
        if (!session) {
          return jsonError("Session required before joining room", 401);
        }
        const headers = new Headers(request.headers);
        headers.set("X-Player-Id", session.id);
        headers.set("X-Player-Callsign", session.callsign);
        const forwarded = new Request(request.url, { headers, method: request.method });
        const stub = env.GAME_ROOM.getByName(roomCode);
        return stub.fetch(forwarded);
      }

      // Ensure D1 schema exists for API routes
      if (path.startsWith("/api/")) {
        await ensureSchema(env.DB);
      }

      // Session info
      if (path === "/api/session" && request.method === "GET") {
        const row = await resolveSessionRow(request, env.DB);
        return Response.json({ player: row ? rowToProfile(row) : null });
      }

      // Create or restore session
      if (path === "/api/session" && request.method === "POST") {
        const body = await parseJsonBody<{ callsign?: string; recoveryKey?: string }>(request);
        if (body.recoveryKey && typeof body.recoveryKey === "string") {
          const restored = await restoreSession(env.DB, body.recoveryKey, isHttps);
          if (!restored) return jsonError("Invalid recovery key", 401);
          return Response.json(
            { player: restored.player, restored: true },
            { headers: { "Set-Cookie": restored.setCookieHeader } }
          );
        }
        const created = await createSession(env.DB, body.callsign, isHttps);
        return Response.json(
          { player: created.player, recoveryKey: created.recoveryKey },
          { headers: { "Set-Cookie": created.setCookieHeader } }
        );
      }

      // Update profile
      if (path === "/api/profile" && request.method === "PATCH") {
        const row = await resolveSessionRow(request, env.DB);
        if (!row) return jsonError("Not authenticated", 401);
        const body = await parseJsonBody<{
          callsign?: string;
          audioEnabled?: boolean;
          showHints?: boolean;
        }>(request);
        const callsign = body.callsign !== undefined ? sanitizeCallsign(body.callsign) : undefined;
        if (body.callsign !== undefined && (!callsign || callsign.length < 2)) {
          return jsonError("Callsign must be 2–20 characters", 400);
        }
        const updated = await updatePlayerProfile(env.DB, row.id, {
          callsign,
          audioEnabled: typeof body.audioEnabled === "boolean" ? body.audioEnabled : undefined,
          showHints: typeof body.showHints === "boolean" ? body.showHints : undefined,
        });
        return Response.json({ player: updated });
      }

      // Daily puzzle fetch (NEVER exposes target knob patches before completion!)
      if (path === "/api/daily" && request.method === "GET") {
        const archiveKeys = getArchiveDateKeys(7);
        const requested = url.searchParams.get("date") ?? archiveKeys[0];
        const dateKey = isValidDateKey(requested) && archiveKeys.includes(requested)
          ? requested
          : archiveKeys[0];
        const dayNumber = getDayNumber(dateKey);
        const targets = getDailySignals(dateKey);
        const session = await resolveSessionRow(request, env.DB);
        const existingRun = session ? await getDailyRunForPlayer(env.DB, dateKey, session.id) : null;

        return Response.json({
          dateKey,
          dayNumber,
          archiveKeys,
          signals: targets.map(toPublicSignal),
          existingRun,
          shareCard: existingRun
            ? buildShareCard(
                dateKey,
                dayNumber,
                existingRun.stages,
                existingRun.totalScore,
                existingRun.rankTier
              )
            : null,
        });
      }

      // Daily submission with authoritative server-side verification
      if (path === "/api/daily/submit" && request.method === "POST") {
        const archiveKeys = getArchiveDateKeys(7);
        const body = await parseJsonBody<{
          dateKey?: string;
          stages?: StageSubmission[];
          callsign?: string;
        }>(request);

        const dateKey = typeof body.dateKey === "string" && isValidDateKey(body.dateKey)
          ? body.dateKey
          : archiveKeys[0];
        if (!archiveKeys.includes(dateKey)) {
          return jsonError("Date is outside the 7-day active archive", 400);
        }
        if (!Array.isArray(body.stages) || body.stages.length !== 3) {
          return jsonError("Exactly 3 stage results are required", 400);
        }

        let session = await resolveSessionRow(request, env.DB);
        let setCookieHeader: string | null = null;
        let recoveryKey: string | null = null;
        if (!session) {
          const created = await createSession(env.DB, body.callsign, isHttps);
          setCookieHeader = created.setCookieHeader;
          recoveryKey = created.recoveryKey;
          session = await resolveSessionRow(
            new Request(request.url, { headers: { "X-Phaselock-Session": created.recoveryKey } }),
            env.DB
          );
        } else if (body.callsign) {
          const cleaned = sanitizeCallsign(body.callsign);
          if (cleaned.length >= 2 && cleaned !== session.callsign) {
            await updatePlayerProfile(env.DB, session.id, { callsign: cleaned });
            session = { ...session, callsign: cleaned };
          }
        }
        if (!session) return jsonError("Failed to establish session", 500);

        const targets = getDailySignals(dateKey);
        const verifiedStages: VerifiedStageResult[] = targets.map((target, idx) => {
          const sub = body.stages!.find((s) => s.stageIndex === idx) ?? body.stages![idx];
          const cleanPatch = validatePatch(sub?.patch);
          const playerSynth = synthesizePatch(cleanPatch);
          const evalRes = evaluateCapture(target.synth, playerSynth, "match");
          const capturesUsed = Math.max(
            1,
            Math.min(MAX_CAPTURES, Math.floor(Number(sub?.capturesUsed) || MAX_CAPTURES))
          );
          const usedFft = Boolean(sub?.usedFft);
          const elapsedMs = Math.max(0, Math.min(3_600_000, Math.floor(Number(sub?.elapsedMs) || 0)));
          const score = scoreStage(evalRes.matchPct, evalRes.isLocked, capturesUsed, usedFft, elapsedMs);
          return {
            stageIndex: idx,
            title: target.meta.title,
            difficulty: target.meta.difficulty,
            matchPct: evalRes.matchPct,
            isLocked: evalRes.isLocked,
            capturesUsed,
            usedFft,
            elapsedMs,
            score,
            playerPatch: cleanPatch,
            targetPatch: target.patch,
          };
        });

        const totalScore = verifiedStages.reduce((acc, s) => acc + s.score, 0);
        const locksCount = verifiedStages.filter((s) => s.isLocked).length;
        const elapsedMs = verifiedStages.reduce((acc, s) => acc + s.elapsedMs, 0);
        const rankTier = getRankTier(totalScore);
        const dayNumber = getDayNumber(dateKey);

        const result = await recordDailyRun(env.DB, {
          dateKey,
          dayNumber,
          player: session,
          totalScore,
          rankTier,
          locksCount,
          stages: verifiedStages,
          elapsedMs,
        });

        const shareCard = buildShareCard(
          dateKey,
          dayNumber,
          result.run.stages,
          result.run.totalScore,
          result.run.rankTier
        );

        const headers = new Headers();
        if (setCookieHeader) headers.set("Set-Cookie", setCookieHeader);

        return Response.json(
          {
            alreadySubmitted: result.alreadySubmitted,
            run: result.run,
            profile: result.profile,
            recoveryKey,
            shareCard,
          },
          { status: result.alreadySubmitted ? 409 : 201, headers }
        );
      }

      // Daily Leaderboard + Player History
      if (path === "/api/leaderboard" && request.method === "GET") {
        const requested = url.searchParams.get("date") ?? getUtcDateKey();
        const dateKey = isValidDateKey(requested) ? requested : getUtcDateKey();
        const session = await resolveSessionRow(request, env.DB);
        const [entries, playerHistory, recentMatches] = await Promise.all([
          getDailyLeaderboard(env.DB, dateKey, 50),
          session ? getPlayerDailyHistory(env.DB, session.id, 14) : Promise.resolve([]),
          getRecentMatches(env.DB, session?.id ?? null, 15),
        ]);
        const myEntry = session ? entries.find((e) => e.playerId === session.id) ?? null : null;
        return Response.json({
          dateKey,
          dayNumber: getDayNumber(dateKey),
          entries,
          myEntry,
          playerHistory,
          recentMatches,
        });
      }

      // Public Lobbies list
      if (path === "/api/lobbies" && request.method === "GET") {
        const stub = env.LOBBY_DIRECTORY.getByName("global");
        const lobbies = await stub.listLobbies();
        return Response.json({ lobbies });
      }

      // Create Multiplayer Room
      if (path === "/api/rooms" && request.method === "POST") {
        const body = await parseJsonBody<{
          mode?: RoomMode;
          isPublic?: boolean;
          callsign?: string;
        }>(request);

        let session = await resolveSessionRow(request, env.DB);
        let setCookieHeader: string | null = null;
        let recoveryKey: string | null = null;
        if (!session) {
          const created = await createSession(env.DB, body.callsign, isHttps);
          setCookieHeader = created.setCookieHeader;
          recoveryKey = created.recoveryKey;
          session = await resolveSessionRow(
            new Request(request.url, { headers: { "X-Phaselock-Session": created.recoveryKey } }),
            env.DB
          );
        }
        if (!session) return jsonError("Failed to create session", 500);

        const mode: RoomMode = body.mode === "jammer" ? "jammer" : "race";
        const isPublic = Boolean(body.isPublic);
        const roomCode = generateRoomCode();
        const stub = env.GAME_ROOM.getByName(roomCode);
        const state = await stub.initRoom({
          roomCode,
          mode,
          isPublic,
          hostId: session.id,
          hostCallsign: session.callsign,
        });

        console.log(
          JSON.stringify({
            component: "worker",
            event: "room_created",
            roomCode,
            mode,
            isPublic,
          })
        );

        const headers = new Headers();
        if (setCookieHeader) headers.set("Set-Cookie", setCookieHeader);

        return Response.json(
          { roomCode, state, player: rowToProfile(session), recoveryKey },
          { status: 201, headers }
        );
      }

      // Inspect room existence before joining
      const roomInfoMatch = path.match(/^\/api\/rooms\/([A-Z0-9]{4})$/i);
      if (roomInfoMatch && request.method === "GET") {
        const roomCode = roomInfoMatch[1].toUpperCase();
        const stub = env.GAME_ROOM.getByName(roomCode);
        const state = await stub.getSnapshot();
        if (!state) return jsonError("Room not found", 404);
        return Response.json({ state });
      }

      return jsonError("Not found", 404);
    } catch (err) {
      console.error(
        JSON.stringify({
          component: "worker",
          event: "unhandled_error",
          path,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      return jsonError("Internal server error", 500);
    }
  },
} satisfies ExportedHandler<Env>;
