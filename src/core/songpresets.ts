/** Demo songs: starting points Claude can create and then rewrite, one per common game mood. */
import type { SongSpec } from "./song.ts";

export const SONG_PRESETS: Record<string, SongSpec> = {
  "chip-adventure": {
    notes: "Upbeat 8-bit overworld loop: I–vi–IV–V in C major, pulse lead (with a glide), fast chord arpeggios, triangle bass, noise drums.",
    tempo: 140,
    key: "C major",
    instruments: {
      lead: { preset: "chip-lead" },
      arp: { preset: "chip-arp", pan: 0.3 },
      bass: { preset: "chip-bass" },
      drums: { preset: "chip-kit" },
    },
    patterns: {
      A: {
        lead: [
          "E5 - G5 - C6 - - - B5 - G5 - E5 - - -",
          "A5 - - - G5 - E5 - C5 - - - E5 - - -",
          "F5 - A5 - C6 - A5 - G5 - F5 - E5 - D5 -",
          "D5 - - - B4 - D5 - ~G5 - - - - - . .",
        ],
        arp: [
          ". . . . C5,E5,G5 - - - . . . . C5,E5,G5 - - -",
          ". . . . A4,C5,E5 - - - . . . . A4,C5,E5 - - -",
          ". . . . F4,A4,C5 - - - . . . . F4,A4,C5 - - -",
          ". . . . G4,B4,D5 - - - . . . . G4,B4,D5 - - -",
        ],
        bass: [
          "C3 - . C3 G2 - . G2 C3 - . C3 G2 - C3 -",
          "A2 - . A2 E2 - . E2 A2 - . A2 E2 - A2 -",
          "F2 - . F2 C3 - . C3 F2 - . F2 C3 - F2 -",
          "G2 - . G2 D3 - . D3 G2 - . G2 D3 - B2 -",
        ],
        drums: [
          "k . h . s . h . k . k . s . h h",
          "k . h . s . h . k . k . s . h h",
          "k . h . s . h . k . k . s . h h",
          "k . h . s . h . k . s s s! . s s",
        ],
      },
    },
    sequence: ["A", "A"],
  },

  village: {
    notes: "Calm village / menu loop in F major: I–vi–IV–V with electric-piano chords, a plucked melody, soft percussion.",
    tempo: 92,
    key: "F major",
    instruments: {
      keys: { preset: "fm-epiano", gain: -4, pan: -0.25 },
      melody: { preset: "pluck", pan: 0.15, fx: [{ type: "delay", time: 0.49, feedback: 0.25, mix: 0.18, pingpong: true }] },
      bass: { preset: "sub-bass", gain: -2 },
      perc: { preset: "synth-kit", gain: 2, pan: 0.3 },
    },
    patterns: {
      A: {
        keys: [
          "F4+A4+C5 - - - - - - - F4+A4+C5 - - - - - - -",
          "D4+F4+A4 - - - - - - - D4+F4+A4 - - - - - - -",
          "D4+F4+Bb4 - - - - - - - D4+F4+Bb4 - - - - - - -",
          "C4+E4+G4 - - - - - - - E4+G4+C5 - - - - - - -",
        ],
        melody: [
          "C5 - - - A4 - C5 - F5 - - - E5 - C5 -",
          "D5 - - - - - . . A4 - D5 - F5 - E5 -",
          "D5 - - - Bb4 - - - F4 - - - Bb4 - D5 -",
          "C5 - - - - - - - E5 - G5 - E5 - C5 -",
        ],
        bass: ["F2 - - - - - - - C3 - - - - - - -", "D2 - - - - - - - A2 - - - - - - -", "Bb1 - - - - - - - F2 - - - - - - -", "C2 - - - - - - - G2 - - - - - - -"],
        perc: ["k? . h? . . . h? . k? . h? . . . h? .", "k? . h? . . . h? . k? . h? . . . h? .", "k? . h? . . . h? . k? . h? . . . h? .", "k? . h? . . . h? . k? . h? . h? . h? h?"],
      },
      B: {
        keys: [
          "F4+A4+C5 - - - - - - - F4+A4+C5 - - - - - - -",
          "D4+F4+A4 - - - - - - - D4+F4+A4 - - - - - - -",
          "D4+F4+Bb4 - - - - - - - D4+F4+Bb4 - - - - - - -",
          "C4+E4+G4 - - - - - - - E4+G4+C5 - - - - - - -",
        ],
        melody: [
          "F5 - - - E5 - F5 - A5 - - - G5 - F5 -",
          "D5 - - - F5 - A5 - G5 - - - F5 - E5 -",
          "D5 - - - F5 - Bb5 - A5 - G5 - F5 - D5 -",
          "E5 - - - - - G5 - C5 - - - - - . .",
        ],
        bass: ["F2 - - - - - - - C3 - - - - - - -", "D2 - - - - - - - A2 - - - - - - -", "Bb1 - - - - - - - F2 - - - - - - -", "C2 - - - - - - - G2 - - - - - - -"],
        perc: ["k? . h? . . . h? . k? . h? . . . h? .", "k? . h? . . . h? . k? . h? . . . h? .", "k? . h? . . . h? . k? . h? . . . h? .", "k? . h? . . . h? . k? . h? . h? . h? h?"],
      },
    },
    sequence: ["A", "B", "A", "B"],
  },

  dungeon: {
    notes: "Dark dungeon loop in A harmonic minor: i–VI–iv–V (Am F Dm E) with a slow pad, a sparse bell melody and a heartbeat kick.",
    tempo: 84,
    key: "A harmonic-minor",
    instruments: {
      pad: { preset: "soft-pad", pan: -0.2 },
      bell: { preset: "fm-bell", pan: 0.3, fx: [{ type: "reverb", size: 0.8, damp: 0.4, mix: 0.35 }] },
      bass: { preset: "sub-bass", gain: -3 },
      drums: { preset: "synth-kit", gain: -1 },
    },
    patterns: {
      A: {
        pad: ["A3+C4+E4 - - - - - - - - - - - - - - -", "F3+A3+C4 - - - - - - - - - - - - - - -", "D3+F3+A3 - - - - - - - - - - - - - - -", "E3+G#3+B3 - - - - - - - - - - - - - - -"],
        bell: ["E5 - - - . . . . C5 - - - B4 - . .", "A4 - - - - - - - . . . . C5 - D5 -", "F5 - - - E5 - - - D5 - - - . . . .", "E5 - - - - - - - G#4 - - - B4 - D5 -"],
        bass: ["A2 - - - - - - - A2 - - - - - - -", "F2 - - - - - - - F2 - - - - - - -", "D2 - - - - - - - D2 - - - - - - -", "E2 - - - - - - - E2 - - - - - - -"],
        drums: ["k . . k? . . . . k . . k? . . . .", "k . . k? . . . . k . . k? . . . .", "k . . k? . . . . k . . k? . . . .", "k . . k? . . . . k . . k? . h? h? h?"],
      },
      B: {
        pad: ["A3+C4+E4 - - - - - - - - - - - - - - -", "F3+A3+C4 - - - - - - - - - - - - - - -", "D3+F3+A3 - - - - - - - - - - - - - - -", "E3+G#3+B3 - - - - - - - - - - - - - - -"],
        bell: ["A5 - - - - - - - E5 - - - C5 - - -", "C5 - - - - - - - A4 - - - F4 - - -", "D5 - - - F5 - - - A5 - - - F5 - - -", "E5 - - - - - - - - - - - . . . ."],
        bass: ["A2 - - - - - - - A2 - - - - - - -", "F2 - - - - - - - F2 - - - - - - -", "D2 - - - - - - - D2 - - - - - - -", "E2 - - - - - - - E2 - - - - - - -"],
        drums: ["k . . k? . . . . k . . k? . . . .", "k . . k? . . . . k . . k? . . . .", "k . . k? . . . . k . . k? . . . .", "c? . . k? . . . . k . . k? . h? h? h?"],
      },
    },
    sequence: ["A", "B", "A", "B"],
  },

  victory: {
    notes: "Victory jingle (no loop): a rising C major fanfare that lands on the tonic.",
    tempo: 132,
    key: "C major",
    loop: false,
    instruments: {
      lead: { preset: "chip-lead" },
      harmony: { preset: "chip-square", gain: -6, pan: -0.35 },
      bass: { preset: "chip-bass" },
      drums: { preset: "chip-kit" },
    },
    patterns: {
      A: {
        lead: ["C5 . E5 . G5 . C6 - - - G5 - C6 - - -", "D6 - - - B5 - - - C6 - - - - - - -"],
        harmony: ["E4 . G4 . C5 . E5 - - - D5 - E5 - - -", "F5 - - - D5 - - - E5 - - - - - - -"],
        bass: ["C3 - - - - - - - E2 - - - G2 - - -", "G2 - - - G2 - - - C3 - - - - - - -"],
        drums: ["k . . . s . . . k . k . s . s s", "k . . . s . . . c! . . . . . . ."],
      },
    },
    sequence: ["A"],
  },
};

