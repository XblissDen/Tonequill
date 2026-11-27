/**
 * Preview images: what Claude looks at instead of listening. Waveform, level in dB,
 * log-frequency spectrogram, optional per-layer lanes, and a variations grid.
 */
import { loudnessMax, rmsEnvelope, spectrumAt } from "./analysis.ts";
import { Bitmap, type RGB } from "./bitmap.ts";
import { gainToDb } from "./notes.ts";

export const BG: RGB = [16, 17, 22];
export const PANEL: RGB = [24, 26, 33];
export const GRID: RGB = [62, 66, 82];
export const TEXT: RGB = [214, 218, 230];
export const MUTED: RGB = [128, 134, 152];
export const WAVE: RGB = [112, 192, 255];
const LEVEL: RGB = [255, 196, 87];
export const LANES: RGB[] = [
  [112, 192, 255],
  [255, 140, 90],
  [120, 220, 140],
  [220, 130, 255],
  [255, 210, 90],
  [90, 220, 220],
];

const STOPS: RGB[] = [
  [0, 0, 4],
  [30, 12, 70],
  [85, 15, 109],
  [136, 34, 106],
  [186, 54, 85],
  [227, 89, 51],
  [249, 140, 10],
  [249, 201, 50],
  [252, 255, 164],
];

function colormap(v: number): RGB {
  const x = Math.max(0, Math.min(1, v)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const u = x - i;
  const a = STOPS[i];
  const b = STOPS[i + 1];
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

export interface View {
  samples: Float32Array;
  sr: number;
  /** Visible window in seconds. */
  t0: number;
  t1: number;
}

export function drawWave(b: Bitmap, x: number, y: number, w: number, h: number, v: View, color: RGB, gain = 1): void {
  b.fillRect(x, y, w, h, PANEL);
  const mid = y + h / 2;
  b.hline(x, x + w - 1, Math.round(mid), GRID, 0.6);
  const n = v.samples.length;
  for (let c = 0; c < w; c++) {
    const s0 = Math.floor((v.t0 + ((v.t1 - v.t0) * c) / w) * v.sr);
    const s1 = Math.max(s0 + 1, Math.floor((v.t0 + ((v.t1 - v.t0) * (c + 1)) / w) * v.sr));
    if (s0 >= n || s1 <= 0) continue;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = Math.max(0, s0); i < Math.min(n, s1); i++) {
      const s = v.samples[i] * gain;
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    if (hi === -Infinity) continue;
    const clip = (q: number) => Math.max(-1, Math.min(1, q));
    b.vline(x + c, mid - (clip(hi) * h) / 2, mid - (clip(lo) * h) / 2, color);
  }
}

/** RMS level in dB (−60…0 dBFS) as a filled curve. */
function drawLevel(b: Bitmap, x: number, y: number, w: number, h: number, v: View): void {
  b.fillRect(x, y, w, h, PANEL);
  for (const d of [-20, -40]) b.hline(x, x + w - 1, Math.round(y + (-d / 60) * h), GRID, 0.7);
  const env = rmsEnvelope(v.samples, v.sr, 0.005);
  const step = 0.005;
  let prev: number | null = null;
  for (let c = 0; c < w; c++) {
    const t = v.t0 + ((v.t1 - v.t0) * (c + 0.5)) / w;
    const i = Math.floor(t / step);
    if (i < 0 || i >= env.length || t * v.sr >= v.samples.length) {
      prev = null;
      continue;
    }
    const db = Math.max(-60, Math.min(0, gainToDb(env[i] * Math.SQRT2)));
    const py = y + (-db / 60) * h;
    b.vline(x + c, py, y + h - 1, LEVEL, 0.22);
    if (prev !== null) b.line(x + c - 1, prev, x + c, py, LEVEL);
    else b.set(x + c, py, LEVEL);
    prev = py;
  }
}

const FMIN = 40;

function fmaxFor(sr: number): number {
  return Math.min(20000, sr / 2);
}

/** Spectrogram cells in dB (row 0 = top = highest frequency). */
function spectrogram(v: View, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h).fill(-200);
  const N = v.t1 - v.t0 < 0.5 ? 1024 : 2048;
  const binHz = v.sr / N;
  const fmax = fmaxFor(v.sr);
  const ratio = FMIN / fmax;
  for (let c = 0; c < w; c++) {
    const t = v.t0 + ((v.t1 - v.t0) * (c + 0.5)) / w;
    if (t * v.sr >= v.samples.length + N / 2) continue;
    const mag = spectrumAt(v.samples, t * v.sr, N, N);
    for (let r = 0; r < h; r++) {
      const fHi = fmax * Math.pow(ratio, r / h);
      const fLo = fmax * Math.pow(ratio, (r + 1) / h);
      const kLo = fLo / binHz;
      const kHi = fHi / binHz;
      let m: number;
      if (kHi - kLo < 1) {
        const k = (kLo + kHi) / 2;
        const k0 = Math.floor(k);
        const u = k - k0;
        m = (mag[k0] ?? 0) * (1 - u) + (mag[k0 + 1] ?? 0) * u;
      } else {
        m = 0;
        for (let k = Math.floor(kLo); k <= Math.ceil(kHi) && k < mag.length; k++) m = Math.max(m, mag[k]);
      }
      out[r * w + c] = 20 * Math.log10(m + 1e-12);
    }
  }
  return out;
}

const RANGE_DB = 80;

function drawSpec(b: Bitmap, x: number, y: number, w: number, h: number, cells: Float32Array, ref: number): void {
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const d = cells[r * w + c];
      b.set(x + c, y + r, d <= -199 ? PANEL : colormap((d - (ref - RANGE_DB)) / RANGE_DB));
    }
  }
}

