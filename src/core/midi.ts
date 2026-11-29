/** Standard MIDI File (type 1) export of a song: one track per instrument, drums on channel 10 (GM). */
import { noteSpans, type Song } from "./song.ts";

const PPQ = 840; // divisible by every steps-per-beat from 1 to 8
const GM_DRUMS: Record<string, number> = { k: 36, s: 38, h: 42, o: 46, c: 49, p: 39, t: 45, r: 51, b: 36, x: 37 };

function vlq(n: number): number[] {
  const out = [n & 0x7f];
  n >>= 7;
  while (n > 0) {
    out.unshift((n & 0x7f) | 0x80);
    n >>= 7;
  }
  return out;
}

function chunk(id: string, data: number[]): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, "ascii");
  head.writeUInt32BE(data.length, 4);
  return Buffer.concat([head, Buffer.from(data)]);
}

interface Ev {
  tick: number;
  bytes: number[];
}

function track(events: Ev[]): Buffer {
  // Same tick: meta events, then controllers (pan), then note-offs, then note-ons.
  const rank = (e: Ev) => (e.bytes[0] === 0xff ? 0 : (e.bytes[0] & 0xf0) === 0xb0 ? 1 : (e.bytes[0] & 0xf0) === 0x80 ? 2 : 3);
  events.sort((a, b) => a.tick - b.tick || rank(a) - rank(b));
  const data: number[] = [];
  let last = 0;
  for (const e of events) {
    data.push(...vlq(Math.max(0, e.tick - last)), ...e.bytes);
    last = Math.max(last, e.tick);
  }
  data.push(0, 0xff, 0x2f, 0x00);
  return chunk("MTrk", data);
}

function text(meta: number, s: string): number[] {
  const b = [...Buffer.from(s, "utf8")];
  return [0xff, meta, ...vlq(b.length), ...b];
}

export function songToMidi(song: Song): Buffer {
  const stepTicks = PPQ / song.steps;
  const tickOf = (step: number) => Math.round(step * stepTicks + (step % 2 === 1 ? song.swing * stepTicks : 0));
  const usPerBeat = Math.round(60_000_000 / song.tempo);
  const tracks: Buffer[] = [];
  tracks.push(
    track([
      { tick: 0, bytes: text(0x03, "Tonequill") },
      { tick: 0, bytes: [0xff, 0x51, 0x03, (usPerBeat >> 16) & 0xff, (usPerBeat >> 8) & 0xff, usPerBeat & 0xff] },
      { tick: 0, bytes: [0xff, 0x58, 0x04, song.beats, 2, 24, 8] },
      ...(song.loopStart !== null ? [{ tick: Math.round((song.loopStart / song.stepTime) * stepTicks), bytes: text(0x06, "loop") }] : []),
    ]),
  );
  let channel = 0;
  for (const inst of Object.values(song.instruments)) {
    const drums = inst.kind === "drums";
    const ch = drums ? 9 : channel++ === 9 ? channel++ : channel - 1;
    const pan = Math.max(0, Math.min(127, Math.round((inst.pan + 1) * 63.5)));
    const evs: Ev[] = [
      { tick: 0, bytes: text(0x03, inst.name) },
      { tick: 0, bytes: [0xb0 | ch, 10, song.stereo ? pan : 64] }, // CC10 pan
    ];
    for (const e of song.events) {
      if (e.channel !== inst.name) continue;
      const vel = e.velocity > 0 ? 120 : e.velocity < 0 ? 60 : 96;
      const on = tickOf(e.step);
      const off = drums ? on + Math.round(stepTicks / 2) : tickOf(e.step + e.steps);
      // Glides become consecutive notes split at the middle of each slide; arpeggios are written as chords.
      const shift = inst.transpose + song.master.pitch;
      const parts = drums
        ? e.hits.map((h) => ({ note: GM_DRUMS[h[0]] ?? 37, on, off }))
        : noteSpans(e).map((sp) => ({
            note: sp.midi + shift,
            on: e.bends.length ? Math.round(on + ((sp.from - e.time) / song.stepTime) * stepTicks) : on,
            off: e.bends.length ? Math.round(on + ((sp.to - e.time) / song.stepTime) * stepTicks) : off,
          }));
      for (const p of parts) {
        const note = Math.max(0, Math.min(127, p.note));
        evs.push({ tick: p.on, bytes: [0x90 | ch, note, vel] });
        evs.push({ tick: Math.max(p.on + 1, p.off - 1), bytes: [0x80 | ch, note, 0] });
      }
    }
    tracks.push(track(evs));
  }
  const header = Buffer.alloc(14);
  header.write("MThd", 0, "ascii");
  header.writeUInt32BE(6, 4);
  header.writeUInt16BE(1, 8);
  header.writeUInt16BE(tracks.length, 10);
  header.writeUInt16BE(PPQ, 12);
  return Buffer.concat([header, ...tracks]);
}
