/** Game-ready exports: WAV files, Godot AudioStreamRandomizer resources, MIDI and adaptive music. */
import { promises as fs } from "node:fs";
import path from "node:path";
import { songToMidi } from "./midi.ts";
import type { SfxSpec } from "./sfx.ts";
import { adaptiveTres, CLIP_SCRIPT, MUSIC_SCRIPT, type AdaptiveClipFiles } from "./godot.ts";
import { adaptiveOf, resolveSong, type SongSpec, type SoundLibrary } from "./song.ts";
import { renderClips, renderSong } from "./songsynth.ts";
import { renderSpec } from "./synth.ts";
import { encodeWav, type BitDepth } from "./wav.ts";

export const EXPORT_FORMATS = ["wav", "godot-randomizer"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const PLAYBACK_MODES = ["random-no-repeat", "random", "sequential"] as const;
export type PlaybackMode = (typeof PLAYBACK_MODES)[number];

export interface ExportOptions {
  format: ExportFormat;
  sampleRate?: number;
  bitDepth?: BitDepth;
  /** 1-based variations to include (default: all). */
  variations?: number[];
  /** godot-*: res:// folder the files land in (e.g. "res://sfx/"); otherwise paths are relative. */
  resDir?: string | null;
  /** godot-randomizer: random pitch range in semitones (±). */
  randomPitch?: number;
  /** godot-randomizer: random volume range in dB (±). */
  randomVolumeDb?: number;
  playbackMode?: PlaybackMode;
}

export interface ExportFile {
  /** Relative path with "/" separators. */
  path: string;
  data: Buffer;
  mime: string;
}

/** File names for each variation: "coin.wav" or "coin_1.wav", "coin_2.wav", … */
export function wavNames(name: string, variations: readonly number[], total: number): string[] {
  return variations.map((v) => (total > 1 ? `${name}_${v}.wav` : `${name}.wav`));
}

function gdFloat(n: number): string {
  return Number.isInteger(n) ? `${n}.0` : String(Math.round(n * 100000) / 100000);
}

function gdString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function buildExport(spec: SfxSpec, name: string, o: ExportOptions): ExportFile[] {
  const total = spec.variations ?? 1;
  const vars = (o.variations?.length ? o.variations : Array.from({ length: total }, (_, i) => i + 1)).filter(
    (v, i, a) => Number.isInteger(v) && v >= 1 && v <= total && a.indexOf(v) === i,
  );
  if (!vars.length) throw new Error(`No valid variations to export (this sound has ${total}).`);
  const names = wavNames(name, vars, total);
  const files: ExportFile[] = vars.map((v, i) => {
    const r = renderSpec(spec, v, { sampleRate: o.sampleRate });
    return { path: names[i], data: encodeWav(r.samples, r.sampleRate, o.bitDepth ?? 16, { loop: r.loop !== null }), mime: "audio/wav" };
  });
  if (o.format === "wav") return files;

  // godot-randomizer: the .tres sits next to the WAVs.
  const dir = path.posix.dirname(name);
  const ref = (wav: string) => (o.resDir ? `${o.resDir}${wav}` : path.posix.relative(dir === "." ? "" : dir, wav));
  const mode = PLAYBACK_MODES.indexOf(o.playbackMode ?? "random-no-repeat");
  const pitch = Math.pow(2, Math.max(0, o.randomPitch ?? 0) / 12);
  const lines = [`[gd_resource type="AudioStreamRandomizer" load_steps=${files.length + 1} format=3]`, ""];
  files.forEach((f, i) => lines.push(`[ext_resource type="AudioStream" path="${gdString(ref(f.path))}" id="${i + 1}_sfx"]`));
  lines.push("", "[resource]");
  lines.push(`playback_mode = ${mode}`);
  lines.push(`random_pitch = ${gdFloat(pitch)}`);
  lines.push(`random_volume_offset_db = ${gdFloat(Math.max(0, o.randomVolumeDb ?? 0))}`);
  lines.push(`streams_count = ${files.length}`);
  files.forEach((_, i) => {
    lines.push(`stream_${i}/stream = ExtResource("${i + 1}_sfx")`);
    lines.push(`stream_${i}/weight = 1.0`);
  });
  files.push({ path: `${name}.tres`, data: Buffer.from(lines.join("\n") + "\n"), mime: "text/plain" });
  return files;
}

export const SONG_EXPORT_FORMATS = ["wav", "midi", "godot-adaptive"] as const;
export type SongExportFormat = (typeof SONG_EXPORT_FORMATS)[number];

/** A song as one WAV (loop points from the loop start to the end) or a MIDI file. */
export function buildSongExport(
  spec: SongSpec,
  name: string,
  o: { format: SongExportFormat; sampleRate?: number; bitDepth?: BitDepth; sounds?: SoundLibrary; resDir?: string | null },
): ExportFile[] {
  if (o.format === "godot-adaptive") return buildAdaptiveExport(spec, name, o);
  const song = resolveSong(spec, o.sounds);
  if (o.format === "midi") return [{ path: `${name}.mid`, data: songToMidi(song), mime: "audio/midi" }];
  const r = renderSong(song, { sampleRate: o.sampleRate });
  const loop = r.loopStart !== null;
  const data = encodeWav(r.stereo ? [r.stereo.l, r.stereo.r] : r.samples, r.sampleRate, o.bitDepth ?? 16, loop ? { loop, loopStart: r.loopStart! * r.sampleRate } : {});
  return [{ path: `${name}.wav`, data, mime: "audio/wav" }];
}

/**
 * Adaptive music for Godot: a WAV per clip and stem (name_battle_drums.wav), name.tres (an
 * AudioStreamSynchronized of the stems, or an AudioStreamInteractive of the clips with the song's
 * transitions) and the scripts it needs (tonequill_clip.gd, tonequill_music.gd) next to it.
 */
function buildAdaptiveExport(spec: SongSpec, name: string, o: { sampleRate?: number; bitDepth?: BitDepth; sounds?: SoundLibrary; resDir?: string | null }): ExportFile[] {
  const ad = adaptiveOf(spec);
  if (!ad.stems && ad.clips.length === 1) throw new Error('"godot-adaptive" needs stems or clips (guide topic "adaptive"); a plain song exports as "wav".');
  const renders = renderClips(spec, o.sounds, { sampleRate: o.sampleRate, stems: true });
  const multi = renders.length > 1;
  const files: ExportFile[] = [];
  const clips: AdaptiveClipFiles[] = renders.map((c) => {
    const r = c.render;
    const loop = r.loopStart !== null;
    const wavOpts = loop ? { loop, loopStart: r.loopStart! * r.sampleRate } : {};
    // Stems that are silent in this clip are left out of it.
    const sounding = r.stems.filter((st) => st.peakDb > -120);
    const parts = ad.stems ? (sounding.length ? sounding : r.stems.slice(0, 1)) : [null];
    const wavs = parts.map((st) => {
      const p = `${name}${multi ? `_${c.name}` : ""}${st ? `_${st.name}` : ""}.wav`;
      const channels = st ? st.channels : r.stereo ? [r.stereo.l, r.stereo.r] : [r.samples];
      files.push({ path: p, data: encodeWav(channels, r.sampleRate, o.bitDepth ?? 16, wavOpts), mime: "audio/wav" });
      return { stem: st?.name ?? null, path: p };
    });
    return { name: c.name, beats: c.song.bars * c.song.beats, loops: loop, wavs };
  });
  const dir = path.posix.dirname(name);
  const inDir = (f: string) => (dir === "." ? f : `${dir}/${f}`);
  const ref = (p: string) => (o.resDir ? `${o.resDir}${p}` : path.posix.relative(dir === "." ? "" : dir, p));
  const clipScript = inDir("tonequill_clip.gd");
  const tres = adaptiveTres(ad, clips, { tempo: spec.tempo, beatsPerBar: spec.beats ?? 4, clipScript, ref });
  files.push({ path: `${name}.tres`, data: Buffer.from(tres), mime: "text/plain" });
  if (multi) files.push({ path: clipScript, data: Buffer.from(CLIP_SCRIPT), mime: "text/plain" });
  files.push({ path: inDir("tonequill_music.gd"), data: Buffer.from(MUSIC_SCRIPT), mime: "text/plain" });
  return files;
}

/** Finds the Godot project containing dir and returns dir as a res:// folder ("res://sfx/"), or null. */
export async function findGodotResDir(dir: string): Promise<string | null> {
  const target = path.resolve(dir);
  let cur = target;
  for (;;) {
    try {
      await fs.access(path.join(cur, "project.godot"));
      const rel = path.relative(cur, target).split(path.sep).join("/");
      return `res://${rel ? `${rel}/` : ""}`;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      cur = parent;
    }
  }
}

export async function writeExport(files: readonly ExportFile[], outDir: string): Promise<string[]> {
  const out: string[] = [];
  for (const f of files) {
    const p = path.join(outDir, ...f.path.split("/"));
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, p.endsWith(".tres") ? await keepGodotUid(p, f.data) : f.data);
    out.push(p);
  }
  return out;
}

/**
 * Godot gives a resource a uid the first time a project sees it, and scenes refer to it by that uid.
 * When re-exporting over such a file, keep its uid so those references stay valid.
 */
async function keepGodotUid(file: string, data: Buffer): Promise<Buffer> {
  let old: string;
  try {
    old = await fs.readFile(file, "utf8");
  } catch {
    return data;
  }
  const uid = /^\[gd_resource [^\]\n]*uid="(uid:\/\/[a-z0-9]+)"/.exec(old)?.[1];
  const text = data.toString();
  if (!uid || /^\[gd_resource [^\]\n]*uid=/.test(text)) return data;
  return Buffer.from(text.replace(/^\[gd_resource ([^\]\n]*)\]/, `[gd_resource $1 uid="${uid}"]`));
}
