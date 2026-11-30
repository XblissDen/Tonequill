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
import { formatZodError, mixSeed, parseSpec, resolveSfx, rng, zFx, zLayer, zMaster, type Fx, type LayerSpec, type Sfx, type SfxSpec } from "./sfx.ts";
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
    humanize: z.lazy(() => zHumanize).optional().describe("This instrument's own humanize (overrides the song's)."),
  })
  .strict();

const zLine = z.union([z.string(), z.array(z.string()).min(1)]);

const zShift = z.union([z.number().int().min(-48).max(48), z.record(z.string(), z.number().int().min(-48).max(48))]);

/** A pattern made from another one: fewer bars or parts, moved up or down, some lines or bars rewritten. */
const zDerived = z
  .object({
    from: z.string().describe("The pattern this one is made from (it may itself be made from another)."),
    bars: z.tuple([z.number().int().min(1), z.number().int().min(1)]).optional().describe("[first, last] bars of it to keep (1-based)."),
    drop: z.array(z.string()).optional().describe("Instruments left out: a breakdown, a solo."),
    transpose: zShift.optional().describe("Semitones for every melodic line, or {instrument: semitones}. Drums stay."),
    degrees: zShift
      .optional()
      .describe("Steps along the song's key, so the shape stays in key (a melodic sequence: 1 = a step up, 2 = a third). Or {instrument: steps}."),
    set: z
      .record(z.string(), zLine)
      .optional()
      .describe('Lines written over the result: "lead" (the whole line, or a new instrument) or "lead:4" (bar 4 only).'),
  })
  .strict();

const zHumanize = z
  .object({
    time: z.number().min(0).max(40).optional().describe("± ms of random timing per note (5–12 feels played; tight drums 3–6)."),
    velocity: z.number().min(0).max(12).optional().describe("± dB of random level per note (1–3)."),
  })
  .strict();

const zLoop = z
  .union([z.boolean(), z.number().int().min(0)])
  .optional()
  .describe("Where the loop restarts, as an index into sequence (default 0: the whole song loops; 1 = after a one-pattern intro; false = no loop).");

const zClip = z
  .object({
    sequence: z.array(z.string()).min(1).max(512).describe("Pattern names in play order."),
    loop: zLoop,
    next: z.string().optional().describe('Clip that follows when this one ends (loop false only): a stinger or fill going back to "main".'),
  })
  .strict();

export const TRANSITION_AT = ["now", "beat", "bar", "end"] as const;
export const TRANSITION_FADES = ["none", "in", "out", "cross"] as const;

const zTransition = z
  .object({
    from: z.string().optional().describe('Clip it applies from, or "any" (default).'),
    to: z.string().optional().describe('Clip it applies to, or "any" (default).'),
    at: z.enum(TRANSITION_AT).optional().describe('When the switch happens: "bar" (default: the next bar line), "beat", "now", or "end" (when the clip ends).'),
    start: z.enum(["start", "same"]).optional().describe('"start" (default) plays the new clip from its beginning; "same" keeps the position (for arrangements of the same length).'),
    fade: z.enum(TRANSITION_FADES).optional().describe('"out" (default with start: the old clip fades), "cross" (default with same), "in", "none".'),
    beats: z.number().min(0).max(64).optional().describe("Fade length in beats (default 1)."),
    via: z.string().optional().describe("A one-shot clip (loop false) played in between: a fill or a riser."),
  })
  .strict();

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
    patterns: z
      .record(z.string(), z.union([zDerived, z.record(z.string(), zLine)]))
      .describe('Pattern → instrument → bars of steps; or {"from": "A", "transpose" | "degrees" | "bars" | "drop" | "set": …} for a variation of another pattern.'),
    sequence: z.array(z.string()).min(1).max(512).describe("Pattern names in play order."),
    loop: zLoop,
    humanize: zHumanize.optional().describe("Small random timing and level changes per note, so parts sound played rather than sequenced (off by default)."),
    stems: z
      .record(z.string(), z.array(z.string()).min(1))
      .optional()
      .describe('Adaptive layers: stem → instruments, e.g. {"base": ["bass", "pad"], "drums": ["drums"], "lead": ["lead"]}. Every instrument in one stem; each stem exports as its own WAV, played in sync.'),
    intensity: z
      .record(z.string(), z.array(z.string()))
      .optional()
      .describe('Intensity levels, calm to intense → the stems that play, e.g. {"calm": ["base"], "explore": ["base", "drums"], "combat": ["base", "drums", "lead"]}. The first is the default.'),
    clips: z
      .record(z.string(), zClip)
      .optional()
      .describe('More sections of the piece to switch between in game (explore → combat): own sequence and loop; instruments, patterns and tempo are shared. The song\'s own sequence is clip "main".'),
    transitions: z.array(zTransition).max(64).optional().describe("How clips switch (default: any → any at the next bar, from the start, the old clip fading out over 1 beat)."),
    master: zMaster.optional(),
  })
  .strict();

