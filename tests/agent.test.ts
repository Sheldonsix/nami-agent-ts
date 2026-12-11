import "./setup.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HARD_LIMIT, Session, envInt, run } from "../src/agent.js";
import * as context from "../src/context.js";
import type { ChatMessage } from "../src/types.js";
import { FakeClient } from "./fake.js";

describe("resume", () => {
  it("compacts before first request when saved session is large", async () => {
    const msgs: ChatMessage[] = [{ role: "system", content: "s" }];
    for (let i = 0; i < 6; i++) {
      msgs.push({ role: "user", content: `任务 ${i}` });
      msgs.push({
        role: "assistant",
        content: null,
        tool_calls: [
          { id: `c${i}`, type: "function", function: { name: "read_file", arguments: "{}" } },
        ],
      });
      msgs.push({ role: "tool", tool_call_id: `c${i}`, content: "字".repeat(5000) });
      msgs.push({ role: "assistant", content: `完成 ${i}` });
    }
    context.saveSession("big", msgs);
    const s = new Session("big", { ask: () => ["n", ""] });
    assert.ok(s.promptTokens > HARD_LIMIT);
    const client = new FakeClient(["摘要", "好的"]);
    await run(s, "继续", client, { log: () => {} });
    assert.equal(client.seen[0]![0]!.content, context.SUMMARY_PROMPT);
  });
});

describe("envInt", () => {
  it("respects min=0 and rejects non-integers", () => {
    process.env.TEST_ENV_INT = "0";
    assert.equal(envInt("TEST_ENV_INT", 3, 0), 0);
    assert.equal(envInt("TEST_ENV_INT", 3, 1), 3);
    process.env.TEST_ENV_INT = "1.5";
    assert.equal(envInt("TEST_ENV_INT", 3, 0), 3);
    delete process.env.TEST_ENV_INT;
  });
});
