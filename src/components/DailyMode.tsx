import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatPatchSummary, createDefaultPatch, evaluateCapture, synthesizePatch } from "../../shared/dsp";
import {
  MAX_CAPTURES,
  type CaptureEval,
  type DailyRunSummary,
  type DailySignalPublic,
  type PlayerProfile,
  type StageSubmission,
  type SynthPatch,
  type SynthResult,
} from "../../shared/types";
import { benchAudio } from "../engine/audioSynth";
import { fetchDaily, submitDailyRun } from "../lib/api";
import { OscilloscopeView, type CapturePipState } from "./OscilloscopeView";
import { SignalChainRack } from "./SignalChainRack";

interface DailyModeProps {
  player: PlayerProfile | null;
  onPlayerUpdate: (profile: PlayerProfile) => void;
  onOpenLeaderboard: () => void;
  onDayNumberChange: (day: number) => void;
}

interface LocalStageState {
  patch: SynthPatch;
  lastSynth: SynthResult | null;
  lastEval: CaptureEval | null;
  pips: CapturePipState[];
  capturesUsed: number;
  usedFft: boolean;
  locked: boolean;
  done: boolean;
  startedAt: number | null;
  elapsedMs: number;
  bestPatch: SynthPatch | null;
  bestPct: number;
}

function makeFreshStage(): LocalStageState {
  return {
    patch: createDefaultPatch(),
    lastSynth: null,
    lastEval: null,
    pips: Array.from({ length: MAX_CAPTURES }, () => ({ status: "empty" })),
    capturesUsed: 0,
    usedFft: false,
    locked: false,
    done: false,
    startedAt: null,
    elapsedMs: 0,
    bestPatch: null,
    bestPct: -1,
  };
}

