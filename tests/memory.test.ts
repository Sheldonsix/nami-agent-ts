import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import { beforeEach, describe, it } from "node:test";
import * as agent from "../src/agent.js";
import { saveSession } from "../src/context.js";
import * as memory from "../src/memory.js";
import { PermissionManager } from "../src/permissions.js";
import * as scheduler from "../src/scheduler.js";
import * as subagent from "../src/subagent.js";

describe("memory", () => {
  beforeEach(() => {
    fs.rmSync(memory.getMemoryFile(), { force: true });
  });
  it("supports add, replace, remove, and char limit", () => {
    assert.ok(memory.remember("add", "用户喜欢简短的回答").includes("已更新"));
    assert.ok(memory.remember("add", "项目用 pnpm，不用 npm").includes("已更新"));
    assert.ok(memory.remember("replace", "项目用 pnpm（不是 npm）", "pnpm").startsWith("已更新"));
    assert.deepEqual(memory.loadEntries(), ["用户喜欢简短的回答", "项目用 pnpm（不是 npm）"]);
    assert.ok(memory.remember("remove", "", "用户").startsWith("已更新"));
    assert.ok(memory.remember("remove", "", "不存在").startsWith("Error"));
    assert.ok(memory.remember("add", "x".repeat(3000)).startsWith("Error: 记忆会超过"));
    assert.deepEqual(memory.loadEntries(), ["项目用 pnpm（不是 npm）"]);
  });
  it("memory file lives outside workspace", () => {
    assert.equal(memory.getMemoryFile().startsWith(process.env.NAMI_WORKSPACE!), false);
  });
  it("snapshots memory at session start", () => {
    memory.remember("add", "回答用中文");
    const s = new agent.Session("m1", { persist: false });
    assert.ok(s.messages[0]!.content!.includes("回答用中文"));
    memory.remember("add", "新记的一条");
    assert.equal(s.messages[0]!.content!.includes("新记的一条"), false);
    assert.ok(
      new agent.Session("m2", { persist: false }).messages[0]!.content!.includes("新记的一条"),
    );
  });
  it("remember needs confirmation", async () => {
    const seen: Array<[string, Record<string, unknown>]> = [];
    const pm = new PermissionManager((n, a) => {
      seen.push([n, a]);
      return ["n", "不用记"];
    });
    const d = await pm.check("remember", { action: "add", text: "用户住在上海" });
    assert.equal(d.allowed, false);
    assert.equal(seen[0]![0], "remember");
  });
  it("unattended task cannot write memory", async () => {
    const pm = new PermissionManager(scheduler.makeTaskAsk({ allow: ["fetch_url", "write_file"] }));
    assert.equal((await pm.check("remember", { action: "add", text: "x" })).allowed, false);
  });
  it("subagent cannot remember", () => {
    assert.equal(subagent.toolset("worker").has("remember"), false);
  });
  it("searches past sessions", () => {
    saveSession("old-chat", [
      { role: "system", content: "s" },
      { role: "user", content: "上次那个 Redis 连接超时的问题怎么解决的" },
      { role: "assistant", content: "把连接池上限从 10 调到 50，超时就消失了" },
    ]);
    const out = memory.searchSessions("连接池 超时");
    assert.ok(out.includes("old-chat · assistant") && out.includes("50"));
    assert.ok(memory.searchSessions("完全无关的词").startsWith("没有找到"));
  });
});
