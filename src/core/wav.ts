/** WAV (RIFF PCM) encoding and decoding. */
import { mixSeed, rng } from "./sfx.ts";

export type BitDepth = 16 | 24;

/** Mono PCM WAV. 16-bit output gets TPDF dither (deterministic). */
export function encodeWav(samples: Float32Array, sampleRate: number, bits: BitDepth = 16): Buffer {
  const bytes = bits / 8;
  const dataLen = samples.length * bytes;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * bytes, 28);
  buf.writeUInt16LE(bytes, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataLen, 40);
  const max = bits === 16 ? 32767 : 8388607;
  const r = rng(mixSeed(samples.length, sampleRate));
  let o = 44;
  for (let i = 0; i < samples.length; i++) {
    const dither = bits === 16 && samples[i] !== 0 ? (r() - r()) : 0;
    const v = Math.max(-max - 1, Math.min(max, Math.round(samples[i] * max + dither)));
    if (bits === 16) buf.writeInt16LE(v, o);
    else buf.writeIntLE(v, o, 3);
    o += bytes;
  }
  return buf;
}

export interface DecodedWav {
  sampleRate: number;
  channels: number;
  bits: number;
  /** Mono mix of all channels. */
  samples: Float32Array;
}

/** Reads PCM 8/16/24/32-bit and 32/64-bit float WAV files; returns a mono mixdown. */
export function decodeWav(buf: Buffer): DecodedWav {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Not a WAV file (missing RIFF/WAVE header).");
  }
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let data: Buffer | null = null;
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
  return { sampleRate: rate, channels, bits, samples: out };
}
