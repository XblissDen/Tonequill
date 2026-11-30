/**
 * Dialogue blips: a line of text spoken with a voice sound (category "voice"), one syllable per letter,
 * as in games where text types out with a little sound per character. Every variation of the sound is
 * a syllable; a letter always gets the same one and the same small pitch offset, and sentences get a
 * simple intonation. tonequill_voice.gd (export "godot-voice") follows the same rules, so the game
 * sounds like the preview. Pitch is applied by resampling, as Godot's pitch_scale does.
 */
import { hermite } from "./samples.ts";
import { parseSpec, type SfxSpec } from "./sfx.ts";
import { renderSpec } from "./synth.ts";

export const DEFAULT_RATE = 15;
export const DEFAULT_VARIANCE = 1;

/** Characters that make no sound, and how many character steps of silence each takes. */
export const PAUSES: Readonly<Record<string, number>> = {
  " ": 1,
  "\t": 1,
  "\n": 5,
  ",": 3,
  ";": 3,
  ":": 3,
  ".": 5,
  "!": 5,
  "?": 5,
  "…": 5,
  "-": 2,
  "–": 2,
  "—": 2,
  '"': 0,
  "'": 0,
  "’": 0,
  "“": 0,
  "”": 0,
  "«": 0,
  "»": 0,
  "(": 0,
  ")": 0,
  "[": 0,
  "]": 0,
  "*": 0,
};
export const SENTENCE_END = ".!?…";

export interface Blip {
  char: string;
  /** Seconds from the start of the line. */
  time: number;
  /** 0-based variation (syllable). */
  index: number;
  semitones: number;
  gainDb: number;
}

/**
 * The blips of a line. Vowels a e i o u take syllables 1–5 (wrapping), other letters their code point
 * modulo the count; each letter has a fixed offset of up to ±variance semitones. Questions rise over
 * the last three syllables, exclamations are higher and 2 dB louder, other sentences fall at the end.
 */
export function planLine(text: string, syllables: number, variance = DEFAULT_VARIANCE, rate = DEFAULT_RATE): Blip[] {
  const blips: Blip[] = [];
  let step = 0;
  let sentence = 0;
  const intone = (end: string) => {
    const s = blips.slice(sentence);
    if (s.length) {
      if (end === "?") {
        const n = Math.min(3, s.length);
        for (let k = 0; k < n; k++) s[s.length - n + k].semitones += variance * (k + 1);
      } else if (end === "!") {
        for (const b of s) {
          b.semitones += variance * 0.5;
          b.gainDb += 2;
        }
      } else s[s.length - 1].semitones -= variance;
    }
    sentence = blips.length;
  };
  for (const c of [...text.toLowerCase()]) {
    if (c in PAUSES) {
      step += PAUSES[c];
      if (SENTENCE_END.includes(c)) intone(c);
      continue;
    }
    const code = c.codePointAt(0)!;
    const vowel = "aeiou".indexOf(c);
    blips.push({
      char: c,
      time: step / rate,
      index: (vowel >= 0 ? vowel : code) % Math.max(1, syllables),
      semitones: (((code * 3) % 5) - 2) * variance * 0.5,
      gainDb: 0,
    });
    step += 1;
  }
  intone(".");
  return blips;
}

export interface SpokenLine {
  samples: Float32Array;
  sampleRate: number;
  blips: Blip[];
  duration: number;
}

/** Renders a line: each syllable once, then every blip resampled to its pitch and placed at its time. */
export function renderLine(spec: SfxSpec, text: string, opts: { rate?: number; variance?: number; sampleRate?: number } = {}): SpokenLine {
  const s = parseSpec(spec);
  const count = s.variations ?? 1;
  const rate = opts.rate ?? s.voice?.rate ?? DEFAULT_RATE;
  const variance = opts.variance ?? s.voice?.variance ?? DEFAULT_VARIANCE;
  const blips = planLine(text, count, variance, rate);
  const syllables = new Map<number, { x: Float32Array; sr: number }>();
  const syllable = (i: number) => {
    let r = syllables.get(i);
    if (!r) {
      const out = renderSpec(s, i + 1, { sampleRate: opts.sampleRate });
      syllables.set(i, (r = { x: out.samples, sr: out.sampleRate }));
    }
    return r;
  };
  const sr = syllable(0).sr;
  const parts = blips.map((b) => {
    const { x } = syllable(b.index);
    const speed = Math.pow(2, b.semitones / 12);
    const n = Math.floor((x.length - 1) / speed);
    const g = Math.pow(10, b.gainDb / 20);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) y[i] = hermite(x, i * speed) * g;
    return { at: Math.round(b.time * sr), y };
  });
  const length = parts.reduce((m, p) => Math.max(m, p.at + p.y.length), Math.round(0.05 * sr));
  const out = new Float32Array(length);
  for (const p of parts) for (let i = 0; i < p.y.length; i++) out[p.at + i] += p.y[i];
  // Syllables that overlap may add up past the ceiling the single ones keep.
  let pk = 0;
  for (const v of out) pk = Math.max(pk, Math.abs(v));
  if (pk > 0.95) for (let i = 0; i < out.length; i++) out[i] *= 0.95 / pk;
  return { samples: out, sampleRate: sr, blips, duration: length / sr };
}
