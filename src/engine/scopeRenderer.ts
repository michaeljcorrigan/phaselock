export interface ScopeDrawOptions {
  viewMode: "time" | "fft";
  evalMode: "match" | "jam";
  targetSamples: number[] | null;
  targetSpectrum: number[] | null;
  playerSamples: number[] | null;
  playerSpectrum: number[] | null;
  residualSamples: number[] | null;
  showTarget: boolean;
  showPlayer: boolean;
  showResidual: boolean;
  sweepProgress: number; // 0..1 left-to-right phosphor beam sweep
  isLocked: boolean;
  pulsePhase: number; // subtle idle glow phase
  labelCH1?: string;
  labelCH2?: string;
}

const VOLT_RANGE = 4.0; // ±4.0V across 8 vertical divisions (1.0 V/div)

export function drawOscilloscope(
  canvas: HTMLCanvasElement,
  opts: ScopeDrawOptions
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(240, Math.round(rect.width));
  const height = Math.max(180, Math.round(rect.height));

  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);

  // Phosphor CRT glass base
  const bgGrad = ctx.createRadialGradient(
    width * 0.5,
    height * 0.5,
    10,
    width * 0.5,
    height * 0.5,
    width * 0.65
  );
  bgGrad.addColorStop(0, "#0d1419");
  bgGrad.addColorStop(1, "#06090c");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const padL = 38;
  const padR = 14;
  const padT = 18;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  if (opts.viewMode === "fft") {
    drawFftMode(ctx, padL, padT, plotW, plotH, opts);
  } else {
    drawTimeMode(ctx, padL, padT, plotW, plotH, opts);
  }

  ctx.restore();
}

