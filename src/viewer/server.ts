import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { watch, promises as fs, type FSWatcher } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildExport, buildSongExport, EXPORT_FORMATS, findGodotResDir, SONG_EXPORT_FORMATS, writeExport, type ExportFormat, type SongExportFormat } from "../core/export.ts";
import { renderStrip } from "../core/preview.ts";
import { buildReport } from "../core/report.ts";
import { docFromJSON, layerNames, newDoc, parseSpec, resolveSfx, type SfxDoc } from "../core/sfx.ts";
import { specDiff } from "../core/edit.ts";
import { renderLine } from "../core/speech.ts";
import { MAIN_CLIP, newSongDoc, resolveSong, songDocFromJSON, type SongDoc } from "../core/song.ts";
import { buildSongReport, harmonyText } from "../core/songreport.ts";
import { renderClips, renderSong } from "../core/songsynth.ts";
import { renderPianoRoll } from "../core/songview.ts";
import { sampleRefs } from "../core/samples.ts";
import { EXTS, kindOfFile, META_DIR, SAMPLES_DIR, validateName, type Workspace } from "../core/store.ts";
import { render } from "../core/synth.ts";
import { VERSION } from "../core/version.ts";
import { encodeWav } from "../core/wav.ts";

const WEB_DIR = fileURLToPath(new URL("../../web/", import.meta.url));
const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/favicon.svg": ["favicon.svg", "image/svg+xml"],
};

