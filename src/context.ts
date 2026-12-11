/** context.ts —— 截断 → 清理 → 摘要，会话持久化（技能内容不清理） */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatMessage, LLMClient } from "./types.js";

export const MAX_TOOL_CHARS = 4000;
export const KEEP_RECENT_TOOL_RESULTS = 3;
export const KEEP_LAST_TURNS = 2;

export function getStateDir(): string {
  return process.env.NAMI_STATE_DIR || path.join(os.homedir(), ".nami-agent");
}

export function getSessionDir(): string {
  return path.join(getStateDir(), "sessions");
}

export const PLACEHOLDER = "[旧工具结果已清理，如需要请重新调用工具]";
export const KEEP_PREFIXES = ["[skill]"] as const;

export const SUMMARY_PROMPT = `你是对话摘要器。把下面这段 Agent 的历史对话压缩成摘要，要求：
1. 保留：用户的目标、已完成的步骤、关键结论、重要的文件路径和参数、尚未解决的问题
2. 丢弃：寒暄、重复内容、工具返回的大段原文
3. 用简洁的条目写，不要超过 500 字
只输出摘要本身。`;

export function truncateToolResult(text: string, limit = MAX_TOOL_CHARS): string {
  if (text.length <= limit) return text;
  const half = Math.floor(limit / 2);
  return `${text.slice(0, half)}\n...[中间省略 ${text.length - limit} 字符]...\n${text.slice(-half)}`;
}

export function clearOldToolResults(
  messages: ChatMessage[],
  keep = KEEP_RECENT_TOOL_RESULTS,
): void {
  const toolIdx: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m || m.role !== "tool") continue;
    const content = m.content ?? "";
    if (KEEP_PREFIXES.some((p) => content.startsWith(p))) continue;
    toolIdx.push(i);
  }
  const old = keep > 0 ? toolIdx.slice(0, -keep) : toolIdx;
  for (const i of old) {
    const msg = messages[i];
    if (msg) msg.content = PLACEHOLDER;
  }
}

export function splitForCompact(
  messages: ChatMessage[],
  keepTurns = KEEP_LAST_TURNS,
): [ChatMessage[], ChatMessage[]] | null {
  const userIdx: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.role === "user") userIdx.push(i);
  }
  if (userIdx.length <= keepTurns) return null;
  const cut = userIdx[userIdx.length - keepTurns];
  if (cut === undefined) return null;
  return [messages.slice(1, cut), messages.slice(cut)];
}

export function renderForSummary(msgs: ChatMessage[]): string {
  const lines: string[] = [];
  for (const m of msgs) {
    if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
      const calls = m.tool_calls
        .map((c) => `${c.function.name}(${c.function.arguments})`)
        .join(", ");
      if (m.content) lines.push(`[assistant] ${m.content}`);
      lines.push(`[assistant 调用工具] ${calls}`);
    } else {
      lines.push(`[${m.role}] ${m.content ?? ""}`);
    }
  }
  return lines.join("\n");
}

export async function compact(
  client: LLMClient,
  model: string,
  messages: ChatMessage[],
): Promise<ChatMessage[]> {
  const parts = splitForCompact(messages);
  if (parts === null) return messages;
  const [old, recent] = parts;
  const resp = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: SUMMARY_PROMPT },
      { role: "user", content: renderForSummary(old) },
    ],
  });
  const summary = resp.choices[0]?.message.content ?? "";
  const sys = messages[0] ?? { role: "system" as const, content: "" };
  return [
    sys,
    { role: "user", content: `[以下是此前对话的摘要]\n${summary}` },
    { role: "assistant", content: "好的，我已了解之前的进展，继续。" },
    ...recent,
  ];
}

export function saveSession(name: string, messages: ChatMessage[]): void {
  const dir = getSessionDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.json`);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(messages, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw e;
  }
}

export function estimateTokens(messages: ChatMessage[]): number {
  const text = JSON.stringify(messages);
  let total = 0;
  for (let i = 0; i < text.length; i++) total += text.charCodeAt(i) <= 0x7f ? 0.25 : 1;
  return Math.ceil(total);
}

export function loadSession(name: string): ChatMessage[] | null {
  const file = path.join(getSessionDir(), `${name}.json`);
  if (!fs.existsSync(file)) return null;
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(`[警告] 无法读取会话文件 ${file}（${msg}），将开启新会话`);
    return null;
  }
  try {
    const data: unknown = JSON.parse(raw);
    if (
      !Array.isArray(data) ||
      data.length === 0 ||
      !data.every(
        (m) => m !== null && typeof m === "object" && typeof (m as ChatMessage).role === "string",
      )
    ) {
      throw new Error("会话内容格式无效");
    }
    return data as ChatMessage[];
  } catch (e) {
    const backup = `${file}.corrupt-${Date.now()}`;
    let backedUp = false;
    try {
      fs.renameSync(file, backup);
      backedUp = true;
    } catch {
      // ignore
    }
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(
      backedUp
        ? `[警告] 会话文件损坏（${msg}），已备份到 ${backup}，将开启新会话`
        : `[警告] 会话文件损坏（${msg}），备份失败，将开启新会话`,
    );
    return null;
  }
}
