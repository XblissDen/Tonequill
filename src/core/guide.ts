/** Sound-design guidance served to the model through the `guide` tool. */
import { recipe } from "./recipes.ts";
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
6. audit, fix warnings. Then play (cues the user's player) and ask how it sounds. After a small change, play with compare: true loads the version before it as B, so the user can switch A/B at the same moment (B key) and tell you which is better; the player can also restore B.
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

Values: a number, breakpoints [[t, v], [t, v, curve], …] with t in seconds from the layer start (master fx: from the sound start), or {"wander": {"range": [a, b], "rate": hz}}. The curve of a point shapes the segment that ends at it: "lin", "exp" (default for freq and cutoff: musical), "step" (jump at t), "smooth". Before the first point the first value holds; after the last, the last. wander moves smoothly and randomly between a and b, picking a new target about rate times per second (0.3 slow drift, 0.5 gusts, 5 flicker); frequencies wander on a log scale; each variation rolls its own path.
Random per variation: {"rand": [min, max]} or {"pick": [a, b, c]} anywhere a value goes (also inside points, and "wave": {"pick": [...]}). Each variation rolls them with its own seed; rolls are stable per JSON path, so the same {"rand"} written in two layers gives two different values. To move layers together (e.g. resonances excited by the same pulses), use fixed values and vary master.pitch.

Layer fields:
- wave: sine | triangle | saw | square | pulse | noise | pink | brown | chipnoise | metal | dust | string
- string {decay s to -60 dB (1.5), brightness 0–1 (0.5), pick 0–0.5 (0.15)}: wave "string" only; without length it plays for its decay
- or sample: a recorded WAV from the workspace samples/ folder instead of wave and freq (topic samples)
- freq (default 440; chipnoise 8000; dust 20 = crackles per second), duty (pulse width, default 0.25), pitch (semitones), start (s)
- length: gate in seconds. attack → hold → decay → sustain happen inside the gate; release starts at its end. Percussive layers (sustain 0): leave length out, it becomes attack + hold + decay; a shorter length cuts the decay (audit warns). Held layers (sustain > 0) need it.
- env: attack (0.002), hold (0), decay (0), sustain (1), release (0.03), curve "exp" (default) | "lin"
- gain (dB, may be points), vibrato {rate Hz, depth st, delay s}, tremolo {rate Hz, depth 0–1}
- arp {steps: [0, 4, 7], rate: steps/s, loop: true}: chip arpeggios, trills, sirens
- fm {ratio, index}: phase modulation (bells 3.5/2, metal 1.41/4, growl 0.5/3)
- unison {voices 2–8, detune cents}: thicker tone
- fx: [...]: per-layer effects, in order
- repeat {times, interval, gain dB/repeat, pitch st/repeat, ratio}: double buzzes, rattles, stutters; ratio < 1 shortens every next gap (bouncing ball 0.7), > 1 lengthens it
- mute: true leaves the layer out

FX (layer.fx and master.fx): lowpass | highpass | bandpass | notch {cutoff, q, slope 12|24} (cutoff/q may be points: sweeps) · peak | lowshelf | highshelf {freq, gain, q} · drive {amount 0–1} · crush {bits, rate} · comb {freq, feedback, mix} (resonance at freq and its multiples: metal, tubes; swept = flanger, jet) · delay {time, feedback, mix, tone} · reverb {size, damp, mix, predelay} · formant {vowel "a"|"e"|"i"|"o"|"u" (points morph between them), shift st, q, mix} (a buzzy source speaks a vowel: voices, creatures, robots, "wah"; topic dialogue).

Master: pitch (all layers; rand here makes simple pitch variations), gain (dB vs target), fx, level {mode "loudness"|"peak"|"off", target LUFS, ceiling dBFS (-1), limit}.
Loop: "loop": true (or {"crossfade": s}, default 0.5) at the top makes a seamless loop as long as the longest layer gate (start + length); what plays past it is blended into the start. Topic ambience.
Output is mono (engines position mono sounds in 2D/3D), trimmed after the tail falls 60 dB below the peak (loops keep their exact length).`,

  synthesis: `# Choosing sources
- sine: pure, soft. Sub thumps (60–150 Hz), UI blips, bells (with fm). Needs a transient on top for impact.
- triangle: soft but with some edge; NES-style bass, gentle UI.
- square / pulse: the chiptune voice. duty 0.5 hollow, 0.25 nasal, 0.125 thin. Coins, jumps, menus.
- saw: bright and buzzy; lasers, engines, synth brass. Filter it.
- noise (white): hiss, crack, impact texture. Almost always filtered.
- pink: softer, natural (wind, whoosh, rain). brown: deep rumble (explosions, thunder, engines).
- chipnoise: retro noise; freq = new random values per second. 15000+ = hiss, 3000 = crunch, 400 = rough crackle. Sweep freq down for retro explosions.
- metal: tonal 1-bit noise at freq: retro metallic hits, robot voices, glitches.
- string: a plucked string (Karplus-Strong physical model) at freq: guitar, harp, koto, pizzicato, plucked wire, a twang. decay = how long it rings (0.3 pizzicato, 2–4 guitar and harp); brightness 0.1–0.3 nylon, felt, dull wire, 0.7–1 steel, harpsichord; pick 0.1 near the bridge (twangy, thin), 0.4–0.5 the middle (round). It follows freq points and vibrato (bends, slides). Each variation plucks a little differently.
- dust: random crackles, freq = how many per second (each a ~1 ms burst; mostly soft, some loud). Filter it: bandpass 3–4 kHz = fire crackle, highpass 2.5 kHz = rain drops, bandpass q 5 = drops ringing on a surface, thousands per second through a bandpass = gravel or snow crunch (particles colliding), 1–2 per second lowpassed = pops.

Shaping:
- Pitch moves tell the story: up = positive, energy, jumps, power-ups; down = loss, damage, falling, death. Fast drops (laser) read as "zap".
- Filters: lowpass removes harshness and makes things feel far or muffled; highpass removes mud and weight; bandpass on noise gives "material" (300 Hz thud, 1 kHz smack, 4 kHz crisp). Sweep cutoff with points for movement (whoosh, wah, closing explosion).
- q above 4 adds a whistle at the cutoff; with a sweep it becomes a zap.
- drive warms (0.2) or dirties (0.6); it also makes short sounds feel louder.
- crush bits 4–8 and rate 6000–16000 for lo-fi / retro grit.
- fm index decaying over time (points) = natural bells and plucks.
- unison 3 voices, 10–25 cents = thick synth tones.
- wander on gain = gusts, swells, flicker; on cutoff = wind and fire that breathe; on dust freq = crackling that comes and goes; on pitch-like params = drift.
- comb at 100–2000 Hz with feedback 0.7–0.9 on noise = a pipe or metal tube; sweep its freq for a jet or flanger whoosh.

Physics rules of thumb:
- Bigger = lower and longer. A harder hit = brighter (raise the lowpass) and louder at the start.
- Distance = lowpass, a softer transient, more room (in the engine) and less low end.
- Membranes (drums) = a few low partials and a fast pitch drop; wood = few low partials, short decay, no ring; metal, glass, bells = inharmonic partials (fm with a non-integer ratio) that ring; cloth, flesh, air = filtered noise without ring.`,

  recipes: `# Recipes (adjust to the game)
More, with ready-to-use specs: topic retro (the classic sfxr generators), percussion (drums, cymbals, cowbell, bells, FM classics), everyday (phone tones, sirens, bubbles, a bouncing ball, a creaking door, a jet, motors, electric hum, gravel and snow steps), ambience (loops: fire, rain, wind).
- Coin / pickup: square, two quick rising notes (B5 → E6 at 70 ms), hold then decay, 0.25–0.4 s. Variants: three notes, arp.
- Power-up: pulse arp [0,4,7,12] at 20–30 steps/s on a 0.5 s upward slide, short delay.
- Jump: pulse/square sweep up ~1.3 octaves in 0.12–0.2 s, fast decay. Land: short noise thud lowpassed at 800 Hz + sine tap 90 Hz.
- Laser / shot: saw or square falling 2000 → 200 Hz in 0.15–0.25 s, resonant lowpass closing, noise click on top. Heavy gun: add a noise crack (highpass 1.5 kHz, 40 ms) and a sine thump 120 → 50 Hz.
- Explosion: crack (noise, 40 ms) + thump (sine 150 → 55 Hz, 0.3 s) + rumble (brown, lowpass sweeping 3 kHz → 150 Hz over 1 s, drive) + a little reverb. Retro: chipnoise with freq falling 6000 → 300.
- Hit / punch: noise bandpassed 0.7–1.3 kHz, 60–90 ms decay + sine thump 170 → 70 Hz; drive 0.3. Sword hit: add metal or fm (ratio 1.41, index 4 decaying) ringing 0.2–0.4 s.
- Hurt: square falling 700 → 250 Hz with fast vibrato (30 Hz, 1.5 st). Death: same, slower and longer, ending lower; or descending arp.
- Footstep: a soft sole meets a surface, it does not knock on it. Layers: heel (noise lowpassed at 2–3 kHz, highpass 120, decay 20–35 ms), surface (below), scuff (pink, bandpass 1.5–3 kHz q ≤ 1, ~15 dB under the heel, lasting until the toe), toe (a softer heel copy, start rand 80–130 ms), optional weight (sine 130 → 80 Hz, quiet). Surfaces: wood floor = noise bandpass 250–450 Hz q 1.2–1.8, ~60 ms decay (dull boom, no ring); stone/tile = harder heel (lowpass 4–6 kHz), short, little low end; grass = crunch, noise bandpass 2–4 kHz q ≤ 1, no boom; dirt = crunch 1–2 kHz; gravel = dust at 2500–4000/s through a bandpass at 2–3 kHz (topic everyday); snow = dust at 5000–8000/s lowpassed at 3 kHz with a ~12 ms attack plus a faint squeak. Pitfalls: resonances with q ≥ 3 or pitched layers above ~150 Hz turn steps into knocking or drums; a bright highpassed click reads as a hard object, not a shoe. Always 4–6 variations; judge with play "sequence" at a walking pace (450–550 ms). Presets: footstep (dirt/grass), footstep-wood.
- Whoosh / swing: pink noise, bandpass sweeping 400 → 2500 → 600 Hz with smooth curves, attack ≈ half the length.
- UI: short (20–150 ms), soft (triangle/sine), quieter than gameplay (category ui = -20 LUFS). Confirm = rising interval; cancel/back = falling; error = low square buzz twice; hover = very short high tick. Keep one family: same wave and register across the set.
- Magic / sparkle: sine with fm (ratio 3.5), fast arp up [0,7,12,16,19,24], tremolo, delay + reverb.
- Alarm: square with arp [0, -5] at 6–8 steps/s, lowpassed.
- Door / mechanism: metal clicks (short), lowpassed noise slide, a thud at the end.`,

  retro: `# Retro generators (after sfxr)
sfxr (DrPetter, MIT license) and its port jsfxr (public domain) defined the classic 8-bit set. Below are its seven generators in Tonequill values. Put the ranges in rand with 4–8 variations for sfxr's "press until you like one" workflow, or pick values inside them. sfxr envelopes are linear (curve "lin") with attack 0, and have "punch": the level starts higher and falls back over the hold (gain points).
- Coin: square (jsfxr: saw) at 570–2860 Hz; hold 0–25 ms, decay 25–570 ms, punch +4…+7 dB; half the time a jump up 1–7 semitones after 40–115 ms (arp with two steps, loop false).
${recipe("retro-coin")}
- Laser / shot: square or saw (pulse width 0.05–0.5, often sliding), starting at 320–3500 Hz and falling exponentially at 2–30 octaves/s; sfxr stops it below ~150 Hz. Hold 25–200 ms, decay 0–360 ms, often a highpass up to ~500 Hz.
${recipe("retro-laser")}
- Explosion: chipnoise at 300–7000 values/s, usually falling; hold 25–360 ms with punch +3…+8 dB, decay up to 570 ms; sometimes a stutter (repeat every 20–220 ms), vibrato or a pitch jump.
${recipe("retro-explosion")}
- Power-up: square (width 0.2–0.5) or saw at 145–890 Hz, rising: either a fast rise restarted every 20–160 ms (freq points as a sawtooth) or a slow rise (0.1–10 octaves/s) with vibrato. Hold 0–360 ms, decay 25–570 ms.
${recipe("retro-powerup")}
- Hit / hurt: chipnoise, square or saw at 145–2260 Hz falling very fast (15–200 octaves/s); hold 0–25 ms, decay 25–200 ms; often highpassed.
- Jump: square (width 0.2–0.5) at 320–1270 Hz rising 0.6–17 octaves/s; hold 25–360 ms, decay 25–200 ms; often high- and/or lowpassed.
- Blip / select: square (width 0.2–0.5) or saw at 145–1270 Hz, no slide; hold 25–90 ms, decay 0–90 ms.
An exponential slide of r octaves/s over t seconds: freq [[0, f], [t, f × 2^(r × t)]].

Porting an sfxr / jsfxr / bfxr preset (its 0–1 values):
- frequency Hz = 3528 × (base² + 0.001); for noise, chipnoise values/s = 32 × that
- attack, sustain (→ hold) and decay in seconds = v² × 2.268
- slide octaves/s = 44100 × log2(1 / (1 − ramp³ × 0.01)); a negative ramp falls
- arpeggio, once (loop false): after ((1 − speed)² × 20000 + 32) / 44100 s the frequency × 1 / (1 − mod² × 0.9) (mod < 0: × 1 / (1 + 10 × mod²))
- repeat: every ((1 − speed)² × 20000 + 32) / 44100 s the pitch, slide and arpeggio restart (the envelope does not)
- pulse width = 0.5 − duty × 0.5
- punch: the hold starts at (1 + 2 × punch) × the level and falls linearly back to 1×`,

  percussion: `# Drums, metal and bells
Specs are starting points: add variations and rand ranges for repeated hits.
- Kick: sine (or triangle) falling from ~160 Hz to 55–65 Hz in 50–80 ms, decay 0.3–0.5 s, plus a 4–6 ms noise click lowpassed at ~5 kHz. Acoustic kicks drop only a couple of semitones. Keep the end above ~55 Hz for small speakers.
${recipe("kick")}
- Snare: two tonal partials near 180 and 330 Hz that die fast (50–80 ms) + band-limited noise for the wires (highpass 1.5 kHz, lowpass 8 kHz, ~200 ms). The wires outlast the tones; a harder hit opens the noise lowpass. Spiky, so master.level.limit.
${recipe("snare")}
- Hi-hat: a metallic source, square at ~2.5 kHz frequency-modulated at ~1 kHz (fm ratio 0.4, index ~8), highpassed at ~7 kHz. Closed: decay ~50 ms; open: ~400 ms.
${recipe("hihat-closed")}
- Cymbal / crash: the same source in two layers: a short "ping" (bandpass ~1 kHz, slope 24, sweeping down over ~0.2 s) and a louder "tail" (highpass ~2.6 kHz, decay 1–3 s).
${recipe("cymbal")}
- Cowbell: two triangles at 587 and 845 Hz (ratio 1:1.44; small errors break the illusion), bandpass ~2.6 kHz q ~1, and a two-stage envelope: a short loud hit, then a quieter tail (decay to sustain ~0.35 inside a ~20 ms gate, then a ~0.25 s release).
${recipe("cowbell")}
- Claves / woodblock: one triangle (claves ~2.5 kHz, woodblock 800–1200 Hz) through a gentle bandpass, decay 20–40 ms.
${recipe("claves")}
- FM bell: sine carrier, fm ratio 1.4, index starting ~10 and decaying exponentially over the whole note while the level decays (long release): a bright strike that mellows. 0.5–1 s for rewards and notifications.
${recipe("fm-bell")}
- FM wood drum: carrier 80 Hz, fm ratio 0.6875 (a 55 Hz modulator), index 25 falling to ~0 within ~50 ms, ~0.2 s in total. Transpose up (pitch) for smaller blocks.
${recipe("fm-wood-drum")}
- FM brass: fm ratio 1 (harmonic), index following the level (rising with the attack to ~5, falling with the release): a short fanfare voice.
${recipe("fm-brass")}
- Church bell by partials: sines at 0.5 (hum, longest), 1 (prime), 1.19 (tierce, a minor third), 1.5 (quint) and 2 (nominal) × the strike note, the higher ones decaying faster; a short fm burst on top for the clapper; two hum sines a few cents apart for a slow beat.
Sources: Gordon Reid, "Synth Secrets" (Sound On Sound, 1999–2004: drums, cymbals, cowbells, bells); John Chowning, "The Synthesis of Complex Audio Spectra by Means of Frequency Modulation" (JAES, 1973; bell, wood drum and brass settings as reproduced in course notes).`,

  everyday: `# Everyday and machine sounds
Ideas after Andy Farnell's "Designing Sound" (MIT Press, 2010), which models 35 such sounds; the numbers are typical values.
- Phone keypad (DTMF): each key is two sines, a row (697, 770, 852, 941 Hz) plus a column (1209, 1336, 1477 Hz); key 5 = 770 + 1336. 70–100 ms per key.
${recipe("dtmf-5")}
- North American line tones: dial 350 + 440 Hz steady; ringback 440 + 480 Hz, 2 s on / 4 s off; busy 480 + 620 Hz, 0.5 s on / 0.5 s off. "Over the phone" = bandpass 300–3400 Hz.
${recipe("busy-tone")}
- Siren: saw or square lowpassed at ~3 kHz. Wail: a slow smooth sweep between ~600 and ~1400 Hz (about 2 s up, 2 s down). Yelp: the same range 3–4 times a second (vibrato rate 3.5, depth ~7 semitones around 900 Hz).
${recipe("siren-yelp")}
- Bubble: a sine whose pitch rises fast (×1.5–3 over its 20–80 ms life); small bubbles 1–3 kHz, big ones 200–600 Hz. More bubbles: more layers with rand starts.
${recipe("bubbles")}
- Bouncing ball: a short knock (sine 120–200 Hz + a noise tick) repeated with each gap ×0.7 of the last (repeat ratio) and each bounce 2–4 dB quieter, ending in a fast flutter.
${recipe("bouncing-ball")}
- Gravel and snow steps: many particles colliding, so dust at thousands of crackles per second inside the step's envelope. Gravel: 2500–4000/s, bandpass 2–3 kHz, a soft low thud, a toe crunch 90–130 ms later. Snow: 5000–8000/s lowpassed at 3 kHz, a slower attack (~12 ms), and a faint squeak (sparser dust through a bandpass q 6).
${recipe("footstep-gravel")}
${recipe("footstep-snow")}
- Jet flyby / flanger whoosh: noise through a comb whose freq sweeps (2000 → 150 → 900 Hz) with feedback ~0.85, fading in and out.
${recipe("jet-flyby")}
- Creaking door: stick-slip, every slip is a click: a pulse wave (duty 0.1) at 8–35 Hz with a wandering rate, feeding narrow bandpasses (q ~10) that stand for the wood, one layer per resonance (125, 395, 790 Hz). Faster slips (60–200 Hz) turn the creak into a squeal.
${recipe("creaking-door")}
- Motor spin-up: the rotation as a saw rising 25 → 110 Hz (highpass 60, a lowpass that opens), a whine at ~15× the rotation, and band-passed noise (~4 kHz) with tremolo at the rotation rate. Spin-down: the same points reversed.
${recipe("motor-spin-up")}
- Electric hum and sparks: two saws beating at 100 Hz (unison 2 voices, detune 7 cents ≈ 99.8 + 100.2 Hz), drive 0.5, highpass 80; sparks as short band-passed noise bursts (repeat every 30–80 ms).
${recipe("electric-hum")}
Fire, rain and wind are loops: topic ambience.`,

  ambience: `# Ambience and loops
Beds that play for minutes (fire, rain, wind, machines, room tone) are seamless loops: "loop": true at the top of the spec.
- The loop is as long as the longest layer gate (start + length): 4–15 s is typical; shorter loops get recognizable. Layers that reach the loop end play on for the crossfade (default 0.5 s, "loop": {"crossfade": 1} for slow material), and that overhang is blended into the start, so the end runs into the start without a click.
- Keep the bed steady at both ends: the same layers sounding, no big event in the last or first second. Use attack/release around the crossfade length or shorter.
- Avoid memorable events: one loud crackle at the same spot every 8 s is easy to notice. Use dust (random, dense) and wander instead of hand-placed hits.
- Movement comes from wander: gain (gusts, swells, flicker), cutoff (breathing), dust freq (crackling that comes and goes). Keep reverb small; the room belongs to the engine.
- Levels: ambience targets -24, measured over 3 s windows (like LUFS short-term), so one gust or pop does not set the level of the bed.
- In the game, layer two or three loops of different lengths (e.g. 7 s and 11 s) for a bed that takes minutes to repeat; add one-shot sweeteners (a log pop, a thunder clap) at random times from code.
- The audit checks the loop point (level jump, click) and very short loops.
Presets: fire, rain, wind. Their structure:
- fire: brown-noise roar lowpassed at a wandering 150–450 Hz, a flickering hiss (gain wander at rate 5), crackles (dust 8–30/s, bandpass 3.5 kHz), and rare pops (dust 1.5/s, bandpass 900 Hz).
- rain: drops (dust ~220/s, highpass 2.5 kHz; 50–100/s for a drizzle, 600+/s for a downpour), plinks on surfaces (dust ~10/s through a bandpass q 5), a soft pink bed.
- wind: pink noise through a bandpass with wandering cutoff (250–900 Hz) and gain (gusts, −24…0 dB), a faint whistle (bandpass q 10 wandering 700–1600 Hz), a little low rumble; crossfade 1 s.
Engines and machines: a fixed-speed version of the motor recipe (topic everyday) with "loop": true.
Godot: loops export with loop points in the WAV; the default import (Loop Mode "Detect From WAV") loops them. Play them on an AudioStreamPlayer that stays on.`,

  levels: `# Levels and loudness
- Loudness here = the loudest 100 ms of the sound, K-weighted like LUFS (steady sounds read the same as LUFS-M; short sounds are not penalized by a 400 ms window). Loops use 3 s windows instead.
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
- Loops ("loop": true) carry loop points in the WAV ("smpl" chunk); Godot's default import (Loop Mode "Detect From WAV") loops them.
- Songs: export "wav"; the loop points run from the loop start to the end, so an intro plays once and the rest loops. Put it on an AudioStreamPlayer (bus "Music"), autoplay.
Other engines: export "wav" (one file per variation: name_1.wav, name_2.wav, …) and pick one at random on play; songs also export "midi" for a DAW.`,

  music: `# Music (songs)
Songs are *.song.json: instruments, patterns written as rows of steps (like a tracker), and a sequence. create_song (a demo: chip-adventure, village, dungeon, victory, lullaby, adaptive-overworld; or a spec), edit_song, get_song; render_preview shows the piano roll; export "wav" (with loop points) or "midi".

Workflow for game music:
1. Brief: where it plays (title, overworld, town, dungeon, battle, boss, shop, victory or game-over jingle), how long players stay there, mood, style (chiptune: chip-* instruments; synth; soft keys and pads).
2. Pick tempo, key and progression from the mood table below.
3. Harmony first: one chord per bar (or two). Bass on roots and fifths. Check "Harmony by bar" in the summary: it must read as you meant (F (I) · Dm (vi) · Bb (IV) · C (V)).
4. Melody over it: a 1–2 bar motif, repeated with variation (same rhythm with new notes, or a question and an answer). Chord tones on strong steps (1, 5, 9, 13 of a 16-step bar), passing notes between; mostly steps, a few leaps; about an octave and a half of range; leave breaths (rests).
5. Drums: the groove, a fill in the last bar of each 4 or 8.
6. Arrange: A (theme) · A or A' · B (contrast: other chords or register, thinner or busier) · A. Optional intro before the loop (loop = index after it). The last bar leads back into the loop start (end on V, or a pickup).
7. Check the summary (chords, ranges, notes outside the key, level), render_preview, audit, play, and ask the user.

Format:
{ "tempo": 120, "key": "A minor", "beats": 4, "steps": 4,
  "instruments": { "lead": {"preset": "chip-lead"}, "bass": {"preset": "chip-bass"}, "drums": {"preset": "chip-kit"} },
  "patterns": { "A": { "lead": ["A4 - - - C5 - E5 - D5 - C5 - B4 - - -", "…3 more bars"], "bass": ["A2 - . A2 E2 - . E2 A2 - . A2 E2 - A2 -", "…"], "drums": ["k . h . s . h . k . k . s . h h", "…"] } },
  "sequence": ["A", "A", "B", "A"], "loop": 0 }
- A bar has beats × steps tokens: 16 by default (sixteenth notes; 4 steps = 1 beat). Write each line as an array with one string per bar (or bars split by "|"). Miscounted bars are rejected with the bar number; every line in a pattern needs the same number of bars.
- Melodic tokens: a note "C4" (middle C; "F#5", "Bb3"), a chord "C4+E4+G4", an arpeggio "C4,E4,G4" (one voice cycling the notes very fast, like the NES; "-" keeps it going), a glide "~E4" (the sounding note slides to E4 without a new attack: portamento, swoops, falls), "-" holds the previous note (C4 - - - = one beat), "." rest. Drums: kit keys (k kick, s snare, h closed hat, o open hat, c crash), "k+h" together, "." rest. Suffix "!" accent (+4 dB), "?" soft (-8 dB, ghost notes, gentle hats).
- An instrument missing from a pattern is silent there. A "-" at the start of a pattern continues the note from the previous one.
- instruments: {"preset": …}, or {"layers": [sfx layers designed at C4]}, or {"drums": {"k": {"recipe": "kick"}, "h": {"recipe": "hihat-closed", "gain": -10}, …}}, plus transpose (semitones), gain (dB), pan (-1…1), fx (channel effects: delay, reverb, lowpass…), poly (notes ring over each other), glide (seconds a "~" slide takes, default one step), arpRate (arpeggio notes per second, default 30), humanize (this instrument's own).
- humanize: {"time": ± ms, "velocity": ± dB} random per note, so parts sound played instead of sequenced: 6–12 ms and 1–3 dB for acoustic parts (guitar, harp, keys, strings), 3–6 ms for drums, none for tight chiptune. Only the sound moves: chords, the piano roll and MIDI stay on the grid.
- Workspace sounds: a kit hit {"sound": "drums/kick", "gain": -2} plays that sound effect as designed (its variations alternate hit by hit); an instrument {"sound": "synth/pluck"} plays it as a melodic instrument, transposed from its first fixed freq (or root) and with its master fx as channel fx. Links are live: edit_sfx on the sound changes every song using it, rename updates them.
- key: notes outside it are flagged (with bar and step); "C chromatic" turns the check off. master: fx on everything, level target (default -18 LUFS over 3 s), pitch (transposes all melodic parts).
- loop: the sequence index where the loop restarts: 0 (default) loops everything, 1 after a one-pattern intro, false for jingles. Ringing past the end is folded into the loop start, as a real repeat would.
- edit_song set paths: "patterns.A.lead.2" replaces bar 3 of that line, "patterns.B" adds a pattern, "sequence", "tempo", "instruments.bass.transpose".
- Variations without copying: a pattern {"from": "A", …} is A changed by, in this order: "bars": [3, 4] (only those bars), "drop": ["lead"] (a breakdown), "transpose": 2 (semitones; or {"lead": 12}; drums stay), "degrees": 1 (steps along the key, so it stays in key: the same tune a step or, with 2, a third higher, as a sequence), "set": {"lead:4": "…"} (one bar rewritten: a different ending) or {"lead": [...]} (a whole line, or a new part). Made patterns can be made from again. Use it for A' (A with a new last bar), an answer phrase, a key change for the last round ("transpose": 2 on everything), a drums-only intro ("drop" the rest).

Instruments:
- Chip: chip-lead (25% pulse, delayed vibrato), chip-square (hollow, harmony), chip-arp (thin, fast arpeggios), chip-bass (NES triangle), chip-kit (noise drums).
- Synth and keys: saw-lead, synth-bass, sub-bass, soft-pad (slow chords), pluck, fm-bell, fm-epiano, organ, synth-kit (drums from the percussion recipes).
- Acoustic: guitar, harp (rings on), pizzicato (short), pluck-bass (plucked string models: a held note rings while written, so write holds to let it ring), marimba, music-box (ring on their own), strings (ensemble pad and long melodies).
- Write notes where they should sound: bass C2–C3, chip leads C5–C6, keys and plucks C4–C5, pads C3–C5. Below E1 is inaudible on small speakers; transpose moves a whole part.

Mood → tempo · key · progression · texture:
- Heroic overworld: 120–150 · major · I–V–vi–IV, I–IV–V–I · bright lead, driving bass, full drums.
- Town, menu, cozy: 80–100 · major or lydian · I–vi–IV–V, I–IV–I–V · plucks, guitar, keys, soft hats; swing 0.25 for a shop.
- Lullaby, memory, credits: 70–90 in 3/4 (beats 3) · major · I–V–vi–IV · music-box melody, harp arpeggios, a quiet strings pad; humanize (demo: lullaby).
- Cave, dungeon, mystery: 70–95 · minor, dorian or harmonic minor · i–VI–iv–V, i–VII–VI–VII · pads, sparse bells, heartbeat kick.
- Stealth, tension: 90–120 · minor or phrygian · a one-note bass ostinato, i–bII · few notes, lots of space.
- Battle: 140–180 · minor · i–VI–III–VII, i–VII–VI–V (harmonic minor) · eighth-note bass, snare on 2 and 4, busy lead.
- Boss: 150–180 · harmonic minor or phrygian · chromatic bass steps, i–bII · heavy, accents.
- Sad, game over: 60–80 · minor · i–iv–i–V · slow, no drums; as a jingle: 2–4 bars, loop false.
- Victory fanfare: 120–140 · major · I–IV–V–I with a rising arpeggio · 1–4 bars, loop false, end on the tonic.
- Space, wonder: 80–110 · lydian (raised 4th) · I–II · pads, fm-bell, long notes.

Chiptune craft (3–4 parts like the NES):
- Arpeggios fake chords on one channel: "C5,E5,G5 - - -" on chip-arp (arpRate 30 is the classic buzz; 15–20 sounds like a trill, 50–60 almost a chord). Slower, melodic arpeggios are written out note by note instead ("C5 E5 G5 C6 …").
- Glides give a lead its voice: "~" between two lead notes for a swoop (glide 0.03–0.08 s), a long glide into a held note for a siren-like rise, or "~C4" on the last step of a note for a fall.
- Echo: copy the lead to a chip-square line 3 steps later and quieter (gain -8), or give the lead a delay fx (time = 3 steps).
- Bass: roots on the beat, octave jumps (A2 A3 A2 A3) for drive; triangle bass.
- Drums: kick on steps 1 and 9, snare on 5 and 13, hats on every other step; a fill (snare rolls, "s s s!") at the end of a phrase.

Loops for games: 16–32 bars (30–90 s) so the repeat is not tiresome; no final cadence or fade at the end; keep tails short. The audit flags a click at the loop point and very short loops.

Stereo (songs are stereo by default; sound effects stay mono for the engine to place):
- pan per instrument, -1 left … 1 right. Keep the anchors in the center: kick, snare, bass, lead melody. Move the supporting parts a little apart: chords or pads -0.2…-0.4, an arpeggio or counter-melody +0.2…+0.4, hats and shakers +0.2…+0.3. Avoid hard ±1 for anything important: it tires headphones and vanishes on one-sided speakers.
- Width comes cheaply from effects: reverb is stereo (width 0…1, default 1), and a delay with pingpong: true bounces its echoes left and right.
- The summary reports the pans and the stereo width (side/mid energy: ~0.1–0.4 natural, near 0 = mono).
- "stereo": false renders mono, e.g. for an authentic NES-style track.

Reading the results: the summary gives "Harmony by bar" (chord names and roman numerals in the key; "G7 → C" when the chord changes mid-bar), "Parts" (range and notes per beat), notes outside the key with their bar and step, and the level. render_preview: the piano roll (one color per instrument, drum hits per kit key, soft hits grey, darker rows outside the key, sections and the loop start on top) and the mix waveform; fromBar/toBar zoom in.

Cheat sheet: C major chords I C, ii Dm, iii Em, IV F, V G, vi Am, vii° Bdim. A minor: i Am, ii° Bdim, III C, iv Dm, v Em (V E with G# in harmonic minor), VI F, VII G. Intervals in semitones: 3 minor third, 4 major third, 5 fourth, 7 fifth, 12 octave.

Adaptive music (stems that fade with intensity, clips that switch on the bar): topic adaptive.`,

  dialogue: `# Dialogue blips and voices
Text that types out with a little sound per letter (the babble of life sims, the beep of retro RPGs), talking creatures, robots. A voice is a sound with category "voice" whose variations are syllables (5–8): every letter of a line plays one, always the same one with the same small pitch offset, so a word always sounds alike.
- Presets: voice-chirpy (small, cheerful), voice-gruff (big, slow), voice-robot, voice-beep (one classic beep). Start from one and shape it.
- "voice": {"rate": characters per second (default 15; 10 slow and weighty, 22 chatty), "variance": semitones of movement between letters and for intonation (default 1; 0.5 flat, 2 lively)} at the top of the spec.
- A line: questions rise at the end, exclamations sit higher and 2 dB louder, other sentences fall on the last syllable; spaces, commas and full stops are short, medium and long pauses.
- Hear it: play {name, text: "Hello there! Are you new in town?"}; render_preview {name, text} shows the line and lists the syllables and pitches used. The player has a Say box for voices.
- Syllables: a buzzy source (saw or pulse) through a formant fx says a vowel; {"type": "formant", "vowel": {"rand": [0, 4]}} gives every variation its own. shift +4…+12 for small creatures and children, −4…−12 for big ones; q 1.5–2 sounds more like talking. Points morph inside a syllable: [[0, "u"], [0.05, "a"]] says "wa". The pitch sets the size: C5–E5 small and cute, A3–C4 adult, A2 big. Keep syllables 40–130 ms (sustain 0) so they do not smear at 15–20 a second; a soft noise tick (bandpass 3–4 kHz, -16 dB, 8 ms) reads as consonants; crush or a pulse source makes it robotic.
- The formant fx works outside dialogue too: a creature growl (saw at 80 Hz, vowel morph "o" → "a", shift -8, drive), robot speech, a "wah" sweep on a synth.
- Godot: export "godot-voice" writes the syllables, <name>.tres and tonequill_voice.gd. Give an AudioStreamPlayer the script and the .tres as voice, then await $Voice.say("Hello there!"), or call $Voice.speak_char(c) for every character your text box reveals; stop_talking() cuts a line. The script plans lines exactly as the preview does.`,

  samples: `# Recorded samples
Synthesis does tones, noise and chip sounds well; real sources (steps on a particular floor, cloth, glass, wood, voices, a real kick) sound best from recordings. WAV files in <workspace>/samples/ play as layers; import_sample copies a file or a whole pack there and reports each one's length, level, leading silence and pitch; list_sounds lists them.
A layer: {"name": "step", "sample": {"pick": ["steps/wood-01", "steps/wood-02", "steps/wood-03"]}, "pitch": {"rand": [-1, 1]}, "fx": [{"type": "lowpass", "cutoff": 7000}]}
- sample: a name ("steps/wood-01"); {"pick": [...]} for a different take per variation (with variations ≥ the takes, each gets one); or {"file", "from", "to", "reverse", "loop"}: from/to in seconds cut a part (skip leading silence, take one hit out of a longer recording; they may be {"rand"}).
- pitch transposes the recording and changes its speed, as a sampler does (+12 = an octave up, twice as fast). freq, duty, fm and unison do not apply; everything else does: start, env, gain, tremolo, vibrato, arp, repeat, layer and master fx, variations, the level stage.
- Without length the layer plays its whole part at its pitch; length (with env) cuts and shapes it. loop: true repeats the part (or the WAV's own loop points) while the gate is held, and then needs a length.
- Mix recordings with synthesis: a recorded step plus a short low sine thump for weight; a recorded whoosh under a swept filter; a hit sample with a noise tail and reverb. Small rand on pitch and gain on top of several takes keeps repeats from sounding identical.
- Songs: a sampled instrument is {"layers": [{"sample": "keys/c4"}], "root": "C4"} (root = the note the recording plays; import_sample reports it); a kit hit is {"layers": [{"sample": "drums/kick-01"}]}, or {"sound": …} a workspace sound that uses one.
- Only use recordings the user has the right to use (their own, CC0 or licensed packs) and say where they came from in the sound's notes. Exports render the samples into the WAVs; the game needs nothing else.`,

  adaptive: `# Adaptive music
Music that follows play: layers join as tension rises (stems + intensity), and sections change with the situation (clips + transitions). Both live in one song; the player previews them as the game will play them, and export "godot-adaptive" builds them for Godot. Demo: create_song preset "adaptive-overworld".

Stems and intensity (vertical layering):
  "stems": {"base": ["bass", "pad"], "drums": ["drums"], "lead": ["lead", "arp"]},
  "intensity": {"calm": ["base"], "explore": ["base", "drums"], "combat": ["base", "drums", "lead"]}
- Every instrument goes in one stem. Stems get the mix's master fx, gain and limiter, so all of them together are the full mix (master drive and crush are the exception).
- Levels go from calm to intense; the first is the default. The summary gives each level's loudness: a stem of sustained parts (melody, pads) should add 2–6 dB so the change is felt; drums add energy that the number barely shows (short hits).
- Arrange so each level works on its own: the base carries harmony and pulse; each stem adds one role (groove, melody, counter-melody, percussion). Keep the melody out of the base.

Clips and transitions (horizontal):
  "clips": {"battle": {"sequence": ["B1", "B2"]}, "fill": {"sequence": ["F"], "loop": false, "next": "battle"}},
  "transitions": [{"to": "battle", "via": "fill"}, {"from": "battle", "to": "main", "fade": "out", "beats": 2}]
- A clip is another sequence of the same song (same instruments, patterns, tempo and key) with its own loop. The song's own sequence is clip "main". Clips play at main's gain, so a calm clip stays calm next to a battle.
- next: what a one-shot clip (loop false) goes on to: a stinger back to main, an intro into a loop.
- A transition: at "bar" (default: the next bar line), "beat", "now" or "end" (when the clip ends); start "start" (default) or "same" (keep the position: arrangements of the same length, e.g. explore and explore-tense); fade "out" (default: the old clip fades, the new starts full), "cross", "in", "none", over beats (default 1); via: a one-shot clip in between (a drum fill, a riser).
- The most specific rule wins: from → to, from → any, any → to, any → any.
- Craft: switches can land on any bar line, so keep every bar of a loop ready to hand over (no long held notes across the loop end). A battle clip wants its own pulse (busier drums, eighth-note bass, the relative minor); a fill wants a rise (snare roll, a pedal on V, a line climbing into the next clip's first note).

Listening: the player's Adaptive panel has intensity buttons (stems fade over 1.5 s) and clip buttons (switches follow the transitions); play {name, clip, intensity} starts it there for the user.

Godot (4.3+): export "godot-adaptive" writes
- <name>_<clip>_<stem>.wav (loop points; silent stems are left out), and <name>.tres: an AudioStreamSynchronized of the stems (no clips) or an AudioStreamInteractive of the clips with the transitions. Each clip is wrapped in tonequill_clip.gd, which tells Godot the tempo: WAV files carry none, and without it Godot cannot wait for the bar line.
- tonequill_music.gd: attach it to an AudioStreamPlayer (bus "Music") with the .tres as its stream, then
    $Music.set_intensity("combat")   # fades stems (fade_time 1.5 s)
    $Music.switch_to("battle")       # follows the transitions; starts playing if stopped
    $Music.current_clip()
  Without it: stream.set_sync_stream_volume(i, db) and get_stream_playback().switch_to_clip_by_name("battle").`,
};

export const GUIDE_TOPICS = Object.keys(GUIDE);