export interface PlayerHandle {
  url: string;
  reused: boolean;
  close(): Promise<void>;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJSON(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, "Body too large");
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

/** "~/games/sfx" instead of the full path, so screenshots and streams do not show the user name. */
function homeRelative(p: string): string {
  const home = os.homedir();
  const rel = path.relative(home, p);
  return home && rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? `~${path.sep}${rel}` : p;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => path.resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

async function probe(port: number): Promise<{ app?: string; workspace?: string } | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/info`, { signal: AbortSignal.timeout(800) });
    return (await r.json()) as { app?: string; workspace?: string };
  } catch (e) {
    // Connection refused = free port. Anything else answering = taken by something else.
    const code = (e as { cause?: { code?: string } }).cause?.code;
    return code === "ECONNREFUSED" ? null : {};
  }
}

function parseMute(s: string | null): number[] {
  return (s ?? "")
    .split(",")
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0);
}

function createServer(ws: Workspace, port: number): { server: http.Server; stop: () => void } {
  const clients = new Set<http.ServerResponse>();
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  // Small render cache: key → WAV/PNG bytes. Keys include the file's updated stamp.
  const cache = new Map<string, Buffer>();
  const cached = (key: string, make: () => Buffer): Buffer => {
    let v = cache.get(key);
    if (!v) {
      v = make();
      cache.set(key, v);
      if (cache.size > 96) cache.delete(cache.keys().next().value!);
    }
    return v;
  };

  const broadcast = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };

  const timers = new Map<string, NodeJS.Timeout>();
  const schedule = (key: string, fn: () => void) => {
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        fn();
      }, 60),
    );
  };
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(ws.root, { recursive: true }, (_evt, filename) => {
      if (!filename) return;
      const rel = filename.toString().replace(/\\/g, "/");
      if (rel === `${META_DIR}/focus.json`) {
        schedule("focus", async () => {
          const focus = await ws.getFocus();
          if (focus) broadcast("focus", focus);
        });
      } else if (rel.startsWith(`${SAMPLES_DIR}/`) && /\.wav$/i.test(rel)) {
        // A recording changed: sounds and songs that play it re-render.
        const sample = rel.slice(SAMPLES_DIR.length + 1).replace(/\.wav$/i, "");
        schedule(`s:${sample}`, () => broadcast("change", { sample }));
      } else if (kindOfFile(rel) && !rel.startsWith(".") && !rel.includes("/.")) {
        const name = rel.slice(0, -EXTS[kindOfFile(rel)!].length);
        schedule(`c:${name}`, () => broadcast("change", { name }));
      }
    });
  } catch (e) {
    console.error("[tonequill] file watching unavailable:", e);
  }
  watcher?.unref();
  const heartbeat = setInterval(() => {
    for (const c of clients) c.write(": ping\n\n");
  }, 25000);
  heartbeat.unref();

  /** Adds the state of the recorded samples a spec plays to a render stamp. */
  const withSamples = (stamp: string, spec: unknown): string => {
    const s = ws.sampleStamp(sampleRefs(spec));
    return s ? `${stamp}~s${s}` : stamp;
  };

  /** A song's render stamp: its own save time plus the content of the sounds and samples it uses. */
  const songStamp = (doc: SongDoc): string => {
    const sounds = [...doc.sounds].sort(([a], [b]) => a.localeCompare(b));
    const base = sounds.length ? `${doc.updated}~${createHash("sha1").update(JSON.stringify(sounds)).digest("hex").slice(0, 10)}` : doc.updated;
    return withSamples(base, [doc.spec, ...doc.sounds.values()]);
  };

  /** The current sound, or an earlier version of it (A/B in the player). */
  const loadDoc = async (name: string, version?: string | null): Promise<{ doc: SfxDoc; stamp: string }> => {
    const doc = version ? docFromJSON(await ws.readVersion(name, version)) : await ws.load(name);
    return { doc, stamp: withSamples(doc.updated, doc.spec) };
  };

  const loadSongDoc = async (name: string, version?: string | null): Promise<SongDoc> => {
    if (!version) return ws.loadSong(name);
    const json = await ws.readVersion(name, version);
    return songDocFromJSON(json, await ws.songSounds(json));
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    // Only answer requests addressed to this local server (blocks DNS rebinding).
    if (!allowedHosts.has(req.headers.host ?? "")) throw new HttpError(403, "Forbidden host");
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const p = url.pathname;

    if (req.method === "GET") {
      const file = STATIC[p];
      if (file) {
        const data = await fs.readFile(path.join(WEB_DIR, file[0]));
        res.writeHead(200, { "Content-Type": file[1], "Cache-Control": "no-cache" });
        res.end(data);
        return;
      }
      if (p === "/api/info") {
        return sendJSON(res, 200, { app: "tonequill", version: VERSION, workspace: ws.root, exportsDir: ws.exportsDir });
      }
      if (p === "/api/sounds") {
        return sendJSON(res, 200, {
          workspace: ws.root,
          workspaceLabel: homeRelative(ws.root),
          sounds: await ws.list(),
          focus: await ws.getFocus(),
        });
      }
      if (p === "/api/sound" && ws.kindOf(url.searchParams.get("name") ?? "") === "song") {
        const name = validateName(url.searchParams.get("name") ?? "");
        const raw = await ws.readRaw(name);
        let doc: SongDoc;
        try {
          doc = await ws.loadSong(name);
        } catch (e) {
          return sendJSON(res, 200, { name, kind: "song", raw, error: (e as Error).message });
        }
        const rep = buildSongReport(doc.spec, doc.sounds);
        const { song, render: r } = rep;
        const names = Object.keys(song.instruments);
        const ad = rep.adaptive;
        const clipInfo = [{ name: MAIN_CLIP, next: null, song, render: r }, ...rep.clips].map((c) => ({
          name: c.name,
          next: c.next,
          bars: c.song.bars,
          duration: c.render.duration,
          loopStart: c.render.loopStart,
          loudness: c.render.loudness,
          // Stems with notes in this clip (the export leaves silent ones out too).
          stems: ad.stems ? Object.entries(ad.stems).filter(([, insts]) => c.song.events.some((e) => insts.includes(e.channel))).map(([n]) => n) : [],
        }));
        const source = (n: string) => {
          const i = doc.spec.instruments[n];
          return i.preset ?? i.sound ?? (song.instruments[n].kind === "drums" ? "kit" : "custom");
        };
        return sendJSON(res, 200, {
          name,
          kind: "song",
          raw,
          updated: songStamp(doc),
          sounds: [...doc.sounds.keys()],
          samples: sampleRefs([doc.spec, ...doc.sounds.values()]),
          category: "music",
          notes: doc.spec.notes ?? "",
          variations: 1,
          loop: song.loopStart !== null,
          loopStart: song.loopStart,
          tempo: song.tempo,
          key: song.key?.name ?? null,
          bars: song.bars,
          harmony: harmonyText(song),
          adaptive:
            ad.stems || ad.clips.length > 1
              ? { stems: ad.stems ? Object.keys(ad.stems) : [], levels: rep.levels, clips: clipInfo, transitions: ad.transitions, beats: song.beats }
              : null,
          layers: names.map((n) => ({ name: n, wave: source(n), muted: false })),
          target: song.master.level,
          renders: [
            {
              variation: 1,
              duration: r.duration,
              loudness: r.loudness,
              peakDb: r.peakDb,
              gainDb: r.gainDb,
              shortfallDb: r.shortfallDb,
              limiterDb: r.limiterDb,
              layers: r.channels.map((c) => ({ name: c.name, peakDb: Number.isFinite(c.peakDb) ? c.peakDb : null })),
              pitch: [],
            },
          ],
          findings: rep.findings,
        });
      }
      if (p === "/api/sound") {
        const name = validateName(url.searchParams.get("name") ?? "");
        const raw = await ws.readRaw(name);
        let doc: SfxDoc;
        let rep;
        let sfx;
        try {
          doc = docFromJSON(JSON.parse(raw));
          rep = buildReport(doc.spec);
          sfx = resolveSfx(doc.spec, 1);
        } catch (e) {
          return sendJSON(res, 200, { name, raw, error: (e as Error).message });
        }
        return sendJSON(res, 200, {
          name,
          raw,
          updated: withSamples(doc.updated, doc.spec),
          samples: sampleRefs(doc.spec),
          voice: sfx.category === "voice" ? { rate: doc.spec.voice?.rate ?? 15, variance: doc.spec.voice?.variance ?? 1 } : null,
          category: sfx.category,
          notes: doc.spec.notes ?? "",
          variations: sfx.variations,
          loop: sfx.loop !== null,
          layers: layerNames(doc.spec).map((n, i) => ({
            name: n,
            wave: doc.spec.layers[i].sample !== undefined ? "sample" : typeof doc.spec.layers[i].wave === "string" ? doc.spec.layers[i].wave : "pick",
            muted: doc.spec.layers[i].mute === true,
          })),
          target: sfx.master.level,
          renders: rep.renders.map((r, i) => ({
            variation: i + 1,
            duration: r.samples.length / r.sampleRate,
            loudness: r.loudness,
            peakDb: r.peakDb,
            gainDb: r.gainDb,
            shortfallDb: r.shortfallDb,
            limiterDb: r.limiterDb,
            layers: r.layers.map((l) => ({ name: l.name, peakDb: Number.isFinite(l.peakDb) ? l.peakDb : null })),
            pitch: rep.analyses[i].pitchPath,
          })),
          findings: rep.findings,
        });
      }
      if ((p === "/api/render.wav" || p === "/api/strip.png") && ws.kindOf(url.searchParams.get("name") ?? "") === "song") {
        const name = validateName(url.searchParams.get("name") ?? "");
        const doc = await loadSongDoc(name, url.searchParams.get("version"));
        const clip = url.searchParams.get("clip");
        if (clip) {
          // Adaptive preview: one clip, its full mix or one stem ("stem" param).
          const stem = url.searchParams.get("stem") ?? "";
          const w = url.searchParams.get("w") ?? "";
          const base = `${name}|${songStamp(doc)}|clip:${clip}`;
          const key = p === "/api/render.wav" ? `wav|${base}|${stem}` : `png|${base}|${w}`;
          let data = cache.get(key);
          if (!data) {
            const [c] = renderClips(doc.spec, doc.sounds, { stems: p === "/api/render.wav", only: clip });
            const r = c.render;
            const wav = (channels: Float32Array[]) =>
              encodeWav(channels, r.sampleRate, 16, r.loopStart !== null ? { loop: true, loopStart: r.loopStart * r.sampleRate } : {});
            if (p === "/api/render.wav") {
              // Every stem of the clip at once: the player asks for all of them.
              for (const st of r.stems) cached(`wav|${base}|${st.name}`, () => wav(st.channels));
              data = cached(key, () => (stem ? cache.get(`wav|${base}|${stem}`) : undefined) ?? wav(r.stereo ? [r.stereo.l, r.stereo.r] : [r.samples]));
            } else {
              data = cached(key, () => renderPianoRoll(c.song, { bare: true, width: Number(w) || 900, samples: r.samples, sampleRate: r.sampleRate }));
            }
          }
          res.writeHead(200, { "Content-Type": p.endsWith(".wav") ? "audio/wav" : "image/png", "Cache-Control": "no-store" });
          res.end(data);
          return;
        }
        const song = resolveSong(doc.spec, doc.sounds);
        const names = Object.keys(song.instruments);
        const mute = parseMute(url.searchParams.get("mute")).map((i) => names[i]).filter(Boolean);
        const key = `${p}|${name}|${songStamp(doc)}|${mute.join(",")}|${url.searchParams.get("w") ?? ""}`;
        const data = cached(key, () => {
          const r = renderSong(song, { mute });
          return p === "/api/render.wav"
            ? encodeWav(r.stereo ? [r.stereo.l, r.stereo.r] : r.samples, r.sampleRate, 16, r.loopStart !== null ? { loop: true, loopStart: r.loopStart * r.sampleRate } : {})
            : renderPianoRoll(song, { bare: true, width: Number(url.searchParams.get("w")) || 900, samples: r.samples, sampleRate: r.sampleRate });
        });
        res.writeHead(200, { "Content-Type": p.endsWith(".wav") ? "audio/wav" : "image/png", "Cache-Control": "no-store" });
        res.end(data);
        return;
      }
      if (p === "/api/render.wav" || p === "/api/strip.png") {
        const name = validateName(url.searchParams.get("name") ?? "");
        const v = Number(url.searchParams.get("v") ?? 1) || 1;
        const mute = parseMute(url.searchParams.get("mute"));
        const { doc, stamp } = await loadDoc(name, url.searchParams.get("version"));
        const key = `${p}|${name}|${stamp}|${v}|${mute.join(",")}|${url.searchParams.get("w") ?? ""}`;
        const data = cached(key, () => {
          const r = render(resolveSfx(doc.spec, v), { mute });
          return p === "/api/render.wav"
            ? encodeWav(r.samples, r.sampleRate, 16, { loop: r.loop !== null })
            : renderStrip(r.samples, r.sampleRate, Number(url.searchParams.get("w")) || 900);
        });
        res.writeHead(200, { "Content-Type": p.endsWith(".wav") ? "audio/wav" : "image/png", "Cache-Control": "no-store" });
        res.end(data);
        return;
      }
      if (p === "/api/speech.wav") {
        // A line of dialogue spoken with a voice sound.
        const name = validateName(url.searchParams.get("name") ?? "");
        const text = (url.searchParams.get("text") ?? "").slice(0, 400);
        const rate = Number(url.searchParams.get("rate")) || undefined;
        const { doc, stamp } = await loadDoc(name);
        const data = cached(`speech|${name}|${stamp}|${rate ?? ""}|${text}`, () => {
          const line = renderLine(doc.spec, text, { rate });
          return encodeWav(line.samples, line.sampleRate, 16);
        });
        res.writeHead(200, { "Content-Type": "audio/wav", "Cache-Control": "no-store" });
        res.end(data);
        return;
      }
      if (p === "/api/history") {
        // Earlier versions, each with what changed from it to now.
        const name = validateName(url.searchParams.get("name") ?? "");
        const now = JSON.parse(await ws.readRaw(name));
        const versions = await Promise.all(
          (await ws.versions(name)).map(async (v) => {
            try {
              const diff = specDiff(await ws.readVersion(name, v.id), now);
              return { ...v, changes: diff.length, diff };
            } catch (e) {
              return { ...v, changes: -1, diff: [], error: (e as Error).message };
            }
          }),
        );
        return sendJSON(res, 200, { versions });
      }
      if (p === "/api/version") {
        // One earlier version: its length and level, for the A/B panel.
        const name = validateName(url.searchParams.get("name") ?? "");
        const id = url.searchParams.get("id") ?? "";
        if (ws.kindOf(name) === "song") {
          const doc = await loadSongDoc(name, id);
          const r = buildSongReport(doc.spec, doc.sounds).render;
          return sendJSON(res, 200, { duration: r.duration, loudness: r.loudness, peakDb: r.peakDb, loopStart: r.loopStart, loop: r.loopStart !== null });
        }
        const { doc } = await loadDoc(name, id);
        const r = render(resolveSfx(doc.spec, Number(url.searchParams.get("v") ?? 1) || 1));
        return sendJSON(res, 200, { duration: r.samples.length / r.sampleRate, loudness: r.loudness, peakDb: r.peakDb, loopStart: 0, loop: r.loop !== null });
      }
      if (p === "/api/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write(": connected\n\n");
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
    }

    if (req.method === "POST") {
      // Cross-site pages cannot send JSON here without a preflight we never approve.
      const origin = req.headers.origin;
      if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ""))) throw new HttpError(403, "Forbidden origin");
      if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "JSON only");
    }

    if (req.method === "POST" && p === "/api/save") {
      // JSON edited in the player: one save = one undo step.
      const body = (await readBody(req)) as { name?: string; text?: string };
      const name = validateName(body.name ?? "");
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(body.text ?? "");
      } catch (e) {
        throw new HttpError(400, `Not valid JSON: ${(e as Error).message}`);
      }
      const { tonequill: _v, kind: _k, created: _c, updated: _u, ...spec } = json;
      if (json.kind === "song" || ws.kindOf(name) === "song") {
        const updated = await ws.withLock(name, async () => {
          let doc: SongDoc;
          try {
            doc = newSongDoc(spec, await ws.songSounds(spec));
          } catch (e) {
            throw new HttpError(400, (e as Error).message);
          }
          try {
            doc.created = (await ws.loadSong(name)).created;
          } catch {
            // The old file may be unreadable; keep the new stamp.
          }
          await ws.saveSong(name, doc);
          return doc.updated;
        });
        return sendJSON(res, 200, { updated });
      }
      const updated = await ws.withLock(name, async () => {
        let doc: SfxDoc;
        try {
          doc = newDoc(parseSpec(spec));
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        try {
          doc.created = (await ws.load(name)).created;
        } catch {
          // The old file may be unreadable; keep the new stamp.
        }
        await ws.save(name, doc);
        return doc.updated;
      });
      return sendJSON(res, 200, { updated });
    }

    if (req.method === "POST" && p === "/api/undo") {
      const body = (await readBody(req)) as { name?: string };
      const name = validateName(body.name ?? "");
      const done = await ws.withLock(name, () => ws.undo(name));
      return sendJSON(res, 200, { undone: done, left: await ws.historyCount(name) });
    }

    if (req.method === "POST" && p === "/api/restore") {
      const body = (await readBody(req)) as { name?: string; id?: string };
      const name = validateName(body.name ?? "");
      try {
        await ws.withLock(name, () => ws.restoreVersion(name, body.id ?? ""));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
      return sendJSON(res, 200, { restored: true });
    }

    if (req.method === "POST" && p === "/api/export") {
      const body = (await readBody(req)) as { name?: string; format?: string };
      const name = validateName(body.name ?? "");
      if (ws.kindOf(name) === "song") {
        if (!SONG_EXPORT_FORMATS.includes(body.format as SongExportFormat)) throw new HttpError(400, "Songs export as wav, midi or godot-adaptive");
        const doc = await ws.loadSong(name);
        const resDir = body.format === "godot-adaptive" ? await findGodotResDir(ws.exportsDir) : null;
        let files;
        try {
          files = buildSongExport(doc.spec, name, { format: body.format as SongExportFormat, sounds: doc.sounds, resDir });
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        const paths = await writeExport(files, ws.exportsDir);
        return sendJSON(res, 200, { paths: paths.map((x) => path.relative(ws.root, x).replace(/\\/g, "/")) });
      }
      if (!EXPORT_FORMATS.includes(body.format as ExportFormat)) throw new HttpError(400, "Unknown format");
      const doc = await ws.load(name);
      const resDir = body.format?.startsWith("godot-") ? await findGodotResDir(ws.exportsDir) : null;
      const files = buildExport(doc.spec, name, { format: body.format as ExportFormat, resDir });
      const paths = await writeExport(files, ws.exportsDir);
      return sendJSON(res, 200, { paths: paths.map((x) => path.relative(ws.root, x).replace(/\\/g, "/")) });
    }

    throw new HttpError(404, "Not found");
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 400;
      if (!res.headersSent) sendJSON(res, status, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    });
  });

  return {
    server,
    stop: () => {
      clearInterval(heartbeat);
      watcher?.close();
      for (const c of clients) c.end();
      clients.clear();
    },
  };
}

/**
 * Starts the player on 127.0.0.1, trying ports base..base+9. If a player for the same
 * workspace is already running (e.g. `npm run player` or another Claude session), reuses it.
 */
export async function startPlayer(ws: Workspace, opts: { port?: number; tries?: number } = {}): Promise<PlayerHandle> {
  const base = opts.port ?? 7430;
  const tries = opts.tries ?? 10;
  await ws.ensure();
  for (let port = base; port < base + tries; port++) {
    const existing = await probe(port);
    if (existing) {
      if (existing.app === "tonequill" && existing.workspace && samePath(existing.workspace, ws.root)) {
        return { url: `http://127.0.0.1:${port}/`, reused: true, close: async () => {} };
      }
      continue;
    }
    const { server, stop } = createServer(ws, port);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
    } catch (e) {
      stop();
      if ((e as { code?: string }).code === "EADDRINUSE") continue;
      throw e;
    }
    server.unref();
    return {
      url: `http://127.0.0.1:${port}/`,
      reused: false,
      close: () =>
        new Promise<void>((resolve) => {
          stop();
          server.close(() => resolve());
        }),
    };
  }
  throw new Error(`No free port in ${base}..${base + tries - 1}. Set TONEQUILL_PORT.`);
}

export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", '""', url.replace(/&/g, "^&")]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args as string[], { stdio: "ignore", detached: true, windowsVerbatimArguments: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Best effort: the URL is returned to the caller anyway.
  }
}
