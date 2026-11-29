import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { docFromJSON, docToJSON, stringifySpec, type SfxDoc, type SfxSpec } from "./sfx.ts";
import { songDocFromJSON, songDocToJSON, songSoundRefs, type SongDoc } from "./song.ts";

export type Kind = "sfx" | "song";
export const EXTS: Record<Kind, string> = { sfx: ".sfx.json", song: ".song.json" };
const KINDS = Object.keys(EXTS) as Kind[];
export const META_DIR = ".tonequill";
export const EXPORTS_DIR = "exports";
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
  play?: { variation: number | "random" | "sequence"; nonce: string; clip?: string; intensity?: string };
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

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  get metaDir(): string {
    return path.join(this.root, META_DIR);
  }

  get exportsDir(): string {
    return path.join(this.root, EXPORTS_DIR);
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
          if (e.name.startsWith(".") || e.name === "node_modules" || (!prefix && e.name === EXPORTS_DIR)) continue;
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
