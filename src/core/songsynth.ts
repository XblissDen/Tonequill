/** Renders a song: every note through the sfx synth, channels with their fx, then the master and level. */
import { LOOP_LOUDNESS_WINDOW, loudnessMax } from "./analysis.ts";
import { applyFx, dcBlock, limiterGain, peak, scale, trimTail } from "./dsp.ts";
import { applyFxStereo, mid, panGains, stereoWidth, trimStereo, type Stereo } from "./stereo.ts";
import { dbToGain, gainToDb } from "./notes.ts";
import { resolveSfx } from "./sfx.ts";
import { adaptiveOf, MAIN_CLIP, resolveSong, type Instrument, type NoteEvent, type Song, type SongSpec, type SoundLibrary } from "./song.ts";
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
  /** Mono mix, or (L + R) / 2 for stereo songs: for previews and analysis. */
  samples: Float32Array;
  /** Left and right for stereo songs; null when the song is mono. */
  stereo: Stereo | null;
  /** Side/mid energy ratio of the mix (0 = mono). */
  width: number;
  sampleRate: number;
  duration: number;
  loopStart: number | null;
  gainDb: number;
  loudness: number;
  peakDb: number;
  shortfallDb: number;
  limiterDb: number;
  channels: ChannelInfo[];
  /** Stem mixes (when asked for): same master fx, gain and limiter curve as the mix, so they add up to it. */
  stems: SongStem[];
}

export interface SongStem {
  name: string;
  /** One buffer (mono) or two (left, right), as long as the mix. */
  channels: Float32Array[];
  peakDb: number;
}

export interface SongRenderOptions {
  sampleRate?: number;
  /** Instrument names left out of the output (the level still comes from the full mix). */
  mute?: readonly string[];
  /** Use this gain instead of levelling the mix (clips share the main clip's gain, so a calm clip stays calm). */
  fixedGainDb?: number;
  /** Stem → instruments: also render each stem. */
  stems?: Record<string, readonly string[]> | null;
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
  if (ev.arp) {
    // An arpeggio is one note that cycles through the chord tones (relative to the first).
    const steps = ev.midis.map((m) => m - ev.midis[0]);
    for (const l of sfx.layers) l.arp = { steps, rate: inst.arpRate, loop: true };
  }
  if (ev.bends.length) {
    // Glides: hold the pitch, then slide (linear in semitones) to each new note.
    const pts: { t: number; v: number; c?: "lin" }[] = [{ t: 0, v: 0 }];
    let cur = 0;
    for (const b of ev.bends) {
      pts.push({ t: b.at, v: cur });
      cur = b.to - ev.midis[0];
      pts.push({ t: b.at + b.glide, v: cur, c: "lin" });
    }
    sfx.bend = pts;
  }
  return render(sfx, { sampleRate: sr }).samples;
}

function renderHit(inst: Instrument, key: string, variation: number, sr: number): Float32Array {
  const hit = inst.kit![key];
  const count = hit.spec.variations ?? 1;
  const out = render(resolveSfx(hit.spec, ((variation - 1) % count) + 1), { sampleRate: sr }).samples.slice();
  scale(out, dbToGain(hit.gain));
  return out;
}

/** A channel strip or the master: one buffer (mono songs) or two (left, right). */
type Bus = Float32Array[];

function addInto(bus: Bus, data: Float32Array, at: number, gain: number, cut: number | null, pan: [number, number], sr: number): void {
  const end = Math.min(bus[0].length, at + data.length, cut ?? Infinity);
  const fade = cut !== null ? Math.max(1, Math.round(CUT_FADE * sr)) : 0;
  const [gl, gr] = bus.length === 2 ? pan : [1, 0];
  for (let i = at; i < end; i++) {
    let v = data[i - at] * gain;
    if (cut !== null && i > cut - fade) v *= (cut - i) / fade;
    bus[0][i] += v * gl;
    if (bus.length === 2) bus[1][i] += v * gr;
  }
}

