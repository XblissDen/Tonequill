import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, loudnessMax, spectrumAt } from "../src/core/analysis.ts";
import { audit } from "../src/core/audit.ts";
import { applyLayerOp, setPath, specDiff } from "../src/core/edit.ts";
import { buildExport, buildSongExport } from "../src/core/export.ts";
import { freqToNote, noteToFreq } from "../src/core/notes.ts";
import { GUIDE } from "../src/core/guide.ts";
import { PRESETS } from "../src/core/presets.ts";
import { RECIPES } from "../src/core/recipes.ts";
import { buildReport } from "../src/core/report.ts";
import { docFromJSON, docToJSON, newDoc, parseSpec, resolveSfx, roll, stringifySpec, type SfxSpec } from "../src/core/sfx.ts";
import { envelope, render, renderSpec, repeatTimes } from "../src/core/synth.ts";
import { decodeWav, encodeWav } from "../src/core/wav.ts";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { adaptiveOf, newSongDoc, noteSpans, parseSongSpec, resolveSong, transitionFor } from "../src/core/song.ts";
import { SONG_PRESETS } from "../src/core/songpresets.ts";
import { buildSongReport, harmonyText, songHeadline } from "../src/core/songreport.ts";
import { renderClips, renderSong, renderSongSpec } from "../src/core/songsynth.ts";
import { inKey, noteName, parseKey } from "../src/core/theory.ts";
import { Workspace } from "../src/core/store.ts";
import { MELODIC } from "../src/core/instruments.ts";
import { PAUSES, planLine, renderLine } from "../src/core/speech.ts";
import { VOICE_SCRIPT } from "../src/core/godot.ts";
import { sampleRefs, setSampleSource, type SampleData } from "../src/core/samples.ts";
import { writeFile, mkdir } from "node:fs/promises";

const close = (a: number, b: number, tol: number, msg?: string) => assert.ok(Math.abs(a - b) <= tol, msg ?? `${a} is not within ${tol} of ${b}`);

test("note names", () => {
  close(noteToFreq("A4"), 440, 1e-9);
  close(noteToFreq("C4"), 261.6256, 1e-3);
  close(noteToFreq("Bb3"), noteToFreq("A#3"), 1e-9);
  assert.equal(freqToNote(440), "A4");
  assert.equal(freqToNote(1000), "B5+21c");
});

test("spec validation gives paths and catches typos", () => {
  assert.throws(() => parseSpec({ layers: [{ wave: "sine", length: 0.1, env: { atack: 0.01 } }] }), /layers\.0\.env.*atack/s);
  assert.throws(() => parseSpec({ layers: [{ wave: "sine", length: 0.1, freq: "H4" }] }), /layers\.0\.freq.*not a note/);
  assert.throws(() => parseSpec({ layers: [{ wave: "sine", length: 0.1, gain: "C4" }] }), /only allowed in freq/);
  assert.throws(() => parseSpec({ layers: [{ wave: "sine", length: 0.1, freq: [[0.2, 100], [0.1, 200]] }] }), /time order/);
  assert.throws(() => parseSpec({ layers: [{ wave: "kazoo", length: 0.1 }] }), /layers\.0\.wave/);
  assert.throws(
    () => parseSpec({ layers: [{ name: "a", wave: "sine", length: 0.1 }, { name: "A", wave: "sine", length: 0.1 }] }),
    /duplicate layer name/,
  );
});

test("every preset parses, renders and has no audit errors or warnings", () => {
  for (const [name, spec] of Object.entries(PRESETS)) {
    const rep = buildReport(parseSpec(structuredClone(spec)));
    for (const r of rep.renders) assert.ok(r.samples.length > 100, `${name} renders`);
    const errors = rep.findings.filter((f) => f.level !== "info");
    assert.deepEqual(errors, [], `${name}: ${errors.map((e) => e.text).join("; ")}`);
  }
});

test("random values are deterministic per seed, variation and path", () => {
  const spec = { layers: [{ a: { rand: [0, 1] }, b: { rand: [0, 1] } }] };
  const r1 = roll(spec, 1, 1) as { layers: { a: number; b: number }[] };
  const r1b = roll(spec, 1, 1) as typeof r1;
  const r2 = roll(spec, 1, 2) as typeof r1;
  assert.equal(r1.layers[0].a, r1b.layers[0].a);
  assert.notEqual(r1.layers[0].a, r2.layers[0].a);
  // Changing one random range leaves the others' rolls alone.
  const edited = roll({ layers: [{ a: { rand: [5, 6] }, b: { rand: [0, 1] } }] }, 1, 1) as typeof r1;
  assert.equal(edited.layers[0].b, r1.layers[0].b);
  const pick = roll({ w: { pick: ["x", "y", "z"] } }, 3, 1) as { w: string };
  assert.ok(["x", "y", "z"].includes(pick.w));
});

test("a sine renders at its pitch and hits the loudness target", () => {
  const spec = parseSpec({ category: "pickup", layers: [{ wave: "sine", freq: "A4", length: 0.5 }] });
  const r = renderSpec(spec);
  const a = analyze(r.samples, r.sampleRate);
  close(a.timeline[3].peakHz, 440, 2);
  assert.deepEqual(a.pitchPath, ["A4"]);
  close(r.loudness, -16, 0.2);
  assert.equal(r.shortfallDb, 0);
});

test("K-weighted loudness of a full-scale 1 kHz sine is about -3 LUFS", () => {
  const sr = 48000;
  const x = new Float32Array(sr);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * 1000 * i) / sr);
  close(loudnessMax(x, sr), -3.01, 0.15);
});

test("step points jump in pitch", () => {
  const spec = parseSpec({ layers: [{ wave: "square", freq: [[0, "B5"], [0.1, "E6", "step"]], length: 0.3 }] });
  const a = analyze(renderSpec(spec).samples, 44100);
  assert.deepEqual(a.pitchPath, ["B5", "E6"]);
});

test("envelope: attack, decay to sustain, release", () => {
  const sr = 1000;
  const e = envelope({ attack: 0.01, hold: 0, decay: 0.1, sustain: 0.5, release: 0.1, curve: "lin" }, 0.2, 310, sr);
  close(e[5], 0.5, 1e-6);
  close(e[10], 1, 1e-6);
  close(e[60], 0.75, 1e-6);
  close(e[150], 0.5, 1e-6);
  close(e[250], 0.25, 1e-6);
  assert.equal(e[305], 0);
});

test("peak ceiling limits spiky sounds and reports the shortfall", () => {
  const spec = parseSpec({ category: "explosion", layers: [{ wave: "noise", length: 0.004, env: { attack: 0, decay: 0.004, sustain: 0 } }] });
  const r = renderSpec(spec);
  close(r.peakDb, -1, 0.05);
  assert.ok(r.shortfallDb > 1);
  const limited = renderSpec({ ...spec, master: { level: { limit: true } } });
  assert.ok(limited.peakDb <= -0.99);
  assert.ok(limited.loudness > r.loudness);
});

test("mute keeps the full-mix level", () => {
  const spec = parseSpec({
    layers: [
      { name: "a", wave: "sine", freq: 220, length: 0.3 },
      { name: "b", wave: "sine", freq: 880, length: 0.3 },
    ],
  });
  const sfx = resolveSfx(spec, 1);
  const full = render(sfx);
  const onlyA = render(sfx, { mute: [1] });
  assert.equal(full.gainDb, onlyA.gainDb);
  assert.ok(onlyA.samples.length === full.samples.length);
});

test("setPath addresses layers by name, creates objects and deletes with null", () => {
  const spec = parseSpec(structuredClone(PRESETS.laser));
  setPath(spec, "layers.zap.env.decay", 0.3);
  setPath(spec, "master.fx.0", { type: "reverb", mix: 0.1 });
  setPath(spec, "layers.click.gain", null);
  setPath(spec, "variations", 5);
  assert.equal((spec.layers[0].env as { decay: number }).decay, 0.3);
  assert.equal(spec.master?.fx?.[0].type, "reverb");
  assert.equal(spec.layers[1].gain, undefined);
  assert.equal(parseSpec(spec).variations, 5);
  assert.throws(() => setPath(spec, "layers.nope.freq", 1), /No layer "nope"/);
});

