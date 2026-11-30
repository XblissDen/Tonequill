/** Offline DSP building blocks. Everything works on mono Float32Array buffers. */
import { dbToGain } from "./notes.ts";
import type { Curve, Fx, Param } from "./sfx.ts";

// ---------- parameters over time ----------

/** Samples a parameter for n samples starting at time t0 (seconds). */
export function series(p: Param, n: number, sr: number, defCurve: Curve, t0 = 0): Float32Array {
  const out = new Float32Array(n);
  if (typeof p === "number") return out.fill(p);
  const pts = p;
  let k = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i / sr;
    while (k < pts.length && pts[k].t <= t) k++;
    if (k === 0) out[i] = pts[0].v;
    else if (k >= pts.length) out[i] = pts[pts.length - 1].v;
    else {
      const a = pts[k - 1];
      const b = pts[k];
      const span = b.t - a.t;
      const u = span > 0 ? (t - a.t) / span : 1;
      out[i] = interp(a.v, b.v, u, b.c ?? defCurve);
    }
  }
  return out;
}

export function interp(a: number, b: number, u: number, c: Curve): number {
  switch (c) {
    case "step":
      return u >= 1 ? b : a;
    case "smooth":
      return a + (b - a) * u * u * (3 - 2 * u);
    case "exp":
      if (a > 0 && b > 0) return a * Math.pow(b / a, u);
      return a + (b - a) * u;
    default:
      return a + (b - a) * u;
  }
}

export function isConst(p: Param): p is number {
  return typeof p === "number";
}

/** Largest value a parameter takes. */
export function paramMax(p: Param): number {
  return typeof p === "number" ? p : Math.max(...p.map((x) => x.v));
}

/** Smallest value a parameter takes. */
export function paramMin(p: Param): number {
  return typeof p === "number" ? p : Math.min(...p.map((x) => x.v));
}

// ---------- filters ----------

export type SvfMode = "lowpass" | "highpass" | "bandpass" | "notch";

/** Zero-delay-feedback state-variable filter (stable under fast cutoff sweeps). */
export function svf(x: Float32Array, sr: number, mode: SvfMode, cutoff: Float32Array, q: Float32Array): void {
  let ic1 = 0;
  let ic2 = 0;
  const nyq = sr * 0.49;
  for (let i = 0; i < x.length; i++) {
    const fc = Math.min(nyq, Math.max(10, cutoff[i]));
    const g = Math.tan((Math.PI * fc) / sr);
    const k = 1 / Math.max(0.05, q[i]);
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    const v0 = x[i];
    const v3 = v0 - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    switch (mode) {
      case "lowpass":
        x[i] = v2;
        break;
      case "highpass":
        x[i] = v0 - k * v1 - v2;
        break;
      case "bandpass":
        x[i] = k * v1;
        break;
      case "notch":
        x[i] = v0 - k * v1;
        break;
    }
  }
}

/** RBJ cookbook biquad, static coefficients (EQ). */
export function biquad(x: Float32Array, sr: number, type: "peak" | "lowshelf" | "highshelf" | "lowpass" | "highpass", freq: number, gainDb: number, q: number): void {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * Math.min(freq, sr * 0.49)) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const sA = 2 * Math.sqrt(A) * alpha;
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (type) {
    case "peak":
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
      break;
    case "lowshelf":
      b0 = A * (A + 1 - (A - 1) * cos + sA);
      b1 = 2 * A * (A - 1 - (A + 1) * cos);
      b2 = A * (A + 1 - (A - 1) * cos - sA);
      a0 = A + 1 + (A - 1) * cos + sA;
      a1 = -2 * (A - 1 + (A + 1) * cos);
      a2 = A + 1 + (A - 1) * cos - sA;
      break;
    case "highshelf":
      b0 = A * (A + 1 + (A - 1) * cos + sA);
      b1 = -2 * A * (A - 1 + (A + 1) * cos);
      b2 = A * (A + 1 + (A - 1) * cos - sA);
      a0 = A + 1 - (A - 1) * cos + sA;
      a1 = 2 * (A - 1 - (A + 1) * cos);
      a2 = A + 1 - (A - 1) * cos - sA;
      break;
    case "lowpass":
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
    case "highpass":
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = (1 + cos) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
      break;
  }
  biquadRaw(x, b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0);
}

export function biquadRaw(x: Float32Array, b0: number, b1: number, b2: number, a1: number, a2: number): void {
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const y = b0 * v + z1;
    z1 = b1 * v - a1 * y + z2;
    z2 = b2 * v - a2 * y;
    x[i] = y;
  }
}

