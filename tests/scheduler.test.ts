import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import * as bot from "../src/bot.js";
import { PermissionManager } from "../src/permissions.js";
import * as scheduler from "../src/scheduler.js";
import { FakeChannel, FakeClient } from "./fake.js";

describe("scheduler", () => {
  it("calculates next_run", () => {
    const t = new Date(2026, 9, 28, 10, 0, 0);
    assert.equal(scheduler.nextRun("every 30m", t).getTime(), t.getTime() + 30 * 60 * 1000);
    assert.equal(scheduler.nextRun("every 2h", t).getTime(), t.getTime() + 2 * 60 * 60 * 1000);
    assert.deepEqual(scheduler.nextRun("daily 09:00", t), new Date(2026, 9, 29, 9, 0, 0));
    assert.deepEqual(scheduler.nextRun("daily 11:30", t), new Date(2026, 9, 28, 11, 30, 0));
    for (const bad of ["every 1m", "daily 25:00", "每天九点"]) {
      assert.throws(() => scheduler.nextRun(bad, t));
    }
  });
  it("supports no catch-up and preauth", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nami-sched-"));
    let now = new Date(2026, 9, 28, 8, 0, 0);
    const file = path.join(tmp, "t.json");
    const s = new scheduler.Scheduler(file, () => now);
    const task = s.add("every 1h", "看看", 1, ["fetch_url"]);
    assert.throws(() => s.add("every 1h", "x", 1, ["run_shell"]));
    now = new Date(2026, 9, 28, 13, 5, 0);
    assert.equal(s.due().length, 1);
    s.markStarted(task);
    assert.deepEqual(s.due(), []);
    assert.equal(task.next_run, "2026-10-28T14:05:00");
    assert.equal(new scheduler.Scheduler(file).tasks[0]!.id, task.id);
  });
  it("task cannot schedule tasks or run shell", async () => {
    const pm = new PermissionManager(scheduler.makeTaskAsk({ allow: ["fetch_url"] }));
    assert.equal((await pm.check("fetch_url", { url: "https://x" })).allowed, true);
    assert.equal((await pm.check("run_shell", { command: "ls" })).allowed, false);
    assert.equal(
      (await pm.check("schedule_task", { spec: "every 5m", prompt: "x" })).allowed,
      false,
    );
    assert.equal((await pm.check("read_file", { path: "a.txt" })).allowed, true);
  });
  it("heartbeat stays silent on HEARTBEAT_OK", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nami-hb-"));
    const s = new scheduler.Scheduler(path.join(tmp, "h.json"), () => new Date(2026, 0, 1));
    scheduler.setScheduler(s);
    s.add("every 30m", "看 inbox", 1, [], "heartbeat");
    s.add("every 30m", "报个时", 1);
    for (const t of s.tasks) t.next_run = "2000-01-01T00:00:00";
    const ch = new FakeChannel();
    await bot.runDueTasks(ch, new FakeClient([scheduler.HEARTBEAT_OK, "现在是早上"]));
    assert.equal(ch.sent.length, 1);
    assert.ok(ch.sent[0]![1].includes("现在是早上"));
    scheduler.setScheduler(null);
  });
  it("schedule tool needs chat context", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nami-st-"));
    scheduler.setScheduler(new scheduler.Scheduler(path.join(tmp, "x.json")));
    assert.ok(scheduler.scheduleTask("every 1h", "x").startsWith("Error"));
    scheduler.CURRENT_CHAT.chatId = 5;
    try {
      assert.ok(
        scheduler.scheduleTask("daily 09:00", "早报", "task", "fetch_url").includes("已创建任务"),
      );
      assert.ok(scheduler.listTasks().includes("早报"));
      assert.ok(scheduler.scheduleTask("every 1h", "x", "task", "run_shell").startsWith("Error"));
    } finally {
      scheduler.CURRENT_CHAT.chatId = null;
      scheduler.setScheduler(null);
    }
  });
});
