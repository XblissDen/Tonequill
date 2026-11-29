/** Measurements Claude reads instead of hearing: loudness, envelope, spectrum, pitch over time. */
import { biquadRaw } from "./dsp.ts";
import { freqToNote, gainToDb } from "./notes.ts";

// ---------- FFT ----------

/** In-place radix-2 complex FFT; length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

const hannCache = new Map<number, Float64Array>();
function hann(n: number): Float64Array {
  let w = hannCache.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1 || 1));
    hannCache.set(n, w);
  }
  return w;
}

/**
 * Magnitude spectrum (bins 0..size/2) of the window of `len` samples centered at `center`,
 * Hann-windowed and zero-padded to `size`. Magnitudes are scaled so a full-scale sine ≈ 1.
 */
export function spectrumAt(x: Float32Array, center: number, len: number, size: number): Float64Array {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const L = Math.min(len, size);
  const w = hann(L);
  const start = Math.round(center - L / 2);
  let wsum = 0;
  for (let i = 0; i < L; i++) {
    const j = start + i;
    re[i] = j >= 0 && j < x.length ? x[j] * w[i] : 0;
    wsum += w[i];
  }
  fft(re, im);
  const mag = new Float64Array(size / 2 + 1);
  const norm = 2 / (wsum || 1);
  for (let k = 0; k <= size / 2; k++) mag[k] = Math.hypot(re[k], im[k]) * norm;
  return mag;
}

// ---------- loudness (ITU-R BS.1770 K-weighting) ----------

