#!/usr/bin/env node
/**
 * Standalone player, useful when Claude is not running:
 *   node src/viewer/main.ts [--dir <workspace>] [--port 7430] [--open]
 */
import { setSampleSource } from "../core/samples.ts";
import { defaultWorkspaceDir, Workspace } from "../core/store.ts";
import { openBrowser, startPlayer } from "./server.ts";

const argv = process.argv.slice(2);
const arg = (flag: string) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
};

const ws = new Workspace(arg("--dir") ?? process.env.TONEQUILL_DIR ?? defaultWorkspaceDir(process.cwd()));
setSampleSource(ws.sampleSource());
const port = Number(arg("--port") ?? process.env.TONEQUILL_PORT) || 7430;
const player = await startPlayer(ws, { port });

console.log(`Tonequill player: ${player.url}`);
console.log(`Workspace: ${ws.root}`);
if (player.reused) {
  console.log("(A player for this workspace is already running; nothing else to do.)");
} else {
  // startPlayer unrefs the server so the MCP process can exit; keep this process alive.
  setInterval(() => {}, 1 << 30);
  process.on("SIGINT", () => player.close().then(() => process.exit(0)));
}
if (argv.includes("--open")) openBrowser(player.url);
