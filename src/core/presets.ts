/** Starting points for common game sounds. Claude creates from one, then shapes it. */
import type { SfxSpec } from "./sfx.ts";

export const PRESETS: Record<string, SfxSpec> = {
  blank: {
    category: "other",
    layers: [{ name: "tone", wave: "sine", freq: "A4", length: 0.25, env: { attack: 0.003, decay: 0.25, sustain: 0, release: 0.05 } }],
  },

  coin: {
    category: "pickup",
    notes: "Classic two-note coin: a square wave jumping from B5 to E6.",
    layers: [
      {
        name: "body",
        wave: "square",
        freq: [[0, "B5"], [0.07, "E6", "step"]],
        length: 0.32,
        env: { attack: 0.001, hold: 0.06, decay: 0.26, sustain: 0, release: 0.04 },
      },
    ],
  },

  powerup: {
    category: "pickup",
    notes: "Rising major arpeggio over an upward slide, with a short echo.",
    layers: [
      {
        name: "arp",
        wave: "pulse",
        duty: 0.25,
        freq: [[0, "C5"], [0.6, "C6"]],
        arp: { steps: [0, 4, 7, 12], rate: 24 },
        length: 0.55,
        env: { attack: 0.003, release: 0.12 },
        gain: [[0, 0], [0.4, 0], [0.55, -8]],
      },
    ],
    master: { fx: [{ type: "delay", time: 0.11, feedback: 0.3, mix: 0.22 }] },
  },

  jump: {
    category: "movement",
    notes: "Short upward pulse sweep.",
    variations: 3,
    layers: [
      {
        name: "sweep",
        wave: "pulse",
        duty: 0.3,
        freq: [[0, { rand: [170, 210] }], [{ rand: [0.15, 0.19] }, { rand: [480, 640] }]],
        length: { rand: [0.18, 0.22] },
        env: { attack: 0.002, decay: 0.2, sustain: 0, release: 0.03 },
        fx: [{ type: "lowpass", cutoff: 5000 }],
      },
    ],
  },

  laser: {
    category: "weapon",
    notes: "Falling saw zap through a closing resonant filter, with a noise click on top.",
    variations: 3,
    master: { pitch: { rand: [-1, 1] } },
    layers: [
      {
        name: "zap",
        wave: "saw",
        freq: [[0, { rand: [1600, 2000] }], [0.22, 180]],
        length: 0.22,
        env: { attack: 0.001, decay: 0.22, sustain: 0, release: 0.02 },
        fx: [{ type: "lowpass", cutoff: [[0, 9000], [0.2, { rand: [900, 1800] }]], q: { rand: [1.5, 3] } }],
      },
      {
        name: "click",
        wave: "noise",
        length: 0.012,
        env: { attack: 0, decay: 0.012, sustain: 0, release: 0.005 },
        gain: -8,
        fx: [{ type: "highpass", cutoff: 3000 }],
      },
    ],
  },

  explosion: {
    category: "explosion",
    notes: "Crack + low thump + filtered rumble that darkens, with a little room.",
    variations: 3,
    layers: [
      {
        name: "crack",
        wave: "noise",
        length: 0.04,
        env: { attack: 0, decay: 0.05, sustain: 0, release: 0.02 },
        fx: [{ type: "highpass", cutoff: 1500 }],
        gain: -3,
      },
      {
        name: "thump",
        wave: "sine",
        freq: [[0, { rand: [130, 160] }], [0.25, 55]],
        length: 0.3,
        env: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.05 },
      },
      {
        name: "rumble",
        wave: "brown",
        env: { attack: 0.003, hold: 0.05, decay: 1.1, sustain: 0, release: 0.2 },
        fx: [
          { type: "lowpass", cutoff: [[0, { rand: [2200, 3200] }], [1.2, 140]] },
          { type: "drive", amount: 0.45 },
          { type: "highpass", cutoff: 50 },
        ],
      },
    ],
    master: { fx: [{ type: "reverb", size: 0.6, damp: 0.5, mix: 0.15 }] },
  },

  hit: {
    category: "hit",
    notes: "Punchy impact: band-passed noise smack over a short pitch-dropping thump.",
    variations: 4,
    layers: [
      {
        name: "smack",
        wave: "noise",
        env: { attack: 0, decay: 0.07, sustain: 0, release: 0.02 },
        fx: [{ type: "bandpass", cutoff: { rand: [700, 1300] }, q: 1.2 }],
      },
      {
        name: "thump",
        wave: "sine",
        freq: [[0, { rand: [150, 190] }], [0.1, 70]],
        length: 0.12,
        env: { attack: 0.001, decay: 0.12, sustain: 0, release: 0.03 },
        gain: -2,
      },
    ],
    master: { fx: [{ type: "drive", amount: 0.3 }] },
  },

  hurt: {
    category: "creature",
    notes: "Retro damage yelp: falling square with fast rough vibrato and a lo-fi crush.",
    variations: 3,
    layers: [
      {
        name: "yelp",
        wave: "square",
        freq: [[0, { rand: [650, 760] }], [0.25, 240]],
        length: 0.24,
        env: { attack: 0.002, decay: 0.26, sustain: 0, release: 0.03 },
        vibrato: { rate: 32, depth: 1.5 },
      },
      {
        name: "grit",
        wave: "noise",
        length: 0.06,
        env: { attack: 0, decay: 0.08, sustain: 0, release: 0.02 },
        gain: -10,
        fx: [{ type: "bandpass", cutoff: 2500, q: 0.8 }],
      },
    ],
    master: { fx: [{ type: "crush", bits: 8, rate: 16000 }] },
  },

  "ui-click": {
    category: "ui",
    notes: "Tiny soft click for buttons and hovers.",
    layers: [
      {
        name: "tick",
        wave: "triangle",
        freq: [[0, 2200], [0.025, 1500]],
        length: 0.02,
        env: { attack: 0.001, decay: 0.03, sustain: 0, release: 0.01 },
      },
      {
        name: "air",
        wave: "noise",
        length: 0.006,
        env: { attack: 0, decay: 0.006, sustain: 0, release: 0.003 },
        gain: -14,
        fx: [{ type: "highpass", cutoff: 5000 }],
      },
    ],
  },

  "ui-confirm": {
    category: "ui",
    notes: "Two rising notes (a fourth up): positive, short.",
    layers: [
      {
        name: "notes",
        wave: "triangle",
        freq: [[0, "E6"], [0.06, "A6", "step"]],
        length: 0.16,
        env: { attack: 0.002, hold: 0.04, decay: 0.12, sustain: 0.2, release: 0.06 },
      },
      {
        name: "shine",
        wave: "sine",
        freq: [[0, "E7"], [0.06, "A7", "step"]],
        length: 0.12,
        env: { attack: 0.002, decay: 0.1, sustain: 0, release: 0.04 },
        gain: -14,
      },
    ],
  },

  "ui-cancel": {
    category: "ui",
    notes: "Two falling notes: back / cancel / close.",
    layers: [
      {
        name: "notes",
        wave: "triangle",
        freq: [[0, "A5"], [0.06, "E5", "step"]],
        length: 0.15,
        env: { attack: 0.002, hold: 0.03, decay: 0.12, sustain: 0.15, release: 0.05 },
      },
    ],
  },

  "ui-error": {
    category: "ui",
    notes: "Low double buzz: denied / not enough money.",
    layers: [
      {
        name: "buzz",
        wave: "square",
        freq: "E3",
        length: 0.07,
        env: { attack: 0.002, release: 0.02 },
        repeat: { times: 2, interval: 0.11 },
        fx: [{ type: "lowpass", cutoff: 2500 }],
      },
    ],
  },

  footstep: {
    category: "footstep",
    notes: "Soft dirt/grass step: short filtered noise crunch over a low tap.",
    variations: 5,
    layers: [
      {
        name: "crunch",
        wave: "noise",
        env: { attack: 0.003, decay: { rand: [0.035, 0.06] }, sustain: 0, release: 0.02 },
        fx: [{ type: "bandpass", cutoff: { rand: [1200, 2200] }, q: 0.9 }],
        gain: { rand: [-2, 0] },
      },
      {
        name: "tap",
        wave: "sine",
        freq: [[0, { rand: [110, 140] }], [0.05, 70]],
        length: 0.05,
        env: { attack: 0.002, decay: 0.05, sustain: 0, release: 0.02 },
        gain: { rand: [-12, -8] },
      },
    ],
  },

  "footstep-wood": {
    category: "footstep",
    notes:
      "Shoe on a wooden floor: dull heel through a soft sole, low-mid floor boom without ringing, sole scuff, a softer toe 80–130 ms later. Dry; room reverb belongs on the engine bus.",
    variations: 5,
    seed: 7,
    layers: [
      {
        name: "heel",
        wave: "noise",
        env: { attack: 0.002, decay: 0.022, sustain: 0, release: 0.01 },
        gain: 3,
        fx: [
          { type: "lowpass", cutoff: { rand: [1800, 2600] } },
          { type: "highpass", cutoff: 120 },
        ],
      },
      {
        name: "floor",
        wave: "noise",
        env: { attack: 0.002, decay: 0.05, sustain: 0, release: 0.015 },
        gain: 4,
        fx: [{ type: "bandpass", cutoff: { rand: [280, 450] }, q: { rand: [1.2, 1.8] } }],
      },
      {
        name: "thud",
        wave: "sine",
        freq: [[0, { rand: [120, 150] }], [0.04, 80]],
        length: 0.04,
        env: { attack: 0.002, decay: 0.05, sustain: 0, release: 0.015 },
        gain: -11,
      },
      {
        name: "scuff",
        wave: "pink",
        start: 0.004,
        length: 0.085,
        env: { attack: 0.015, decay: 0.09, sustain: 0, release: 0.025, curve: "lin" },
        gain: { rand: [-13, -9] },
        fx: [{ type: "bandpass", cutoff: { rand: [1500, 2800] }, q: 0.8 }],
      },
      {
        name: "toe",
        wave: "noise",
        start: { rand: [0.08, 0.13] },
        env: { attack: 0.002, decay: 0.018, sustain: 0, release: 0.01 },
        gain: { rand: [-10, -6] },
        fx: [
          { type: "lowpass", cutoff: { rand: [1200, 1800] } },
          { type: "highpass", cutoff: 150 },
        ],
      },
    ],
    master: { pitch: { rand: [-1, 1] }, fx: [{ type: "lowpass", cutoff: 6000 }] },
  },

  whoosh: {
    category: "movement",
    notes: "Swing / dash: band-passed noise sweeping up and down with a swell.",
    variations: 3,
    layers: [
      {
        name: "air",
        wave: "pink",
        length: 0.3,
        env: { attack: 0.12, decay: 0.18, sustain: 0, release: 0.05, curve: "lin" },
        fx: [{ type: "bandpass", cutoff: [[0, 400], [0.15, { rand: [2000, 2800] }, "smooth"], [0.35, 600, "smooth"]], q: 1.6 }],
      },
    ],
  },

  fire: {
    category: "ambience",
    notes: "Campfire loop: low roar and flickering hiss (wander), crackles and occasional pops (dust).",
    loop: true,
    layers: [
      {
        name: "roar",
        wave: "brown",
        length: 8,
        env: { attack: 0.2, release: 0.2 },
        gain: { wander: { range: [-18, -10], rate: 0.6 } },
        fx: [
          { type: "lowpass", cutoff: { wander: { range: [150, 450], rate: 0.8 } } },
          { type: "highpass", cutoff: 50 },
        ],
      },
      {
        name: "hiss",
        wave: "noise",
        length: 8,
        env: { attack: 0.2, release: 0.2 },
        gain: { wander: { range: [-26, -14], rate: 5 } },
        fx: [
          { type: "highpass", cutoff: 1500 },
          { type: "lowpass", cutoff: 7000 },
        ],
      },
      {
        name: "crackle",
        wave: "dust",
        freq: { wander: { range: [8, 30], rate: 0.5 } },
        length: 8,
        env: { attack: 0.01, release: 0.05 },
        gain: 2,
        fx: [{ type: "bandpass", cutoff: 3500, q: 1 }],
      },
      {
        name: "pops",
        wave: "dust",
        freq: 1.5,
        length: 8,
        env: { attack: 0.01, release: 0.05 },
        gain: 10,
        fx: [{ type: "bandpass", cutoff: 900, q: 2 }],
      },
    ],
  },

  rain: {
    category: "ambience",
    notes: "Steady rain loop: separate drops (dust), a few ringing drops on surfaces, a soft bed of hiss.",
    loop: true,
    layers: [
      {
        name: "drops",
        wave: "dust",
        freq: 220,
        length: 8,
        env: { attack: 0.2, release: 0.2 },
        fx: [
          { type: "highpass", cutoff: 2500 },
          { type: "lowpass", cutoff: 9000 },
        ],
      },
      {
        name: "plinks",
        wave: "dust",
        freq: 10,
        length: 8,
        env: { attack: 0.01, release: 0.05 },
        gain: 14,
        fx: [{ type: "bandpass", cutoff: { pick: [1800, 2600, 3400] }, q: 5 }],
      },
      {
        name: "bed",
        wave: "pink",
        length: 8,
        env: { attack: 0.2, release: 0.2 },
        gain: { wander: { range: [-16, -12], rate: 0.2 } },
        fx: [
          { type: "highpass", cutoff: 400 },
          { type: "lowpass", cutoff: 6000 },
        ],
      },
    ],
  },

  wind: {
    category: "ambience",
    notes: "Outdoor wind loop: gusts (gain wander) moving a band of pink noise, a faint whistle, a little low rumble.",
    loop: { crossfade: 1 },
    layers: [
      {
        name: "body",
        wave: "pink",
        length: 10,
        env: { attack: 0.5, release: 0.5 },
        gain: { wander: { range: [-24, 0], rate: 0.45 } },
        fx: [{ type: "bandpass", cutoff: { wander: { range: [250, 900], rate: 0.25 } }, q: 1.5 }],
      },
      {
        name: "whistle",
        wave: "pink",
        length: 10,
        env: { attack: 0.5, release: 0.5 },
        gain: { wander: { range: [-30, -8], rate: 0.4 } },
        fx: [{ type: "bandpass", cutoff: { wander: { range: [700, 1600], rate: 0.3 } }, q: 10 }],
      },
      {
        name: "low",
        wave: "brown",
        length: 10,
        env: { attack: 0.5, release: 0.5 },
        gain: { wander: { range: [-40, -28], rate: 0.3 } },
        fx: [
          { type: "lowpass", cutoff: 250 },
          { type: "highpass", cutoff: 40 },
        ],
      },
    ],
  },

  magic: {
    category: "magic",
    notes: "Sparkle: bell-like FM arpeggio climbing fast, with echo and room.",
    layers: [
      {
        name: "bells",
        wave: "sine",
        freq: "C5",
        arp: { steps: [0, 7, 12, 16, 19, 24], rate: 26, loop: false },
        fm: { ratio: 3.5, index: [[0, 2.5], [0.5, 0.3]] },
        length: 0.35,
        env: { attack: 0.002, decay: 0.3, sustain: 0.3, release: 0.25 },
        tremolo: { rate: 14, depth: 0.3 },
      },
    ],
    master: {
      fx: [
        { type: "delay", time: 0.09, feedback: 0.35, mix: 0.25, tone: 5000 },
        { type: "reverb", size: 0.7, damp: 0.4, mix: 0.25 },
        { type: "lowpass", cutoff: 7000 },
      ],
    },
  },

  alarm: {
    category: "alert",
    notes: "Two-tone warning siren.",
    layers: [
      {
        name: "siren",
        wave: "square",
        freq: "A5",
        arp: { steps: [0, -5], rate: 7 },
        length: 0.85,
        env: { attack: 0.005, release: 0.05 },
        fx: [{ type: "lowpass", cutoff: 4000 }],
      },
    ],
  },

  "voice-chirpy": {
    category: "voice",
    notes: "Dialogue blips for a small, cheerful character: bright buzzy syllables with random vowels and a tiny consonant tick.",
    variations: 8,
    voice: { rate: 18, variance: 1.5 },
    layers: [
      {
        name: "voice",
        wave: "saw",
        freq: "C5",
        pitch: { rand: [-1, 1] },
        env: { attack: 0.004, decay: 0.07, sustain: 0, release: 0.02 },
        fx: [{ type: "formant", vowel: { rand: [0, 4] }, shift: 6, q: 1.5 }],
      },
      {
        name: "tick",
        wave: "noise",
        env: { attack: 0, decay: 0.008, sustain: 0, release: 0.004 },
        gain: -16,
        fx: [{ type: "bandpass", cutoff: 3500, q: 1 }],
      },
    ],
  },

  "voice-gruff": {
    category: "voice",
    notes: "Dialogue blips for a big, slow character: low growly syllables with a dark throat.",
    variations: 6,
    voice: { rate: 11, variance: 1 },
    layers: [
      {
        name: "voice",
        wave: "saw",
        freq: "A2",
        pitch: { rand: [-1, 1] },
        env: { attack: 0.006, decay: 0.12, sustain: 0, release: 0.03 },
        fx: [
          { type: "formant", vowel: { rand: [0, 4] }, shift: -5, q: 1.2 },
          { type: "drive", amount: 0.3 },
          { type: "lowpass", cutoff: 3000 },
        ],
      },
    ],
  },

  "voice-robot": {
    category: "voice",
    notes: "Dialogue blips for a robot or terminal: crushed pulse syllables, wide pitch steps.",
    variations: 6,
    voice: { rate: 16, variance: 2 },
    layers: [
      {
        name: "voice",
        wave: "pulse",
        duty: 0.3,
        freq: "A3",
        pitch: { pick: [0, 3, 5, 7] },
        env: { attack: 0.002, decay: 0.06, sustain: 0, release: 0.01 },
        fx: [
          { type: "formant", vowel: { rand: [0, 4] }, q: 2 },
          { type: "crush", bits: 6, rate: 8000 },
        ],
      },
    ],
  },

  "voice-beep": {
    category: "voice",
    notes: "Classic text beep: one short square blip per letter, barely changing pitch.",
    variations: 4,
    voice: { rate: 20, variance: 0.5 },
    layers: [
      {
        name: "beep",
        wave: "square",
        freq: "E5",
        pitch: { rand: [-1.5, 1.5] },
        env: { attack: 0.001, decay: { rand: [0.028, 0.045] }, sustain: 0, release: 0.01 },
        fx: [{ type: "lowpass", cutoff: 5000 }],
      },
    ],
  },
};

export const PRESET_NAMES = Object.keys(PRESETS);
