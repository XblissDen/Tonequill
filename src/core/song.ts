/**
 * The `*.song.json` format: instruments, patterns written as rows of steps (like a tracker), and a
 * sequence of patterns. Parsing turns it into note events with times, checked for miscounted bars.
 *
 * Melodic step tokens: "C4" (note), "C4+E4+G4" (chord), "C4,E4,G4" (fast arpeggio), "~E4" (legato glide
 * from the sounding note), "-" (hold the previous note), "." (rest).
 * Drum tokens: kit keys like "k", "s", "h", several at once "k+h", "." rest. A "!" suffix accents a
 * step (+4 dB), "?" makes it soft (-8 dB). Bars are separated with "|" or given as an array of strings.
 */
import { z } from "zod";
import { KITS, MELODIC, type KitHit } from "./instruments.ts";
import { freqToMidi, isNote, noteToMidi } from "./notes.ts";
import { PRESETS } from "./presets.ts";
import { RECIPES } from "./recipes.ts";
import { formatZodError, parseSpec, resolveSfx, zFx, zLayer, zMaster, type Fx, type LayerSpec, type Sfx, type SfxSpec } from "./sfx.ts";
import { parseKey, type Key } from "./theory.ts";

export const MUSIC_TARGET = -18;
export const MAX_SONG_SECONDS = 600;
const NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,23}$/;
const KIT_KEY_RE = /^[a-z][a-z0-9]?$/;

const zHit = z
  .object({
    sound: z.string().optional().describe('A sound effect from the workspace, e.g. "drums/kick" (edits to it reach every song).'),
    recipe: z.string().optional().describe("A recipe from the guide, e.g. kick, snare, hihat-closed, cymbal, claves."),
    preset: z.string().optional().describe("An sfx preset, e.g. hit."),
    layers: z.array(zLayer).min(1).max(8).optional(),
    master: zMaster.optional(),
    gain: z.number().min(-48).max(24).optional().describe("dB in the kit (hats are usually -8…-12)."),
  })
  .strict();

export const zInstrument = z
  .object({
    preset: z.string().optional().describe("A built-in instrument or kit (guide topic music)."),
    sound: z.string().optional().describe('A sound effect from the workspace played as a melodic instrument (designed at root), e.g. "synth/pluck".'),
    layers: z.array(zLayer).min(1).max(8).optional().describe("Custom melodic instrument: sfx layers designed at root."),
    drums: z.record(z.string(), zHit).optional().describe('Custom kit: key ("k", "s", "h"…) → hit.'),
    root: z.string().optional().describe('Note the layers are designed at (default "C4"; for a sound, its first fixed freq).'),
    transpose: z.number().int().min(-48).max(48).optional().describe("Semitones added to every note (12 = an octave up)."),
    fx: z.array(zFx).max(8).optional().describe("Effects on this instrument's channel (replace the preset's)."),
    gain: z.number().min(-48).max(24).optional().describe("Channel level in dB."),
    pan: z.number().min(-1).max(1).optional().describe("Stereo position: -1 left, 0 center (default), 1 right."),
    poly: z.boolean().optional().describe("Let notes ring over each other (default: a new note cuts the last, except pads, plucks, bells, keys, organ)."),
    glide: z.number().min(0.005).max(4).optional().describe('Seconds a "~" glide takes (default: one step).'),
    arpRate: z.number().min(1).max(120).optional().describe('Notes per second of a "," arpeggio (default 30, NES-style).'),
  })
  .strict();

const zLine = z.union([z.string(), z.array(z.string()).min(1)]);

export const zSongSpec = z
  .object({
    notes: z.string().max(4000).optional(),
    tempo: z.number().min(30).max(300).describe("Beats per minute."),
    beats: z.number().int().min(1).max(16).optional().describe("Beats per bar (default 4)."),
    steps: z.number().int().min(1).max(8).optional().describe("Steps per beat (default 4: sixteenth notes)."),
    swing: z.number().min(0).max(0.5).optional().describe("Delay every second step by this fraction of a step (0.2–0.33 = shuffle)."),
    stereo: z.boolean().optional().describe("Render in stereo (default true): instrument pan, wide reverb, ping-pong delay. false = mono."),
    key: z.string().optional().describe('e.g. "A minor", "C major", "D dorian"; notes outside it are flagged.'),
    seed: z.number().int().optional(),
    instruments: z.record(z.string(), zInstrument),
    patterns: z.record(z.string(), z.record(z.string(), zLine)),
    sequence: z.array(z.string()).min(1).max(512).describe("Pattern names in play order."),
    loop: z
      .union([z.boolean(), z.number().int().min(0)])
      .optional()
      .describe("Where the loop restarts, as an index into sequence (default 0: the whole song loops; 1 = after a one-pattern intro; false = no loop)."),
    master: zMaster.optional(),
  })
  .strict();

