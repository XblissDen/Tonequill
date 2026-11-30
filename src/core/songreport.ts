/** What Claude reads about a song: harmony by bar, ranges, key check, level, and problems. */
import { db, LOOP_LOUDNESS_WINDOW, loopSeam, loudnessMax } from "./analysis.ts";
import type { Finding } from "./audit.ts";
import { detectChord, inKey, noteName, romanNumeral, type Chord } from "./theory.ts";
import { adaptiveOf, DEFAULT_TRANSITION, isDerived, MAIN_CLIP, noteSpans, type Adaptive, type NoteEvent, type Song, type SongSpec, type SoundLibrary, type Transition } from "./song.ts";
import { renderClips, type ClipRender, type SongRendered } from "./songsynth.ts";

/** Semitones an event's written notes are shifted by when they sound (instrument transpose + master pitch). */
function shiftOf(song: Song, e: NoteEvent): number {
  return song.instruments[e.channel].transpose + song.master.pitch;
}

/** The distinct sounding pitches of a note: chord tones, arpeggio notes, glide targets. */
function soundingPitches(song: Song, e: NoteEvent): number[] {
  const shift = shiftOf(song, e);
  return [...new Set(noteSpans(e).map((sp) => sp.midi + shift))];
}

const STEP_NAMES: Record<number, string> = { 1: "quarters", 2: "8ths", 3: "triplet 8ths", 4: "16ths", 6: "triplet 16ths", 8: "32nds" };

export function clock(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
}

/** The chord spelled between times a and z, from all melodic notes weighted by how long they sound. */
function chordIn(song: Song, a: number, z: number): Chord | null {
  const w = new Float64Array(12);
  // The bass part is the channel with the lowest notes here; its bass note is the pitch it holds
  // longest (notes at the start count extra), not merely its lowest one.
  const perChannel = new Map<string, { sum: number; n: number; w: Float64Array; low: Float64Array }>();
  for (const e of song.events) {
    if (!e.midis.length) continue;
    const shift = shiftOf(song, e);
    for (const sp of noteSpans(e)) {
      const overlap = Math.min(z, sp.to) - Math.max(a, sp.from);
      if (overlap <= 0) continue;
      let c = perChannel.get(e.channel);
      if (!c) perChannel.set(e.channel, (c = { sum: 0, n: 0, w: new Float64Array(12), low: new Float64Array(12).fill(Infinity) }));
      const m = sp.midi + shift;
      const p = ((m % 12) + 12) % 12;
      const weight = overlap * sp.weight;
      w[p] += weight;
      c.sum += m;
      c.n++;
      c.w[p] += weight * (Math.abs(sp.from - a) < 1e-6 ? 1.5 : 1);
      c.low[p] = Math.min(c.low[p], m);
    }
  }
  let bass: number | null = null;
  let lowestMean = Infinity;
  for (const c of perChannel.values()) {
    const mean = c.sum / c.n;
    if (mean < lowestMean) {
      lowestMean = mean;
      // Held longest; between equally long ones (a block chord) the lowest note is the bass.
      const top = Math.max(...c.w);
      let pick = -1;
      for (let p = 0; p < 12; p++) if (c.w[p] >= top * 0.999 && (pick < 0 || c.low[p] < c.low[pick])) pick = p;
      bass = pick;
    }
  }
  return detectChord(w, bass, song.key);
}

/**
 * The chords of each bar: one, or two when the harmony clearly changes halfway (the halves have
 * different roots).
 */
export function chordsByBar(song: Song): (Chord | null)[][] {
  const out: (Chord | null)[][] = [];
  for (let bar = 0; bar < song.bars; bar++) {
    const a = bar * song.barTime;
    const z = a + song.barTime;
    const full = chordIn(song, a, z);
    if (song.beats % 2 === 0) {
      const mid = a + song.barTime / 2;
      const h1 = chordIn(song, a, mid);
      const h2 = chordIn(song, mid, z);
      if (h1 && h2 && h1.quality !== "?" && h2.quality !== "?" && h1.root !== h2.root) {
        out.push([h1, h2]);
        continue;
      }
    }
    out.push([full]);
  }
  return out;
}

function chordLabel(c: Chord | null, song: Song): string {
  if (!c) return "—";
  return song.key ? `${c.name} (${romanNumeral(c, song.key)})` : c.name;
}

/** -0.3 → "L30", 0.5 → "R50", 0 → "C". */
export function panLabel(p: number): string {
  const v = Math.round(Math.abs(p) * 100);
  return v === 0 ? "C" : `${p < 0 ? "L" : "R"}${v}`;
}

