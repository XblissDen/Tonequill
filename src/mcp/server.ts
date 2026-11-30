#!/usr/bin/env node
/**
 * Tonequill MCP server (stdio). Claude Code launches it; it reads and writes `*.sfx.json` sounds
 * and `*.song.json` songs in a workspace folder and starts the live player on first use.
 *
 *   node src/mcp/server.ts [--dir <workspace>]
 *   env: TONEQUILL_DIR, TONEQUILL_PORT (default 7430), TONEQUILL_NO_PLAYER=1
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { analysisText, analyze, timelineText } from "../core/analysis.ts";
import { findingsText } from "../core/audit.ts";
import { applyLayerOp, setPath, type LayerOp } from "../core/edit.ts";
import { buildExport, buildSongExport, EXPORT_FORMATS, findGodotResDir, PLAYBACK_MODES, writeExport } from "../core/export.ts";
import { KITS, MELODIC } from "../core/instruments.ts";
import { MAIN_CLIP, newSongDoc, parseSongSpec, resolveSong, type SongDoc, type SongSpec, type SoundLibrary } from "../core/song.ts";
import { SONG_PRESET_NAMES, SONG_PRESETS } from "../core/songpresets.ts";
import { adaptiveText, buildSongReport, songHeadline, songSummaryText } from "../core/songreport.ts";
import { renderClips } from "../core/songsynth.ts";
import { renderPianoRoll } from "../core/songview.ts";
import { GUIDE, GUIDE_TOPICS } from "../core/guide.ts";
import { PRESET_NAMES, PRESETS } from "../core/presets.ts";
import { renderPreview, renderVariations } from "../core/preview.ts";
import { buildReport, headline, summaryText } from "../core/report.ts";
import { CATEGORIES, MAX_VARIATIONS, newDoc, parseSpec, resolveSfx, stringifySpec, type SfxDoc, type SfxSpec } from "../core/sfx.ts";
import { setSampleSource } from "../core/samples.ts";
import { renderLine } from "../core/speech.ts";
import { defaultWorkspaceDir, validateName, Workspace } from "../core/store.ts";
import { render, SAMPLE_RATES } from "../core/synth.ts";
import { VERSION } from "../core/version.ts";
import { decodeWav } from "../core/wav.ts";
import { openBrowser, startPlayer } from "../viewer/server.ts";

// ---------- setup ----------

function argValue(flag: string): string | undefined {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return undefined;
}

const ws = new Workspace(argValue("--dir") ?? process.env.TONEQUILL_DIR ?? defaultWorkspaceDir(process.cwd()));
setSampleSource(ws.sampleSource());
const log = (...a: unknown[]) => console.error("[tonequill]", ...a);

let playerPromise: Promise<string | null> | null = null;
function ensurePlayer(): Promise<string | null> {
  if (process.env.TONEQUILL_NO_PLAYER === "1") return Promise.resolve(null);
  playerPromise ??= startPlayer(ws, { port: Number(process.env.TONEQUILL_PORT) || 7430 })
    .then((v) => {
      log(`player ${v.url}${v.reused ? " (already running)" : ""}`);
      return v.url;
    })
    .catch((e) => {
      log("player failed:", e);
      playerPromise = null;
      return null;
    });
  return playerPromise;
}

// ---------- helpers ----------

type Content = CallToolResult["content"];

function ok(text: string, extra: Content = []): CallToolResult {
  return { content: [{ type: "text", text }, ...extra] };
}

function imageContent(png: Buffer): Content[number] {
  return { type: "image", data: png.toString("base64"), mimeType: "image/png" };
}

async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  void ensurePlayer();
  try {
    return await fn();
  } catch (e) {
    return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
  }
}

function previewImage(name: string, spec: SfxSpec, variation = 1, opts: { layers?: boolean; from?: number; to?: number } = {}): Buffer {
  const sfx = resolveSfx(spec, variation);
  const r = render(sfx);
  const lanes = opts.layers
    ? sfx.layers.map((l, i) => ({
        name: l.name,
        muted: l.mute,
        samples: l.mute ? new Float32Array(r.samples.length) : render(sfx, { mute: sfx.layers.map((_, k) => k).filter((k) => k !== i) }).samples,
      }))
    : undefined;
  const count = spec.variations ?? 1;
  const title = `${name.toUpperCase()}${count > 1 ? ` · V${sfx.variation}/${count}` : ""} · ${Math.round((r.samples.length / r.sampleRate) * 1000)}MS · ${r.loudness.toFixed(1)} LUFS · PEAK ${r.peakDb.toFixed(1)} DBFS`;
  return renderPreview({ title, samples: r.samples, sampleRate: r.sampleRate, lanes, from: opts.from, to: opts.to });
}

/** Validate → save → focus the player; returns the measured summary (and optionally the preview image). */
async function commit(name: string, doc: SfxDoc, preview: boolean | undefined, verb: string): Promise<CallToolResult> {
  const report = buildReport(doc.spec);
  await ws.save(name, doc);
  await ws.setFocus(name);
  const users = await ws.songsUsing(name);
  const used = users.length ? `\nUsed by songs: ${users.join(", ")} (they play this version now).` : "";
  const text = `${verb} ${summaryText(name, doc.spec, report)}${used}`;
  return ok(text, preview ? [imageContent(previewImage(name, doc.spec))] : []);
}

