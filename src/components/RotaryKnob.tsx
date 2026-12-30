import { useRef } from "react";
import { benchAudio } from "../engine/audioSynth";

interface RotaryKnobProps<T extends number> {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
  formatValue: (v: T) => string;
  disabled?: boolean;
  accent?: "green" | "amber";
  ariaLabel?: string;
}

export function RotaryKnob<T extends number>({
  label,
  options,
  value,
  onChange,
  formatValue,
  disabled = false,
  accent = "green",
  ariaLabel,
}: RotaryKnobProps<T>) {
  const dragStartRef = useRef<{ y: number; index: number } | null>(null);
  const currentIdx = Math.max(0, options.indexOf(value));
  const maxIdx = Math.max(1, options.length - 1);
  const deg = -135 + (currentIdx / maxIdx) * 270;

  const commitIndex = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(options.length - 1, nextIdx));
    if (clamped !== currentIdx) {
      benchAudio.playDetentTick();
      onChange(options[clamped]);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { y: e.clientY, index: currentIdx };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || disabled) return;
    const deltaY = dragStartRef.current.y - e.clientY;
    const steps = Math.round(deltaY / 16);
    commitIndex(dragStartRef.current.index + steps);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartRef.current) {
      dragStartRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    commitIndex(currentIdx + (e.deltaY < 0 ? 1 : -1));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (e.key === "ArrowUp" || e.key === "ArrowRight") {
      e.preventDefault();
      commitIndex(currentIdx + 1);
    } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
      e.preventDefault();
      commitIndex(currentIdx - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      commitIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      commitIndex(options.length - 1);
    }
  };

  return (
    <div className={`knob-wrap ${accent === "amber" ? "amber" : ""}`}>
      <span className="knob-label">{label}</span>
      <div className="knob-dial-row">
        <button
          type="button"
          className="knob-nudge"
          disabled={disabled || currentIdx <= 0}
          aria-label={`Decrease ${ariaLabel ?? label}`}
          onClick={() => commitIndex(currentIdx - 1)}
        >
          −
        </button>

        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={ariaLabel ?? label}
          aria-disabled={disabled ? "true" : undefined}
          aria-valuemin={0}
          aria-valuemax={options.length - 1}
          aria-valuenow={currentIdx}
          aria-valuetext={formatValue(options[currentIdx])}
          className="knob-dial"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
        >
          <span
            className="knob-indicator"
            style={{ "--knob-deg": `${deg}deg` } as React.CSSProperties}
          />
        </div>

        <button
          type="button"
          className="knob-nudge"
          disabled={disabled || currentIdx >= options.length - 1}
          aria-label={`Increase ${ariaLabel ?? label}`}
          onClick={() => commitIndex(currentIdx + 1)}
        >
          +
        </button>
      </div>
      <span className="knob-readout">{formatValue(options[currentIdx])}</span>
    </div>
  );
}
