import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as agent from "../src/agent.js";
import { getWorkspace } from "../src/permissions.js";
import * as subagent from "../src/subagent.js";
import type { ChatMessage, LLMClient, LLMCompletionResponse } from "../src/types.js";
import { FakeClient, toolCall } from "./fake.js";

describe("subagent", () => {
  it("explore toolset is read-only", () => {
    const names = subagent.toolset("explore");
    assert.ok(names.has("read_file") && names.has("list_dir") && names.has("load_skill"));
    for (const forbidden of ["write_file", "run_shell", "delegate", "schedule_task"])
      assert.equal(names.has(forbidden), false);
    const worker = subagent.toolset("worker");
    assert.ok(worker.has("write_file") && worker.has("run_shell") && !worker.has("delegate"));
  });
  it("delegate returns only conclusion", async () => {
    fs.writeFileSync(path.join(getWorkspace(), "big.txt"), "x".repeat(5000), "utf8");
    const c = new FakeClient([
      [toolCall("p1", "delegate", { task: "读 big.txt，告诉我它有多长", kind: "explore" })],
      [toolCall("s1", "read_file", { path: "big.txt" })],
      "big.txt 有 5000 个字符",
      "子 Agent 说文件有 5000 个字符",
    ]);
    const s = new agent.Session("main", { ask: () => ["n", ""], persist: false });
    const out = await agent.run(s, "big.txt 多长？", c, { log: () => {} });
    assert.equal(out, "子 Agent 说文件有 5000 个字符");
    const toolMsgs = s.messages.filter((m) => m.role === "tool").map((m) => m.content ?? "");
    assert.equal(toolMsgs.length, 1);
    assert.ok(toolMsgs[0]!.includes("5000 个字符") && !toolMsgs[0]!.includes("xxxx"));
    const subReq = c.seen[1]!;
    assert.ok(subReq[0]!.content!.startsWith("你是一个子 Agent") && subReq.length === 2);
  });
  it("sub cannot use tools it was not given", async () => {
    const c = new FakeClient([
      [toolCall("s1", "write_file", { path: "sub-should-not-write.txt", content: "x" })],
      "写不了",
    ]);
    const sub = new agent.Session("sub", {
      ask: () => ["y", ""],
      persist: false,
      tools: subagent.toolset("explore"),
      system: "sub",
      depth: 1,
    });
    await agent.run(sub, "写个文件", c, { log: () => {} });
    assert.ok(sub.messages[3]!.content!.includes("当前不能使用工具 write_file"));
    assert.equal(fs.existsSync(path.join(getWorkspace(), "sub-should-not-write.txt")), false);
  });
  it("prevents nested delegation", async () => {
    const sub = new agent.Session("sub", { persist: false, tools: null, system: "sub", depth: 1 });
    const res = await agent.CURRENT.run(
      { session: sub, client: new FakeClient(["x"]), model: "m", log: () => {} },
      () => subagent.delegate("再派一个"),
    );
    assert.ok(res.includes("不能再派生"));
  });
  it("runs parallel explorers concurrently", async () => {
    let mainCalls = 0,
      activeSub = 0,
      maxConcurrent = 0;
    const client: LLMClient = {
      chat: {
        completions: {
          create: async ({
            messages,
          }: {
            model: string;
            messages: ChatMessage[];
          }): Promise<LLMCompletionResponse> => {
            if (messages[0]!.content!.startsWith("你是一个子 Agent")) {
              activeSub += 1;
              maxConcurrent = Math.max(maxConcurrent, activeSub);
              await new Promise((r) => setTimeout(r, 50));
              activeSub -= 1;
              return {
                choices: [
                  { message: { role: "assistant", content: `完成：${messages[1]!.content}` } },
                ],
                usage: { prompt_tokens: 10 },
              };
            }
            mainCalls += 1;
            if (mainCalls === 1) {
              return {
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: null,
                      tool_calls: [
                        toolCall("p", "delegate_parallel", { tasks: ["查 A", "查 B", "查 C"] }),
                      ],
                    },
                  },
                ],
                usage: { prompt_tokens: 10 },
              };
            }
            return {
              choices: [{ message: { role: "assistant", content: "汇总完毕" } }],
              usage: { prompt_tokens: 10 },
            };
          },
        },
      },
    };
    const s = new agent.Session("main2", { persist: false });
    assert.equal(await agent.run(s, "三件事一起查", client, { log: () => {} }), "汇总完毕");
    const result = s.messages[3]!.content!;
    for (const x of ["完成：查 A", "完成：查 B", "完成：查 C"]) assert.ok(result.includes(x));
    assert.ok(maxConcurrent >= 2);
  });
  it("enforces parallel limit", async () => {
    const s = new agent.Session("main3", { persist: false });
    const res = await agent.CURRENT.run(
      { session: s, client: new FakeClient([]), model: "m", log: () => {} },
      () => subagent.delegateParallel(["a", "b", "c", "d"]),
    );
    assert.ok(res.startsWith("Error"));
  });
});