function songImage(name: string, spec: SongSpec, sounds: SoundLibrary, fromBar?: number, toBar?: number, clip = MAIN_CLIP): Buffer {
  const [{ song, render: r }] = renderClips(spec, sounds, { only: clip });
  const title = `${name.toUpperCase()}${clip === MAIN_CLIP ? "" : ` · CLIP ${clip.toUpperCase()}`} · ${song.tempo} BPM · ${song.key?.name.toUpperCase() ?? "NO KEY"} · ${song.bars} BARS`;
  return renderPianoRoll(song, { title, samples: r.samples, sampleRate: r.sampleRate, fromBar, toBar });
}

async function commitSong(name: string, doc: SongDoc, preview: boolean | undefined, verb: string): Promise<CallToolResult> {
  const rep = buildSongReport(doc.spec, doc.sounds);
  await ws.saveSong(name, doc);
  await ws.setFocus(name);
  const text = `${verb} ${songSummaryText(name, doc.spec, rep.song, rep.render, rep.findings, adaptiveText(rep))}`;
  return ok(text, preview ? [imageContent(songImage(name, doc.spec, doc.sounds))] : []);
}

// ---------- schemas ----------

const zName = z.string().describe('Sound name, e.g. "coin" or "ui/click" (folders allowed).');
const zSpec = z
  .object({
    category: z.enum(CATEGORIES).optional().describe("Sets the loudness target: ui -20, footstep -21, movement -18, pickup -16, weapon -15, hit -14, explosion -12 LUFS …"),
    notes: z.string().optional().describe("What the sound is for, mood, the user's words."),
    variations: z.number().int().min(1).max(MAX_VARIATIONS).optional().describe("Variations rolled from rand/pick values (default 1)."),
    seed: z.number().int().optional(),
    loop: z
      .union([z.boolean(), z.object({ crossfade: z.number() }).strict()])
      .optional()
      .describe("Seamless loop for ambience and engines (guide topic ambience)."),
    layers: z
      .array(z.record(z.string(), z.unknown()))
      .min(1)
      .describe(
        'Synth layers: {name, wave, freq, length, env{attack,hold,decay,sustain,release}, gain, pitch, start, vibrato, tremolo, arp, fm, unison, fx[], repeat, mute}, or sample layers {sample: "steps/wood_1" | {pick: [...]} | {file, from, to, reverse, loop}} instead of wave/freq. Full reference: guide topic "format", samples: topic "samples".',
      ),
    master: z.record(z.string(), z.unknown()).optional().describe("{fx[], pitch, gain, level{mode,target,ceiling,limit}}"),
    voice: z.record(z.string(), z.number()).optional().describe("Category voice: {rate: characters/s, variance: semitones} for spoken lines (guide topic dialogue)."),
  })
  .strict()
  .describe('A complete sfx spec (see guide topic "format").');

const zLayerOp = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add"),
    layer: z.record(z.string(), z.unknown()).describe("A layer object (needs wave and length)."),
    at: z.number().int().optional().describe("Position (default: last)."),
  }),
  z.object({ action: z.literal("remove"), layer: z.string().describe("Layer name or index.") }),
  z.object({ action: z.literal("move"), layer: z.string(), to: z.number().int() }),
  z.object({ action: z.literal("duplicate"), layer: z.string(), as: z.string().describe("Name of the copy.") }),
  z.object({ action: z.literal("rename"), layer: z.string(), to: z.string() }),
]);

// ---------- server ----------

const INSTRUCTIONS = `Tonequill is a local sound-effects studio for games. You design sounds as synth layers + effects in *.sfx.json files; the user listens in a live browser player (open_player, play) and exports WAVs or Godot resources.
Before your first sound in a session, read guide (topic "workflow", then "format"); read "synthesis", "recipes", "levels", "variations" or "godot" when relevant, and "retro" (sfxr-style 8-bit), "percussion" (drums, metal, bells, FM) "everyday" (phone tones, sirens, bubbles, doors, motors, hum, gravel and snow steps) or "ambience" (seamless loops: fire, rain, wind) for ready-to-use specs, "samples" to build on recordings (import_sample), and "dialogue" for talking characters (voice blips, formant vowels).
You cannot hear: every create/edit returns measurements (length, loudness, envelope, pitch path, band balance, warnings). Check them against your intent and use render_preview (waveform, level, spectrogram, per-layer lanes, variations) before calling a sound done; run audit at the end, then play it for the user and ask for feedback.
Music: create_song / edit_song / get_song write songs (*.song.json): instruments, patterns as rows of steps, and a sequence; read guide topic "music" first, and "adaptive" for stems, intensity levels and clips that switch in game. Every song change returns the chords by bar, part ranges and notes outside the key; render_preview shows the piano roll.
Sounds are files <workspace>/<name>.sfx.json, songs <name>.song.json (workspace: ${ws.root}). Exports go to <workspace>/exports unless outDir is given.`;

