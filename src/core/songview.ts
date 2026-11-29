/**
 * Piano roll of a song: sections, bars, every note per instrument (colored), drum hits per kit key,
 * and the waveform of the mix. What Claude reads instead of listening to a song.
 */
import { Bitmap, type RGB } from "./bitmap.ts";
import { midiToName } from "./notes.ts";
import { BG, drawWave, GRID, LANES, MUTED, PANEL, TEXT, WAVE } from "./preview.ts";
import { noteSpans, type Song } from "./song.ts";

const ACCENT: RGB = [255, 138, 76];

export interface RollOptions {
  title?: string;
  samples?: Float32Array;
  sampleRate?: number;
  /** 1-based bar range to show (inclusive). */
  fromBar?: number;
  toBar?: number;
  /** Label-free strip for the player: x maps linearly to the whole song. */
  bare?: boolean;
  width?: number;
}

export function renderPianoRoll(song: Song, o: RollOptions = {}): Buffer {
  const bare = o.bare === true;
  const W = Math.max(200, Math.min(2400, Math.round(o.width ?? 960)));
  const ML = bare ? 0 : 74;
  const MR = bare ? 0 : 14;
  const pw = W - ML - MR;
  const b0 = Math.max(0, Math.min(song.bars - 1, (o.fromBar ?? 1) - 1));
  const b1 = Math.max(b0 + 1, Math.min(song.bars, o.toBar ?? song.bars));
  const t0 = b0 * song.barTime;
  const t1 = b1 * song.barTime;
  const xOf = (t: number) => ML + ((t - t0) / (t1 - t0)) * pw;

  const names = Object.keys(song.instruments);
  const color = (ch: string): RGB => LANES[names.indexOf(ch) % LANES.length];
  const melodic = song.events.filter((e) => e.midis.length && e.time < t1 && e.time + e.duration > t0);
  const drumRows: { ch: string; key: string }[] = [];
  for (const n of names) {
    const inst = song.instruments[n];
    if (inst.kind !== "drums") continue;
    const used = new Set(song.events.filter((e) => e.channel === n).flatMap((e) => e.hits));
    for (const k of Object.keys(inst.kit!)) if (used.has(k)) drumRows.push({ ch: n, key: k });
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (const e of melodic) for (const sp of noteSpans(e)) {
    lo = Math.min(lo, sp.midi);
    hi = Math.max(hi, sp.midi);
  }
  if (lo === Infinity) {
    lo = 48;
    hi = 72;
  }
  lo -= 1;
  hi += 1;
  const range = hi - lo + 1;
  const rowH = bare ? Math.max(2, Math.min(6, Math.floor(130 / range))) : Math.max(3, Math.min(12, Math.floor(320 / range)));
  const rollH = range * rowH;
  const drumH = bare ? 5 : 11;
  const waveH = o.samples ? (bare ? 46 : 70) : 0;
  const headH = bare ? 6 : 58;
  const legendH = bare ? 0 : 26;
  const height = headH + rollH + 6 + drumRows.length * drumH + (waveH ? 6 + waveH : 0) + legendH + (bare ? 0 : 10);
  const b = new Bitmap(W, height, BG);

  // Header: title, sections, bar numbers.
  let y = 0;
  if (!bare) {
    b.text(o.title ?? "SONG", 12, 10, 2, TEXT);
    y = 28;
    for (const s of song.sections) {
      const xa = xOf(s.startTime);
      const xb = xOf(s.startTime + s.bars * song.barTime);
      if (xb < ML || xa > ML + pw) continue;
      const ca = Math.max(ML, xa);
      const cb = Math.min(ML + pw, xb);
      b.fillRect(ca, y, cb - ca - 1, 12, PANEL);
      const loopsHere = song.loopStart !== null && Math.abs(song.loopStart - s.startTime) < 1e-6;
      const label = `${s.pattern.toUpperCase()}${loopsHere ? " (LOOP)" : ""}`;
      b.text(label.slice(0, Math.max(0, Math.floor((cb - ca - 6) / 8))), ca + 5, y + 1, 2, loopsHere ? ACCENT : MUTED);
    }
    if (song.loopStart !== null && song.loopStart >= t0 && song.loopStart <= t1) {
      const lx = Math.round(xOf(song.loopStart));
      b.fillRect(lx, y, 2, 12, ACCENT);
    }
    y += 16;
    const every = Math.max(1, Math.ceil((b1 - b0) / 24));
    for (let bar = b0; bar < b1; bar += every) {
      b.text(String(bar + 1), Math.round(xOf(bar * song.barTime)) + 2, y, 2, MUTED);
    }
    y += 14;
  } else y = headH;

  // Grid: bars (strong), beats (faint) across roll and drum lanes.
  const gridTop = y;
  const gridBottom = y + rollH + 6 + drumRows.length * drumH;
  b.fillRect(ML, y, pw, rollH, PANEL);
  for (let m = lo; m <= hi; m++) {
    if (((m % 12) + 12) % 12 === 0) {
      const ry = y + (hi - m) * rowH + rowH - 1;
      b.hline(ML, ML + pw - 1, ry, GRID, 0.8);
      if (!bare) b.text(midiToName(m), ML - 6 - Bitmap.textWidth(midiToName(m), 2), ry - 8, 2, MUTED);
    } else if (song.key && !song.key.pcs.includes(((m % 12) + 12) % 12)) {
      b.fillRect(ML, y + (hi - m) * rowH, pw, rowH, BG, 0.35); // rows outside the key are darker
    }
  }
  const beatTime = song.barTime / song.beats;
  for (let t = t0; t <= t1 + 1e-9; t += beatTime) {
    const gx = Math.round(xOf(t));
    const isBar = Math.abs(t / song.barTime - Math.round(t / song.barTime)) < 1e-6;
    for (let yy = gridTop; yy < gridBottom; yy += isBar ? 1 : 3) b.set(gx, yy, [255, 255, 255], isBar ? 0.2 : 0.08);
  }
  if (song.loopStart !== null && song.loopStart >= t0 && song.loopStart <= t1) {
    const lx = Math.round(xOf(song.loopStart));
    b.fillRect(lx, gridTop, 2, gridBottom - gridTop, ACCENT, 0.8);
  }

  // Notes: chords as stacked bars, arpeggio notes striped, glides as a slanted line between pitches.
  const rowY = (m: number) => y + (hi - m) * rowH;
  for (const e of melodic) {
    const c = color(e.channel);
    const spans = noteSpans(e);
    spans.forEach((sp, i) => {
      const xa = Math.max(ML, xOf(sp.from));
      const xb = Math.min(ML + pw, xOf(sp.to));
      const h = Math.max(1, rowH - 1);
      if (e.arp) {
        for (let xx = xa; xx < Math.max(xa + 2, xb - 1); xx += 3) b.fillRect(xx, rowY(sp.midi), 2, h, c);
      } else b.fillRect(xa, rowY(sp.midi), Math.max(2, xb - xa - 1), h, c);
      const next = spans[i + 1];
      if (next && e.bends.length) b.line(xb - 1, rowY(sp.midi) + h / 2, xb + 1, rowY(next.midi) + h / 2, c);
    });
    if (e.velocity > 0) for (const m of e.midis) b.fillRect(Math.max(ML, xOf(e.time)), rowY(m), 2, Math.max(1, rowH - 1), [255, 255, 255]);
  }
  y += rollH + 6;

  // Drum lanes.
  for (const row of drumRows) {
    b.fillRect(ML, y, pw, drumH - 2, PANEL);
    if (!bare) {
      const label = `${row.ch}:${row.key}`;
      b.text(label.slice(0, 8), ML - 6 - Bitmap.textWidth(label.slice(0, 8), 2), y, 2, color(row.ch));
    }
    for (const e of song.events) {
      if (e.channel !== row.ch || !e.hits.includes(row.key) || e.time < t0 || e.time >= t1) continue;
      const hx = xOf(e.time);
      const wpx = Math.max(2, (song.stepTime / (t1 - t0)) * pw * 0.8);
      b.fillRect(hx, y, wpx, drumH - 2, e.velocity < 0 ? MUTED : color(row.ch), e.velocity < 0 ? 0.7 : 1);
    }
    y += drumH;
  }

  // Mix waveform.
  if (o.samples && o.sampleRate) {
    y += 6;
    drawWave(b, ML, y, pw, waveH, { samples: o.samples, sr: o.sampleRate, t0, t1 }, WAVE);
    y += waveH;
  }

  // Legend.
  if (!bare) {
    y += 8;
    let lx = ML;
    for (const n of names) {
      const inst = song.instruments[n];
      const label = `${n}${inst.kind === "drums" ? " (DRUMS)" : ""}`;
      b.fillRect(lx, y + 2, 10, 8, color(n));
      b.text(label, lx + 14, y + 1, 2, TEXT);
      lx += 14 + Bitmap.textWidth(label, 2) + 18;
      if (lx > W - 60) break;
    }
  }
  return b.toPNG();
}