export function kWeight(x: Float32Array, sr: number): Float32Array {
  const y = Float32Array.from(x);
  // High shelf (+4 dB above ~1.7 kHz), then the RLB highpass (~38 Hz). This derivation (as in libebur128)
  // reproduces the BS.1770 48 kHz coefficients exactly and works at any rate.
  {
    const K = Math.tan((Math.PI * 1681.974450955533) / sr);
    const Q = 0.7071752369554196;
    const Vh = Math.pow(10, 3.999843853973347 / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    biquadRaw(
      y,
      (Vh + (Vb * K) / Q + K * K) / a0,
      (2 * (K * K - Vh)) / a0,
      (Vh - (Vb * K) / Q + K * K) / a0,
      (2 * (K * K - 1)) / a0,
      (1 - K / Q + K * K) / a0,
    );
  }
  {
    const K = Math.tan((Math.PI * 38.13547087602444) / sr);
    const Q = 0.5003270373238773;
    const a0 = 1 + K / Q + K * K;
    biquadRaw(y, 1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  }
  return y;
}

export const SILENT_LUFS = -100;

/** Window of the loudness measure. BS.1770 momentary loudness uses 400 ms; game sounds are often shorter
 * than that, and a 400 ms window would rate a 60 ms footstep 8 dB quieter than it sounds. 100 ms is close to
 * the ear's own integration time, and steady sounds read the same as LUFS-M. */
export const LOUDNESS_WINDOW = 0.1;
/** Loops (ambience beds) are measured like LUFS short-term: one gust or crackle should not set the level of the whole bed. */
export const LOOP_LOUDNESS_WINDOW = 3;

/**
 * How the end of a loop runs into its start (loopStart in samples), as a player repeats it: levelJumpDb
 * compares the RMS of the last and first 50 ms (at most a quarter of the loop); click is the sample jump
 * across the seam as a multiple of the average step between samples (0 for silence; above ~8 it clicks).
 */
export function loopSeam(x: Float32Array, sr: number, loopStart = 0): { levelJumpDb: number; click: number } {
  const n = x.length;
  const w = Math.max(1, Math.min(Math.round(0.05 * sr), Math.floor((n - loopStart) / 4)));
  const rms = (from: number, to: number) => {
    let s = 0;
    for (let k = from; k < to; k++) s += x[k] * x[k];
    return Math.sqrt(s / Math.max(1, to - from));
  };
  const levelJumpDb = Math.abs(20 * Math.log10((rms(n - w, n) + 1e-9) / (rms(loopStart, loopStart + w) + 1e-9)));
  let avg = 0;
  for (let k = 1; k < n; k++) avg += Math.abs(x[k] - x[k - 1]);
  avg /= Math.max(1, n - 1);
  return { levelJumpDb, click: avg > 0 ? Math.abs(x[loopStart] - x[n - 1]) / avg : 0 };
}

/** Max K-weighted loudness over sliding windows (default 100 ms, 5 ms hop), in LUFS. Shorter sounds count as padded with silence. */
export function loudnessMax(x: Float32Array | readonly Float32Array[], sr: number, window = LOUDNESS_WINDOW): number {
  // Several channels (stereo) add their K-weighted power, as BS.1770 does for left and right.
  const chans = (Array.isArray(x) ? x : [x]) as Float32Array[];
  if (!chans.length || !chans[0].length) return SILENT_LUFS;
  const ks = chans.map((c) => kWeight(c, sr));
  const k = { length: ks[0].length };
  const W = Math.round(window * sr);
  const hop = Math.max(1, Math.round(0.005 * sr));
  const cs = new Float64Array(k.length + 1);
  for (let i = 0; i < k.length; i++) {
    let p = 0;
    for (const kc of ks) p += kc[i] * kc[i];
    cs[i + 1] = cs[i] + p;
  }
  let best = 0;
  const lastStart = Math.max(0, k.length - W);
  for (let s = 0; s <= lastStart; s += hop) {
    const e = Math.min(k.length, s + W);
    best = Math.max(best, (cs[e] - cs[s]) / W);
  }
  if (lastStart % hop) best = Math.max(best, (cs[k.length] - cs[lastStart]) / W);
  return best > 0 ? Math.max(SILENT_LUFS, -0.691 + 10 * Math.log10(best)) : SILENT_LUFS;
}

// ---------- analysis ----------

export interface TimelineRow {
  from: number;
  to: number;
  levelDb: number;
  centroid: number;
  flatness: number;
  peakHz: number;
  kind: "tonal" | "noisy" | "mixed" | "silent";
}

export interface Bands {
  sub: number;
  low: number;
  lowMid: number;
  mid: number;
  high: number;
  air: number;
}

export interface Analysis {
  sampleRate: number;
  duration: number;
  peakDb: number;
  loudness: number;
  rmsDb: number;
  dc: number;
  leadingSilence: number;
  attack: number;
  peakAt: number;
  decay20: number;
  decay40: number;
  startStep: number;
  bands: Bands;
  timeline: TimelineRow[];
  pitchPath: string[];
}

const BAND_EDGES: [keyof Bands, number, number][] = [
  ["sub", 0, 60],
  ["low", 60, 250],
  ["lowMid", 250, 1000],
  ["mid", 1000, 4000],
  ["high", 4000, 10000],
  ["air", 10000, Infinity],
];

/** RMS envelope in 5 ms windows (linear). */
export function rmsEnvelope(x: Float32Array, sr: number, win = 0.005): Float32Array {
  const w = Math.max(1, Math.round(win * sr));
  const out = new Float32Array(Math.ceil(x.length / w));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    const end = Math.min(x.length, (i + 1) * w);
    for (let j = i * w; j < end; j++) s += x[j] * x[j];
    out[i] = Math.sqrt(s / Math.max(1, end - i * w));
  }
  return out;
}

/**
 * How far the strongest peak stands out from the spectrum within an octave around it
 * (its own main lobe excluded). A tone stands 20+ dB out (ratio ≥ 10); filtered noise does not.
 */
function prominence(mag: Float64Array, pkBin: number, lobe: number): number {
  let sum = 0;
  let cnt = 0;
  const a = Math.max(1, Math.floor(pkBin / 2));
  const b = Math.min(mag.length - 1, Math.ceil(pkBin * 2));
  for (let k = a; k <= b; k++) {
    if (Math.abs(k - pkBin) <= lobe) continue;
    sum += mag[k];
    cnt++;
  }
  return cnt && sum > 0 ? mag[pkBin] / (sum / cnt) : 1;
}

function frameStats(mag: Float64Array, binHz: number, lobe: number): { centroid: number; flatness: number; peakHz: number; prominence: number } {
  let num = 0;
  let den = 0;
  let logSum = 0;
  let cnt = 0;
  let pk = 0;
  let pkBin = -1;
  const lo = Math.max(1, Math.floor(40 / binHz));
  const hi = Math.min(mag.length - 2, Math.floor(16000 / binHz));
  for (let k = lo; k <= hi; k++) {
    const p = mag[k] * mag[k];
    num += k * binHz * p;
    den += p;
    logSum += Math.log(p + 1e-20);
    cnt++;
    if (mag[k] > pk) {
      pk = mag[k];
      pkBin = k;
    }
  }
  let peakHz = 0;
  if (pkBin > 0) {
    // Parabolic interpolation on log magnitudes.
    const a = Math.log(mag[pkBin - 1] + 1e-20);
    const b = Math.log(mag[pkBin] + 1e-20);
    const c = Math.log(mag[pkBin + 1] + 1e-20);
    const d = a - 2 * b + c;
    const off = d !== 0 ? (0.5 * (a - c)) / d : 0;
    peakHz = (pkBin + Math.max(-0.5, Math.min(0.5, off))) * binHz;
  }
  const flatness = den > 0 && cnt ? Math.exp(logSum / cnt) / (den / cnt) : 1;
  return { centroid: den > 0 ? num / den : 0, flatness, peakHz, prominence: pkBin > 0 ? prominence(mag, pkBin, lobe) : 1 };
}

export function analyze(x: Float32Array, sr: number, opts: { loop?: boolean } = {}): Analysis {
  const n = x.length;
  const duration = n / sr;
  let pk = 0;
  let sq = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(x[i]);
    if (a > pk) pk = a;
    sq += x[i] * x[i];
    sum += x[i];
  }
  const env = rmsEnvelope(x, sr);
  const envStep = 0.005;
  let envMax = 0;
  let envMaxAt = 0;
  for (let i = 0; i < env.length; i++) {
    if (env[i] > envMax) {
      envMax = env[i];
      envMaxAt = i;
    }
  }
  const firstAbove = (thr: number) => {
    for (let i = 0; i < env.length; i++) if (env[i] >= thr) return i;
    return 0;
  };
  const lastAbove = (thr: number) => {
    for (let i = env.length - 1; i >= 0; i--) if (env[i] >= thr) return i;
    return 0;
  };
  let lead = 0;
  const leadThr = pk * 0.01;
  while (lead < n && Math.abs(x[lead]) < leadThr) lead++;
  const onset = firstAbove(envMax * 0.01);
  const attackEnd = firstAbove(envMax * 0.708);
  const head = Math.min(n, 3);
  let startAbs = 0;
  for (let i = 0; i < head; i++) startAbs = Math.max(startAbs, Math.abs(x[i]));

  // Average power spectrum (Welch) for band balance.
  const size = 4096;
  const binHz = sr / size;
  const power = new Float64Array(size / 2 + 1);
  let frames = 0;
  for (let c = size / 4; c < n + size / 4; c += size / 2) {
    const m = spectrumAt(x, c, size, size);
    for (let k = 0; k < power.length; k++) power[k] += m[k] * m[k];
    frames++;
  }
  const bands: Bands = { sub: 0, low: 0, lowMid: 0, mid: 0, high: 0, air: 0 };
  let total = 0;
  for (let k = 1; k < power.length; k++) {
    const f = k * binHz;
    const band = BAND_EDGES.find(([, a, b]) => f >= a && f < b);
    if (band) bands[band[0]] += power[k];
    total += power[k];
  }
  for (const key of Object.keys(bands) as (keyof Bands)[]) bands[key] = total > 0 ? bands[key] / total : 0;

  // Timeline: up to 12 equal segments.
  const rows = Math.min(12, Math.max(4, Math.ceil(duration / 0.02)));
  const segLen = n / rows;
  const timeline: TimelineRow[] = [];
  const quiet = Math.max(1e-6, envMax * 0.01);
  for (let r = 0; r < rows; r++) {
    const a = Math.floor(r * segLen);
    const b = Math.max(a + 1, Math.floor((r + 1) * segLen));
    let s = 0;
    for (let i = a; i < b && i < n; i++) s += x[i] * x[i];
    const rms = Math.sqrt(s / Math.max(1, b - a));
    const win = Math.max(b - a, 2048);
    const mag = spectrumAt(x, (a + b) / 2, win, 8192);
    const st = frameStats(mag, sr / 8192, Math.ceil((3 * 8192) / Math.min(win, 8192)));
    const kind: TimelineRow["kind"] =
      rms < quiet ? "silent" : st.prominence >= 10 ? "tonal" : st.prominence < 4 ? "noisy" : "mixed";
    const { prominence: _p, ...stats } = st;
    timeline.push({ from: a / sr, to: b / sr, levelDb: gainToDb(rms), ...stats, kind });
  }
  // Pitch path from tonal rows; without any, from "mixed" rows when they dominate (fast sweeps,
  // tone + noise), marked approximate with "≈".
  const sounding = timeline.filter((r) => r.kind !== "silent");
  const tonal = sounding.filter((r) => r.kind === "tonal");
  const mixed = sounding.filter((r) => r.kind === "mixed");
  const approx = !tonal.length && mixed.length >= 2 && mixed.length * 2 >= sounding.length;
  const pitchPath: string[] = [];
  for (const row of approx ? mixed : tonal) {
    const note = (approx ? "≈" : "") + freqToNote(row.peakHz).replace(/[+-]\d+c$/, "");
    if (pitchPath.at(-1) !== note) pitchPath.push(note);
  }

  return {
    sampleRate: sr,
    duration,
    peakDb: gainToDb(pk),
    loudness: loudnessMax(x, sr, opts.loop ? LOOP_LOUDNESS_WINDOW : LOUDNESS_WINDOW),
    rmsDb: gainToDb(Math.sqrt(sq / Math.max(1, n))),
    dc: sum / Math.max(1, n),
    leadingSilence: lead / sr,
    attack: Math.max(0, attackEnd - onset) * envStep,
    peakAt: envMaxAt * envStep,
    decay20: lastAbove(envMax * 0.1) * envStep + envStep,
    decay40: lastAbove(envMax * 0.01) * envStep + envStep,
    startStep: pk > 0 ? startAbs / pk : 0,
    bands,
    timeline,
    pitchPath: pitchPath.length > 10 ? [...pitchPath.slice(0, 9), "…", pitchPath.at(-1)!] : pitchPath,
  };
}