export type SongSpec = z.infer<typeof zSongSpec>;
export type InstrumentSpec = z.infer<typeof zInstrument>;

export interface NoteEvent {
  channel: string;
  /** Global step index (from the song start). */
  step: number;
  steps: number;
  time: number;
  duration: number;
  /** Melodic notes (MIDI numbers); empty for drums. */
  midis: number[];
  /** Kit keys for drums. */
  hits: string[];
  /** dB: 0 normal, +4 accent, -8 soft. */
  velocity: number;
  /** The notes are an arpeggio (cycled at the instrument's arpRate) rather than a chord. */
  arp: boolean;
  /** Legato glides inside the note: at seconds from its start, slide to a MIDI note over glide seconds. */
  bends: { at: number; to: number; glide: number }[];
  /** Bar (0-based) and step within it, for messages. */
  bar: number;
  barStep: number;
}

export interface Section {
  pattern: string;
  startBar: number;
  bars: number;
  startTime: number;
}

export interface Instrument {
  name: string;
  kind: "melodic" | "drums";
  /** Melodic: sfx spec whose layers are designed at root. */
  spec?: SfxSpec;
  root: number;
  transpose: number;
  /** Drums: key → sfx spec and gain. */
  kit?: Record<string, { spec: SfxSpec; gain: number }>;
  fx: Fx[];
  gain: number;
  pan: number;
  poly: boolean;
  /** Seconds a glide takes; null = one step. */
  glide: number | null;
  arpRate: number;
  /** The spec has rand/pick values, so notes roll different variations. */
  random: boolean;
}

export interface Song {
  tempo: number;
  beats: number;
  steps: number;
  swing: number;
  stereo: boolean;
  stepTime: number;
  barTime: number;
  key: Key | null;
  seed: number;
  instruments: Record<string, Instrument>;
  events: NoteEvent[];
  sections: Section[];
  bars: number;
  duration: number;
  /** Seconds where the loop restarts; null when the song does not loop. */
  loopStart: number | null;
  loopBar: number | null;
  master: Sfx["master"];
}

function hasRandom(v: unknown): boolean {
  const s = JSON.stringify(v);
  return s.includes('"rand"') || s.includes('"pick"') || s.includes('"wander"');
}

function fail(path: string, msg: string): never {
  throw new Error(`${path}: ${msg}`);
}

/** Layers of an instrument need no length: held layers get the note's length when played. */
function withPlaceholderLength(layers: LayerSpec[]): LayerSpec[] {
  return layers.map((l) => (l.length === undefined && (l.env?.sustain ?? 1) !== 0 ? { ...l, length: 0.5 } : l));
}

function resolveFxList(fx: unknown[] | undefined, seed: number, path: string): Fx[] {
  if (!fx?.length) return [];
  try {
    return resolveSfx({ seed, layers: [{ wave: "sine", length: 0.1, fx: fx as LayerSpec["fx"] }] }, 1).layers[0].fx;
  } catch (e) {
    return fail(path, (e as Error).message.replace(/^layers\.0\.fx\.?/, ""));
  }
}

/** Workspace sound effects a song uses, by name (loaded by the caller: song files stay pure data). */
export type SoundLibrary = ReadonlyMap<string, SfxSpec>;

function soundSpec(name: string, sounds: SoundLibrary | undefined, path: string): SfxSpec {
  const s = sounds?.get(name);
  if (!s) fail(path, `no sound effect "${name}" in the workspace (list_sounds shows what exists).`);
  return structuredClone(s);
}

/** Names of the workspace sounds a (possibly unvalidated) song spec refers to. */
export function songSoundRefs(spec: unknown): string[] {
  const out = new Set<string>();
  const insts = (spec as { instruments?: Record<string, unknown> } | null)?.instruments;
  if (!insts || typeof insts !== "object") return [];
  for (const inst of Object.values(insts)) {
    if (!inst || typeof inst !== "object") continue;
    const i = inst as { sound?: unknown; drums?: Record<string, { sound?: unknown }> };
    if (typeof i.sound === "string") out.add(i.sound);
    if (i.drums && typeof i.drums === "object") for (const h of Object.values(i.drums)) if (h && typeof h.sound === "string") out.add(h.sound);
  }
  return [...out];
}