test("layer operations", () => {
  const spec = parseSpec(structuredClone(PRESETS.hit));
  applyLayerOp(spec, { action: "duplicate", layer: "thump", as: "thump2" });
  applyLayerOp(spec, { action: "move", layer: "thump2", to: 0 });
  applyLayerOp(spec, { action: "rename", layer: "smack", to: "crack" });
  applyLayerOp(spec, { action: "remove", layer: "thump" });
  assert.deepEqual(
    spec.layers.map((l) => l.name),
    ["thump2", "crack"],
  );
  applyLayerOp(spec, { action: "add", layer: { name: "air", wave: "noise", length: 0.01 }, at: 1 });
  assert.equal(parseSpec(spec).layers[1].name, "air");
});

test("WAV encode/decode round trip", () => {
  const x = new Float32Array(1000);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin(i / 10) * 0.5;
  for (const bits of [16, 24] as const) {
    const d = decodeWav(encodeWav(x, 22050, bits));
    assert.equal(d.sampleRate, 22050);
    assert.equal(d.samples.length, 1000);
    for (let i = 0; i < x.length; i += 50) close(d.samples[i], x[i], bits === 16 ? 2e-4 : 1e-6);
  }
});

test("godot randomizer export", () => {
  const spec = parseSpec(structuredClone(PRESETS.footstep));
  const files = buildExport(spec, "steps/grass", { format: "godot-randomizer", randomPitch: 1, randomVolumeDb: 2 });
  assert.deepEqual(
    files.map((f) => f.path),
    ["steps/grass_1.wav", "steps/grass_2.wav", "steps/grass_3.wav", "steps/grass_4.wav", "steps/grass_5.wav", "steps/grass.tres"],
  );
  const tres = files.at(-1)!.data.toString();
  assert.match(tres, /^\[gd_resource type="AudioStreamRandomizer" load_steps=6 format=3\]/);
  assert.match(tres, /path="grass_1\.wav"/);
  assert.match(tres, /streams_count = 5/);
  assert.match(tres, /stream_4\/stream = ExtResource\("5_sfx"\)/);
  assert.match(tres, /random_pitch = 1\.05946/);
  assert.match(tres, /random_volume_offset_db = 2\.0/);
  const inProject = buildExport(spec, "grass", { format: "godot-randomizer", resDir: "res://sfx/" });
  assert.match(inProject.at(-1)!.data.toString(), /path="res:\/\/sfx\/grass_1\.wav"/);
  const wav = decodeWav(files[0].data);
  assert.equal(wav.channels, 1);
  assert.equal(wav.sampleRate, 44100);
});

test("audit flags late starts and identical variations", () => {
  const late: SfxSpec = parseSpec({ layers: [{ wave: "sine", start: 0.05, length: 0.1 }], variations: 2 });
  const text = buildReport(late).findings.map((f) => f.text).join("\n");
  assert.match(text, /silence/);
  assert.match(text, /no rand\/pick/);
  const rep = buildReport(parseSpec(structuredClone(PRESETS.coin)));
  assert.equal(audit({ spec: PRESETS.coin, renders: rep.renders, analyses: rep.analyses }).filter((f) => f.level !== "info").length, 0);
});

test("files round-trip through JSON with compact formatting", () => {
  const doc = newDoc(structuredClone(PRESETS.explosion));
  const text = stringifySpec(docToJSON(doc));
  assert.match(text, /"freq": \[\[0, \{"rand": \[130, 160\]\}\], \[0\.25, 55\]\]/);
  const back = docFromJSON(JSON.parse(text));
  assert.deepEqual(back.spec, doc.spec);
});

test("percussive layers may leave out length; held layers may not", () => {
  const sfx = resolveSfx(parseSpec({ layers: [{ wave: "noise", env: { attack: 0.002, hold: 0.01, decay: 0.05, sustain: 0 } }] }), 1);
  close(sfx.layers[0].length, 0.062, 1e-9);
  assert.throws(() => parseSpec({ layers: [{ wave: "sine", env: { sustain: 0.5 } }] }), /layers\.0\.length: required when env\.sustain > 0/);
  assert.throws(() => parseSpec({ layers: [{ wave: "sine" }] }), /length: required/);
});

test("audit warns when a short gate cuts a percussive decay", () => {
  const cut = parseSpec({ layers: [{ name: "knock", wave: "noise", length: 0.01, env: { attack: 0, decay: 0.2, sustain: 0 } }] });
  assert.match(buildReport(cut).findings.map((f) => f.text).join("\n"), /layer "knock": the gate/);
  const ok = parseSpec({ layers: [{ name: "knock", wave: "noise", env: { attack: 0, decay: 0.2, sustain: 0 } }] });
  assert.doesNotMatch(buildReport(ok).findings.map((f) => f.text).join("\n"), /the gate/);
});

test("every guide recipe is a valid sound without audit errors or warnings", () => {
  for (const [name, spec] of Object.entries(RECIPES)) {
    const rep = buildReport(parseSpec(structuredClone(spec)));
    const bad = rep.findings.filter((f) => f.level !== "info");
    assert.deepEqual(bad, [], `${name}: ${bad.map((f) => f.text).join("; ")}`);
  }
});

test("every JSON spec printed in the guide parses", () => {
  let count = 0;
  for (const [topic, text] of Object.entries(GUIDE)) {
    for (const line of text.split("\n")) {
      if (!line.startsWith('  {"')) continue;
      assert.doesNotThrow(() => parseSpec(JSON.parse(line)), `guide topic ${topic}: ${line.slice(0, 80)}`);
      count++;
    }
  }
  assert.equal(count, Object.keys(RECIPES).length);
});

const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

test("dust: energy grows with the crackle rate", () => {
  const at = (freq: number) =>
    rms(renderSpec(parseSpec({ layers: [{ wave: "dust", freq, length: 2, env: { attack: 0, release: 0 } }], master: { level: { mode: "off" } } })).samples);
  const ratio = at(400) / at(50);
  assert.ok(ratio > 2.2 && ratio < 3.6, `rms ratio ${ratio} should be near sqrt(8)`);
});

test("wander: a smooth random curve inside its range, rolled per variation", () => {
  const spec = parseSpec({
    variations: 2,
    layers: [{ wave: "noise", length: 1, gain: { wander: { range: [-20, -5], rate: 2 } }, fx: [{ type: "lowpass", cutoff: { wander: { range: [200, 2000], rate: 1 } } }] }],
  });
  const a = resolveSfx(spec, 1).layers[0];
  const b = resolveSfx(spec, 2).layers[0];
  const g = a.gain as { t: number; v: number }[];
  assert.ok(Array.isArray(g) && g.length > 50);
  assert.ok(g.every((p) => p.v >= -20 && p.v <= -5));
  assert.deepEqual(resolveSfx(spec, 1).layers[0].gain, g, "same variation, same curve");
  assert.notDeepEqual(b.gain, g, "another variation, another curve");
  const cut = (a.fx[0] as { cutoff: { v: number }[] }).cutoff;
  assert.ok(cut.every((p) => p.v >= 200 && p.v <= 2000));
  assert.throws(() => parseSpec({ layers: [{ wave: "noise", length: 1, gain: { wander: { range: [0, 1], rate: 100 } } }] }), /rate/);
});

test("repeat ratio speeds up or slows down the plays", () => {
  const r = (ratio: number) => repeatTimes({ times: 4, interval: 0.4, gain: 0, pitch: 0, ratio });
  assert.deepEqual(r(1).map((t) => +t.toFixed(6)), [0, 0.4, 0.8, 1.2]);
  assert.deepEqual(r(0.5).map((t) => +t.toFixed(6)), [0, 0.4, 0.6, 0.7]);
  assert.deepEqual(r(2).map((t) => +t.toFixed(6)), [0, 0.4, 1.2, 2.8]);
});

test("comb: noise rings at the comb frequency", () => {
  const spec = parseSpec({
    layers: [{ wave: "noise", length: 1, fx: [{ type: "comb", freq: 500, feedback: 0.9, mix: 1 }] }],
    master: { level: { mode: "off" } },
  });
  const x = renderSpec(spec).samples;
  let on = 0;
  let off = 0;
  for (let c = 4096; c < x.length - 4096; c += 2048) {
    const m = spectrumAt(x, c, 4096, 4096);
    const bin = (hz: number) => m[Math.round((hz * 4096) / 44100)];
    on += bin(500) + bin(1000);
    off += bin(750) + bin(1250);
  }
  assert.ok(on > 4 * off, `peaks ${on} vs gaps ${off}`);
});

