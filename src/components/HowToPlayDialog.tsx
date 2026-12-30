import { useEffect, useRef } from "react";

interface HowToPlayDialogProps {
  open: boolean;
  onClose: () => void;
}

export function HowToPlayDialog({ open, onClose }: HowToPlayDialogProps) {
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      id="how-to-play-dialog"
      aria-labelledby="how-to-play-title"
      onClose={() => {
        if (ref.current) ref.current.returnValue = "";
        onClose();
      }}
      {...({ closedby: "any" } as React.DialogHTMLAttributes<HTMLDialogElement>)}
    >
      <div className="dialog-header">
        <h1 id="how-to-play-title">Operator Manual</h1>
        <form method="dialog">
          <button type="submit" className="instrument-btn">
            Close
          </button>
        </form>
      </div>

      <div className="dialog-body">
        <p>
          <strong>PHASELOCK</strong> is a daily dual-trace oscilloscope reconstruction game. Match the
          mystery <strong style={{ color: "var(--ch1-amber)" }}>CH1 Amber</strong> waveform using your{" "}
          <strong style={{ color: "var(--ch2-green)" }}>CH2 Green</strong> bench synthesizer.
        </p>

        <div className="inline-notice">
          <strong>Daily Calibration (3 Signals)</strong>
          <ul>
            <li><strong>S1 Warm-Up:</strong> Single oscillator + one shaping stage or DC bias.</li>
            <li><strong>S2 Harmonic:</strong> Dual oscillators summed (<code>+ADD</code>) or amplitude-modulated (<code>×AM</code>).</li>
            <li><strong>S3 Black Box:</strong> Full signal chain with nonlinear/RC filter + DC offset.</li>
            <li>Hit <strong>≥ 97.5% MATCH</strong> within <strong>5 Captures</strong> to lock each signal.</li>
          </ul>
        </div>

        <div className="inline-notice">
          <strong>Smart Diagnostics</strong>
          <ul>
            <li><strong>MATH CH1−CH2 (Red):</strong> Shows the exact error left to cancel out.</li>
            <li><strong>DC Δ:</strong> Tells you how far off your vertical offset is.</li>
            <li><strong>FFT PEEK (1×):</strong> Reveals harmonic magnitude bins (<code>DC, 1f..8f</code>). Saving it earns a +50 Purist bonus.</li>
            <li><strong>Audio Monitor:</strong> Opt-in synthesized tones so you can hear harmonic timbres align.</li>
          </ul>
        </div>

        <div className="inline-notice">
          <strong>Multiplayer: 1v1 TX vs. Jammer</strong>
          <p style={{ marginTop: 4 }}>
            Take turns transmitting a valid signal (25s), then try to <strong>flatten your rival’s wave to 0V</strong>{" "}
            by building its <strong>180° inverse</strong> (<code>CH1 + CH2 ≈ 0</code>, measured in dB attenuation).
            Remember the <strong>CH2 INV (−1)</strong> polarity switch and negate the DC bias!
          </p>
        </div>
      </div>

      <div className="dialog-footer">
        <form method="dialog">
          <button type="submit" className="instrument-btn primary-action" autoFocus>
            BACK TO BENCH
          </button>
        </form>
      </div>
    </dialog>
  );
}
