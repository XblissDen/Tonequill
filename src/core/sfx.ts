/**
 * The `*.sfx.json` format: a sound effect described as synth layers plus a master chain.
 *
 * A stored spec may contain random ranges ({rand: [min, max]}) and choices ({pick: [...]}) anywhere
 * a value is expected. `resolveSfx` rolls them for one variation (deterministic per seed, variation
 * and JSON path, so editing one value does not reshuffle the others) and returns plain numbers
 * ready for the synth.
 */
import { z } from "zod";
import { isNote, noteToFreq } from "./notes.ts";
import { sampleData, sampleName } from "./samples.ts";

export const FORMAT_VERSION = 1;
export const MAX_SECONDS = 30;
export const MAX_LAYERS = 12;
export const MAX_VARIATIONS = 16;

export const WAVES = ["sine", "triangle", "saw", "square", "pulse", "noise", "pink", "brown", "chipnoise", "metal", "dust", "string"] as const;
export type Wave = (typeof WAVES)[number];
export const NOISE_WAVES: readonly Wave[] = ["noise", "pink", "brown"];

export const CATEGORIES = [
  "ui",
  "pickup",
  "movement",
  "footstep",
  "hit",
  "weapon",
  "explosion",
  "magic",
  "creature",
  "alert",
  "ambience",
  "voice",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** Default loudness targets (max momentary loudness, LUFS) per category: relative levels for a consistent set. */
export const LOUDNESS_TARGET: Record<Category, number> = {
  ui: -20,
  pickup: -16,
  movement: -18,
  footstep: -21,
  hit: -14,
  weapon: -15,
  explosion: -12,
  magic: -17,
  creature: -16,
  alert: -16,
  ambience: -24,
  voice: -20,
  other: -16,
};

/** Typical upper length per category in seconds (audit hint, not a rule). */
export const TYPICAL_LENGTH: Record<Category, number> = {
  ui: 0.35,
  pickup: 0.9,
  movement: 0.8,
  footstep: 0.4,
  hit: 0.8,
  weapon: 1.5,
  explosion: 3.5,
  magic: 2.5,
  creature: 2,
  alert: 2,
  ambience: 30,
  voice: 0.25,
  other: 12,
};

export const CURVES = ["lin", "exp", "step", "smooth"] as const;
export type Curve = (typeof CURVES)[number];

// ---------- schemas (stored / input form) ----------

const zRand = z
  .object({ rand: z.tuple([z.number(), z.number()]) })
  .strict()
  .describe("Random value in [min, max], rolled per variation.");
const zPick = z
  .object({ pick: z.array(z.union([z.number(), z.string()])).min(1).max(64) })
  .strict()
  .describe("Random choice from the list, rolled per variation.");

const VALUE_HINT = 'a number, {"rand": [min, max]} or {"pick": [a, b, ...]}';
const PARAM_HINT = `${VALUE_HINT}, a note like "C5" (freq only), {"wander": {"range": [a, b], "rate": hz}}, or [[time, value], [time, value, curve], ...] points`;

export const zNum = z.union([z.number(), zRand, zPick], { error: `Expected ${VALUE_HINT}.` });
const zValue = z.union([z.number(), z.string(), zRand, zPick]);
const zPoint = z.union([z.tuple([zNum, zValue]), z.tuple([zNum, zValue, z.enum(CURVES)])], {
  error: 'A point is [time, value] or [time, value, "lin"|"exp"|"step"|"smooth"].',
});
const zWander = z
  .object({
    wander: z
      .object({
        range: z.tuple([zValue, zValue]).describe("The two limits it moves between."),
        rate: zNum.describe("New targets per second, 0.05–40 (0.3 slow drift, 2 gusts, 8 flicker)."),
      })
      .strict(),
  })
  .strict();
export const zParam = z
  .union([zValue, zWander, z.array(zPoint).min(1).max(256)], { error: `Expected ${PARAM_HINT}.` })
  .describe(
    'A constant; breakpoints [[t, v], [t, v, curve]] over time (seconds from the layer start; master: from the sound start; the curve of a point shapes the segment that ends there: "lin", "exp" (default for freq and cutoff), "step" (jump), "smooth"); or {"wander": {"range": [a, b], "rate": hz}}: smooth random movement between a and b (gusts, flicker, drift), rolled per variation.',
  );

const zFilterFx = (type: "lowpass" | "highpass" | "bandpass" | "notch") =>
  z
    .object({
      type: z.literal(type),
      cutoff: zParam.describe("Hz; sweep with points."),
      q: zParam.optional().describe("Resonance 0.5–20 (default 0.707)."),
      slope: z.union([z.literal(12), z.literal(24)]).optional().describe("dB/octave (default 12)."),
    })
    .strict();
const zEqFx = (type: "peak" | "lowshelf" | "highshelf") =>
  z
    .object({
      type: z.literal(type),
      freq: zNum.describe("Hz"),
      gain: zNum.describe("dB"),
      q: zNum.optional().describe("default 0.707 (peak: width, higher = narrower)."),
    })
    .strict();

export const zFx = z.discriminatedUnion(
  "type",
  [
    zFilterFx("lowpass"),
    zFilterFx("highpass"),
    zFilterFx("bandpass"),
    zFilterFx("notch"),
    zEqFx("peak"),
    zEqFx("lowshelf"),
    zEqFx("highshelf"),
    z
      .object({ type: z.literal("drive"), amount: zParam.describe("0–1 soft saturation (0.2 warm, 0.6 dirty, 1 fuzz).") })
      .strict(),
    z
      .object({
        type: z.literal("crush"),
        bits: zNum.optional().describe("1–16 (default 16: off)."),
        rate: zNum.optional().describe("Sample-and-hold rate in Hz, e.g. 8000 for lo-fi (default: off)."),
      })
      .strict(),
    z
      .object({
        type: z.literal("delay"),
        time: zNum.describe("Seconds between echoes."),
        feedback: zNum.optional().describe("0–0.95 (default 0.35)."),
        mix: zNum.optional().describe("Wet level 0–1 (default 0.3)."),
        tone: zNum.optional().describe("Lowpass on the echoes in Hz (default 6000)."),
        pingpong: z.boolean().optional().describe("Stereo songs: echoes alternate left and right (default false)."),
      })
      .strict(),
    z
      .object({
        type: z.literal("formant"),
        vowel: zParam.describe('"a", "e", "i", "o" or "u" (or 0–4 along u, o, a, e, i); points morph: [[0, "a"], [0.15, "o"]] says "ao", [[0, "u"], [0.2, "a"]] "wa".'),
        shift: zNum.optional().describe("Semitones to move the formants: +4…+12 small creature or child, −4…−12 big monster (default 0)."),
        q: zNum.optional().describe("Resonance 0.5–4 (default 1); higher is more vocal and ringing."),
        mix: zNum.optional().describe("0–1 (default 1)."),
      })
      .strict(),
    z
      .object({
        type: z.literal("comb"),
        freq: zParam.describe("Resonant frequency in Hz (the delay is 1/freq); sweep it for flanging and jets."),
        feedback: zNum.optional().describe("-0.98–0.98 (default 0.7); higher rings longer, negative sounds hollower."),
        mix: zNum.optional().describe("0–1 (default 0.5)."),
      })
      .strict(),
    z
      .object({
        type: z.literal("reverb"),
        size: zNum.optional().describe("0–1 room size (default 0.5)."),
        damp: zNum.optional().describe("0–1 high-frequency damping (default 0.5)."),
        mix: zNum.optional().describe("Wet level 0–1 (default 0.2)."),
        predelay: zNum.optional().describe("Seconds (default 0.01)."),
        width: zNum.optional().describe("Stereo songs: 0 (mono) … 1 (wide, default)."),
      })
      .strict(),
  ],
  { error: "Unknown fx type: use lowpass, highpass, bandpass, notch, peak, lowshelf, highshelf, drive, crush, comb, delay or reverb." },
);

const zPickName = z.object({ pick: z.array(z.string()).min(1).max(32) }).strict();
const zSample = z
  .union([
    z.string(),
    zPickName,
    z
      .object({
        file: z.union([z.string(), zPickName]),
        from: zNum.optional().describe("Seconds into the file to start at: skip silence, or take one hit from a longer take."),
        to: zNum.optional().describe("Seconds into the file to stop at (default: its end)."),
        reverse: z.boolean().optional(),
        loop: z.boolean().optional().describe("Loop the WAV's loop points (else from…to) while the gate is held: sustained sampled notes."),
      })
      .strict(),
  ])
  .describe('A recorded WAV in the workspace samples/ folder: "steps/wood_1", {"pick": ["steps/wood_1", "steps/wood_2"]} (a take per variation) or {"file", "from", "to", "reverse", "loop"}. pitch transposes it (0 = as recorded).');

export const zLayer = z
  .object({
    name: z.string().min(1).max(40).optional().describe("Short name, e.g. body, click, tail."),
    sample: zSample.optional(),
    wave: z
      .union([z.enum(WAVES), z.object({ pick: z.array(z.enum(WAVES)).min(1) }).strict()])
      .optional()
      .describe(
        "sine, triangle, saw, square, pulse (duty), noise (white), pink, brown, chipnoise (sample-and-hold noise, freq = new values per second), metal (tonal 1-bit noise at pitch freq), dust (random single clicks, freq = clicks per second: crackle, rain, gravel), string (plucked string model at freq: guitar, harp, pizzicato; see string). Not with sample.",
      ),
    freq: zParam.optional().describe('Hz or note ("C5"). Default 440 (chipnoise 8000, dust 20). Ignored by noise/pink/brown.'),
    duty: zParam.optional().describe("Pulse width 0.05–0.95 (pulse only, default 0.25)."),
    string: z
      .object({
        decay: zNum.optional().describe("Seconds the string rings down by 60 dB (default 1.5)."),
        brightness: zNum.optional().describe("0 dull (nylon, felt) … 1 bright (steel, harpsichord); default 0.5."),
        pick: zNum.optional().describe("Where it is plucked, 0–0.5 of the length: 0.1 near the bridge (thin, twangy), 0.5 the middle (round, hollow); default 0.15."),
      })
      .strict()
      .optional()
      .describe("wave string only. Without length it plays for its decay."),
    start: zNum.optional().describe("Seconds from the sound start (default 0)."),
    length: zNum
      .optional()
      .describe(
        "Gate length in seconds: attack, hold and decay happen inside it, then release. Leave it out for percussive layers (sustain 0): it becomes attack + hold + decay. A shorter gate cuts the decay.",
      ),
    env: z
      .object({
        attack: zNum.optional().describe("s, default 0.002"),
        hold: zNum.optional().describe("s at full level after the attack, default 0"),
        decay: zNum.optional().describe("s to fall to sustain, default 0"),
        sustain: zNum.optional().describe("0–1, default 1"),
        release: zNum.optional().describe("s after the gate, default 0.03"),
        curve: z.enum(["exp", "lin"]).optional().describe('Decay/release shape, default "exp" (natural).'),
      })
      .strict()
      .optional(),
    gain: zParam.optional().describe("dB (default 0); points shape the level over time."),
    pitch: zNum.optional().describe("Transpose in semitones (default 0)."),
    vibrato: z
      .object({
        rate: zParam.describe("Hz"),
        depth: zParam.describe("Semitones"),
        delay: zNum.optional().describe("Seconds before the vibrato fades in."),
      })
      .strict()
      .optional(),
    tremolo: z
      .object({ rate: zParam.describe("Hz"), depth: zParam.describe("0–1") })
      .strict()
      .optional(),
    arp: z
      .object({
        steps: z.array(zNum).min(1).max(32).describe("Semitone offsets, e.g. [0, 4, 7, 12]."),
        rate: zNum.describe("Steps per second."),
        loop: z.boolean().optional().describe("Repeat the steps (default true); false holds the last one."),
      })
      .strict()
      .optional(),
    fm: z
      .object({
        ratio: zParam.describe("Modulator frequency / carrier frequency (1, 2, 3.5, 7.1 …)."),
        index: zParam.describe("Modulation depth, 0–10+ (0 = none; 1–3 bell/metal, 5+ harsh)."),
      })
      .strict()
      .optional(),
    unison: z
      .object({
        voices: z.number().int().min(1).max(8),
        detune: zNum.describe("Total spread in cents, e.g. 15."),
      })
      .strict()
      .optional(),
    fx: z.array(zFx).max(8).optional().describe("Effects on this layer, in order (filters, drive, crush, delay, reverb)."),
    repeat: z
      .object({
        times: z.number().int().min(2).max(32).describe("Total plays including the first."),
        interval: zNum.describe("Seconds between plays."),
        gain: zNum.optional().describe("dB change per repeat, e.g. -4."),
        pitch: zNum.optional().describe("Semitones per repeat, e.g. 2 (rising) or -1."),
        ratio: zNum
          .optional()
          .describe("Each gap is the previous × ratio (default 1): 0.7 speeds up like a bouncing ball, 1.3 slows down."),
      })
      .strict()
      .optional(),
    mute: z.boolean().optional(),
  })
  .strict();

export const zMaster = z
  .object({
    gain: zNum.optional().describe("dB relative to the level target (default 0)."),
    pitch: zNum.optional().describe("Semitones for all layers (handy with rand for variations)."),
    fx: z.array(zFx).max(8).optional().describe("Effects on the mix, in order."),
    level: z
      .object({
        mode: z
          .enum(["loudness", "peak", "off"])
          .optional()
          .describe('"loudness" (default): scale to the target LUFS; "peak": scale so the peak hits the ceiling; "off".'),
        target: zNum.optional().describe("LUFS target (default per category, e.g. pickup -16, ui -20, explosion -12)."),
        ceiling: zNum.optional().describe("Max peak in dBFS (default -1)."),
        limit: z
          .boolean()
          .optional()
          .describe("Use a peak limiter to reach the target when peaks would pass the ceiling (default false: lower the gain)."),
      })
      .strict()
      .optional(),
  })
  .strict();

const specShape = {
  category: z.enum(CATEGORIES).optional().describe("Sets the default loudness target and audit expectations."),
  notes: z.string().max(4000).optional().describe("Intent: what the sound is for, mood, references."),
  variations: z
    .number()
    .int()
    .min(1)
    .max(MAX_VARIATIONS)
    .optional()
    .describe("How many variations to roll from rand/pick values (default 1)."),
  seed: z.number().int().optional().describe("Random seed (default 1). Change it to reroll every variation."),
  loop: z
    .union([z.boolean(), z.object({ crossfade: zNum.describe("Seconds blended across the loop point (default 0.5).") }).strict()])
    .optional()
    .describe(
      "Seamless loop (ambience, engines): the loop is as long as the longest layer gate (start + length); what plays past it is blended into the start. Exported WAVs carry loop points.",
    ),
  layers: z.array(zLayer).min(1).max(MAX_LAYERS),
  master: zMaster.optional(),
  voice: z
    .object({
      rate: z.number().min(2).max(40).optional().describe("Characters per second when a line is spoken (default 15; 10 slow, 22 chatty)."),
      variance: z.number().min(0).max(6).optional().describe("Semitones of pitch movement between letters and for intonation (default 1)."),
    })
    .strict()
    .optional()
    .describe("Dialogue blips (category voice): every variation is a syllable; a line of text plays one per letter (guide topic dialogue)."),
};

export const zSfxSpec = z.object(specShape).strict();
export type SfxSpec = z.infer<typeof zSfxSpec>;
export type LayerSpec = z.infer<typeof zLayer>;
export type FxSpec = z.infer<typeof zFx>;

const zSfxFile = z
  .object({
    tonequill: z.literal(FORMAT_VERSION),
    kind: z.literal("sfx"),
    ...specShape,
    created: z.string().optional(),
    updated: z.string().optional(),
  })
  .strict();

export interface SfxDoc {
  spec: SfxSpec;
  created: string;
  updated: string;
}

export function formatZodError(e: z.ZodError, prefix = ""): string {
  const lines = e.issues.slice(0, 8).map((i) => {
    const p = [prefix, ...i.path.map(String)].filter(Boolean).join(".");
    return `${p || "(root)"}: ${i.message}`;
  });
  if (e.issues.length > 8) lines.push(`… and ${e.issues.length - 8} more`);
  return lines.join("\n");
}

/** Validates a spec (the part Claude writes). Throws with readable, path-based messages. */
export function parseSpec(input: unknown): SfxSpec {
  const r = zSfxSpec.safeParse(input);
  if (!r.success) throw new Error(`Invalid sfx spec:\n${formatZodError(r.error)}`);
  const spec = r.data;
  const names = new Set<string>();
  spec.layers.forEach((l, i) => {
    const n = l.name ?? `layer${i + 1}`;
    if (names.has(n.toLowerCase())) throw new Error(`Invalid sfx spec:\nlayers.${i}.name: duplicate layer name "${n}".`);
    names.add(n.toLowerCase());
  });
  // Roll every variation once so value errors (bad notes, out-of-range numbers) surface now, not at render time.
  const count = spec.variations ?? 1;
  for (let v = 1; v <= count; v++) resolveSfx(spec, v);
  return spec;
}

export function newDoc(spec: SfxSpec): SfxDoc {
  const now = new Date().toISOString();
  return { spec: parseSpec(spec), created: now, updated: now };
}

export function docFromJSON(json: unknown): SfxDoc {
  const r = zSfxFile.safeParse(json);
  if (!r.success) throw new Error(formatZodError(r.error));
  const { tonequill: _v, kind: _k, created, updated, ...spec } = r.data;
  const now = new Date().toISOString();
  return { spec: parseSpec(spec), created: created ?? now, updated: updated ?? now };
}

export function docToJSON(doc: SfxDoc): Record<string, unknown> {
  const s = doc.spec;
  const out: Record<string, unknown> = { tonequill: FORMAT_VERSION, kind: "sfx" };
  if (s.category) out.category = s.category;
  if (s.notes) out.notes = s.notes;
  if (s.variations !== undefined) out.variations = s.variations;
  if (s.seed !== undefined) out.seed = s.seed;
  if (s.loop !== undefined && s.loop !== false) out.loop = s.loop;
  out.layers = s.layers;
  if (s.master && Object.keys(s.master).length) out.master = s.master;
  if (s.voice) out.voice = s.voice;
  out.created = doc.created;
  out.updated = doc.updated;
  return out;
}

/** JSON where short arrays and small objects stay on one line, so files stay readable and diffs small. */
export function stringifySpec(value: unknown, indent = ""): string {
  const one = compactJSON(value);
  const isContainer = typeof value === "object" && value !== null;
  if (!isContainer || (indent && one.length + indent.length <= 100)) return one;
  const inner = indent + "  ";
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return "[\n" + value.map((v) => inner + stringifySpec(v, inner)).join(",\n") + "\n" + indent + "]";
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (!entries.length) return "{}";
  return "{\n" + entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${stringifySpec(v, inner)}`).join(",\n") + "\n" + indent + "}";
}

export function compactJSON(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(compactJSON).join(", ") + "]";
  if (typeof v === "object" && v !== null) {
    const e = Object.entries(v).filter(([, x]) => x !== undefined);
    return "{" + e.map(([k, x]) => `${JSON.stringify(k)}: ${compactJSON(x)}`).join(", ") + "}";
  }
  return JSON.stringify(v);
}

// ---------- rolling random values ----------

function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function mixSeed(...parts: (number | string)[]): number {
  let h = 0x9e3779b9;
  for (const p of parts) {
    const v = typeof p === "number" ? p | 0 : hashString(p);
    h = Math.imul(h ^ v, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return h >>> 0;
}

/** mulberry32: small, fast, deterministic. Returns floats in [0, 1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isRand(v: unknown): v is { rand: [number, number] } {
  return typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && "rand" in v;
}
function isPick(v: unknown): v is { pick: unknown[] } {
  return typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && "pick" in v;
}

/** Replaces every {rand} and {pick} with a value for this variation. */
export function roll(value: unknown, seed: number, variation: number, path = ""): unknown {
  if (isRand(value)) {
    const [a, b] = value.rand;
    const r = rng(mixSeed(seed, variation, path))();
    return a + (b - a) * r;
  }
  if (isPick(value)) {
    const r = rng(mixSeed(seed, variation, path))();
    return value.pick[Math.min(value.pick.length - 1, Math.floor(r * value.pick.length))];
  }
  if (Array.isArray(value)) return value.map((v, i) => roll(v, seed, variation, `${path}.${i}`));
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = roll(v, seed, variation, path ? `${path}.${k}` : k);
    return out;
  }
  return value;
}

// ---------- resolved form ----------

export interface Point {
  t: number;
  v: number;
  c?: Curve;
}
/** A constant or breakpoints. */
export type Param = number | Point[];

export interface Env {
  attack: number;
  hold: number;
  decay: number;
  sustain: number;
  release: number;
  curve: "exp" | "lin";
}

export type Fx =
  | { type: "lowpass" | "highpass" | "bandpass" | "notch"; cutoff: Param; q: Param; slope: 12 | 24 }
  | { type: "peak" | "lowshelf" | "highshelf"; freq: number; gain: number; q: number }
  | { type: "drive"; amount: Param }
  | { type: "crush"; bits: number; rate: number }
  | { type: "comb"; freq: Param; feedback: number; mix: number }
  | { type: "formant"; vowel: Param; shift: number; q: number; mix: number }
  | { type: "delay"; time: number; feedback: number; mix: number; tone: number; pingpong: boolean }
  | { type: "reverb"; size: number; damp: number; mix: number; predelay: number; width: number };

export interface Layer {
  index: number;
  name: string;
  /** "sample" plays a recording (see sample) instead of an oscillator or noise. */
  wave: Wave | "sample";
  /** wave "string": Karplus-Strong plucked string. */
  string?: { decay: number; brightness: number; pick: number };
  /** A recorded WAV: the part from…to (seconds into the file) is played, transposed by the pitch. */
  sample?: { name: string; from: number; to: number; reverse: boolean; loop: boolean };
  freq: Param;
  duty: Param;
  start: number;
  length: number;
  env: Env;
  gain: Param;
  pitch: number;
  vibrato?: { rate: Param; depth: Param; delay: number };
  tremolo?: { rate: Param; depth: Param };
  arp?: { steps: number[]; rate: number; loop: boolean };
  fm?: { ratio: Param; index: Param };
  unison?: { voices: number; detune: number };
  fx: Fx[];
  repeat?: { times: number; interval: number; gain: number; pitch: number; ratio: number };
  mute: boolean;
}

export interface Level {
  mode: "loudness" | "peak" | "off";
  target: number;
  ceiling: number;
  limit: boolean;
}

export interface Sfx {
  category: Category;
  variation: number;
  variations: number;
  seed: number;
  layers: Layer[];
  master: { gain: number; pitch: number; fx: Fx[]; level: Level };
  /** Pitch bend in semitones over the sound's time, on top of every layer (songs: legato glides). */
  bend?: Point[];
  /** Seamless loop: crossfade in seconds; null for a one-shot. */
  loop: { crossfade: number } | null;
}

/** Most new targets per second a wander may have. */
export const MAX_WANDER_RATE = 40;

type ValueKind = "freq" | "plain" | "vowel";

/**
 * Vowels of the formant filter, in the order a morph goes through them: around the vowel triangle from
 * back to front, so "wa" (u → a) passes o and "ya" (i → a) passes e, as a mouth does.
 */
export const VOWELS = ["u", "o", "a", "e", "i"] as const;

class Resolver {
  readonly path: string[] = [];
  readonly seed: number;
  readonly variation: number;

  constructor(seed: number, variation: number) {
    this.seed = seed;
    this.variation = variation;
  }

  fail(msg: string, ...sub: (string | number)[]): never {
    throw new Error(`${[...this.path, ...sub.map(String)].join(".")}: ${msg}`);
  }

  num(v: unknown, key: string | number, range?: [number, number], fallback?: number): number {
    if (v === undefined) {
      if (fallback === undefined) this.fail("required", key);
      return fallback;
    }
    if (typeof v === "string") this.fail(`expected a number, got "${v}"${isNote(v) ? " (note names are only allowed in freq)" : ""}`, key);
    if (typeof v !== "number" || !Number.isFinite(v)) this.fail("expected a number", key);
    if (range && (v < range[0] || v > range[1])) this.fail(`${round(v)} is outside ${range[0]}…${range[1]}`, key);
    return v;
  }

  value(v: unknown, key: string | number, kind: ValueKind, range: [number, number]): number {
    if (kind === "vowel" && typeof v === "string") {
      const i = VOWELS.indexOf(v.toLowerCase() as (typeof VOWELS)[number]);
      if (i < 0) this.fail(`"${v}" is not a vowel (a, e, i, o, u)`, key);
      return i;
    }
    if (typeof v === "string") {
      if (kind !== "freq") this.fail(`expected a number, got "${v}"${isNote(v) ? " (note names are only allowed in freq)" : ""}`, key);
      if (!isNote(v)) this.fail(`"${v}" is not a note name (examples: "C4", "F#5", "Bb3")`, key);
      return noteToFreq(v);
    }
    return this.num(v, key, range);
  }

  param(v: unknown, key: string, kind: ValueKind, range: [number, number], fallback: number): Param {
    if (v === undefined) return fallback;
    if (typeof v === "object" && v !== null && !Array.isArray(v) && "wander" in v) return this.wander(v.wander, key, kind, range);
    if (!Array.isArray(v)) return this.value(v, key, kind, range);
    this.path.push(key);
    let last = -Infinity;
    const pts = v.map((p, i): Point => {
      const arr = p as unknown[];
      const t = this.num(arr[0], `${i}.0`, [0, MAX_SECONDS]);
      if (t < last) this.fail("points must be in time order", i);
      last = t;
      const val = this.value(arr[1], `${i}.1`, kind, range);
      return arr[2] ? { t, v: val, c: arr[2] as Curve } : { t, v: val };
    });
    this.path.pop();
    return pts;
  }

  /** A smooth random curve between two limits, as breakpoints (log-spaced for frequencies). */
  wander(raw: unknown, key: string, kind: ValueKind, range: [number, number]): Point[] {
    this.path.push(key, "wander");
    const w = raw as { range: unknown[]; rate: unknown };
    const lo = this.value(w.range[0], "range.0", kind, range);
    const hi = this.value(w.range[1], "range.1", kind, range);
    const rate = this.num(w.rate, "rate", [0.05, MAX_WANDER_RATE]);
    const random = rng(mixSeed(this.seed, this.variation, "wander", this.path.join(".")));
    this.path.splice(-2);
    const log = kind === "freq" && lo > 0 && hi > 0;
    const pts: Point[] = [];
    const n = Math.ceil(MAX_SECONDS * rate) + 2;
    for (let k = 0; k < n; k++) {
      const u = random();
      pts.push({ t: k / rate, v: log ? lo * Math.pow(hi / lo, u) : lo + (hi - lo) * u, c: "smooth" });
    }
    return pts;
  }

  fx(list: unknown[] | undefined, key: string): Fx[] {
    if (!list) return [];
    this.path.push(key);
    const out = list.map((raw, i): Fx => {
      const f = raw as Record<string, unknown>;
      this.path.push(String(i));
      try {
        switch (f.type) {
          case "lowpass":
          case "highpass":
          case "bandpass":
          case "notch":
            return {
              type: f.type,
              cutoff: this.param(f.cutoff, "cutoff", "freq", [10, 24000], 1000),
              q: this.param(f.q, "q", "plain", [0.1, 40], Math.SQRT1_2),
              slope: (f.slope as 12 | 24 | undefined) ?? 12,
            };
          case "peak":
          case "lowshelf":
          case "highshelf":
            return {
              type: f.type,
              freq: this.value(f.freq, "freq", "freq", [10, 24000]),
              gain: this.num(f.gain, "gain", [-36, 36]),
              q: this.num(f.q, "q", [0.1, 40], Math.SQRT1_2),
            };
          case "drive":
            return { type: "drive", amount: this.param(f.amount, "amount", "plain", [0, 1], 0.3) };
          case "crush":
            return {
              type: "crush",
              bits: this.num(f.bits, "bits", [1, 16], 16),
              rate: this.num(f.rate, "rate", [100, 192000], 0),
            };
          case "comb":
            return {
              type: "comb",
              freq: this.param(f.freq, "freq", "freq", [20, 20000], 500),
              feedback: this.num(f.feedback, "feedback", [-0.98, 0.98], 0.7),
              mix: this.num(f.mix, "mix", [0, 1], 0.5),
            };
          case "delay":
            return {
              type: "delay",
              time: this.num(f.time, "time", [0.001, 2]),
              feedback: this.num(f.feedback, "feedback", [0, 0.95], 0.35),
              mix: this.num(f.mix, "mix", [0, 1], 0.3),
              tone: this.num(f.tone, "tone", [200, 22000], 6000),
              pingpong: f.pingpong === true,
            };
          case "formant":
            return {
              type: "formant",
              vowel: this.param(f.vowel, "vowel", "vowel", [0, 4], 0),
              shift: this.num(f.shift, "shift", [-24, 24], 0),
              q: this.num(f.q, "q", [0.25, 8], 1),
              mix: this.num(f.mix, "mix", [0, 1], 1),
            };
          case "reverb":
            return {
              type: "reverb",
              size: this.num(f.size, "size", [0, 1], 0.5),
              damp: this.num(f.damp, "damp", [0, 1], 0.5),
              mix: this.num(f.mix, "mix", [0, 1], 0.2),
              predelay: this.num(f.predelay, "predelay", [0, 0.5], 0.01),
              width: this.num(f.width, "width", [0, 1], 1),
            };
          default:
            return this.fail(`unknown fx type "${String(f.type)}"`, "type");
        }
      } finally {
        this.path.pop();
      }
    });
    this.path.pop();
    return out;
  }

  sample(raw: unknown): NonNullable<Layer["sample"]> {
    this.path.push("sample");
    const o = (typeof raw === "string" ? { file: raw } : raw) as Record<string, unknown>;
    if (typeof o.file !== "string") this.fail("expected a sample name", "file");
    const name = sampleName(o.file as string);
    let data;
    try {
      data = sampleData(name);
    } catch (e) {
      return this.fail((e as Error).message);
    }
    const dur = data.data.length / data.sampleRate;
    const from = this.num(o.from, "from", [0, dur], 0);
    const to = this.num(o.to, "to", [0, dur], dur);
    if (to - from < 0.001) this.fail(`must be after from (${round(from)} s)`, "to");
    this.path.pop();
    return { name, from, to, reverse: o.reverse === true, loop: o.loop === true };
  }

  layer(raw: Record<string, unknown>, index: number): Layer {
    this.path.push("layers", String(index));
    const isSample = raw.sample !== undefined;
    if (isSample) {
      if (raw.wave !== undefined) this.fail("give wave or sample, not both", "wave");
      for (const k of ["freq", "duty", "fm", "unison"]) {
        if (raw[k] !== undefined) this.fail(`does not apply to a sample layer${k === "freq" ? " (transpose it with pitch, in semitones)" : ""}`, k);
      }
    } else if (raw.wave === undefined) this.fail("required (an oscillator or noise), or give sample (a recorded WAV)", "wave");
    const wave = isSample ? "sample" : (raw.wave as Wave);
    if (!isSample && !WAVES.includes(wave as Wave)) this.fail(`unknown wave "${String(wave)}"`, "wave");
    const sample = isSample ? this.sample(raw.sample) : undefined;
    const strRaw = raw.string as Record<string, unknown> | undefined;
    if (strRaw && wave !== "string") this.fail('applies to wave "string"', "string");
    const str =
      wave === "string"
        ? (() => {
            this.path.push("string");
            const v = {
              decay: this.num(strRaw?.decay, "decay", [0.02, 30], 1.5),
              brightness: this.num(strRaw?.brightness, "brightness", [0, 1], 0.5),
              pick: this.num(strRaw?.pick, "pick", [0, 0.5], 0.15),
            };
            this.path.pop();
            return v;
          })()
        : undefined;
    const env = (raw.env ?? {}) as Record<string, unknown>;
    this.path.push("env");
    const e: Env = {
      attack: this.num(env.attack, "attack", [0, 10], 0.002),
      hold: this.num(env.hold, "hold", [0, 10], 0),
      decay: this.num(env.decay, "decay", [0, 10], 0),
      sustain: this.num(env.sustain, "sustain", [0, 1], 1),
      release: this.num(env.release, "release", [0, 10], 0.03),
      curve: (env.curve as "exp" | "lin" | undefined) ?? "exp",
    };
    this.path.pop();
    const vib = raw.vibrato as Record<string, unknown> | undefined;
    const trem = raw.tremolo as Record<string, unknown> | undefined;
    const arp = raw.arp as Record<string, unknown> | undefined;
    const fm = raw.fm as Record<string, unknown> | undefined;
    const uni = raw.unison as Record<string, unknown> | undefined;
    const rep = raw.repeat as Record<string, unknown> | undefined;
    const sub = (k: string, fn: () => unknown) => {
      this.path.push(k);
      try {
        return fn();
      } finally {
        this.path.pop();
      }
    };
    const layer: Layer = {
      index,
      name: (raw.name as string | undefined) ?? `layer${index + 1}`,
      wave,
      freq: this.param(raw.freq, "freq", "freq", [0.1, 24000], wave === "chipnoise" ? 8000 : wave === "dust" ? 20 : 440),
      duty: this.param(raw.duty, "duty", "plain", [0.01, 0.99], 0.25),
      start: this.num(raw.start, "start", [0, MAX_SECONDS], 0),
      length:
        raw.length === undefined && e.sustain === 0
          ? Math.max(0.001, e.attack + e.hold + e.decay)
          : raw.length === undefined && sample && !sample.loop
            ? Math.min(MAX_SECONDS, (sample.to - sample.from) / Math.pow(2, this.num(raw.pitch, "pitch", [-48, 48], 0) / 12))
            : raw.length === undefined && str
              ? str.decay
            : raw.length === undefined
              ? this.fail(
                  sample
                    ? "required for a looping sample (how long to hold it)"
                    : "required when env.sustain > 0 (the level holds until the gate ends); percussive layers (sustain 0) may leave it out",
                  "length",
                )
              : this.num(raw.length, "length", [0.001, MAX_SECONDS]),
      env: e,
      gain: this.param(raw.gain, "gain", "plain", [-96, 24], 0),
      pitch: this.num(raw.pitch, "pitch", [-48, 48], 0),
      fx: this.fx(raw.fx as unknown[] | undefined, "fx"),
      mute: raw.mute === true,
      ...(sample ? { sample } : {}),
      ...(str ? { string: str } : {}),
    };
    if (vib)
      layer.vibrato = sub("vibrato", () => ({
        rate: this.param(vib.rate, "rate", "plain", [0, 100], 6),
        depth: this.param(vib.depth, "depth", "plain", [0, 24], 0.3),
        delay: this.num(vib.delay, "delay", [0, MAX_SECONDS], 0),
      })) as Layer["vibrato"];
    if (trem)
      layer.tremolo = sub("tremolo", () => ({
        rate: this.param(trem.rate, "rate", "plain", [0, 200], 8),
        depth: this.param(trem.depth, "depth", "plain", [0, 1], 0.5),
      })) as Layer["tremolo"];
    if (arp)
      layer.arp = sub("arp", () => ({
        steps: (arp.steps as unknown[]).map((s, i) => this.num(s, `steps.${i}`, [-48, 48])),
        rate: this.num(arp.rate, "rate", [0.1, 200]),
        loop: arp.loop !== false,
      })) as Layer["arp"];
    if (fm)
      layer.fm = sub("fm", () => ({
        ratio: this.param(fm.ratio, "ratio", "plain", [0, 32], 2),
        index: this.param(fm.index, "index", "plain", [0, 50], 1),
      })) as Layer["fm"];
    if (uni)
      layer.unison = sub("unison", () => ({
        voices: this.num(uni.voices, "voices", [1, 8]),
        detune: this.num(uni.detune, "detune", [0, 200]),
      })) as Layer["unison"];
    if (rep)
      layer.repeat = sub("repeat", () => ({
        times: this.num(rep.times, "times", [2, 32]),
        interval: this.num(rep.interval, "interval", [0.005, MAX_SECONDS]),
        gain: this.num(rep.gain, "gain", [-48, 12], 0),
        pitch: this.num(rep.pitch, "pitch", [-24, 24], 0),
        ratio: this.num(rep.ratio, "ratio", [0.2, 5], 1),
      })) as Layer["repeat"];
    this.path.length = 0;
    return layer;
  }
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Rolls one variation (1-based) and applies defaults. */
export function resolveSfx(spec: SfxSpec, variation = 1): Sfx {
  const count = spec.variations ?? 1;
  const v = Math.max(1, Math.min(count, Math.floor(variation)));
  const seed = spec.seed ?? 1;
  const rolled = roll({ layers: spec.layers, master: spec.master ?? {} }, seed, v) as {
    layers: Record<string, unknown>[];
    master: Record<string, unknown>;
  };
  const r = new Resolver(seed, v);
  const category = spec.category ?? "other";
  const layers = rolled.layers.map((l, i) => r.layer(l, i));
  r.path.push("master");
  const m = rolled.master;
  const lv = (m.level ?? {}) as Record<string, unknown>;
  const master = {
    gain: r.num(m.gain, "gain", [-48, 24], 0),
    pitch: r.num(m.pitch, "pitch", [-48, 48], 0),
    fx: r.fx(m.fx as unknown[] | undefined, "fx"),
    level: {
      mode: (lv.mode as Level["mode"] | undefined) ?? "loudness",
      target: r.num(lv.target, "level.target", [-60, 0], LOUDNESS_TARGET[category]),
      ceiling: r.num(lv.ceiling, "level.ceiling", [-40, 0], -1),
      limit: lv.limit === true,
    },
  };
  r.path.length = 0;
  rolled.layers.forEach((raw, i) => {
    const l = layers[i];
    if (l.sample && !l.sample.loop && raw.length === undefined && l.env.sustain > 0) {
      l.length = Math.min(MAX_SECONDS, (l.sample.to - l.sample.from) / Math.pow(2, (l.pitch + master.pitch) / 12));
    }
  });
  const loopRaw = roll(spec.loop, seed, v, "loop");
  const loop =
    loopRaw === true
      ? { crossfade: 0.5 }
      : typeof loopRaw === "object" && loopRaw !== null
        ? { crossfade: r.num((loopRaw as { crossfade?: unknown }).crossfade, "loop.crossfade", [0.005, 5], 0.5) }
        : null;
  return { category, variation: v, variations: count, seed, layers, master, loop };
}

/** Finds a layer by name (case-insensitive) or index. */
export function findLayer(spec: SfxSpec, ref: string | number): number {
  if (typeof ref === "number" || /^\d+$/.test(ref)) {
    const i = Number(ref);
    if (i < 0 || i >= spec.layers.length) throw new Error(`No layer ${i} (there are ${spec.layers.length}).`);
    return i;
  }
  const i = spec.layers.findIndex((l, k) => (l.name ?? `layer${k + 1}`).toLowerCase() === ref.toLowerCase());
  if (i < 0) throw new Error(`No layer "${ref}". Layers: ${layerNames(spec).join(", ")}.`);
  return i;
}

export function layerNames(spec: SfxSpec): string[] {
  return spec.layers.map((l, i) => l.name ?? `layer${i + 1}`);
}
