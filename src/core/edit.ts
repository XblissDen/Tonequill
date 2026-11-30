/** Edits on a spec: dotted-path sets and layer operations. The caller validates the result with parseSpec. */
import { findLayer, type LayerSpec, type SfxSpec } from "./sfx.ts";

export type LayerOp =
  | { action: "add"; layer: LayerSpec; at?: number }
  | { action: "remove"; layer: string }
  | { action: "move"; layer: string; to: number }
  | { action: "duplicate"; layer: string; as: string }
  | { action: "rename"; layer: string; to: string };

type Obj = Record<string, unknown>;

/**
 * Sets (or with null deletes) a value by dotted path. Layers are addressed by name or index:
 * "layers.body.env.decay", "layers.0.freq", "master.fx.1.mix". Missing objects on the way are created.
 */
export function setPath(spec: SfxSpec, path: string, value: unknown): void {
  const keys = path.split(".").filter(Boolean);
  if (!keys.length) throw new Error("Empty path.");
  if (keys[0] === "layers") {
    if (keys.length < 2) throw new Error('Use edit_sfx layers (add/remove/move) or spec to change the layer list; "layers.<name>.<field>" to edit one.');
    keys[1] = String(findLayer(spec, keys[1]));
  }
  let cur: unknown = spec;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    const container = cur as Obj | unknown[];
    let next = Array.isArray(container) ? container[index(container, k, path)] : (container as Obj)[k];
    if (next === undefined || next === null) {
      if (value === null) return; // deleting something that is not there
      next = /^\d+$/.test(keys[i + 1]) ? [] : {};
      if (Array.isArray(container)) container[index(container, k, path)] = next;
      else (container as Obj)[k] = next;
    }
    if (typeof next !== "object") throw new Error(`"${keys.slice(0, i + 1).join(".")}" is a value, not an object.`);
    cur = next;
  }
  const last = keys[keys.length - 1];
  if (Array.isArray(cur)) {
    const i = index(cur, last, path, true);
    if (value === null) cur.splice(i, 1);
    else cur[i] = value;
  } else if (value === null) delete (cur as Obj)[last];
  else (cur as Obj)[last] = value;
}

function index(arr: unknown[], k: string, path: string, allowAppend = false): number {
  if (!/^\d+$/.test(k)) throw new Error(`"${k}" in "${path}" must be an index (0, 1, …).`);
  const i = Number(k);
  if (i > arr.length || (i === arr.length && !allowAppend)) throw new Error(`Index ${i} in "${path}" is out of range (length ${arr.length}).`);
  return i;
}

export function applyLayerOp(spec: SfxSpec, op: LayerOp): void {
  const layers = spec.layers;
  switch (op.action) {
    case "add": {
      const at = op.at ?? layers.length;
      if (at < 0 || at > layers.length) throw new Error(`at must be 0…${layers.length}.`);
      layers.splice(at, 0, structuredClone(op.layer));
      return;
    }
    case "remove": {
      if (layers.length <= 1) throw new Error("A sound needs at least one layer.");
      layers.splice(findLayer(spec, op.layer), 1);
      return;
    }
    case "move": {
      const from = findLayer(spec, op.layer);
      if (op.to < 0 || op.to >= layers.length) throw new Error(`to must be 0…${layers.length - 1}.`);
      const [l] = layers.splice(from, 1);
      layers.splice(op.to, 0, l);
      return;
    }
    case "duplicate": {
      const from = findLayer(spec, op.layer);
      layers.splice(from + 1, 0, { ...structuredClone(layers[from]), name: op.as });
      return;
    }
    case "rename": {
      layers[findLayer(spec, op.layer)].name = op.to;
      return;
    }
  }
}

export interface Change {
  /** "layers.body.freq", "patterns.A.lead.2" (bar 3), "master.level.target". */
  path: string;
  from: string;
  to: string;
}

const SKIP = new Set(["updated", "created", "tonequill", "kind"]);

/**
 * What differs between two versions of a sound or song, as paths with the old and new value (compact
 * JSON, cut at 48 characters). Layers are named by name, pattern lines by bar index; points and other
 * arrays of numbers count as one value.
 */
export function specDiff(a: unknown, b: unknown, limit = 40): Change[] {
  const out: Change[] = [];
  const show = (v: unknown) => {
    if (v === undefined) return "—";
    const t = JSON.stringify(v);
    return t.length > 48 ? `${t.slice(0, 47)}…` : t;
  };
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const keyed = (arr: unknown[]): Map<string, unknown> | null => {
    if (!arr.every(isObj)) return null;
    return new Map(arr.map((x, i) => [typeof x.name === "string" ? x.name : `layer${i + 1}`, x]));
  };
  const walk = (x: unknown, y: unknown, path: string, root: boolean): void => {
    if (out.length >= limit) return;
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    if (isObj(x) && isObj(y)) {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (root && SKIP.has(k)) continue;
        walk(x[k], y[k], path ? `${path}.${k}` : k, false);
      }
      return;
    }
    if (Array.isArray(x) && Array.isArray(y)) {
      const kx = keyed(x);
      const ky = keyed(y);
      if (kx && ky) {
        for (const k of new Set([...kx.keys(), ...ky.keys()])) walk(kx.get(k), ky.get(k), `${path}.${k}`, false);
        return;
      }
      if (x.every((v) => typeof v === "string") && y.every((v) => typeof v === "string")) {
        for (let i = 0; i < Math.max(x.length, y.length); i++) walk(x[i], y[i], `${path}.${i}`, false);
        return;
      }
    }
    out.push({ path, from: show(x), to: show(y) });
  };
  walk(a, b, "", true);
  return out;
}
