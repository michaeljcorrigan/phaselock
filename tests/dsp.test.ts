import { describe, expect, it } from "vitest";
import {
  buildShareCard,
  getDailySignals,
  getDayNumber,
  getUtcDateKey,
  isValidDateKey,
} from "../shared/dailyGenerator";
import {
  createDefaultPatch,
  evaluateCapture,
  fft256,
  ifft256,
  invertPatchForJam,
  rmsDiff,
  scoreStage,
  synthesizePatch,
  validatePatch,
} from "../shared/dsp";
import { SAMPLE_COUNT, type SynthPatch } from "../shared/types";

describe("DSP Engine", () => {
  it("performs FFT -> IFFT round-trip within 1e-10 error", () => {
    const re = new Float64Array(SAMPLE_COUNT);
    const im = new Float64Array(SAMPLE_COUNT);
    const orig = new Float64Array(SAMPLE_COUNT);
    for (let n = 0; n < SAMPLE_COUNT; n++) {
      const t = n / SAMPLE_COUNT;
      const v = 1.2 * Math.sin(2 * Math.PI * t) - 0.55 * Math.cos(2 * Math.PI * 3 * t) + 0.35;
      re[n] = v;
      orig[n] = v;
    }
    fft256(re, im);
    ifft256(re, im);
    let maxErr = 0;
    for (let n = 0; n < SAMPLE_COUNT; n++) {
      maxErr = Math.max(maxErr, Math.abs(re[n] - orig[n]), Math.abs(im[n]));
    }
    expect(maxErr).toBeLessThan(1e-10);
  });

  it("models RC low-pass DC preservation and exact harmonic attenuation", () => {
    const base: SynthPatch = {
      oscA: { shape: "sine", freq: 3, amp: 1.0, phase: 0 },
      oscB: { enabled: false, mixMode: "add", shape: "sine", freq: 1, amp: 0.5, phase: 0 },
      stage: "rc_lpf",
      stageParam: 1,
      invert: false,
      dcOffset: 0.5,
    };
    const res = synthesizePatch(base);
    // DC preserved at 0.5V
    expect(Math.abs(res.dcMean - 0.5)).toBeLessThan(1e-3);
    // |H(3/1)| = 1 / sqrt(1 + 9) = 0.3162
    expect(Math.abs(res.spectrum[3] - 1 / Math.sqrt(10))).toBeLessThan(1e-2);
  });

  it("models RC high-pass stripping DC offset cleanly before output bias", () => {
    const patch: SynthPatch = {
      oscA: { shape: "square", freq: 1, amp: 1.0, phase: 0 },
      oscB: { enabled: false, mixMode: "add", shape: "sine", freq: 2, amp: 0.5, phase: 0 },
      stage: "full_rect",
      stageParam: 1,
      invert: false,
      dcOffset: 0,
    };
    // Direct RC HPF on a half-rectified signal (which has DC) must yield zero DC
    const hpfOnBias: SynthPatch = {
      ...patch,
      stage: "rc_hpf",
      stageParam: 1,
      oscB: { enabled: true, mixMode: "add", shape: "sine", freq: 1, amp: 0.5, phase: 0 },
    };
    expect(Math.abs(synthesizePatch(hpfOnBias).dcMean)).toBeLessThan(1e-3);
  });

  it("computes exact half-wave, full-wave rectifier, and diode clipper outputs", () => {
    const half = synthesizePatch({
      ...createDefaultPatch(),
      oscA: { shape: "sine", freq: 1, amp: 1.0, phase: 0 },
      stage: "half_rect",
    });
    expect(Math.min(...half.samples)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...half.samples)).toBeCloseTo(1.0, 2);

    const full = synthesizePatch({
      ...createDefaultPatch(),
      oscA: { shape: "sine", freq: 1, amp: 1.0, phase: 0 },
      stage: "full_rect",
    });
    expect(Math.min(...full.samples)).toBeGreaterThanOrEqual(0);
    expect(full.dcMean).toBeCloseTo(2 / Math.PI, 2);

    const clip = synthesizePatch({
      ...createDefaultPatch(),
      oscA: { shape: "sine", freq: 1, amp: 1.5, phase: 0 },
      stage: "clip",
      stageParam: 0.75,
    });
    expect(Math.max(...clip.samples)).toBeCloseTo(0.75, 3);
    expect(Math.min(...clip.samples)).toBeCloseTo(-0.75, 3);
  });

  it("guarantees exact 100.0% destructive jamming via invertPatchForJam on all stage types", () => {
    const cases: SynthPatch[] = [
      { ...createDefaultPatch(), stage: "half_rect", dcOffset: 0.5 },
      { ...createDefaultPatch(), stage: "full_rect", dcOffset: -0.75, oscA: { shape: "saw", freq: 2, amp: 1.5, phase: 45 } },
      { ...createDefaultPatch(), stage: "clip", stageParam: 0.75, dcOffset: 0.25 },
      { ...createDefaultPatch(), stage: "rc_lpf", stageParam: 2, invert: true, dcOffset: -0.5 },
      { ...createDefaultPatch(), stage: "rc_hpf", stageParam: 3, dcOffset: 1.0 },
    ];
    for (const p of cases) {
      const target = synthesizePatch(p);
      const jam = synthesizePatch(invertPatchForJam(p));
      const evalRes = evaluateCapture(target, jam, "jam");
      expect(evalRes.matchPct).toBe(100);
      expect(evalRes.attenuationDb).toBe(-60);
      expect(evalRes.isLocked).toBe(true);
    }
  });

  it("sanitizes invalid out-of-range patches onto engineering detents", () => {
    const sanitized = validatePatch({
      oscA: { shape: "triangle", freq: 99, amp: 100, phase: 12 },
      oscB: { enabled: 1, mixMode: "invalid", shape: "saw", freq: -3, amp: 0.6, phase: 185 },
      stage: "rc_lpf",
      stageParam: 99,
      invert: true,
      dcOffset: 5,
    });
    expect(sanitized.oscA.freq).toBe(6);
    expect(sanitized.oscA.amp).toBe(2.0);
    expect(sanitized.oscA.phase).toBe(0);
    expect(sanitized.oscB.mixMode).toBe("add");
    expect(sanitized.oscB.freq).toBe(1);
    expect(sanitized.oscB.amp).toBe(0.5);
    expect(sanitized.oscB.phase).toBe(180);
    expect(sanitized.stageParam).toBe(4);
    expect(sanitized.dcOffset).toBe(1.0);
  });

  it("scores locks with capture, purist, and speed bonuses capped at 1000", () => {
    expect(scoreStage(100, true, 1, false, 1000)).toBe(999);
    expect(scoreStage(100, true, 1, false, 0)).toBe(1000);
    expect(scoreStage(80, false, 5, true, 30000)).toBe(520);
  });
});

