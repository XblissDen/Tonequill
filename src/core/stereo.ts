/** Stereo for songs: panning, wide reverb, ping-pong echoes, and the helpers to treat a pair as one signal. */
import { applyFx, dcBlock, peak, reverbWet } from "./dsp.ts";
import { dbToGain } from "./notes.ts";
import type { Fx } from "./sfx.ts";

export interface Stereo {
  l: Float32Array;
  r: Float32Array;
}

/** Constant-power pan: -1 left, 0 center (each side -3 dB), 1 right. */
export function panGains(pan: number): [number, number] {
  const a = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4;
  return [Math.cos(a), Math.sin(a)];
}

/** Adds a mono signal into a stereo pair at a pan position. */
export function addPanned(dst: Stereo, mono: Float32Array, pan: number): void {
  const [gl, gr] = panGains(pan);
  const n = Math.min(mono.length, dst.l.length);
  for (let i = 0; i < n; i++) {
    dst.l[i] += mono[i] * gl;
    dst.r[i] += mono[i] * gr;
  }
}

/** Echoes that alternate sides: the first on the left, the next on the right, and so on. */
export function pingPong(s: Stereo, sr: number, time: number, feedback: number, mix: number, tone: number): void {
  const n = s.l.length;
  const d = Math.max(1, Math.round(time * sr));
  const a = 1 - Math.exp((-2 * Math.PI * tone) / sr);
  const bufL = new Float32Array(n);
  const bufR = new Float32Array(n);
  let lpL = 0;
  let lpR = 0;
  for (let i = 0; i < n; i++) {
    lpL += ((i >= d ? bufL[i - d] : 0) - lpL) * a;
    lpR += ((i >= d ? bufR[i - d] : 0) - lpR) * a;
    const input = (s.l[i] + s.r[i]) * 0.5;
    bufL[i] = input + feedback * lpR;
    bufR[i] = feedback * lpL;
    s.l[i] += mix * lpL;
    s.r[i] += mix * lpR;
  }
}

/** Freeverb in stereo: two decorrelated tails from the mono sum, blended by width (0 mono, 1 wide). */
export function stereoReverb(s: Stereo, sr: number, size: number, damp: number, mix: number, predelay: number, width: number): void {
  const mono = new Float32Array(s.l.length);
  for (let i = 0; i < mono.length; i++) mono[i] = (s.l[i] + s.r[i]) * 0.5;
  const wl = reverbWet(mono, sr, size, damp, predelay, 0);
  const wr = reverbWet(mono, sr, size, damp, predelay, 23);
  const g1 = 0.5 + width / 2;
  const g2 = (1 - width) / 2;
  for (let i = 0; i < mono.length; i++) {
    s.l[i] += mix * (wl[i] * g1 + wr[i] * g2);
    s.r[i] += mix * (wr[i] * g1 + wl[i] * g2);
  }
}

/** An effect chain on a pair: reverb and ping-pong delay work across channels, the rest per channel. */
export function applyFxStereo(s: Stereo, sr: number, fx: readonly Fx[], t0 = 0): void {
  for (const f of fx) {
    if (f.type === "reverb") stereoReverb(s, sr, f.size, f.damp, f.mix, f.predelay, f.width);
    else if (f.type === "delay" && f.pingpong) pingPong(s, sr, f.time, f.feedback, f.mix, f.tone);
    else {
      applyFx(s.l, sr, [f], t0);
      applyFx(s.r, sr, [f], t0);
    }
  }
}

export function stereoPeak(s: Stereo): number {
  return Math.max(peak(s.l), peak(s.r));
}

export function dcBlockStereo(s: Stereo, sr: number): void {
  dcBlock(s.l, sr);
  dcBlock(s.r, sr);
}

/** Trims both channels after the louder one falls 60 dB below the peak, with a short fade. */
export function trimStereo(s: Stereo, sr: number, minLength: number): Stereo {
  const p = stereoPeak(s);
  const minEnd = Math.min(s.l.length, Math.round(minLength * sr));
  if (p === 0) return { l: s.l.slice(0, Math.max(1, minEnd)), r: s.r.slice(0, Math.max(1, minEnd)) };
  const thr = Math.max(p * dbToGain(-60), 1e-6);
  let last = s.l.length - 1;
  while (last > 0 && Math.abs(s.l[last]) < thr && Math.abs(s.r[last]) < thr) last--;
  const end = Math.min(s.l.length, Math.max(last + Math.round(0.01 * sr), minEnd));
  const out = { l: s.l.slice(0, end), r: s.r.slice(0, end) };
  const fade = Math.min(end, Math.round(0.005 * sr));
  for (let i = 0; i < fade; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
    out.l[end - 1 - i] *= g;
    out.r[end - 1 - i] *= g;
  }
  return out;
}

/** (L + R) / 2: what the waveform previews and mono checks look at. */
export function mid(s: Stereo): Float32Array {
  const m = new Float32Array(s.l.length);
  for (let i = 0; i < m.length; i++) m[i] = (s.l[i] + s.r[i]) * 0.5;
  return m;
}

/** Side energy relative to mid energy: 0 = mono, ~0.3 = a natural wide mix, ≥ 1 = very wide or phasey. */
export function stereoWidth(s: Stereo): number {
  let m = 0;
  let sd = 0;
  for (let i = 0; i < s.l.length; i++) {
    const a = (s.l[i] + s.r[i]) * 0.5;
    const b = (s.l[i] - s.r[i]) * 0.5;
    m += a * a;
    sd += b * b;
  }
  return m > 0 ? Math.sqrt(sd / m) : 0;
}
