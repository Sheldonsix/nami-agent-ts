import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as agent from "../src/agent.js";
import { getWorkspace, PermissionManager } from "../src/permissions.js";
import * as planning from "../src/planning.js";
import * as subagent from "../src/subagent.js";
import { FakeClient, toolCall } from "./fake.js";

describe("planning", () => {
  it("plan mode blocks writes even if user says yes", async () => {
    const pm = new PermissionManager(() => ["a", ""]);
    await pm.check("write_file", { path: "x.txt", content: "" });
    pm.mode = "plan";
    assert.equal((await pm.check("write_file", { path: "x.txt", content: "" })).allowed, false);
    assert.equal((await pm.check("run_shell", { command: "ls" })).allowed, false);
    assert.equal((await pm.check("read_file", { path: "x.txt" })).allowed, true);
    assert.equal((await pm.check("submit_plan", { plan: "1. ..." })).allowed, true);
  });
  it("approved plan unlocks writes", async () => {
    const c = new FakeClient([
      [toolCall("c1", "write_file", { path: "plan-test.txt", content: "x" })],
      [toolCall("c2", "submit_plan", { plan: "1. 写 plan-test.txt" })],
      [toolCall("c3", "write_file", { path: "plan-test.txt", content: "x" })],
      "完成",
    ]);
    const asked: string[] = [];
    const s = new agent.Session("p1", {
      ask: (n) => {
        asked.push(n);
        return ["y", ""];
      },
      persist: false,
    });
    await agent.run(s, planning.enterPlanMode(s, "建个文件"), c, { log: () => {} });
    const tools = s.messages.filter((m) => m.role === "tool").map((m) => m.content ?? "");
    assert.ok(tools[0]!.startsWith("[权限拒绝] 当前是计划模式"));
    assert.ok(tools[1]!.includes("用户批准了计划"));
    assert.ok(tools[2]!.startsWith("已写入"));
    assert.deepEqual(asked, ["submit_plan", "write_file"]);
    assert.equal(s.perms.mode, "normal");
    assert.equal(fs.existsSync(path.join(getWorkspace(), "plan-test.txt")), true);
  });
  it("rejected plan stays in plan mode", async () => {
    const c = new FakeClient([[toolCall("c1", "submit_plan", { plan: "删库" })], "好的，我改计划"]);
    const s = new agent.Session("p2", { ask: () => ["n", "别删库"], persist: false });
    await agent.run(s, planning.enterPlanMode(s, "清理"), c, { log: () => {} });
    assert.ok(s.messages[3]!.content!.includes("别删库"));
    assert.equal(s.perms.mode, "plan");
  });
  it("update_plan keeps only latest", async () => {
    const steps1 = [
      { step: "读代码", status: "in_progress" },
      { step: "改代码", status: "pending" },
    ];
    const steps2 = [
      { step: "读代码", status: "completed" },
      { step: "改代码", status: "in_progress" },
    ];
    const c = new FakeClient([
      [toolCall("c1", "update_plan", { steps: steps1 })],
      [toolCall("c2", "update_plan", { steps: steps2 })],
      "ok",
    ]);
    const s = new agent.Session("p3", { persist: false });
    await agent.run(s, "做事", c, { log: () => {} });
    const tools = s.messages.filter((m) => m.role === "tool").map((m) => m.content ?? "");
    assert.equal(tools[0], planning.OLD_PLAN);
    assert.ok(
      tools[1]!.startsWith("[plan] 当前计划（1/2 完成）") && tools[1]!.includes("[→] 改代码"),
    );
    assert.deepEqual(s.plan, steps2);
  });
  it("validates update_plan input", () => {
    const s = new agent.Session("p4", { persist: false });
    agent.CURRENT.run({ session: s, client: new FakeClient([]), model: "m", log: () => {} }, () => {
      const two = [
        { step: "a", status: "in_progress" },
        { step: "b", status: "in_progress" },
      ];
      assert.ok(planning.updatePlan(two).startsWith("Error"));
      assert.ok(planning.updatePlan([{ step: "a", status: "done" }]).startsWith("Error"));
    });
  });
  it("subagent inherits plan mode", async () => {
    assert.equal(subagent.toolset("worker").has("submit_plan"), false);
    const c = new FakeClient([
      [toolCall("p", "delegate", { task: "写文件", kind: "worker" })],
      [toolCall("s", "write_file", { path: "sub-plan.txt", content: "x" })],
      "被拒了",
      "子 Agent 写不了",
    ]);
    const s = new agent.Session("p5", { ask: () => ["y", ""], persist: false });
    s.perms.mode = "plan";
    await agent.run(s, "试试", c, { log: () => {} });
    assert.equal(fs.existsSync(path.join(getWorkspace(), "sub-plan.txt")), false);
  });
});