/** The note a workspace sound is pitched at: its first layer with a fixed note or frequency (C4 if none). */
function soundRoot(spec: SfxSpec): number {
  for (const l of spec.layers) {
    const f = (l as { freq?: unknown }).freq;
    if (typeof f === "string" && isNote(f)) return noteToMidi(f);
    if (typeof f === "number" && f >= 20 && f <= 8000) return Math.round(freqToMidi(f));
  }
  return 60;
}

function hitSpec(hit: KitHit, path: string, sounds?: SoundLibrary): SfxSpec {
  if (hit.sound) {
    // A hit is a one-shot: a looping ambience plays one natural pass.
    const { loop: _, ...spec } = soundSpec(hit.sound, sounds, path);
    return spec;
  }
  if (hit.recipe) {
    const r = RECIPES[hit.recipe];
    if (!r) fail(path, `no recipe "${hit.recipe}". Recipes: ${Object.keys(RECIPES).join(", ")}.`);
    return structuredClone(r);
  }
  if (hit.preset) {
    const p = PRESETS[hit.preset];
    if (!p) fail(path, `no sfx preset "${hit.preset}".`);
    return structuredClone(p);
  }
  if (!hit.layers) fail(path, "give sound, recipe, preset or layers.");
  return { category: "hit", layers: hit.layers, ...(hit.master ? { master: hit.master } : {}) };
}

function resolveInstrument(name: string, raw: InstrumentSpec, seed: number, sounds?: SoundLibrary): Instrument {
  const path = `instruments.${name}`;
  if (!NAME_RE.test(name)) fail(path, "instrument names are letters, digits, - and _ (start with a letter).");
  const given = [raw.preset, raw.layers, raw.drums, raw.sound].filter((x) => x !== undefined).length;
  if (given !== 1) fail(path, "give exactly one of preset, layers, drums or sound.");
  const fromSound = raw.sound ? soundSpec(raw.sound, sounds, `${path}.sound`) : undefined;
  const melodic = raw.preset ? MELODIC[raw.preset] : undefined;
  const kitPreset = raw.preset ? KITS[raw.preset] : undefined;
  if (raw.preset && !melodic && !kitPreset) {
    fail(path, `no instrument preset "${raw.preset}". Melodic: ${Object.keys(MELODIC).join(", ")}. Kits: ${Object.keys(KITS).join(", ")}.`);
  }
  const root = raw.root ? (isNote(raw.root) ? noteToMidi(raw.root) : fail(`${path}.root`, `"${raw.root}" is not a note`)) : fromSound ? soundRoot(fromSound) : 60;
  const transpose = raw.transpose ?? 0;
  const fxRaw = raw.fx ?? melodic?.fx ?? kitPreset?.fx ?? fromSound?.master?.fx;
  const fx = resolveFxList(fxRaw, seed, `${path}.fx`);
  const gain = raw.gain ?? melodic?.gain ?? kitPreset?.gain ?? 0;

  if (raw.drums || kitPreset) {
    const drums = raw.drums ?? kitPreset!.drums;
    const kit: Instrument["kit"] = {};
    for (const [key, hit] of Object.entries(drums)) {
      if (!KIT_KEY_RE.test(key)) fail(`${path}.drums`, `kit key "${key}" must be a lowercase letter, optionally followed by one letter or digit ("k", "s", "h2").`);
      const spec = hitSpec(hit, `${path}.drums.${key}`, sounds);
      try {
        parseSpec(spec);
      } catch (e) {
        fail(`${path}.drums.${key}`, (e as Error).message.replace(/^Invalid sfx spec:\n/, ""));
      }
      kit[key] = { spec, gain: hit.gain ?? 0 };
    }
    const random = Object.values(kit).some((h) => hasRandom(h.spec));
    return { name, kind: "drums", kit, root, transpose, fx, gain, pan: raw.pan ?? 0, poly: true, glide: null, arpRate: 30, random };
  }

  const layers = withPlaceholderLength((raw.layers ?? fromSound?.layers ?? melodic!.layers) as LayerSpec[]);
  const random = hasRandom(layers);
  const spec: SfxSpec = { seed: fromSound?.seed ?? seed, variations: random ? 8 : 1, layers };
  try {
    parseSpec(spec);
  } catch (e) {
    fail(path, (e as Error).message.replace(/^Invalid sfx spec:\n/, ""));
  }
  return {
    name,
    kind: "melodic",
    spec,
    root,
    transpose,
    fx,
    gain,
    pan: raw.pan ?? 0,
    poly: raw.poly ?? melodic?.poly ?? false,
    glide: raw.glide ?? null,
    arpRate: raw.arpRate ?? 30,
    random,
  };
}