function freqY(f: number, y: number, h: number, sr: number): number {
  const fmax = fmaxFor(sr);
  return y + (Math.log(fmax / f) / Math.log(fmax / FMIN)) * h;
}

function drawFreqGrid(b: Bitmap, x: number, y: number, w: number, h: number, sr: number, labels: boolean): void {
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    if (f > fmaxFor(sr)) continue;
    const fy = Math.round(freqY(f, y, h, sr));
    const major = f === 100 || f === 1000 || f === 10000;
    for (let c = 0; c < w; c += major ? 2 : 4) b.set(x + c, fy, [255, 255, 255], major ? 0.35 : 0.18);
    if (labels) {
      const s = f >= 1000 ? `${f / 1000}K` : String(f);
      b.text(s, x - 6 - Bitmap.textWidth(s, 2), fy - 5, 2, major ? TEXT : MUTED);
    }
  }
}

function tickStep(span: number): number {
  for (const s of [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2]) if (span / s <= 10) return s;
  return 5;
}

function timeLabel(t: number): string {
  return t < 1 && t !== 0 ? `${Math.round(t * 1000)}MS` : t === 0 ? "0" : `${+t.toFixed(2)}S`;
}

function drawTimeGrid(b: Bitmap, x: number, w: number, top: number, bottom: number, t0: number, t1: number, labelY: number | null): void {
  const step = tickStep(t1 - t0);
  for (let t = Math.ceil(t0 / step - 1e-9) * step; t <= t1 + 1e-9; t += step) {
    const tx = Math.round(x + ((t - t0) / (t1 - t0)) * (w - 1));
    for (let yy = top; yy <= bottom; yy += 3) b.set(tx, yy, [255, 255, 255], 0.16);
    if (labelY !== null) {
      const s = timeLabel(Math.round(t * 1000) / 1000);
      const lx = Math.max(x, Math.min(x + w - Bitmap.textWidth(s, 2), tx - Bitmap.textWidth(s, 2) / 2));
      b.text(s, lx, labelY, 2, MUTED);
    }
  }
}

export interface Lane {
  name: string;
  samples: Float32Array;
  muted: boolean;
}

export interface PreviewInput {
  title: string;
  samples: Float32Array;
  sampleRate: number;
  /** Optional zoom window in seconds. */
  from?: number;
  to?: number;
  /** Per-layer solo renders at mix level. */
  lanes?: Lane[];
}

const W = 960;
const ML = 70;
const MR = 14;