function drawTimeMode(
  ctx: CanvasRenderingContext2D,
  padL: number,
  padT: number,
  plotW: number,
  plotH: number,
  opts: ScopeDrawOptions
): void {
  const midY = padT + plotH / 2;
  const vToY = (v: number) => midY - (v / VOLT_RANGE) * (plotH / 2);

  // 10×8 calibrated graticule
  ctx.strokeStyle = "rgba(130, 175, 195, 0.11)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= 10; i++) {
    const x = Math.round(padL + (i / 10) * plotW) + 0.5;
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
  }
  for (let j = 0; j <= 8; j++) {
    const y = Math.round(padT + (j / 8) * plotH) + 0.5;
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
  }
  ctx.stroke();

  // Primary axes + subdivision ticks
  ctx.strokeStyle = "rgba(160, 200, 215, 0.25)";
  ctx.beginPath();
  const y0 = Math.round(midY) + 0.5;
  ctx.moveTo(padL, y0);
  ctx.lineTo(padL + plotW, y0);
  const xMid = Math.round(padL + plotW / 2) + 0.5;
  ctx.moveTo(xMid, padT);
  ctx.lineTo(xMid, padT + plotH);
  ctx.stroke();

  // Subtle subdivision ticks along center crosshair
  ctx.strokeStyle = "rgba(160, 200, 215, 0.28)";
  ctx.beginPath();
  for (let t = 0; t <= 50; t++) {
    const x = padL + (t / 50) * plotW;
    ctx.moveTo(x, y0 - 3);
    ctx.lineTo(x, y0 + 3);
  }
  for (let t = 0; t <= 40; t++) {
    const y = padT + (t / 40) * plotH;
    ctx.moveTo(xMid - 3, y);
    ctx.lineTo(xMid + 3, y);
  }
  ctx.stroke();

  // Axis annotations
  ctx.fillStyle = "rgba(170, 195, 210, 0.55)";
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of [4, 2, 0, -2, -4]) {
    ctx.fillText(`${v > 0 ? "+" : ""}${v}V`, padL - 6, vToY(v));
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const [label, frac] of [
    ["0°", 0],
    ["90°", 0.25],
    ["180°", 0.5],
    ["270°", 0.75],
    ["360°", 1],
  ] as const) {
    ctx.fillText(label, padL + frac * plotW, padT + plotH + 7);
  }

  // Draw residual MATH trace first (coral dashed)
  if (opts.showResidual && opts.residualSamples && opts.residualSamples.length > 0) {
    drawWaveformPath(ctx, opts.residualSamples, padL, plotW, vToY, {
      color: "rgba(255, 92, 92, 0.9)",
      glowColor: "rgba(255, 92, 92, 0.3)",
      lineWidth: opts.evalMode === "jam" ? 2.4 : 1.75,
      dash: opts.evalMode === "jam" ? [] : [5, 4],
      maxFrac: opts.sweepProgress,
    });
  }

  // Draw CH1 Target (Amber)
  if (opts.showTarget && opts.targetSamples && opts.targetSamples.length > 0) {
    drawWaveformPath(ctx, opts.targetSamples, padL, plotW, vToY, {
      color: "#F5A623",
      glowColor: `rgba(245, 166, 35, ${0.3 + 0.08 * Math.sin(opts.pulsePhase)})`,
      lineWidth: 2.5,
      dash: [],
      maxFrac: 1,
    });
  }

  // Draw CH2 Player Synth (Phosphor Green)
  if (opts.showPlayer && opts.playerSamples && opts.playerSamples.length > 0) {
    drawWaveformPath(ctx, opts.playerSamples, padL, plotW, vToY, {
      color: "#3DF59F",
      glowColor: opts.isLocked ? "rgba(61, 245, 159, 0.6)" : "rgba(61, 245, 159, 0.35)",
      lineWidth: 2.4,
      dash: [],
      maxFrac: opts.sweepProgress,
    });

    // Sweeping phosphor head dot during capture animation
    if (opts.sweepProgress > 0.02 && opts.sweepProgress < 0.995) {
      const idx = Math.min(
        opts.playerSamples.length - 1,
        Math.floor(opts.sweepProgress * (opts.playerSamples.length - 1))
      );
      const bx = padL + opts.sweepProgress * plotW;
      const by = vToY(opts.playerSamples[idx]);
      ctx.save();
      ctx.fillStyle = "#e8fff3";
      ctx.shadowColor = "#3DF59F";
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(bx, by, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // Top-left graticule scale readout (avoids center crosshair overlap on narrow screens)
  ctx.fillStyle = "rgba(170, 195, 210, 0.5)";
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(plotW < 340 ? "1V/DIV · 1 CYC" : "1.0 V/DIV   1 CYCLE/FRAME", padL + 6, padT + 5);
}

function drawWaveformPath(
  ctx: CanvasRenderingContext2D,
  samples: number[],
  padL: number,
  plotW: number,
  vToY: (v: number) => number,
  style: {
    color: string;
    glowColor: string;
    lineWidth: number;
    dash: number[];
    maxFrac: number;
  }
): void {
  const n = samples.length;
  const limit = Math.max(2, Math.floor(n * Math.min(1, Math.max(0, style.maxFrac))));
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.lineWidth;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.setLineDash(style.dash);
  ctx.shadowColor = style.glowColor;
  ctx.shadowBlur = 8;

  ctx.beginPath();
  for (let i = 0; i < limit; i++) {
    const x = padL + (i / (n - 1)) * plotW;
    const clamped = Math.max(-VOLT_RANGE, Math.min(VOLT_RANGE, samples[i]));
    const y = vToY(clamped);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Crisp hot core pass
  ctx.shadowBlur = 0;
  ctx.lineWidth = Math.max(1.1, style.lineWidth * 0.55);
  ctx.globalAlpha = 0.85;
  ctx.stroke();
  ctx.restore();
}

function drawFftMode(
  ctx: CanvasRenderingContext2D,
  padL: number,
  padT: number,
  plotW: number,
  plotH: number,
  opts: ScopeDrawOptions
): void {
  const maxMag = 2.2;
  const bins = 9; // DC, 1f..8f
  const colW = plotW / bins;

  // Grid lines
  ctx.strokeStyle = "rgba(76, 201, 240, 0.14)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= 4; i++) {
    const y = Math.round(padT + (i / 4) * plotH) + 0.5;
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
  }
  ctx.stroke();

  // Y labels
  ctx.fillStyle = "rgba(170, 210, 225, 0.65)";
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const v of [2.0, 1.5, 1.0, 0.5, 0]) {
    const y = padT + (1 - v / maxMag) * plotH;
    ctx.fillText(`${v.toFixed(1)}V`, padL - 6, y);
  }

  // Bars
  for (let k = 0; k < bins; k++) {
    const cx = padL + (k + 0.5) * colW;
    const barW = Math.min(20, colW * 0.34);

    if (opts.showTarget && opts.targetSpectrum) {
      const mag = Math.min(maxMag, opts.targetSpectrum[k] ?? 0);
      const h = (mag / maxMag) * plotH;
      ctx.fillStyle = "rgba(245, 166, 35, 0.85)";
      ctx.fillRect(cx - barW - 1, padT + plotH - h, barW, h);
    }

    if (opts.showPlayer && opts.playerSpectrum) {
      const mag = Math.min(maxMag, opts.playerSpectrum[k] ?? 0);
      const h = (mag / maxMag) * plotH;
      ctx.fillStyle = "rgba(61, 245, 159, 0.8)";
      ctx.fillRect(cx + 1, padT + plotH - h, barW, h);
    }

    ctx.fillStyle = "rgba(170, 210, 225, 0.72)";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(k === 0 ? "DC" : `${k}f`, cx, padT + plotH + 7);
  }

  ctx.fillStyle = "rgba(76, 201, 240, 0.78)";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("FFT HARMONIC SPECTRUM (AMBER: CH1  /  GREEN: CH2)", padL + 6, padT + 4);
}