test("loops are exactly one cycle long, seamless, and carry WAV loop points", () => {
  for (const name of ["fire", "rain", "wind"]) {
    const spec = parseSpec(structuredClone(PRESETS[name]));
    const r = renderSpec(spec);
    assert.ok(r.loop, `${name} is a loop`);
    assert.equal(r.samples.length, Math.round(r.loop!.length * 44100));
    const x = r.samples;
    let avg = 0;
    for (let i = 1; i < x.length; i++) avg += Math.abs(x[i] - x[i - 1]);
    avg /= x.length - 1;
    assert.ok(Math.abs(x[0] - x[x.length - 1]) < 8 * avg, `${name}: no jump at the loop point`);
    const files = buildExport(spec, name, { format: "wav" });
    const wav = decodeWav(files[0].data);
    assert.deepEqual(wav.loop, { start: 0, end: x.length - 1 });
  }
  const oneShot = decodeWav(buildExport(parseSpec(structuredClone(PRESETS.coin)), "coin", { format: "wav" })[0].data);
  assert.equal(oneShot.loop, undefined);
});

test("audit catches a loop point that jumps", () => {
  const spec = parseSpec({ loop: { crossfade: 0.005 }, layers: [{ wave: "sine", freq: 100, length: 1, gain: [[0, -30], [1, 0]] }] });
  assert.match(buildReport(spec).findings.map((f) => f.text).join("\n"), /loop point/);
});

// ---------- songs ----------

const tinySong = (over: Record<string, unknown> = {}) => ({
  tempo: 120,
  key: "C major",
  instruments: { lead: { preset: "chip-lead" }, drums: { preset: "chip-kit" } },
  patterns: {
    A: { lead: ["C5 - - - E5 - G5 - . . C6 - - - - -"], drums: ["k . h . s . h . k . h . s . h ."] },
    B: { lead: ["- - - - D5 - . . B4 - - - G4 - - -"] },
  },
  sequence: ["A", "B"],
  ...over,
});

test("song parsing: timing, holds, ties across patterns, swing", () => {
  const song = resolveSong(parseSongSpec(tinySong()));
  close(song.stepTime, 0.125, 1e-12);
  const lead = song.events.filter((e) => e.channel === "lead");
  assert.deepEqual(
    lead.map((e) => [noteName(e.midis[0], song.key), e.step, e.steps]),
    [["C5", 0, 4], ["E5", 4, 2], ["G5", 6, 2], ["C6", 10, 10], ["D5", 20, 2], ["B4", 24, 4], ["G4", 28, 4]],
  );
  assert.equal(song.bars, 2);
  close(song.duration, 4, 1e-9);
  assert.equal(song.events.filter((e) => e.channel === "drums").length, 8, "drums only play in A");
  // Swing delays every second (odd) step by a fraction of a step; even steps stay on the grid.
  const swung = resolveSong(
    parseSongSpec(tinySong({ swing: 0.3, patterns: { A: { lead: [". C5 E5 - . . . . . . . . . . . ."] } }, sequence: ["A"] })),
  );
  const [c5, e5] = swung.events;
  close(c5.time, 1.3 * 0.125, 1e-9);
  close(e5.time, 2 * 0.125, 1e-9);
});

test("song errors point at the bar and step", () => {
  const bad = (over: Record<string, unknown>) => () => parseSongSpec(tinySong(over));
  assert.throws(bad({ patterns: { A: { lead: ["C5 - - - E5 - G5 - . . C6 - - - -"] } } }), /patterns\.A\.lead: bar 1 has 15 steps; a bar has 16/);
  assert.throws(bad({ patterns: { A: { lead: ["H5 - - - E5 - G5 - . . C6 - - - - -"] } } }), /bar 1 step 1: "H5" is not a note/);
  assert.throws(bad({ patterns: { A: { drums: ["k . x . s . h . k . h . s . h ."] } } }), /"x" is not in this kit/);
  assert.throws(bad({ patterns: { A: { lead: ["C5 - - - E5 - G5 - . . C6 - - - - -", "C5 - - - E5 - G5 - . . C6 - - - - -"], drums: ["k . h . s . h . k . h . s . h ."] } } }), /every line in a pattern needs the same length/);
  assert.throws(bad({ sequence: ["A", "Z"] }), /sequence\.1: no pattern "Z"/);
  assert.throws(bad({ key: "C majr" }), /is not a key/);
  assert.throws(bad({ instruments: { lead: { preset: "kazoo" } } }), /no instrument preset "kazoo"/);
  assert.throws(bad({ loop: 5 }), /loop must be 0…1/);
});

test("keys spell notes the way the key does", () => {
  assert.equal(noteName(70, parseKey("F major")), "Bb4");
  assert.equal(noteName(70, parseKey("E major")), "A#4");
  assert.equal(noteName(63, parseKey("C minor")), "Eb4");
  assert.deepEqual(parseKey("Bb mixolydian").pcs, [10, 0, 2, 3, 5, 7, 8]);
  assert.ok(inKey(parseKey("A harmonic-minor"), 68), "G# is in A harmonic minor");
});

test("demo songs: expected harmony, no audit errors or warnings", () => {
  const expect: Record<string, string> = {
    "chip-adventure": "C (I) · Am (vi) · F (IV) · G (V)",
    village: "F (I) · Dm (vi) · Bb (IV) · C (V)",
    dungeon: "Am (i) · F (VI) · Dm (iv) · E (V)",
    victory: "C (I) · G7 → C (V7 → I)",
    "adaptive-overworld": "C (I) · Am (vi) · F (IV) · G (V)",
    lullaby: "F (I) · C/E (V) · Dm (vi) · Bb (IV) · F (I) · C (V) · Bb (IV) · C7 (V7)",
  };
  for (const [name, spec] of Object.entries(SONG_PRESETS)) {
    const rep = buildSongReport(parseSongSpec(structuredClone(spec)));
    assert.ok(harmonyText(rep.song).includes(expect[name]), `${name}: ${harmonyText(rep.song)}`);
    const bad = rep.findings.filter((f) => f.level !== "info");
    assert.deepEqual(bad, [], `${name}: ${bad.map((f) => f.text).join("; ")}`);
    close(rep.render.loudness, -18, 0.3);
  }
});

test("looping songs render exactly to their end and carry the loop start", () => {
  const spec = parseSongSpec(tinySong({ loop: 1 }));
  const r = renderSongSpec(spec);
  assert.equal(r.samples.length, Math.round(4 * 44100));
  close(r.loopStart!, 2, 1e-9);
  const wav = decodeWav(buildSongExport(spec, "t", { format: "wav" })[0].data);
  assert.deepEqual(wav.loop, { start: 2 * 44100, end: 4 * 44100 - 1 });
  const jingle = renderSongSpec(parseSongSpec(tinySong({ loop: false })));
  assert.equal(jingle.loopStart, null);
  const muted = renderSongSpec(spec, { mute: ["drums"] });
  assert.equal(muted.gainDb, r.gainDb, "muting keeps the full-mix level");
});

test("MIDI export: a track per instrument, every note on and off", () => {
  const spec = parseSongSpec(tinySong());
  const mid = buildSongExport(spec, "t", { format: "midi" })[0].data;
  assert.equal(mid.toString("ascii", 0, 4), "MThd");
  assert.equal(mid.readUInt16BE(10), 3, "tempo track + 2 instruments");
  let on = 0;
  let off = 0;
  for (let i = 14; i < mid.length - 2; i++) {
    if ((mid[i] & 0xf0) === 0x90 && mid[i + 2] > 0 && mid[i + 1] < 128) on++;
    if ((mid[i] & 0xf0) === 0x80 && mid[i + 2] === 0 && mid[i + 1] < 128) off++;
  }
  assert.ok(on >= 15 && off >= 15, `on ${on} off ${off}`);
});

