/**
 * Built-in instruments for songs. Melodic instruments are sfx layers designed at their root note
 * (C4): a played note transposes every layer, and layers with sustain > 0 hold for the note's length.
 * Drum kits map one-letter keys to sfx specs (or recipes) with a gain each.
 */
import type { FxSpec, LayerSpec, SfxSpec } from "./sfx.ts";

export interface MelodicPreset {
  layers: LayerSpec[];
  fx?: FxSpec[];
  gain?: number;
  poly?: boolean;
  about: string;
}

export interface KitHit {
  /** A sound effect from the workspace, by name. */
  sound?: string;
  recipe?: string;
  preset?: string;
  layers?: LayerSpec[];
  master?: SfxSpec["master"];
  gain?: number;
}

export interface KitPreset {
  drums: Record<string, KitHit>;
  fx?: FxSpec[];
  gain?: number;
  about: string;
}

export const MELODIC: Record<string, MelodicPreset> = {
  "chip-lead": {
    about: "NES-style 25% pulse lead with delayed vibrato.",
    layers: [
      {
        name: "pulse",
        wave: "pulse",
        duty: 0.25,
        freq: "C4",
        env: { attack: 0.004, decay: 0.12, sustain: 0.75, release: 0.06 },
        vibrato: { rate: 6, depth: 0.15, delay: 0.25 },
      },
    ],
  },
  "chip-square": {
    about: "Hollow 50% square, for harmonies and counter-melodies.",
    layers: [{ name: "square", wave: "square", freq: "C4", env: { attack: 0.004, decay: 0.1, sustain: 0.7, release: 0.05 } }],
    gain: -2,
  },
  "chip-bass": {
    about: "NES-style triangle bass: round, no attack click.",
    layers: [{ name: "tri", wave: "triangle", freq: "C4", env: { attack: 0.003, sustain: 0.95, release: 0.03 } }],
    gain: 2,
  },
  "chip-arp": {
    about: "Thin 12.5% pulse for fast arpeggios and sparkles (short notes).",
    layers: [{ name: "pulse", wave: "pulse", duty: 0.125, freq: "C4", env: { attack: 0.002, decay: 0.08, sustain: 0.4, release: 0.03 } }],
    gain: -4,
  },
  "saw-lead": {
    about: "Bright detuned saw lead through a lowpass.",
    layers: [
      {
        name: "saws",
        wave: "saw",
        freq: "C4",
        unison: { voices: 3, detune: 12 },
        env: { attack: 0.01, decay: 0.2, sustain: 0.8, release: 0.15 },
        fx: [{ type: "lowpass", cutoff: 3500, q: 1.2 }],
      },
    ],
    gain: -3,
  },
  "soft-pad": {
    about: "Slow, wide saw pad for chords (use chord tokens like C4+E4+G4).",
    layers: [
      {
        name: "pad",
        wave: "saw",
        freq: "C4",
        unison: { voices: 4, detune: 18 },
        env: { attack: 0.35, decay: 0.3, sustain: 0.8, release: 0.7 },
        fx: [{ type: "lowpass", cutoff: 1400, q: 0.8 }],
      },
    ],
    gain: -8,
    poly: true,
  },
  pluck: {
    about: "Short plucked string: a saw with a closing filter. Good for arpeggios and calm melodies.",
    layers: [
      {
        name: "pluck",
        wave: "saw",
        freq: "C4",
        env: { attack: 0.002, decay: 0.45, sustain: 0, release: 0.05 },
        fx: [{ type: "lowpass", cutoff: [[0, 5000], [0.25, 500]], q: 1.5 }],
      },
    ],
    gain: -2,
    poly: true,
  },
  "fm-bell": {
    about: "Glassy FM bell, rings over the next notes.",
    layers: [
      {
        name: "bell",
        wave: "sine",
        freq: "C4",
        fm: { ratio: 3.5, index: [[0, 3], [1, 0.3]] },
        env: { attack: 0.002, decay: 1.2, sustain: 0, release: 0.1 },
      },
    ],
    gain: -2,
    poly: true,
  },
  "fm-epiano": {
    about: "Electric-piano-like FM keys; chords and soft leads.",
    layers: [
      {
        name: "keys",
        wave: "sine",
        freq: "C4",
        fm: { ratio: 1, index: [[0, 3], [0.6, 0.6]] },
        env: { attack: 0.004, decay: 0.8, sustain: 0.35, release: 0.3 },
      },
    ],
    poly: true,
  },
  organ: {
    about: "Simple organ: two sines an octave apart, steady.",
    layers: [
      { name: "8ft", wave: "sine", freq: "C4", env: { attack: 0.01, sustain: 1, release: 0.05 } },
      { name: "4ft", wave: "sine", freq: "C4", pitch: 12, env: { attack: 0.01, sustain: 1, release: 0.05 }, gain: -6 },
    ],
    gain: -2,
    poly: true,
  },
  "sub-bass": {
    about: "Deep sine bass with a touch of drive so it reads on small speakers.",
    layers: [
      { name: "sine", wave: "sine", freq: "C4", env: { attack: 0.005, sustain: 0.9, release: 0.05 }, fx: [{ type: "drive", amount: 0.25 }] },
    ],
    gain: 2,
  },
  guitar: {
    about: "Nylon-string guitar (plucked string model): warm; holds ring as long as the note is written.",
    layers: [
      {
        name: "string",
        wave: "string",
        freq: "C4",
        string: { decay: 3, brightness: 0.4, pick: 0.17 },
        env: { attack: 0.001, sustain: 1, release: 0.15 },
        fx: [{ type: "peak", freq: 200, gain: 3, q: 1.2 }],
      },
    ],
    poly: true,
  },
  harp: {
    about: "Harp: round plucked strings that ring on after the note; arpeggios and gentle melodies.",
    layers: [{ name: "string", wave: "string", freq: "C4", string: { decay: 4, brightness: 0.3, pick: 0.45 }, env: { attack: 0.001, sustain: 1, release: 0.8 } }],
    gain: -1,
    poly: true,
  },
  pizzicato: {
    about: "Plucked orchestral strings: short and dry; sneaky, comic or bouncy parts.",
    layers: [{ name: "string", wave: "string", freq: "C4", string: { decay: 0.35, brightness: 0.45, pick: 0.2 }, env: { attack: 0.001, sustain: 1, release: 0.05 } }],
    poly: true,
  },
  "pluck-bass": {
    about: "Plucked bass string: round and woody, for acoustic and folk tracks.",
    layers: [
      {
        name: "string",
        wave: "string",
        freq: "C4",
        string: { decay: 2, brightness: 0.15, pick: 0.2 },
        env: { attack: 0.001, sustain: 1, release: 0.06 },
        fx: [{ type: "lowpass", cutoff: 1800 }],
      },
    ],
    gain: 2,
  },
  marimba: {
    about: "Marimba: a wooden bar with its partial two octaves up and a soft mallet; rings on its own.",
    layers: [
      { name: "bar", wave: "sine", freq: "C4", env: { attack: 0.001, decay: 0.5, sustain: 0, release: 0.05 } },
      { name: "partial", wave: "sine", freq: "C4", pitch: 24, gain: -14, env: { attack: 0.001, decay: 0.07, sustain: 0, release: 0.02 } },
      { name: "mallet", wave: "noise", env: { attack: 0, decay: 0.008, sustain: 0, release: 0.005 }, gain: -22, fx: [{ type: "lowpass", cutoff: 1500 }] },
    ],
    poly: true,
  },
  "music-box": {
    about: "Music box: glassy plucked comb with a faint metallic overtone; lullabies, menus, memories.",
    layers: [
      { name: "tine", wave: "sine", freq: "C4", env: { attack: 0.001, decay: 1.6, sustain: 0, release: 0.1 } },
      { name: "overtone", wave: "sine", freq: "C4", pitch: 28, gain: -16, env: { attack: 0.001, decay: 0.15, sustain: 0, release: 0.03 } },
      { name: "click", wave: "noise", env: { attack: 0, decay: 0.004, sustain: 0, release: 0.003 }, gain: -24, fx: [{ type: "highpass", cutoff: 4000 }] },
    ],
    gain: -2,
    poly: true,
  },
  strings: {
    about: "String ensemble: slow, warm, slightly moving chords and long melodies.",
    layers: [
      {
        name: "section",
        wave: "saw",
        freq: "C4",
        unison: { voices: 5, detune: 14 },
        vibrato: { rate: 5, depth: 0.07, delay: 0.35 },
        env: { attack: 0.3, decay: 0.2, sustain: 0.85, release: 0.5 },
        fx: [{ type: "lowpass", cutoff: 2600, q: 0.7 }],
      },
    ],
    gain: -7,
    poly: true,
  },
  "synth-bass": {
    about: "Saw bass with a plucky filter envelope.",
    layers: [
      {
        name: "saw",
        wave: "saw",
        freq: "C4",
        env: { attack: 0.003, decay: 0.2, sustain: 0.6, release: 0.06 },
        fx: [{ type: "lowpass", cutoff: [[0, 2200], [0.15, 450]], q: 2 }],
      },
    ],
  },
};

