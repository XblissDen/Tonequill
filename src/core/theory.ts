/** Keys, scales and chord names: the "palette lock" of a song. */

export const PITCH_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const LETTER: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

export const SCALES: Record<string, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  "harmonic-minor": [0, 2, 3, 5, 7, 8, 11],
  "melodic-minor": [0, 2, 3, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
  "minor-pentatonic": [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10],
  "whole-tone": [0, 2, 4, 6, 8, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
export const SCALE_NAMES = Object.keys(SCALES);

export interface Key {
  tonic: number;
  scale: string;
  pcs: readonly number[];
  name: string;
}

const pc = (n: number) => ((n % 12) + 12) % 12;

/** "A minor", "C major", "F# dorian", "Bb mixolydian", "E minor-pentatonic". */
export function parseKey(s: string): Key {
  const m = /^\s*([A-Ga-g])([#b]?)\s+([a-z-]+)\s*$/.exec(s);
  if (!m || !SCALES[m[3].toLowerCase()]) {
    throw new Error(`"${s}" is not a key. Write a tonic and a scale, e.g. "A minor", "C major", "D dorian". Scales: ${SCALE_NAMES.join(", ")}.`);
  }
  const tonic = pc(LETTER[m[1].toLowerCase()] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0));
  const scale = m[3].toLowerCase();
  return { tonic, scale, pcs: SCALES[scale].map((i) => pc(tonic + i)), name: `${PITCH_NAMES[tonic]} ${scale}` };
}

const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
/** Semitones from a mode's tonic down to its parent major scale's tonic. */
const MODE_OFFSET: Record<string, number> = {
  major: 0,
  pentatonic: 0,
  lydian: 5,
  mixolydian: 7,
  dorian: 2,
  phrygian: 4,
  locrian: 11,
  minor: 9,
  "harmonic-minor": 9,
  "melodic-minor": 9,
  "minor-pentatonic": 9,
  blues: 9,
};

/** Flat keys (F, Bb, Eb… majors and their modes, D/G/C minors…) spell black keys as flats. */
export function usesFlats(key: Key | null): boolean {
  if (!key) return false;
  const parent = pc(key.tonic - (MODE_OFFSET[key.scale] ?? 0));
  return [5, 10, 3, 8, 1, 6].includes(parent);
}

export function pitchName(p: number, key: Key | null): string {
  return (usesFlats(key) ? FLAT_NAMES : PITCH_NAMES)[pc(p)];
}

/** Note name spelled for the key: Bb4 in F major, A#4 in E major. */
export function noteName(midi: number, key: Key | null): string {
  const r = Math.round(midi);
  return `${pitchName(r, key)}${Math.floor(r / 12) - 1}`;
}

export function inKey(key: Key, midi: number): boolean {
  return key.pcs.includes(pc(midi));
}

const CHORDS: readonly [string, readonly number[]][] = [
  ["", [0, 4, 7]],
  ["m", [0, 3, 7]],
  ["dim", [0, 3, 6]],
  ["aug", [0, 4, 8]],
  ["sus4", [0, 5, 7]],
  ["sus2", [0, 2, 7]],
  ["7", [0, 4, 7, 10]],
  ["maj7", [0, 4, 7, 11]],
  ["m7", [0, 3, 7, 10]],
  ["5", [0, 7]],
];

export interface Chord {
  root: number;
  quality: string;
  bass: number;
  name: string;
}

/**
 * Best chord for a bar from duration-weighted pitch classes (index = pitch class). The lowest
 * sounding pitch class (bass) breaks ties. Returns null for silence, "?"-named chords for unclear bars.
 */
export function detectChord(weights: ArrayLike<number>, bass: number | null, key: Key | null = null): Chord | null {
  const spell = usesFlats(key) ? FLAT_NAMES : null;
  let total = 0;
  for (let i = 0; i < 12; i++) total += weights[i];
  if (total <= 0) return null;
  let best: { score: number; root: number; quality: string; cover: number } | null = null;
  for (let root = 0; root < 12; root++) {
    for (const [quality, ivs] of CHORDS) {
      // A seventh (or any fourth tone) must really sound, not just pass by in the melody.
      if (ivs.length > 3 && (weights[pc(root + ivs[3])] < 0.12 * total || weights[root] < 0.12 * total)) continue;
      let inside = 0;
      for (const iv of ivs) inside += weights[pc(root + iv)];
      // Every chord tone should sound: missing tones cost a little, bigger chords need evidence.
      const missing = ivs.filter((iv) => weights[pc(root + iv)] <= 0).length;
      let score = inside - 0.7 * (total - inside) - missing * 0.15 * total - (ivs.length - 3) * 0.04 * total;
      if (bass !== null && root === bass) score += 0.12 * total;
      if (!best || score > best.score) best = { score, root, quality, cover: inside / total };
    }
  }
  if (!best || best.cover < 0.55) {
    const b = bass ?? 0;
    return { root: b, quality: "?", bass: b, name: `${(spell ?? PITCH_NAMES)[b]}?` };
  }
  const tones = CHORDS.find(([q]) => q === best!.quality)![1].map((iv) => pc(best!.root + iv));
  const b = bass !== null && tones.includes(bass) ? bass : best.root;
  const names = spell ?? PITCH_NAMES;
  const slash = b !== best.root ? `/${names[b]}` : "";
  return { root: best.root, quality: best.quality, bass: b, name: `${names[best.root]}${best.quality}${slash}` };
}

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];

/** The chord's degree in the key: "i", "VI", "V7", "ii°"; chords on notes outside the scale get "(…)". */
export function romanNumeral(chord: Chord, key: Key): string {
  const degree = key.pcs.indexOf(chord.root);
  if (degree < 0 || degree >= 7 || key.pcs.length !== 7) return "(chromatic)";
  const minorish = chord.quality.startsWith("m") && !chord.quality.startsWith("maj");
  let r = ROMAN[degree];
  if (minorish || chord.quality === "dim") r = r.toLowerCase();
  if (chord.quality === "dim") r += "°";
  else if (chord.quality === "aug") r += "+";
  else if (chord.quality === "7" || chord.quality === "maj7" || chord.quality === "m7") r += chord.quality === "maj7" ? "maj7" : "7";
  else if (chord.quality.startsWith("sus")) r += chord.quality;
  else if (chord.quality === "?") r = "?";
  return r;
}