test("workspace keeps songs and sounds apart", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tonequill-test-"));
  const ws = new Workspace(dir);
  await ws.saveSong("music/theme", newSongDoc(tinySong()));
  await ws.save("music/click", newDoc(structuredClone(PRESETS["ui-click"])));
  assert.equal(ws.kindOf("music/theme"), "song");
  assert.equal(ws.kindOf("music/click"), "sfx");
  await assert.rejects(ws.saveSong("music/click", newSongDoc(tinySong())), /already a sound effect/);
  await assert.rejects(ws.load("music/theme"), /is a song/);
  const list = await ws.list();
  assert.deepEqual(list.map((s) => [s.name, s.kind]), [["music/click", "sfx"], ["music/theme", "song"]]);
  const doc = await ws.loadSong("music/theme");
  doc.spec.tempo = 90;
  await ws.saveSong("music/theme", doc);
  assert.ok(await ws.undo("music/theme"));
  assert.equal((await ws.loadSong("music/theme")).spec.tempo, 120);
  await rm(dir, { recursive: true, force: true });
});

test("songs play workspace sounds: live links, root from the sound, rename follows", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tonequill-test-"));
  const ws = new Workspace(dir);
  await ws.save("drums/kick", newDoc(structuredClone(RECIPES.kick)));
  const pluck: SfxSpec = {
    category: "ui",
    layers: [{ name: "p", wave: "saw", freq: "A3", env: { attack: 0.002, decay: 0.3, sustain: 0, release: 0.05 } }],
    master: { fx: [{ type: "lowpass", cutoff: 2000 }] },
  };
  await ws.save("synth/pluck", newDoc(pluck));
  const spec = tinySong({
    instruments: { lead: { sound: "synth/pluck" }, drums: { drums: { k: { sound: "drums/kick" }, h: { recipe: "hihat-closed", gain: -10 }, s: { recipe: "snare" } } } },
  });
  assert.throws(() => parseSongSpec(structuredClone(spec)), /instruments\.lead\.sound: no sound effect "synth\/pluck"/);
  await ws.saveSong("music/theme", newSongDoc(spec, await ws.songSounds(spec)));

  const doc = await ws.loadSong("music/theme");
  assert.deepEqual([...doc.sounds.keys()].sort(), ["drums/kick", "synth/pluck"]);
  const rep = buildSongReport(doc.spec, doc.sounds);
  assert.equal(rep.song.instruments.lead.root, 57, "the sound's own note is the root");
  assert.equal(rep.song.instruments.lead.fx[0]?.type, "lowpass", "master fx become channel fx");
  assert.match(songHeadline("music/theme", doc.spec, rep.song), /lead \(sound synth\/pluck at A3\).*drums \(kit, k=drums\/kick\)/);
  assert.deepEqual(rep.findings.filter((f) => f.level === "error"), []);
  assert.deepEqual(await ws.songsUsing("drums/kick"), ["music/theme"]);

  // Editing the kick changes the song.
  const kick = await ws.load("drums/kick");
  kick.spec = structuredClone(RECIPES.snare);
  await ws.save("drums/kick", kick);
  const after = await ws.loadSong("music/theme");
  const a = rep.render.samples;
  const b = buildSongReport(after.spec, after.sounds).render.samples;
  assert.ok(a.some((v, i) => Math.abs(v - b[i]) > 1e-3), "the edited sound reaches the song");

  // Renames follow; the song still loads.
  await ws.rename("drums/kick", "drums/thump");
  assert.deepEqual(await ws.moveSoundRefs("drums/kick", "drums/thump"), ["music/theme"]);
  assert.equal((await ws.loadSong("music/theme")).spec.instruments.drums.drums?.k.sound, "drums/thump");

  // A missing sound is named when the song is read.
  await ws.remove("synth/pluck");
  await assert.rejects(ws.loadSong("music/theme"), /no sound effect "synth\/pluck"/);
  await rm(dir, { recursive: true, force: true });
});

// ---------- plucked strings, instruments, humanize ----------

/** Frequency from the autocorrelation peak near f0 (parabolic refinement), over from…from+0.3 s. */
function acPitch(x: Float32Array, sr: number, f0: number, from = 0.3): number {
  const a = Math.round(from * sr);
  const n = Math.round(0.3 * sr);
  const ac = (lag: number) => {
    let sum = 0;
    for (let i = a; i < a + n; i++) sum += x[i] * x[i + lag];
    return sum;
  };
  let best = Math.floor(sr / (f0 * 1.06));
  let bv = -Infinity;
  for (let lag = best; lag <= Math.ceil(sr / (f0 / 1.06)); lag++) {
    const v = ac(lag);
    if (v > bv) [bv, best] = [v, lag];
  }
  const y0 = ac(best - 1);
  const y2 = ac(best + 1);
  return sr / (best + (y0 - y2) / (2 * (y0 - 2 * bv + y2)));
}

test("string: in tune across the range, rings for its decay, plays its decay without a length", () => {
  const level = (x: Float32Array, t: number) => {
    let e = 0;
    for (let i = Math.round(t * 44100); i < Math.round((t + 0.05) * 44100); i++) e += x[i] * x[i];
    return 10 * Math.log10(e + 1e-20);
  };
  for (const note of ["E2", "A3", "A4", "A6"]) {
    for (const brightness of [0.1, 0.9]) {
      const r = renderSpec({ category: "ui", layers: [{ wave: "string", freq: note, string: { decay: 2, brightness } }], master: { level: { mode: "off" } } });
      const cents = 1200 * Math.log2(acPitch(r.samples, r.sampleRate, noteToFreq(note)) / noteToFreq(note));
      assert.ok(Math.abs(cents) < 2, `${note} b${brightness}: ${cents.toFixed(2)} cents`);
      const drop = level(r.samples, 0.2) - level(r.samples, 1.2);
      assert.ok(drop > 24 && drop < 42, `${note} b${brightness}: ${drop.toFixed(1)} dB in a second (decay 2 s: about 30)`);
      close(r.samples.length / r.sampleRate, 2, 0.15, "no length: plays for its decay");
    }
  }
  const glide = renderSpec({ category: "ui", layers: [{ wave: "string", freq: [[0, "A3"], [0.3, "A3"], [0.4, "E4", "lin"]], length: 1 }], master: { level: { mode: "off" } } });
  close(acPitch(glide.samples, 44100, 329.63, 0.5), 329.63, 1, "the string bends with freq");
  assert.throws(() => parseSpec({ layers: [{ wave: "saw", length: 0.2, string: { decay: 1 } }] }), /string: applies to wave "string"/);
});

test("every melodic instrument plays a phrase cleanly", () => {
  for (const name of Object.keys(MELODIC)) {
    const low = name.includes("bass") ? ["C2", "E2", "G2", "C3"] : ["C4", "E4", "G4", "C5"];
    const spec = parseSongSpec({
      tempo: 110,
      key: "C major",
      instruments: { x: { preset: name } },
      patterns: { A: { x: [`${low[0]} - - - ${low[1]} - - - ${low[2]} - - - ${low[3]} - - -`] } },
      sequence: ["A"],
    });
    const rep = buildSongReport(spec);
    const errors = rep.findings.filter((f) => f.level === "error");
    assert.deepEqual(errors, [], name);
    assert.ok(rep.render.channels[0].peakDb > -30, `${name} is audible: ${rep.render.channels[0].peakDb}`);
  }
});

test("humanize: small, stable offsets per note; the written notes stay on the grid", () => {
  const base = tinySong();
  const tight = resolveSong(parseSongSpec(structuredClone(base)));
  const loose = resolveSong(parseSongSpec({ ...structuredClone(base), humanize: { time: 10, velocity: 2 }, instruments: { lead: { preset: "chip-lead" }, drums: { preset: "chip-kit", humanize: { time: 3 } } } }));
  assert.deepEqual(loose.events.map((e) => e.time), tight.events.map((e) => e.time), "written times unchanged");
  const lead = loose.events.filter((e) => e.channel === "lead");
  const drums = loose.events.filter((e) => e.channel === "drums");
  assert.ok(lead.every((e) => Math.abs(e.nudge) <= 0.010 && Math.abs(e.velocity) <= 2), "within ±10 ms and ±2 dB");
  assert.ok(lead.some((e) => Math.abs(e.nudge) > 0.002), "it moves notes");
  assert.ok(drums.every((e) => Math.abs(e.nudge) <= 0.003 && e.velocity === tight.events.find((t) => t.channel === "drums" && t.step === e.step)!.velocity), "per-instrument override");
  const again = resolveSong(parseSongSpec({ ...structuredClone(base), humanize: { time: 10, velocity: 2 }, instruments: { lead: { preset: "chip-lead" }, drums: { preset: "chip-kit", humanize: { time: 3 } } } }));
  assert.deepEqual(again.events.map((e) => [e.nudge, e.velocity]), loose.events.map((e) => [e.nudge, e.velocity]), "deterministic");
  assert.equal(harmonyText(loose), harmonyText(tight));
  const a = renderSong(tight).samples;
  const b = renderSong(loose).samples;
  assert.ok(a.some((v, i) => Math.abs(v - b[i]) > 1e-3), "and it is heard");
});