export const KITS: Record<string, KitPreset> = {
  "chip-kit": {
    about: "8-bit noise drums: k kick, s snare, h closed hat, o open hat, c crash.",
    drums: {
      k: {
        layers: [
          { name: "thump", wave: "triangle", freq: [[0, 180], [0.06, 50]], env: { attack: 0.001, decay: 0.12, sustain: 0, release: 0.02 } },
        ],
        gain: 0,
      },
      s: {
        layers: [
          { name: "noise", wave: "chipnoise", freq: 9000, env: { attack: 0, decay: 0.12, sustain: 0, release: 0.02, curve: "lin" } },
          { name: "tone", wave: "triangle", freq: [[0, 260], [0.04, 180]], env: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.01 }, gain: -6 },
        ],
        gain: -2,
      },
      h: { layers: [{ name: "tick", wave: "chipnoise", freq: 20000, env: { attack: 0, decay: 0.03, sustain: 0, release: 0.01 } }], gain: -10 },
      o: { layers: [{ name: "hiss", wave: "chipnoise", freq: 20000, env: { attack: 0, decay: 0.25, sustain: 0, release: 0.03 } }], gain: -12 },
      c: { layers: [{ name: "crash", wave: "chipnoise", freq: 14000, env: { attack: 0, decay: 0.9, sustain: 0, release: 0.05 } }], gain: -10 },
    },
  },
  "synth-kit": {
    about: "Analog-style drums from the percussion recipes: k kick, s snare, h closed hat, o open hat, c cymbal.",
    drums: {
      k: { recipe: "kick", gain: 0 },
      s: { recipe: "snare", gain: -2 },
      h: { recipe: "hihat-closed", gain: -11 },
      o: {
        layers: [
          {
            name: "metal",
            wave: "square",
            freq: 2500,
            fm: { ratio: 0.4, index: 8 },
            env: { attack: 0, decay: 0.4, sustain: 0, release: 0.05 },
            fx: [{ type: "highpass", cutoff: 7000 }],
          },
        ],
        gain: -12,
      },
      c: { recipe: "cymbal", gain: -8 },
    },
  },
};

export const INSTRUMENT_PRESETS = [...Object.keys(MELODIC), ...Object.keys(KITS)];
