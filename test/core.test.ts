import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, loudnessMax } from "../src/core/analysis.ts";
import { audit } from "../src/core/audit.ts";
import { applyLayerOp, setPath } from "../src/core/edit.ts";
import { buildExport } from "../src/core/export.ts";
import { freqToNote, noteToFreq } from "../src/core/notes.ts";
import { GUIDE } from "../src/core/guide.ts";
import { PRESETS } from "../src/core/presets.ts";
import { RECIPES } from "../src/core/recipes.ts";
import { buildReport } from "../src/core/report.ts";
import { docFromJSON, docToJSON, newDoc, parseSpec, resolveSfx, roll, stringifySpec, type SfxSpec } from "../src/core/sfx.ts";
import { envelope, render, renderSpec } from "../src/core/synth.ts";
import { decodeWav, encodeWav } from "../src/core/wav.ts";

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