// ---------- voices ----------

test("formant: each vowel puts the energy where its formants are; points morph", () => {
  // Share of a saw's energy above 1.5 kHz (F2 of e and i) and between 500 and 900 Hz (F1 of a, o).
  const share = (vowel: unknown) => {
    const r = renderSpec({ category: "other", layers: [{ wave: "saw", freq: 110, length: 0.4, fx: [{ type: "formant", vowel }] }], master: { level: { mode: "off" } } } as SfxSpec);
    const m = spectrumAt(r.samples, Math.round(0.2 * 44100), 4096, 4096);
    const bin = (hz: number) => Math.round((hz * 4096) / 44100);
    let all = 0;
    let high = 0;
    let f1 = 0;
    for (let k = 1; k < 2048; k++) {
      const e = m[k] * m[k];
      all += e;
      if (k >= bin(1500)) high += e;
      if (k >= bin(500) && k <= bin(900)) f1 += e;
    }
    return { high: high / all, f1: f1 / all };
  };
  const [a, e, i, o, u] = ["a", "e", "i", "o", "u"].map(share);
  assert.ok(i.high > u.high * 3 && e.high > o.high * 3, `front vowels are brighter: i ${i.high} u ${u.high} e ${e.high} o ${o.high}`);
  assert.ok(a.f1 > i.f1 * 3 && o.f1 > u.f1 * 2, `open vowels have a high F1: a ${a.f1} i ${i.f1} o ${o.f1} u ${u.f1}`);
  const morph = share([[0, "u"], [0.4, "a"]]);
  assert.ok(morph.f1 > u.f1, "a morph moves toward a");
  assert.throws(() => parseSpec({ layers: [{ wave: "saw", length: 0.1, fx: [{ type: "formant", vowel: "y" }] }] }), /"y" is not a vowel/);
});

test("dialogue lines: syllables per letter, pauses, intonation; the Godot script uses the same tables", () => {
  const plan = planLine("Hi, you? Ok!", 5, 1, 10);
  assert.deepEqual(plan.map((b) => b.char).join(""), "hiyouok");
  assert.deepEqual(plan.map((b) => Math.round(b.time * 10)), [0, 1, 6, 7, 8, 15, 16], "a comma is 3 steps, a question mark 5, a space 1");
  assert.deepEqual(plan.map((b) => b.index), [104 % 5, 2, 121 % 5, 3, 4, 3, 107 % 5], "vowels a e i o u are syllables 1–5");
  const st = (c: string) => ((((c.codePointAt(0)! * 3) % 5) - 2) * 0.5);
  assert.deepEqual(plan.slice(2, 5).map((b) => b.semitones), [st("y") + 1, st("o") + 2, st("u") + 3], "a question rises");
  assert.equal(plan[1].semitones, st("i"), "a comma ends no sentence");
  assert.deepEqual(plan.slice(5).map((b) => b.gainDb), [2, 2], "an exclamation is louder");
  assert.equal(planLine("Bye.", 4, 1).at(-1)!.semitones, st("e") - 1, "a statement falls at the end");
  assert.deepEqual(planLine("Hi, you? Ok!", 5, 1, 10), plan, "deterministic");

  const line = renderLine(PRESETS["voice-beep"], "Hello there!");
  assert.equal(line.blips.length, 10);
  assert.ok(line.duration > 0.5 && line.duration < 1, `${line.duration} s at 20 characters per second`);
  assert.ok(line.samples.some((v) => Math.abs(v) > 0.05));

  for (const [k, v] of Object.entries(PAUSES)) {
    const gd = JSON.stringify(k).replace(/^"|"$/g, "");
    assert.ok(VOICE_SCRIPT.includes(`"${gd}": ${v}`), `tonequill_voice.gd pauses ${JSON.stringify(k)}`);
  }
});

test("godot-voice: the syllables, a randomizer with the voice settings, and the script", () => {
  const files = buildExport(parseSpec(structuredClone(PRESETS["voice-chirpy"])), "npc/bob", { format: "godot-voice" });
  assert.deepEqual(files.map((f) => f.path), [...Array.from({ length: 8 }, (_, i) => `npc/bob_${i + 1}.wav`), "npc/bob.tres", "npc/tonequill_voice.gd"]);
  const tres = files[8].data.toString();
  assert.match(tres, /metadata\/tonequill_voice = \{\n"rate": 18\.0,\n"variance": 1\.5\n\}/);
  assert.match(tres, /random_pitch = 1\.0/, "pitch comes from the letters, not from random");
  assert.match(files[9].data.toString(), /func say\(text: String\) -> void:/);
  assert.throws(() => buildExport(parseSpec(structuredClone(PRESETS["voice-chirpy"])), "v", { format: "godot-voice", variations: [1, 2] }), /needs every variation/);
  const saved = docFromJSON(JSON.parse(stringifySpec(docToJSON(newDoc(structuredClone(PRESETS["voice-chirpy"]))))));
  assert.deepEqual(saved.spec.voice, { rate: 18, variance: 1.5 }, "the voice settings survive a save");
});

// ---------- versions (A/B) ----------

