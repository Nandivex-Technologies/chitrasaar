import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { createContext, createMcp, VERSION } from "../server/lib.mjs";

const path = (name) => fileURLToPath(new URL(name, import.meta.url));
const rpc = (method, params = {}, id = 1) => ({ jsonrpc: "2.0", id, method, params });
const modernMeta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

test("new and older clients can list tools", async () => {
  const mcp = createMcp(createContext());
  const found = await mcp(rpc("server/discover", { _meta: modernMeta }));
  assert.ok(found.result.supportedVersions.includes("2026-07-28"));

  const hello = await mcp(rpc("initialize", { protocolVersion: "2024-11-05" }));
  assert.equal(hello.result.protocolVersion, "2024-11-05");
  assert.equal(hello.result.serverInfo.version, VERSION);

  const { tools } = (await mcp(rpc("tools/list"))).result;
  assert.deepEqual(tools.map((tool) => tool.name), ["doctor", "inspect", "transcript", "frames", "fetch", "clip", "job"]);
  assert.ok(tools.every((tool) => !("handler" in tool)));
  // frames returns pictures, so it declares no structured output.
  assert.deepEqual(tools.filter((tool) => !tool.outputSchema).map((tool) => tool.name), ["frames"]);

  assert.equal((await mcp(rpc("tools/call", { name: "nope" }))).error.code, -32602);
  assert.equal(await mcp({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
});

test("the stdio server answers a tool call", async (t) => {
  const server = spawn(process.execPath, [path("../server/index.mjs")], {
    env: { ...process.env, CHITRASAAR_YTDLP: path("./fake-ytdlp.mjs") },
  });
  t.after(() => server.kill());
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const ask = async (message) => {
    server.stdin.write(`${JSON.stringify(message)}\n`);
    return JSON.parse((await lines.next()).value);
  };

  const bad = await ask(rpc("tools/call", { name: "inspect", arguments: { source: "relative.mp4" } }));
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.structuredContent.code, "BAD_INPUT");

  const refused = await ask(rpc("tools/call", { name: "inspect", arguments: { source: "http://127.0.0.1/v" } }, 2));
  assert.equal(refused.result.structuredContent.code, "PRIVATE_URL");

  const health = await ask(rpc("tools/call", { name: "doctor", arguments: {} }, 3));
  assert.equal(health.result.isError, false);
  assert.equal(health.result.structuredContent.data.checks[0].version, "2026.12.01");
});