function useUtcCountdown(): string {
  const [label, setLabel] = useState("");
  useEffect(() => {
    const update = () => {
      const now = new Date();
      const nextUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0);
      const diff = Math.max(0, nextUtc - now.getTime());
      const h = String(Math.floor(diff / 3_600_000)).padStart(2, "0");
      const m = String(Math.floor((diff % 3_600_000) / 60_000)).padStart(2, "0");
      const s = String(Math.floor((diff % 60_000) / 1000)).padStart(2, "0");
      setLabel(`${h}:${m}:${s}`);
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, []);
  return label;
}

export function DailyMode({
  player,
  onPlayerUpdate,
  onOpenLeaderboard,
  onDayNumberChange,
}: DailyModeProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dateKey, setDateKey] = useState<string>("");
  const [dayNumber, setDayNumber] = useState<number>(1);
  const [archiveKeys, setArchiveKeys] = useState<string[]>([]);
  const [signals, setSignals] = useState<DailySignalPublic[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [stages, setStages] = useState<LocalStageState[]>([makeFreshStage(), makeFreshStage(), makeFreshStage()]);
  const [viewMode, setViewMode] = useState<"time" | "fft">("time");
  const [showResidual, setShowResidual] = useState(true);
  const [sweepNonce, setSweepNonce] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [completedRun, setCompletedRun] = useState<DailyRunSummary | null>(null);
  const [shareCard, setShareCard] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [callsignDraft, setCallsignDraft] = useState(player?.callsign ?? "");
  const countdown = useUtcCountdown();
  const pendingAutoSubmitRef = useRef(false);

  useEffect(() => {
    if (player?.callsign && !callsignDraft) {
      setCallsignDraft(player.callsign);
    }
  }, [player, callsignDraft]);

  const loadDate = useCallback(
    async (targetDate?: string) => {
      setLoading(true);
      setError(null);
      setCopied(false);
      pendingAutoSubmitRef.current = false;
      try {
        const res = await fetchDaily(targetDate);
        setDateKey(res.dateKey);
        setDayNumber(res.dayNumber);
        onDayNumberChange(res.dayNumber);
        setArchiveKeys(res.archiveKeys);
        setSignals(res.signals);
        setActiveIdx(0);
        setViewMode("time");
        setStages([makeFreshStage(), makeFreshStage(), makeFreshStage()]);
        setCompletedRun(res.existingRun);
        setShareCard(res.shareCard);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load daily signals");
      } finally {
        setLoading(false);
      }
    },
    [onDayNumberChange]
  );

  useEffect(() => {
    void loadDate();
  }, [loadDate]);

  const activeSignal = signals[activeIdx] ?? null;
  const activeStage = stages[activeIdx] ?? makeFreshStage();
  const allDone = stages.length === 3 && stages.every((s) => s.done);

  const handleSubmitAll = useCallback(
    async (stageSnapshot: LocalStageState[]) => {
      if (!dateKey || submitting || completedRun) return;
      setSubmitting(true);
      setError(null);
      try {
        const payload: StageSubmission[] = stageSnapshot.map((s, idx) => ({
          stageIndex: idx,
          patch: s.bestPatch ?? s.patch,
          capturesUsed: Math.max(1, s.capturesUsed),
          usedFft: s.usedFft,
          elapsedMs: s.elapsedMs,
        }));
        const res = await submitDailyRun({
          dateKey,
          stages: payload,
          callsign: callsignDraft.trim() || undefined,
        });
        setCompletedRun(res.run);
        setShareCard(res.shareCard);
        if (res.profile) onPlayerUpdate(res.profile);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not record daily score");
      } finally {
        setSubmitting(false);
      }
    },
    [dateKey, submitting, completedRun, callsignDraft, onPlayerUpdate]
  );

  const handleTriggerCapture = useCallback(() => {
    if (!activeSignal || activeStage.done || completedRun) return;
    const now = Date.now();
    const synth = synthesizePatch(activeStage.patch);
    const evalRes = evaluateCapture(activeSignal, synth, "match");
    benchAudio.previewCapture(activeSignal, synth, "match");
    if (evalRes.isLocked) benchAudio.playLockChime();

    const capNum = activeStage.capturesUsed + 1;
    const nextPips = [...activeStage.pips];
    nextPips[capNum - 1] = {
      status: evalRes.isLocked ? "lock" : evalRes.matchPct >= 75 ? "close" : "miss",
      pct: evalRes.matchPct,
    };

    const done = evalRes.isLocked || capNum >= MAX_CAPTURES;
    const startedAt = activeStage.startedAt ?? now;
    const elapsedMs = done ? Math.max(500, now - startedAt) : activeStage.elapsedMs;
    const bestPct = evalRes.matchPct >= activeStage.bestPct ? evalRes.matchPct : activeStage.bestPct;
    const bestPatch = evalRes.matchPct >= activeStage.bestPct ? activeStage.patch : activeStage.bestPatch;

    const updatedStage: LocalStageState = {
      ...activeStage,
      lastSynth: synth,
      lastEval: evalRes,
      pips: nextPips,
      capturesUsed: capNum,
      locked: evalRes.isLocked,
      done,
      startedAt,
      elapsedMs,
      bestPct,
      bestPatch,
    };

    setSweepNonce((n) => n + 1);
    setStages((prev) => {
      const next = prev.map((s, i) => (i === activeIdx ? updatedStage : s));
      if (next.every((s) => s.done) && !pendingAutoSubmitRef.current && player) {
        pendingAutoSubmitRef.current = true;
        queueMicrotask(() => {
          void handleSubmitAll(next);
        });
      }
      return next;
    });
  }, [activeSignal, activeStage, activeIdx, completedRun, player, handleSubmitAll]);

  const handleUseFftPeek = useCallback(() => {
    setStages((prev) =>
      prev.map((s, i) => (i === activeIdx ? { ...s, usedFft: true } : s))
    );
  }, [activeIdx]);

  const updatePatch = useCallback(
    (patch: SynthPatch) => {
      setStages((prev) =>
        prev.map((s, i) =>
          i === activeIdx ? { ...s, patch, startedAt: s.startedAt ?? Date.now() } : s
        )
      );
    },
    [activeIdx]
  );

  const handleResetPatch = () => {
    benchAudio.playSwitchClick();
    updatePatch(createDefaultPatch());
  };

  const handleCopyShare = async () => {
    if (!shareCard) return;
    try {
      await navigator.clipboard.writeText(shareCard);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const stageBanner = useMemo(() => {
    if (activeStage.locked) return { text: "SIGNAL LOCKED", tone: "locked" as const };
    if (activeStage.done) return { text: `BEST ${activeStage.bestPct.toFixed(1)}%`, tone: "default" as const };
    return { text: null, tone: "default" as const };
  }, [activeStage.locked, activeStage.done, activeStage.bestPct]);

  // Keyboard shortcut: Space / Enter outside interactive inputs triggers capture
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (activeStage.done || completedRun || loading) return;
      e.preventDefault();
      handleTriggerCapture();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleTriggerCapture, activeStage.done, completedRun, loading]);

  if (loading) {
    return (
      <div className="panel-card">
        <h2>Calibrating Daily Bench…</h2>
        <p className="mono">Loading UTC target waveforms for Day #{dayNumber}…</p>
      </div>
    );
  }

  return (
    <div className="bench-stack">
      <div className="bench-strip">
        <div className="stage-stepper" role="tablist" aria-label="Daily signals">
          {signals.map((sig, idx) => {
            const st = stages[idx];
            const saved = completedRun?.stages[idx];
            const cls = saved
              ? saved.isLocked
                ? "locked"
                : "missed"
              : st?.locked
              ? "locked"
              : st?.done
              ? "missed"
              : idx === activeIdx
              ? "active"
              : "";
            return (
              <button
                key={sig.meta.id}
                type="button"
                role="tab"
                aria-selected={idx === activeIdx}
                className={`stage-chip ${cls}`}
                onClick={() => {
                  setActiveIdx(idx);
                  setViewMode("time");
                }}
              >
                <span>{sig.meta.title}</span>
                {saved ? (
                  <span>{saved.isLocked ? "LOCK" : `${saved.matchPct.toFixed(0)}%`}</span>
                ) : st?.done ? (
                  <span>{st.locked ? `${st.capturesUsed}/5` : `${st.bestPct.toFixed(0)}%`}</span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="strip-meta">
          <label className="visually-hidden" htmlFor="archive-date-select">
            Daily archive date
          </label>
          <select
            id="archive-date-select"
            className="strip-select"
            value={dateKey}
            onChange={(e) => void loadDate(e.target.value)}
          >
            {archiveKeys.map((k, idx) => (
              <option key={k} value={k}>
                {idx === 0 ? `TODAY · ${k}` : `ARCHIVE · ${k}`}
              </option>
            ))}
          </select>
          <span>NEXT UTC {countdown}</span>
        </div>
      </div>

      {error && (
        <div className="inline-notice err" role="alert">
          {error}
        </div>
      )}

      {/* Completed Run Summary / Share Card */}
      {completedRun && (
        <section className="panel-card" aria-label="Daily run summary">
          <div className="form-row" style={{ justifyContent: "space-between" }}>
            <div>
              <h2>
                DAY #{completedRun.dayNumber} VERIFIED · {completedRun.totalScore} / 3000
              </h2>
              <p>
                Rank Tier: <strong style={{ color: "var(--ch1-amber)" }}>{completedRun.rankTier}</strong> · Locks:{" "}
                <span className="mono">{completedRun.locksCount}/3</span>
                {player ? ` · Streak: ${player.currentStreak}d` : ""}
              </p>
            </div>
            <div className="form-row">
              <button type="button" className="instrument-btn active-green" onClick={() => void handleCopyShare()}>
                {copied ? "COPIED!" : "COPY SHARE CARD"}
              </button>
              <button type="button" className="instrument-btn" onClick={onOpenLeaderboard}>
                VIEW BOARD
              </button>
            </div>
          </div>

          {shareCard && <pre className="share-pre">{shareCard}</pre>}

          <div className="table-wrap">
            <table className="bench-table">
              <caption>Post-Run Schematic Breakdown</caption>
              <thead>
                <tr>
                  <th scope="col">Stage</th>
                  <th scope="col">Score</th>
                  <th scope="col">Result</th>
                  <th scope="col">True CH1 Schematic</th>
                </tr>
              </thead>
              <tbody>
                {completedRun.stages.map((st) => (
                  <tr key={st.stageIndex}>
                    <td className="mono">{st.title}</td>
                    <td className="mono">{st.score}</td>
                    <td className="mono">
                      {st.isLocked ? `LOCK ${st.capturesUsed}/5` : `${st.matchPct.toFixed(1)}%`}
                    </td>
                    <td>
                      <div className="recipe-line">{formatPatchSummary(st.targetPatch)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Pre-Submit Save Card (for first-time anonymous players after finishing 3 stages) */}
      {!completedRun && allDone && (
        <section className="panel-card" aria-label="Submit daily run">
          <h2>All 3 Signals Captured — Record Official Score</h2>
          <p>Choose an operator callsign to verify your daily score and join today’s global leaderboard.</p>
          <div className="form-row">
            <label htmlFor="daily-callsign-input" className="visually-hidden">
              Operator callsign
            </label>
            <input
              id="daily-callsign-input"
              type="text"
              className="text-input"
              placeholder="CALLSIGN (e.g. BODE-42)"
              maxLength={20}
              value={callsignDraft}
              onChange={(e) => setCallsignDraft(e.target.value)}
            />
            <button
              type="button"
              className="instrument-btn primary-action"
              disabled={submitting}
              onClick={() => void handleSubmitAll(stages)}
            >
              {submitting ? "VERIFYING…" : "VERIFY & POST SCORE"}
            </button>
          </div>
        </section>
      )}

      {/* Active Bench Oscilloscope + Signal Chain */}
      {activeSignal && !completedRun && (
        <>
          <OscilloscopeView
            evalMode="match"
            viewMode={viewMode}
            onChangeViewMode={setViewMode}
            fftPeekAvailable={!activeStage.usedFft && !activeStage.done}
            fftPeekUsed={activeStage.usedFft}
            onUseFftPeek={handleUseFftPeek}
            targetSamples={activeSignal.samples}
            targetSpectrum={activeSignal.spectrum}
            playerSynth={activeStage.lastSynth}
            lastEval={activeStage.lastEval}
            showResidual={showResidual}
            onToggleResidual={() => setShowResidual((v) => !v)}
            sweepNonce={sweepNonce}
            pips={activeStage.pips}
            bannerText={stageBanner.text}
            bannerTone={stageBanner.tone}
            onResetPatch={handleResetPatch}
            actionLabel={
              activeStage.done
                ? activeIdx < 2
                  ? "NEXT SIGNAL →"
                  : "FINISH RUN"
                : `TRIGGER CAPTURE (${activeStage.capturesUsed}/${MAX_CAPTURES})`
            }
            actionDisabled={activeStage.done && activeIdx >= 2 && allDone}
            onAction={() => {
              if (activeStage.done) {
                if (activeIdx < 2) {
                  setActiveIdx(activeIdx + 1);
                  setViewMode("time");
                }
              } else {
                handleTriggerCapture();
              }
            }}
            secondaryAction={
              <span className="badge cyan">{activeSignal.meta.hintTags.join(" · ")}</span>
            }
          />

          <SignalChainRack
            patch={activeStage.patch}
            onChange={updatePatch}
            disabled={activeStage.done}
            showHints={player?.showHints ?? true}
          />
        </>
      )}
    </div>
  );
}
