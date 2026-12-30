import { useEffect, useMemo, useRef, useState } from "react";
import {
  createDefaultPatch,
  formatPatchSummary,
  isValidTxSignal,
  synthesizePatch,
} from "../../shared/dsp";
import {
  MAX_CAPTURES,
  type CaptureEval,
  type ClientRoomMessage,
  type PlayerProfile,
  type RoomStateSnapshot,
  type ServerRoomMessage,
  type SynthPatch,
  type SynthResult,
} from "../../shared/types";
import { benchAudio } from "../engine/audioSynth";
import { buildWsUrl, createOrRestoreSession } from "../lib/api";
import { OscilloscopeView, type CapturePipState } from "./OscilloscopeView";
import { SignalChainRack } from "./SignalChainRack";

interface LiveRoomProps {
  roomCode: string;
  player: PlayerProfile | null;
  onPlayerUpdate: (profile: PlayerProfile) => void;
  onLeave: () => void;
}

export function LiveRoom({ roomCode, player, onPlayerUpdate, onLeave }: LiveRoomProps) {
  const wsRef = useRef<WebSocket | null>(null);
  const [roomState, setRoomState] = useState<RoomStateSnapshot | null>(null);
  const [youId, setYouId] = useState<string>(player?.id ?? "");
  const [connStatus, setConnStatus] = useState<"connecting" | "open" | "error">("connecting");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const [patch, setPatch] = useState<SynthPatch>(() => createDefaultPatch());
  const [lastCaptureSynth, setLastCaptureSynth] = useState<SynthResult | null>(null);
  const [lastEval, setLastEval] = useState<CaptureEval | null>(null);
  const [pips, setPips] = useState<CapturePipState[]>(() =>
    Array.from({ length: MAX_CAPTURES }, () => ({ status: "empty" }))
  );
  const [viewMode, setViewMode] = useState<"time" | "fft">("time");
  const [showResidual, setShowResidual] = useState(true);
  const [usedFft, setUsedFft] = useState(false);
  const [sweepNonce, setSweepNonce] = useState(0);
  const [timeLeftSec, setTimeLeftSec] = useState<number | null>(null);
  const lastRoundKeyRef = useRef<string>("");

  // Ensure session exists before opening WS
  useEffect(() => {
    let cancelled = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const connect = async () => {
      setConnStatus("connecting");
      setErrorMsg(null);
      try {
        if (!player) {
          const created = await createOrRestoreSession({});
          if (cancelled) return;
          onPlayerUpdate(created.player);
          setYouId(created.player.id);
        }

        const ws = new WebSocket(buildWsUrl(`/ws/room/${roomCode}`));
        wsRef.current = ws;

        ws.addEventListener("open", () => {
          if (cancelled) return;
          setConnStatus("open");
          pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.send("ping");
          }, 25000);
        });

        ws.addEventListener("message", (ev) => {
          const raw = String(ev.data);
          if (raw === "pong") return;
          let msg: ServerRoomMessage;
          try {
            msg = JSON.parse(raw) as ServerRoomMessage;
          } catch {
            return;
          }
          if (msg.type === "error") {
            setErrorMsg(msg.message);
            return;
          }
          if (msg.type === "state") {
            setRoomState(msg.state);
            setYouId(msg.youId);
            setErrorMsg(null);
            const roundKey = `${msg.state.roundIndex}:${msg.state.phase}`;
            if (roundKey !== lastRoundKeyRef.current) {
              lastRoundKeyRef.current = roundKey;
              if (msg.state.phase === "race_active" || msg.state.phase === "tx_build" || msg.state.phase === "jam_phase") {
                setLastCaptureSynth(null);
                setLastEval(null);
                setViewMode("time");
                setUsedFft(false);
                setPips(Array.from({ length: MAX_CAPTURES }, () => ({ status: "empty" })));
                if (msg.state.phase === "tx_build") {
                  setPatch(createDefaultPatch());
                }
              }
            }
          } else if (msg.type === "capture_result") {
            setLastCaptureSynth(msg.playerSynth);
            setLastEval(msg.eval);
            setSweepNonce((n) => n + 1);
            if (msg.eval.isLocked) benchAudio.playLockChime();
            setPips((prev) => {
              const next = [...prev];
              const idx = Math.max(0, Math.min(MAX_CAPTURES - 1, msg.capturesUsed - 1));
              next[idx] = {
                status: msg.eval.isLocked ? "lock" : msg.eval.matchPct >= 75 ? "close" : "miss",
                pct: msg.eval.matchPct,
              };
              return next;
            });
          } else if (msg.type === "tx_accepted") {
            benchAudio.playSwitchClick();
          }
        });

        ws.addEventListener("close", () => {
          if (pingTimer) clearInterval(pingTimer);
        });

        ws.addEventListener("error", () => {
          if (!cancelled) {
            setConnStatus("error");
            setErrorMsg("Unable to connect to room. Check the 4-letter code.");
          }
        });
      } catch (err) {
        if (!cancelled) {
          setConnStatus("error");
          setErrorMsg(err instanceof Error ? err.message : "Failed to join room");
        }
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (pingTimer) clearInterval(pingTimer);
      wsRef.current?.close(1000, "unmount");
    };
  }, [roomCode, player, onPlayerUpdate]);

  // Countdown tick
  useEffect(() => {
    const deadline = roomState?.deadlineMs ?? null;
    if (!deadline) {
      setTimeLeftSec(null);
      return;
    }
    const tick = () => setTimeLeftSec(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [roomState?.deadlineMs]);

  const sendMsg = (msg: ClientRoomMessage) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  };

  const me = roomState?.players.find((p) => p.id === youId) ?? null;
  const isHost = Boolean(me?.isHost);
  const hasBot = Boolean(roomState?.players.some((p) => p.isBot));
  const isTxPlayer = roomState?.phase === "tx_build" && roomState.txPlayerId === youId;
  const isTxSpectatingJam = roomState?.phase === "jam_phase" && roomState.txPlayerId === youId;
  const isJammer = roomState?.phase === "jam_phase" && roomState.jammerPlayerId === youId;

  const txLiveSynth = useMemo(() => synthesizePatch(patch), [patch]);
  const txValidity = useMemo(() => isValidTxSignal(txLiveSynth), [txLiveSynth]);

  const handleCopyInvite = async () => {
    const link = `${window.location.origin}/?room=${roomCode}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      setCopiedInvite(false);
    }
  };

  const sortedPlayers = useMemo(() => {
    if (!roomState) return [];
    return [...roomState.players].sort((a, b) => b.totalScore - a.totalScore || b.bestPct - a.bestPct);
  }, [roomState]);

  if (!roomState) {
    return (
      <div className="panel-card">
        <h2>{connStatus === "error" ? "Room Connection Error" : `Connecting to Room ${roomCode}…`}</h2>
        {errorMsg && (
          <div className="inline-notice err" role="alert">
            {errorMsg}
          </div>
        )}
        <div>
          <button type="button" className="instrument-btn" onClick={onLeave}>
            ← BACK TO LOBBIES
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bench-stack">
      {/* Room Header Strip */}
      <div className="bench-strip">
        <div className="form-row">
          <span className="room-code-display" aria-label={`Room code ${roomState.roomCode}`}>
            {roomState.roomCode}
          </span>
          <div>
            <div className="mono" style={{ fontWeight: 700, fontSize: "0.85rem" }}>
              {roomState.roundTitle}
            </div>
            <div className="mono" style={{ fontSize: "0.72rem", color: "var(--text-engraved)" }}>
              {roomState.mode === "jammer" ? "1v1 TX vs. JAMMER" : "SIGNAL LOCK RACE"} ·{" "}
              {roomState.isPublic ? "PUBLIC" : "PRIVATE"}
            </div>
          </div>
        </div>

        <div className="form-row">
          {timeLeftSec !== null && (
            <span className={`badge ${timeLeftSec <= 10 || roomState.scrambleTriggered ? "amber" : "cyan"}`}>
              {roomState.scrambleTriggered ? `SCRAMBLE ${timeLeftSec}s` : `T−${timeLeftSec}s`}
            </span>
          )}
          <button type="button" className="instrument-btn" onClick={() => void handleCopyInvite()}>
            {copiedInvite ? "LINK COPIED!" : "COPY INVITE"}
          </button>
          <button
            type="button"
            className="instrument-btn"
            onClick={() => {
              sendMsg({ type: "leave_room" });
              onLeave();
            }}
          >
            LEAVE
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="inline-notice err" role="alert">
          {errorMsg}
        </div>
      )}

      {/* LOBBY PHASE */}
      {roomState.phase === "lobby" && (
        <div className="panel-grid">
          <section className="panel-card">
            <h2>Connected Engineers ({roomState.players.length})</h2>
            <ul className="roster-list">
              {roomState.players.map((p) => (
                <li key={p.id} className="roster-item">
                  <span className="mono" style={{ fontWeight: 700 }}>
                    {p.callsign} {p.id === youId ? "(YOU)" : ""}
                  </span>
                  <div className="form-row">
                    {p.isHost && <span className="badge amber">HOST</span>}
                    {p.isBot && <span className="badge cyan">BOT</span>}
                  </div>
                  <span className={`badge ${p.ready ? "green" : ""}`}>{p.ready ? "READY" : "WAIT"}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel-card">
            <h2>Launch Controls</h2>
            <p>
              {roomState.mode === "jammer"
                ? "4 alternating rounds: craft a legal waveform (25s), then your rival tries to flatten it to 0V in 5 captures."
                : "3 escalating rounds (Warm-Up → Harmonic → Black Box). First lock triggers a 15-second scramble!"}
            </p>
            <div className="form-row">
              {isHost && !hasBot && (
                <button type="button" className="instrument-btn active-cyan" onClick={() => sendMsg({ type: "add_bot" })}>
                  + ADD TEST BENCH BOT
                </button>
              )}
              {isHost && hasBot && (
                <button type="button" className="instrument-btn" onClick={() => sendMsg({ type: "remove_bot" })}>
                  REMOVE BOT
                </button>
              )}
              {!isHost && (
                <button type="button" className="instrument-btn" onClick={() => sendMsg({ type: "toggle_ready" })}>
                  {me?.ready ? "SET NOT READY" : "MARK READY"}
                </button>
              )}
              {isHost && (
                <button
                  type="button"
                  className="instrument-btn primary-action"
                  onClick={() => sendMsg({ type: "start_match" })}
                >
                  START MATCH
                </button>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TX BUILD PHASE (1v1) */}
      {roomState.phase === "tx_build" && (
        <>
          {isTxPlayer ? (
            <>
              <div className="inline-notice">
                <strong>YOUR TURN TO TRANSMIT:</strong> Build a sneaky waveform to stump your rival Jammer.
                Must have <strong>RMS ≥ 0.40V</strong> and <strong>Peak ≤ ±3.20V</strong>.
                {!txValidity.valid && (
                  <span style={{ color: "var(--math-red)", marginLeft: 8 }}>{txValidity.reason}</span>
                )}
              </div>
              <OscilloscopeView
                evalMode="match"
                viewMode={viewMode}
                onChangeViewMode={setViewMode}
                targetSamples={null}
                targetSpectrum={null}
                showTarget={false}
                playerSynth={txLiveSynth}
                lastEval={null}
                showResidual={false}
                onToggleResidual={() => {}}
                sweepNonce={sweepNonce}
                liveOverlay
                bannerText={txValidity.valid ? `TX READY · ${txLiveSynth.rms.toFixed(2)}V RMS` : "OUT OF SPEC"}
                bannerTone={txValidity.valid ? "jam-live" : "default"}
                actionLabel="LOCK TX SIGNAL"
                actionVariant="tx"
                actionDisabled={!txValidity.valid}
                onAction={() => sendMsg({ type: "tx_lock", patch })}
                onResetPatch={() => setPatch(createDefaultPatch())}
              />
              <SignalChainRack patch={patch} onChange={setPatch} showHints={player?.showHints ?? true} />
            </>
          ) : (
            <section className="panel-card">
              <h2>TX Crafting Waveform…</h2>
              <p>
                <strong>{roomState.players.find((p) => p.id === roomState.txPlayerId)?.callsign}</strong> is configuring a
                hidden waveform. Prepare to negate it via <strong>CH1 + CH2 ≈ 0V</strong> (remember <strong>CH2 INV</strong>)!
              </p>
            </section>
          )}
        </>
      )}

      {/* ACTIVE RACE OR JAM PHASE */}
      {(roomState.phase === "race_active" || roomState.phase === "jam_phase") && roomState.targetPublic && (
        <>
          {/* Live Telemetry Roster */}
          <section className="panel-card" aria-label="Live match standings">
            <ul className="roster-list">
              {sortedPlayers.map((p) => (
                <li key={p.id} className="roster-item">
                  <span className="mono" style={{ fontWeight: 700 }}>
                    {p.callsign}
                    {roomState.mode === "jammer" && (
                      <span
                        className={`badge ${p.id === roomState.txPlayerId ? "amber" : "cyan"}`}
                        style={{ marginLeft: 8 }}
                      >
                        {p.id === roomState.txPlayerId ? "TX" : "JAMMER"}
                      </span>
                    )}
                  </span>
                  <div className="progress-track" aria-label={`${p.callsign} best match ${p.bestPct}%`}>
                    <div
                      className={`progress-fill ${p.locked ? "locked" : ""}`}
                      style={{ width: `${Math.min(100, p.bestPct)}%` }}
                    />
                  </div>
                  <span className="mono" style={{ fontSize: "0.78rem" }}>
                    {roomState.mode === "jammer" && p.id === roomState.txPlayerId
                      ? `${p.totalScore} pts`
                      : p.locked
                      ? `LOCK ${p.capturesUsed}/5 · ${p.totalScore}`
                      : `${p.bestPct.toFixed(1)}% (${p.capturesUsed}/5) · ${p.totalScore}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {isTxSpectatingJam ? (
            <OscilloscopeView
              evalMode="jam"
              viewMode={viewMode}
              onChangeViewMode={setViewMode}
              targetSamples={roomState.targetPublic.samples}
              targetSpectrum={roomState.targetPublic.spectrum}
              playerSynth={
                roomState.lastJamCaptureSamples
                  ? {
                      samples: roomState.lastJamCaptureSamples,
                      spectrum: roomState.targetPublic.spectrum,
                      fftRe: [],
                      fftIm: [],
                      rms: 0,
                      vpp: roomState.lastJamStats?.vppPlayer ?? 0,
                      dcMean: 0,
                      peakAbs: 0,
                    }
                  : null
              }
              lastEval={
                roomState.lastJamStats && roomState.lastJamResidual
                  ? {
                      mode: "jam",
                      matchPct: roomState.lastJamStats.matchPct,
                      rmsError: 0,
                      attenuationDb: roomState.lastJamStats.attenuationDb,
                      dcDelta: roomState.lastJamStats.dcDelta,
                      vppTarget: roomState.targetPublic.vpp,
                      vppPlayer: roomState.lastJamStats.vppPlayer,
                      residual: roomState.lastJamResidual,
                      isLocked: roomState.lastJamStats.matchPct >= 97.5,
                    }
                  : null
              }
              showResidual
              onToggleResidual={() => {}}
              sweepNonce={sweepNonce}
              bannerText="WATCHING RIVAL JAMMER"
              bannerTone="jam-live"
              secondaryAction={<span className="badge amber">YOU ARE TRANSMITTING</span>}
            />
          ) : (
            <>
              <OscilloscopeView
                evalMode={roomState.mode === "jammer" ? "jam" : "match"}
                viewMode={viewMode}
                onChangeViewMode={setViewMode}
                fftPeekAvailable={!usedFft && !me?.locked}
                fftPeekUsed={usedFft}
                onUseFftPeek={() => setUsedFft(true)}
                targetSamples={roomState.targetPublic.samples}
                targetSpectrum={roomState.targetPublic.spectrum}
                playerSynth={lastCaptureSynth}
                lastEval={lastEval}
                showResidual={showResidual}
                onToggleResidual={() => setShowResidual((v) => !v)}
                sweepNonce={sweepNonce}
                pips={pips}
                bannerText={
                  me?.locked
                    ? roomState.mode === "jammer"
                      ? "CHANNEL JAMMED!"
                      : "SIGNAL LOCKED!"
                    : isJammer
                    ? "CANCEL CH1 TO 0V"
                    : null
                }
                bannerTone={me?.locked ? "locked" : isJammer ? "jam-live" : "default"}
                actionLabel={
                  me?.locked
                    ? "LOCKED"
                    : (me?.capturesUsed ?? 0) >= MAX_CAPTURES
                    ? "OUT OF CAPTURES"
                    : roomState.mode === "jammer"
                    ? `FIRE JAM PULSE (${me?.capturesUsed ?? 0}/${MAX_CAPTURES})`
                    : `TRIGGER CAPTURE (${me?.capturesUsed ?? 0}/${MAX_CAPTURES})`
                }
                actionDisabled={Boolean(me?.locked) || (me?.capturesUsed ?? 0) >= MAX_CAPTURES}
                onAction={() => {
                  const previewSynth = synthesizePatch(patch);
                  benchAudio.previewCapture(roomState.targetPublic!, previewSynth, roomState.mode === "jammer" ? "jam" : "match");
                  sendMsg({ type: "submit_capture", patch, usedFft });
                }}
                onResetPatch={() => setPatch(createDefaultPatch())}
              />
              <SignalChainRack
                patch={patch}
                onChange={setPatch}
                disabled={Boolean(me?.locked) || (me?.capturesUsed ?? 0) >= MAX_CAPTURES}
                showHints={player?.showHints ?? true}
              />
            </>
          )}
        </>
      )}

      {/* INTERMISSION REVEAL */}
      {roomState.phase === "intermission" && roomState.lastReveal && (
        <section className="panel-card">
          <h2>Round {roomState.lastReveal.roundIndex + 1} Complete</h2>
          <p>{roomState.lastReveal.note}</p>
          <div>
            <div className="knob-label">TRUE CH1 SCHEMATIC</div>
            <div className="recipe-line">{formatPatchSummary(roomState.lastReveal.targetPatch)}</div>
          </div>
          {roomState.lastReveal.optimalJamPatch && (
            <div>
              <div className="knob-label">OPTIMAL 180° JAM PATCH</div>
              <div className="recipe-line" style={{ color: "var(--ch2-green)" }}>
                {formatPatchSummary(roomState.lastReveal.optimalJamPatch)}
              </div>
            </div>
          )}
          <div className="mono" style={{ fontSize: "0.8rem", color: "var(--ch1-amber)" }}>
            Next round starting in {timeLeftSec ?? 5}s…
          </div>
        </section>
      )}

      {/* MATCH FINISHED */}
      {roomState.phase === "finished" && (
        <section className="panel-card">
          <h2>Match Complete — Winner: {roomState.winnerCallsign ?? "TIE"}</h2>
          <div className="table-wrap">
            <table className="bench-table">
              <caption>Final standings</caption>
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Engineer</th>
                  <th scope="col">Locks</th>
                  <th scope="col">Score</th>
                </tr>
              </thead>
              <tbody>
                {sortedPlayers.map((p, idx) => (
                  <tr key={p.id} className={p.id === youId ? "is-me" : ""}>
                    <td className="mono">#{idx + 1}</td>
                    <td className="mono">
                      {p.callsign} {p.isBot ? "(BOT)" : ""}
                    </td>
                    <td className="mono">{p.locks}</td>
                    <td className="mono" style={{ fontWeight: 700, color: "var(--ch2-green)" }}>
                      {p.totalScore}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="form-row">
            <button type="button" className="instrument-btn primary-action" onClick={() => sendMsg({ type: "rematch" })}>
              REMATCH
            </button>
            <button type="button" className="instrument-btn" onClick={onLeave}>
              BACK TO LOBBIES
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
