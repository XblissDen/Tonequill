# Tonequill

[![CI](https://github.com/XblissDen/Tonequill/actions/workflows/ci.yml/badge.svg)](https://github.com/XblissDen/Tonequill/actions/workflows/ci.yml)

A local, open-source sound-effects and music studio that **Claude Code designs and composes in**. It is the audio sibling of [Dotquill](https://github.com/XblissDen/Dotquill).

Claude gets synthesis tools over [MCP](https://modelcontextprotocol.io): oscillators, noise, envelopes, pitch sweeps, arpeggios, FM, filters, drive, bitcrush, delay and reverb, layered into one sound with random variations, and songs written as tracker-style patterns for those instruments. You listen in a live browser player and export game-ready files. No audio model, no GPU, no cloud: every sound and song is a small JSON file that Claude writes, and a deterministic synth renders.

![The Tonequill player with the dungeon demo song: piano roll and mix waveform, tempo, key, loop and loudness, instruments with mute and solo, the audit, and the chords of every bar](docs/player.png)

## Claude can't hear. How does this work?

Claude can't hear the sounds it makes, so Tonequill gives it three substitutes, and you are the fourth:

1. **Symbols.** Notes, intervals, envelope times and sweeps are things Claude reasons about well: "a coin is B5 then E6 after 70 ms" is a precise statement.
2. **Measurements.** Every create or edit returns the length, loudness, envelope times, the pitch path (`B5 → E6`), the band balance and any problems. Claude checks these against what it meant to make.
3. **Pictures.** `render_preview` shows the waveform, the level in dB and a log-frequency spectrogram on one time axis, plus one lane per layer and a side-by-side view of all variations. For songs it shows a piano roll, and the text names the chord of every bar (`Am (i) · F (VI) · Dm (iv) · E (V)`).
4. **Your ears.** The `play` tool plays the sound in your browser. Tell Claude "more punch" or "less harsh", and the guide tells it what those words mean in parameters.

![Preview as Claude sees it: an explosion with waveform, dB level, spectrogram and one lane per layer (crack, thump, rumble)](docs/preview.png)

## What it makes

Layers can also be **recordings**: `import_sample` copies WAV files or a whole sample pack into `samples/`, and a layer plays one (`{"sample": "steps/wood-01"}`), a different take per variation (`{"pick": [...]}`), a slice, reversed or looped, transposed by `pitch`, through the same envelopes, effects and level stage as synthesized layers.

**Voices.** A formant filter makes buzzy sources say vowels, and a voice (category `voice`) turns a line of dialogue into blips, one syllable per letter, with intonation for questions and exclamations: hear it with `play {text}`, and export `godot-voice` for a ready `say("Hello!")` in Godot.

The built-in presets are starting points that Claude then shapes: coin, powerup, jump, laser, explosion, hit, hurt, footsteps (dirt/grass and wooden floor), whoosh, magic, alarm, a UI set (click, confirm, cancel, error), seamless ambience loops (fire, rain, wind) and four dialogue voices (chirpy, gruff, robot, beep).

Sounds that repeat get **variations**. Put `{"rand": [min, max]}` or `{"pick": [...]}` on any value, set `"variations": 5`, and every variation rolls its own values. Rolls are stable, so editing one value does not reshuffle the rest.

![Five footstep variations on the same time and color scale](docs/variations.png)

### Music

Songs are tracker-style: instruments (built-in chip, synth and keys presets, your own sfx layers, or sound effects from the workspace: `{"sound": "drums/kick"}`, linked live, so editing the sound changes every song that uses it), patterns written as rows of steps (`"A4 - - - C5 - E5 -"`, chords as `"C4+E4+G4"`, fast chip arpeggios as `"C4,E4,G4"`, glides as `"~E4"`, drums as `"k . h . s . h ."`), and a sequence. A pattern can also be a variation of another (`{"from": "A", "degrees": 1}`: the same tune a step higher in the key; or transposed, cut to some bars, with parts dropped or single bars rewritten), so A' and answer phrases do not need copying. A key works like Dotquill's palette lock: notes outside it are flagged with their bar and step. Songs are stereo (pan per instrument, wide reverb, ping-pong echoes; or mono on request), loop seamlessly with an optional intro that plays once, and export as WAV with loop points or as MIDI. Instruments range from chip voices and synths to physically modelled plucked strings (guitar, harp, pizzicato), marimba, a music box and a string section, and parts can be humanized (small timing and level changes per note). Demos: an 8-bit overworld theme, a calm village, a dark dungeon, a victory jingle, a music-box lullaby and an adaptive overworld.

**Adaptive music.** A song can be split into stems (base, drums, lead) with intensity levels that fade them in and out, and can hold more clips of the same piece (explore, battle, a drum fill) with transition rules: switch at the next bar or beat, from the start or the same position, with a fade or through a fill. The player previews it the way the game will play it, and `godot-adaptive` exports it for Godot 4.3+ as an `AudioStreamSynchronized` or `AudioStreamInteractive` with a small player script.

![Piano roll as Claude sees it: the dungeon demo with pad chords, a bell melody, bass, drum lanes, sections, the loop start and the mix waveform](docs/song.png)

## Why Tonequill

- **No DAW or sample library required.** Claude synthesizes everything itself. There is nothing to install, license or keep open.
- **Live player.** Every change shows up in the browser right away. The player follows the sound Claude is working on, plays variations one by one, at random with pitch jitter (like a game would), or in a row (the footstep test), and mutes or solos layers. **A/B** compares the current version with any earlier one: both play in sync and the B key switches at the same moment; the panel lists what changed, and an earlier version can be restored.
- **Loudness that balances a set.** Each sound is scaled to a loudness target for its category (UI quieter, explosions louder), with a peak ceiling. A whole set made this way sits together without hand-mixing.
- **Claude checks its own work.** `audit` catches clipping, a missed loudness target, silence at the start (lag in game), clicks, sub-bass that phones can't play, harshness, inaudible layers, and variations that are too alike.
- **Plain-text files that work with git.** Each sound is a readable `*.sfx.json`. History with undo.
- **No build step.** Node 22.18+ runs the TypeScript sources directly: clone, `npm install`, done.

## Features

- **Sources**: sine, triangle, saw, square, pulse (with duty), white/pink/brown noise, chip noise (sample-and-hold), metallic 1-bit noise, and dust (random crackles: fire, rain, gravel, snow). Band-limited oscillators (PolyBLEP).
- **Shaping**: ADSR envelopes with hold, breakpoints on any parameter (`lin`, `exp`, `step`, `smooth`), smooth random `wander` on any parameter (gusts, flicker, drift), pitch in Hz or note names, vibrato, tremolo, arpeggios, FM, unison detune, repeats that can speed up or slow down (stutters, a bouncing ball).
- **Effects** per layer and on the master: lowpass/highpass/bandpass/notch with resonance and sweeps, peak and shelf EQ, drive, bitcrush, comb (tubes, metal, flanger, jets), delay, reverb.
- **Level**: loudness normalization per category, peak ceiling, optional lookahead limiter, DC blocking, automatic tail trimming.
- **Loops**: `"loop": true` renders a seamless loop (crossfaded across the loop point) for ambience and machines; WAVs carry loop points that Godot picks up on import.
- **Analysis**: loudness, peak, envelope times, pitch path, band balance, a per-segment timeline, previews. `analyze_wav` measures any WAV, so Claude can study a reference sound you like.
- **Exports**: mono WAV (16 or 24-bit; 22.05, 32, 44.1 or 48 kHz), one file per variation, and Godot `AudioStreamRandomizer` resources.
- **Editing in the player**: edit the JSON, save (validated), undo.

## Requirements

Node.js **22.18+**.

```sh
git clone https://github.com/XblissDen/Tonequill.git tonequill
cd tonequill
npm install
```

## Connect to Claude Code

**Inside this repo:** `.mcp.json` is already here. Start `claude` in this folder and approve the `tonequill` server.

**In your game project (recommended):** register it once for all projects:

```sh
claude mcp add tonequill --scope user -- node /absolute/path/to/tonequill/src/mcp/server.ts
```

Sounds are then stored in `<your project>/tonequill-audio/`. To use a different folder, add `-e TONEQUILL_DIR=/path/to/folder` (before `--`).

Other MCP clients (Claude Desktop, Cursor, …) work the same way: command `node`, args `["/absolute/path/to/tonequill/src/mcp/server.ts"]`.

## Use it

Just ask, for example:

- "Make a retro coin pickup sound."
- "Five footstep variations on wooden floor, soft."
- "A laser for a small spaceship and a heavier one for the boss."
- "A UI set: hover, click, confirm, cancel, error. Soft and short, same family."
- "Here's a reference I like: C:/refs/hit.wav. Make our punch closer to it."
- "Export the footsteps for Godot into `C:/Games/my-game/sfx`."

The player starts automatically on the first tool call at <http://127.0.0.1:7430/> (the next free port if 7430 is busy). Browsers allow sound only after a click, so click the page once. With **Follow Claude** on, the player switches to the sound Claude is working on and plays what Claude sends with `play`.

Without Claude running:

```sh
npm run player -- --dir /path/to/tonequill-audio --open
```

Player keys: `space` play, `1`–`9` variation, `r` random (with pitch jitter), `s` sequence, `b` switch A/B, `a` adaptive playback, `esc` stop. Click the waveform to play from that point. `Ctrl+S` saves in the JSON editor.

## Tools

| Tool | What it does |
|---|---|
| `guide` | Workflow, file format, synthesis, recipes (retro, percussion, everyday, ambience), levels, variations, music, Godot. |
| `list_sounds` | Sounds and songs in the workspace. |
| `create_sfx` | New sound from a preset or a full spec; returns its measurements. |
| `get_sfx` | The spec as JSON. |
| `edit_sfx` | Replace the spec, add/remove/move/duplicate/rename layers, or set values by path (`layers.body.freq`, `master.fx.0.mix`). Invalid results are rejected. |
| `create_song` | New song from a demo or a full spec; returns the chords by bar, part ranges, notes outside the key and the level. |
| `get_song` | The song spec as JSON, one string per bar. |
| `edit_song` | Replace the song or set paths (`patterns.A.lead.2` = bar 3 of that line, `sequence`, `tempo`). Miscounted bars are rejected with the bar number. |
| `render_preview` | Sounds: waveform, dB level, spectrogram and timeline; `layers` lanes, `variations` grid, `from`/`to` zoom. Songs: piano roll and mix, `fromBar`/`toBar`, `clip`. |
| `audit` | Problems across all variations. |
| `play` | Plays a sound in the player: one variation, `random` or `sequence`; adaptive songs at a `clip` and `intensity`; `compare` loads the previous version as B. |
| `export` | `wav` or `godot-randomizer`; sample rate, bit depth, subset of variations, random pitch/volume. Songs: `wav` (loop points), `midi` or `godot-adaptive`. |
| `manage_sound` | Duplicate, rename, delete (to trash), undo, notes. |
| `import_sample` | Copies a WAV or a folder of them into `samples/` and reports length, level, leading silence and pitch. |
| `analyze_wav` | Measures and previews any WAV file. |
| `open_player` | Opens the player in the browser. |

## The format

```json
{
  "tonequill": 1,
  "kind": "sfx",
  "category": "pickup",
  "notes": "Classic two-note coin: a square wave jumping from B5 to E6.",
  "layers": [
    {
      "name": "body",
      "wave": "square",
      "freq": [[0, "B5"], [0.07, "E6", "step"]],
      "length": 0.32,
      "env": {"attack": 0.001, "hold": 0.06, "decay": 0.26, "sustain": 0, "release": 0.04}
    }
  ]
}
```

Times are in seconds, frequencies in Hz or note names, gains in dB. Any value can be a constant, breakpoints `[[t, v], [t, v, curve], …]`, a random range per variation, or a smooth random `wander`. `guide` topic `format` has the full reference.

A song (`*.song.json`, guide topic `music`):

```json
{
  "tonequill": 1,
  "kind": "song",
  "tempo": 140,
  "key": "C major",
  "instruments": { "lead": {"preset": "chip-lead"}, "bass": {"preset": "chip-bass"}, "drums": {"preset": "chip-kit"} },
  "patterns": {
    "A": {
      "lead": ["E5 - G5 - C6 - - - B5 - G5 - E5 - - -", "A5 - - - G5 - E5 - C5 - - - E5 - - -"],
      "bass": ["C3 - . C3 G2 - . G2 C3 - . C3 G2 - C3 -", "A2 - . A2 E2 - . E2 A2 - . A2 E2 - A2 -"],
      "drums": ["k . h . s . h . k . k . s . h h", "k . h . s . h . k . s s s! . s s"]
    }
  },
  "sequence": ["A", "A"],
  "loop": 0
}
```

## Godot

`godot-randomizer` writes the WAV variations and `<name>.tres`, an `AudioStreamRandomizer`. Set it as the **Stream** of an `AudioStreamPlayer` (or `2D`/`3D`) and call `play()`: every play picks a variation, without repeating the last one, with optional random pitch and volume on top.

- Export into a folder inside the Godot project (`outDir: "C:/Games/my-game/sfx"`) and paths are written as `res://…`. Outside a project the `.tres` refers to the WAVs by relative path, so keep them together.
- Sounds are mono, so positional players can place them in 2D/3D.
- Re-exporting keeps the `.tres` uid, so scenes that use it stay linked.
- Loops (fire, rain, wind…) export with loop points in the WAV; Godot's default import (Loop Mode "Detect From WAV") loops them.
- Songs export the same way, with the loop starting after the intro: put the WAV on an `AudioStreamPlayer` (bus "Music") and it plays the intro once, then loops.

### Adaptive music

`godot-adaptive` writes a WAV per clip and stem, `<name>.tres` and `tonequill_music.gd`. Put the `.tres` on an `AudioStreamPlayer` (bus "Music"), attach the script, and drive it from the game:

```gdscript
$Music.set_intensity("combat")   # fades stems in and out (fade_time 1.5 s)
$Music.switch_to("battle")       # waits for the next bar, plays the fill, then the battle loop
```

Songs with stems only become an `AudioStreamSynchronized`; songs with clips become an `AudioStreamInteractive` whose transitions come from the song. WAV files carry no tempo, so each clip is wrapped in `tonequill_clip.gd`, which gives Godot the BPM and bar length; that is what lets a switch wait for the bar line. Checked with Godot 4.7: switches land on the bar, fills play in between, intensity fades the stems.

Other engines: export `wav` and pick a random file on each play.

## Files

```
tonequill-audio/            workspace (TONEQUILL_DIR)
  coin.sfx.json             one sound; folders allowed: ui/click.sfx.json
  theme.song.json           one song
  samples/                  recorded WAVs that layers play (import_sample copies them here)
  exports/                  default export folder
  .tonequill/               history (undo), trash, player focus; git-ignored automatically
```

## Configuration

| Variable | Default | |
|---|---|---|
| `TONEQUILL_DIR` | `./tonequill-audio` | Workspace folder (also `--dir`). |
| `TONEQUILL_PORT` | `7430` | First player port to try. |
| `TONEQUILL_NO_PLAYER` | | `1` disables the player. |

## Development

```sh
npm run typecheck   # tsc --noEmit
npm test            # unit tests (node:test)
npm run smoke       # drives the real MCP server through an MCP client; writes previews
npm run docs        # renders the README images in docs/
```

Roadmap ideas: OGG export, adaptive music (intensity layers and transitions as Godot `AudioStreamInteractive`/`AudioStreamSynchronized`), sharing palettes of instruments across a sound set.

## Credits

The guide's recipes stand on well-known work, retold in our own words with our own example specs:

- [sfxr](http://www.drpetter.se/project_sfxr.html) by DrPetter (MIT) and its port [jsfxr](https://github.com/chr15m/jsfxr) (public domain): the seven classic 8-bit generators and the formulas for porting sfxr presets (guide topic `retro`).
- Gordon Reid, [Synth Secrets](https://www.soundonsound.com/series/synth-secrets-sound-sound) (Sound On Sound): drums, cymbals, cowbells and bells (topic `percussion`).
- John Chowning, "The Synthesis of Complex Audio Spectra by Means of Frequency Modulation" (JAES, 1973): FM bell, wood drum and brass (topic `percussion`).
- Andy Farnell, *Designing Sound* (MIT Press, 2010): models of everyday and machine sounds (topic `everyday`) and the heel–roll–toe structure of footsteps.

## License

The code is [MIT](LICENSE). The sounds you make with Tonequill are yours.