export function renderPreview(p: PreviewInput): Buffer {
  const sr = p.sampleRate;
  const dur = p.samples.length / sr;
  const t0 = Math.max(0, Math.min(p.from ?? 0, dur));
  let t1 = Math.min(p.to ?? dur, Math.max(dur, p.to ?? 0));
  if (t1 <= t0) t1 = t0 + 0.01;
  const v: View = { samples: p.samples, sr, t0, t1 };
  const pw = W - ML - MR;
  const waveH = 110;
  const levelH = 84;
  const specH = 230;
  const laneH = 44;
  const lanes = p.lanes ?? [];
  const height = 40 + waveH + 8 + levelH + 8 + specH + 26 + (lanes.length ? 10 + lanes.length * (laneH + 6) : 0) + 8;
  const b = new Bitmap(W, height, BG);

  b.text(p.title, 12, 12, 2, TEXT);
  let y = 40;
  const top = y;
  drawWave(b, ML, y, pw, waveH, v, WAVE);
  b.text("WAVE", 10, y + waveH / 2 - 5, 2, MUTED);
  y += waveH + 8;
  drawLevel(b, ML, y, pw, levelH, v);
  for (const d of [0, -20, -40]) {
    const s = String(d);
    b.text(s, ML - 6 - Bitmap.textWidth(s, 2), Math.round(y + (-d / 60) * levelH) - (d === 0 ? 0 : 5), 2, MUTED);
  }
  b.text("DB", 10, y + levelH / 2 - 5, 2, MUTED);
  y += levelH + 8;
  const cells = spectrogram(v, pw, specH);
  let ref = -200;
  for (const c of cells) if (c > ref) ref = c;
  drawSpec(b, ML, y, pw, specH, cells, ref);
  drawFreqGrid(b, ML, y, pw, specH, sr, true);
  b.text("HZ", 10, y + specH - 12, 2, MUTED);
  y += specH;
  drawTimeGrid(b, ML, pw, top, y - 1, t0, t1, y + 8);
  y += 26;

  if (lanes.length) {
    y += 10;
    lanes.forEach((lane, i) => {
      const color = lane.muted ? MUTED : LANES[i % LANES.length];
      drawWave(b, ML, y, pw, laneH, { ...v, samples: lane.samples }, color);
      drawTimeGrid(b, ML, pw, y, y + laneH - 1, t0, t1, null);
      const label = `${i}:${lane.name}${lane.muted ? " (MUTED)" : ""}`;
      b.label(label.slice(0, 22), ML + 4, y + 4, 2, color, BG);
      y += laneH + 6;
    });
  }
  return b.toPNG();
}

export interface VariationItem {
  variation: number;
  samples: Float32Array;
}

/** All variations at the same time scale and spectrogram reference, for comparing them. */
export function renderVariations(title: string, items: VariationItem[], sr: number): Buffer {
  const cols = items.length > 4 ? 2 : 1;
  const rows = Math.ceil(items.length / cols);
  const gap = 12;
  const colW = Math.floor((W - 24 - (cols - 1) * gap) / cols);
  const pw = colW - 8;
  const waveH = 46;
  const specH = cols === 1 ? 110 : 84;
  const blockH = 22 + waveH + 4 + specH + 10;
  const height = 40 + rows * blockH + 24;
  const b = new Bitmap(W, height, BG);
  b.text(title, 12, 12, 2, TEXT);
  const tMax = Math.max(...items.map((it) => it.samples.length / sr), 0.01);
  const views = items.map((it) => ({ samples: it.samples, sr, t0: 0, t1: tMax }));
  const specs = views.map((v) => spectrogram(v, pw, specH));
  let ref = -200;
  for (const s of specs) for (const c of s) if (c > ref) ref = c;
  items.forEach((it, i) => {
    const x = 12 + (i % cols) * (colW + gap);
    let y = 40 + Math.floor(i / cols) * blockH;
    const dur = it.samples.length / sr;
    const lufs = loudnessMax(it.samples, sr);
    b.text(`V${it.variation} · ${Math.round(dur * 1000)}MS · ${lufs.toFixed(1)} LUFS`, x, y, 2, TEXT);
    y += 22;
    drawWave(b, x, y, pw, waveH, views[i], WAVE);
    y += waveH + 4;
    drawSpec(b, x, y, pw, specH, specs[i], ref);
    drawFreqGrid(b, x, y, pw, specH, sr, false);
    drawTimeGrid(b, x, pw, y - waveH - 4, y + specH - 1, 0, tMax, null);
  });
  const s = `TIME 0–${timeLabel(Math.round(tMax * 1000) / 1000)} · GRID ${timeLabel(tickStep(tMax))} · FREQ LINES 100, 1K, 10K`;
  b.text(s, 12, height - 18, 2, MUTED);
  return b.toPNG();
}

/** Label-free waveform + spectrogram strip for the player (x maps linearly to time). */
export function renderStrip(samples: Float32Array, sr: number, width: number): Buffer {
  const w = Math.max(100, Math.min(2400, Math.round(width)));
  const waveH = 72;
  const specH = 150;
  const b = new Bitmap(w, waveH + 2 + specH, BG);
  const v: View = { samples, sr, t0: 0, t1: Math.max(samples.length / sr, 0.001) };
  drawWave(b, 0, 0, w, waveH, v, WAVE);
  const cells = spectrogram(v, w, specH);
  let ref = -200;
  for (const c of cells) if (c > ref) ref = c;
  drawSpec(b, 0, waveH + 2, w, specH, cells, ref);
  drawFreqGrid(b, 0, waveH + 2, w, specH, sr, false);
  drawTimeGrid(b, 0, w, 0, waveH + 1 + specH, 0, v.t1, null);
  return b.toPNG();
}