const server = new McpServer({ name: "tonequill", version: VERSION }, { instructions: INSTRUCTIONS });

server.registerTool(
  "guide",
  {
    title: "Sound design guide",
    description: `Sound-design techniques, the file format and the recommended workflow. Read "workflow" and "format" before your first sound. Topics: ${GUIDE_TOPICS.join(", ")}, all.`,
    inputSchema: { topic: z.enum(["all", ...GUIDE_TOPICS] as [string, ...string[]]).optional().describe('Default "workflow".') },
    annotations: { readOnlyHint: true },
  },
  async ({ topic }) => run(async () => ok(topic === "all" ? GUIDE_TOPICS.map((t) => GUIDE[t]).join("\n\n") : GUIDE[topic ?? "workflow"])),
);

server.registerTool(
  "list_sounds",
  {
    title: "List sounds",
    description: "Lists all sounds and songs in the workspace, and the recorded samples in samples/.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  async () =>
    run(async () => {
      const items = await ws.list();
      const samples = await ws.listSamples();
      const sampleText = samples.length
        ? `\n${samples.length} sample(s) in samples/ (use as layers: {"sample": name}):\n${samples
            .slice(0, 200)
            .map((x) => (x.error ? `- ${x.name}: unreadable (${x.error})` : `- ${x.name}: ${x.duration.toFixed(2)} s, ${x.channels === 1 ? "mono" : `${x.channels} ch`}, ${x.sampleRate} Hz`))
            .join("\n")}${samples.length > 200 ? "\n- …" : ""}`
        : "";
      if (!items.length) return ok(`No sounds yet in ${ws.root}. Create one with create_sfx (presets: ${PRESET_NAMES.join(", ")}).${sampleText}`);
      const lines = items.map((s) =>
        s.error
          ? `- ${s.name}: unreadable (${s.error})`
          : s.kind === "song"
            ? `- ${s.name}: song, ${s.tempo} BPM${s.loop ? ", loops" : ""}${s.notes ? ` · ${s.notes.slice(0, 80)}` : ""}`
            : `- ${s.name}: ${s.category ?? "other"}, ${s.layers} layer(s), ${s.variations} variation(s)${s.loop ? ", loop" : ""}${s.notes ? ` · ${s.notes.slice(0, 80)}` : ""}`,
      );
      return ok(`${items.length} sound(s) in ${ws.root}:\n${lines.join("\n")}${sampleText}`);
    }),
);

server.registerTool(
  "create_sfx",
  {
    title: "Create sound effect",
    description: `Creates a sound from a preset (${PRESET_NAMES.join(", ")}) or from a full spec, renders it and returns its measurements. Start from the closest preset, then shape it with edit_sfx.`,
    inputSchema: {
      name: zName,
      preset: z.enum(PRESET_NAMES as [string, ...string[]]).optional(),
      spec: zSpec.optional(),
      category: z.enum(CATEGORIES).optional().describe("Overrides the preset's category."),
      notes: z.string().optional(),
      overwrite: z.boolean().optional().describe("Replace an existing sound (its old version stays in undo history)."),
      preview: z.boolean().optional().describe("Also return the preview image."),
    },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      if (a.preset && a.spec) throw new Error("Give either preset or spec, not both.");
      const base = a.spec ?? (a.preset ? structuredClone(PRESETS[a.preset]) : null);
      if (!base) throw new Error(`Give a preset (${PRESET_NAMES.join(", ")}) or a spec.`);
      const spec = { ...(base as SfxSpec) };
      if (a.category) spec.category = a.category;
      if (a.notes) spec.notes = a.notes;
      return ws.withLock(name, async () => {
        if (!a.overwrite && (await ws.exists(name))) throw new Error(`Sound "${name}" already exists. Use edit_sfx, another name, or overwrite: true.`);
        return commit(name, newDoc(spec), a.preview, "Created");
      });
    }),
);

server.registerTool(
  "get_sfx",
  {
    title: "Get sound",
    description: "Returns a sound's spec (JSON) with its layer names and indices.",
    inputSchema: { name: zName },
    annotations: { readOnlyHint: true },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      const doc = await ws.load(name);
      return ok(`${headline(name, doc.spec)}\n${stringifySpec(doc.spec)}`);
    }),
);