/** Removes DC with a ~10 Hz one-pole highpass. */
export function dcBlock(x: Float32Array, sr: number): void {
  const r = 1 - (2 * Math.PI * 10) / sr;
  let x1 = 0;
  let y1 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = x[i] - x1 + r * y1;
    x1 = x[i];
    y1 = y;
    x[i] = y;
  }
}

// ---------- distortion ----------

export function drive(x: Float32Array, amount: Float32Array): void {
  for (let i = 0; i < x.length; i++) {
    const a = amount[i];
    if (a <= 0.001) continue;
    const k = 1 + a * 24;
    x[i] = Math.tanh(k * x[i]) / Math.tanh(k);
  }
}

export function crush(x: Float32Array, sr: number, bits: number, rate: number): void {
  const levels = Math.pow(2, Math.round(bits) - 1);
  let held = 0;
  let ph = 1;
  const step = rate > 0 ? rate / sr : 1;
  for (let i = 0; i < x.length; i++) {
    ph += step;
    if (ph >= 1) {
      ph -= Math.floor(ph);
      held = x[i];
    }
    let y = held;
    if (bits < 16) y = bits <= 1 ? (y >= 0 ? 0.5 : -0.5) : Math.round(y * levels) / levels;
    x[i] = y;
  }
}

// ---------- time effects ----------

/** Feedback comb filter: resonances at freq and its multiples (metallic rings, tubes, flanging when swept). */
export function comb(x: Float32Array, sr: number, freq: Float32Array, feedback: number, mix: number): void {
  let minF = Infinity;
  for (let i = 0; i < freq.length; i++) if (freq[i] < minF) minF = freq[i];
  const maxD = Math.ceil(sr / Math.max(20, minF)) + 2;
  const size = maxD + 2;
  const buf = new Float32Array(size); // past outputs, circular
  const norm = 1 - Math.abs(feedback); // unity gain at the resonant peaks
  let w = 0;
  for (let i = 0; i < x.length; i++) {
    const d = Math.min(maxD, Math.max(2, sr / Math.max(20, freq[i])));
    let rp = w - d;
    if (rp < 0) rp += size;
    const i0 = Math.floor(rp);
    const frac = rp - i0;
    const delayed = buf[i0] * (1 - frac) + buf[(i0 + 1) % size] * frac;
    const y = x[i] + feedback * delayed;
    buf[w] = y;
    w = (w + 1) % size;
    x[i] = x[i] * (1 - mix) + mix * y * norm;
  }
}

export function delay(x: Float32Array, sr: number, time: number, feedback: number, mix: number, tone: number): void {
  const d = Math.max(1, Math.round(time * sr));
  const line = new Float32Array(x.length);
  const alpha = 1 - Math.exp((-2 * Math.PI * tone) / sr);
  let lp = 0;
  for (let i = 0; i < x.length; i++) {
    const delayed = i >= d ? line[i - d] : 0;
    lp += (delayed - lp) * alpha;
    line[i] = x[i] + feedback * lp;
    x[i] += mix * lp;
  }
}

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];

/** Freeverb's wet signal for one channel; spread (samples at 44.1 kHz, 23 for the right channel) decorrelates channels. */
export function reverbWet(x: Float32Array, sr: number, size: number, damp: number, predelay: number, spread = 0): Float32Array {
  const scale = sr / 44100;
  const fb = 0.7 + 0.25 * size;
  const d = damp * 0.4;
  const pre = Math.round(predelay * sr);
  const combs = COMBS.map((n) => ({ buf: new Float32Array(Math.max(1, Math.round((n + spread) * scale))), i: 0, store: 0 }));
  const aps = ALLPASSES.map((n) => ({ buf: new Float32Array(Math.max(1, Math.round((n + spread) * scale))), i: 0 }));
  const wet = new Float32Array(x.length);
  for (let n = 0; n < x.length; n++) {
    const input = (n >= pre ? x[n - pre] : 0) * 0.015;
    let out = 0;
    for (const c of combs) {
      const y = c.buf[c.i];
      c.store = y * (1 - d) + c.store * d;
      c.buf[c.i] = input + c.store * fb;
      if (++c.i >= c.buf.length) c.i = 0;
      out += y;
    }
    for (const a of aps) {
      const b = a.buf[a.i];
      a.buf[a.i] = out + b * 0.5;
      if (++a.i >= a.buf.length) a.i = 0;
      out = b - out;
    }
    wet[n] = out * 3;
  }
  return wet;
}