function busFx(bus: Bus, sr: number, fx: Song["master"]["fx"]): void {
  if (bus.length === 2) applyFxStereo({ l: bus[0], r: bus[1] }, sr, fx, 0);
  else applyFx(bus[0], sr, fx, 0);
}

const busPeak = (bus: Bus) => Math.max(...bus.map((x) => peak(x)));

/** One bus per instrument (panned in stereo songs), after its fx and gain. */
function renderChannels(song: Song, sr: number): Map<string, Bus> {
  const total = Math.round((song.duration + TAIL) * sr);
  const width = song.stereo ? 2 : 1;
  const cache = new NoteCache();
  const channels = new Map<string, Bus>();
  for (const inst of Object.values(song.instruments)) {
    const bus: Bus = Array.from({ length: width }, () => new Float32Array(total));
    const pan = panGains(inst.pan);
    const evs = song.events.filter((e) => e.channel === inst.name);
    let count = 0;
    evs.forEach((ev, k) => {
      const at = Math.round(ev.time * sr);
      const next = !inst.poly && k + 1 < evs.length ? Math.round(evs[k + 1].time * sr) : null;
      const gain = dbToGain(ev.velocity);
      const variation = inst.random ? (count % 8) + 1 : 1;
      count++;
      if (inst.kind === "drums") {
        for (const key of ev.hits) addInto(bus, cache.get(`${inst.name}|${key}|${variation}`, () => renderHit(inst, key, variation, sr)), at, gain, null, pan, sr);
      } else {
        // An arpeggio renders once (from its first note); a chord renders each of its notes.
        const bends = ev.bends.map((b) => `${b.at.toFixed(4)}>${b.to}`).join(";");
        for (const midi of ev.arp ? [ev.midis[0]] : ev.midis) {
          const key = `${inst.name}|${ev.arp ? ev.midis.join(",") : midi}|${ev.steps}|${variation}|${bends}`;
          const data = cache.get(key, () => renderMelodic(inst, song, midi, ev, variation, sr));
          addInto(bus, data, at, gain, next, pan, sr);
        }
      }
    });
    busFx(bus, sr, inst.fx);
    for (const x of bus) scale(x, dbToGain(inst.gain));
    channels.set(inst.name, bus);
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

  // Sum some channels, then the master fx; loops fold their tail into the loop start, one-shots are
  // trimmed (or cut to a given length, so stems line up with the mix).
  const mixdown = (include: (name: string) => boolean, length?: number): Bus => {
    const total = Math.round((song.duration + TAIL) * sr);
    const y: Bus = Array.from({ length: song.stereo ? 2 : 1 }, () => new Float32Array(total));
    for (const [name, bus] of channels) {
      if (!include(name)) continue;
      bus.forEach((x, c) => {
        const dst = y[c];
        for (let i = 0; i < total; i++) dst[i] += x[i];
      });
    }
    busFx(y, sr, song.master.fx);
    for (const x of y) dcBlock(x, sr);
    if (loopAt !== null) return y.map((x) => wrapLoop(x, end, loopAt));
    if (length !== undefined) return y.map((x) => fit(x, length));
    if (y.length === 2) {
      const t = trimStereo({ l: y[0], r: y[1] }, sr, song.duration);
      return [t.l, t.r];
    }
    return [trimTail(y[0], sr, song.duration)];
  };

  const full = mixdown(() => true);
  const len = full[0].length;
  const out = mute.size ? mixdown((n) => !mute.has(n), len) : full;
  const stemDefs = Object.entries(opts.stems ?? {});
  const stems = stemDefs.map(([name, insts]) => ({ name, bus: mixdown((n) => insts.includes(n), len) }));

  // Level stage (as for sfx loops: loudness over 3 s windows; stereo channels add their power).
  const { level } = song.master;
  const p = busPeak(full);
  const peakDb = gainToDb(p);
  const lufs = loudnessMax(full, sr, LOOP_LOUDNESS_WINDOW);
  let gainDb = song.master.gain;
  let shortfallDb = 0;
  let useLimiter = false;
  if (opts.fixedGainDb !== undefined) {
    gainDb = opts.fixedGainDb;
    useLimiter = level.limit && p > 0 && gainDb > level.ceiling - peakDb;
  } else if (p > 0) {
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
  for (const x of full) scale(x, g);
  // The limiter's curve comes from the full mix; muted previews and stems get the same curve.
  const env = useLimiter ? limiterGain(full[0], sr, dbToGain(level.ceiling), full[1]) : null;
  const ceiling = dbToGain(level.ceiling);
  for (const bus of [...new Set([full, out, ...stems.map((st) => st.bus)])]) {
    for (const x of bus) {
      if (bus !== full) scale(x, g);
      if (env) for (let i = 0; i < x.length; i++) x[i] *= env[i];
      if (env && bus === full) for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > ceiling) x[i] = Math.sign(x[i]) * ceiling;
    }
  }

  const stereo = out.length === 2 ? { l: out[0], r: out[1] } : null;
  return {
    samples: stereo ? mid(stereo) : out[0],
    stereo,
    sampleRate: sr,
    duration: song.duration,
    loopStart: song.loopStart,
    gainDb,
    loudness: loudnessMax(full, sr, LOOP_LOUDNESS_WINDOW),
    peakDb: gainToDb(busPeak(full)),
    width: full.length === 2 ? stereoWidth({ l: full[0], r: full[1] }) : 0,
    shortfallDb,
    limiterDb: useLimiter ? Math.max(0, gainDb - (level.ceiling - peakDb)) : 0,
    channels: [...channels].map(([name, bus]) => ({ name, peakDb: gainToDb(busPeak(bus) * g), muted: mute.has(name) })),
    stems: stems.map((st) => ({ name: st.name, channels: st.bus, peakDb: gainToDb(busPeak(st.bus)) })),
  };
}

/** Cuts or zero-pads x to length samples. */
function fit(x: Float32Array, length: number): Float32Array {
  if (x.length === length) return x;
  const out = new Float32Array(length);
  out.set(x.subarray(0, length));
  return out;
}

export interface ClipRender {
  name: string;
  /** The clip that follows a one-shot clip. */
  next: string | null;
  song: Song;
  render: SongRendered;
}

/**
 * Every clip of a song: main is levelled as usual, the others play at main's gain, so a calm clip stays
 * calmer than a battle clip. stems: true renders the stems of every clip, "main" only of main.
 */
export function renderClips(
  spec: SongSpec,
  sounds?: SoundLibrary,
  opts: { sampleRate?: number; stems?: boolean | "main"; only?: string } = {},
): ClipRender[] {
  const ad = adaptiveOf(spec);
  const wanted = (name: string) => !opts.only || opts.only === name;
  const stemsFor = (name: string) => (opts.stems === true || (opts.stems === "main" && name === MAIN_CLIP)) && wanted(name) ? ad.stems : null;
  const mainSong = resolveSong(spec, sounds);
  const main = renderSong(mainSong, { sampleRate: opts.sampleRate, stems: stemsFor(MAIN_CLIP) });
  const out: ClipRender[] = wanted(MAIN_CLIP) ? [{ name: MAIN_CLIP, next: null, song: mainSong, render: main }] : [];
  for (const c of ad.clips.slice(1)) {
    if (!wanted(c.name)) continue;
    const song = resolveSong(spec, sounds, c.name);
    out.push({ name: c.name, next: c.next, song, render: renderSong(song, { sampleRate: opts.sampleRate, stems: stemsFor(c.name), fixedGainDb: main.gainDb }) });
  }
  if (opts.only && !out.length) throw new Error(`no clip "${opts.only}" (clips: ${ad.clips.map((c) => c.name).join(", ")}).`);
  return out;
}

export function renderSongSpec(spec: SongSpec, opts: SongRenderOptions = {}): SongRendered {
  return renderSong(resolveSong(spec), opts);
}
