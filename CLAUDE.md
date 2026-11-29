# Tonequill: notes for working on this repo

Local sound-effects studio driven over MCP. Node ≥ 22.18 runs the TypeScript directly (type stripping), so there is no build step.

- `src/core/`: model and pure logic (no MCP, no HTTP). Songs: `song.ts` format and pattern parser (plus adaptive stems, intensity, clips, transitions), `songsynth.ts` renderer (clips, stems that sum to the mix), `songview.ts` piano roll, `songreport.ts` harmony/audit, `theory.ts` keys and chords, `stereo.ts` pan, stereo reverb and ping-pong, `instruments.ts`, `songpresets.ts`, `midi.ts`. Sounds: `sfx.ts` file format, zod schemas, rand/pick rolling and resolution to plain numbers; `synth.ts` renders layers → mix → master fx → level; `level.ts` the level stage shared by sounds and songs; `dsp.ts` filters, drive, crush, delay, reverb, limiter; `analysis.ts` FFT, K-weighted loudness, envelope, pitch path, timeline; `preview.ts` + `bitmap.ts` PNG previews; `audit.ts`; `report.ts` the text Claude gets after each change; `edit.ts` path sets and layer ops; `export.ts` WAV and Godot; `godot.ts` Godot .tres text (randomizer, adaptive music) and the GDScript it ships; `store.ts` workspace files, history, focus; `presets.ts`; `guide.ts` guide text served to the model.
- `src/mcp/server.ts`: MCP tools (zod schemas). Tool descriptions and `guide.ts` are prompts: keep them short and precise.
- `src/viewer/`: local HTTP player (127.0.0.1, SSE live updates via fs.watch). `web/` is vanilla JS, no build.

Rules:
- Only erasable TypeScript syntax (no enums, namespaces or parameter properties); import local files with `.ts` extensions.
- Rendering must stay deterministic: all randomness goes through `rng(mixSeed(...))`, seeded by spec seed, variation and path or layer.
- Loudness is the K-weighted max over 100 ms windows (`LOUDNESS_WINDOW`), 3 s for loops (`LOOP_LOUDNESS_WINDOW`); category targets in `sfx.ts` are tuned to it.
- Loops render exactly one cycle (`seamLoop` in `synth.ts`); keep exports and the player gapless (WAV `smpl` loop points, `AudioBufferSourceNode.loop`).
- Guide examples live in `recipes.ts`; tests require every recipe and preset to pass the audit without warnings.
- Never write to stdout in the MCP server (stdio transport); log with `console.error`.

Checks: `npm run typecheck`, `npm test`, `npm run smoke` (drives the real MCP server through a client and writes previews).
