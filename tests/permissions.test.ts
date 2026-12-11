import "./setup.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PermissionManager } from "../src/permissions.js";
import type { AskAnswer } from "../src/types.js";

function make(answer: AskAnswer) {
  const calls: string[] = [];
  const pm = new PermissionManager((name) => {
    calls.push(name);
    return [answer, ""];
  });
  return { pm, calls };
}

describe("permissions", () => {
  it("read needs no confirm", async () => {
    const { pm, calls } = make("n");
    assert.equal((await pm.check("read_file", { path: "README.md" })).allowed, true);
    assert.deepEqual(calls, []);
  });
  it("path escape denied even if user would allow", async () => {
    const { pm, calls } = make("y");
    assert.equal((await pm.check("read_file", { path: "../../etc/passwd" })).allowed, false);
    assert.equal(
      (await pm.check("write_file", { path: "/etc/hosts", content: "x" })).allowed,
      false,
    );
    assert.deepEqual(calls, []);
  });
  it("dangerous shell denied", async () => {
    const { pm, calls } = make("y");
    assert.equal((await pm.check("run_shell", { command: "sudo rm -rf /" })).allowed, false);
    assert.deepEqual(calls, []);
  });
  it("shell needs confirm", async () => {
    const { pm, calls } = make("y");
    assert.equal((await pm.check("run_shell", { command: "ls" })).allowed, true);
    assert.deepEqual(calls, ["run_shell"]);
  });
  it("unknown tool defaults to confirm", async () => {
    const { pm, calls } = make("n");
    assert.equal((await pm.check("send_email", {})).allowed, false);
    assert.deepEqual(calls, ["send_email"]);
  });
  it("always only applies to write_file", async () => {
    const { pm, calls } = make("a");
    await pm.check("write_file", { path: "a.txt", content: "" });
    await pm.check("write_file", { path: "b.txt", content: "" });
    assert.deepEqual(calls, ["write_file"]);
    await pm.check("run_shell", { command: "ls" });
    await pm.check("run_shell", { command: "ls" });
    assert.equal(calls.filter((c) => c === "run_shell").length, 2);
  });
});
