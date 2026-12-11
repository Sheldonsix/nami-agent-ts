/** skills.ts —— 技能（按需加载的能力说明书） */
import fs from "node:fs";
import path from "node:path";
import { getSkillsDir, getWorkspace } from "./permissions.js";
import { registerTool } from "./tools.js";

export const SKILL_MARK = "[skill]";
export const MAX_NOTES_CHARS = 3000;
export interface SkillInfo {
  description: string;
  path: string;
}

export function parseSkill(text: string): [Record<string, string>, string] {
  const lines = text.split(/\r?\n/);
  if (lines.length === 0 || lines[0]?.trim() !== "---") return [{}, text.trim()];
  const meta: Record<string, string> = {};
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "---")
      return [
        meta,
        lines
          .slice(i + 1)
          .join("\n")
          .trim(),
      ];
    const idx = line.indexOf(":");
    if (idx !== -1) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return [{}, text.trim()];
}

export function discover(skillsDir?: string): Record<string, SkillInfo> {
  const dir = skillsDir ?? getSkillsDir();
  const found: Record<string, SkillInfo> = {};
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return found;
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(dir, entry.name, "SKILL.md");
    if (!fs.existsSync(skillFile)) continue;
    const [meta] = parseSkill(fs.readFileSync(skillFile, "utf8"));
    const name = meta.name || entry.name;
    if (!meta.description) {
      console.log(`[skills] 跳过 ${skillFile}：缺少 description`);
      continue;
    }
    found[name] = { description: meta.description, path: skillFile };
  }
  return found;
}

export function skillsSection(found?: Record<string, SkillInfo>): string {
  const skills = found ?? discover();
  const entries = Object.entries(skills);
  if (entries.length === 0) return "";
  return [
    "",
    "## 可用技能",
    "下面只列出技能的名字和用途。当任务和某个技能的用途匹配时，先调用 load_skill 读取完整说明，再按说明执行。",
    ...entries.map(([n, s]) => `- ${n}：${s.description}`),
  ].join("\n");
}

export function projectNotes(): string {
  const p = path.join(getWorkspace(), "AGENTS.md");
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return "";
  const text = fs.readFileSync(p, "utf8").slice(0, MAX_NOTES_CHARS);
  return `\n\n## 项目说明（来自 AGENTS.md）\n${text}`;
}

export function loadSkill(name: string): string {
  const found = discover();
  const info = found[name];
  if (!info)
    return `Error: 没有名为 '${name}' 的技能，可用：${Object.keys(found).join(", ") || "无"}`;
  const [, body] = parseSkill(fs.readFileSync(info.path, "utf8"));
  const parentDir = path.dirname(info.path);
  const extras = fs
    .readdirSync(parentDir)
    .filter((f) => f !== "SKILL.md")
    .sort();
  const rel = path.relative(getWorkspace(), parentDir).replace(/\\/g, "/");
  const note = extras.length > 0 ? `\n\n（技能目录 ${rel}/ 下还有：${extras.join(", ")}）` : "";
  return `${SKILL_MARK} ${name}\n${body}${note}`;
}

registerTool(
  "load_skill",
  "读取一个技能的完整说明。任务和「可用技能」列表里某个技能的用途匹配时调用。",
  {
    type: "object",
    properties: { name: { type: "string", description: "技能名" } },
    required: ["name"],
  },
  (args) => loadSkill(String(args.name ?? "")),
);