test("versions: newest first, readable, restorable (and the restore can be undone)", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tonequill-test-"));
  const ws = new Workspace(dir);
  try {
    await ws.save("ui/coin", newDoc(structuredClone(PRESETS.coin)));
    assert.deepEqual(await ws.versions("ui/coin"), []);
    const d = await ws.load("ui/coin");
    d.spec.master = { ...(d.spec.master ?? {}), pitch: 5 };
    await ws.save("ui/coin", d);
    await new Promise((r) => setTimeout(r, 5));
    d.spec.master = { ...(d.spec.master ?? {}), pitch: 7 };
    await ws.save("ui/coin", d);
    const versions = await ws.versions("ui/coin");
    assert.equal(versions.length, 2);
    assert.ok(versions[0].at >= versions[1].at, "newest first");
    const before = (await ws.readVersion("ui/coin", versions[0].id)) as { master?: { pitch?: number } };
    assert.equal(before.master?.pitch, 5, "-1 is what the last save replaced");
    await assert.rejects(ws.readVersion("ui/coin", "../../coin.sfx.json"), /No version/);

    await ws.restoreVersion("ui/coin", versions[1].id);
    assert.equal((await ws.load("ui/coin")).spec.master?.pitch, undefined, "the original is back");
    assert.equal((await ws.versions("ui/coin")).length, 3, "the replaced current went to history");
    assert.ok(await ws.undo("ui/coin"));
    assert.equal((await ws.load("ui/coin")).spec.master?.pitch, 7, "undo brings it back");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("specDiff names layers and bars, skips stamps, and stops at a limit", () => {
  const a = { updated: "x", category: "ui", layers: [{ name: "body", wave: "square", freq: 440, env: { decay: 0.2 } }, { name: "tail", wave: "noise" }] };
  const b = { updated: "y", category: "ui", layers: [{ name: "body", wave: "square", freq: [[0, 440], [0.1, 880]], env: { decay: 0.3 } }], master: { pitch: 2 } };
  assert.deepEqual(specDiff(a, b), [
    { path: "layers.body.freq", from: "440", to: "[[0,440],[0.1,880]]" },
    { path: "layers.body.env.decay", from: "0.2", to: "0.3" },
    { path: "layers.tail", from: '{"name":"tail","wave":"noise"}', to: "—" },
    { path: "master", from: "—", to: '{"pitch":2}' },
  ]);
  const song = (bar3: string) => ({ tempo: 120, patterns: { A: { lead: ["C5 - - -", "D5 - - -", bar3] } } });
  assert.deepEqual(specDiff(song("E5 - - -"), song("G5 - - -")), [{ path: "patterns.A.lead.2", from: '"E5 - - -"', to: '"G5 - - -"' }]);
  assert.equal(specDiff({ x: Array.from({ length: 60 }, (_, i) => `${i}`) }, { x: Array.from({ length: 60 }, (_, i) => `${i}!`) }, 5).length, 5);
});

// ---------- pattern variations ----------

test("patterns made from patterns: bars, drop, transpose, degrees in key, set lines and bars", () => {
  const A = {
    lead: ["C5 - E5 - G5 - E5 - C5 - - - . . . .", "D5 - F5 - A5 - F5 - D5 - - - . . . ."],
    bass: ["C3 - - - - - - - G2 - - - - - - -", "D3 - - - - - - - A2 - - - - - - -"],
    drums: ["k . h . s . h . k . h . s . h .", "k . h . s . h . k . h . s . s s"],
  };
  const spec = parseSongSpec({
    tempo: 120,
    key: "C major",
    instruments: { lead: { preset: "chip-lead" }, bass: { preset: "chip-bass" }, drums: { preset: "chip-kit" } },
    patterns: {
      A,
      up: { from: "A", degrees: 2 },
      oct: { from: "A", transpose: { lead: 12 } },
      tail: { from: "A", bars: [2, 2], drop: ["drums"] },
      end: { from: "up", set: { "lead:2": "B5 - - - G5 - - - C6 - - - - - - -" } },
      unused: { from: "A", transpose: -12 },
    },
    sequence: ["A", "up", "oct", "tail", "end"],
  });
  const song = resolveSong(spec);
  const lead = (bar: number) => song.events.filter((e) => e.channel === "lead" && e.bar === bar).map((e) => noteName(e.midis[0], song.key)).join(" ");
  assert.equal(lead(2), "E5 G5 B5 G5 E5", "a third up along C major");
  assert.equal(lead(3), "F5 A5 C6 A5 F5");
  assert.equal(lead(4), "C6 E6 G6 E6 C6", "only the lead an octave up");
  assert.equal(song.events.find((e) => e.channel === "bass" && e.bar === 4)!.midis[0], song.events.find((e) => e.channel === "bass" && e.bar === 0)!.midis[0]);
  assert.equal(lead(6), "D5 F5 A5 F5 D5", "bar 2 of A alone");
  assert.equal(song.events.filter((e) => e.channel === "drums" && e.bar === 6).length, 0, "drums dropped");
  assert.equal(lead(8), "B5 G5 C6", "set rewrote one bar of a made pattern");
  assert.equal(lead(7), "E5 G5 B5 G5 E5", "the other bar kept");
  assert.equal(song.bars, 9);
  assert.match(harmonyText(song), /3–4 up: Em \(iii\) · F \(IV\)/);

  const rep = buildSongReport(spec);
  const unused = rep.findings.filter((f) => /is not in the sequence/.test(f.text)).map((f) => f.text);
  assert.deepEqual(unused, ['pattern "unused" is not in the sequence.'], "A counts as played through the patterns made from it");

  const bad: [Record<string, unknown>, RegExp][] = [
    [{ x: { from: "y" }, y: { from: "x" } }, /made from each other in a circle: x → y → x|y → x → y/],
    [{ x: { from: "Z" } }, /patterns\.x\.from: no pattern "Z"/],
    [{ x: { from: "A", bars: [2, 3] } }, /patterns\.x\.bars: "A" has 2 bar\(s\)/],
    [{ x: { from: "A", transpose: { drums: 2 } } }, /drums have no pitch to move/],
    [{ x: { from: "A", set: { lead: "C5 - - - - - - - - - - - - - - -" } } }, /set\.lead: has 1 bar\(s\); this pattern has 2/],
    [{ x: { from: "A", set: { "lead:3": "C5 - - - - - - - - - - - - - - -" } } }, /this pattern has bars 1…2/],
    [{ x: { from: "A", drop: ["lead", "bass", "drums"] } }, /nothing is left to play/],
    [{ x: { from: "A", transpos: 2 } }, /Unrecognized key: "transpos"/],
  ];
  for (const [extra, re] of bad) {
    assert.throws(() => parseSongSpec({ ...structuredClone(spec), patterns: { A, ...extra }, sequence: ["A"] }), re, JSON.stringify(extra));
  }
  assert.throws(() => parseSongSpec({ ...structuredClone(spec), key: undefined, patterns: { A, x: { from: "A", degrees: 1 } }, sequence: ["x"] }), /degrees: steps along the key need the song's key/);
});

// ---------- recorded samples ----------

/** A test recording: sine at freq for seconds, fading out linearly (so reversing it is audible). */
function toneSample(name: string, freq: number, seconds: number, sampleRate = 48000): SampleData {
  const data = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < data.length; i++) data[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / sampleRate) * (1 - i / data.length);
  return { name, sampleRate, data, channels: 1, loop: null };
}

/** Frequency from zero crossings between two times. */
function crossingsHz(x: Float32Array, sr: number, from: number, to: number): number {
  let n = 0;
  for (let i = Math.round(from * sr) + 1; i < Math.round(to * sr); i++) if (x[i - 1] < 0 !== x[i] < 0) n++;
  return n / 2 / (to - from);
}

const rmsAt = (x: Float32Array, sr: number, from: number, to: number) => {
  let e = 0;
  const a = Math.round(from * sr);
  const b = Math.round(to * sr);
  for (let i = a; i < b; i++) e += x[i] * x[i];
  return Math.sqrt(e / Math.max(1, b - a));
};

test("sample layers: pitch, length, slices, reverse, loop and a take per variation", () => {
  const lib = new Map([["tones/a4", toneSample("tones/a4", 440, 0.5)], ["tones/e5", toneSample("tones/e5", 659.26, 0.5)]]);
  setSampleSource((n) => lib.get(n) ?? null);
  try {
    const one = (layer: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      renderSpec({ category: "ui", layers: [layer], master: { level: { mode: "off" } }, ...extra } as SfxSpec);

    const plain = one({ sample: "tones/a4" });
    close(crossingsHz(plain.samples, plain.sampleRate, 0.05, 0.3), 440, 3, "plays at its own pitch (48 kHz file, 44.1 kHz render)");
    close(plain.samples.length / plain.sampleRate, 0.5, 0.06, "the whole recording");

    const up = one({ sample: "samples/tones/a4.wav", pitch: 12 });
    close(crossingsHz(up.samples, up.sampleRate, 0.02, 0.15), 880, 6, "an octave up");
    close(up.samples.length / up.sampleRate, 0.25, 0.06, "twice as fast, half as long");

    const slice = one({ sample: { file: "tones/a4", from: 0.1, to: 0.2 } });
    close(slice.samples.length / slice.sampleRate, 0.1, 0.05);

    const fwd = one({ sample: "tones/a4" });
    const rev = one({ sample: { file: "tones/a4", reverse: true } });
    assert.ok(rmsAt(fwd.samples, 44100, 0.02, 0.1) > rmsAt(fwd.samples, 44100, 0.35, 0.45), "the recording fades out");
    assert.ok(rmsAt(rev.samples, 44100, 0.02, 0.1) < rmsAt(rev.samples, 44100, 0.35, 0.45), "reversed, it fades in");

    const held = one({ sample: { file: "tones/a4", from: 0.05, to: 0.1, loop: true }, length: 1.5 });
    assert.ok(rmsAt(held.samples, 44100, 1.2, 1.4) > 0.1, "a loop holds as long as the gate");
    assert.throws(() => one({ sample: { file: "tones/a4", loop: true } }), /length: required for a looping sample/);

    const takes = parseSpec({ category: "ui", variations: 4, seed: 3, layers: [{ sample: { pick: ["tones/a4", "tones/e5"] } }] });
    const hz = [1, 2, 3, 4].map((v) => Math.round(crossingsHz(renderSpec(takes, v).samples, 44100, 0.05, 0.3)));
    assert.ok(hz.some((f) => Math.abs(f - 440) < 5) && hz.some((f) => Math.abs(f - 659) < 6), `a take per variation: ${hz}`);
    assert.deepEqual(sampleRefs(takes), ["tones/a4", "tones/e5"]);

    assert.throws(() => parseSpec({ layers: [{ sample: "nope" }] }), /layers\.0\.sample: no sample "nope"/);
    assert.throws(() => parseSpec({ layers: [{ sample: "tones/a4", freq: 220 }] }), /freq: does not apply to a sample layer/);
    assert.throws(() => parseSpec({ layers: [{ sample: "tones/a4", wave: "sine" }] }), /give wave or sample, not both/);
    assert.throws(() => parseSpec({ layers: [{ length: 0.2 }] }), /wave: required/);

    // A sampled instrument in a song: root says what note the recording is.
    const song = renderSongSpec({
      tempo: 120,
      instruments: { keys: { layers: [{ sample: { file: "tones/a4", from: 0, to: 0.4, loop: true } }], root: "A4" } },
      patterns: { A: { keys: ["A5 - - - - - - - . . . . . . . ."] } },
      sequence: ["A"],
      stereo: false,
      loop: false,
    } as never);
    close(crossingsHz(song.samples, song.sampleRate, 0.1, 0.8), 880, 8, "A5 from an A4 recording");
  } finally {
    setSampleSource(() => null);
  }
});

test("workspace samples: import a pack, list, reload on change", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tonequill-test-"));
  const pack = path.join(dir, "..", `pack-${path.basename(dir)}`);
  await mkdir(path.join(pack, "Wood Floor"), { recursive: true });
  const wav = (f: number) => encodeWav(toneSample("x", f, 0.2, 44100).data, 44100, 16);
  await writeFile(path.join(pack, "Wood Floor", "Step 01.wav"), wav(300));
  await writeFile(path.join(pack, "Wood Floor", "Step 02.WAV"), wav(320));
  await writeFile(path.join(pack, "readme.txt"), "not audio");
  const ws = new Workspace(dir);
  setSampleSource(ws.sampleSource());
  try {
    assert.deepEqual(await ws.importSamples(pack, "steps"), ["steps/wood-floor/step-01", "steps/wood-floor/step-02"]);
    await assert.rejects(ws.importSamples(pack, "steps"), /already exists/);
    assert.deepEqual((await ws.listSamples()).map((x) => [x.name, x.channels, Math.round(x.duration * 10) / 10]), [
      ["steps/wood-floor/step-01", 1, 0.2],
      ["steps/wood-floor/step-02", 1, 0.2],
    ]);
    const spec = parseSpec({ category: "footstep", layers: [{ sample: "steps/wood-floor/step-01" }] });
    const before = renderSpec(spec).samples;
    const stamp = ws.sampleStamp(sampleRefs(spec));
    await new Promise((r) => setTimeout(r, 20));
    await writeFile(ws.sampleFile("steps/wood-floor/step-01"), encodeWav(toneSample("x", 600, 0.3, 44100).data, 44100, 16));
    assert.notEqual(ws.sampleStamp(sampleRefs(spec)), stamp, "the stamp follows the file");
    const after = renderSpec(spec).samples;
    assert.ok(after.length > before.length, "the new recording is used");
    await assert.rejects(ws.save("samples/oops", newDoc(structuredClone(PRESETS.coin))), /holds recorded samples/);
    assert.deepEqual((await ws.list()).map((x) => x.name), [], "samples are not listed as sounds");
  } finally {
    setSampleSource(() => null);
    await rm(dir, { recursive: true, force: true });
    await rm(pack, { recursive: true, force: true });
  }
});

// ---------- adaptive music ----------

test("adaptive: stems add up to the mix, clips play at main's gain, levels get louder", () => {
  const spec = parseSongSpec(structuredClone(SONG_PRESETS["adaptive-overworld"]));
  const clips = renderClips(spec, undefined, { stems: true });
  assert.deepEqual(clips.map((c) => [c.name, c.next]), [["main", null], ["battle", null], ["fill", "battle"]]);
  for (const c of clips) {
    const r = c.render;
    assert.equal(r.gainDb, clips[0].render.gainDb, `${c.name} uses main's gain`);
    assert.deepEqual(r.stems.map((st) => st.name), ["base", "drums", "lead"]);
    for (const ch of [0, 1]) {
      const mix = ch ? r.stereo!.r : r.stereo!.l;
      let err = 0;
      for (let i = 0; i < mix.length; i++) err = Math.max(err, Math.abs(r.stems.reduce((sum, st) => sum + st.channels[ch][i], 0) - mix[i]));
      assert.ok(err < 1e-3, `${c.name} channel ${ch}: stems differ from the mix by ${err}`);
    }
  }
  const rep = buildSongReport(spec);
  assert.deepEqual(rep.levels.map((l) => l.name), ["calm", "explore", "full"]);
  assert.ok(rep.levels[0].loudness < rep.levels[2].loudness - 3, rep.levels.map((l) => l.loudness).join(" "));
  close(rep.levels[2].loudness, rep.render.loudness, 0.05, "all stems = the mix");
  assert.equal(rep.clips[1].song.loopStart, null, "the fill is a one-shot");
});

test("adaptive: validation and transition rules", () => {
  const base = () => structuredClone(SONG_PRESETS["chip-adventure"]) as Record<string, unknown>;
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ stems: { b: ["bass"] } }, /stems: every instrument needs a stem; missing: lead, arp, drums/],
    [{ stems: { a: ["bass", "lead"], b: ["lead", "arp", "drums"] } }, /"lead" is already in stem "a"/],
    [{ intensity: { x: [] } }, /add stems first/],
    [{ stems: { all: ["bass", "lead", "arp", "drums"] }, intensity: { x: ["drums"] } }, /intensity\.x: no stem "drums"/],
    [{ clips: { main: { sequence: ["A"] } } }, /"main" is the song's own sequence/],
    [{ clips: { b: { sequence: ["Z"] } } }, /clips\.b\.sequence\.0: no pattern "Z"/],
    [{ clips: { b: { sequence: ["A"], next: "main" } } }, /only a clip that ends/],
    [{ clips: { b: { sequence: ["A"] } }, transitions: [{ to: "b", via: "b" }] }, /"b" loops; a clip played in between needs loop false/],
    [{ transitions: [{ to: "nope" }] }, /transitions\.0\.to: no clip "nope"/],
  ];
  for (const [extra, re] of bad) assert.throws(() => parseSongSpec({ ...base(), ...extra }), re, JSON.stringify(extra));

  const spec = parseSongSpec({
    ...base(),
    clips: { b: { sequence: ["A"] }, f: { sequence: ["A"], loop: false } },
    transitions: [{ to: "b", via: "f" }, { from: "b", start: "same" }, { from: "b", to: "main", at: "beat", fade: "none" }],
  });
  const ad = adaptiveOf(spec);
  assert.deepEqual(transitionFor(ad, "main", "b"), { from: "any", to: "b", at: "bar", start: "start", fade: "out", beats: 1, via: "f" });
  assert.equal(transitionFor(ad, "b", "main").at, "beat", "from → to beats from → any");
  assert.equal(transitionFor(ad, "b", "f").start, "same");
  assert.equal(transitionFor(ad, "f", "main").fade, "out", "the default");
  const rep = buildSongReport(spec);
  assert.ok(rep.findings.some((f) => /clip "f" ends and has no next/.test(f.text)) === false, "a via clip is not a dead end");
});

