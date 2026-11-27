/**
 * Worked examples printed in the guide (topics retro, percussion, everyday). They live here as data so
 * tests can check that every one is a valid sound without audit errors.
 */
import { compactJSON, type SfxSpec } from "./sfx.ts";

export const RECIPES: Record<string, SfxSpec> = {
  // ---- retro (after sfxr) ----
  "retro-coin": {
    category: "pickup",
    variations: 4,
    layers: [
      {
        name: "coin",
        wave: "square",
        freq: { rand: [700, 1600] },
        arp: { steps: [0, { pick: [3, 4, 5, 7] }], rate: { rand: [9, 20] }, loop: false },
        length: 0.3,
        env: { attack: 0, hold: 0.02, decay: { rand: [0.1, 0.28] }, sustain: 0, release: 0.02, curve: "lin" },
        gain: [[0, { rand: [4, 7] }], [0.02, 0]],
      },
    ],
  },
  "retro-laser": {
    category: "weapon",
    variations: 4,
    layers: [
      {
        name: "zap",
        wave: { pick: ["square", "saw"] },
        freq: [[0, { rand: [900, 3000] }], [0.25, { rand: [150, 300] }]],
        env: { attack: 0, hold: { rand: [0.03, 0.1] }, decay: { rand: [0.05, 0.15] }, sustain: 0, release: 0.02, curve: "lin" },
        fx: [{ type: "highpass", cutoff: { rand: [80, 500] } }],
      },
    ],
  },
  "retro-explosion": {
    category: "explosion",
    variations: 4,
    layers: [
      {
        name: "boom",
        wave: "chipnoise",
        freq: [[0, { rand: [2000, 7000] }], [0.6, { rand: [150, 400] }]],
        env: { attack: 0, hold: { rand: [0.05, 0.25] }, decay: { rand: [0.25, 0.55] }, sustain: 0, release: 0.05, curve: "lin" },
        gain: [[0, { rand: [3, 8] }], [0.15, 0]],
      },
    ],
  },
  "retro-powerup": {
    category: "pickup",
    layers: [
      {
        name: "bwip",
        wave: "pulse",
        duty: 0.3,
        freq: [[0, 300], [0.08, 600], [0.08, 340, "step"], [0.16, 680], [0.16, 380, "step"], [0.24, 760], [0.24, 430, "step"], [0.32, 860]],
        env: { attack: 0, hold: 0.2, decay: 0.12, sustain: 0, release: 0.02, curve: "lin" },
      },
    ],
  },

  // ---- percussion ----
  kick: {
    category: "hit",
    layers: [
      { name: "body", wave: "sine", freq: [[0, 160], [0.08, 62]], env: { attack: 0.001, decay: 0.35, sustain: 0, release: 0.05 } },
      {
        name: "click",
        wave: "noise",
        env: { attack: 0, decay: 0.006, sustain: 0, release: 0.003 },
        gain: -10,
        fx: [{ type: "lowpass", cutoff: 5000 }],
      },
    ],
  },
  snare: {
    category: "hit",
    layers: [
      { name: "head1", wave: "triangle", freq: 180, env: { attack: 0.001, decay: 0.08, sustain: 0, release: 0.02 }, gain: -4 },
      { name: "head2", wave: "triangle", freq: 330, env: { attack: 0.001, decay: 0.05, sustain: 0, release: 0.02 }, gain: -6 },
      {
        name: "wires",
        wave: "noise",
        env: { attack: 0.001, decay: 0.2, sustain: 0, release: 0.03 },
        fx: [
          { type: "lowpass", cutoff: 8000 },
          { type: "highpass", cutoff: 1500 },
        ],
      },
    ],
    master: { level: { limit: true } },
  },
  "hihat-closed": {
    category: "hit",
    layers: [
      {
        name: "metal",
        wave: "square",
        freq: 2500,
        fm: { ratio: 0.4, index: 8 },
        env: { attack: 0, decay: 0.05, sustain: 0, release: 0.02 },
        fx: [{ type: "highpass", cutoff: 7000 }],
      },
    ],
    master: { level: { limit: true } },
  },
  cymbal: {
    category: "other",
    layers: [
      {
        name: "ping",
        wave: "square",
        freq: 2500,
        fm: { ratio: 0.4, index: 8 },
        env: { attack: 0, decay: 0.2, sustain: 0, release: 0.05 },
        fx: [{ type: "bandpass", cutoff: [[0, 1000], [0.2, 500]], q: 1.5, slope: 24 }],
      },
      {
        name: "tail",
        wave: "square",
        freq: 2500,
        fm: { ratio: 0.4, index: 8 },
        env: { attack: 0.005, decay: 1.5, sustain: 0, release: 0.1 },
        gain: 3,
        fx: [{ type: "highpass", cutoff: 2640 }],
      },
    ],
  },
  cowbell: {
    category: "other",
    layers: [
      {
        name: "low",
        wave: "triangle",
        freq: 587,
        length: 0.02,
        env: { attack: 0.001, decay: 0.02, sustain: 0.35, release: 0.25 },
        fx: [{ type: "bandpass", cutoff: 2640, q: 1 }],
      },
      {
        name: "high",
        wave: "triangle",
        freq: 845,
        length: 0.02,
        env: { attack: 0.001, decay: 0.02, sustain: 0.35, release: 0.25 },
        fx: [{ type: "bandpass", cutoff: 2640, q: 1 }],
      },
    ],
  },
  claves: {
    category: "ui",
    layers: [
      {
        name: "clave",
        wave: "triangle",
        freq: 2500,
        env: { attack: 0, decay: 0.03, sustain: 0, release: 0.01 },
        fx: [{ type: "bandpass", cutoff: 2500, q: 0.7 }],
      },
    ],
  },
  "fm-bell": {
    category: "other",
    layers: [
      {
        name: "bell",
        wave: "sine",
        freq: "C5",
        fm: { ratio: 1.4, index: [[0, 10], [2.5, 0.1, "exp"]] },
        length: 0.005,
        env: { attack: 0.002, release: 2.5 },
      },
    ],
  },
  "fm-wood-drum": {
    category: "hit",
    layers: [
      {
        name: "wood",
        wave: "sine",
        freq: 80,
        fm: { ratio: 0.6875, index: [[0, 25], [0.05, 0.5, "exp"]] },
        length: 0.005,
        env: { attack: 0.001, release: 0.2 },
      },
    ],
  },
  "fm-brass": {
    category: "other",
    layers: [
      {
        name: "brass",
        wave: "sine",
        freq: "G4",
        fm: { ratio: 1, index: [[0, 0], [0.06, 5], [0.4, 3.5], [0.6, 0]] },
        length: 0.45,
        env: { attack: 0.06, decay: 0.1, sustain: 0.7, release: 0.15 },
      },
    ],
  },

  // ---- everyday ----
  "dtmf-5": {
    category: "ui",
    layers: [
      { name: "row", wave: "sine", freq: 770, length: 0.09, env: { attack: 0.003, release: 0.01 } },
      { name: "column", wave: "sine", freq: 1336, length: 0.09, env: { attack: 0.003, release: 0.01 } },
    ],
  },
  "busy-tone": {
    category: "alert",
    layers: [
      { name: "a", wave: "sine", freq: 480, length: 0.5, env: { attack: 0.005, release: 0.01 }, repeat: { times: 3, interval: 1 } },
      { name: "b", wave: "sine", freq: 620, length: 0.5, env: { attack: 0.005, release: 0.01 }, repeat: { times: 3, interval: 1 } },
    ],
    master: { fx: [{ type: "bandpass", cutoff: 1000, q: 0.35 }] },
  },
  "siren-yelp": {
    category: "alert",
    layers: [
      {
        name: "siren",
        wave: "saw",
        freq: 900,
        vibrato: { rate: 3.5, depth: 7 },
        length: 1.5,
        env: { attack: 0.05, release: 0.1 },
        fx: [{ type: "lowpass", cutoff: 3000 }],
      },
    ],
  },
  bubbles: {
    category: "other",
    variations: 4,
    layers: [
      {
        name: "big",
        wave: "sine",
        freq: [[0, { rand: [400, 900] }], [0.06, { rand: [1100, 1800] }]],
        length: 0.005,
        env: { attack: 0.002, release: 0.07 },
      },
      {
        name: "small",
        wave: "sine",
        start: { rand: [0.07, 0.15] },
        freq: [[0, { rand: [700, 1300] }], [0.04, { rand: [1500, 2400] }]],
        length: 0.004,
        env: { attack: 0.002, release: 0.05 },
        gain: { rand: [-9, -4] },
      },
    ],
  },
  "creaking-door": {
    // All resonances must hear the same slips, so the slip rate is fixed per layer (a rand would roll
    // differently in each layer) and the variations come from master.pitch, which scales every layer.
    category: "other",
    variations: 3,
    layers: [
      {
        name: "wood125",
        wave: "pulse",
        duty: 0.1,
        freq: [[0, 12], [0.4, 28, "smooth"], [0.8, 11, "smooth"], [1.2, 24, "smooth"]],
        length: 1.2,
        env: { attack: 0.05, release: 0.1 },
        gain: -8,
        fx: [{ type: "bandpass", cutoff: 125, q: 10 }],
      },
      {
        name: "wood395",
        wave: "pulse",
        duty: 0.1,
        freq: [[0, 12], [0.4, 28, "smooth"], [0.8, 11, "smooth"], [1.2, 24, "smooth"]],
        length: 1.2,
        env: { attack: 0.05, release: 0.1 },
        gain: 2,
        fx: [{ type: "bandpass", cutoff: 395, q: 10 }],
      },
      {
        name: "wood790",
        wave: "pulse",
        duty: 0.1,
        freq: [[0, 12], [0.4, 28, "smooth"], [0.8, 11, "smooth"], [1.2, 24, "smooth"]],
        length: 1.2,
        env: { attack: 0.05, release: 0.1 },
        gain: 2,
        fx: [{ type: "bandpass", cutoff: 790, q: 10 }],
      },
    ],
    master: { pitch: { rand: [-3, 3] } },
  },
  "bouncing-ball": {
    category: "other",
    layers: [
      {
        name: "knock",
        wave: "sine",
        freq: [[0, 190], [0.03, 140]],
        env: { attack: 0.001, decay: 0.06, sustain: 0, release: 0.01 },
        repeat: { times: 9, interval: 0.45, ratio: 0.7, gain: -2.5 },
      },
      {
        name: "tick",
        wave: "noise",
        env: { attack: 0, decay: 0.008, sustain: 0, release: 0.003 },
        gain: -12,
        fx: [{ type: "bandpass", cutoff: 2500, q: 1 }],
        repeat: { times: 9, interval: 0.45, ratio: 0.7, gain: -2.5 },
      },
    ],
  },
  "footstep-gravel": {
    category: "footstep",
    variations: 5,
    layers: [
      {
        name: "heel",
        wave: "dust",
        freq: { rand: [2500, 4000] },
        env: { attack: 0.004, decay: { rand: [0.07, 0.1] }, sustain: 0, release: 0.02 },
        fx: [{ type: "bandpass", cutoff: { rand: [2000, 3200] }, q: 0.8 }],
      },
      {
        name: "thud",
        wave: "noise",
        env: { attack: 0.002, decay: 0.04, sustain: 0, release: 0.01 },
        gain: -6,
        fx: [
          { type: "lowpass", cutoff: 600 },
          { type: "highpass", cutoff: 80 },
        ],
      },
      {
        name: "toe",
        wave: "dust",
        freq: { rand: [2000, 3500] },
        start: { rand: [0.09, 0.13] },
        env: { attack: 0.004, decay: { rand: [0.05, 0.08] }, sustain: 0, release: 0.02 },
        gain: { rand: [-6, -3] },
        fx: [{ type: "bandpass", cutoff: { rand: [2200, 3400] }, q: 0.8 }],
      },
    ],
  },
  "footstep-snow": {
    category: "footstep",
    variations: 5,
    layers: [
      {
        name: "crunch",
        wave: "dust",
        freq: { rand: [5000, 8000] },
        env: { attack: 0.012, decay: { rand: [0.12, 0.18] }, sustain: 0, release: 0.03 },
        fx: [
          { type: "lowpass", cutoff: 3000 },
          { type: "highpass", cutoff: 300 },
        ],
      },
      {
        name: "squeak",
        wave: "dust",
        freq: { rand: [300, 500] },
        start: 0.03,
        env: { attack: 0.01, decay: 0.08, sustain: 0, release: 0.02 },
        gain: 6,
        fx: [{ type: "bandpass", cutoff: { rand: [1200, 1800] }, q: 6 }],
      },
    ],
  },
  "jet-flyby": {
    category: "other",
    layers: [
      {
        name: "air",
        wave: "noise",
        length: 2.4,
        env: { attack: 0.4, release: 1 },
        fx: [
          { type: "comb", freq: [[0, 2000], [1.6, 150, "smooth"], [3.3, 900, "smooth"]], feedback: 0.85, mix: 0.6 },
          { type: "lowpass", cutoff: 7000 },
        ],
      },
    ],
  },
  "motor-spin-up": {
    category: "other",
    layers: [
      {
        name: "rotor",
        wave: "saw",
        freq: [[0, 25], [2, 110]],
        length: 2.2,
        env: { attack: 0.01, release: 0.3 },
        fx: [
          { type: "highpass", cutoff: 60 },
          { type: "lowpass", cutoff: [[0, 300], [2, 1500]] },
        ],
      },
      { name: "whine", wave: "sine", freq: [[0, 375], [2, 1650]], length: 2.2, env: { attack: 0.5, release: 0.3 }, gain: -12 },
      {
        name: "air",
        wave: "noise",
        length: 2.2,
        env: { attack: 0.5, release: 0.3 },
        tremolo: { rate: [[0, 25], [2, 110]], depth: 0.6 },
        gain: -6,
        fx: [{ type: "bandpass", cutoff: 4000, q: 1 }],
      },
    ],
  },
  "electric-hum": {
    category: "ambience",
    layers: [
      {
        name: "hum",
        wave: "saw",
        freq: 100,
        unison: { voices: 2, detune: 7 },
        length: 2,
        env: { attack: 0.05, release: 0.1 },
        fx: [
          { type: "drive", amount: 0.5 },
          { type: "highpass", cutoff: 80 },
          { type: "lowpass", cutoff: 3000 },
        ],
      },
      {
        name: "sparks",
        wave: "noise",
        start: 0.4,
        env: { attack: 0, decay: 0.015, sustain: 0, release: 0.005 },
        repeat: { times: 6, interval: 0.05, gain: -2 },
        gain: -4,
        fx: [{ type: "bandpass", cutoff: 4000, q: 1.2 }],
      },
    ],
  },
};

/** One-line JSON of a recipe, indented for the guide. */
export function recipe(name: string): string {
  const r = RECIPES[name];
  if (!r) throw new Error(`No recipe "${name}".`);
  return `  ${compactJSON(r)}`;
}
