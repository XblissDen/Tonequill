/** Renders a resolved sfx to mono samples: layers → layer fx → mix → master fx → level. */
import { LOOP_LOUDNESS_WINDOW, LOUDNESS_WINDOW, loudnessMax } from "./analysis.ts";
import { applyFx, dcBlock, fxTail, limit, peak, scale, series, trimTail } from "./dsp.ts";
import { planLevel } from "./level.ts";
import { dbToGain, gainToDb } from "./notes.ts";
import { hermite, sampleData } from "./samples.ts";
import { MAX_SECONDS, mixSeed, resolveSfx, rng, type Env, type Layer, type Sfx, type SfxSpec, type Wave } from "./sfx.ts";

export const DEFAULT_RATE = 44100;
export const SAMPLE_RATES = [22050, 32000, 44100, 48000] as const;

export interface RenderOptions {
  sampleRate?: number;
  /** Layer indices left out of the output (the level is still set from the full mix). */
  mute?: readonly number[];
}

export interface LayerInfo {
  name: string;
  /** Peak of the layer alone at the final gain (before master fx), dBFS. */
  peakDb: number;
  muted: boolean;
}

export interface Rendered {
  samples: Float32Array;
  sampleRate: number;
  /** Gain applied by the level stage, dB. */
  gainDb: number;
  /** LUFS of the full mix after the level stage. */
  loudness: number;
  peakDb: number;
  /** Loudness target missed by this many dB because peaks hit the ceiling (0 = reached). */
  shortfallDb: number;
  /** Max gain reduction by the limiter, dB (0 = not used). */
  limiterDb: number;
  layers: LayerInfo[];
  /** Seamless loop, in seconds; the samples are exactly one loop long. null for a one-shot. */
  loop: { length: number; crossfade: number } | null;
}

const TONAL: readonly Wave[] = ["sine", "triangle", "saw", "square", "pulse"];

function shape(v: number, curve: "exp" | "lin"): number {
  return curve === "exp" ? v * v * v : v;
}

function gateLevel(e: Env, t: number): number {
  if (t < e.attack) return e.attack > 0 ? t / e.attack : 1;
  t -= e.attack;
  if (t < e.hold) return 1;
  t -= e.hold;
  if (t < e.decay) return e.sustain + (1 - e.sustain) * shape(1 - t / e.decay, e.curve);
  return e.sustain;
}

/** Amplitude envelope: attack/hold/decay/sustain inside the gate, then release. */
export function envelope(e: Env, length: number, n: number, sr: number): Float32Array {
  const out = new Float32Array(n);
  const atGate = gateLevel(e, length);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (t < length) out[i] = gateLevel(e, t);
    else {
      const r = t - length;
      out[i] = e.release > 0 && r < e.release ? atGate * shape(1 - r / e.release, e.curve) : 0;
    }
  }
  return out;
}

function polyblep(t: number, dt: number): number {
  if (t < dt) {
    t /= dt;
    return t + t - t * t - 1;
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt;
    return t * t + t + t + 1;
  }
  return 0;
}

/** One band-limited (PolyBLEP) oscillator sample at phase ph ∈ [0,1). */
function osc(wave: Wave, ph: number, dt: number, duty: number, blep: boolean): number {
  switch (wave) {
    case "sine":
      return Math.sin(2 * Math.PI * ph);
    case "triangle": {
      const x = (ph + 0.25) % 1;
      return 1 - 4 * Math.abs(x - 0.5);
    }
    case "saw":
      return 2 * ph - 1 - (blep ? polyblep(ph, dt) : 0);
    case "square":
    case "pulse": {
      const d = wave === "square" ? 0.5 : Math.min(0.98, Math.max(0.02, duty));
      let y = ph < d ? 1 : -1;
      if (blep) y += polyblep(ph, dt) - polyblep((ph - d + 1) % 1, dt);
      return y - (2 * d - 1);
    }
    default:
      return 0;
  }
}

