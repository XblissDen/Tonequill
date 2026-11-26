/** Sound-design guidance served to the model through the `guide` tool. */
export const GUIDE: Record<string, string> = {
  workflow: `# Tonequill workflow (read before designing)
You design sound effects as data: synth layers and effects in a *.sfx.json. You cannot hear them. You judge them by the numbers every call returns and by render_preview images; the user listens in the player and has the final word.

Loop for every sound:
1. Brief: what triggers it, how often it repeats, the game's style (chiptune, cartoony, soft, gritty), and its category (sets the loudness target).
2. Start from a preset (create_sfx preset: ...) close to the goal, or write layers. Think in three parts:
   transient (first 2–30 ms: click, crack, pluck: it sells impact and makes the sound feel instant),
   body (the tone or texture that says what the thing is),
   tail (decay, echo, room: it says how big the space or object is).
3. Read the summary that create/edit return: length, loudness, envelope times, pitch path, band balance, warnings. Check it against your intent: a jump should rise (Pitch: G3 → C5), a hit should be loudest in the first 10 ms, a UI click should be under 60 ms.
4. render_preview with layers:true to see each layer's share; zoom with from/to on the attack. Fix what does not match.
5. Repeated sounds (footsteps, hits, shots, jumps): variations 3–6 with rand ranges; render_preview variations:true to compare.
6. audit, fix warnings. Then play (cues the user's player) and ask how it sounds.
7. Translate feedback: "more punch" = faster attack, louder/shorter transient, a little drive; "softer" = slower attack, lowpass, less drive; "less harsh" = lowpass or peak cut at 2–5 kHz; "bigger/heavier" = lower body, longer tail, reverb; "more retro" = square/pulse/chipnoise, crush; "cheaper/thinner" = remove low layers, highpass; "sounds like knocking / a drum" = something rings: lower filter q (≤ 2), drop pitched layers, lowpass the transient.
8. export: "wav" or "godot-randomizer" (WAV variations + an AudioStreamRandomizer .tres).

Tool tips:
- Layers have names; edit_sfx set paths use them: "layers.body.freq", "layers.click.env.decay", "master.fx.0.mix". Value null deletes a key.
- Small change → edit_sfx set. Big rework → edit_sfx spec (full replace). Add/remove layers → edit_sfx layers.
- Pass preview:true to create_sfx/edit_sfx to get the image in the same call when the shape matters.
- Keep notes current (what the sound is for, what the user asked for).
- The user can edit the JSON in the player too; get_sfx before editing after they say they changed something.`,

  format: `# The .sfx.json format
{ "category": "pickup", "notes": "…", "variations": 3, "seed": 1,
  "layers": [ { "name": "body", "wave": "square", "freq": [[0, "B5"], [0.07, "E6", "step"]],
                "length": 0.32, "env": {"attack": 0.001, "hold": 0.06, "decay": 0.26, "sustain": 0, "release": 0.04} } ],
  "master": { "fx": [{"type": "delay", "time": 0.1, "mix": 0.2}], "level": {"mode": "loudness"} } }

Units: seconds, Hz (or note names "C4" = middle C, "A4" = 440 Hz, "F#5", "Bb3"), dB, semitones.

Values: a number, or breakpoints [[t, v], [t, v, curve], …] with t in seconds from the layer start (master fx: from the sound start). The curve of a point shapes the segment that ends at it: "lin", "exp" (default for freq and cutoff: musical), "step" (jump at t), "smooth". Before the first point the first value holds; after the last, the last.
Random per variation: {"rand": [min, max]} or {"pick": [a, b, c]} anywhere a value goes (also inside points, and "wave": {"pick": [...]}). Each variation rolls them with its own seed; rolls are stable per JSON path.

Layer fields:
- wave: sine | triangle | saw | square | pulse | noise | pink | brown | chipnoise | metal
- freq (default 440; chipnoise 8000), duty (pulse width, default 0.25), pitch (semitones), start (s)
- length: gate in seconds. attack → hold → decay → sustain happen inside the gate; release starts at its end. Percussive: sustain 0 and length ≈ attack + hold + decay.
- env: attack (0.002), hold (0), decay (0), sustain (1), release (0.03), curve "exp" (default) | "lin"
- gain (dB, may be points), vibrato {rate Hz, depth st, delay s}, tremolo {rate Hz, depth 0–1}
- arp {steps: [0, 4, 7], rate: steps/s, loop: true}: chip arpeggios, trills, sirens
- fm {ratio, index}: phase modulation (bells 3.5/2, metal 1.41/4, growl 0.5/3)
- unison {voices 2–8, detune cents}: thicker tone
- fx: [...]: per-layer effects, in order
- repeat {times, interval, gain dB/repeat, pitch st/repeat}: double buzzes, rattles, stutters
- mute: true leaves the layer out

FX (layer.fx and master.fx): lowpass | highpass | bandpass | notch {cutoff, q, slope 12|24} (cutoff/q may be points: sweeps) · peak | lowshelf | highshelf {freq, gain, q} · drive {amount 0–1} · crush {bits, rate} · delay {time, feedback, mix, tone} · reverb {size, damp, mix, predelay}.

Master: pitch (all layers; rand here makes simple pitch variations), gain (dB vs target), fx, level {mode "loudness"|"peak"|"off", target LUFS, ceiling dBFS (-1), limit}.
Output is mono (engines position mono sounds in 2D/3D), trimmed after the tail falls 60 dB below the peak.`,

  synthesis: `# Choosing sources
- sine: pure, soft. Sub thumps (60–150 Hz), UI blips, bells (with fm). Needs a transient on top for impact.
- triangle: soft but with some edge; NES-style bass, gentle UI.
- square / pulse: the chiptune voice. duty 0.5 hollow, 0.25 nasal, 0.125 thin. Coins, jumps, menus.
- saw: bright and buzzy; lasers, engines, synth brass. Filter it.
- noise (white): hiss, crack, impact texture. Almost always filtered.
- pink: softer, natural (wind, whoosh, rain). brown: deep rumble (explosions, thunder, engines).
- chipnoise: retro noise; freq = new random values per second. 15000+ = hiss, 3000 = crunch, 400 = rough crackle. Sweep freq down for retro explosions.
- metal: tonal 1-bit noise at freq: retro metallic hits, robot voices, glitches.

Shaping:
- Pitch moves tell the story: up = positive, energy, jumps, power-ups; down = loss, damage, falling, death. Fast drops (laser) read as "zap".
- Filters: lowpass removes harshness and makes things feel far or muffled; highpass removes mud and weight; bandpass on noise gives "material" (300 Hz thud, 1 kHz smack, 4 kHz crisp). Sweep cutoff with points for movement (whoosh, wah, closing explosion).
- q above 4 adds a whistle at the cutoff; with a sweep it becomes a zap.
- drive warms (0.2) or dirties (0.6); it also makes short sounds feel louder.
- crush bits 4–8 and rate 6000–16000 for lo-fi / retro grit.
- fm index decaying over time (points) = natural bells and plucks.
- unison 3 voices, 10–25 cents = thick synth tones.`,

  recipes: `# Recipes (adjust to the game)
- Coin / pickup: square, two quick rising notes (B5 → E6 at 70 ms), hold then decay, 0.25–0.4 s. Variants: three notes, arp.
- Power-up: pulse arp [0,4,7,12] at 20–30 steps/s on a 0.5 s upward slide, short delay.
- Jump: pulse/square sweep up ~1.3 octaves in 0.12–0.2 s, fast decay. Land: short noise thud lowpassed at 800 Hz + sine tap 90 Hz.
- Laser / shot: saw or square falling 2000 → 200 Hz in 0.15–0.25 s, resonant lowpass closing, noise click on top. Heavy gun: add a noise crack (highpass 1.5 kHz, 40 ms) and a sine thump 120 → 50 Hz.
- Explosion: crack (noise, 40 ms) + thump (sine 150 → 55 Hz, 0.3 s) + rumble (brown, lowpass sweeping 3 kHz → 150 Hz over 1 s, drive) + a little reverb. Retro: chipnoise with freq falling 6000 → 300.
- Hit / punch: noise bandpassed 0.7–1.3 kHz, 60–90 ms decay + sine thump 170 → 70 Hz; drive 0.3. Sword hit: add metal or fm (ratio 1.41, index 4 decaying) ringing 0.2–0.4 s.
- Hurt: square falling 700 → 250 Hz with fast vibrato (30 Hz, 1.5 st). Death: same, slower and longer, ending lower; or descending arp.
- Footstep: a soft sole meets a surface, it does not knock on it. Layers: heel (noise lowpassed at 2–3 kHz, highpass 120, decay ~35 ms), surface (below), scuff (pink, bandpass 1.5–3 kHz q ≤ 1, ~15 dB under the heel, lasting until the toe), toe (a softer heel copy, start rand 80–130 ms), optional weight (sine 130 → 80 Hz, quiet). Surfaces: wood floor = noise bandpass 250–450 Hz q 1.2–1.8, ~60 ms decay (dull boom, no ring); stone/tile = harder heel (lowpass 4–6 kHz), short, little low end; grass = crunch, noise bandpass 2–4 kHz q ≤ 1, no boom; dirt/gravel = crunch 1–2 kHz + chipnoise 3000–6000 for grit; snow = soft crunch lowpassed at 3 kHz, attack ~10 ms. Pitfalls: resonances with q ≥ 3 or pitched layers above ~150 Hz turn steps into knocking or drums; a bright highpassed click reads as a hard object, not a shoe. Always 4–6 variations; judge with play "sequence" at a walking pace (450–550 ms). Presets: footstep (dirt/grass), footstep-wood.
- Whoosh / swing: pink noise, bandpass sweeping 400 → 2500 → 600 Hz with smooth curves, attack ≈ half the length.
- UI: short (20–150 ms), soft (triangle/sine), quieter than gameplay (category ui = -20 LUFS). Confirm = rising interval; cancel/back = falling; error = low square buzz twice; hover = very short high tick. Keep one family: same wave and register across the set.
- Magic / sparkle: sine with fm (ratio 3.5), fast arp up [0,7,12,16,19,24], tremolo, delay + reverb.
- Alarm: square with arp [0, -5] at 6–8 steps/s, lowpassed.
- Door / mechanism: metal clicks (short), lowpassed noise slide, a thud at the end.`,

  levels: `# Levels and loudness
- Loudness here = the loudest 100 ms of the sound, K-weighted like LUFS (steady sounds read the same as LUFS-M; short sounds are not penalized by a 400 ms window).
- Every sound is scaled to a loudness target, set by category: ui -20, footstep -21, ambience -24, movement -18, magic -17, pickup/creature/alert/other -16, weapon -15, hit -14, explosion -12. A whole set made this way balances itself; the game mixer does the rest.
- Change one sound's level relative to its category with master.gain (dB) or set master.level.target.
- Peaks are kept under the ceiling (-1 dBFS). A spiky sound (huge transient, little body) may then miss the target: the summary shows the shortfall. Fix with master.level.limit: true (limiter), a drive fx, a longer body, or accept it.
- Do not boost the bass for "big": below 60 Hz is inaudible on laptops and phones and eats headroom. Make weight with 80–200 Hz plus a transient.
- Brightness decides perceived loudness and fatigue: frequent sounds (footsteps, UI, rapid fire) should be softer and darker than rare ones.`,

  variations: `# Variations
Repeated sounds need variations or they sound like a machine gun. Set "variations": 3–6 and put rand ranges on what would naturally differ:
- pitch: master.pitch {"rand": [-1, 1]} (semitones) or a freq point
- tone: filter cutoff ±15–25%
- length/decay: ±10–20%
- layer balance: a layer's gain {"rand": [-4, 0]}
- material: wave {"pick": [...]} (sparingly)
Check with render_preview variations:true (same time scale and color scale) and audit (warns when they are too alike). Change "seed" to reroll all of them.
Engines can add more on playback: the godot-randomizer export also sets random pitch (randomPitch, semitones) and volume (randomVolumeDb).`,

  godot: `# Godot
export format "godot-randomizer" writes the WAV variations plus <name>.tres, an AudioStreamRandomizer (playback mode random without repeats by default, optional random pitch in semitones and random volume in dB).
- Export into a folder inside the Godot project (outDir: "C:/Games/my-game/sfx"): paths become res://… . Outside a project the .tres refers to the WAVs by relative path; keep them together.
- Use it: AudioStreamPlayer / AudioStreamPlayer2D / AudioStreamPlayer3D → Stream = the .tres; call play(). Every play picks a variation.
- Sounds are mono, so 2D/3D players can position them.
- Re-exporting keeps the .tres uid, so scenes that use it stay linked.
Other engines: export "wav" (one file per variation: name_1.wav, name_2.wav, …) and pick one at random on play.`,
};

export const GUIDE_TOPICS = Object.keys(GUIDE);