interface Token {
  kind: "rest" | "hold" | "notes" | "hits" | "glide";
  midis: number[];
  hits: string[];
  velocity: number;
  arp: boolean;
}

function parseToken(tok: string, drums: Instrument | null, where: string): Token {
  if (tok === ".") return { kind: "rest", midis: [], hits: [], velocity: 0, arp: false };
  if (tok === "-") return { kind: drums ? "rest" : "hold", midis: [], hits: [], velocity: 0, arp: false };
  if (tok.startsWith("~")) {
    if (drums) fail(where, `"${tok}": drums cannot glide.`);
    const n = tok.slice(1);
    if (!isNote(n)) fail(where, `"${tok}" glides to one note, e.g. "~E5".`);
    return { kind: "glide", midis: [noteToMidi(n)], hits: [], velocity: 0, arp: false };
  }
  let body = tok;
  let velocity = 0;
  if (body.endsWith("!")) {
    velocity = 4;
    body = body.slice(0, -1);
  } else if (body.endsWith("?")) {
    velocity = -8;
    body = body.slice(0, -1);
  }
  const arp = body.includes(",");
  if (arp && body.includes("+")) fail(where, `"${tok}": use "+" for a chord or "," for an arpeggio, not both.`);
  const parts = body.split(arp ? "," : "+").filter(Boolean);
  if (!parts.length) fail(where, `"${tok}" is empty.`);
  if (drums) {
    if (arp) fail(where, `"${tok}": drums play several keys with "+", not ",".`);
    for (const p of parts) {
      if (!drums.kit![p]) fail(where, `"${p}" is not in this kit (keys: ${Object.keys(drums.kit!).join(", ")}).`);
    }
    return { kind: "hits", midis: [], hits: parts, velocity, arp: false };
  }
  const midis = parts.map((p) =>
    isNote(p) ? noteToMidi(p) : fail(where, `"${p}" is not a note, "." (rest), "-" (hold), a chord like "C4+E4+G4", an arpeggio "C4,E4,G4" or a glide "~E4".`),
  );
  if (arp && midis.length < 2) fail(where, `"${tok}": an arpeggio needs at least two notes.`);
  return { kind: "notes", midis, hits: [], velocity, arp };
}

/** Splits a channel line into bars of tokens and checks every bar has the right number of steps. */
function lineBars(line: string | string[], barSteps: number, beats: number, steps: number, path: string): string[][] {
  const chunks = (Array.isArray(line) ? line : [line]).flatMap((s) => s.split("|"));
  const bars: string[][] = [];
  const hasBars = Array.isArray(line) || line.includes("|");
  if (!hasBars) {
    const toks = line.trim().split(/\s+/).filter(Boolean);
    if (toks.length % barSteps !== 0) {
      fail(path, `${toks.length} steps is not a whole number of bars (a bar has ${barSteps}: ${beats} beats × ${steps} steps). Separate bars with "|" to find the short one.`);
    }
    for (let i = 0; i < toks.length; i += barSteps) bars.push(toks.slice(i, i + barSteps));
    return bars;
  }
  for (const c of chunks) {
    const toks = c.trim().split(/\s+/).filter(Boolean);
    if (!toks.length) continue;
    if (toks.length !== barSteps) {
      fail(path, `bar ${bars.length + 1} has ${toks.length} steps; a bar has ${barSteps} (${beats} beats × ${steps} steps).`);
    }
    bars.push(toks);
  }
  if (!bars.length) fail(path, "the line is empty.");
  return bars;
}

export function parseSongSpec(input: unknown, sounds?: SoundLibrary): SongSpec {
  const r = zSongSpec.safeParse(input);
  if (!r.success) throw new Error(`Invalid song spec:\n${formatZodError(r.error)}`);
  resolveSong(r.data, sounds);
  return r.data;
}

