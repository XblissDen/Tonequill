/** Checks a rendered sound for problems a listener would notice (or a game would suffer from). */
import { ms, type Analysis } from "./analysis.ts";
import { resolveSfx, TYPICAL_LENGTH, type SfxSpec } from "./sfx.ts";
import type { Rendered } from "./synth.ts";

export interface Finding {
  level: "error" | "warn" | "info";
  text: string;
}

export interface AuditInput {
  spec: SfxSpec;
  renders: Rendered[];
  analyses: Analysis[];
}

const REPEATED: readonly string[] = ["footstep", "hit", "weapon", "creature", "movement"];

function hasRandom(v: unknown): boolean {
  const s = JSON.stringify(v);
  return s.includes('"rand"') || s.includes('"pick"');
}

/** Distance between two analyses: length, brightness and level over time (0 = same). */
function distance(a: Analysis, b: Analysis): number {
  const n = Math.min(a.timeline.length, b.timeline.length);
  let d = Math.abs(Math.log2(a.duration / b.duration));
  for (let i = 0; i < n; i++) {
    const ra = a.timeline[i];
    const rb = b.timeline[i];
    if (ra.kind === "silent" && rb.kind === "silent") continue;
    d += Math.abs(Math.log2(Math.max(20, ra.centroid) / Math.max(20, rb.centroid))) / n;
    d += Math.min(3, Math.abs(Math.max(-80, ra.levelDb) - Math.max(-80, rb.levelDb)) / 20) / n;
  }
  return d;
}

/** A per-variation finding; the same key across variations is merged into one line. */
interface Raw {
  key: string;
  level: Finding["level"];
  variation: number;
  value: number;
  format: (n: number) => string;
  text: (value: string) => string;
}

/** [1,2,3,5] of 5 → "V1–V3, V5"; all of them → "all variations". */
function variationList(vs: number[], count: number): string {
  if (vs.length === count) return count === 2 ? "both variations" : "all variations";
  const parts: string[] = [];
  for (let i = 0; i < vs.length; i++) {
    let j = i;
    while (j + 1 < vs.length && vs[j + 1] === vs[j] + 1) j++;
    parts.push(j > i + 1 ? `V${vs[i]}–V${vs[j]}` : j === i + 1 ? `V${vs[i]}, V${vs[j]}` : `V${vs[i]}`);
    i = j;
  }
  return parts.join(", ");
}

function merge(raws: Raw[], count: number): Finding[] {
  const groups = new Map<string, Raw[]>();
  for (const r of raws) {
    const g = groups.get(r.key);
    if (g) g.push(r);
    else groups.set(r.key, [r]);
  }
  return [...groups.values()].map((g) => {
    const lo = Math.min(...g.map((r) => r.value));
    const hi = Math.max(...g.map((r) => r.value));
    const f = g[0].format;
    const value = f(lo) === f(hi) ? f(lo) : `${f(lo)}–${f(hi)}`;
    const where = count > 1 ? `${variationList(g.map((r) => r.variation), count)}: ` : "";
    return { level: g[0].level, text: where + g[0].text(value) };
  });
}

const fixed1 = (n: number) => n.toFixed(1);
const pct = (n: number) => `${Math.round(n * 100)}%`;

