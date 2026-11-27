/** WAV (RIFF PCM) encoding and decoding. */
import { mixSeed, rng } from "./sfx.ts";

export type BitDepth = 16 | 24;

/**
 * PCM WAV, mono or multi-channel. 16-bit output gets TPDF dither (deterministic). With loop, a "smpl" chunk marks the whole
 * file as a forward loop; engines such as Godot (Loop Mode "Detect From WAV") pick it up on import.
 */
export function encodeWav(
  samples: Float32Array | readonly Float32Array[],
  sampleRate: number,
  bits: BitDepth = 16,
  opts: { loop?: boolean; loopStart?: number } = {},
): Buffer {
  // One buffer = mono; an array = channels (left, right), written interleaved.
  const chans = (Array.isArray(samples) ? samples : [samples]) as Float32Array[];
  const nch = chans.length;
  const frames = chans[0].length;
  const bytes = bits / 8;
  const dataLen = frames * bytes * nch;
  const pad = dataLen & 1;
  const smplLen = opts.loop ? 8 + 60 : 0;
  const buf = Buffer.alloc(44 + dataLen + pad + smplLen);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(nch, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * bytes * nch, 28);
  buf.writeUInt16LE(bytes * nch, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataLen, 40);
  const max = bits === 16 ? 32767 : 8388607;
  const r = rng(mixSeed(frames, sampleRate, nch));
  let o = 44;
  for (let i = 0; i < frames; i++) {
    for (const ch of chans) {
      const x = ch[i] ?? 0;
      const dither = bits === 16 && x !== 0 ? r() - r() : 0;
      const v = Math.max(-max - 1, Math.min(max, Math.round(x * max + dither)));
      if (bits === 16) buf.writeInt16LE(v, o);
      else buf.writeIntLE(v, o, 3);
      o += bytes;
    }
  }
  o += pad;
  if (opts.loop) {
    buf.write("smpl", o, "ascii");
    const fields = [
      60, // chunk size
      0, // manufacturer
      0, // product
      Math.round(1e9 / sampleRate), // sample period, ns
      60, // MIDI unity note
      0, // pitch fraction
      0, // SMPTE format
      0, // SMPTE offset
      1, // number of loops
      0, // sampler data
      0, // loop: cue point id
      0, // loop type: forward
      Math.max(0, Math.min(frames - 1, Math.round(opts.loopStart ?? 0))), // loop start (sample frame)
      Math.max(0, frames - 1), // loop end (last frame, inclusive)
      0, // fraction
      0, // play count: infinite
    ];
    fields.forEach((v, i) => buf.writeUInt32LE(v, o + 4 + i * 4));
  }
  return buf;
}

export interface DecodedWav {
  sampleRate: number;
  channels: number;
  bits: number;
  /** Mono mix of all channels. */
  samples: Float32Array;
  /** First loop from a "smpl" chunk (sample indices, end inclusive), if any. */
  loop?: { start: number; end: number };
}

/** Reads PCM 8/16/24/32-bit and 32/64-bit float WAV files; returns a mono mixdown. */
export function decodeWav(buf: Buffer): DecodedWav {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Not a WAV file (missing RIFF/WAVE header).");
  }
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let data: Buffer | null = null;
  let loop: DecodedWav["loop"];
  let o = 12;
  while (o + 8 <= buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    const body = buf.subarray(o + 8, Math.min(buf.length, o + 8 + size));
    if (id === "fmt ") {
      let format = body.readUInt16LE(0);
      if (format === 0xfffe && body.length >= 26) format = body.readUInt16LE(24); // WAVE_FORMAT_EXTENSIBLE
      fmt = { format, channels: body.readUInt16LE(2), rate: body.readUInt32LE(4), bits: body.readUInt16LE(14) };
    } else if (id === "data") data = body;
    else if (id === "smpl" && body.length >= 36 + 24 && body.readUInt32LE(28) > 0) {
      loop = { start: body.readUInt32LE(36 + 8), end: body.readUInt32LE(36 + 12) };
    }
    o += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error("WAV file has no fmt or data chunk.");
  const { format, channels, rate, bits } = fmt;
  const bytes = bits / 8;
  if (!(format === 1 && [8, 16, 24, 32].includes(bits)) && !(format === 3 && (bits === 32 || bits === 64))) {
    throw new Error(`Unsupported WAV encoding (format ${format}, ${bits}-bit). Use PCM or float WAV.`);
  }
  const frames = Math.floor(data.length / (bytes * channels));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) {
      const p = (i * channels + c) * bytes;
      let v: number;
      if (format === 3) v = bits === 32 ? data.readFloatLE(p) : data.readDoubleLE(p);
      else if (bits === 8) v = (data[p] - 128) / 128;
      else if (bits === 16) v = data.readInt16LE(p) / 32768;
      else if (bits === 24) v = data.readIntLE(p, 3) / 8388608;
      else v = data.readInt32LE(p) / 2147483648;
      s += v;
    }
    out[i] = s / channels;
  }
  return { sampleRate: rate, channels, bits, samples: out, ...(loop ? { loop } : {}) };
}
