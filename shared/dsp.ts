import {
  CLIP_LEVELS,
  DC_OFFSETS,
  FREQS,
  LOCK_THRESHOLD_PCT,
  MIX_MODES,
  OSC_A_AMPS,
  OSC_B_AMPS,
  PHASES,
  RC_CUTOFFS,
  SAMPLE_COUNT,
  SHAPES,
  STAGES,
  type AnalogStage,
  type CaptureEval,
  type EvalMode,
  type MixMode,
  type RankTier,
  type SynthPatch,
  type SynthResult,
  type WaveShape,
} from "./types";

const TWO_PI = Math.PI * 2;
const PERIODIC_BINS = 32;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function snapTo(value: unknown, allowed: readonly number[], fallback: number): number {
  const num = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  let best = allowed[0];
  let bestDist = Math.abs(num - best);
  for (let i = 1; i < allowed.length; i++) {
    const dist = Math.abs(num - allowed[i]);
    if (dist < bestDist) {
      bestDist = dist;
      best = allowed[i];
    }
  }
  return best;
}

function snapEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function createDefaultPatch(): SynthPatch {
  return {
    oscA: { shape: "sine", freq: 1, amp: 1.0, phase: 0 },
    oscB: { enabled: false, mixMode: "add", shape: "sine", freq: 2, amp: 0.5, phase: 0 },
    stage: "bypass",
    stageParam: 1.0,
    invert: false,
    dcOffset: 0,
  };
}

export function getAllowedStageParams(stage: AnalogStage): readonly number[] {
  if (stage === "clip") return CLIP_LEVELS;
  if (stage === "rc_lpf" || stage === "rc_hpf") return RC_CUTOFFS;
  return [1];
}

export function validatePatch(raw: unknown): SynthPatch {
  const fallback = createDefaultPatch();
  if (!raw || typeof raw !== "object") return fallback;
  const obj = raw as Record<string, unknown>;
  const aRaw = (obj.oscA && typeof obj.oscA === "object" ? obj.oscA : {}) as Record<string, unknown>;
  const bRaw = (obj.oscB && typeof obj.oscB === "object" ? obj.oscB : {}) as Record<string, unknown>;

  const stage = snapEnum<AnalogStage>(obj.stage, STAGES, "bypass");
  const allowedParams = getAllowedStageParams(stage);
  const stageParam = snapTo(obj.stageParam, allowedParams, allowedParams[0]);
  const dcRaw = snapTo(obj.dcOffset, DC_OFFSETS, 0);

  return {
    oscA: {
      shape: snapEnum<WaveShape>(aRaw.shape, SHAPES, "sine"),
      freq: snapTo(aRaw.freq, FREQS, 1),
      amp: snapTo(aRaw.amp, OSC_A_AMPS, 1.0),
      phase: snapTo(aRaw.phase, PHASES, 0),
    },
    oscB: {
      enabled: Boolean(bRaw.enabled),
      mixMode: snapEnum<MixMode>(bRaw.mixMode, MIX_MODES, "add"),
      shape: snapEnum<WaveShape>(bRaw.shape, SHAPES, "sine"),
      freq: snapTo(bRaw.freq, FREQS, 2),
      amp: snapTo(bRaw.amp, OSC_B_AMPS, 0.5),
      phase: snapTo(bRaw.phase, PHASES, 0),
    },
    stage,
    stageParam,
    invert: Boolean(obj.invert),
    dcOffset: Object.is(dcRaw, -0) ? 0 : dcRaw,
  };
}

/**
 * In-place iterative Radix-2 Cooley-Tukey FFT/IFFT for power-of-2 length arrays.
 */
function transform(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 1 : -1) * TWO_PI) / len;
    const wLenRe = Math.cos(angle);
    const wLenIm = Math.sin(angle);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export function fft256(re: Float64Array, im: Float64Array): void {
  if (re.length !== SAMPLE_COUNT || im.length !== SAMPLE_COUNT) {
    throw new Error(`Expected length ${SAMPLE_COUNT}`);
  }
  transform(re, im, false);
}

