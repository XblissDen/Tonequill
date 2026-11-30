import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, promises as fs } from "node:fs";
import path from "node:path";
import { sampleName, type SampleData, type SampleSource } from "./samples.ts";
import { decodeWav } from "./wav.ts";
import { docFromJSON, docToJSON, stringifySpec, type SfxDoc, type SfxSpec } from "./sfx.ts";
import { songDocFromJSON, songDocToJSON, songSoundRefs, type SongDoc } from "./song.ts";

export type Kind = "sfx" | "song";
export const EXTS: Record<Kind, string> = { sfx: ".sfx.json", song: ".song.json" };
const KINDS = Object.keys(EXTS) as Kind[];
export const META_DIR = ".tonequill";
export const EXPORTS_DIR = "exports";
export const SAMPLES_DIR = "samples";
/** Workspace folder name when none is given. */
export const DEFAULT_DIR = "tonequill-audio";

export function defaultWorkspaceDir(cwd: string): string {
  return path.join(cwd, DEFAULT_DIR);
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/i;
const HISTORY_LIMIT = 50;

export function validateName(name: string): string {
  const n = String(name)
    .trim()
    .replace(/\\/g, "/")
    .replace(/\.(sfx|song)\.json$/i, "");
  if (n.length === 0 || n.length > 120 || !NAME_RE.test(n)) {
    throw new Error(`Invalid name "${name}". Use letters, digits, "-" and "_", optionally in folders like "ui/click".`);
  }
  return n;
}

/** Whether a name as written in a song refers to the (validated) workspace name. */
function sameName(written: string, name: string): boolean {
  try {
    return validateName(written) === name;
  } catch {
    return false;
  }
}

/** A sample name ("steps/wood_1"); throws when it has characters a sound name could not have. */
export function validateSampleName(name: string): string {
  const n = sampleName(name);
  if (n.length === 0 || n.length > 120 || !NAME_RE.test(n)) {
    throw new Error(`Invalid sample name "${name}". Use letters, digits, "-" and "_", optionally in folders like "steps/wood_1".`);
  }
  return n;
}

/** "Footstep Wood 01.wav" → "footstep-wood-01": a file name made into a sample name. */
export function sampleNameFromFile(file: string): string {
  const base = path.basename(file).replace(/\.wav$/i, "");
  const n = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
  return n || "sample";
}

export interface SampleSummary {
  name: string;
  duration: number;
  channels: number;
  sampleRate: number;
  error?: string;
}

/** The kind of a workspace file name, or null for other files. */
export function kindOfFile(file: string): Kind | null {
  return KINDS.find((k) => file.endsWith(EXTS[k])) ?? null;
}

export interface SoundSummary {
  name: string;
  kind: Kind;
  category?: string;
  layers?: number;
  variations?: number;
  loop?: boolean;
  tempo?: number;
  notes?: string;
  updated?: string;
  error?: string;
}

export interface Focus {
  name: string;
  at: string;
  /** Set by the play tool: the player plays this once when it sees a new nonce. */
  play?: { variation: number | "random" | "sequence"; nonce: string; clip?: string; intensity?: string; compare?: boolean; text?: string };
}

function isCode(e: unknown, ...codes: string[]): boolean {
  return typeof e === "object" && e !== null && codes.includes((e as { code?: string }).code ?? "");
}

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  // Windows may briefly lock a file that the player is reading.
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 8 || !isCode(e, "EPERM", "EBUSY", "EACCES")) throw e;
      await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
}

