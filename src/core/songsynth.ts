/** Renders a song: every note through the sfx synth, channels with their fx, then the master and level. */
import { LOOP_LOUDNESS_WINDOW, loudnessMax } from "./analysis.ts";
import { applyFx, dcBlock, limit, peak, scale, trimTail } from "./dsp.ts";
import { dbToGain, gainToDb } from "./notes.ts";
import { resolveSfx } from "./sfx.ts";
import { resolveSong, type Instrument, type NoteEvent, type Song, type SongSpec } from "./song.ts";
import { DEFAULT_RATE, render } from "./synth.ts";

/** Seconds of ringing kept past the last bar (wrapped into the loop for looping songs). */
const TAIL = 6;
const CUT_FADE = 0.005;

export interface ChannelInfo {
  name: string;
  peakDb: number;
  muted: boolean;
}

export interface SongRendered {
  samples: Float32Array;
  sampleRate: number;
  duration: number;
  loopStart: number | null;
  gainDb: number;
  loudness: number;
  peakDb: number;
  shortfallDb: number;
  limiterDb: number;
  channels: ChannelInfo[];
}

export interface SongRenderOptions {
  sampleRate?: number;
  /** Instrument names left out of the output (the level still comes from the full mix). */
  mute?: readonly string[];
}

class NoteCache {
  private readonly map = new Map<string, Float32Array>();
  get(key: string, make: () => Float32Array): Float32Array {
    let v = this.map.get(key);
    if (!v) {
      v = make();
      this.map.set(key, v);
    }
    return v;
  }
}

function renderMelodic(inst: Instrument, song: Song, midi: number, ev: NoteEvent, variation: number, sr: number): Float32Array {
  const sfx = resolveSfx(inst.spec!, variation);
  for (const l of sfx.layers) if (l.env.sustain > 0) l.length = ev.duration;
  sfx.master = {
    ...sfx.master,
    pitch: midi - inst.root + inst.transpose + song.master.pitch,
    gain: 0,
    fx: [],
    level: { ...sfx.master.level, mode: "off" },
  };
  sfx.loop = null;
  return render(sfx, { sampleRate: sr }).samples;
}

function renderHit(inst: Instrument, key: string, variation: number, sr: number): Float32Array {
  const hit = inst.kit![key];
  const count = hit.spec.variations ?? 1;
  const out = render(resolveSfx(hit.spec, ((variation - 1) % count) + 1), { sampleRate: sr }).samples.slice();
  scale(out, dbToGain(hit.gain));
  return out;
}

function addInto(buf: Float32Array, data: Float32Array, at: number, gain: number, cut: number | null, sr: number): void {
  const end = Math.min(buf.length, at + data.length, cut ?? Infinity);
  const fade = cut !== null ? Math.max(1, Math.round(CUT_FADE * sr)) : 0;
  for (let i = at; i < end; i++) {
    let v = data[i - at] * gain;
    if (cut !== null && i > cut - fade) v *= (cut - i) / fade;
    buf[i] += v;
  }
}

/** One buffer per instrument, after its fx and gain. */
function renderChannels(song: Song, sr: number): Map<string, Float32Array> {
  const total = Math.round((song.duration + TAIL) * sr);
  const cache = new NoteCache();
  const channels = new Map<string, Float32Array>();
  for (const inst of Object.values(song.instruments)) {
    const buf = new Float32Array(total);
    const evs = song.events.filter((e) => e.channel === inst.name);
    let count = 0;
    evs.forEach((ev, k) => {
      const at = Math.round(ev.time * sr);
      const next = !inst.poly && k + 1 < evs.length ? Math.round(evs[k + 1].time * sr) : null;
      const gain = dbToGain(ev.velocity);
      const variation = inst.random ? (count % 8) + 1 : 1;
      count++;
      if (inst.kind === "drums") {
        for (const key of ev.hits) addInto(buf, cache.get(`${inst.name}|${key}|${variation}`, () => renderHit(inst, key, variation, sr)), at, gain, null, sr);
      } else {
        for (const midi of ev.midis) {
          const data = cache.get(`${inst.name}|${midi}|${ev.steps}|${variation}`, () => renderMelodic(inst, song, midi, ev, variation, sr));
          addInto(buf, data, at, gain, next, sr);
        }
      }
    });
    applyFx(buf, sr, inst.fx, 0);
    scale(buf, dbToGain(inst.gain));
    channels.set(inst.name, buf);
  }
  return channels;
}

/** Folds what rings past the end back into the loop, so the repeat sounds like a real second pass. */
function wrapLoop(y: Float32Array, end: number, loopStart: number): Float32Array {
  const span = end - loopStart;
  const out = y.slice(0, end);
  if (span <= 0) return out;
  for (let i = end; i < y.length; i++) out[loopStart + ((i - end) % span)] += y[i];
  return out;
}

export function renderSong(song: Song, opts: SongRenderOptions = {}): SongRendered {
  const sr = opts.sampleRate ?? DEFAULT_RATE;
  const mute = new Set(opts.mute ?? []);
  const channels = renderChannels(song, sr);
  const end = Math.round(song.duration * sr);
  const loopAt = song.loopStart === null ? null : Math.round(song.loopStart * sr);

  const mixdown = (include: (name: string) => boolean) => {
    const total = Math.round((song.duration + TAIL) * sr);
    const y = new Float32Array(total);
    for (const [name, buf] of channels) {
      if (!include(name)) continue;
      for (let i = 0; i < total; i++) y[i] += buf[i];
    }
    applyFx(y, sr, song.master.fx, 0);
    dcBlock(y, sr);
    return loopAt === null ? trimTail(y, sr, song.duration) : wrapLoop(y, end, loopAt);
  };

  const full = mixdown(() => true);
  const out = mute.size ? mixdown((n) => !mute.has(n)).slice(0, full.length) : full;

  // Level stage (as for sfx loops: loudness over 3 s windows).
  const { level } = song.master;
  const p = peak(full);
  const peakDb = gainToDb(p);
  const lufs = loudnessMax(full, sr, LOOP_LOUDNESS_WINDOW);
  let gainDb = song.master.gain;
  let shortfallDb = 0;
  let useLimiter = false;
  if (p > 0) {
    const toCeiling = level.ceiling - peakDb;
    if (level.mode === "loudness") {
      const toTarget = level.target + song.master.gain - lufs;
      if (toTarget > toCeiling + 0.05) {
        if (level.limit) {
          gainDb = toTarget;
          useLimiter = true;
        } else {
          gainDb = toCeiling;
          shortfallDb = toTarget - toCeiling;
        }
      } else gainDb = toTarget;
    } else if (level.mode === "peak") gainDb = toCeiling + Math.min(0, song.master.gain);
  }
  const g = dbToGain(gainDb);
  for (const x of out === full ? [full] : [full, out]) {
    scale(x, g);
    if (useLimiter) limit(x, sr, dbToGain(level.ceiling));
  }

  return {
    samples: out,
    sampleRate: sr,
    duration: song.duration,
    loopStart: song.loopStart,
    gainDb,
    loudness: loudnessMax(full, sr, LOOP_LOUDNESS_WINDOW),
    peakDb: gainToDb(peak(full)),
    shortfallDb,
    limiterDb: useLimiter ? Math.max(0, gainDb - (level.ceiling - peakDb)) : 0,
    channels: [...channels].map(([name, buf]) => ({ name, peakDb: gainToDb(peak(buf) * g), muted: mute.has(name) })),
  };
}

export function renderSongSpec(spec: SongSpec, opts: SongRenderOptions = {}): SongRendered {
  return renderSong(resolveSong(spec), opts);
}
