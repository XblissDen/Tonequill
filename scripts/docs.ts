/**
 * Renders the README images in docs/ from the built-in presets.
 *   node scripts/docs.ts
 */
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PRESETS } from "../src/core/presets.ts";
import { renderPreview, renderVariations } from "../src/core/preview.ts";
import { parseSpec, resolveSfx } from "../src/core/sfx.ts";
import { render } from "../src/core/synth.ts";

const docs = fileURLToPath(new URL("../docs/", import.meta.url));

const boom = resolveSfx(parseSpec(structuredClone(PRESETS.explosion)), 1);
const r = render(boom);
const lanes = boom.layers.map((l, i) => ({
  name: l.name,
  muted: false,
  samples: render(boom, { mute: boom.layers.map((_, k) => k).filter((k) => k !== i) }).samples,
}));
await writeFile(
  `${docs}preview.png`,
  renderPreview({
    title: `EXPLOSION · V1/3 · ${Math.round((r.samples.length / r.sampleRate) * 1000)}MS · ${r.loudness.toFixed(1)} LUFS · PEAK ${r.peakDb.toFixed(1)} DBFS`,
    samples: r.samples,
    sampleRate: r.sampleRate,
    lanes,
  }),
);

const steps = parseSpec(structuredClone(PRESETS.footstep));
const items = [1, 2, 3, 4, 5].map((v) => ({ variation: v, samples: render(resolveSfx(steps, v)).samples }));
await writeFile(`${docs}variations.png`, renderVariations("FOOTSTEP · 5 VARIATIONS", items, 44100));

const coin = render(resolveSfx(parseSpec(structuredClone(PRESETS.coin)), 1));
await writeFile(`${docs}coin.png`, renderPreview({ title: "COIN · 320MS · -16.0 LUFS", samples: coin.samples, sampleRate: coin.sampleRate }));
console.log(`Wrote docs/preview.png, docs/variations.png, docs/coin.png`);

// Piano roll of a demo song, as Claude sees it.
const { SONG_PRESETS } = await import("../src/core/songpresets.ts");
const { resolveSong } = await import("../src/core/song.ts");
const { renderSong } = await import("../src/core/songsynth.ts");
const { renderPianoRoll } = await import("../src/core/songview.ts");
const dungeon = resolveSong(SONG_PRESETS.dungeon);
const mix = renderSong(dungeon);
await writeFile(`${docs}song.png`, renderPianoRoll(dungeon, { title: "DUNGEON · 84 BPM · A HARMONIC-MINOR · 16 BARS", samples: mix.samples, sampleRate: mix.sampleRate }));
console.log("Wrote docs/song.png");