server.registerTool(
  "edit_sfx",
  {
    title: "Edit sound effect",
    description:
      'Changes a sound and returns its new measurements. Applied in order: spec (full replace), layers (add/remove/move/duplicate/rename), set (dotted paths with layer names: "layers.body.freq", "layers.click.env.decay", "master.fx.0.mix", "variations"; value null deletes). Invalid results are rejected and nothing is saved.',
    inputSchema: {
      name: zName,
      spec: zSpec.optional(),
      layers: z.array(zLayerOp).optional(),
      set: z
        .array(z.object({ path: z.string(), value: z.unknown().describe("Any JSON value; null deletes the key.") }))
        .optional(),
      preview: z.boolean().optional().describe("Also return the preview image."),
    },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      if (!a.spec && !a.layers?.length && !a.set?.length) throw new Error("Nothing to change: give spec, layers or set.");
      return ws.withLock(name, async () => {
        const doc = await ws.load(name);
        let spec: SfxSpec = a.spec ? structuredClone(a.spec as SfxSpec) : structuredClone(doc.spec);
        for (const op of a.layers ?? []) applyLayerOp(spec, op as LayerOp);
        for (const s of a.set ?? []) setPath(spec, s.path, s.value === undefined ? null : s.value);
        spec = parseSpec(spec);
        doc.spec = spec;
        return commit(name, doc, a.preview, "Saved");
      });
    }),
);

const zSongInput = z
  .object({
    notes: z.string().optional(),
    tempo: z.number().describe("BPM"),
    beats: z.number().int().optional().describe("Beats per bar (default 4)."),
    steps: z.number().int().optional().describe("Steps per beat (default 4 = 16ths)."),
    swing: z.number().optional(),
    stereo: z.boolean().optional().describe("Default true (instrument pan, wide reverb); false = mono."),
    key: z.string().optional().describe('"A minor", "C major", "D dorian"…'),
    seed: z.number().int().optional(),
    instruments: z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .describe(`name → {preset}, {layers}, {drums} or {sound} (a workspace sound effect), plus transpose, fx, gain, pan (-1…1), poly, humanize. Presets: ${[...Object.keys(MELODIC), ...Object.keys(KITS)].join(", ")}.`),
    patterns: z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .describe(
        'pattern → instrument → bars of steps. Melodic: "C4", "C4+E4+G4" chord, "C4,E4,G4" arpeggio, "~E4" glide, "-" hold, "." rest; drums: kit keys "k", "s", "h", "k+h"; "!" accent, "?" soft. One string per bar (array) or bars split by "|". Or a variation of another pattern: {"from": "A", "transpose", "degrees", "bars", "drop", "set"} (guide topic music).',
      ),
    sequence: z.array(z.string()).describe("Pattern names in play order."),
    loop: z.union([z.boolean(), z.number().int()]).optional().describe("Sequence index the loop restarts at (default 0); false = no loop."),
    humanize: z.record(z.string(), z.number()).optional().describe("{time: ± ms, velocity: ± dB} random per note; also per instrument."),
    stems: z.record(z.string(), z.array(z.string())).optional().describe("Adaptive music: stem → instruments (guide topic adaptive)."),
    intensity: z.record(z.string(), z.array(z.string())).optional().describe("Intensity level → stems that play, calm to intense."),
    clips: z.record(z.string(), z.record(z.string(), z.unknown())).optional().describe("Clip name → {sequence, loop, next}: sections to switch between."),
    transitions: z.array(z.record(z.string(), z.unknown())).optional().describe("{from, to, at, start, fade, beats, via} rules for clip switches."),
    master: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .describe('A complete song spec (guide topic "music").');

server.registerTool(
  "create_song",
  {
    title: "Create song",
    description: `Creates a song from a demo (${SONG_PRESET_NAMES.join(", ")}) or a full spec, renders it and returns its chords by bar, part ranges, level and problems. Read guide topic "music" first.`,
    inputSchema: {
      name: zName,
      preset: z.enum(SONG_PRESET_NAMES as [string, ...string[]]).optional(),
      spec: zSongInput.optional(),
      overwrite: z.boolean().optional(),
      preview: z.boolean().optional().describe("Also return the piano roll."),
    },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      if (a.preset && a.spec) throw new Error("Give either preset or spec, not both.");
      const spec = a.spec ?? (a.preset ? structuredClone(SONG_PRESETS[a.preset]) : null);
      if (!spec) throw new Error(`Give a preset (${SONG_PRESET_NAMES.join(", ")}) or a spec.`);
      return ws.withLock(name, async () => {
        if (!a.overwrite && (await ws.exists(name))) throw new Error(`"${name}" already exists. Use edit_song, another name, or overwrite: true.`);
        return commitSong(name, newSongDoc(spec, await ws.songSounds(spec)), a.preview, "Created");
      });
    }),
);

server.registerTool(
  "get_song",
  {
    title: "Get song",
    description: "Returns a song's spec (JSON): instruments, patterns (one string per bar), sequence.",
    inputSchema: { name: zName },
    annotations: { readOnlyHint: true },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      const doc = await ws.loadSong(name);
      return ok(`${songHeadline(name, doc.spec, resolveSong(doc.spec, doc.sounds))}\n${stringifySpec(doc.spec)}`);
    }),
);