export function ifft256(re: Float64Array, im: Float64Array): void {
  if (re.length !== SAMPLE_COUNT || im.length !== SAMPLE_COUNT) {
    throw new Error(`Expected length ${SAMPLE_COUNT}`);
  }
  transform(re, im, true);
}

export function oscSample(shape: WaveShape, cycles: number): number {
  const p = ((cycles % 1) + 1) % 1;
  switch (shape) {
    case "sine":
      return Math.sin(TWO_PI * p);
    case "square":
      return p < 0.5 ? 1 : -1;
    case "triangle":
      if (p < 0.25) return 4 * p;
      if (p < 0.75) return 2 - 4 * p;
      return 4 * p - 4;
    case "saw":
      return 2 * p - 1;
  }
}

export function rms(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, samples.length));
}

export function rmsDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum / Math.max(1, n));
}

export function synthesizePatch(rawPatch: SynthPatch): SynthResult {
  const patch = validatePatch(rawPatch);
  const re = new Float64Array(SAMPLE_COUNT);
  const im = new Float64Array(SAMPLE_COUNT);

  // 1. Oscillators + Mixer
  const aPhaseCycles = patch.oscA.phase / 360;
  const bPhaseCycles = patch.oscB.phase / 360;
  for (let n = 0; n < SAMPLE_COUNT; n++) {
    const t = n / SAMPLE_COUNT;
    const a = patch.oscA.amp * oscSample(patch.oscA.shape, patch.oscA.freq * t + aPhaseCycles);
    let x = a;
    if (patch.oscB.enabled) {
      const b = patch.oscB.amp * oscSample(patch.oscB.shape, patch.oscB.freq * t + bPhaseCycles);
      if (patch.oscB.mixMode === "add") {
        x = a + b;
      } else {
        x = a * (1 + 0.5 * b);
      }
    }
    re[n] = x;
  }

  // 2. Analog Stage
  switch (patch.stage) {
    case "half_rect":
      for (let n = 0; n < SAMPLE_COUNT; n++) {
        re[n] = re[n] > 0 ? re[n] : 0;
      }
      break;
    case "full_rect":
      for (let n = 0; n < SAMPLE_COUNT; n++) {
        re[n] = Math.abs(re[n]);
      }
      break;
    case "clip": {
      const vc = patch.stageParam;
      for (let n = 0; n < SAMPLE_COUNT; n++) {
        re[n] = clamp(re[n], -vc, vc);
      }
      break;
    }
    case "rc_lpf":
    case "rc_hpf": {
      const fc = Math.max(0.5, patch.stageParam);
      fft256(re, im);
      for (let k = 0; k < SAMPLE_COUNT; k++) {
        const f = k <= SAMPLE_COUNT / 2 ? k : k - SAMPLE_COUNT;
        const r = f / fc;
        const denom = 1 + r * r;
        const xr = re[k];
        const xi = im[k];
        if (patch.stage === "rc_lpf") {
          // H(f) = 1 / (1 + jr) = (1 - jr) / (1 + r^2)
          re[k] = (xr + xi * r) / denom;
          im[k] = (xi - xr * r) / denom;
        } else {
          // H(f) = jr / (1 + jr) = (r^2 + jr) / (1 + r^2)
          const r2 = r * r;
          re[k] = (xr * r2 - xi * r) / denom;
          im[k] = (xr * r + xi * r2) / denom;
        }
      }
      ifft256(re, im);
      break;
    }
    case "bypass":
    default:
      break;
  }

  // 3. Output Inversion & DC Bias
  const polarity = patch.invert ? -1 : 1;
  const samples: number[] = new Array(SAMPLE_COUNT);
  let minV = Infinity;
  let maxV = -Infinity;
  let sum = 0;
  let sqSum = 0;
  let peakAbs = 0;

  for (let n = 0; n < SAMPLE_COUNT; n++) {
    const y = polarity * re[n] + patch.dcOffset;
    samples[n] = Math.round(y * 10000) / 10000;
    if (y < minV) minV = y;
    if (y > maxV) maxV = y;
    sum += y;
    sqSum += y * y;
    const ay = Math.abs(y);
    if (ay > peakAbs) peakAbs = ay;
  }

  // 4. Spectrum & PeriodicWave coefficients
  const specRe = new Float64Array(SAMPLE_COUNT);
  const specIm = new Float64Array(SAMPLE_COUNT);
  for (let n = 0; n < SAMPLE_COUNT; n++) {
    specRe[n] = polarity * re[n] + patch.dcOffset;
  }
  fft256(specRe, specIm);

  const spectrum: number[] = new Array(9);
  spectrum[0] = Math.round((Math.hypot(specRe[0], specIm[0]) / SAMPLE_COUNT) * 1000) / 1000;
  for (let k = 1; k <= 8; k++) {
    spectrum[k] = Math.round(((2 * Math.hypot(specRe[k], specIm[k])) / SAMPLE_COUNT) * 1000) / 1000;
  }

  // Web Audio PeriodicWave maps sum(real[k]*cos + imag[k]*sin) where DFT gives X[k] = Re - j*Im
  // Wait: x[n] = (1/N) X[0] + sum_{k>=1} (2/N)*(Re(X[k])*cos(2πkn/N) - Im(X[k])*sin(2πkn/N))
  const fftRe: number[] = new Array(PERIODIC_BINS).fill(0);
  const fftIm: number[] = new Array(PERIODIC_BINS).fill(0);
  fftRe[0] = specRe[0] / SAMPLE_COUNT;
  for (let k = 1; k < PERIODIC_BINS; k++) {
    fftRe[k] = Math.round(((2 * specRe[k]) / SAMPLE_COUNT) * 10000) / 10000;
    fftIm[k] = Math.round(((-2 * specIm[k]) / SAMPLE_COUNT) * 10000) / 10000;
  }

  return {
    samples,
    spectrum,
    fftRe,
    fftIm,
    rms: Math.round(Math.sqrt(sqSum / SAMPLE_COUNT) * 10000) / 10000,
    vpp: Math.round((maxV - minV) * 10000) / 10000,
    dcMean: Math.round((sum / SAMPLE_COUNT) * 10000) / 10000,
    peakAbs: Math.round(peakAbs * 10000) / 10000,
  };
}

