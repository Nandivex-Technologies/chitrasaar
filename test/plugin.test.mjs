import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { createContext } from "../server/context.mjs";
import { listTools, VERSION } from "../server/tools.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const json = (path) => JSON.parse(read(path));

test("every manifest names the same version and real files", () => {
  const plugin = json(".claude-plugin/plugin.json");
  const registry = json("server.json");
  const pack = json("package.json");
  assert.equal(pack.version, VERSION);
  assert.equal(plugin.version, VERSION);
  assert.equal(registry.version, VERSION);
  assert.equal(registry.packages[0].version, VERSION);
  assert.equal(registry.name, pack.mcpName);
  assert.equal(json(".claude-plugin/marketplace.json").plugins[0].name, plugin.name);
  const entry = plugin.mcpServers.chitrasaar.args[0].replace("${CLAUDE_PLUGIN_ROOT}/", "");
  assert.ok(existsSync(join(root, entry)));
  for (const folder of ["cli", "server", "skills", ".claude-plugin"]) assert.ok(pack.files.includes(folder), folder);
});

test("the watch skill names only tools that exist", () => {
  const skill = read("skills/watch/SKILL.md");
  assert.match(skill, /^---\r?\nname: watch\r?\ndescription: .+/);
  const names = skill.match(/Use the Chitrasaar tools: (.+)\./)[1].match(/[a-z]+/g);
  assert.deepEqual(names.sort(), listTools().map((tool) => tool.name).sort());
});

test("the plugin's folder setting wins only when it is filled in", () => {
  const folder = (env) => createContext({ env }).settings.outputDir;
  const fallback = join(homedir(), "Downloads", "chitrasaar");
  assert.equal(folder({ CHITRASAAR_PLUGIN_OUTPUT_DIR: "" }), fallback);
  assert.equal(folder({ CHITRASAAR_PLUGIN_OUTPUT_DIR: "${user_config.output_dir}" }), fallback);
  assert.equal(folder({ CHITRASAAR_PLUGIN_OUTPUT_DIR: "", CHITRASAAR_OUTPUT_DIR: "out" }), resolve("out"));
  assert.equal(folder({ CHITRASAAR_PLUGIN_OUTPUT_DIR: "~/videos" }), join(homedir(), "videos"));
  assert.equal(folder({ CHITRASAAR_PLUGIN_OUTPUT_DIR: "videos" }), join(homedir(), "videos"));
});

test("the command with no arguments is the MCP server", async (t) => {
  const server = spawn(process.execPath, [join(root, "cli/chitrasaar.mjs")]);
  t.after(() => server.kill());
  const answer = new Promise((done) => createInterface({ input: server.stdout }).once("line", done));
  server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
  assert.equal(JSON.parse(await answer).result.tools.length, listTools().length);
});
