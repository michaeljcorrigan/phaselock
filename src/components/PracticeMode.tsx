import { useMemo, useState } from "react";
import { generateRandomSignal } from "../../shared/dailyGenerator";
import {
  createDefaultPatch,
  evaluateCapture,
  formatPatchSummary,
  synthesizePatch,
} from "../../shared/dsp";
import type { DifficultyTier, SynthPatch } from "../../shared/types";
import { benchAudio } from "../engine/audioSynth";
import { OscilloscopeView } from "./OscilloscopeView";
import { SignalChainRack } from "./SignalChainRack";

interface PracticeModeProps {
  showHints: boolean;
}

export function PracticeMode({ showHints }: PracticeModeProps) {
  const [difficulty, setDifficulty] = useState<DifficultyTier>("warmup");
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 1_000_000));
  const [patch, setPatch] = useState<SynthPatch>(() => createDefaultPatch());
  const [liveOverlay, setLiveOverlay] = useState(true);
  const [viewMode, setViewMode] = useState<"time" | "fft">("time");
  const [showResidual, setShowResidual] = useState(true);
  const [revealed, setRevealed] = useState(false);
  const [sweepNonce, setSweepNonce] = useState(0);
  const [capturedSynth, setCapturedSynth] = useState<ReturnType<typeof synthesizePatch> | null>(null);

  const target = useMemo(() => generateRandomSignal(difficulty, seed), [difficulty, seed]);
  const liveSynth = useMemo(() => synthesizePatch(patch), [patch]);
  const activePlayerSynth = liveOverlay ? liveSynth : capturedSynth;
  const evalRes = useMemo(
    () => (activePlayerSynth ? evaluateCapture(target.synth, activePlayerSynth, "match") : null),
    [target.synth, activePlayerSynth]
  );

  const handleNewSignal = (nextDiff: DifficultyTier = difficulty) => {
    benchAudio.playSwitchClick();
    setDifficulty(nextDiff);
    setSeed(Math.floor(Math.random() * 1_000_000));
    setRevealed(false);
    setCapturedSynth(null);
    setViewMode("time");
  };

  const handleCapture = () => {
    const s = synthesizePatch(patch);
    setCapturedSynth(s);
    const ev = evaluateCapture(target.synth, s, "match");
    benchAudio.previewCapture(target.synth, s, "match");
    if (ev.isLocked) benchAudio.playLockChime();
    setSweepNonce((n) => n + 1);
  };

  return (
    <div className="bench-stack">
      <div className="bench-strip">
        <div className="stage-stepper" role="group" aria-label="Practice difficulty">
          {(["warmup", "harmonic", "blackbox"] as const).map((tier) => (
            <button
              key={tier}
              type="button"
              className={`stage-chip ${difficulty === tier ? "active" : ""}`}
              aria-pressed={difficulty === tier}
              onClick={() => handleNewSignal(tier)}
            >
              {tier === "warmup" ? "WARM-UP" : tier === "harmonic" ? "HARMONIC" : "BLACK BOX"}
            </button>
          ))}
        </div>

        <div className="form-row">
          <button
            type="button"
            className={`instrument-btn ${liveOverlay ? "active-green" : ""}`}
            aria-pressed={liveOverlay}
            onClick={() => {
              benchAudio.playSwitchClick();
              setLiveOverlay((v) => !v);
            }}
          >
            {liveOverlay ? "LIVE OVERLAY: ON" : "LIVE OVERLAY: OFF"}
          </button>
          <button
            type="button"
            className="instrument-btn"
            onClick={() => {
              benchAudio.playSwitchClick();
              setRevealed((v) => !v);
            }}
          >
            {revealed ? "HIDE SCHEMATIC" : "REVEAL SCHEMATIC"}
          </button>
          <button type="button" className="instrument-btn active-amber" onClick={() => handleNewSignal()}>
            NEW SIGNAL
          </button>
        </div>
      </div>

      {revealed && (
        <div className="inline-notice good">
          <strong>Target Schematic:</strong>{" "}
          <span className="mono">{formatPatchSummary(target.patch)}</span>
        </div>
      )}

      <OscilloscopeView
        evalMode="match"
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        targetSamples={target.synth.samples}
        targetSpectrum={target.synth.spectrum}
        playerSynth={activePlayerSynth}
        lastEval={evalRes}
        showResidual={showResidual}
        onToggleResidual={() => setShowResidual((v) => !v)}
        sweepNonce={sweepNonce}
        liveOverlay={liveOverlay}
        bannerText={evalRes?.isLocked ? "SIGNAL LOCKED" : null}
        bannerTone="locked"
        onResetPatch={() => {
          benchAudio.playSwitchClick();
          setPatch(createDefaultPatch());
        }}
        actionLabel={liveOverlay ? "CHECK / AUDITION" : "TRIGGER CAPTURE"}
        onAction={handleCapture}
        secondaryAction={<span className="badge cyan">PRACTICE SANDBOX · UNLIMITED</span>}
      />

      <SignalChainRack patch={patch} onChange={setPatch} showHints={showHints} />
    </div>
  );
}
