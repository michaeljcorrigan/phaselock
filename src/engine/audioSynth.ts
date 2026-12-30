import type { EvalMode, SynthResult } from "../../shared/types";

const BASE_FREQ_HZ = 220;

class BenchAudioSynth {
  private ctx: AudioContext | null = null;
  private enabled = false;
  private monitorOsc: OscillatorNode | null = null;
  private monitorGain: GainNode | null = null;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(next: boolean): void {
    this.enabled = next;
    if (next) {
      this.ensureContext();
      this.playSwitchClick();
    } else {
      this.stopMonitor();
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      this.ctx = new AudioCtor();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private buildWave(ctx: AudioContext, fftRe: number[], fftIm: number[]): PeriodicWave {
    const real = new Float32Array(fftRe.length);
    const imag = new Float32Array(fftIm.length);
    real[0] = 0; // Strip DC in speaker output
    imag[0] = 0;
    for (let k = 1; k < fftRe.length; k++) {
      real[k] = fftRe[k] ?? 0;
      imag[k] = fftIm[k] ?? 0;
    }
    return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  }

  public playDetentTick(): void {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(1150, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.018);
    gain.gain.setValueAtTime(0.035, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.02);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.022);
  }

  public playSwitchClick(): void {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.028);
    gain.gain.setValueAtTime(0.04, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.032);
  }

  public previewCapture(
    target: Pick<SynthResult, "fftRe" | "fftIm">,
    player: Pick<SynthResult, "fftRe" | "fftIm">,
    mode: EvalMode
  ): void {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Audition CH1 -> CH2 (or combined sum in Jam mode)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.setPeriodicWave(this.buildWave(ctx, target.fftRe, target.fftIm));
    osc1.frequency.setValueAtTime(BASE_FREQ_HZ, now);
    gain1.gain.setValueAtTime(0.001, now);
    gain1.gain.linearRampToValueAtTime(0.09, now + 0.03);
    gain1.gain.linearRampToValueAtTime(mode === "jam" ? 0.07 : 0.0001, now + 0.28);
    osc1.connect(gain1).connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + (mode === "jam" ? 0.56 : 0.3));

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.setPeriodicWave(this.buildWave(ctx, player.fftRe, player.fftIm));
    osc2.frequency.setValueAtTime(BASE_FREQ_HZ, now + 0.26);
    gain2.gain.setValueAtTime(0.001, now + 0.26);
    gain2.gain.linearRampToValueAtTime(0.09, now + 0.29);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.56);
    osc2.connect(gain2).connect(ctx.destination);
    osc2.start(now + 0.26);
    osc2.stop(now + 0.58);
  }

  public playLockChime(): void {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      const t = now + i * 0.06;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.07, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  public updateMonitor(synth: Pick<SynthResult, "fftRe" | "fftIm">): void {
    if (!this.enabled || !this.monitorOsc || !this.ctx) return;
    this.monitorOsc.setPeriodicWave(this.buildWave(this.ctx, synth.fftRe, synth.fftIm));
  }

  public stopMonitor(): void {
    if (this.monitorOsc) {
      try {
        this.monitorOsc.stop();
        this.monitorOsc.disconnect();
      } catch {
        // ignore
      }
      this.monitorOsc = null;
    }
    if (this.monitorGain) {
      this.monitorGain.disconnect();
      this.monitorGain = null;
    }
  }
}

export const benchAudio = new BenchAudioSynth();