/** Freeverb (mono). */
export function reverb(x: Float32Array, sr: number, size: number, damp: number, mix: number, predelay: number): void {
  const wet = reverbWet(x, sr, size, damp, predelay);
  for (let n = 0; n < x.length; n++) x[n] += mix * wet[n];
}

/** Rough RT60 of the Freeverb settings, for sizing the render buffer. */
export function reverbTail(size: number): number {
  const fb = 0.7 + 0.25 * size;
  const avgDelay = 1350 / 44100;
  return Math.min(8, (-3 * avgDelay) / Math.log10(fb));
}

export function delayTail(time: number, feedback: number): number {
  if (feedback <= 0.001) return time;
  return Math.min(8, time * Math.ceil(Math.log(0.001) / Math.log(feedback)));
}

/** Seconds an effect chain rings on after its input stops. */
export function fxTail(fx: readonly Fx[]): number {
  let t = 0;
  for (const f of fx) {
    if (f.type === "delay") t += delayTail(f.time, f.feedback);
    else if (f.type === "reverb") t += reverbTail(f.size) + f.predelay;
    else if (f.type === "comb" && Math.abs(f.feedback) > 0.001) {
      const lowest = Math.max(20, paramMin(f.freq));
      t += Math.min(4, (1 / lowest) * (Math.log(0.001) / Math.log(Math.abs(f.feedback))));
    }
  }
  return t;
}

/** Applies an effect chain in place. Params with points are timed from t0 (seconds). */
export function applyFx(x: Float32Array, sr: number, fx: readonly Fx[], t0 = 0): void {
  for (const f of fx) {
    switch (f.type) {
      case "lowpass":
      case "highpass":
      case "bandpass":
      case "notch": {
        const cut = series(f.cutoff, x.length, sr, "exp", t0);
        const q = series(f.q, x.length, sr, "lin", t0);
        if (f.slope === 24) {
          // Two stages: a plain Butterworth-ish stage, then the resonant one.
          svf(x, sr, f.type, cut, new Float32Array(x.length).fill(Math.SQRT1_2));
        }
        svf(x, sr, f.type, cut, q);
        break;
      }
      case "peak":
      case "lowshelf":
      case "highshelf":
        biquad(x, sr, f.type, f.freq, f.gain, f.q);
        break;
      case "drive":
        drive(x, series(f.amount, x.length, sr, "lin", t0));
        break;
      case "crush":
        crush(x, sr, f.bits, f.rate);
        break;
      case "comb":
        comb(x, sr, series(f.freq, x.length, sr, "exp", t0), f.feedback, f.mix);
        break;
      case "delay":
        delay(x, sr, f.time, f.feedback, f.mix, f.tone);
        break;
      case "reverb":
        reverb(x, sr, f.size, f.damp, f.mix, f.predelay);
        break;
      case "formant":
        formant(x, sr, series(f.vowel, x.length, sr, "lin", t0), f.shift, f.q, f.mix);
        break;
    }
  }
}

/**
 * Formants (Hz) of the vowels u, o, a, e, i (a neutral adult voice) and the gain of each band. The
 * upper bands are lifted to make up for the source: a saw or pulse falls about 6 dB per octave, and
 * without the lift F2, which tells e from o and i from u, would drown under F1. Back vowels (o, u)
 * keep weaker upper formants, as in speech.
 */
const FORMANTS: readonly { f: readonly [number, number, number]; g: readonly [number, number, number] }[] = [
  { f: [300, 870, 2240], g: [1, 1.2, 0.4] }, // u
  { f: [570, 840, 2410], g: [1, 1.4, 0.5] }, // o
  { f: [730, 1090, 2440], g: [1, 1.6, 0.8] }, // a
  { f: [530, 1840, 2480], g: [1, 1.8, 1] }, // e
  { f: [270, 2290, 3010], g: [1, 2.2, 1.2] }, // i
];
const FORMANT_BW = [80, 100, 120];

/**
 * Formant filter: three band-passes in parallel at the vowel's resonances, so a buzzy source (saw,
 * pulse, noise) speaks a vowel. vowel moves 0…4 through u, o, a, e, i (in between: log-interpolated);
 * shift moves the formants in semitones (smaller or larger "throat"), q sharpens them.
 */
