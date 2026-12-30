import { rmsDiff, synthesizePatch } from "./dsp";
import {
  CLIP_LEVELS,
  LAUNCH_DATE,
  OSC_A_AMPS,
  OSC_B_AMPS,
  PHASES,
  RC_CUTOFFS,
  type AnalogStage,
  type DailySignalPublic,
  type DailySignalTarget,
  type DifficultyTier,
  type RankTier,
  type SynthPatch,
  type VerifiedStageResult,
  type WaveShape,
} from "./types";

const MS_PER_DAY = 86_400_000;

export function getUtcDateKey(offsetDays = 0, nowMs = Date.now()): string {
  const d = new Date(nowMs + offsetDays * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function isValidDateKey(key: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const parsed = Date.parse(`${key}T00:00:00Z`);
  return Number.isFinite(parsed) && getUtcDateKey(0, parsed) === key;
}

export function getDayNumber(dateKey: string): number {
  const launch = Date.parse(`${LAUNCH_DATE}T00:00:00Z`);
  const target = Date.parse(`${dateKey}T00:00:00Z`);
  return Math.max(1, Math.floor((target - launch) / MS_PER_DAY) + 1);
}

export function getArchiveDateKeys(days = 7, nowMs = Date.now()): string[] {
  const keys: string[] = [];
  for (let i = 0; i < days; i++) {
    keys.push(getUtcDateKey(-i, nowMs));
  }
  return keys;
}

export function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

function isStageVisiblyEffective(patch: SynthPatch): boolean {
  const synth = synthesizePatch(patch);
  if (synth.rms < 0.4 || synth.peakAbs > 3.2) return false;

  if (patch.oscB.enabled) {
    const withoutB: SynthPatch = { ...patch, oscB: { ...patch.oscB, enabled: false } };
    if (rmsDiff(synth.samples, synthesizePatch(withoutB).samples) < 0.18) {
      return false;
    }
  }

  if (patch.stage !== "bypass") {
    const withoutStage: SynthPatch = { ...patch, stage: "bypass", stageParam: 1 };
    if (rmsDiff(synth.samples, synthesizePatch(withoutStage).samples) < 0.18) {
      return false;
    }
  }

  return true;
}

function buildWarmupCandidate(rng: () => number): SynthPatch {
  const shape = pick<WaveShape>(rng, ["sine", "square", "triangle", "saw"]);
  const freq = pick(rng, [1, 2, 3]);
  const amp = pick(rng, [1.0, 1.25, 1.5, 1.75]);
  const phase = pick(rng, [0, 45, 90, 135, 180, 270]);
  const mode = pick(rng, ["half_rect", "full_rect", "clip", "rc_lpf", "dc"] as const);

  let stage: AnalogStage = "bypass";
  let stageParam = 1;
  let dcOffset = 0;

  if (mode === "dc") {
    dcOffset = pick(rng, [-0.75, -0.5, -0.25, 0.25, 0.5, 0.75]);
  } else if (mode === "clip") {
    stage = "clip";
    stageParam = pick(rng, [0.5, 0.75, 1.0]);
  } else if (mode === "rc_lpf") {
    stage = "rc_lpf";
    stageParam = pick(rng, [1, 2, 3]);
  } else {
    stage = mode;
  }

  return {
    oscA: { shape: mode === "rc_lpf" ? pick(rng, ["square", "saw"] as const) : shape, freq, amp, phase },
    oscB: { enabled: false, mixMode: "add", shape: "sine", freq: 2, amp: 0.5, phase: 0 },
    stage,
    stageParam,
    invert: false,
    dcOffset,
  };
}

function buildHarmonicCandidate(rng: () => number): SynthPatch {
  const mixMode = pick(rng, ["add", "add", "am"] as const);
  if (mixMode === "am") {
    return {
      oscA: {
        shape: pick(rng, ["sine", "triangle"] as const),
        freq: pick(rng, [3, 4, 5, 6]),
        amp: pick(rng, [1.0, 1.25, 1.5]),
        phase: pick(rng, [0, 90, 180]),
      },
      oscB: {
        enabled: true,
        mixMode: "am",
        shape: pick(rng, ["sine", "triangle"] as const),
        freq: pick(rng, [1, 2]),
        amp: pick(rng, [0.75, 1.0, 1.25, 1.5]),
        phase: pick(rng, [0, 90, 180, 270]),
      },
      stage: "bypass",
      stageParam: 1,
      invert: false,
      dcOffset: pick(rng, [-0.25, 0, 0, 0.25]),
    };
  }

  const freqA = pick(rng, [1, 2]);
  const freqB = pick(rng, [2, 3, 4, 5].filter((f) => f !== freqA));
  return {
    oscA: {
      shape: pick(rng, ["sine", "triangle", "square", "saw"] as const),
      freq: freqA,
      amp: pick(rng, [0.75, 1.0, 1.25, 1.5]),
      phase: pick(rng, PHASES),
    },
    oscB: {
      enabled: true,
      mixMode: "add",
      shape: pick(rng, ["sine", "square", "triangle"] as const),
      freq: freqB,
      amp: pick(rng, [0.5, 0.75, 1.0]),
      phase: pick(rng, PHASES),
    },
    stage: "bypass",
    stageParam: 1,
    invert: false,
    dcOffset: 0,
  };
}

function buildBlackBoxCandidate(rng: () => number): SynthPatch {
  const mixMode = pick(rng, ["add", "add", "am"] as const);
  const stage = pick<AnalogStage>(rng, ["half_rect", "full_rect", "clip", "rc_lpf", "rc_hpf"]);
  const stageParam =
    stage === "clip"
      ? pick(rng, CLIP_LEVELS)
      : stage === "rc_lpf" || stage === "rc_hpf"
      ? pick(rng, RC_CUTOFFS)
      : 1;

  const freqA = mixMode === "am" ? pick(rng, [4, 5, 6]) : pick(rng, [1, 2]);
  const freqB = mixMode === "am" ? pick(rng, [1, 2]) : pick(rng, [2, 3, 4].filter((f) => f !== freqA));
  const shapeA: WaveShape =
    stage === "rc_lpf"
      ? pick(rng, ["square", "saw"] as const)
      : stage === "rc_hpf"
      ? pick(rng, ["square", "saw", "triangle"] as const)
      : pick(rng, ["sine", "square", "triangle", "saw"] as const);

  return {
    oscA: {
      shape: shapeA,
      freq: freqA,
      amp: pick(rng, OSC_A_AMPS.filter((v) => v >= 0.75 && v <= 1.75)),
      phase: pick(rng, PHASES),
    },
    oscB: {
      enabled: true,
      mixMode,
      shape: pick(rng, ["sine", "triangle", "square"] as const),
      freq: freqB,
      amp: pick(rng, OSC_B_AMPS.filter((v) => v >= 0.5 && v <= 1.25)),
      phase: pick(rng, PHASES),
    },
    stage,
    stageParam,
    invert: rng() < 0.25,
    dcOffset: pick(rng, [-0.5, -0.25, 0, 0.25, 0.5]),
  };
}

export function generateValidPatch(difficulty: DifficultyTier, seed: number): SynthPatch {
  const rng = mulberry32(seed);
  for (let attempt = 0; attempt < 150; attempt++) {
    const candidate =
      difficulty === "warmup"
        ? buildWarmupCandidate(rng)
        : difficulty === "harmonic"
        ? buildHarmonicCandidate(rng)
        : buildBlackBoxCandidate(rng);
    if (isStageVisiblyEffective(candidate)) {
      return candidate;
    }
  }
  // Guaranteed safe fallback patch per tier
  if (difficulty === "warmup") {
    return {
      oscA: { shape: "square", freq: 1, amp: 1.5, phase: 0 },
      oscB: { enabled: false, mixMode: "add", shape: "sine", freq: 2, amp: 0.5, phase: 0 },
      stage: "rc_lpf",
      stageParam: 2,
      invert: false,
      dcOffset: 0,
    };
  }
  if (difficulty === "harmonic") {
    return {
      oscA: { shape: "sine", freq: 1, amp: 1.25, phase: 0 },
      oscB: { enabled: true, mixMode: "add", shape: "sine", freq: 3, amp: 0.75, phase: 90 },
      stage: "bypass",
      stageParam: 1,
      invert: false,
      dcOffset: 0,
    };
  }
  return {
    oscA: { shape: "saw", freq: 1, amp: 1.5, phase: 0 },
    oscB: { enabled: true, mixMode: "add", shape: "sine", freq: 2, amp: 0.75, phase: 90 },
    stage: "clip",
    stageParam: 1.0,
    invert: false,
    dcOffset: 0.25,
  };
}

export function generateRandomSignal(difficulty: DifficultyTier, seedNum: number): DailySignalTarget {
  const patch = generateValidPatch(difficulty, seedNum);
  const synth = synthesizePatch(patch);
  const metaMap: Record<DifficultyTier, { title: string; subtitle: string; hintTags: string[] }> = {
    warmup: {
      title: "WARM-UP",
      subtitle: "Single oscillator + one shaping stage or DC bias",
      hintTags: ["OSC A", "SINGLE STAGE"],
    },
    harmonic: {
      title: "HARMONIC",
      subtitle: "Dual-oscillator synthesis (ADD harmonic or AM envelope)",
      hintTags: ["OSC A + B", "ADD / AM"],
    },
    blackbox: {
      title: "BLACK BOX",
      subtitle: "Dual oscillator + nonlinear/RC analog stage + bias",
      hintTags: ["OSC A + B", "ANALOG STAGE", "DC BIAS"],
    },
  };
  const info = metaMap[difficulty];
  return {
    meta: {
      index: 0,
      id: `${difficulty}-${seedNum >>> 0}`,
      title: info.title,
      difficulty,
      subtitle: info.subtitle,
      hintTags: info.hintTags,
    },
    patch,
    synth,
  };
}

export function getDailySignals(dateKey: string): DailySignalTarget[] {
  const tiers: DifficultyTier[] = ["warmup", "harmonic", "blackbox"];
  return tiers.map((tier, index) => {
    const seed = hashSeed(`phaselock:daily:${dateKey}:${tier}:${index}`);
    const generated = generateRandomSignal(tier, seed);
    return {
      ...generated,
      meta: {
        ...generated.meta,
        index,
        id: `${dateKey}-S${index + 1}`,
        title: `S${index + 1}: ${generated.meta.title}`,
      },
    };
  });
}

export function toPublicSignal(target: DailySignalTarget): DailySignalPublic {
  return {
    meta: target.meta,
    samples: target.synth.samples,
    spectrum: target.synth.spectrum,
    fftRe: target.synth.fftRe,
    fftIm: target.synth.fftIm,
    rms: target.synth.rms,
    vpp: target.synth.vpp,
    dcMean: target.synth.dcMean,
  };
}

export function buildShareCard(
  dateKey: string,
  dayNumber: number,
  stages: VerifiedStageResult[],
  totalScore: number,
  rankTier: RankTier
): string {
  const lines = stages.map((st, idx) => {
    const blocks = st.isLocked
      ? "🟩".repeat(Math.max(1, 6 - st.capturesUsed)) + "⬛".repeat(Math.max(0, st.capturesUsed - 1))
      : st.matchPct >= 80
      ? "🟨🟨🟨⬛⬛"
      : "🟥🟥⬛⬛⬛";
    const status = st.isLocked ? `LOCK ${st.capturesUsed}/5` : `${st.matchPct.toFixed(1)}%`;
    const fftTag = st.usedFft ? " [FFT]" : "";
    return `S${idx + 1} ${blocks} ${status}${fftTag}`;
  });
  return [
    `PHASELOCK #${dayNumber} (${dateKey})`,
    `${totalScore} / 3000 · ${rankTier}`,
    ...lines,
  ].join("\n");
}