/** Renders one play of a layer (with its fx and their tail). */
function renderLayerOnce(l: Layer, sfx: Sfx, sr: number, extraPitch: number, play: number): Float32Array {
  const core = l.length + l.env.release;
  const n = Math.max(1, Math.round(Math.min(MAX_SECONDS, core + fxTail(l.fx)) * sr));
  const nc = Math.min(n, Math.max(1, Math.round(core * sr)));
  const out = new Float32Array(n);
  const freq = series(l.freq, nc, sr, "exp");
  const amp = envelope(l.env, l.length, nc, sr);
  const gainConst = typeof l.gain === "number" ? dbToGain(l.gain) : 0;
  const gain = typeof l.gain === "number" ? null : series(l.gain, nc, sr, "lin");
  const random = rng(mixSeed(sfx.seed, sfx.variation, "osc", l.index, play));

  // Pitch offset in semitones per sample.
  const st = new Float32Array(nc).fill(l.pitch + sfx.master.pitch + extraPitch);
  if (l.arp) {
    const { steps, rate, loop } = l.arp;
    for (let i = 0; i < nc; i++) {
      const k = Math.floor((i / sr) * rate);
      st[i] += steps[loop ? k % steps.length : Math.min(k, steps.length - 1)];
    }
  }
  if (sfx.bend) {
    const bend = series(sfx.bend, nc, sr, "lin", l.start);
    for (let i = 0; i < nc; i++) st[i] += bend[i];
  }
  if (l.vibrato) {
    const rate = series(l.vibrato.rate, nc, sr, "lin");
    const depth = series(l.vibrato.depth, nc, sr, "lin");
    const delay = l.vibrato.delay;
    let ph = 0;
    for (let i = 0; i < nc; i++) {
      const t = i / sr;
      ph += rate[i] / sr;
      const ramp = t < delay ? 0 : Math.min(1, (t - delay) / 0.08);
      st[i] += depth[i] * ramp * Math.sin(2 * Math.PI * ph);
    }
  }

  if (l.sample) {
    // A recording, read at a rate that follows the pitch (Hermite interpolation between frames).
    const smp = sampleData(l.sample.name);
    const x = smp.data;
    const a = l.sample.from * smp.sampleRate;
    const b = l.sample.to * smp.sampleRate;
    const lp = l.sample.loop ? (smp.loop ? [smp.loop.start, smp.loop.end + 1] : [a, b]) : null;
    const base = smp.sampleRate / sr;
    const dir = l.sample.reverse ? -1 : 1;
    let p = dir > 0 ? a : b - 1;
    for (let i = 0; i < nc; i++) {
      if (lp) {
        const span = lp[1] - lp[0];
        if (span > 1) {
          if (dir > 0 && p >= lp[1]) p -= span * Math.ceil((p - lp[1] + 1e-9) / span);
          if (dir < 0 && p < lp[0]) p += span * Math.ceil((lp[0] - p) / span);
        }
      } else if (p >= b || p < a) break;
      out[i] = hermite(x, p);
      p += dir * base * Math.pow(2, st[i] / 12);
    }
  } else if (l.wave === "string") {
    renderString(out, nc, sr, freq, st, l.string!, random);
  } else if (TONAL.includes(l.wave as Wave)) {
    const voices = l.unison?.voices ?? 1;
    const ratios: number[] = [];
    const phases = new Float64Array(voices);
    const modPh = new Float64Array(voices);
    for (let v = 0; v < voices; v++) {
      const cents = voices > 1 ? (l.unison!.detune * (v / (voices - 1) - 0.5)) : 0;
      ratios.push(Math.pow(2, cents / 1200));
      phases[v] = voices > 1 ? random() : 0;
    }
    const duty = l.wave === "pulse" ? series(l.duty, nc, sr, "lin") : null;
    const fmRatio = l.fm ? series(l.fm.ratio, nc, sr, "lin") : null;
    const fmIndex = l.fm ? series(l.fm.index, nc, sr, "lin") : null;
    const norm = 1 / Math.sqrt(voices);
    for (let i = 0; i < nc; i++) {
      const f = freq[i] * Math.pow(2, st[i] / 12);
      let s = 0;
      for (let v = 0; v < voices; v++) {
        const fv = f * ratios[v];
        const dt = fv / sr;
        if (dt < 0.5) {
          let ph = phases[v];
          let blep = true;
          if (fmIndex && fmRatio) {
            const idx = fmIndex[i];
            if (idx > 0) {
              ph = ph + (idx / (2 * Math.PI)) * Math.sin(2 * Math.PI * modPh[v]);
              ph -= Math.floor(ph);
              blep = false;
            }
            modPh[v] += (fv * fmRatio[i]) / sr;
            modPh[v] -= Math.floor(modPh[v]);
          }
          s += osc(l.wave as Wave, ph, dt, duty ? duty[i] : 0.5, blep);
        }
        phases[v] += Math.min(dt, 0.5);
        phases[v] -= Math.floor(phases[v]);
      }
      out[i] = s * norm;
    }
  } else {
    let held = 0;
    const dustDecay = Math.exp(-1 / (0.0008 * sr));
    let ph = 1;
    let lfsr = 1;
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    let brown = 0;
    for (let i = 0; i < nc; i++) {
      const w = random() * 2 - 1;
      switch (l.wave) {
        case "noise":
          out[i] = w;
          break;
        case "pink": {
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.969 * b2 + w * 0.153852;
          b3 = 0.8665 * b3 + w * 0.3104856;
          b4 = 0.55 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.016898;
          out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.2;
          b6 = w * 0.115926;
          break;
        }
        case "brown":
          brown = (brown + 0.02 * w) / 1.02;
          out[i] = brown * 3.5;
          break;
        case "chipnoise": {
          ph += (freq[i] * Math.pow(2, st[i] / 12)) / sr;
          if (ph >= 1) {
            ph -= Math.floor(ph);
            held = w;
          }
          out[i] = held;
          break;
        }
        case "metal": {
          // NES-style short-mode LFSR: a 93-step loop clocked at 93 × freq gives a buzzy tone at freq.
          ph += (93 * freq[i] * Math.pow(2, st[i] / 12)) / sr;
          let clocks = Math.min(256, Math.floor(ph));
          ph -= Math.floor(ph);
          while (clocks-- > 0) {
            const fb = (lfsr ^ (lfsr >> 6)) & 1;
            lfsr = (lfsr >> 1) | (fb << 14);
          }
          out[i] = lfsr & 1 ? 0.7 : -0.7;
          break;
        }
        case "dust": {
          // Random crackles, freq per second on average: each is a ~1 ms burst of noise; mostly soft, a few loud.
          const rate = freq[i] * Math.pow(2, st[i] / 12);
          if (random() < rate / sr) {
            const r = random();
            held = Math.max(held, 0.1 + 0.9 * r * r);
          }
          out[i] = w * held;
          held *= dustDecay;
          break;
        }
      }
    }
  }

  if (l.tremolo) {
    const rate = series(l.tremolo.rate, nc, sr, "lin");
    const depth = series(l.tremolo.depth, nc, sr, "lin");
    let ph = 0;
    for (let i = 0; i < nc; i++) {
      ph += rate[i] / sr;
      out[i] *= 1 - depth[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * ph));
    }
  }
  for (let i = 0; i < nc; i++) out[i] *= amp[i] * (gain ? dbToGain(gain[i]) : gainConst);
  applyFx(out, sr, l.fx, 0);
  return out;
}

