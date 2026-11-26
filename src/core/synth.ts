/** Renders a resolved sfx to mono samples: layers → layer fx → mix → master fx → level. */
import { loudnessMax } from "./analysis.ts";
import { applyFx, dcBlock, fxTail, limit, peak, scale, series, trimTail } from "./dsp.ts";
import { dbToGain, gainToDb } from "./notes.ts";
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

  if (TONAL.includes(l.wave)) {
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
          s += osc(l.wave, ph, dt, duty ? duty[i] : 0.5, blep);
        }
        phases[v] += Math.min(dt, 0.5);
        phases[v] -= Math.floor(phases[v]);
      }
      out[i] = s * norm;
    }
  } else {
    let held = 0;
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

function renderLayer(l: Layer, sfx: Sfx, sr: number): Placed[] {
  const rep = l.repeat;
  if (!rep) return [{ layer: l.index, offset: Math.round(l.start * sr), data: renderLayerOnce(l, sfx, sr, 0, 0) }];
  const out: Placed[] = [];
  for (let k = 0; k < rep.times; k++) {
    const data = renderLayerOnce(l, sfx, sr, k * rep.pitch, k);
    if (rep.gain) scale(data, dbToGain(k * rep.gain));
    out.push({ layer: l.index, offset: Math.round((l.start + k * rep.interval) * sr), data });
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

export function render(sfx: Sfx, opts: RenderOptions = {}): Rendered {
  const sr = opts.sampleRate ?? DEFAULT_RATE;
  const mute = new Set(opts.mute ?? []);
  const active = sfx.layers.filter((l) => !l.mute);
  const parts = active.flatMap((l) => renderLayer(l, sfx, sr));
  const body = parts.reduce((m, p) => Math.max(m, p.offset + p.data.length), 1);
  const length = Math.min(Math.round(MAX_SECONDS * sr), body + Math.round(fxTail(sfx.master.fx) * sr));

  const finish = (mix: Float32Array) => {
    applyFx(mix, sr, sfx.master.fx, 0);
    dcBlock(mix, sr);
    return mix;
  };
  let full = finish(mixdown(parts, length, () => true));
  const minLen = active.reduce((m, l) => Math.max(m, l.start + l.length), 0);
  full = trimTail(full, sr, minLen);
  let out = full;
  if (mute.size) out = finish(mixdown(parts, length, (i) => !mute.has(i))).slice(0, full.length);

  // Level stage.
  const { level } = sfx.master;
  const p = peak(full);
  const peakDb = gainToDb(p);
  const lufs = loudnessMax(full, sr);
  let gainDb = sfx.master.gain;
  let shortfallDb = 0;
  let useLimiter = false;
  if (p > 0) {
    const toCeiling = level.ceiling - peakDb;
    if (level.mode === "loudness") {
      const toTarget = level.target + sfx.master.gain - lufs;
      if (toTarget > toCeiling + 0.05) {
        if (level.limit) {
          gainDb = toTarget;
          useLimiter = true;
        } else {
          gainDb = toCeiling;
          shortfallDb = toTarget - toCeiling;
        }
      } else gainDb = toTarget;
    } else if (level.mode === "peak") {
      gainDb = toCeiling + Math.min(0, sfx.master.gain);
    }
  }
  const g = dbToGain(gainDb);
  const apply = (x: Float32Array) => {
    scale(x, g);
    if (useLimiter) limit(x, sr, dbToGain(level.ceiling));
  };
  apply(full);
  if (out !== full) apply(out);
  const limiterDb = useLimiter ? Math.max(0, gainDb - (level.ceiling - peakDb)) : 0;

  const layers: LayerInfo[] = sfx.layers.map((l) => {
    const own = parts.filter((x) => x.layer === l.index);
    const pk = own.reduce((m, x) => Math.max(m, peak(x.data)), 0);
    return { name: l.name, peakDb: l.mute ? -Infinity : gainToDb(pk * g), muted: l.mute || mute.has(l.index) };
  });

  return {
    samples: out,
    sampleRate: sr,
    gainDb,
    loudness: loudnessMax(full, sr),
    peakDb: gainToDb(peak(full)),
    shortfallDb,
    limiterDb,
    layers,
  };
}

export function renderSpec(spec: SfxSpec, variation = 1, opts: RenderOptions = {}): Rendered {
  return render(resolveSfx(spec, variation), opts);
}