export type SongSpec = z.infer<typeof zSongSpec>;
export type TransitionSpec = z.infer<typeof zTransition>;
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
  /** Humanize: seconds the note is played early (-) or late (+); the written time stays on the grid. */
  nudge: number;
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
  /** The clip this is: "main" (the song's own sequence) or a name from clips. */
  clip: string;
}

/** A transition with its defaults filled in. */
export interface Transition {
  from: string;
  to: string;
  at: (typeof TRANSITION_AT)[number];
  start: "start" | "same";
  fade: (typeof TRANSITION_FADES)[number];
  beats: number;
  via: string | null;
}

/** The adaptive parts of a song: stems, intensity levels, clips and transitions. */
export interface Adaptive {
  /** Stem → instruments; null when the song has no stems. */
  stems: Record<string, string[]> | null;
  /** Intensity levels in order → stems that play. */
  intensity: { name: string; stems: string[] }[];
  /** "main" first, then the clips, with what follows a one-shot. */
  clips: { name: string; next: string | null }[];
  transitions: Transition[];
}

export const MAIN_CLIP = "main";
export const DEFAULT_TRANSITION: Transition = { from: "any", to: "any", at: "bar", start: "start", fade: "out", beats: 1, via: null };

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
  if (name === "from") fail(path, '"from" is reserved (it makes a pattern from another one); pick another instrument name.');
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

type DerivedPattern = z.infer<typeof zDerived>;

/** A pattern written as {"from": …} rather than as lines. */
export function isDerived(p: unknown): p is DerivedPattern {
  return typeof p === "object" && p !== null && typeof (p as { from?: unknown }).from === "string";
}

/** Moves a note n steps along the key's scale; a note outside the key keeps its distance from the step below it. */
function moveInKey(key: Key, midi: number, n: number): number {
  const scale = [...key.pcs].map((p) => (((p - key.tonic) % 12) + 12) % 12).sort((a, b) => a - b);
  const rel = midi - key.tonic;
  const oct = Math.floor(rel / 12);
  const pcRel = rel - oct * 12;
  let i = scale.length - 1;
  while (i > 0 && scale[i] > pcRel) i--;
  const offset = pcRel - scale[i];
  const j = i + n;
  const len = scale.length;
  const octs = Math.floor(j / len);
  return key.tonic + 12 * (oct + octs) + scale[((j % len) + len) % len] + offset;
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
  const ad = adaptiveOf(r.data);
  for (const c of ad.clips) if (c.name !== MAIN_CLIP) resolveSong(r.data, sounds, c.name);
  return r.data;
}