function instrumentSource(i: SongSpec["instruments"][string], inst: Song["instruments"][string], song: Song): string {
  if (i.preset) return i.preset;
  if (i.sound) return `sound ${i.sound} at ${noteName(inst.root, song.key)}`;
  if (!i.drums) return "custom";
  const refs = Object.entries(i.drums).filter(([, h]) => h.sound).map(([k, h]) => `${k}=${h.sound}`);
  return refs.length ? `kit, ${refs.join(" ")}` : "custom kit";
}

export function songHeadline(name: string, spec: SongSpec, song: Song): string {
  const loop =
    song.loopBar === null ? "no loop" : song.loopBar === 0 ? "loops from bar 1" : `intro ${song.loopBar} bar(s), loops from bar ${song.loopBar + 1}`;
  const insts = Object.entries(spec.instruments)
    .map(([n, i]) => {
      const pan = song.stereo && song.instruments[n].pan ? `, ${panLabel(song.instruments[n].pan)}` : "";
      return `${n} (${instrumentSource(i, song.instruments[n], song)}${pan})`;
    })
    .join(", ");
  return `"${name}" · song · ${song.tempo} BPM · ${song.beats}/4 in ${STEP_NAMES[song.steps] ?? `${song.steps} steps/beat`}${song.swing ? ` · swing ${song.swing}` : ""}${song.stereo ? "" : " · mono"} · ${song.key?.name ?? "no key"} · ${song.bars} bars (${clock(song.duration)}) · ${loop} · instruments: ${insts}`;
}

/** Sections with the chord of every bar; repeated sections point back instead of repeating. */
export function harmonyText(song: Song): string {
  const chords = chordsByBar(song);
  const seen = new Map<string, string>();
  const lines: string[] = [];
  for (const s of song.sections) {
    const range = s.bars > 1 ? `${s.startBar + 1}–${s.startBar + s.bars}` : `${s.startBar + 1}`;
    const prev = seen.get(s.pattern);
    if (prev) {
      lines.push(`  ${range} ${s.pattern}: as bars ${prev}`);
      continue;
    }
    seen.set(s.pattern, range);
    const cs = chords.slice(s.startBar, s.startBar + s.bars).map((cc) =>
      cc.length > 1 && song.key
        ? `${cc.map((c) => c?.name ?? "—").join(" → ")} (${cc.map((c) => (c ? romanNumeral(c, song.key!) : "—")).join(" → ")})`
        : cc.map((c) => chordLabel(c, song)).join(" → "),
    );
    lines.push(`  ${range} ${s.pattern}: ${cs.join(" · ")}`);
    if (lines.length >= 40) {
      lines.push("  …");
      break;
    }
  }
  return `Harmony by bar (all melodic parts; bass decides inversions):\n${lines.join("\n")}`;
}

export function channelsText(song: Song): string {
  const beatsTotal = song.bars * song.beats;
  const parts = Object.values(song.instruments).map((inst) => {
    const evs = song.events.filter((e) => e.channel === inst.name);
    if (!evs.length) return `${inst.name}: silent`;
    if (inst.kind === "drums") {
      const counts = new Map<string, number>();
      for (const e of evs) for (const h of e.hits) counts.set(h, (counts.get(h) ?? 0) + 1);
      return `${inst.name}: ${[...counts].map(([k, n]) => `${k} ${n}`).join(", ")}`;
    }
    const ms = evs.flatMap((e) => soundingPitches(song, e));
    const lo = Math.min(...ms);
    const hi = Math.max(...ms);
    return `${inst.name}: ${noteName(lo, song.key)}–${noteName(hi, song.key)}, ${evs.length} notes (${(evs.length / beatsTotal).toFixed(1)}/beat)`;
  });
  return `Parts: ${parts.join(" · ")}`;
}

