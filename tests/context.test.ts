import "./setup.js";
import assert from "node:assert/strict";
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
});