server.registerTool(
  "edit_song",
  {
    title: "Edit song",
    description:
      'Changes a song and returns its new chords, ranges and problems. spec replaces everything; set changes dotted paths: "patterns.A.lead" (the whole line), "patterns.A.lead.2" (bar 3 when the line is an array of bars), "patterns.B" (a new pattern), "sequence", "tempo", "key", "instruments.lead.preset", "instruments.bass.transpose"; value null deletes. Invalid results are rejected and nothing is saved.',
    inputSchema: {
      name: zName,
      spec: zSongInput.optional(),
      set: z.array(z.object({ path: z.string(), value: z.unknown().describe("Any JSON value; null deletes the key.") })).optional(),
      preview: z.boolean().optional().describe("Also return the piano roll."),
    },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      if (!a.spec && !a.set?.length) throw new Error("Nothing to change: give spec or set.");
      return ws.withLock(name, async () => {
        const doc = await ws.loadSong(name);
        const spec = (a.spec ? structuredClone(a.spec) : structuredClone(doc.spec)) as SongSpec;
        for (const s of a.set ?? []) setPath(spec as unknown as SfxSpec, s.path, s.value === undefined ? null : s.value);
        doc.sounds = await ws.songSounds(spec);
        doc.spec = parseSongSpec(spec, doc.sounds);
        return commitSong(name, doc, a.preview, "Saved");
      });
    }),
);

server.registerTool(
  "render_preview",
  {
    title: "Render preview",
    description:
      "Image to inspect a sound: waveform, level in dB (−60…0) and a log-frequency spectrogram (40 Hz–20 kHz) on a shared time axis, plus a per-segment timeline (level, brightness, noise/tone, peak frequency and note). layers:true adds one lane per layer at mix level; variations:true compares all variations on the same scales; from/to zoom in (seconds).",
    inputSchema: {
      name: zName,
      variation: z.number().int().min(1).optional().describe("1-based (default 1)."),
      layers: z.boolean().optional(),
      variations: z.boolean().optional(),
      from: z.number().min(0).optional(),
      to: z.number().min(0).optional(),
      fromBar: z.number().int().min(1).optional().describe("Songs: first bar to show (1-based)."),
      toBar: z.number().int().min(1).optional().describe("Songs: last bar to show."),
      clip: z.string().optional().describe('Adaptive songs: the clip to show (default "main").'),
      text: z.string().max(400).optional().describe("Voices (category voice): render this line of dialogue as blips, one syllable per letter."),
    },
    annotations: { readOnlyHint: true },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      if (ws.kindOf(name) === "song") {
        const sdoc = await ws.loadSong(name);
        await ws.setFocus(name);
        const rep = buildSongReport(sdoc.spec, sdoc.sounds);
        return ok(songSummaryText(name, sdoc.spec, rep.song, rep.render, rep.findings, adaptiveText(rep)), [imageContent(songImage(name, sdoc.spec, sdoc.sounds, a.fromBar, a.toBar, a.clip))]);
      }
      const doc = await ws.load(name);
      await ws.setFocus(name);
      const spec = doc.spec;
      const count = spec.variations ?? 1;
      if (a.text) {
        const line = renderLine(spec, a.text);
        const an = analyze(line.samples, line.sampleRate);
        const png = renderPreview({ title: `${name.toUpperCase()} SAYS "${a.text.slice(0, 40).toUpperCase()}"`, samples: line.samples, sampleRate: line.sampleRate });
        const used = new Map<number, number>();
        for (const b of line.blips) used.set(b.index, (used.get(b.index) ?? 0) + 1);
        const unused = Array.from({ length: count }, (_, i) => i).filter((i) => !used.has(i));
        const rate = spec.voice?.rate ?? 15;
        return ok(
          `"${a.text}": ${line.blips.length} syllables in ${line.duration.toFixed(2)} s (${rate} characters/s) · loudness ${an.loudness.toFixed(1)} LUFS · peak ${an.peakDb.toFixed(1)} dBFS\nSyllables used (variation × times): ${[...used].sort((x, y) => x[0] - y[0]).map(([i, n]) => `${i + 1}×${n}`).join(" ")}${unused.length ? ` · not in this line: ${unused.map((i) => i + 1).join(", ")}` : ""}\nPitch: ${line.blips.map((b) => (b.semitones >= 0 ? "+" : "") + b.semitones.toFixed(1)).join(" ")}`,
          [imageContent(png)],
        );
      }
      if (a.variations) {
        const items = Array.from({ length: count }, (_, i) => ({ variation: i + 1, samples: render(resolveSfx(spec, i + 1)).samples }));
        const png = renderVariations(`${name.toUpperCase()} · ${count} VARIATION${count > 1 ? "S" : ""}`, items, 44100);
        const rep = buildReport(spec);
        return ok(summaryText(name, spec, rep), [imageContent(png)]);
      }
      const v = Math.min(count, a.variation ?? 1);
      const r = render(resolveSfx(spec, v));
      const an = analyze(r.samples, r.sampleRate, { loop: r.loop !== null });
      const png = previewImage(name, spec, v, { layers: a.layers, from: a.from, to: a.to });
      const layerInfo = r.layers.map((l, i) => `${i}:${l.name} peak ${l.muted ? "muted" : `${l.peakDb.toFixed(1)} dBFS`}`).join(" · ");
      return ok(
        `${headline(name, spec)}${count > 1 ? ` · showing V${v}` : ""}\n${analysisText(an)}\nLayers (alone, at mix level): ${layerInfo}\nTimeline:\n${timelineText(an)}`,
        [imageContent(png)],
      );
    }),
);

