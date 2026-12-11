/** permissions.ts —— 权限与安全边界（技能目录只读、计划模式硬限制） */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import type { AskAnswer, AskFn, AskResult } from "./types.js";

export function getWorkspace(): string {
  const raw = process.env.NAMI_WORKSPACE || process.cwd();
  const resolved = path.resolve(raw);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function getSkillsDir(): string {
  return path.join(getWorkspace(), "skills");
}

export enum Risk {
  SAFE = "safe",
  CONFIRM = "confirm",
  DENY = "deny",
}

export const TOOL_RISK: Record<string, Risk> = {
  list_dir: Risk.SAFE,
  read_file: Risk.SAFE,
  load_skill: Risk.SAFE,
  list_tasks: Risk.SAFE,
  delegate: Risk.SAFE,
  delegate_parallel: Risk.SAFE,
  update_plan: Risk.SAFE,
  submit_plan: Risk.CONFIRM,
  remember: Risk.CONFIRM,
  search_sessions: Risk.SAFE,
  write_file: Risk.CONFIRM,
  run_shell: Risk.CONFIRM,
  fetch_url: Risk.CONFIRM,
  schedule_task: Risk.CONFIRM,
  cancel_task: Risk.CONFIRM,
};

export const REMEMBERABLE = new Set<string>(["write_file"]);

export const SHELL_DENY_PATTERNS: RegExp[] = [
  /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\*)/,
  /\bsudo\b/,
  /\bmkfs\b/,
  /\bdd\s+if=/,
  /:\(\)\s*\{/,
  /(curl|wget)\b.*\|\s*(sh|bash)\b/,
  />\s*\/dev\/sd/,
];

function expandUser(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

function resolveWithSymlinks(target: string): string {
  const abs = path.resolve(target);
  try {
    return fs.realpathSync(abs);
  } catch {
    const tail: string[] = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(fs.realpathSync(cur), ...tail);
      } catch {
        // continue upward
      }
    }
  }
}

export function isRelativeTo(target: string, base: string): boolean {
  const rel = path.relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveInWorkspace(pathStr: string): string | null {
  const ws = getWorkspace();
  const expanded = expandUser(pathStr);
  const candidate = path.isAbsolute(expanded) ? expanded : path.join(ws, expanded);
  const resolved = resolveWithSymlinks(candidate);
  return isRelativeTo(resolved, ws) ? resolved : null;
}

export interface Decision {
  allowed: boolean;
  reason: string;
}

function indentLines(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? prefix + line : line))
    .join("\n");
}

export function renderCall(name: string, args: Record<string, unknown>, maxChars = 400): string {
  if (name === "run_shell") return `  $ ${String(args.command ?? "")}`;
  if (name === "write_file") {
    const content = String(args.content ?? "");
    let preview = content.slice(0, maxChars);
    if (content.length > maxChars) preview += `\n...（已截断，共 ${content.length} 字符）`;
    return `  路径：${String(args.path ?? "")}\n${indentLines(preview, "    ")}`;
  }
  if (name === "submit_plan") return indentLines(String(args.plan ?? ""), "  ");
  if (name === "remember") {
    const old = args.old ? `\n  原来那条（包含）：${String(args.old)}` : "";
    return `  ${String(args.action ?? "")}：${String(args.text ?? "")}${old}`;
  }
  return `  ${JSON.stringify(args)}`;
}

export type PermissionMode = "normal" | "plan";

export class PermissionManager {
  alwaysAllowed = new Set<string>();
  mode: PermissionMode = "normal";
  ask: AskFn;

  constructor(ask?: AskFn) {
    this.ask = ask ?? PermissionManager.askTerminal;
  }

  async check(name: string, args: Record<string, unknown>): Promise<Decision> {
    const reason = this.hardLimits(name, args);
    if (reason) return { allowed: false, reason };

    const risk = TOOL_RISK[name] ?? Risk.CONFIRM;
    if (risk === Risk.DENY) return { allowed: false, reason: `工具 ${name} 被策略禁用。` };
    if (this.mode === "plan" && risk !== Risk.SAFE && name !== "submit_plan") {
      return {
        allowed: false,
        reason: "当前是计划模式，只能读和调查。想好后调用 submit_plan 提交计划，批准后才能动手。",
      };
    }
    if (risk === Risk.SAFE || this.alwaysAllowed.has(name)) return { allowed: true, reason: "" };
    return this.confirm(name, args);
  }

  private hardLimits(name: string, args: Record<string, unknown>): string | null {
    if (name === "read_file" || name === "write_file" || name === "list_dir") {
      const rawPath = String(args.path ?? ".");
      const resolved = resolveInWorkspace(rawPath);
      if (resolved === null) return `路径 '${rawPath}' 在工作区 ${getWorkspace()} 之外，禁止访问。`;
      if (name === "write_file" && isRelativeTo(resolved, getSkillsDir())) {
        return "技能目录是只读的，Agent 不能修改自己的技能。";
      }
    }
    if (name === "run_shell") {
      const cmd = String(args.command ?? "");
      for (const pat of SHELL_DENY_PATTERNS) {
        if (pat.test(cmd)) return `命令命中危险模式，已被策略拦截：'${cmd}'`;
      }
    }
    return null;
  }

  private async confirm(name: string, args: Record<string, unknown>): Promise<Decision> {
    const [answer, note] = await this.ask(name, args);
    if (answer === "a" && REMEMBERABLE.has(name)) {
      this.alwaysAllowed.add(name);
      return { allowed: true, reason: "" };
    }
    if (answer === "y" || answer === "a") return { allowed: true, reason: "" };
    let msg = "用户拒绝了这次操作。";
    if (note) msg += `原因：${note}。`;
    msg += "不要重试同一操作；请换一种方式，或向用户说明你想做什么、为什么。";
    return { allowed: false, reason: msg };
  }

  static async askTerminal(name: string, args: Record<string, unknown>): Promise<AskResult> {
    if (!process.stdin.isTTY) return ["n", "当前是非交互环境，无法确认"];
    console.log(`\n⚠️  Agent 想执行：${name}`);
    console.log(renderCall(name, args));
    const options = "[y]允许 / [n]拒绝" + (REMEMBERABLE.has(name) ? " / [a]本次会话一直允许" : "");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      let ans = "";
      while (true) {
        ans = (await rl.question(`${options} > `)).trim().toLowerCase();
        if (ans === "y" || ans === "n" || (ans === "a" && REMEMBERABLE.has(name))) break;
      }
      const note = ans === "n" ? (await rl.question("拒绝原因（可选，回车跳过）> ")).trim() : "";
      return [ans as AskAnswer, note];
    } finally {
      rl.close();
    }
  }
}
