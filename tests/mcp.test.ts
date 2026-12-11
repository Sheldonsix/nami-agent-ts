import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import * as mcpClient from "../src/mcp_client.js";
import { PermissionManager } from "../src/permissions.js";
import { TOOLS, execute } from "../src/tools.js";

const DEMO_JS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
  "demo_mcp_server.js",
);

describe("mcp_client", () => {
  afterEach(async () => {
    await mcpClient.closeAll();
  });
  it("handshake and list tools", async () => {
    const s = new mcpClient.MCPServer("demo", process.execPath, [DEMO_JS]);
    try {
      const info = await s.initialize();
      assert.equal((info.serverInfo as { name: string }).name, "demo");
      assert.deepEqual(
        (await s.listTools()).map((t) => t.name),
        ["now", "word_count"],
      );
    } finally {
      await s.close();
    }
  });
  it("calls tools and maps isError", async () => {
    const s = new mcpClient.MCPServer("demo", process.execPath, [DEMO_JS]);
    try {
      await s.initialize();
      assert.equal(await s.callTool("word_count", { text: "你好\n世界" }), "5 个字符，2 行");
      assert.ok((await s.callTool("nope", {})).startsWith("Error:"));
    } finally {
      await s.close();
    }
  });
  it("unknown method rejects with MCPError", async () => {
    const s = new mcpClient.MCPServer("demo", process.execPath, [DEMO_JS]);
    try {
      await s.initialize();
      await assert.rejects(() => s.request("resources/list"), mcpClient.MCPError);
    } finally {
      await s.close();
    }
  });
  it("registers and executes through unified registry", async () => {
    const s = new mcpClient.MCPServer("demo", process.execPath, [DEMO_JS]);
    await s.initialize();
    await mcpClient.registerServer(s, ["now"]);
    assert.ok("mcp__demo__word_count" in TOOLS);
    assert.equal(await execute("mcp__demo__word_count", { text: "abc" }), "3 个字符，1 行");
    const pm = new PermissionManager(() => ["n", ""]);
    assert.equal((await pm.check("mcp__demo__now", {})).allowed, true);
    assert.equal((await pm.check("mcp__demo__word_count", {})).allowed, false);
  });
  it("loads servers from config and isolates broken servers", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nami-mcp-"));
    const cfg = path.join(tmp, "mcp.json");
    fs.writeFileSync(
      cfg,
      JSON.stringify({
        servers: {
          demo2: { command: process.execPath, args: [DEMO_JS] },
          broken: { command: "/没有这个程序" },
        },
      }),
      "utf8",
    );
    const logs: string[] = [];
    await mcpClient.loadServers(cfg, (m) => logs.push(m));
    assert.ok("mcp__demo2__now" in TOOLS);
    assert.ok(logs.some((x) => x.includes("broken 启动失败")));
  });
  it("config file lives outside workspace", () => {
    assert.equal(mcpClient.getConfigFile().startsWith(process.env.NAMI_WORKSPACE!), false);
  });
});