server.registerTool(
  "audit",
  {
    title: "Audit sound",
    description:
      "Checks all variations: clipping, missed loudness target, leading silence (lag), hard clicks, length for the category, sub-bass and harshness, inaudible layers, variations too alike or too different.",
    inputSchema: { name: zName },
    annotations: { readOnlyHint: true },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      if (ws.kindOf(name) === "song") {
        const sdoc = await ws.loadSong(name);
        const rep = buildSongReport(sdoc.spec, sdoc.sounds);
        return ok(`${songHeadline(name, sdoc.spec, rep.song)}\n${findingsText(rep.findings)}`);
      }
      const doc = await ws.load(name);
      const rep = buildReport(doc.spec);
      return ok(`${headline(name, doc.spec)}\n${findingsText(rep.findings)}`);
    }),
);

server.registerTool(
  "play",
  {
    title: "Play in the player",
    description:
      'Plays a sound in the user\'s browser player (opens it if needed). Use it after a change, then ask the user how it sounds. variation: a number, "random" (like a game would), or "sequence" (all variations in a row, e.g. footsteps).',
    inputSchema: {
      name: zName,
      variation: z.union([z.number().int().min(1), z.enum(["random", "sequence"])]).optional(),
      clip: z.string().optional().describe("Adaptive songs: play this clip (and switch between clips in the player)."),
      intensity: z.string().optional().describe("Adaptive songs: start at this intensity level."),
      text: z.string().max(400).optional().describe("Voices (category voice): speak this line of dialogue with the sound's syllables."),
      compare: z.boolean().optional().describe("Load the previous version as B so the user can switch A/B (B key) at the same moment. Use after a change when the difference is subtle."),
    },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      ws.requireKind(name);
      const url = await ensurePlayer();
      if ((a.clip || a.intensity) && ws.kindOf(name) !== "song") throw new Error("clip and intensity are for adaptive songs.");
      if (a.text && ws.kindOf(name) !== "sfx") throw new Error("text is spoken with a voice sound (category voice), not a song.");
      await ws.setFocus(name, {
        variation: a.variation ?? 1,
        nonce: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        ...(a.clip ? { clip: a.clip } : {}),
        ...(a.intensity ? { intensity: a.intensity } : {}),
        ...(a.compare ? { compare: true } : {}),
        ...(a.text ? { text: a.text } : {}),
      });
      if (!url) return ok(`The player is disabled or could not start, so nothing played. Ask the user to listen to an export instead.`);
      return ok(
        `Sent "${name}" to the player at ${url} (it plays when the page is open and the user has clicked it once to allow sound; otherwise use open_player).${a.compare ? " The previous version is loaded as B: the user presses B to switch at the same moment." : ""} Ask the user how it sounds.`,
      );
    }),
);