// ---------- text ----------

export const ms = (s: number): string => (s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(2)} s`);
export const db = (d: number, unit = "dB"): string => (Number.isFinite(d) && d > -99 ? `${d.toFixed(1)} ${unit}` : `-inf ${unit}`);
const hz = (f: number): string => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)} kHz` : `${Math.round(f)} Hz`);

export function bandsText(b: Bands): string {
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return `sub<60 ${pct(b.sub)} · low ${pct(b.low)} · low-mid ${pct(b.lowMid)} · mid 1–4k ${pct(b.mid)} · high 4–10k ${pct(b.high)} · air ${pct(b.air)}`;
}

export function analysisText(a: Analysis): string {
  const lines = [
    `Length ${ms(a.duration)} · loudness ${db(a.loudness, "LUFS")} · peak ${db(a.peakDb, "dBFS")}`,
    `Envelope: attack ${a.attack < 0.005 ? "<5 ms" : ms(a.attack)} · loudest at ${ms(a.peakAt)} · -20 dB by ${ms(a.decay20)} · -40 dB by ${ms(a.decay40)}`,
    `Pitch: ${
      a.pitchPath.length
        ? a.pitchPath.join(" → ")
        : a.timeline.some((r) => r.kind === "mixed")
          ? "no clear pitch (tone mixed with noise)"
          : "none (noise)"
    }`,
    `Balance: ${bandsText(a.bands)}`,
  ];
  return lines.join("\n");
}

export function timelineText(a: Analysis): string {
  const head = "  time            level    centroid   character";
  const rows = a.timeline.map((r) => {
    const t = `${Math.round(r.from * 1000)}–${Math.round(r.to * 1000)} ms`.padEnd(15);
    const lvl = db(r.levelDb).padStart(9);
    const cen = (r.kind === "silent" ? "–" : hz(r.centroid)).padStart(10);
    const what =
      r.kind === "silent"
        ? "silent"
        : r.kind === "noisy"
          ? "noise"
          : `${r.kind}, peak ${hz(r.peakHz)} (${freqToNote(r.peakHz)})`;
    return `  ${t} ${lvl} ${cen}   ${what}`;
  });
  return [head, ...rows].join("\n");
}
