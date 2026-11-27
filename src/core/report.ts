/** Renders every variation, measures and audits it, and phrases the result for Claude. */
import { analysisText, analyze, db, ms, type Analysis } from "./analysis.ts";
import { audit, type Finding } from "./audit.ts";
import { layerNames, resolveSfx, type SfxSpec } from "./sfx.ts";
import { render, type Rendered } from "./synth.ts";

export interface Report {
  renders: Rendered[];
  analyses: Analysis[];
  findings: Finding[];
}

export function buildReport(spec: SfxSpec): Report {
  const count = spec.variations ?? 1;
  const renders: Rendered[] = [];
  for (let v = 1; v <= count; v++) renders.push(render(resolveSfx(spec, v)));
  const analyses = renders.map((r) => analyze(r.samples, r.sampleRate, { loop: r.loop !== null }));
  return { renders, analyses, findings: audit({ spec, renders, analyses }) };
}

export function headline(name: string, spec: SfxSpec): string {
  const count = spec.variations ?? 1;
  const layers = spec.layers.map((l, i) => `${layerNames(spec)[i]}${l.mute ? " (muted)" : ""}`).join(", ");
  return `"${name}" · ${spec.category ?? "other"}${spec.loop ? " · loop" : ""} · ${count} variation${count > 1 ? "s" : ""} · layers: ${layers}`;
}

/** The text every create/edit returns: what the sound measures like, plus problems. */
export function summaryText(name: string, spec: SfxSpec, rep: Report): string {
  const r = rep.renders[0];
  const a = rep.analyses[0];
  const target = resolveSfx(spec, 1).master.level;
  const lines = [headline(name, spec)];
  if (r.loop) lines.push(`Loop ${ms(r.loop.length)}, crossfade ${ms(r.loop.crossfade)}; loudness over 3 s windows (like LUFS short-term).`);
  const levelNote =
    target.mode === "loudness"
      ? ` (target ${target.target}${r.shortfallDb > 0.5 ? `, ${r.shortfallDb.toFixed(1)} dB short: peak-limited` : ""}${r.limiterDb > 0 ? `, limiter -${r.limiterDb.toFixed(1)} dB` : ""})`
      : ` (level mode ${target.mode})`;
  lines.push(`${rep.renders.length > 1 ? "V1 " : ""}${analysisText(a).replace(/LUFS/, `LUFS${levelNote}`)}`);
  if (rep.renders.length > 1) {
    const vs = rep.analyses.slice(1).map((x, i) => {
      const pitch = x.pitchPath.length ? x.pitchPath.join("→") : "noise";
      return `V${i + 2} ${ms(x.duration)}, ${db(x.loudness, "LUFS")}, ${pitch}`;
    });
    lines.push(`Others: ${vs.join(" · ")}`);
  }
  const serious = rep.findings.filter((f) => f.level !== "info");
  const infos = rep.findings.length - serious.length;
  if (serious.length) lines.push(...serious.map((f) => `${f.level === "error" ? "✗" : "!"} ${f.text}`));
  if (infos) lines.push(`(${infos} more note${infos > 1 ? "s" : ""} in audit)`);
  return lines.join("\n");
}
