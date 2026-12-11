import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as context from "../src/context.js";
import type { ChatMessage } from "../src/types.js";

function checkPairing(messages: ChatMessage[]) {
  const declared = new Set<string>();
  for (const m of messages) {
    if (m.role === "assistant") for (const c of m.tool_calls ?? []) declared.add(c.id);
    if (m.role === "tool") assert.ok(declared.has(m.tool_call_id!));
  }
}

function fakeTurn(i: number): ChatMessage[] {
  return [
    { role: "user", content: `任务 ${i}` },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: `c${i}`,
          type: "function",
          function: { name: "read_file", arguments: '{"path":"a"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: `c${i}`, content: "x".repeat(100) },
    { role: "assistant", content: `完成 ${i}` },
  ];
}

describe("context", () => {
  it("truncates long tool results", () => {
    const out = context.truncateToolResult("x".repeat(10000));
    assert.ok(out.length < 4200 && out.includes("省略"));
    assert.equal(context.truncateToolResult("short"), "short");
  });
  it("clear only changes content", () => {
    const msgs: ChatMessage[] = [{ role: "system", content: "" }];
    for (let i = 0; i < 5; i++) msgs.push(...fakeTurn(i));
    const n = msgs.length;
    context.clearOldToolResults(msgs, 1);
    assert.equal(msgs.length, n);
    const tools = msgs.filter((m) => m.role === "tool").map((m) => m.content);
    assert.deepEqual(tools.slice(0, -1), Array(4).fill(context.PLACEHOLDER));
    assert.equal(tools.at(-1), "x".repeat(100));
    checkPairing(msgs);
  });
  it("split keeps pairs", () => {
    const msgs: ChatMessage[] = [{ role: "system", content: "" }];
    for (let i = 0; i < 4; i++) msgs.push(...fakeTurn(i));
    const res = context.splitForCompact(msgs, 2);
    assert.ok(res !== null);
    const [, recent] = res!;
    assert.deepEqual(recent[0], { role: "user", content: "任务 2" });
    checkPairing([msgs[0]!, ...recent]);
    assert.equal(context.splitForCompact(msgs.slice(0, 5), 2), null);
  });
  it("session roundtrip", () => {
    const msgs: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "你好" },
    ];
    context.saveSession("t", msgs);
    assert.deepEqual(context.loadSession("t"), msgs);
    assert.equal(context.loadSession("不存在"), null);
    assert.equal(context.getSessionDir().startsWith(process.env.NAMI_WORKSPACE!), false);
  });
  it("corrupt session is backed up and ignored", () => {
    const dir = context.getSessionDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "bad.json"), "{bad", "utf8");
    assert.equal(context.loadSession("bad"), null);
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith("bad.json.corrupt-")));
  });
  it("invalid message array is backed up as corrupt", () => {
    const dir = context.getSessionDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "bad-shape.json"), "[null]", "utf8");
    assert.equal(context.loadSession("bad-shape"), null);
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith("bad-shape.json.corrupt-")));
  });
  it("saveSession leaves no tmp file", () => {
    context.saveSession("atomic", [{ role: "system", content: "s" }]);
    assert.ok(!fs.readdirSync(context.getSessionDir()).some((f) => f.endsWith(".tmp")));
  });
  it("estimateTokens weighs non-ascii heavier", () => {
    const ascii = context.estimateTokens([{ role: "user", content: "a".repeat(400) }]);
    const cjk = context.estimateTokens([{ role: "user", content: "字".repeat(400) }]);
    assert.ok(ascii < cjk);
    assert.ok(cjk >= 400);
  });
});