/** Checks of one rendered clip; other clips than main prefix their findings with the clip name. */
function clipAudit(song: Song, r: SongRendered): Finding[] {
  const out: Finding[] = [];
  const main = song.clip === MAIN_CLIP;
  if (!song.events.length) out.push({ level: "error", text: "the song has no notes." });
  if (r.peakDb > -0.05) {
    out.push({
      level: "error",
      text: main
        ? `peak ${db(r.peakDb, "dBFS")}: clipping. Lower master.gain or use level mode "loudness".`
        : `peak ${db(r.peakDb, "dBFS")} at main's gain: clipping. Lower its loudest parts, or set master.level.limit true.`,
    });
  }
  if (main && r.shortfallDb > 0.5) {
    out.push({ level: "warn", text: `${r.shortfallDb.toFixed(1)} dB below the loudness target: peaks hit the ceiling first. Tame spiky drums (lower their gain) or set master.level.limit true.` });
  }
  if (song.key) {
    const off: string[] = [];
    let n = 0;
    for (const e of song.events) {
      const shift = shiftOf(song, e);
      for (const written of new Set(noteSpans(e).map((sp) => sp.midi))) {
        const m = written + shift;
        if (inKey(song.key, m)) continue;
        n++;
        const sounds = shift ? ` (sounds ${noteName(m, song.key)})` : "";
        if (off.length < 6) off.push(`${e.channel} bar ${e.bar + 1} step ${e.barStep + 1} ${noteName(written, song.key)}${sounds}`);
      }
    }
    if (n) {
      out.push({
        level: "warn",
        text: `${n} note(s) outside ${song.key.name}: ${off.join(", ")}${n > off.length ? ", …" : ""}. Fine for deliberate passing or borrowed notes; otherwise move them to the scale.`,
      });
    }
  }
  const low: string[] = [];
  for (const e of song.events) {
    for (const sounding of soundingPitches(song, e)) {
      if (sounding < 28 && low.length < 4) low.push(`${e.channel} bar ${e.bar + 1} ${noteName(sounding, song.key)}`);
    }
  }
  if (low.length) out.push({ level: "warn", text: `notes below E1 (41 Hz) are inaudible on laptop and phone speakers: ${low.join(", ")}. Move the bass up an octave.` });

  if (r.loopStart !== null) {
    // Songs may change level at the loop on purpose (a drop, a pickup), so only a big jump is noted.
    const seam = loopSeam(r.samples, r.sampleRate, Math.round(r.loopStart * r.sampleRate));
    if (seam.click > 8) {
      out.push({ level: "warn", text: "the waveform jumps where the loop restarts: a click every pass. Let notes end before the last step or start the loop with a note." });
    }
    if (seam.levelJumpDb > 10) {
      out.push({ level: "info", text: `the level changes ${seam.levelJumpDb.toFixed(0)} dB at the loop point; fine for a drop or a pickup, otherwise match the energy of the last and first bar.` });
    }
    if (r.duration - r.loopStart < 10) out.push({ level: "info", text: "the loop is under 10 s; in a game it will repeat quickly. 30–90 s loops are typical for background music." });
  }
  return main ? out : out.map((f) => ({ ...f, text: `clip "${song.clip}": ${f.text}` }));
}