/** Validates and fills in the adaptive parts of a song (stems, intensity, clips, transitions). */
export function adaptiveOf(spec: SongSpec): Adaptive {
  const insts = Object.keys(spec.instruments);
  let stems: Adaptive["stems"] = null;
  if (spec.stems) {
    const names = Object.keys(spec.stems);
    if (!names.length) fail("stems", "add at least one stem, or leave stems out.");
    if (names.length > 8) fail("stems", "at most 8 stems.");
    const owner = new Map<string, string>();
    for (const [stem, list] of Object.entries(spec.stems)) {
      if (!NAME_RE.test(stem)) fail(`stems.${stem}`, "stem names are letters, digits, - and _ (start with a letter).");
      for (const i of list) {
        if (!spec.instruments[i]) fail(`stems.${stem}`, `no instrument "${i}" (instruments: ${insts.join(", ")}).`);
        if (owner.has(i)) fail(`stems.${stem}`, `"${i}" is already in stem "${owner.get(i)}"; an instrument belongs to one stem.`);
        owner.set(i, stem);
      }
    }
    const loose = insts.filter((i) => !owner.has(i));
    if (loose.length) fail("stems", `every instrument needs a stem; missing: ${loose.join(", ")}.`);
    stems = spec.stems;
  }

  const intensity: Adaptive["intensity"] = [];
  if (spec.intensity) {
    if (!stems) fail("intensity", "intensity levels switch stems on and off; add stems first.");
    const levels = Object.entries(spec.intensity);
    if (levels.length > 8) fail("intensity", "at most 8 levels.");
    for (const [name, list] of levels) {
      if (!NAME_RE.test(name)) fail(`intensity.${name}`, "level names are letters, digits, - and _ (start with a letter).");
      for (const st of list) if (!stems[st]) fail(`intensity.${name}`, `no stem "${st}" (stems: ${Object.keys(stems).join(", ")}).`);
      intensity.push({ name, stems: [...new Set(list)] });
    }
  }

  const clips: Adaptive["clips"] = [{ name: MAIN_CLIP, next: null }];
  const extra = Object.entries(spec.clips ?? {});
  if (extra.length > 15) fail("clips", "at most 15 clips besides main.");
  const clipNames = [MAIN_CLIP, ...extra.map(([n]) => n)];
  const loops = (name: string) => (name === MAIN_CLIP ? spec.loop : spec.clips![name].loop) !== false;
  for (const [name, c] of extra) {
    if (name === MAIN_CLIP) fail("clips.main", '"main" is the song\'s own sequence; pick another name.');
    if (!NAME_RE.test(name)) fail(`clips.${name}`, "clip names are letters, digits, - and _ (start with a letter).");
    if (c.next !== undefined) {
      if (!clipNames.includes(c.next)) fail(`clips.${name}.next`, `no clip "${c.next}" (clips: ${clipNames.join(", ")}).`);
      if (c.loop !== false) fail(`clips.${name}.next`, "only a clip that ends (loop false) can go on to another.");
      if (c.next === name) fail(`clips.${name}.next`, "a clip cannot follow itself; let it loop instead.");
    }
    clips.push({ name, next: c.next ?? null });
  }

  const transitions = (spec.transitions ?? []).map((t, i): Transition => {
    const path = `transitions.${i}`;
    const clip = (v: string | undefined, field: string) => {
      const n = v ?? "any";
      if (n !== "any" && !clipNames.includes(n)) fail(`${path}.${field}`, `no clip "${n}" (clips: ${clipNames.join(", ")}, or "any").`);
      return n;
    };
    const from = clip(t.from, "from");
    const to = clip(t.to, "to");
    if (from !== "any" && from === to) fail(path, "from and to are the same clip.");
    const via = t.via ?? null;
    if (via !== null) {
      if (!clipNames.includes(via)) fail(`${path}.via`, `no clip "${via}" (clips: ${clipNames.join(", ")}).`);
      if (loops(via)) fail(`${path}.via`, `"${via}" loops; a clip played in between needs loop false.`);
    }
    const start = t.start ?? "start";
    return { from, to, at: t.at ?? "bar", start, fade: t.fade ?? (start === "same" ? "cross" : "out"), beats: t.beats ?? 1, via };
  });
  const seen = new Set<string>();
  for (const t of transitions) {
    const k = `${t.from}>${t.to}`;
    if (seen.has(k)) fail("transitions", `two transitions from ${t.from} to ${t.to}; keep one.`);
    seen.add(k);
  }
  return { stems, intensity, clips, transitions };
}

/** The transition used when switching from one clip to another (most specific first, as in Godot). */
export function transitionFor(ad: Adaptive, from: string, to: string): Transition {
  for (const [f, t] of [[from, to], [from, "any"], ["any", to], ["any", "any"]]) {
    const hit = ad.transitions.find((x) => x.from === f && x.to === t);
    if (hit) return hit;
  }
  return DEFAULT_TRANSITION;
}