export async function atomicWrite(file: string, data: string | Buffer): Promise<void> {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, data);
  try {
    await retry(() => fs.rename(tmp, file));
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

export function serializeDoc(doc: SfxDoc): string {
  return stringifySpec(docToJSON(doc)) + "\n";
}

export function serializeSong(doc: SongDoc): string {
  return stringifySpec(songDocToJSON(doc)) + "\n";
}

/**
 * A folder of sounds (`*.sfx.json`) and songs (`*.song.json`) plus a hidden `.tonequill/` dir for
 * history, trash and player focus. A name belongs to one kind at a time.
 */
export class Workspace {
  readonly root: string;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly samples = new Map<string, { mtime: number; size: number; data: SampleData }>();

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  get metaDir(): string {
    return path.join(this.root, META_DIR);
  }

  get exportsDir(): string {
    return path.join(this.root, EXPORTS_DIR);
  }

  get samplesDir(): string {
    return path.join(this.root, SAMPLES_DIR);
  }

  sampleFile(name: string): string {
    return path.join(this.samplesDir, ...validateSampleName(name).split("/")) + ".wav";
  }

  /**
   * A sample's audio (mono mixdown), or null when the file is missing. Synchronous, for rendering;
   * decoded once and kept until the file changes.
   */
  loadSample(name: string): SampleData | null {
    let file: string;
    try {
      file = this.sampleFile(name);
    } catch {
      return null;
    }
    let st;
    try {
      st = statSync(file);
    } catch {
      return null;
    }
    const n = validateSampleName(name);
    const hit = this.samples.get(n);
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.data;
    const wav = decodeWav(readFileSync(file));
    const data: SampleData = { name: n, sampleRate: wav.sampleRate, data: wav.samples, channels: wav.channels, loop: wav.loop ?? null };
    this.samples.set(n, { mtime: st.mtimeMs, size: st.size, data });
    return data;
  }

  /** The source to install with setSampleSource, so renders read this workspace's samples/. */
  sampleSource(): SampleSource {
    return (name) => this.loadSample(name);
  }

  /** Changes whenever one of these samples changes (for render caches). */
  sampleStamp(names: readonly string[]): string {
    if (!names.length) return "";
    const h = createHash("sha1");
    for (const n of [...names].sort()) {
      let m = "missing";
      try {
        const st = statSync(this.sampleFile(n));
        m = `${st.mtimeMs}:${st.size}`;
      } catch {
        // A missing sample fails the render anyway.
      }
      h.update(`${n}=${m};`);
    }
    return h.digest("hex").slice(0, 10);
  }

  async listSamples(): Promise<SampleSummary[]> {
    const out: SampleSummary[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (!e.name.startsWith(".")) await walk(path.join(dir, e.name), `${prefix}${e.name}/`);
          continue;
        }
        if (!e.isFile() || !/\.wav$/i.test(e.name)) continue;
        const name = prefix + e.name.replace(/\.wav$/i, "");
        try {
          const d = this.loadSample(validateSampleName(name));
          if (d) out.push({ name, duration: d.data.length / d.sampleRate, channels: d.channels, sampleRate: d.sampleRate });
        } catch (err) {
          out.push({ name, duration: 0, channels: 0, sampleRate: 0, error: (err as Error).message });
        }
      }
    };
    await walk(this.samplesDir, "");
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Copies WAV files into samples/: one file (to name, default its own name), or every WAV in a folder
   * and its subfolders (into the folder name, default the folder's own name). Returns the new names.
   */
  async importSamples(src: string, name?: string, overwrite = false): Promise<string[]> {
    const st = await fs.stat(src).catch(() => null);
    if (!st) throw new Error(`"${src}" does not exist.`);
    const jobs: { from: string; to: string }[] = [];
    if (st.isDirectory()) {
      const base = name ? validateSampleName(name) : sampleNameFromFile(src);
      const walk = async (dir: string, prefix: string): Promise<void> => {
        for (const e of await fs.readdir(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) await walk(p, `${prefix}${sampleNameFromFile(e.name)}/`);
          else if (e.isFile() && /\.wav$/i.test(e.name)) jobs.push({ from: p, to: `${base}/${prefix}${sampleNameFromFile(e.name)}` });
        }
      };
      await walk(src, "");
      if (!jobs.length) throw new Error(`No .wav files in "${src}".`);
    } else {
      jobs.push({ from: src, to: name ? validateSampleName(name) : sampleNameFromFile(src) });
    }
    if (jobs.length > 500) throw new Error(`${jobs.length} files: import at most 500 at a time.`);
    const seen = new Set<string>();
    for (const j of jobs) {
      validateSampleName(j.to);
      if (seen.has(j.to)) throw new Error(`Two files would both become "${j.to}"; rename one or import them separately.`);
      seen.add(j.to);
      if (!overwrite && existsSync(this.sampleFile(j.to))) throw new Error(`Sample "${j.to}" already exists (overwrite: true replaces it).`);
      const buf = await fs.readFile(j.from);
      try {
        decodeWav(buf);
      } catch (e) {
        throw new Error(`"${j.from}": ${(e as Error).message}`);
      }
    }
    for (const j of jobs) {
      const dest = this.sampleFile(j.to);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(j.from, dest);
    }
    return jobs.map((j) => j.to);
  }

  file(name: string, kind: Kind = "sfx"): string {
    return path.join(this.root, ...validateName(name).split("/")) + EXTS[kind];
  }

  /** Which kind of file exists under this name, or null. */
  kindOf(name: string): Kind | null {
    return KINDS.find((k) => existsSync(this.file(name, k))) ?? null;
  }

  requireKind(name: string): Kind {
    const k = this.kindOf(name);
    if (!k) throw new Error(`"${validateName(name)}" not found. Use list_sounds to see what exists.`);
    return k;
  }

  private historyDir(name: string): string {
    return path.join(this.metaDir, "history", ...validateName(name).split("/"));
  }

  async ensure(): Promise<void> {
    await fs.mkdir(this.metaDir, { recursive: true });
    try {
      await fs.writeFile(path.join(this.metaDir, ".gitignore"), "*\n", { flag: "wx" });
    } catch (e) {
      if (!isCode(e, "EEXIST")) throw e;
    }
  }

  /** Serializes async work per name so parallel tool calls cannot clobber each other. */
  async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const key = validateName(name).toLowerCase();
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.locks.set(key, tail);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }

  async exists(name: string): Promise<boolean> {
    return this.kindOf(name) !== null;
  }

  async readRaw(name: string): Promise<string> {
    const kind = this.requireKind(name);
    return retry(() => fs.readFile(this.file(name, kind), "utf8"));
  }

  private async parse(name: string, kind: Kind): Promise<unknown> {
    const raw = await retry(() => fs.readFile(this.file(name, kind), "utf8"));
    try {
      return JSON.parse(raw);
    } catch (e) {
      throw new Error(`"${validateName(name)}" is not valid JSON: ${(e as Error).message}`);
    }
  }

  async load(name: string): Promise<SfxDoc> {
    const kind = this.requireKind(name);
    if (kind !== "sfx") throw new Error(`"${validateName(name)}" is a song; use get_song / edit_song.`);
    try {
      return docFromJSON(await this.parse(name, "sfx"));
    } catch (e) {
      throw new Error(`Sound "${validateName(name)}" is not readable:\n${(e as Error).message}`);
    }
  }

  /**
   * The workspace sound effects a song spec (or song file) refers to. Missing or unreadable ones are
   * left out, so the song's own validation names them.
   */
  async songSounds(spec: unknown): Promise<Map<string, SfxSpec>> {
    const out = new Map<string, SfxSpec>();
    for (const ref of songSoundRefs(spec)) {
      try {
        if (this.kindOf(ref) === "sfx") out.set(ref, (await this.load(ref)).spec);
      } catch {
        // Reported by the song: "no sound effect ... in the workspace".
      }
    }
    return out;
  }

  /** Songs that use a sound effect (for rename/delete warnings and live updates). */
  async songsUsing(sound: string): Promise<string[]> {
    const target = validateName(sound);
    const out: string[] = [];
    for (const item of await this.list()) {
      if (item.kind !== "song") continue;
      try {
        if (songSoundRefs(await this.parse(item.name, "song")).some((r) => sameName(r, target))) out.push(item.name);
      } catch {
        // Unreadable songs use nothing.
      }
    }
    return out;
  }

  /** Points every song that uses sound `from` at `to` (after a rename). Returns the songs changed. */
  async moveSoundRefs(from: string, to: string): Promise<string[]> {
    const changed: string[] = [];
    for (const song of await this.songsUsing(from)) {
      const json = (await this.parse(song, "song")) as { instruments: Record<string, { sound?: string; drums?: Record<string, { sound?: string }> }>; updated?: string };
      for (const inst of Object.values(json.instruments)) {
        if (inst.sound && sameName(inst.sound, from)) inst.sound = to;
        for (const hit of Object.values(inst.drums ?? {})) if (hit.sound && sameName(hit.sound, from)) hit.sound = to;
      }
      json.updated = new Date().toISOString();
      await this.write(song, "song", stringifySpec(json) + "\n", true);
      changed.push(song);
    }
    return changed;
  }

  async loadSong(name: string): Promise<SongDoc> {
    const kind = this.requireKind(name);
    if (kind !== "song") throw new Error(`"${validateName(name)}" is a sound effect; use get_sfx / edit_sfx.`);
    try {
      const json = await this.parse(name, "song");
      return songDocFromJSON(json, await this.songSounds(json));
    } catch (e) {
      throw new Error(`Song "${validateName(name)}" is not readable:\n${(e as Error).message}`);
    }
  }

  async save(name: string, doc: SfxDoc, opts: { history?: boolean } = {}): Promise<void> {
    doc.updated = new Date().toISOString();
    await this.write(name, "sfx", serializeDoc(doc), opts.history !== false);
  }

  async saveSong(name: string, doc: SongDoc, opts: { history?: boolean } = {}): Promise<void> {
    doc.updated = new Date().toISOString();
    await this.write(name, "song", serializeSong(doc), opts.history !== false);
  }

  private async write(name: string, kind: Kind, text: string, history: boolean): Promise<void> {
    await this.ensure();
    const top = validateName(name).split("/")[0].toLowerCase();
    if (top === SAMPLES_DIR || top === EXPORTS_DIR) throw new Error(`"${top}/" holds ${top === SAMPLES_DIR ? "recorded samples" : "exports"}; pick another folder for "${validateName(name)}".`);
    const other = this.kindOf(name);
    if (other && other !== kind) throw new Error(`"${validateName(name)}" is already a ${other === "song" ? "song" : "sound effect"}; pick another name.`);
    const file = this.file(name, kind);
    if (history) {
      try {
        await this.pushHistory(name, kind, await fs.readFile(file));
      } catch (e) {
        if (!isCode(e, "ENOENT")) throw e;
      }
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await atomicWrite(file, text);
  }

  private async pushHistory(name: string, kind: Kind, content: Buffer): Promise<void> {
    const dir = this.historyDir(name);
    await fs.mkdir(dir, { recursive: true });
    const stamp = `${Date.now()}-${process.hrtime.bigint().toString().slice(-6)}`;
    await fs.writeFile(path.join(dir, `${stamp}${EXTS[kind]}`), content);
    const files = (await fs.readdir(dir)).filter((f) => kindOfFile(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - HISTORY_LIMIT))) await fs.rm(path.join(dir, f), { force: true });
  }

  /** Restores the previous saved version. Returns false when there is no history. */
  async undo(name: string): Promise<boolean> {
    const dir = this.historyDir(name);
    let files: string[];
    try {
      files = (await fs.readdir(dir)).filter((f) => kindOfFile(f)).sort();
    } catch {
      return false;
    }
    const last = files.at(-1);
    if (!last) return false;
    const kind = kindOfFile(last)!;
    const snap = path.join(dir, last);
    const content = await fs.readFile(snap);
    const json = JSON.parse(content.toString("utf8"));
    if (kind === "song") songDocFromJSON(json, await this.songSounds(json));
    else docFromJSON(json);
    await fs.mkdir(path.dirname(this.file(name, kind)), { recursive: true });
    await atomicWrite(this.file(name, kind), content);
    await fs.rm(snap, { force: true });
    return true;
  }

  /** Earlier saved versions, newest first: id (the history file name) and when it was replaced (ms). */
  async versions(name: string): Promise<{ id: string; at: number }[]> {
    let files: string[];
    try {
      files = (await fs.readdir(this.historyDir(name))).filter((f) => kindOfFile(f));
    } catch {
      return [];
    }
    return files
      .sort()
      .reverse()
      .map((id) => ({ id, at: Number(id.split("-")[0]) || 0 }));
  }

  /** An earlier version's JSON (as saved), by its id from versions(). */
  async readVersion(name: string, id: string): Promise<unknown> {
    if (!/^\d+-\d+\.(sfx|song)\.json$/.test(id)) throw new Error(`No version "${id}".`);
    let text: string;
    try {
      text = await fs.readFile(path.join(this.historyDir(name), id), "utf8");
    } catch {
      throw new Error(`No version "${id}" of "${validateName(name)}" (it may have been undone or pruned).`);
    }
    return JSON.parse(text);
  }

  /** Makes an earlier version current again; the current one goes to history, so this can be undone. */
  async restoreVersion(name: string, id: string): Promise<void> {
    const json = (await this.readVersion(name, id)) as Record<string, unknown>;
    const kind = kindOfFile(id)!;
    if (this.requireKind(name) !== kind) throw new Error(`Version "${id}" is a ${kind}, but "${validateName(name)}" is not.`);
    if (kind === "song") await this.saveSong(name, songDocFromJSON(json, await this.songSounds(json)));
    else await this.save(name, docFromJSON(json));
  }

  async historyCount(name: string): Promise<number> {
    try {
      return (await fs.readdir(this.historyDir(name))).filter((f) => kindOfFile(f)).length;
    } catch {
      return 0;
    }
  }

  /** Moves the file into `.tonequill/trash` (recoverable by hand). */
  async remove(name: string): Promise<string> {
    const n = validateName(name);
    const kind = this.requireKind(n);
    await this.ensure();
    const trash = path.join(this.metaDir, "trash");
    await fs.mkdir(trash, { recursive: true });
    const dest = path.join(trash, `${n.replace(/\//g, "__")}.${Date.now()}${EXTS[kind]}`);
    await retry(() => fs.rename(this.file(n, kind), dest));
    // A later file with the same name must not "undo" into this one.
    await fs.rm(this.historyDir(n), { recursive: true, force: true });
    await this.pruneEmptyDirs(path.dirname(this.file(n, kind)));
    return dest;
  }

  private async pruneEmptyDirs(dir: string): Promise<void> {
    while (dir.startsWith(this.root + path.sep)) {
      try {
        await fs.rmdir(dir);
      } catch {
        return;
      }
      dir = path.dirname(dir);
    }
  }

  async rename(from: string, to: string): Promise<void> {
    const kind = this.requireKind(from);
    if (await this.exists(to)) throw new Error(`"${validateName(to)}" already exists.`);
    await fs.mkdir(path.dirname(this.file(to, kind)), { recursive: true });
    await retry(() => fs.rename(this.file(from, kind), this.file(to, kind)));
    await this.pruneEmptyDirs(path.dirname(this.file(from, kind)));
    try {
      await fs.mkdir(path.dirname(this.historyDir(to)), { recursive: true });
      await fs.rename(this.historyDir(from), this.historyDir(to));
    } catch {
      // No history to move.
    }
  }

  async setFocus(name: string, play?: Focus["play"]): Promise<void> {
    await this.ensure();
    const focus: Focus = { name: validateName(name), at: new Date().toISOString(), ...(play ? { play } : {}) };
    await atomicWrite(path.join(this.metaDir, "focus.json"), JSON.stringify(focus));
  }

  async getFocus(): Promise<Focus | null> {
    try {
      const j = JSON.parse(await fs.readFile(path.join(this.metaDir, "focus.json"), "utf8")) as Focus;
      return typeof j.name === "string" ? j : null;
    } catch {
      return null;
    }
  }

  async list(): Promise<SoundSummary[]> {
    const out: SoundSummary[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (e.name.startsWith(".") || e.name === "node_modules" || (!prefix && (e.name === EXPORTS_DIR || e.name === SAMPLES_DIR))) continue;
          await walk(path.join(dir, e.name), `${prefix}${e.name}/`);
          continue;
        }
        const kind = e.isFile() ? kindOfFile(e.name) : null;
        if (!kind) continue;
        const name = prefix + e.name.slice(0, -EXTS[kind].length);
        try {
          validateName(name);
        } catch {
          continue;
        }
        try {
          const j = JSON.parse(await fs.readFile(path.join(dir, e.name), "utf8"));
          out.push({
            name,
            kind,
            category: kind === "song" ? "music" : j.category,
            layers: Array.isArray(j.layers) ? j.layers.length : undefined,
            variations: kind === "sfx" ? (j.variations ?? 1) : undefined,
            loop: kind === "song" ? j.loop !== false : j.loop ? true : undefined,
            tempo: kind === "song" ? j.tempo : undefined,
            notes: typeof j.notes === "string" ? j.notes : undefined,
            updated: j.updated,
          });
        } catch (err) {
          out.push({ name, kind, error: (err as Error).message });
        }
      }
    };
    await walk(this.root, "");
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
}