export function formant(x: Float32Array, sr: number, vowel: Float32Array, shift: number, q: number, mix: number): void {
  const scale = Math.pow(2, shift / 12);
  const nyq = sr * 0.45;
  const ic1 = [0, 0, 0];
  const ic2 = [0, 0, 0];
  const a1 = [0, 0, 0];
  const a2 = [0, 0, 0];
  const a3 = [0, 0, 0];
  const k = [0, 0, 0];
  const gain = [0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    if ((i & 7) === 0) {
      // Coefficients every 8 samples: vowels move far slower than that.
      const v = Math.min(4, Math.max(0, vowel[i]));
      const lo = Math.min(3, Math.floor(v));
      const t = v - lo;
      for (let b = 0; b < 3; b++) {
        const fc = Math.min(nyq, Math.exp((1 - t) * Math.log(FORMANTS[lo].f[b]) + t * Math.log(FORMANTS[lo + 1].f[b])) * scale);
        const g = Math.tan((Math.PI * fc) / sr);
        k[b] = FORMANT_BW[b] / (fc * q);
        a1[b] = 1 / (1 + g * (g + k[b]));
        a2[b] = g * a1[b];
        a3[b] = g * a2[b];
        gain[b] = (1 - t) * FORMANTS[lo].g[b] + t * FORMANTS[lo + 1].g[b];
      }
    }
    const v0 = x[i];
    let y = 0;
    for (let b = 0; b < 3; b++) {
      const v3 = v0 - ic2[b];
      const v1 = a1[b] * ic1[b] + a2[b] * v3;
      const v2 = ic2[b] + a2[b] * ic1[b] + a3[b] * v3;
      ic1[b] = 2 * v1 - ic1[b];
      ic2[b] = 2 * v2 - ic2[b];
      y += k[b] * v1 * gain[b];
    }
    x[i] = v0 + mix * (y * 2 - v0);
  }
}

// ---------- level ----------

export function peak(x: Float32Array): number {
  let p = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    if (a > p) p = a;
  }
  return p;
}

export function scale(x: Float32Array, g: number): void {
  for (let i = 0; i < x.length; i++) x[i] *= g;
}

/**
 * Lookahead peak limiter: keeps |x| ≤ ceiling (linear) with a 3 ms attack and 60 ms release. With linked,
 * both channels get the same gain (from the louder one), so the stereo image does not shift.
 */
export function limit(x: Float32Array, sr: number, ceiling: number, linked?: Float32Array): void {
  const env = limiterGain(x, sr, ceiling, linked);
  for (const ch of linked ? [x, linked] : [x]) {
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i] * (env[i] ?? 1);
      // Safety: no sample above the ceiling.
      ch[i] = Math.abs(v) > ceiling ? Math.sign(v) * ceiling : v;
    }
  }
}

/** The limiter's gain curve for x (and linked), without applying it: song stems reuse the mix's curve. */
export function limiterGain(x: Float32Array, sr: number, ceiling: number, linked?: Float32Array): Float32Array {
  const look = Math.max(1, Math.round(0.003 * sr));
  const rel = Math.exp(-1 / (0.06 * sr));
  const need = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const a = linked ? Math.max(Math.abs(x[i]), Math.abs(linked[i] ?? 0)) : Math.abs(x[i]);
    need[i] = a > ceiling ? ceiling / a : 1;
  }
  // Minimum over the next `look` samples (O(n·look) is fine for short sounds).
  const hold = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let m = 1;
    const end = Math.min(x.length, i + look + 1);
    for (let j = i; j < end; j++) if (need[j] < m) m = need[j];
    hold[i] = m;
  }
  // Average over the previous `look` samples: the gain ramps down before each peak and is ≤ need there.
  const w = look + 1;
  let sum = w; // the window starts full of 1s
  let env = 1;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    sum += hold[i] - (i >= w ? hold[i - w] : 1);
    const target = Math.min(1, sum / w);
    env = target < env ? target : target + (env - target) * rel;
    out[i] = env;
  }
  return out;
}

/** Trims silence after the last sample above -60 dB (relative to the peak) and fades the cut. */
export function trimTail(x: Float32Array, sr: number, minLength = 0): Float32Array {
  const p = peak(x);
  if (p === 0) return x.subarray(0, Math.min(x.length, Math.max(1, Math.round(minLength * sr))));
  const thr = Math.max(p * dbToGain(-60), 1e-6);
  let last = x.length - 1;
  while (last > 0 && Math.abs(x[last]) < thr) last--;
  const end = Math.min(x.length, Math.max(last + Math.round(0.01 * sr), Math.round(minLength * sr)));
  const out = x.slice(0, end);
  const fade = Math.min(out.length, Math.round(0.005 * sr));
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
  return out;
}