SONG_PRESETS.lullaby = {
  notes: "Music-box lullaby in 3/4 (F major): music box melody, harp arpeggios, a soft string pad; humanized so it sounds played.",
  tempo: 84,
  beats: 3,
  key: "F major",
  humanize: { time: 8, velocity: 2 },
  instruments: {
    box: { preset: "music-box", pan: 0.15, fx: [{ type: "reverb", size: 0.6, mix: 0.25 }] },
    harp: { preset: "harp", pan: -0.2, gain: 6 },
    pad: { preset: "strings", gain: -13 },
  },
  patterns: {
    A: {
      box: [
        "A5 - - - C6 - - - F5 - - -",
        "G5 - - - E5 - - - C5 - - -",
        "F5 - - - A5 - - - D6 - - -",
        "C6 - - - Bb5 - - - A5 - G5 -",
        "A5 - - - C6 - - - F6 - - -",
        "E6 - - - D6 - - - C6 - - -",
        "D6 - - - C6 - - - Bb5 - A5 -",
        "G5 - - - - - - - . . . .",
      ],
      harp: [
        "F3 - C4 - A4 - C5 - A4 - C4 -",
        "E3 - C4 - G4 - C5 - G4 - C4 -",
        "D3 - A3 - F4 - A4 - F4 - A3 -",
        "Bb2 - F3 - D4 - F4 - D4 - F3 -",
        "F3 - C4 - A4 - C5 - A4 - C4 -",
        "C3 - G3 - E4 - G4 - E4 - G3 -",
        "Bb2 - F3 - D4 - F4 - D4 - F3 -",
        "C3 - G3 - E4 - G4 - Bb4 - G4 -",
      ],
      pad: [
        "F3+A3+C4 - - - - - - - - - - -",
        "E3+G3+C4 - - - - - - - - - - -",
        "D3+F3+A3 - - - - - - - - - - -",
        "Bb2+D3+F3 - - - - - - - - - - -",
        "F3+A3+C4 - - - - - - - - - - -",
        "C3+E3+G3 - - - - - - - - - - -",
        "Bb2+D3+F3 - - - - - - - - - - -",
        "C3+E3+G3+Bb3 - - - - - - - - - - -",
      ],
    },
  },
  sequence: ["A", "A"],
};