interface Placed {
  layer: number;
  offset: number;
  data: Float32Array;
}

/** Start times of the plays of a repeat, from the layer start: gaps interval, interval·ratio, interval·ratio², … */
export function repeatTimes(rep: NonNullable<Layer["repeat"]>): number[] {
  const out: number[] = [];
  for (let k = 0; k < rep.times; k++) {
    out.push(rep.ratio === 1 ? k * rep.interval : (rep.interval * (Math.pow(rep.ratio, k) - 1)) / (rep.ratio - 1));
  }
  return out;
}

/**
 * Karplus-Strong plucked string (with Jaffe-Smith extensions): a delay line one period long, fed with
 * a burst of noise (the pluck), loses a little high end and energy every trip. brightness sets the loss
 * filter and the pluck's tone, decay the time to -60 dB, pick the pluck position (a comb that thins out
 * harmonics). The delay is read at a fractional position (Hermite), so pitch is exact and may move.
 */
function renderString(
  out: Float32Array,
  n: number,
  sr: number,
  freq: Float32Array,
  st: Float32Array,
  ks: NonNullable<Layer["string"]>,
  random: () => number,
): void {
  const size = 1 << Math.ceil(Math.log2(sr / 20 + 8));
  const mask = size - 1;
  const buf = new Float32Array(size);
  // Loss filter y = (1 - S)·x[n] + S·x[n-1]: S 0.5 is the darkest, small S keeps the highs.
  const S0 = 0.5 - 0.47 * ks.brightness;
  let S = S0;
  const f0 = freq[0] * Math.pow(2, st[0] / 12);
  const period = Math.max(2, Math.round(sr / Math.max(20, f0)));
  // The pluck: one period of noise, low-passed (duller for low brightness) and combed by the pick position.
  const exc = new Float32Array(period);
  const a = 0.15 + 0.85 * ks.brightness;
  let lp = 0;
  for (let k = 0; k < period; k++) {
    lp += a * (random() * 2 - 1 - lp);
    exc[k] = lp;
  }
  const p = Math.round(ks.pick * period);
  if (p > 0) for (let k = period - 1; k >= p; k--) exc[k] -= exc[k - p];
  let mean = 0;
  for (const v of exc) mean += v / period;
  let pk = 0;
  for (let k = 0; k < period; k++) pk = Math.max(pk, Math.abs((exc[k] -= mean)));
  if (pk > 0) for (let k = 0; k < period; k++) exc[k] /= pk;

  let prev = 0;
  let lastF = -1;
  let g = 0;
  for (let i = 0; i < n; i++) {
    const f = Math.max(20, freq[i] * Math.pow(2, st[i] / 12));
    if (f !== lastF) {
      // Loss per trip so the fundamental falls 60 dB in decay seconds. The loss filter alone may take
      // more than that from high notes; then it is made brighter for this pitch (smaller S, Jaffe-Smith
      // decay stretching) and g stays ≤ 1, so the loop stays stable. Overtones still fade faster.
      const rho = Math.pow(10, -3 / (ks.decay * f));
      const oneMinusCos = 1 - Math.cos((2 * Math.PI * f) / sr);
      const h = (s: number) => Math.sqrt(1 - 2 * s * (1 - s) * oneMinusCos);
      S = S0;
      if (h(S0) < rho) S = (1 - Math.sqrt(Math.max(0, 1 - (2 * (1 - rho * rho)) / oneMinusCos))) / 2;
      g = Math.min(1, rho / h(S));
      lastF = f;
    }
    const d = Math.min(size - 4, Math.max(2, sr / f - S));
    // Hermite read at i - d.
    const pos = i - d;
    const j = Math.floor(pos);
    const t = pos - j;
    const xm1 = buf[(j - 1) & mask];
    const x0 = buf[j & mask];
    const x1 = buf[(j + 1) & mask];
    const x2 = buf[(j + 2) & mask];
    const c1 = 0.5 * (x1 - xm1);
    const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
    const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    const y = ((c3 * t + c2) * t + c1) * t + x0;
    const v = g * ((1 - S) * y + S * prev) + (i < period ? exc[i] : 0);
    prev = y;
    buf[i & mask] = v;
    out[i] = v * 0.5;
  }
}