export function evaluateCapture(
  target: Pick<SynthResult, "samples" | "rms" | "vpp" | "dcMean">,
  player: Pick<SynthResult, "samples" | "rms" | "vpp" | "dcMean">,
  mode: EvalMode = "match"
): CaptureEval {
  const n = target.samples.length;
  const residual: number[] = new Array(n);
  let errSq = 0;

  for (let i = 0; i < n; i++) {
    const r = mode === "jam" ? target.samples[i] + player.samples[i] : target.samples[i] - player.samples[i];
    residual[i] = Math.round(r * 10000) / 10000;
    errSq += r * r;
  }

  const rmsErrorRaw = Math.sqrt(errSq / n);
  const rmsRef = Math.max(0.35, target.rms);
  const matchRaw = clamp(100 * (1 - rmsErrorRaw / (1.45 * rmsRef)), 0, 100);
  const matchPct = Math.round(matchRaw * 10) / 10;

  const attenuationDb =
    rmsErrorRaw < 1e-4
      ? -60
      : Math.round(clamp(20 * Math.log10(rmsErrorRaw / rmsRef), -60, 20) * 10) / 10;

  const dcDelta =
    mode === "jam"
      ? Math.round((player.dcMean + target.dcMean) * 100) / 100
      : Math.round((player.dcMean - target.dcMean) * 100) / 100;

  return {
    mode,
    matchPct,
    rmsError: Math.round(rmsErrorRaw * 1000) / 1000,
    attenuationDb,
    dcDelta: Object.is(dcDelta, -0) ? 0 : dcDelta,
    vppTarget: Math.round(target.vpp * 100) / 100,
    vppPlayer: Math.round(player.vpp * 100) / 100,
    residual,
    isLocked: matchPct >= LOCK_THRESHOLD_PCT,
  };
}

