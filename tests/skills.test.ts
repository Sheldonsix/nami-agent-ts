import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as context from "../src/context.js";
import { getWorkspace, PermissionManager } from "../src/permissions.js";
import * as skills from "../src/skills.js";
import type { ChatMessage } from "../src/types.js";

function writeSkill(name: string, text: string): string {
  const d = path.join(getWorkspace(), "skills", name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "SKILL.md"), text, "utf8");
  return d;
}

describe("skills", () => {
  it("parses skill frontmatter", () => {
    const [meta, body] = skills.parseSkill("---\nname: a\ndescription: 做 A: 带冒号\n---\n正文");
    assert.deepEqual(meta, { name: "a", description: "做 A: 带冒号" });
    assert.equal(body, "正文");
    assert.deepEqual(skills.parseSkill("无 frontmatter")[0], {});
    assert.deepEqual(skills.parseSkill("---\nname: a\n没闭合")[0], {});
  });
  it("discovers and loads skills", () => {
    const d = writeSkill(
      "git-commit",
      "---\nname: git-commit\ndescription: 写提交信息\n---\n规则正文",
    );
    writeSkill("broken", "---\nname: broken\n---\n没有描述");
    fs.writeFileSync(path.join(d, "template.txt"), "x", "utf8");
    const found = skills.discover();
    assert.ok("git-commit" in found && !("broken" in found));
    assert.ok(skills.skillsSection().includes("git-commit：写提交信息"));
    const out = skills.loadSkill("git-commit");
    assert.ok(
      out.startsWith("[skill] git-commit") &&
        out.includes("规则正文") &&
        out.includes("template.txt"),
    );
    assert.ok(skills.loadSkill("nope").startsWith("Error"));
  });
  it("skill dir is readonly even if user says yes", async () => {
    const pm = new PermissionManager(() => ["y", ""]);
    assert.equal(
      (await pm.check("write_file", { path: "skills/x/SKILL.md", content: "" })).allowed,
      false,
    );
    assert.equal((await pm.check("write_file", { path: "notes.txt", content: "" })).allowed, true);
  });
  it("clear keeps skill content", () => {
    const msgs: ChatMessage[] = [
      { role: "system", content: "" },
      { role: "tool", tool_call_id: "s", content: "[skill] x\n正文" },
      ...Array.from({ length: 5 }, (_, i) => ({
        role: "tool" as const,
        tool_call_id: String(i),
        content: `r${i}`,
      })),
    ];
    context.clearOldToolResults(msgs, 1);
    assert.ok(msgs[1]!.content!.startsWith("[skill]"));
    assert.deepEqual(
      msgs.slice(2).map((m) => m.content),
      [...Array(4).fill(context.PLACEHOLDER), "r4"],
    );
  });
  it("loads AGENTS.md in project notes", () => {
    fs.writeFileSync(path.join(getWorkspace(), "AGENTS.md"), "测试命令是 npm test", "utf8");
    assert.ok(skills.projectNotes().includes("npm test"));
  });
});
