/**
 * Recorded samples (WAV files in <workspace>/samples/) used as sound layers. The core never touches
 * the disk: the workspace installs a source with setSampleSource, and rendering asks it by name.
 */

export interface SampleData {
  name: string;
  sampleRate: number;
  /** Mono mixdown. */
  data: Float32Array;
  channels: number;
  /** Loop points from the WAV's smpl chunk, in frames (end inclusive). */
  loop: { start: number; end: number } | null;
}

export type SampleSource = (name: string) => SampleData | null;

let source: SampleSource = () => null;

/** Installs where samples come from (the workspace does this at startup; tests may use a map). */
export function setSampleSource(fn: SampleSource): void {
  source = fn;
}

/** "steps\\wood_1.wav" → "steps/wood_1". */
export function sampleName(name: string): string {
  return String(name).trim().replace(/\\/g, "/").replace(/^samples\//i, "").replace(/\.wav$/i, "");
}

/** The sample's audio; throws a message that says where samples live when it is missing. */
export function sampleData(name: string): SampleData {
  const n = sampleName(name);
  const s = source(n);
  if (!s) throw new Error(`no sample "${n}": put WAV files in the workspace's samples/ folder (import_sample copies them there; list_sounds shows them).`);
  return s;
}

/**
 * Every sample name a spec (sound or song, validated or not) may use: the values of "sample" keys,
 * as a name, {"file": …} or {"pick": [...]}, anywhere in the JSON.
 */
export function sampleRefs(json: unknown): string[] {
  const out = new Set<string>();
  const names = (v: unknown): void => {
    if (typeof v === "string") out.add(sampleName(v));
    else if (Array.isArray(v)) v.forEach(names);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if ("pick" in o) names(o.pick);
      if ("file" in o) names(o.file);
    }
  };
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (k === "sample") names(x);
        else walk(x);
      }
    }
  };
  walk(json);
  return [...out];
}

/** 4-point Hermite interpolation of x at fractional index p (0 outside the data). */
export function hermite(x: Float32Array, p: number): number {
  const i = Math.floor(p);
  const f = p - i;
  const at = (k: number) => (k >= 0 && k < x.length ? x[k] : 0);
  const xm1 = at(i - 1);
  const x0 = at(i);
  const x1 = at(i + 1);
  const x2 = at(i + 2);
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * f + c2) * f + c1) * f + x0;
}