export function invertPatchForJam(rawPatch: SynthPatch): SynthPatch {
  const p = validatePatch(rawPatch);
  const negDc = p.dcOffset === 0 ? 0 : -p.dcOffset;
  return {
    ...p,
    oscA: { ...p.oscA },
    oscB: { ...p.oscB },
    invert: !p.invert,
    dcOffset: negDc,
  };
}

export function scoreStage(
  matchPct: number,
  isLocked: boolean,
  capturesUsed: number,
  usedFft: boolean,
  elapsedMs: number
): number {
  const base = Math.round(matchPct * 6.5);
  let captureBonus = 0;
  if (isLocked) {
    if (capturesUsed <= 1) captureBonus = 250;
    else if (capturesUsed === 2) captureBonus = 180;
    else if (capturesUsed === 3) captureBonus = 120;
    else if (capturesUsed === 4) captureBonus = 60;
    else captureBonus = 20;
  }
  const puristBonus = isLocked && !usedFft ? 50 : 0;
  const speedBonus = isLocked ? Math.round(clamp(50 - elapsedMs / 1800, 0, 50)) : 0;
  return clamp(base + captureBonus + puristBonus + speedBonus, 0, 1000);
}

export function getRankTier(totalScore: number): RankTier {
  if (totalScore >= 2800) return "Golden Silicon";
  if (totalScore >= 2500) return "Phase Locked";
  if (totalScore >= 2100) return "Critically Damped";
  if (totalScore >= 1650) return "Stable";
  if (totalScore >= 1000) return "Open Loop";
  return "Noise Floor";
}

export function formatPatchSummary(patch: SynthPatch): string {
  const p = validatePatch(patch);
  const oscA = `${p.oscA.freq}× ${p.oscA.shape.toUpperCase()} ${p.oscA.amp.toFixed(2)}V @${p.oscA.phase}°`;
  const parts = [oscA];
  if (p.oscB.enabled) {
    const mix = p.oscB.mixMode === "am" ? "×AM" : "+ADD";
    parts.push(`${mix} ${p.oscB.freq}× ${p.oscB.shape.toUpperCase()} ${p.oscB.amp.toFixed(2)}V @${p.oscB.phase}°`);
  }
  if (p.stage !== "bypass") {
    const labelMap: Record<AnalogStage, string> = {
      bypass: "BYPASS",
      half_rect: "HALF-RECT",
      full_rect: "FULL-RECT",
      clip: `CLIP ±${p.stageParam.toFixed(2)}V`,
      rc_lpf: `RC LPF fc=${p.stageParam}×`,
      rc_hpf: `RC HPF fc=${p.stageParam}×`,
    };
    parts.push(labelMap[p.stage]);
  }
  if (p.invert) parts.push("INV");
  if (p.dcOffset !== 0) {
    parts.push(`DC ${p.dcOffset > 0 ? "+" : ""}${p.dcOffset.toFixed(2)}V`);
  }
  return parts.join(" → ");
}

export function isValidTxSignal(synth: SynthResult): { valid: boolean; reason?: string } {
  if (synth.rms < 0.4) {
    return { valid: false, reason: "Signal RMS too weak (need ≥ 0.40V RMS)." };
  }
  if (synth.peakAbs > 3.2) {
    return { valid: false, reason: "Signal exceeds rail limit (max ±3.20V peak)." };
  }
  return { valid: true };
}
