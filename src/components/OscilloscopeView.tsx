import { useEffect, useRef } from "react";
import type { CaptureEval, EvalMode, SynthResult } from "../../shared/types";
import { drawOscilloscope } from "../engine/scopeRenderer";

export interface CapturePipState {
  status: "empty" | "miss" | "close" | "lock";
  pct?: number;
}

interface OscilloscopeViewProps {
  evalMode: EvalMode;
  viewMode: "time" | "fft";
  onChangeViewMode: (mode: "time" | "fft") => void;
  fftPeekAvailable?: boolean;
  fftPeekUsed?: boolean;
  onUseFftPeek?: () => void;
  targetSamples: number[] | null;
  targetSpectrum: number[] | null;
  playerSynth: SynthResult | null;
  lastEval: CaptureEval | null;
  showTarget?: boolean;
  showResidual: boolean;
  onToggleResidual: () => void;
  sweepNonce: number;
  pips?: CapturePipState[];
  actionLabel?: string;
  actionVariant?: "capture" | "tx";
  actionDisabled?: boolean;
  onAction?: () => void;
  bannerText?: string | null;
  bannerTone?: "locked" | "jam-live" | "default";
  liveOverlay?: boolean;
  onResetPatch?: () => void;
  secondaryAction?: React.ReactNode;
}