export function songAudit(spec: SongSpec, song: Song, r: SongRendered, extra: readonly ClipRender[] = []): Finding[] {
  const out = clipAudit(song, r);
  for (const c of extra) out.push(...clipAudit(c.song, c.render));
  const songs = [song, ...extra.map((c) => c.song)];
  const used = new Set(songs.flatMap((s) => s.events.map((e) => e.channel)));
  for (const n of Object.keys(song.instruments)) if (!used.has(n)) out.push({ level: "info", text: `instrument "${n}" never plays.` });
  const inSeq = new Set([...spec.sequence, ...Object.values(spec.clips ?? {}).flatMap((c) => c.sequence)]);
  // A pattern made from another one plays it too.
  for (const stack = [...inSeq]; stack.length; ) {
    const d = spec.patterns[stack.pop()!];
    if (isDerived(d) && !inSeq.has(d.from)) {
      inSeq.add(d.from);
      stack.push(d.from);
    }
  }
  const where = spec.clips ? "any clip" : "the sequence";
  for (const p of Object.keys(spec.patterns)) if (!inSeq.has(p)) out.push({ level: "info", text: `pattern "${p}" is not in ${where}.` });

  const ad = adaptiveOf(spec);
  const bars = new Map(songs.map((s) => [s.clip, s] as const));
  for (const t of ad.transitions) {
    if (t.start !== "same" || t.from === "any" || t.to === "any") continue;
    const a = bars.get(t.from)!;
    const b = bars.get(t.to)!;
    if (a.bars !== b.bars) {
      out.push({ level: "warn", text: `${t.from} → ${t.to} keeps the position, but the clips are ${a.bars} and ${b.bars} bars long: they drift apart. Use start "start", or match the lengths.` });
    }
  }
  for (const c of extra) {
    if (c.song.loopStart === null && !c.next && !ad.transitions.some((t) => t.via === c.name)) {
      out.push({ level: "info", text: `clip "${c.name}" ends and has no next: the music stops after it unless the game switches.` });
    }
  }
  for (const l of ad.intensity) if (!l.stems.length) out.push({ level: "info", text: `intensity "${l.name}" is silent (fine for fading out).` });
  const order = { error: 0, warn: 1, info: 2 } as const;
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

function transitionText(t: Transition): string {
  const when = { now: "at once", beat: "at the next beat", bar: "at the next bar", end: "when it ends" }[t.at];
  const fade = t.fade === "none" ? "no fade" : `${{ in: "fade in", out: "fade out", cross: "crossfade" }[t.fade]} ${t.beats} beat${t.beats === 1 ? "" : "s"}`;
  return `${t.from} → ${t.to}: ${when}, ${t.start === "same" ? "same position" : "from the start"}, ${fade}${t.via ? `, via ${t.via}` : ""}`;
}

/** Stems, intensity levels (with their loudness), clips and transitions; empty for a plain song. */
export function adaptiveText(rep: SongReport): string {
  const { adaptive: ad } = rep;
  const lines: string[] = [];
  if (ad.stems) lines.push(`Stems: ${Object.entries(ad.stems).map(([n, i]) => `${n} (${i.join(", ")})`).join(" · ")}`);
  if (rep.levels.length) {
    lines.push(`Intensity: ${rep.levels.map((l) => `${l.name} ${db(l.loudness, "LUFS")} (${l.stems.length ? l.stems.join("+") : "silent"})`).join(" → ")}`);
  }
  for (const c of rep.clips) {
    const r = c.render;
    const loop = c.song.loopBar === null ? (c.next ? `then ${c.next}` : "no loop") : c.song.loopBar === 0 ? "loops" : `loops from bar ${c.song.loopBar + 1}`;
    lines.push(`Clip "${c.name}": ${c.song.bars} bar${c.song.bars === 1 ? "" : "s"} (${clock(c.song.duration)}) · ${loop} · ${db(r.loudness, "LUFS")} at main's gain · peak ${db(r.peakDb, "dBFS")}`);
    lines.push(...harmonyText(c.song).split("\n").slice(1));
  }
  if (ad.clips.length > 1) {
    const ts = ad.transitions.length ? ad.transitions : [DEFAULT_TRANSITION];
    const hasAny = ts.some((t) => t.from === "any" && t.to === "any");
    lines.push(`Transitions: ${ts.map(transitionText).join(" · ")}${hasAny ? "" : ` · otherwise ${transitionText(DEFAULT_TRANSITION).replace(/^any → any: /, "")}`}`);
  }
  return lines.join("\n");
}

export function songSummaryText(name: string, spec: SongSpec, song: Song, r: SongRendered, findings: Finding[], adaptive = ""): string {
  const level = song.master.level;
  const lines = [
    songHeadline(name, spec, song),
    `Level: ${db(r.loudness, "LUFS")} over 3 s windows${level.mode === "loudness" ? ` (target ${level.target})` : ""} · peak ${db(r.peakDb, "dBFS")} · channel peaks ${r.channels.map((c) => `${c.name} ${db(c.peakDb)}`).join(", ")}${r.stereo ? ` · stereo width ${r.width.toFixed(2)} (side/mid; 0 = mono)` : ""}`,
    harmonyText(song),
    channelsText(song),
  ];
  if (adaptive) lines.push(adaptive);
  const serious = findings.filter((f) => f.level !== "info");
  const infos = findings.length - serious.length;
  if (serious.length) lines.push(...serious.map((f) => `${f.level === "error" ? "✗" : "!"} ${f.text}`));
  if (infos) lines.push(`(${infos} more note${infos > 1 ? "s" : ""} in audit)`);
  return lines.join("\n");
}

export interface SongReport {
  song: Song;
  render: SongRendered;
  findings: Finding[];
  adaptive: Adaptive;
  /** The clips besides main, rendered at main's gain. */
  clips: ClipRender[];
  /** Intensity levels with the loudness of their stems together (main clip). */
  levels: { name: string; stems: string[]; loudness: number }[];
}

export function buildSongReport(spec: SongSpec, sounds?: SoundLibrary): SongReport {
  const adaptive = adaptiveOf(spec);
  const [main, ...clips] = renderClips(spec, sounds, { stems: adaptive.intensity.length ? "main" : false });
  const r = main.render;
  const levels = adaptive.intensity.map((l) => {
    const parts = r.stems.filter((s) => l.stems.includes(s.name));
    const bus = (r.stereo ? [0, 1] : [0]).map((c) => {
      const x = new Float32Array(r.samples.length);
      for (const p of parts) {
        const src = p.channels[c];
        for (let i = 0; i < x.length; i++) x[i] += src[i];
      }
      return x;
    });
    return { name: l.name, stems: l.stems, loudness: loudnessMax(bus, r.sampleRate, LOOP_LOUDNESS_WINDOW) };
  });
  return { song: main.song, render: r, findings: songAudit(spec, main.song, r, clips), adaptive, clips, levels };
}