function renderLayer(l: Layer, sfx: Sfx, sr: number): Placed[] {
  const rep = l.repeat;
  if (!rep) return [{ layer: l.index, offset: Math.round(l.start * sr), data: renderLayerOnce(l, sfx, sr, 0, 0) }];
  const out: Placed[] = [];
  const times = repeatTimes(rep);
  for (let k = 0; k < rep.times; k++) {
    const at = times[k];
    if (l.start + at > MAX_SECONDS) break;
    const data = renderLayerOnce(l, sfx, sr, k * rep.pitch, k);
    if (rep.gain) scale(data, dbToGain(k * rep.gain));
    out.push({ layer: l.index, offset: Math.round((l.start + at) * sr), data });
  }
  return out;
}

function mixdown(parts: readonly Placed[], length: number, include: (layer: number) => boolean): Float32Array {
  const mix = new Float32Array(length);
  for (const p of parts) {
    if (!include(p.layer)) continue;
    const end = Math.min(length, p.offset + p.data.length);
    for (let i = p.offset; i < end; i++) mix[i] += p.data[i - p.offset];
  }
  return mix;
}

/**
 * Folds a render into a seamless loop of L samples: the X samples that play after the loop end are
 * blended (equal power) into the first X samples, so the end flows into the start.
 */