export function resolveSong(spec: SongSpec, sounds?: SoundLibrary): Song {
  const beats = spec.beats ?? 4;
  const steps = spec.steps ?? 4;
  const barSteps = beats * steps;
  const stepTime = 60 / spec.tempo / steps;
  const swing = spec.swing ?? 0;
  const seed = spec.seed ?? 1;
  const key = spec.key ? (() => {
    try {
      return parseKey(spec.key!);
    } catch (e) {
      return fail("key", (e as Error).message);
    }
  })() : null;

  const names = Object.keys(spec.instruments);
  if (!names.length) fail("instruments", "add at least one instrument.");
  if (names.length > 12) fail("instruments", "at most 12 instruments.");
  const instruments: Record<string, Instrument> = {};
  for (const n of names) instruments[n] = resolveInstrument(n, spec.instruments[n], seed, sounds);

  // Parse every pattern once: channel → bars of tokens.
  const parsed = new Map<string, { bars: number; lines: Map<string, Token[][]> }>();
  for (const [pname, chans] of Object.entries(spec.patterns)) {
    const ppath = `patterns.${pname}`;
    if (!NAME_RE.test(pname)) fail(ppath, "pattern names are letters, digits, - and _ (start with a letter).");
    const lines = new Map<string, Token[][]>();
    let bars = -1;
    let first = "";
    for (const [ch, line] of Object.entries(chans)) {
      const inst = instruments[ch];
      if (!inst) fail(`${ppath}.${ch}`, `no instrument "${ch}" (instruments: ${names.join(", ")}).`);
      const raw = lineBars(line, barSteps, beats, steps, `${ppath}.${ch}`);
      if (bars >= 0 && raw.length !== bars) fail(ppath, `${ch} has ${raw.length} bar(s) but ${first} has ${bars}; every line in a pattern needs the same length.`);
      if (bars < 0) {
        bars = raw.length;
        first = ch;
      }
      lines.set(
        ch,
        raw.map((bar, bi) => bar.map((t, si) => parseToken(t, inst.kind === "drums" ? inst : null, `${ppath}.${ch} bar ${bi + 1} step ${si + 1}`))),
      );
    }
    if (bars < 0) fail(ppath, "the pattern has no lines.");
    parsed.set(pname, { bars, lines });
  }

  const events: NoteEvent[] = [];
  const sections: Section[] = [];
  const open = new Map<string, NoteEvent | null>(); // per channel: the note a "-" would extend
  const timeOf = (g: number) => g * stepTime + (g % 2 === 1 ? swing * stepTime : 0);
  let bar = 0;
  spec.sequence.forEach((pname, si) => {
    const p = parsed.get(pname);
    if (!p) fail(`sequence.${si}`, `no pattern "${pname}" (patterns: ${[...parsed.keys()].join(", ")}).`);
    sections.push({ pattern: pname, startBar: bar, bars: p.bars, startTime: bar * barSteps * stepTime });
    for (const ch of names) if (!p.lines.has(ch)) open.set(ch, null);
    for (const [ch, barsOfTokens] of p.lines) {
      barsOfTokens.forEach((toks, bi) => {
        toks.forEach((t, ti) => {
          const g = (bar + bi) * barSteps + ti;
          if (t.kind === "rest") open.set(ch, null);
          else if (t.kind === "hold") {
            const cur = open.get(ch);
            if (cur) {
              cur.steps++;
              cur.duration = cur.steps * stepTime;
            }
          } else if (t.kind === "glide") {
            const cur = open.get(ch);
            const where = `patterns.${pname}.${ch} bar ${bi + 1} step ${ti + 1}`;
            if (!cur) fail(where, '"~" glides from the note that is sounding, but nothing is (put a note or "-" before it).');
            if (cur.midis.length !== 1 || cur.arp) fail(where, "a glide starts from a single note, not a chord or an arpeggio.");
            const glide = Math.min(instruments[ch].glide ?? stepTime, stepTime * 16);
            cur.bends.push({ at: (g - cur.step) * stepTime, to: t.midis[0], glide });
            cur.steps++;
            cur.duration = cur.steps * stepTime;
          } else {
            const e: NoteEvent = {
              channel: ch,
              step: g,
              steps: 1,
              time: timeOf(g),
              duration: stepTime,
              midis: t.midis,
              hits: t.hits,
              velocity: t.velocity,
              arp: t.arp,
              bends: [],
              bar: bar + bi,
              barStep: ti,
            };
            events.push(e);
            open.set(ch, t.kind === "notes" ? e : null);
          }
        });
      });
    }
    bar += p.bars;
  });

  const duration = bar * barSteps * stepTime;
  if (duration > MAX_SONG_SECONDS) fail("sequence", `the song is ${Math.round(duration)} s long; the limit is ${MAX_SONG_SECONDS} s.`);
  let loopIndex: number | null = spec.loop === false ? null : spec.loop === true || spec.loop === undefined ? 0 : spec.loop;
  if (loopIndex !== null && loopIndex >= sections.length) fail("loop", `the sequence has ${sections.length} entries; loop must be 0…${sections.length - 1} or false.`);

  let master: Sfx["master"];
  try {
    master = resolveSfx({ seed, layers: [{ wave: "sine", length: 0.1 }], ...(spec.master ? { master: spec.master } : {}) }, 1).master;
  } catch (e) {
    return fail("master", (e as Error).message.replace(/^master\.?/, ""));
  }
  if (spec.master?.level?.target === undefined) master.level.target = MUSIC_TARGET;

  events.sort((a, b) => a.time - b.time || a.channel.localeCompare(b.channel));
  const loopSection = loopIndex === null ? null : sections[loopIndex];
  return {
    tempo: spec.tempo,
    beats,
    steps,
    swing,
    stereo: spec.stereo !== false,
    stepTime,
    barTime: barSteps * stepTime,
    key,
    seed,
    instruments,
    events,
    sections,
    bars: bar,
    duration,
    loopStart: loopSection ? loopSection.startTime : null,
    loopBar: loopSection ? loopSection.startBar : null,
    master,
  };
}