export function OscilloscopeView({
  evalMode,
  viewMode,
  onChangeViewMode,
  fftPeekAvailable = false,
  fftPeekUsed = false,
  onUseFftPeek,
  targetSamples,
  targetSpectrum,
  playerSynth,
  lastEval,
  showTarget = true,
  showResidual,
  onToggleResidual,
  sweepNonce,
  pips,
  actionLabel,
  actionVariant = "capture",
  actionDisabled = false,
  onAction,
  bannerText,
  bannerTone = "default",
  liveOverlay = false,
  onResetPatch,
  secondaryAction,
}: OscilloscopeViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sweepStartRef = useRef<number>(0);

  useEffect(() => {
    sweepStartRef.current = performance.now();
  }, [sweepNonce]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;
    const render = (now: number) => {
      const elapsed = now - sweepStartRef.current;
      const sweepProgress =
        liveOverlay || prefersReduced || sweepNonce === 0
          ? 1
          : Math.min(1, elapsed / 420);

      drawOscilloscope(canvas, {
        viewMode,
        evalMode,
        targetSamples,
        targetSpectrum,
        playerSamples: playerSynth?.samples ?? null,
        playerSpectrum: playerSynth?.spectrum ?? null,
        residualSamples: lastEval?.residual ?? null,
        showTarget,
        showPlayer: Boolean(playerSynth),
        showResidual: showResidual && Boolean(lastEval),
        sweepProgress,
        isLocked: Boolean(lastEval?.isLocked),
        pulsePhase: now * 0.0028,
      });

      if (!prefersReduced) {
        rafId = requestAnimationFrame(render);
      }
    };

    rafId = requestAnimationFrame(render);
    const resizeObs = new ResizeObserver(() => {
      drawOscilloscope(canvas, {
        viewMode,
        evalMode,
        targetSamples,
        targetSpectrum,
        playerSamples: playerSynth?.samples ?? null,
        playerSpectrum: playerSynth?.spectrum ?? null,
        residualSamples: lastEval?.residual ?? null,
        showTarget,
        showPlayer: Boolean(playerSynth),
        showResidual: showResidual && Boolean(lastEval),
        sweepProgress: 1,
        isLocked: Boolean(lastEval?.isLocked),
        pulsePhase: 0,
      });
    });
    resizeObs.observe(canvas);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObs.disconnect();
    };
  }, [
    viewMode,
    evalMode,
    targetSamples,
    targetSpectrum,
    playerSynth,
    lastEval,
    showTarget,
    showResidual,
    sweepNonce,
    liveOverlay,
  ]);

  const handleFftClick = () => {
    if (viewMode === "fft") {
      onChangeViewMode("time");
      return;
    }
    if (fftPeekAvailable && !fftPeekUsed && onUseFftPeek) {
      onUseFftPeek();
    }
    onChangeViewMode("fft");
  };

  const matchLabel = evalMode === "jam" ? "ATTENUATION" : "MATCH";
  const matchColor = !lastEval
    ? ""
    : lastEval.isLocked
    ? "good"
    : lastEval.matchPct >= 75
    ? "warn"
    : "err";

  return (
    <section className="scope-module" aria-label="Dual-trace oscilloscope">
      <div className="scope-topbar">
        <div className="channel-legend">
          {showTarget && (
            <span className="ch-pill">
              <span className="ch-dot amber" aria-hidden="true" />
              CH1 {evalMode === "jam" ? "TX SIGNAL" : "TARGET"}
            </span>
          )}
          <span className="ch-pill">
            <span className="ch-dot green" aria-hidden="true" />
            CH2 {liveOverlay ? "LIVE SYNTH" : "CAPTURE"}
          </span>
          <button
            type="button"
            className={`instrument-btn ${showResidual ? "active-amber" : ""}`}
            aria-pressed={showResidual}
            onClick={onToggleResidual}
          >
            <span className="ch-dot red" aria-hidden="true" />
            <span>{evalMode === "jam" ? "NET CH1+CH2" : "MATH CH1−CH2"}</span>
          </button>
        </div>

        <div className="scope-view-controls">
          <button
            type="button"
            className={`instrument-btn ${viewMode === "time" ? "active-green" : ""}`}
            aria-pressed={viewMode === "time"}
            onClick={() => onChangeViewMode("time")}
          >
            TIME
          </button>
          <button
            type="button"
            className={`instrument-btn ${viewMode === "fft" ? "active-cyan" : ""}`}
            aria-pressed={viewMode === "fft"}
            disabled={fftPeekAvailable === false && !fftPeekUsed && viewMode !== "fft" && Boolean(onUseFftPeek)}
            onClick={handleFftClick}
          >
            {fftPeekAvailable && !fftPeekUsed ? "FFT PEEK (1)" : "FFT"}
          </button>
        </div>
      </div>

      <div className="crt-frame">
        <canvas
          ref={canvasRef}
          className="scope-canvas"
          role="img"
          aria-label={
            lastEval
              ? `${viewMode === "fft" ? "FFT spectrum" : "Dual-trace waveform"} showing ${lastEval.matchPct.toFixed(1)} percent ${evalMode === "jam" ? "cancellation" : "match"}`
              : `${viewMode === "fft" ? "FFT spectrum" : "Oscilloscope trace"} ready for capture`
          }
        />
        {bannerText && (
          <div
            className={`scope-banner ${
              bannerTone === "locked" ? "locked" : bannerTone === "jam-live" ? "jam-live" : ""
            }`}
            aria-live="polite"
          >
            {bannerText}
          </div>
        )}
      </div>

      <div className="telemetry-bar" aria-live="polite">
        <div className="telemetry-cell">
          <span className="telemetry-label">{matchLabel}</span>
          <span className={`telemetry-value ${matchColor}`}>
            {lastEval ? `${lastEval.matchPct.toFixed(1)}%` : "--.-%"}
          </span>
        </div>

        {evalMode === "jam" ? (
          <div className="telemetry-cell">
            <span className="telemetry-label">ATTEN (dB)</span>
            <span className={`telemetry-value ${lastEval && lastEval.attenuationDb <= -20 ? "good" : "cyan"}`}>
              {lastEval ? `${lastEval.attenuationDb.toFixed(1)} dB` : "-- dB"}
            </span>
          </div>
        ) : (
          <div className="telemetry-cell">
            <span className="telemetry-label">RMS ERR</span>
            <span className="telemetry-value">
              {lastEval ? `${lastEval.rmsError.toFixed(3)}V` : "--- V"}
            </span>
          </div>
        )}

        <div className="telemetry-cell">
          <span className="telemetry-label">DC Δ</span>
          <span
            className={`telemetry-value ${
              !lastEval ? "" : Math.abs(lastEval.dcDelta) < 0.08 ? "good" : "warn"
            }`}
          >
            {lastEval
              ? Math.abs(lastEval.dcDelta) < 0.08
                ? "LOCKED"
                : `${lastEval.dcDelta > 0 ? "+" : ""}${lastEval.dcDelta.toFixed(2)}V`
              : "--- V"}
          </span>
        </div>

        <div className="telemetry-cell">
          <span className="telemetry-label">CH1 / CH2 Vpp</span>
          <span className="telemetry-value cyan">
            {lastEval
              ? `${lastEval.vppTarget.toFixed(2)} / ${lastEval.vppPlayer.toFixed(2)}V`
              : playerSynth
              ? `${playerSynth.vpp.toFixed(2)}V CH2`
              : "---"}
          </span>
        </div>
      </div>

      <div className="capture-action-row">
        <div className="capture-pips" aria-label="Capture attempts">
          {pips && (
            <>
              <span className="pip-label">CAPTURES</span>
              {pips.map((pip, idx) => (
                <span
                  key={idx}
                  className={`pip ${
                    pip.status === "lock"
                      ? "used-lock"
                      : pip.status === "close"
                      ? "used-close"
                      : pip.status === "miss"
                      ? "used-miss"
                      : ""
                  }`}
                  title={pip.pct !== undefined ? `Capture ${idx + 1}: ${pip.pct.toFixed(1)}%` : `Capture ${idx + 1}`}
                />
              ))}
            </>
          )}
          {secondaryAction}
        </div>

        <div className="form-row">
          {onResetPatch && (
            <button type="button" className="instrument-btn" onClick={onResetPatch}>
              RESET CH2
            </button>
          )}
          {onAction && actionLabel && (
            <button
              type="button"
              className={`instrument-btn ${actionVariant === "tx" ? "tx-action" : "primary-action"}`}
              disabled={actionDisabled}
              onClick={onAction}
            >
              {actionLabel}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
