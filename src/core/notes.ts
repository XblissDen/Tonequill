/** Note names ↔ frequencies (A4 = 440 Hz, C4 = middle C). */

const NOTE_RE = /^([A-Ga-g])([#b]?)(-?\d)$/;
const STEPS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function isNote(s: string): boolean {
  return NOTE_RE.test(s.trim());
}

/** "C4" → 60, "A#3" → 58, "Bb5" → 82. */
export function noteToMidi(s: string): number {
  const m = NOTE_RE.exec(s.trim());
  if (!m) throw new Error(`"${s}" is not a note name (examples: "C4", "F#5", "Bb3").`);
  const acc = m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0;
  return (Number(m[3]) + 1) * 12 + STEPS[m[1].toLowerCase()] + acc;
}

export function midiToFreq(m: number): number {
  return 440 * Math.pow(2, (m - 69) / 12);
}

export function noteToFreq(s: string): number {
  return midiToFreq(noteToMidi(s));
}

export function freqToMidi(f: number): number {
  return 69 + 12 * Math.log2(f / 440);
}

/** 61 → "C#4". */
export function midiToName(m: number): string {
  const r = Math.round(m);
  return `${NAMES[((r % 12) + 12) % 12]}${Math.floor(r / 12) - 1}`;
}

/** 1000 → "B5+17c"; cents omitted when within ±5. */
export function freqToNote(f: number): string {
  if (!(f > 0)) return "?";
  const m = freqToMidi(f);
  const r = Math.round(m);
  const cents = Math.round((m - r) * 100);
  const name = `${NAMES[((r % 12) + 12) % 12]}${Math.floor(r / 12) - 1}`;
  return Math.abs(cents) <= 5 ? name : `${name}${cents > 0 ? "+" : ""}${cents}c`;
}

export const semitonesToRatio = (st: number): number => Math.pow(2, st / 12);
export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const gainToDb = (g: number): number => (g > 0 ? 20 * Math.log10(g) : -Infinity);