test("adaptive: godot-adaptive writes stems, clips, transitions and the scripts", () => {
  const spec = parseSongSpec(structuredClone(SONG_PRESETS["adaptive-overworld"]));
  const files = buildSongExport(spec, "music/world", { format: "godot-adaptive", resDir: "res://audio/" });
  const names = files.map((f) => f.path);
  assert.deepEqual(names.filter((n) => n.endsWith(".wav")), [
    "music/world_main_base.wav", "music/world_main_drums.wav", "music/world_main_lead.wav",
    "music/world_battle_base.wav", "music/world_battle_drums.wav", "music/world_battle_lead.wav",
    "music/world_fill_base.wav", "music/world_fill_drums.wav", "music/world_fill_lead.wav",
  ]);
  assert.ok(names.includes("music/tonequill_clip.gd") && names.includes("music/tonequill_music.gd"));
  const tres = files.find((f) => f.path === "music/world.tres")!.data.toString();
  assert.match(tres, /^\[gd_resource type="AudioStreamInteractive" format=3\]/);
  assert.match(tres, /\[ext_resource type="Script" path="res:\/\/audio\/music\/tonequill_clip\.gd" id="clip_script"\]/);
  assert.match(tres, /stream_1\/volume = -80\.0/, "stems outside the first level start silent");
  assert.match(tres, /bpm = 140\.0\nbeat_count = 32\nbar_beats = 4\nlooping = true/);
  assert.match(tres, /clip_2\/name = &"fill"\nclip_2\/stream = SubResource\("clip_2"\)\nclip_2\/auto_advance = 1\nclip_2\/next_clip = 1/);
  assert.match(tres, /Vector2i\(-1, 1\): \{\n"fade_beats": 1\.0,\n"fade_mode": 2,\n"filler_clip": 2,\n"from_time": 2,\n"to_time": 1,\n"use_filler_clip": true\n\}/);
  assert.match(tres, /metadata\/tonequill_levels = PackedStringArray\("calm", "explore", "full"\)/);
  const wav = decodeWav(files[0].data);
  assert.equal(wav.channels, 2);
  assert.equal(wav.loop?.start, 0);

  // Stems without clips: one AudioStreamSynchronized, relative paths outside a Godot project.
  const stemsOnly = parseSongSpec({ ...structuredClone(SONG_PRESETS["chip-adventure"]), stems: { band: ["lead", "arp", "bass"], drums: ["drums"] } });
  const plain = buildSongExport(stemsOnly, "theme", { format: "godot-adaptive" });
  assert.deepEqual(plain.map((f) => f.path), ["theme_band.wav", "theme_drums.wav", "theme.tres", "tonequill_music.gd"]);
  assert.match(plain[2].data.toString(), /^\[gd_resource type="AudioStreamSynchronized" format=3\]\n\n\[ext_resource type="AudioStream" path="theme_band\.wav" id="1_wav"\]/);
  assert.throws(() => buildSongExport(parseSongSpec(structuredClone(SONG_PRESETS["chip-adventure"])), "t", { format: "godot-adaptive" }), /needs stems or clips/);
});

