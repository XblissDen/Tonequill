/**
 * End-to-end smoke test: starts the real MCP server over stdio, connects as a client
 * (as Claude Code would) and creates, edits, previews, audits, exports and analyzes sounds.
 *
 *   node scripts/smoke.ts [workspace-dir]     (default: a temp folder)
 *
 * Preview images are written to <workspace>/.tonequill/smoke/. Every preset is also created
 * as presets/<name>, so the player has a gallery to show.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PRESET_NAMES } from "../src/core/presets.ts";
import { RECIPES } from "../src/core/recipes.ts";
import { SONG_PRESET_NAMES } from "../src/core/songpresets.ts";
import { encodeWav } from "../src/core/wav.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));
const dir = path.resolve(process.argv[2] ?? (await mkdtemp(path.join(os.tmpdir(), "tonequill-smoke-"))));
const shots = path.join(dir, ".tonequill", "smoke");
await mkdir(shots, { recursive: true });

const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
env.TONEQUILL_NO_PLAYER = "1";

const client = new Client({ name: "tonequill-smoke", version: "0.0.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [path.join(repo, "src", "mcp", "server.ts"), "--dir", dir],
    env,
    stderr: "inherit",
  }),
);

type Item = { type: string; text?: string; data?: string };
let shot = 0;
async function call(name: string, args: Record<string, unknown>, expectError = false, quiet = false): Promise<string> {
  const r = (await client.callTool({ name, arguments: args })) as { content: Item[]; isError?: boolean };
  const text = r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  for (const img of r.content.filter((c) => c.type === "image")) {
    const file = path.join(shots, `${String(++shot).padStart(2, "0")}-${name}.png`);
    await writeFile(file, Buffer.from(img.data!, "base64"));
    console.log(`  [image] ${file}`);
  }
  if (expectError) assert.ok(r.isError, `${name} should have failed`);
  else assert.ok(!r.isError, `${name} failed:\n${text}`);
  if (!quiet) console.log(`\n▶ ${name}${expectError ? " (expected error)" : ""}\n${text}`);
  return text;
}

const SCRATCH = ["smoke/coin", "smoke/zap", "smoke/zap2", "smoke/zap-renamed", "smoke/steps", "smoke/theme", "smoke/theme2", "smoke/kick", "smoke/kick2", "smoke/groove", "smoke/adaptive", "smoke/sampled", "smoke/npc"];
for (const n of SCRATCH) await client.callTool({ name: "manage_sound", arguments: { action: "delete", name: n } });

const tools = (await client.listTools()).tools.map((t) => t.name);
console.log(`Tools (${tools.length}): ${tools.join(", ")}`);
assert.equal(tools.length, 16);

await call("guide", { topic: "workflow" }, false, true);
await call("guide", { topic: "all" }, false, true);

let t = await call("create_sfx", { name: "smoke/coin", preset: "coin", preview: true });
assert.match(t, /Pitch: B5 → E6/);
assert.match(t, /target -16/);

t = await call("create_sfx", {
  name: "smoke/zap",
  spec: {
    category: "weapon",
    notes: "Smoke-test zap",
    layers: [
      { name: "body", wave: "saw", freq: [[0, 1800], [0.2, 200]], length: 0.2, env: { decay: 0.2, sustain: 0 }, fx: [{ type: "lowpass", cutoff: 4000, q: 3 }] },
    ],
  },
});
assert.match(t, /Created "smoke\/zap"/);

await call("create_sfx", { name: "smoke/zap", preset: "laser" }, true);
t = await call("create_sfx", { name: "smoke/bad", spec: { layers: [{ wave: "sine", length: 0.1, env: { atack: 0.1 } }] } }, true);
assert.match(t, /atack/);

t = await call("edit_sfx", {
  name: "smoke/zap",
  layers: [{ action: "add", layer: { name: "click", wave: "noise", length: 0.01, env: { attack: 0, decay: 0.01, sustain: 0 }, gain: -6 } }],
  set: [
    { path: "layers.body.env.decay", value: 0.25 },
    { path: "master.fx.0", value: { type: "reverb", mix: 0.12 } },
    { path: "variations", value: 3 },
    { path: "master.pitch", value: { rand: [-1, 1] } },
  ],
  preview: true,
});
assert.match(t, /layers: body, click/);
assert.match(t, /3 variations/);

const before = await readFile(path.join(dir, "smoke", "zap.sfx.json"), "utf8");
t = await call("edit_sfx", { name: "smoke/zap", set: [{ path: "layers.body.freq", value: "Q9" }] }, true);
assert.match(t, /not a note/);
assert.equal(await readFile(path.join(dir, "smoke", "zap.sfx.json"), "utf8"), before, "a rejected edit must not change the file");

t = await call("render_preview", { name: "smoke/zap", layers: true });
assert.match(t, /0:body peak/);
await call("render_preview", { name: "smoke/zap", variation: 2, from: 0, to: 0.05 });
await call("create_sfx", { name: "smoke/steps", preset: "footstep" });
await call("render_preview", { name: "smoke/steps", variations: true });

await call("audit", { name: "smoke/steps" });
t = await call("get_sfx", { name: "smoke/zap" });
assert.match(t, /"name": "click"/);

t = await call("export", { name: "smoke/steps", format: "godot-randomizer", randomPitch: 1 });
assert.match(t, /steps_5\.wav/);
assert.match(t, /steps\.tres/);
const tres = await readFile(path.join(dir, "exports", "smoke", "steps.tres"), "utf8");
assert.match(tres, /streams_count = 5/);
await call("export", { name: "smoke/coin", format: "wav", sampleRate: 48000, bitDepth: 24 });
t = await call("analyze_wav", { path: "exports/smoke/coin.wav" });
assert.match(t, /48000 Hz, 24-bit/);
assert.match(t, /B5 → E6/);

await call("manage_sound", { action: "duplicate", name: "smoke/zap", to: "smoke/zap2" });
await call("manage_sound", { action: "rename", name: "smoke/zap2", to: "smoke/zap-renamed" });
await call("manage_sound", { action: "notes", name: "smoke/zap-renamed", notes: "renamed copy" });
t = await call("manage_sound", { action: "undo", name: "smoke/zap" });
assert.match(t, /Restored/);
t = await call("get_sfx", { name: "smoke/zap" });
assert.doesNotMatch(t, /"name": "click"/, "undo restores the version before the edit");
await call("manage_sound", { action: "delete", name: "smoke/zap-renamed" });
t = await call("play", { name: "smoke/coin" });
assert.match(t, /disabled/);

// ---- songs ----
await call("guide", { topic: "music" }, false, true);
t = await call("create_song", { name: "smoke/theme", preset: "chip-adventure", preview: true });
assert.match(t, /C \(I\) · Am \(vi\) · F \(IV\) · G \(V\)/);
assert.match(t, /loops from bar 1/);
t = await call("edit_song", { name: "smoke/theme", set: [{ path: "patterns.A.lead.3", value: "D5 - - - B4 - D5 - G5 - - - F#5 - . ." }] });
assert.match(t, /outside C major: lead bar 4 step 13 F#5/);
t = await call("edit_song", { name: "smoke/theme", set: [{ path: "patterns.A.lead.0", value: "E5 - G5" }] }, true);
assert.match(t, /bar 1 has 3 steps/);
t = await call("edit_song", {
  name: "smoke/theme",
  set: [
    { path: "patterns.intro", value: { drums: ["k . . . k . . . k . . . s s s! s"] } },
    { path: "sequence", value: ["intro", "A", "A"] },
    { path: "loop", value: 1 },
  ],
});
assert.match(t, /intro 1 bar\(s\), loops from bar 2/);
t = await call("edit_song", {
  name: "smoke/theme",
  set: [
    { path: "patterns.A2", value: { from: "A", degrees: 1, set: { "lead:4": "C5 - - - G4 - - - C5 - - - - - . ." } } },
    { path: "sequence", value: ["intro", "A", "A2"] },
  ],
});
assert.match(t, /A2: Dm \(ii\)/);
await call("edit_song", { name: "smoke/theme", set: [{ path: "patterns.A2.from", value: "nope" }] }, true);
await call("edit_song", { name: "smoke/theme", set: [{ path: "sequence", value: ["intro", "A", "A"] }, { path: "patterns.A2", value: null }] });
t = await call("get_song", { name: "smoke/theme" });
assert.match(t, /"sequence": \["intro", "A", "A"\]/);
await call("render_preview", { name: "smoke/theme", fromBar: 1, toBar: 5 });
t = await call("audit", { name: "smoke/theme" });
assert.match(t, /outside C major/);
t = await call("export", { name: "smoke/theme", format: "midi" });
assert.match(t, /theme\.mid/);
await call("export", { name: "smoke/theme", format: "wav" });
t = await call("analyze_wav", { path: "exports/smoke/theme.wav" });
assert.match(t, /44100 Hz/);
await call("export", { name: "smoke/theme", format: "godot-randomizer" }, true);
await call("get_sfx", { name: "smoke/theme" }, true);
await call("manage_sound", { action: "duplicate", name: "smoke/theme", to: "smoke/theme2" });
t = await call("list_sounds", {});
assert.match(t, /smoke\/theme2: song, 140 BPM, loops/);
await call("manage_sound", { action: "delete", name: "smoke/theme2" });
t = await call("play", { name: "smoke/theme" });
assert.match(t, /disabled/);

// ---- songs that play workspace sounds ----
await call("create_sfx", { name: "smoke/kick", spec: RECIPES.kick }, false, true);
t = await call("create_song", {
  name: "smoke/groove",
  spec: {
    tempo: 100,
    key: "A minor",
    instruments: { bass: { preset: "synth-bass" }, drums: { drums: { k: { sound: "smoke/kick" }, h: { recipe: "hihat-closed", gain: -11 } } } },
    patterns: { A: { bass: ["A2 - . A2 . . A2 - E2 - . E2 . . G2 -"], drums: ["k . h . k . h . k . h . k . h h"] } },
    sequence: ["A", "A"],
  },
});
const has = (text: string, part: string) => assert.ok(text.includes(part), `expected "${part}" in:\n${text}`);
has(t, "drums (kit, k=smoke/kick)");
t = await call("edit_sfx", { name: "smoke/kick", set: [{ path: "master.pitch", value: -3 }] });
has(t, "Used by songs: smoke/groove");
t = await call("manage_sound", { action: "rename", name: "smoke/kick", to: "smoke/kick2" });
has(t, "Songs now pointing at it: smoke/groove");
t = await call("get_song", { name: "smoke/groove" });
has(t, '"sound": "smoke/kick2"');
t = await call("manage_sound", { action: "delete", name: "smoke/kick2" });
has(t, "songs smoke/groove use it");
t = await call("render_preview", { name: "smoke/groove" }, true);
has(t, 'no sound effect "smoke/kick2"');
await call("manage_sound", { action: "delete", name: "smoke/groove" }, false, true);

// ---- recorded samples ----
{
  // A stand-in recording: a 220 Hz knock with a noisy start, 0.05 s of silence before it.
  const sr = 44100;
  const x = new Float32Array(Math.round(0.45 * sr));
  for (let i = Math.round(0.05 * sr); i < x.length; i++) {
    const t = i / sr - 0.05;
    x[i] = (0.6 * Math.sin(2 * Math.PI * 220 * t) + (t < 0.01 ? 0.4 * Math.sin(i * 12.9898) : 0)) * Math.exp(-t * 9);
  }
  const src = path.join(shots, "Knock Take 1.wav");
  await writeFile(src, encodeWav(x, sr, 16));
  t = await call("import_sample", { path: src, name: "smoke/knock", overwrite: true });
  has(t, "smoke/knock: 0.45 s, mono, 44100 Hz");
  has(t, "starts after 50 ms");
  has(t, "pitch A3");
  await call("import_sample", { path: src, name: "smoke/knock" }, true);
  t = await call("create_sfx", {
    name: "smoke/sampled",
    overwrite: true,
    spec: {
      category: "hit",
      variations: 3,
      layers: [
        { name: "knock", sample: { file: "smoke/knock", from: 0.05 }, pitch: { rand: [-2, 2] } },
        { name: "thump", wave: "sine", freq: [[0, 120], [0.08, 50]], env: { decay: 0.12, sustain: 0 } },
      ],
    },
    preview: true,
  });
  has(t, "layers: knock, thump");
  t = await call("edit_sfx", { name: "smoke/sampled", set: [{ path: "layers.knock.sample", value: "smoke/nope" }] }, true);
  has(t, 'no sample "smoke/nope"');
  t = await call("list_sounds", {});
  has(t, "- smoke/knock: 0.45 s, mono, 44100 Hz");
  await call("export", { name: "smoke/sampled", format: "wav" });
}

// ---- voices ----
await call("guide", { topic: "dialogue" }, false, true);
t = await call("create_sfx", { name: "smoke/npc", preset: "voice-chirpy", overwrite: true });
has(t, "voice · 8 variations");
t = await call("render_preview", { name: "smoke/npc", text: "Hello there! Are you new in town?" });
has(t, "25 syllables in");
has(t, "(18 characters/s)");
t = await call("play", { name: "smoke/npc", text: "Hi!" });
assert.match(t, /disabled/);
await call("play", { name: "smoke/theme", text: "Hi!" }, true);
t = await call("export", { name: "smoke/npc", format: "godot-voice" });
has(t, "tonequill_voice.gd");

// ---- adaptive music ----
await call("guide", { topic: "adaptive" }, false, true);
t = await call("create_song", { name: "smoke/adaptive", preset: "adaptive-overworld", overwrite: true });
has(t, "Intensity: calm");
has(t, 'Clip "battle": 8 bars');
has(t, "any → battle: at the next bar, from the start, fade out 1 beat, via fill");
t = await call("edit_song", { name: "smoke/adaptive", set: [{ path: "intensity.calm", value: ["nope"] }] }, true);
has(t, 'intensity.calm: no stem "nope"');
await call("render_preview", { name: "smoke/adaptive", clip: "battle" });
t = await call("export", { name: "smoke/adaptive", format: "godot-adaptive" });
has(t, "adaptive_battle_lead.wav");
has(t, "tonequill_music.gd");
t = await call("play", { name: "smoke/theme", compare: true });
assert.match(t, /disabled/);
t = await call("play", { name: "smoke/adaptive", clip: "battle", intensity: "full" });
assert.match(t, /disabled/);
await call("play", { name: "presets/coin", clip: "battle" }, true);
await call("export", { name: "smoke/theme", format: "godot-adaptive" }, true);

for (const p of SONG_PRESET_NAMES) await call("create_song", { name: `songs/${p}`, preset: p, overwrite: true }, false, true);
for (const p of PRESET_NAMES) await call("create_sfx", { name: `presets/${p}`, preset: p, overwrite: true }, false, true);
t = await call("list_sounds", {});
assert.ok(t.includes(`presets/${PRESET_NAMES.at(-1)}`));

await client.close();
console.log(`\nSmoke test passed. Workspace: ${dir}`);