server.registerTool(
  "export",
  {
    title: "Export",
    description:
      '"wav": one mono WAV per variation (name.wav or name_1.wav, name_2.wav …); loops carry loop points. "godot-randomizer": the WAVs plus name.tres, an AudioStreamRandomizer that picks a variation on every play (res:// paths when outDir is inside a Godot project). "godot-voice" (category voice): the syllables, name.tres and tonequill_voice.gd, which speaks lines in game (say(text), speak_char(c)). Songs: "wav" (loop points from the loop start; Godot loops it on import), "midi" (one track per instrument, drums on channel 10), or "godot-adaptive" for songs with stems or clips (a WAV per clip and stem, name.tres and tonequill_music.gd: guide topic "adaptive").',
    inputSchema: {
      name: zName,
      format: z.enum([...EXPORT_FORMATS, "midi", "godot-adaptive"]),
      outDir: z.string().optional().describe("Folder (absolute, or relative to the workspace). Default: <workspace>/exports."),
      sampleRate: z.union(SAMPLE_RATES.map((r) => z.literal(r)) as unknown as [z.ZodLiteral<44100>, z.ZodLiteral<48000>]).optional().describe("Default 44100."),
      bitDepth: z.union([z.literal(16), z.literal(24)]).optional().describe("Default 16."),
      variations: z.array(z.number().int().min(1)).optional().describe("Subset of variations (default all)."),
      randomPitch: z.number().min(0).max(12).optional().describe("godot-randomizer: ± semitones of random pitch per play."),
      randomVolumeDb: z.number().min(0).max(12).optional().describe("godot-randomizer: ± dB of random volume per play."),
      playbackMode: z.enum(PLAYBACK_MODES).optional().describe('godot-randomizer, default "random-no-repeat".'),
    },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      const outDir = a.outDir ? path.resolve(ws.root, a.outDir) : ws.exportsDir;
      if (ws.kindOf(name) === "song") {
        if (a.format === "godot-randomizer" || a.format === "godot-voice") throw new Error('Songs export as "wav", "midi" or "godot-adaptive".');
        const sdoc = await ws.loadSong(name);
        const resDir = a.format === "godot-adaptive" ? await findGodotResDir(outDir) : null;
        const files = buildSongExport(sdoc.spec, name, { format: a.format, sampleRate: a.sampleRate, bitDepth: a.bitDepth, sounds: sdoc.sounds, resDir });
        const paths = await writeExport(files, outDir);
        const godot =
          a.format === "godot-adaptive"
            ? `\n${resDir ? `Godot paths: ${resDir}…` : "Not inside a Godot project: the .tres uses relative paths; keep the files together."} Attach tonequill_music.gd to an AudioStreamPlayer with the .tres as its stream; call set_intensity(level) and switch_to(clip).`
            : "";
        return ok(`Exported ${paths.length} file(s):\n${paths.map((p) => `- ${p}`).join("\n")}${godot}`);
      }
      if (a.format === "midi" || a.format === "godot-adaptive") throw new Error(`"${a.format}" is for songs.`);
      const doc = await ws.load(name);
      const resDir = a.format.startsWith("godot-") ? await findGodotResDir(outDir) : null;
      const files = buildExport(doc.spec, name, {
        format: a.format as (typeof EXPORT_FORMATS)[number],
        sampleRate: a.sampleRate,
        bitDepth: a.bitDepth,
        variations: a.variations,
        randomPitch: a.randomPitch,
        randomVolumeDb: a.randomVolumeDb,
        playbackMode: a.playbackMode,
        resDir,
      });
      const paths = await writeExport(files, outDir);
      const godot = a.format === "godot-randomizer" ? `\n${resDir ? `Godot paths: ${resDir}…` : "Not inside a Godot project: the .tres uses relative paths; keep it next to the WAVs."}` : "";
      return ok(`Exported ${paths.length} file(s):\n${paths.map((p) => `- ${p}`).join("\n")}${godot}`);
    }),
);

server.registerTool(
  "manage_sound",
  {
    title: "Manage sound",
    description: "duplicate, rename, delete (moves to the workspace trash), undo (restore the previous saved version), notes (set the notes).",
    inputSchema: {
      action: z.enum(["duplicate", "rename", "delete", "undo", "notes"]),
      name: zName,
      to: z.string().optional().describe("New name (duplicate, rename)."),
      notes: z.string().optional(),
    },
  },
  async (a) =>
    run(async () => {
      const name = validateName(a.name);
      switch (a.action) {
        case "duplicate": {
          const to = validateName(a.to ?? "");
          if (await ws.exists(to)) throw new Error(`"${to}" already exists.`);
          if (ws.kindOf(name) === "song") {
            const sdoc = await ws.loadSong(name);
            await ws.saveSong(to, newSongDoc(sdoc.spec, sdoc.sounds));
          }
          else await ws.save(to, newDoc((await ws.load(name)).spec));
          await ws.setFocus(to);
          return ok(`Duplicated "${name}" as "${to}".`);
        }
        case "rename": {
          const to = validateName(a.to ?? "");
          const isSfx = ws.kindOf(name) === "sfx";
          await ws.withLock(name, () => ws.rename(name, to));
          const moved = isSfx ? await ws.moveSoundRefs(name, to) : [];
          await ws.setFocus(to);
          return ok(`Renamed "${name}" to "${to}".${moved.length ? ` Songs now pointing at it: ${moved.join(", ")}.` : ""}`);
        }
        case "delete": {
          const users = ws.kindOf(name) === "sfx" ? await ws.songsUsing(name) : [];
          const dest = await ws.withLock(name, () => ws.remove(name));
          const warn = users.length ? `
Warning: songs ${users.join(", ")} use it and will not render until it is restored or they stop using it.` : "";
          return ok(`Deleted "${name}" (moved to ${dest}).${warn}`);
        }
        case "undo": {
          const done = await ws.withLock(name, () => ws.undo(name));
          if (!done) return ok(`Nothing to undo for "${name}".`);
          await ws.setFocus(name);
          return ok(`Restored the previous version of "${name}" (${await ws.historyCount(name)} more undo step(s) available).`);
        }
        case "notes": {
          return ws.withLock(name, async () => {
            if (ws.kindOf(name) === "song") {
              const sdoc = await ws.loadSong(name);
              sdoc.spec.notes = a.notes || undefined;
              await ws.saveSong(name, sdoc);
              return ok(`Notes of "${name}" ${a.notes ? "updated" : "cleared"}.`);
            }
            const doc = await ws.load(name);
            doc.spec.notes = a.notes || undefined;
            await ws.save(name, doc);
            return ok(`Notes of "${name}" ${a.notes ? "updated" : "cleared"}.`);
          });
        }
      }
    }),
);