export function resolveSong(spec: SongSpec, sounds?: SoundLibrary, clip: string = MAIN_CLIP): Song {
  const clipSpec = clip === MAIN_CLIP ? null : spec.clips?.[clip];
  if (clip !== MAIN_CLIP && !clipSpec) fail("clip", `no clip "${clip}" (clips: ${[MAIN_CLIP, ...Object.keys(spec.clips ?? {})].join(", ")}).`);
  const sequence = clipSpec ? clipSpec.sequence : spec.sequence;
  const seqPath = clipSpec ? `clips.${clip}.sequence` : "sequence";
  const loopPath = clipSpec ? `clips.${clip}.loop` : "loop";
  const loopRaw = clipSpec ? clipSpec.loop : spec.loop;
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

  // Parse every pattern once: channel → bars of tokens. Derived patterns are built from their base.
  const parsed = new Map<string, { bars: number; lines: Map<string, Token[][]> }>();
  const parseLine = (ch: string, line: string | string[], where: string): Token[][] => {
    const inst = instruments[ch];
    if (!inst) fail(where, `no instrument "${ch}" (instruments: ${names.join(", ")}).`);
    return lineBars(line, barSteps, beats, steps, where).map((bar, bi) =>
      bar.map((t, si) => parseToken(t, inst.kind === "drums" ? inst : null, `${where} bar ${bi + 1} step ${si + 1}`)),
    );
  };
  const building: string[] = [];
  const derive = (pname: string, d: DerivedPattern): { bars: number; lines: Map<string, Token[][]> } => {
    const ppath = `patterns.${pname}`;
    if (!spec.patterns[d.from]) fail(`${ppath}.from`, `no pattern "${d.from}" (patterns: ${Object.keys(spec.patterns).join(", ")}).`);
    if (building.includes(d.from)) fail(`${ppath}.from`, `patterns are made from each other in a circle: ${[...building, d.from].join(" → ")}.`);
    const base = build(d.from);
    let bars = base.bars;
    let lines = new Map([...base.lines].map(([ch, bs]) => [ch, bs.map((bar) => bar.map((t) => ({ ...t, midis: [...t.midis], hits: [...t.hits] })))]));
    if (d.bars) {
      const [a, b] = d.bars;
      if (a > b || b > bars) fail(`${ppath}.bars`, `"${d.from}" has ${bars} bar(s); give [first, last] within 1…${bars}.`);
      lines = new Map([...lines].map(([ch, bs]) => [ch, bs.slice(a - 1, b)]));
      bars = b - a + 1;
    }
    for (const ch of d.drop ?? []) {
      if (!instruments[ch]) fail(`${ppath}.drop`, `no instrument "${ch}" (instruments: ${names.join(", ")}).`);
      lines.delete(ch);
    }
    const shift = (v: DerivedPattern["transpose"], field: "transpose" | "degrees", move: (m: number, n: number) => number) => {
      if (v === undefined) return;
      const per = typeof v === "number" ? null : v;
      if (per) {
        for (const ch of Object.keys(per)) {
          if (!instruments[ch]) fail(`${ppath}.${field}`, `no instrument "${ch}" (instruments: ${names.join(", ")}).`);
          if (instruments[ch].kind === "drums") fail(`${ppath}.${field}.${ch}`, "drums have no pitch to move.");
        }
      }
      for (const [ch, bs] of lines) {
        const n = per ? (per[ch] ?? 0) : (v as number);
        if (!n || instruments[ch].kind === "drums") continue;
        for (const bar of bs) for (const t of bar) t.midis = t.midis.map((m) => move(m, n));
      }
    };
    shift(d.transpose, "transpose", (m, n) => m + n);
    if (d.degrees !== undefined && !key) fail(`${ppath}.degrees`, 'steps along the key need the song\'s key (e.g. "key": "C major"); use transpose for semitones.');
    shift(d.degrees, "degrees", (m, n) => moveInKey(key!, m, n));
    for (const [target, line] of Object.entries(d.set ?? {})) {
      const where = `${ppath}.set.${target}`;
      const m = /^([^:]+)(?::(\d+))?$/.exec(target);
      const ch = m?.[1] ?? target;
      if (m?.[2] === undefined) {
        const toks = parseLine(ch, line, where);
        if (toks.length !== bars) fail(where, `has ${toks.length} bar(s); this pattern has ${bars}.`);
        lines.set(ch, toks);
      } else {
        const bi = Number(m[2]);
        if (bi < 1 || bi > bars) fail(where, `this pattern has bars 1…${bars}.`);
        const toks = parseLine(ch, line, where);
        if (toks.length !== 1) fail(where, `replaces one bar; got ${toks.length}.`);
        const rest = (): Token => ({ kind: "rest", midis: [], hits: [], velocity: 0, arp: false });
        const bs = lines.get(ch) ?? Array.from({ length: bars }, () => Array.from({ length: barSteps }, rest));
        bs[bi - 1] = toks[0];
        lines.set(ch, bs);
      }
    }
    if (!lines.size) fail(ppath, "nothing is left to play (every line was dropped).");
    return { bars, lines };
  };
  const build = (pname: string): { bars: number; lines: Map<string, Token[][]> } => {
    const have = parsed.get(pname);
    if (have) return have;
    const raw = spec.patterns[pname];
    building.push(pname);
    const out = isDerived(raw) ? derive(pname, raw) : plain(pname, raw);
    building.pop();
    parsed.set(pname, out);
    return out;
  };
  const plain = (pname: string, chans: Record<string, string | string[]>): { bars: number; lines: Map<string, Token[][]> } => {
    const ppath = `patterns.${pname}`;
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
    return { bars, lines };
  };
  for (const pname of Object.keys(spec.patterns)) {
    if (!NAME_RE.test(pname)) fail(`patterns.${pname}`, "pattern names are letters, digits, - and _ (start with a letter).");
    build(pname);
  }

  const events: NoteEvent[] = [];
  const sections: Section[] = [];
  const open = new Map<string, NoteEvent | null>(); // per channel: the note a "-" would extend
  const timeOf = (g: number) => g * stepTime + (g % 2 === 1 ? swing * stepTime : 0);
  let bar = 0;
  sequence.forEach((pname, si) => {
    const p = parsed.get(pname);
    if (!p) fail(`${seqPath}.${si}`, `no pattern "${pname}" (patterns: ${[...parsed.keys()].join(", ")}).`);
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
              nudge: 0,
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
  if (duration > MAX_SONG_SECONDS) fail(seqPath, `the song is ${Math.round(duration)} s long; the limit is ${MAX_SONG_SECONDS} s.`);
  let loopIndex: number | null = loopRaw === false ? null : loopRaw === true || loopRaw === undefined ? 0 : loopRaw;
  if (loopIndex !== null && loopIndex >= sections.length) fail(loopPath, `the sequence has ${sections.length} entries; loop must be 0…${sections.length - 1} or false.`);

  let master: Sfx["master"];
  try {
    master = resolveSfx({ seed, layers: [{ wave: "sine", length: 0.1 }], ...(spec.master ? { master: spec.master } : {}) }, 1).master;
  } catch (e) {
    return fail("master", (e as Error).message.replace(/^master\.?/, ""));
  }
  if (spec.master?.level?.target === undefined) master.level.target = MUSIC_TARGET;

  // Humanize: each channel rolls its own small offsets, note by note, from the song seed.
  for (const n of names) {
    const h = spec.instruments[n].humanize ?? spec.humanize;
    if (!h || (!h.time && !h.velocity)) continue;
    const random = rng(mixSeed(seed, "humanize", n));
    for (const e of events) {
      if (e.channel !== n) continue;
      const dt = ((random() * 2 - 1) * (h.time ?? 0)) / 1000;
      const dv = (random() * 2 - 1) * (h.velocity ?? 0);
      e.nudge = Math.max(-e.time, dt);
      e.velocity += dv;
    }
  }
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
    clip,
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
  for (const k of ["notes", "tempo", "beats", "steps", "swing", "stereo", "key", "seed", "loop", "humanize"] as const) if (s[k] !== undefined) out[k] = s[k];
  out.instruments = s.instruments;
  out.patterns = s.patterns;
  out.sequence = s.sequence;
  for (const k of ["stems", "intensity", "clips", "transitions"] as const) if (s[k] !== undefined) out[k] = s[k];
  if (s.master && Object.keys(s.master).length) out.master = s.master;
  out.created = doc.created;
  out.updated = doc.updated;
  return out;
}
