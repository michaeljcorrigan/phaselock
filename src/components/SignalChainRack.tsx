import { useId } from "react";
import { getAllowedStageParams } from "../../shared/dsp";
import {
  CLIP_LEVELS,
  DC_OFFSETS,
  FREQS,
  OSC_A_AMPS,
  OSC_B_AMPS,
  PHASES,
  RC_CUTOFFS,
  SHAPES,
  type AnalogStage,
  type MixMode,
  type SynthPatch,
  type WaveShape,
} from "../../shared/types";
import { benchAudio } from "../engine/audioSynth";
import { RotaryKnob } from "./RotaryKnob";

interface SignalChainRackProps {
  patch: SynthPatch;
  onChange: (next: SynthPatch) => void;
  disabled?: boolean;
  showHints?: boolean;
}

const SHAPE_ICONS: Record<WaveShape, React.ReactNode> = {
  sine: (
    <svg width="24" height="14" viewBox="0 0 24 14" fill="none" aria-hidden="true">
      <path d="M1 7C4 1 8 1 12 7C16 13 20 13 23 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  ),
  square: (
    <svg width="24" height="14" viewBox="0 0 24 14" fill="none" aria-hidden="true">
      <path d="M1 11V3H12V11H23V3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
    </svg>
  ),
  triangle: (
    <svg width="24" height="14" viewBox="0 0 24 14" fill="none" aria-hidden="true">
      <path d="M1 7L6.5 2L17.5 12L23 7" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  ),
  saw: (
    <svg width="24" height="14" viewBox="0 0 24 14" fill="none" aria-hidden="true">
      <path d="M1 11L11.5 2V11L22 2V11" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  ),
};

interface StageInfo {
  id: AnalogStage;
  label: string;
  desc: string;
  formula: string;
  icon: React.ReactNode;
}

const STAGE_INFO: StageInfo[] = [
  {
    id: "bypass",
    label: "BYPASS",
    desc: "Direct wire. Passes the oscillator sum unchanged to output.",
    formula: "y(t) = x(t)",
    icon: (
      <svg width="20" height="14" viewBox="0 0 20 14" fill="none" aria-hidden="true">
        <path d="M1 7H19" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: "half_rect",
    label: "HALF-RECT",
    desc: "Single ideal diode blocks negative voltage swings, creating a positive DC average.",
    formula: "y = max(0, x)",
    icon: (
      <svg width="20" height="14" viewBox="0 0 20 14" fill="none" aria-hidden="true">
        <path d="M1 10H10L18 2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    id: "full_rect",
    label: "FULL-RECT",
    desc: "Bridge rectifier flips negative peaks upward, doubling the dominant frequency ripple.",
    formula: "y = |x|",
    icon: (
      <svg width="20" height="14" viewBox="0 0 20 14" fill="none" aria-hidden="true">
        <path d="M2 2L10 11L18 2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    id: "clip",
    label: "CLIPPER",
    desc: "Symmetric diode limiter flattens peaks above ±Vclip, adding odd harmonics.",
    formula: "y = clamp(x, -Vc, +Vc)",
    icon: (
      <svg width="20" height="14" viewBox="0 0 20 14" fill="none" aria-hidden="true">
        <path d="M1 11H5L15 3H19" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    ),
  },
  {
    id: "rc_lpf",
    label: "RC LPF",
    desc: "1st-order low-pass filter rounds sharp edges, cuts high harmonics, and lags phase.",
    formula: "H(f) = 1 / (1 + j·f/fc)",
    icon: (
      <svg width="20" height="14" viewBox="0 0 20 14" fill="none" aria-hidden="true">
        <path d="M1 3H9C13 3 15 7 19 11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: "rc_hpf",
    label: "RC HPF",
    desc: "1st-order high-pass filter blocks DC bias and passes rapid edges with phase lead.",
    formula: "H(f) = (j·f/fc) / (1 + j·f/fc)",
    icon: (
      <svg width="20" height="14" viewBox="0 0 20 14" fill="none" aria-hidden="true">
        <path d="M1 11C5 7 7 3 11 3H19" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    ),
  },
];

export function SignalChainRack({
  patch,
  onChange,
  disabled = false,
  showHints = true,
}: SignalChainRackProps) {
  const uidPrefix = useId().replace(/:/g, "");

  const updateOscA = <K extends keyof SynthPatch["oscA"]>(key: K, val: SynthPatch["oscA"][K]) => {
    onChange({ ...patch, oscA: { ...patch.oscA, [key]: val } });
  };

  const updateOscB = <K extends keyof SynthPatch["oscB"]>(key: K, val: SynthPatch["oscB"][K]) => {
    onChange({ ...patch, oscB: { ...patch.oscB, [key]: val } });
  };

  const setStage = (stage: AnalogStage) => {
    benchAudio.playSwitchClick();
    const allowed = getAllowedStageParams(stage);
    const nextParam = allowed.includes(patch.stageParam) ? patch.stageParam : allowed[Math.min(1, allowed.length - 1)];
    onChange({ ...patch, stage, stageParam: nextParam });
  };

  const setMixMode = (mode: "off" | MixMode) => {
    benchAudio.playSwitchClick();
    if (mode === "off") {
      onChange({ ...patch, oscB: { ...patch.oscB, enabled: false } });
    } else {
      onChange({ ...patch, oscB: { ...patch.oscB, enabled: true, mixMode: mode } });
    }
  };

  const activeStageParamOptions =
    patch.stage === "clip" ? CLIP_LEVELS : patch.stage === "rc_lpf" || patch.stage === "rc_hpf" ? RC_CUTOFFS : null;

  return (
    <section className={`signal-rack ${disabled ? "disabled-overlay" : ""}`} aria-label="Signal generator controls">
      {/* OSC A */}
      <div className="rack-module">
        <div className="module-head">
          <h2 className="module-title">OSC A · Primary</h2>
          <span className="badge green">ACTIVE</span>
        </div>

        <div className="shape-row" role="group" aria-label="OSC A waveform shape">
          {SHAPES.map((shape) => (
            <button
              key={shape}
              type="button"
              className="shape-btn"
              aria-pressed={patch.oscA.shape === shape}
              disabled={disabled}
              onClick={() => {
                benchAudio.playSwitchClick();
                updateOscA("shape", shape);
              }}
            >
              {SHAPE_ICONS[shape]}
              <span>{shape}</span>
            </button>
          ))}
        </div>

        <div className="knob-grid">
          <RotaryKnob
            label="FREQ"
            ariaLabel="OSC A frequency"
            options={FREQS}
            value={patch.oscA.freq as (typeof FREQS)[number]}
            onChange={(v) => updateOscA("freq", v)}
            formatValue={(v) => `${v}×`}
            disabled={disabled}
          />
          <RotaryKnob
            label="AMP"
            ariaLabel="OSC A amplitude"
            options={OSC_A_AMPS}
            value={patch.oscA.amp as (typeof OSC_A_AMPS)[number]}
            onChange={(v) => updateOscA("amp", v)}
            formatValue={(v) => `${v.toFixed(2)}V`}
            disabled={disabled}
          />
          <RotaryKnob
            label="PHASE"
            ariaLabel="OSC A phase"
            options={PHASES}
            value={patch.oscA.phase as (typeof PHASES)[number]}
            onChange={(v) => updateOscA("phase", v)}
            formatValue={(v) => `${v}°`}
            disabled={disabled}
          />
        </div>
      </div>

      {/* OSC B */}
      <div className="rack-module">
        <div className="module-head">
          <h2 className="module-title">OSC B · Mix / Mod</h2>
          <div className="param-chips" role="group" aria-label="OSC B mode">
            {(["off", "add", "am"] as const).map((mode) => {
              const active = mode === "off" ? !patch.oscB.enabled : patch.oscB.enabled && patch.oscB.mixMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  className="param-chip"
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => setMixMode(mode)}
                >
                  {mode === "off" ? "OFF" : mode === "add" ? "+ADD" : "×AM"}
                </button>
              );
            })}
          </div>
        </div>

        <div
          className={`shape-row ${!patch.oscB.enabled ? "disabled-overlay" : ""}`}
          role="group"
          aria-label="OSC B waveform shape"
        >
          {SHAPES.map((shape) => (
            <button
              key={shape}
              type="button"
              className="shape-btn"
              aria-pressed={patch.oscB.shape === shape}
              disabled={disabled || !patch.oscB.enabled}
              onClick={() => {
                benchAudio.playSwitchClick();
                updateOscB("shape", shape);
              }}
            >
              {SHAPE_ICONS[shape]}
              <span>{shape}</span>
            </button>
          ))}
        </div>

        <div className="knob-grid">
          <RotaryKnob
            label="FREQ"
            ariaLabel="OSC B frequency"
            options={FREQS}
            value={patch.oscB.freq as (typeof FREQS)[number]}
            onChange={(v) => updateOscB("freq", v)}
            formatValue={(v) => `${v}×`}
            disabled={disabled || !patch.oscB.enabled}
            accent="amber"
          />
          <RotaryKnob
            label="AMP"
            ariaLabel="OSC B amplitude"
            options={OSC_B_AMPS}
            value={patch.oscB.amp as (typeof OSC_B_AMPS)[number]}
            onChange={(v) => updateOscB("amp", v)}
            formatValue={(v) => `${v.toFixed(2)}V`}
            disabled={disabled || !patch.oscB.enabled}
            accent="amber"
          />
          <RotaryKnob
            label="PHASE"
            ariaLabel="OSC B phase"
            options={PHASES}
            value={patch.oscB.phase as (typeof PHASES)[number]}
            onChange={(v) => updateOscB("phase", v)}
            formatValue={(v) => `${v}°`}
            disabled={disabled || !patch.oscB.enabled}
            accent="amber"
          />
        </div>
      </div>

      {/* Analog Conditioning Stage */}
      <div className="rack-module analog-module">
        <div className="module-head">
          <h2 className="module-title">Analog Stage</h2>
          <span className="badge amber">{patch.stage.toUpperCase()}</span>
        </div>

        <div className="stage-grid" role="group" aria-label="Analog conditioning stage">
          {STAGE_INFO.map((st) => {
            const tipId = `tip-${uidPrefix}-${st.id}`;
            return (
              <div key={st.id} className="stage-btn-cell">
                <button
                  type="button"
                  className="stage-btn"
                  aria-pressed={patch.stage === st.id}
                  disabled={disabled}
                  onClick={() => setStage(st.id)}
                >
                  {st.icon}
                  <span>{st.label}</span>
                </button>
                {showHints && (
                  <>
                    <button
                      type="button"
                      className="toggletip-btn"
                      aria-label={`About ${st.label}`}
                      {...({
                        interestfor: tipId,
                        popovertarget: tipId,
                        popovertargetaction: "show",
                      } as React.ButtonHTMLAttributes<HTMLButtonElement>)}
                    >
                      ?
                    </button>
                    <div
                      id={tipId}
                      role="tooltip"
                      {...({ popover: "hint" } as React.HTMLAttributes<HTMLDivElement>)}
                    >
                      <strong>{st.label}</strong>
                      <div>{st.desc}</div>
                      <code className="tip-formula">{st.formula}</code>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>

        <div className="stage-param-bar">
          <span className="knob-label">
            {patch.stage === "clip"
              ? "DIODE ±VCLIP"
              : patch.stage === "rc_lpf" || patch.stage === "rc_hpf"
              ? "CUTOFF fc"
              : "STAGE PARAM"}
          </span>
          {activeStageParamOptions ? (
            <div className="param-chips" role="group" aria-label="Analog stage parameter">
              {activeStageParamOptions.map((val) => (
                <button
                  key={val}
                  type="button"
                  className="param-chip"
                  aria-pressed={patch.stageParam === val}
                  disabled={disabled}
                  onClick={() => {
                    benchAudio.playDetentTick();
                    onChange({ ...patch, stageParam: val });
                  }}
                >
                  {patch.stage === "clip" ? `±${val}V` : `${val}×`}
                </button>
              ))}
            </div>
          ) : (
            <span className="mono" style={{ fontSize: "0.72rem", color: "var(--text-engraved)" }}>
              FIXED
            </span>
          )}
        </div>
      </div>

      {/* Output Stage */}
      <div className="rack-module output-module">
        <div className="output-group">
          <div>
            <h2 className="module-title">Output Conditioning</h2>
            <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
              Applied last: polarity inversion &amp; DC bias (essential for TX vs. Jammer cancellation)
            </span>
          </div>
        </div>

        <div className="output-group">
          <button
            type="button"
            className={`instrument-btn ${patch.invert ? "active-amber" : ""}`}
            aria-pressed={patch.invert}
            disabled={disabled}
            onClick={() => {
              benchAudio.playSwitchClick();
              onChange({ ...patch, invert: !patch.invert });
            }}
          >
            <span className="mono">{patch.invert ? "CH2 INV: −1" : "CH2 INV: +1"}</span>
          </button>

          <RotaryKnob
            label="DC BIAS"
            ariaLabel="Output DC offset"
            options={DC_OFFSETS}
            value={patch.dcOffset as (typeof DC_OFFSETS)[number]}
            onChange={(v) => onChange({ ...patch, dcOffset: v })}
            formatValue={(v) => `${v > 0 ? "+" : ""}${v.toFixed(2)}V`}
            disabled={disabled}
            accent="amber"
          />
        </div>
      </div>
    </section>
  );
}