// ---------- stereo ----------

const oneVoice = (over: Record<string, unknown> = {}, inst: Record<string, unknown> = {}) => ({
  tempo: 120,
  instruments: { lead: { preset: "chip-square", ...inst } },
  patterns: { A: { lead: ["C5 - - - . . . . . . . . . . . ."] } },
  sequence: ["A"],
  loop: false,
  ...over,
});
const energy = (x: Float32Array, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return s;
};

test("stereo: pan places a part, center is identical on both sides, mono renders one channel", () => {
  const left = renderSongSpec(parseSongSpec(oneVoice({}, { pan: -1 })));
  assert.ok(left.stereo);
  assert.ok(energy(left.stereo!.r) < 1e-9 * energy(left.stereo!.l), "hard left leaves the right side silent");
  const center = renderSongSpec(parseSongSpec(oneVoice()));
  assert.deepEqual(center.stereo!.l, center.stereo!.r);
  close(center.width, 0, 1e-9);
  const mono = renderSongSpec(parseSongSpec(oneVoice({ stereo: false })));
  assert.equal(mono.stereo, null);
  close(mono.gainDb, center.gainDb, 0.05, "a centered stereo part is as loud as the same part in mono");
  const wav = decodeWav(buildSongExport(parseSongSpec(oneVoice({ stereo: false })), "m", { format: "wav" })[0].data);
  assert.equal(wav.channels, 1);
});

test("stereo: ping-pong echoes alternate sides; reverb width 0 is mono", () => {
  const sr = 44100;
  const pp = renderSongSpec(
    parseSongSpec(oneVoice({}, { preset: "pluck", fx: [{ type: "delay", time: 0.5, feedback: 0.6, mix: 0.8, pingpong: true }] })),
  ).stereo!;
  const win = (t: number) => [Math.round((t + 0.02) * sr), Math.round((t + 0.2) * sr)] as const;
  const [a1, b1] = win(0.5);
  const [a2, b2] = win(1.0);
  assert.ok(energy(pp.l, a1, b1) > 4 * energy(pp.r, a1, b1), "first echo on the left");
  assert.ok(energy(pp.r, a2, b2) > 4 * energy(pp.l, a2, b2), "second echo on the right");
  const narrow = renderSongSpec(parseSongSpec(oneVoice({}, { fx: [{ type: "reverb", mix: 0.5, width: 0 }] }))).stereo!;
  for (let i = 0; i < narrow.l.length; i += 997) close(narrow.l[i], narrow.r[i], 1e-6);
  const wide = renderSongSpec(parseSongSpec(oneVoice({}, { fx: [{ type: "reverb", mix: 0.5, width: 1 }] })));
  assert.ok(wide.width > 0.05, `a wide reverb adds side signal (${wide.width})`);
});

test("stereo: WAV export has two channels and the loop points in frames; MIDI carries pan", () => {
  const spec = parseSongSpec(tinySong({ loop: 1, instruments: { lead: { preset: "chip-lead", pan: 0.5 }, drums: { preset: "chip-kit" } } }));
  const wav = decodeWav(buildSongExport(spec, "t", { format: "wav" })[0].data);
  assert.equal(wav.channels, 2);
  assert.equal(wav.samples.length, 4 * 44100);
  assert.deepEqual(wav.loop, { start: 2 * 44100, end: 4 * 44100 - 1 });
  const mid = buildSongExport(spec, "t", { format: "midi" })[0].data;
  const cc = [...mid.entries()].filter(([i, b]) => (b & 0xf0) === 0xb0 && mid[i + 1] === 10).map(([i]) => mid[i + 2]);
  assert.ok(cc.includes(95), `pan 0.5 → CC10 95 (got ${cc.join(",")})`);
});

// ---------- glides and arpeggios ----------

test("glides: one legato note that bends; errors when nothing sounds or from a chord", () => {
  const spec = (line: string, inst: Record<string, unknown> = {}) =>
    parseSongSpec({ tempo: 120, stereo: false, instruments: { lead: { preset: "chip-square", ...inst } }, patterns: { A: { lead: [line] } }, sequence: ["A"], loop: false });
  const song = resolveSong(spec("C5 - - - ~G5 - - - ~E5 - . . . . . ."));
  assert.equal(song.events.length, 1);
  const e = song.events[0];
  assert.equal(e.steps, 10);
  assert.deepEqual(e.bends.map((b) => [b.at, b.to]), [[0.5, 79], [1, 76]]);
  assert.deepEqual(noteSpans(e).map((s) => s.midi), [72, 79, 76]);
  const slow = resolveSong(spec("C5 - - - ~G5 - - - . . . . . . . .", { glide: 0.3 }));
  close(slow.events[0].bends[0].glide, 0.3, 1e-9);
  // The rendered pitch moves from C5 to G5.
  const r = renderSong(song);
  const a = analyze(r.samples.subarray(0, Math.round(0.45 * 44100)), 44100);
  const b = analyze(r.samples.subarray(Math.round(0.7 * 44100), Math.round(0.95 * 44100)), 44100);
  assert.deepEqual([a.pitchPath, b.pitchPath], [["C5"], ["G5"]]);
  assert.throws(() => spec(". . . . ~G5 - - - . . . . . . . ."), /bar 1 step 5: "~" glides from the note that is sounding/);
  assert.throws(() => spec("C5+E5 - - - ~G5 - - - . . . . . . . ."), /a glide starts from a single note/);
});

test("arpeggios: one voice cycling the notes; counted as the chord", () => {
  const song = resolveSong(
    parseSongSpec({ tempo: 120, stereo: false, key: "C major", instruments: { a: { preset: "chip-arp" } }, patterns: { A: { a: ["C5,E5,G5 - - - - - - - - - - - - - - -"] } }, sequence: ["A"], loop: false }),
  );
  const e = song.events[0];
  assert.ok(e.arp);
  assert.deepEqual(noteSpans(e).map((s) => s.weight), [1 / 3, 1 / 3, 1 / 3]);
  assert.match(harmonyText(song), /C \(I\)/);
  assert.throws(
    () => parseSongSpec({ tempo: 120, instruments: { a: { preset: "chip-arp" } }, patterns: { A: { a: ["C5,E5+G5 - - - - - - - - - - - - - - -"] } }, sequence: ["A"] }),
    /use "\+" for a chord or "," for an arpeggio, not both/,
  );
});

test("MIDI splits glides into consecutive notes", () => {
  const spec = parseSongSpec({ tempo: 120, instruments: { lead: { preset: "chip-square" } }, patterns: { A: { lead: ["C5 - - - ~G5 - - - . . . . . . . ."] } }, sequence: ["A"], loop: false });
  const mid = buildSongExport(spec, "g", { format: "midi" })[0].data;
  const ons: number[] = [];
  for (let i = 14; i < mid.length - 2; i++) if ((mid[i] & 0xf0) === 0x90 && mid[i + 2] > 0 && mid[i + 1] < 128) ons.push(mid[i + 1]);
  assert.deepEqual(ons, [72, 79]);
});