/**
 * The pitches a note sounds, as time spans (absolute seconds): one per chord tone, an arpeggio's notes
 * each across the whole note, and glides split at the middle of each slide. weight is the share of the
 * span each pitch gets (arpeggios: 1 / number of notes).
 */
export function noteSpans(e: NoteEvent): { midi: number; from: number; to: number; weight: number }[] {
  const end = e.time + e.duration;
  if (!e.bends.length) return e.midis.map((midi) => ({ midi, from: e.time, to: end, weight: e.arp ? 1 / e.midis.length : 1 }));
  const out: { midi: number; from: number; to: number; weight: number }[] = [];
  let pitch = e.midis[0];
  let from = e.time;
  for (const b of e.bends) {
    const mid = Math.min(end, e.time + b.at + b.glide / 2);
    out.push({ midi: pitch, from, to: mid, weight: 1 });
    pitch = b.to;
    from = mid;
  }
  out.push({ midi: pitch, from, to: end, weight: 1 });
  return out.filter((sp) => sp.to > sp.from);
}

// ---------- files ----------

const zSongFile = z
  .object({
    tonequill: z.literal(1),
    kind: z.literal("song"),
    ...zSongSpec.shape,
    created: z.string().optional(),
    updated: z.string().optional(),
  })
  .strict();

export interface SongDoc {
  spec: SongSpec;
  /** The workspace sounds the song refers to, as loaded with it. */
  sounds: SoundLibrary;
  created: string;
  updated: string;
}

export function newSongDoc(spec: unknown, sounds: SoundLibrary = new Map()): SongDoc {
  const now = new Date().toISOString();
  return { spec: parseSongSpec(spec, sounds), sounds, created: now, updated: now };
}

export function songDocFromJSON(json: unknown, sounds: SoundLibrary = new Map()): SongDoc {
  const r = zSongFile.safeParse(json);
  if (!r.success) throw new Error(formatZodError(r.error));
  const { tonequill: _v, kind: _k, created, updated, ...spec } = r.data;
  const now = new Date().toISOString();
  return { spec: parseSongSpec(spec, sounds), sounds, created: created ?? now, updated: updated ?? now };
}

export function songDocToJSON(doc: SongDoc): Record<string, unknown> {
  const s = doc.spec;
  const out: Record<string, unknown> = { tonequill: 1, kind: "song" };
  for (const k of ["notes", "tempo", "beats", "steps", "swing", "stereo", "key", "seed", "loop"] as const) if (s[k] !== undefined) out[k] = s[k];
  out.instruments = s.instruments;
  out.patterns = s.patterns;
  out.sequence = s.sequence;
  if (s.master && Object.keys(s.master).length) out.master = s.master;
  out.created = doc.created;
  out.updated = doc.updated;
  return out;
}
