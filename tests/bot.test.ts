import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as agent from "../src/agent.js";
import * as bot from "../src/bot.js";
import { getWorkspace } from "../src/permissions.js";
import { FakeChannel, FakeClient, toolCall } from "./fake.js";

describe("bot & agent loop", () => {
  it("run loop pairs tool messages", async () => {
    fs.writeFileSync(path.join(getWorkspace(), "a.txt"), "hello", "utf8");
    const c = new FakeClient([[toolCall("c1", "read_file", { path: "a.txt" })], "内容是 hello"]);
    const s = new agent.Session("t1", { ask: () => ["n", ""], persist: false });
    assert.equal(await agent.run(s, "读 a.txt", c, { log: () => {} }), "内容是 hello");
    assert.deepEqual(
      s.messages.map((m) => m.role),
      ["system", "user", "assistant", "tool", "assistant"],
    );
    assert.equal(s.messages[3]!.tool_call_id, "c1");
    assert.equal(s.messages[3]!.content, "hello");
    assert.doesNotThrow(() => JSON.stringify(s.messages));
  });
  it("chat ask with reason and buffer", async () => {
    const ch = new FakeChannel([
      [1, 1, "顺便问个问题"],
      [2, 2, "别的人"],
      [1, 1, "n 先列出来"],
    ]);
    const ask = bot.makeChatAsk(ch, 1, 5);
    assert.deepEqual(await ask("run_shell", { command: "rm a" }), ["n", "先列出来"]);
    assert.deepEqual(ch.pending, [
      [1, 1, "顺便问个问题"],
      [2, 2, "别的人"],
    ]);
    assert.equal(ch.sent[0]![1].includes("a 本会话一直允许"), false);
  });
  it("chat ask timeout", async () => {
    const ask = bot.makeChatAsk(new FakeChannel(), 1, 0.2);
    assert.deepEqual(await ask("run_shell", { command: "ls" }), ["n", "确认超时"]);
  });
  it("enforces allowlist and rolls back on error", async () => {
    bot.setAllowedUsers(new Set([7]));
    const ch = new FakeChannel();
    const sessions = new Map<number, agent.Session>();
    await bot.handleMessage(ch, new FakeClient([]), sessions, 9, 9, "hi");
    assert.deepEqual(ch.sent, []);
    assert.equal(sessions.size, 0);
    class Boom extends FakeClient {
      override async create(params: { model: string; messages: any[] }) {
        if (this.script.length > 0) return super.create(params);
        throw new Error("断网");
      }
    }
    const c = new Boom([[toolCall("c1", "list_dir", { path: "." })]]);
    await bot.handleMessage(ch, c, sessions, 7, 7, "列目录");
    assert.ok(ch.sent.at(-1)![1].includes("已撤销"));
    assert.deepEqual(
      sessions.get(7)!.messages.map((m) => m.role),
      ["system"],
    );
  });
});