// Adaptive music: the chip-adventure overworld as "main", with stems for three intensity levels and a
// battle clip in the relative minor, entered through a one-bar snare roll.
SONG_PRESETS["adaptive-overworld"] = {
  ...structuredClone(SONG_PRESETS["chip-adventure"]),
  notes:
    "Adaptive 8-bit overworld: stems base (bass, arpeggios), drums and lead for three intensity levels; a battle clip in A minor (i–VI–III–VII) entered through a snare-roll fill. Export as godot-adaptive.",
  patterns: {
    A: structuredClone(SONG_PRESETS["chip-adventure"].patterns.A),
    battle: {
      lead: ["A5 - - - E6 - - - D6 - C6 - B5 - C6 -", "A5 - - - F5 - - - A5 - C6 - F6 - E6 -", "E6 - - - C6 - - - G5 - C6 - E6 - G6 -", "F6 - E6 - D6 - B5 - G5 - - - B5 - D6 -"],
      arp: [
        "A4,C5,E5 - - - A4,C5,E5 - - - A4,C5,E5 - - - A4,C5,E5 - - -",
        "F4,A4,C5 - - - F4,A4,C5 - - - F4,A4,C5 - - - F4,A4,C5 - - -",
        "C5,E5,G5 - - - C5,E5,G5 - - - C5,E5,G5 - - - C5,E5,G5 - - -",
        "G4,B4,D5 - - - G4,B4,D5 - - - G4,B4,D5 - - - G4,B4,D5 - - -",
      ],
      bass: ["A2 - A3 - A2 - A3 - A2 - A3 - A2 - A3 -", "F2 - F3 - F2 - F3 - F2 - F3 - F2 - F3 -", "C3 - C4 - C3 - C4 - C3 - C4 - C3 - C4 -", "G2 - G3 - G2 - G3 - G2 - B2 - D3 - G2 -"],
      drums: ["k+c h h h s h h h k h k h s h h h", "k h h h s h h h k h k h s h h h", "k h h h s h h h k h k h s h h h", "k h h h s h h h s s s s s! s! s! s!"],
    },
    fill: {
      lead: ["B4 - - - C5 - - - D5 - - - E5 - - -"],
      bass: ["E2 E2 E2 E2 E2 E2 E2 E2 E3 E3 E3 E3 E3 E3 E3 E3"],
      drums: ["k+s . s . k+s . s . k+s s s s s! s! s! s!"],
    },
  },
  stems: { base: ["bass", "arp"], drums: ["drums"], lead: ["lead"] },
  intensity: { calm: ["base"], explore: ["base", "drums"], full: ["base", "drums", "lead"] },
  clips: { battle: { sequence: ["battle", "battle"] }, fill: { sequence: ["fill"], loop: false, next: "battle" } },
  transitions: [
    { to: "battle", via: "fill" },
    { from: "battle", to: "main", fade: "out", beats: 2 },
  ],
};

export const SONG_PRESET_NAMES = Object.keys(SONG_PRESETS);