server.registerTool(
  "analyze_wav",
  {
    title: "Analyze a WAV",
    description:
      "Measures and previews an existing WAV file (a reference the user likes, or an export): loudness, envelope, pitch path, band balance, timeline and the preview image. Use it to match a reference sound.",
    inputSchema: {
      path: z.string().describe("Path to a .wav file (absolute, or relative to the workspace)."),
      from: z.number().min(0).optional(),
      to: z.number().min(0).optional(),
    },
    annotations: { readOnlyHint: true },
  },
  async (a) =>
    run(async () => {
      const file = path.resolve(ws.root, a.path);
      const wav = decodeWav(await readFile(file));
      const an = analyze(wav.samples, wav.sampleRate);
      const title = `${path.basename(file).toUpperCase()} · ${Math.round(an.duration * 1000)}MS · ${an.loudness.toFixed(1)} LUFS`;
      const png = renderPreview({ title, samples: wav.samples, sampleRate: wav.sampleRate, from: a.from, to: a.to });
      return ok(
        `${file}: ${wav.channels} channel(s) (analyzed as mono), ${wav.sampleRate} Hz, ${wav.bits}-bit\n${analysisText(an)}\nTimeline:\n${timelineText(an)}`,
        [imageContent(png)],
      );
    }),
);

server.registerTool(
  "import_sample",
  {
    title: "Import samples",
    description:
      'Copies recorded WAV files into the workspace samples/ folder so sound layers can play them ({"sample": name}): one file, or a folder of them (a sample pack, subfolders kept). Returns each sample\'s length, level, leading silence and pitch. Only use recordings the user has the right to use (their own, CC0 or licensed).',
    inputSchema: {
      path: z.string().describe("A .wav file or a folder of them (absolute, or relative to the workspace)."),
      name: z.string().optional().describe('Sample name for a file ("steps/wood_1"), or folder for a folder ("steps/wood"). Default: the file or folder name.'),
      overwrite: z.boolean().optional(),
    },
  },
  async (a) =>
    run(async () => {
      const names = await ws.importSamples(path.resolve(ws.root, a.path), a.name, a.overwrite === true);
      const lines = names.map((n, i) => {
        const d = ws.loadSample(n)!;
        if (i >= 40) return `- ${n}`;
        const an = analyze(d.data, d.sampleRate);
        const pitch = an.pitchPath.length ? ` · pitch ${an.pitchPath.slice(0, 3).join(" → ")}` : " · no clear pitch";
        const lead = an.leadingSilence > 0.005 ? ` · starts after ${Math.round(an.leadingSilence * 1000)} ms (sample.from skips it)` : "";
        return `- ${n}: ${an.duration.toFixed(2)} s, ${d.channels === 1 ? "mono" : `${d.channels} ch (mixed to mono)`}, ${d.sampleRate} Hz · ${an.loudness.toFixed(1)} LUFS · peak ${an.peakDb.toFixed(1)} dBFS${lead}${pitch}`;
      });
      return ok(`Imported ${names.length} sample(s) into ${ws.samplesDir}:\n${lines.join("\n")}\nUse them as layers: {"sample": "${names[0]}"}${names.length > 1 ? `, or {"sample": {"pick": [${names.slice(0, 3).map((n) => `"${n}"`).join(", ")}…]}} for a different take per variation` : ""}.`);
    }),
);

server.registerTool(
  "open_player",
  {
    title: "Open player",
    description: "Returns the local player URL (sound list, playback, variations, layer mute/solo, JSON editing, export) and opens it in the user's browser. Optionally focuses a sound.",
    inputSchema: {
      name: zName.optional(),
      open: z.boolean().optional().describe("Open the browser (default true)."),
    },
  },
  async (a) =>
    run(async () => {
      const url = await ensurePlayer();
      if (!url) throw new Error("The player is disabled (TONEQUILL_NO_PLAYER) or could not start; see server logs.");
      let target = url;
      if (a.name) {
        const name = validateName(a.name);
        await ws.setFocus(name);
        target = `${url}#${encodeURIComponent(name)}`;
      }
      if (a.open !== false) openBrowser(target);
      return ok(`Player: ${target}${a.open !== false ? " (opened in the browser)" : ""}`);
    }),
);

const transport = new StdioServerTransport();
await server.connect(transport);
// Exit with the client even if player connections (SSE) are still open.
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));
log(`v${VERSION} ready · workspace ${ws.root}`);