export function audit({ spec, renders, analyses }: AuditInput): Finding[] {
  const count = renders.length;
  const category = spec.category ?? "other";
  const ceiling = spec.master?.level?.ceiling ?? -1;
  const raws: Raw[] = [];
  const add = (key: string, level: Finding["level"], v: number, value: number, format: (n: number) => string, text: (s: string) => string) =>
    raws.push({ key, level, variation: v, value, format, text });

  renders.forEach((r, i) => {
    const a = analyses[i];
    const v = i + 1;
    if (r.samples.some((s) => !Number.isFinite(s))) add("nan", "error", v, 0, String, () => "output contains NaN/Infinity samples.");
    if (a.peakDb < -90) {
      add("silent", "error", v, 0, String, () => "the sound is silent (all layers muted or at -inf gain?).");
      return;
    }
    if (a.peakDb > -0.05) {
      add("clip", "error", v, a.peakDb, fixed1, (s) => `peak ${s} dBFS: clipping. Use level mode "loudness" or "peak", or lower master.gain.`);
    }
    if (r.shortfallDb > 0.5) {
      add(
        "short",
        "warn",
        v,
        r.shortfallDb,
        fixed1,
        (s) =>
          `${s} dB below the loudness target: peaks hit the ${ceiling} dBFS ceiling first (very spiky sound). Options: master.level.limit true, a drive fx, a softer transient, or accept it.`,
      );
    }
    if (r.limiterDb > 6) {
      add("limiter", "warn", v, r.limiterDb, fixed1, (s) => `the limiter removes up to ${s} dB; transients may sound squashed. Soften the transient or lower the target.`);
    }
    if (r.loop) {
      // The loop point: the end runs straight into the start, so level and waveform must continue.
      const x = r.samples;
      const n = x.length;
      const w = Math.max(1, Math.min(Math.round(0.05 * r.sampleRate), Math.floor(n / 4)));
      const rms = (from: number, to: number) => {
        let s = 0;
        for (let k = from; k < to; k++) s += x[k] * x[k];
        return Math.sqrt(s / Math.max(1, to - from));
      };
      const jumpDb = Math.abs(20 * Math.log10((rms(n - w, n) + 1e-9) / (rms(0, w) + 1e-9)));
      if (jumpDb > 4) {
        add("seam", "warn", v, jumpDb, fixed1, (s) => `the level jumps ${s} dB at the loop point. Keep the layers steady at both ends, or lengthen loop.crossfade.`);
      }
      let avg = 0;
      for (let k = 1; k < n; k++) avg += Math.abs(x[k] - x[k - 1]);
      avg /= Math.max(1, n - 1);
      const jump = Math.abs(x[0] - x[n - 1]);
      if (avg > 0 && jump > 8 * avg) {
        add("seamclick", "warn", v, jump / avg, (q) => q.toFixed(0), (s) => `the waveform jumps at the loop point (${s}× a normal step): a click every cycle. Use a longer loop.crossfade.`);
      }
      if (r.loop.length < 2) {
        add("shortloop", "info", v, r.loop.length, ms, (s) => `a ${s} loop repeats often and gets recognizable; beds usually loop every 4–15 s.`);
      }
    } else {
      if (a.leadingSilence > 0.01) {
        add("lead", "warn", v, a.leadingSilence, ms, (s) => `starts after ${s} of silence: the game will feel laggy. Start a layer at 0.`);
      }
      if (a.startStep > 0.5) {
        add("step", "info", v, 0, String, () => "starts with a hard step (click). Fine for hits and chip blips; for soft or tonal sounds use env.attack ≥ 0.003.");
      }
    }
    if (Math.abs(a.dc) > 0.01) add("dc", "warn", v, a.dc, (n) => n.toFixed(3), (s) => `DC offset ${s}.`);
    const typical = TYPICAL_LENGTH[category];
    if (a.duration > typical * 1.5) {
      add(
        "long",
        "info",
        v,
        a.duration,
        ms,
        (s) => `${s} is long for a "${category}" sound (typical ≤ ${ms(typical)}). Long tails overlap when the sound repeats quickly.`,
      );
    }
    if (a.bands.sub > 0.25) {
      add(
        "sub",
        "warn",
        v,
        a.bands.sub,
        pct,
        (s) => `${s} of the energy is below 60 Hz: inaudible on laptop and phone speakers and it eats headroom. Move the low end up to 60–120 Hz or add a highpass.`,
      );
    }
    if (a.bands.high + a.bands.air > 0.55) {
      add(
        "bright",
        "info",
        v,
        a.bands.high + a.bands.air,
        pct,
        (s) => `${s} of the energy is above 4 kHz: very bright, can be fatiguing if it repeats often. A lowpass or peak cut tames it.`,
      );
    }
  });
  const out = merge(raws, count);

  // A gate shorter than attack + hold + decay cuts a percussive layer's decay (judged on the first variation).
  for (const l of resolveSfx(spec, 1).layers) {
    const e = l.env;
    if (l.mute || e.sustain > 0) continue;
    const full = e.attack + e.hold + e.decay;
    const cut = full - l.length;
    if (cut > Math.max(0.015, 0.3 * e.decay)) {
      out.push({
        level: "warn",
        text: `layer "${l.name}": the gate (length ${ms(l.length)}) ends before its decay does (${ms(full)}), so the release cuts it short. Leave out length on percussive layers (sustain 0), or shorten the decay.`,
      });
    }
  }

  // Layer balance, judged on the first variation.
  const first = renders[0];
  const mixPeak = Math.max(...first.layers.filter((l) => !l.muted).map((l) => l.peakDb));
  for (const l of first.layers) {
    if (l.muted) out.push({ level: "info", text: `layer "${l.name}" is muted.` });
    else if (Number.isFinite(mixPeak) && l.peakDb < mixPeak - 30) {
      out.push({ level: "warn", text: `layer "${l.name}" peaks ${(mixPeak - l.peakDb).toFixed(0)} dB below the loudest layer: barely audible. Raise its gain or remove it.` });
    }
  }

  if (count > 1) {
    if (!hasRandom(spec.layers) && !hasRandom(spec.master ?? {})) {
      out.push({ level: "warn", text: `${count} variations but no rand/pick values: all variations are identical (only noise differs).` });
    } else {
      let min = Infinity;
      let max = 0;
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          const d = distance(analyses[i], analyses[j]);
          min = Math.min(min, d);
          max = Math.max(max, d);
        }
      }
      if (max < 0.06) {
        out.push({ level: "warn", text: `variations differ very little (max distance ${max.toFixed(2)}): widen the rand ranges (pitch ±1–2 st, cutoff ±20%, length ±15%).` });
      } else if (min < 0.015) {
        out.push({ level: "info", text: `at least two variations are near-duplicates (distance ${min.toFixed(3)}); change the seed or widen ranges.` });
      }
    }
    const lens = analyses.map((a) => a.duration);
    if (Math.max(...lens) > 2 * Math.min(...lens)) {
      out.push({ level: "info", text: `variation lengths range ${ms(Math.min(...lens))}–${ms(Math.max(...lens))}; large differences can feel inconsistent.` });
    }
  } else if (REPEATED.includes(category)) {
    out.push({ level: "info", text: `"${category}" sounds usually repeat: 3–6 variations (variations + rand ranges) avoid the machine-gun effect.` });
  }
  const order = { error: 0, warn: 1, info: 2 } as const;
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

export function findingsText(f: readonly Finding[]): string {
  if (!f.length) return "No problems found.";
  const icon = { error: "✗", warn: "!", info: "·" } as const;
  return f.map((x) => `${icon[x.level]} ${x.level}: ${x.text}`).join("\n");
}