export function seamLoop(y: Float32Array, L: number, X: number): Float32Array {
  const z = new Float32Array(L);
  z.set(y.subarray(0, Math.min(L, y.length)));
  for (let i = 0; i < X && i < L; i++) {
    const a = ((i + 0.5) / X) * (Math.PI / 2);
    z[i] = (y[i] ?? 0) * Math.sin(a) + (y[L + i] ?? 0) * Math.cos(a);
  }
  return z;
}

export function render(sfx: Sfx, opts: RenderOptions = {}): Rendered {
  const sr = opts.sampleRate ?? DEFAULT_RATE;
  const mute = new Set(opts.mute ?? []);
  let active = sfx.layers.filter((l) => !l.mute);
  const gateEnd = active.reduce((m, l) => Math.max(m, l.start + l.length), 0);

  // Loops: the loop is as long as the longest gate; layers that reach it play on for the crossfade.
  let loop: Rendered["loop"] = null;
  if (sfx.loop) {
    const seconds = Math.max(0.05, Math.min(gateEnd, MAX_SECONDS - 0.01));
    const crossfade = Math.min(sfx.loop.crossfade, seconds / 2);
    loop = { length: seconds, crossfade };
    active = active.map((l) => (l.start + l.length >= gateEnd - 1e-6 ? { ...l, length: l.length + crossfade } : l));
  }

  const parts = active.flatMap((l) => renderLayer(l, sfx, sr));
  const body = parts.reduce((m, p) => Math.max(m, p.offset + p.data.length), 1);
  const length = Math.min(Math.round(MAX_SECONDS * sr), body + Math.round(fxTail(sfx.master.fx) * sr));

  const finish = (mix: Float32Array) => {
    applyFx(mix, sr, sfx.master.fx, 0);
    dcBlock(mix, sr);
    return loop ? seamLoop(mix, Math.round(loop.length * sr), Math.round(loop.crossfade * sr)) : mix;
  };
  let full = finish(mixdown(parts, length, () => true));
  if (!loop) full = trimTail(full, sr, gateEnd);
  let out = full;
  if (mute.size) out = finish(mixdown(parts, length, (i) => !mute.has(i))).slice(0, full.length);

  // Level stage.
  const { level } = sfx.master;
  const lufs = loudnessMax(full, sr, loop ? LOOP_LOUDNESS_WINDOW : LOUDNESS_WINDOW);
  const { gainDb, shortfallDb, limit: useLimiter, limiterDb } = planLevel(level, sfx.master.gain, gainToDb(peak(full)), lufs);
  const g = dbToGain(gainDb);
  const apply = (x: Float32Array) => {
    scale(x, g);
    if (useLimiter) limit(x, sr, dbToGain(level.ceiling));
  };
  apply(full);
  if (out !== full) apply(out);

  const layers: LayerInfo[] = sfx.layers.map((l) => {
    const own = parts.filter((x) => x.layer === l.index);
    const pk = own.reduce((m, x) => Math.max(m, peak(x.data)), 0);
    return { name: l.name, peakDb: l.mute ? -Infinity : gainToDb(pk * g), muted: l.mute || mute.has(l.index) };
  });

  return {
    samples: out,
    sampleRate: sr,
    gainDb,
    loudness: loudnessMax(full, sr, loop ? LOOP_LOUDNESS_WINDOW : LOUDNESS_WINDOW),
    peakDb: gainToDb(peak(full)),
    shortfallDb,
    limiterDb,
    layers,
    loop,
  };
}

export function renderSpec(spec: SfxSpec, variation = 1, opts: RenderOptions = {}): Rendered {
  return render(resolveSfx(spec, variation), opts);
}