describe("Daily Generator", () => {
  it("validates date keys and computes deterministic day numbers", () => {
    expect(isValidDateKey("2026-12-30")).toBe(true);
    expect(isValidDateKey("2026-02-30")).toBe(false);
    expect(isValidDateKey("not-a-date")).toBe(false);
    expect(getDayNumber("2026-12-30")).toBe(1);
    expect(getDayNumber("2026-12-31")).toBe(2);
  });

  it("produces identical deterministic signals for the same date and passes invariants for 30 days", () => {
    const startMs = Date.parse("2026-12-30T00:00:00Z");
    const firstA = getDailySignals("2026-12-30");
    const firstB = getDailySignals("2026-12-30");
    expect(firstA.map((s) => s.patch)).toEqual(firstB.map((s) => s.patch));

    for (let d = 0; d < 30; d++) {
      const dateKey = getUtcDateKey(d, startMs);
      const signals = getDailySignals(dateKey);
      expect(signals).toHaveLength(3);
      for (const s of signals) {
        expect(s.synth.rms).toBeGreaterThanOrEqual(0.4);
        expect(s.synth.peakAbs).toBeLessThanOrEqual(3.2);
        if (s.patch.oscB.enabled) {
          const withoutB = synthesizePatch({ ...s.patch, oscB: { ...s.patch.oscB, enabled: false } });
          expect(rmsDiff(s.synth.samples, withoutB.samples)).toBeGreaterThanOrEqual(0.18);
        }
        if (s.patch.stage !== "bypass") {
          const withoutStage = synthesizePatch({ ...s.patch, stage: "bypass", stageParam: 1 });
          expect(rmsDiff(s.synth.samples, withoutStage.samples)).toBeGreaterThanOrEqual(0.18);
        }
      }
    }
  });

  it("formats spoiler-free share cards without leaking target recipes", () => {
    const card = buildShareCard(
      "2026-12-30",
      1,
      [
        {
          stageIndex: 0,
          title: "S1",
          difficulty: "warmup",
          matchPct: 100,
          isLocked: true,
          capturesUsed: 2,
          usedFft: false,
          elapsedMs: 12000,
          score: 920,
          playerPatch: createDefaultPatch(),
          targetPatch: createDefaultPatch(),
        },
      ],
      920,
      "Noise Floor"
    );
    expect(card).toContain("PHASELOCK #1");
    expect(card).toContain("LOCK 2/5");
    expect(card).not.toContain("sine");
  });
});
