/** agent.ts —— Agent 核心循环（MCP、子 Agent、计划模式、跨会话记忆） */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import OpenAI from "openai";
import {
  clearOldToolResults,
  compact,
  estimateTokens,
  loadSession,
  saveSession,
  truncateToolResult,
} from "./context.js";
import * as mcpClient from "./mcp_client.js";
import * as memory from "./memory.js";
import { PermissionManager } from "./permissions.js";
import * as planning from "./planning.js";
import "./scheduler.js";
import * as skills from "./skills.js";
import "./subagent.js";
import { execute, getSchemas } from "./tools.js";
import type {
  AskFn,
  ChatMessage,
  LLMClient,
  LogFn,
  PlanStep,
  ToolCall,
  ToolSchema,
} from "./types.js";

export const MODEL = process.env.MODEL || "deepseek-flash";
export const MAX_STEPS = 20;
export function envInt(name: string, def: number, min = 1): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return def;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min ? n : def;
}

export const SOFT_LIMIT = envInt("NAMI_SOFT_LIMIT", 16000);
export const HARD_LIMIT = envInt("NAMI_HARD_LIMIT", 24000);
export const BASE_SYSTEM =
  "你是一个能使用工具的助手，在用户的工作区内完成任务。必要时调用工具，完成后用简洁的语言汇报结果。";

export interface RunContext {
  session: Session;
  client: LLMClient;
  model: string;
  log: LogFn;
}
export const CURRENT = new AsyncLocalStorage<RunContext>();

export function makeClient(): LLMClient {
  const apiKey = process.env.API_KEY;
  if (!apiKey) throw new Error("必须设置环境变量 API_KEY");
  return new OpenAI({
    apiKey,
    baseURL: process.env.BASE_URL || "https://api.deepseek.com",
    maxRetries: envInt("LLM_MAX_RETRIES", 3, 0),
    timeout: envInt("LLM_TIMEOUT_MS", 120_000, 1),
  }) as unknown as LLMClient;
}

export function buildSystem(): string {
  return BASE_SYSTEM + skills.projectNotes() + skills.skillsSection() + memory.memorySection();
}

export interface SessionOptions {
  ask?: AskFn;
  persist?: boolean;
  tools?: Iterable<string> | null;
  system?: string;
  depth?: number;
}

export class Session {
  name: string;
  persist: boolean;
  tools: Set<string> | null;
  depth: number;
  messages: ChatMessage[];
  perms: PermissionManager;
  promptTokens = 0;
  plan: PlanStep[] = [];

  constructor(name: string, options: SessionOptions = {}) {
    const { ask, persist = true, tools = null, system, depth = 0 } = options;
    this.name = name;
    this.persist = persist;
    this.tools = tools !== null ? new Set(tools) : null;
    this.depth = depth;
    const saved = persist ? loadSession(name) : null;
    this.messages = saved ?? [{ role: "system", content: "" }];
    this.messages[0] = { role: "system", content: system ?? buildSystem() };
    this.perms = new PermissionManager(ask);
    this.promptTokens = saved ? estimateTokens(this.messages) : 0;
  }

  schemas(): ToolSchema[] {
    const all = getSchemas();
    return this.tools === null ? all : all.filter((s) => this.tools!.has(s.function.name));
  }

  save(): void {
    if (this.persist) saveSession(this.name, this.messages);
  }
}

export async function handleCall(
  call: ToolCall,
  perms: PermissionManager,
  allowed: Set<string> | null = null,
): Promise<string> {
  const name = call.function.name;
  if (allowed !== null && !allowed.has(name)) return `Error: 当前不能使用工具 ${name}`;
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
  } catch {
    return "Error: 参数不是合法的 JSON";
  }
  const decision = await perms.check(name, args);
  if (!decision.allowed) return `[权限拒绝] ${decision.reason}`;
  return execute(name, args);
}

export interface RunOptions {
  model?: string;
  log?: LogFn;
  maxSteps?: number;
}

export function run(
  session: Session,
  userInput: string,
  client: LLMClient,
  options: RunOptions = {},
): Promise<string> {
  const model = options.model ?? MODEL;
  const log = options.log ?? console.log;
  const maxSteps = options.maxSteps ?? MAX_STEPS;
  return CURRENT.run({ session, client, model, log }, () =>
    loop(session, userInput, client, model, log, maxSteps),
  );
}

async function loop(
  session: Session,
  userInput: string,
  client: LLMClient,
  model: string,
  log: LogFn,
  maxSteps: number,
): Promise<string> {
  const messages = session.messages;
  messages.push({ role: "user", content: userInput });
  for (let step = 0; step < maxSteps; step++) {
    if (session.promptTokens > HARD_LIMIT) {
      const compacted = await compact(client, model, messages);
      messages.splice(0, messages.length, ...compacted);
      session.promptTokens = estimateTokens(messages);
    } else if (session.promptTokens > SOFT_LIMIT) {
      clearOldToolResults(messages);
      session.promptTokens = estimateTokens(messages);
    }
    const resp = await client.chat.completions.create({
      model,
      messages,
      tools: session.schemas(),
    });
    session.promptTokens = resp.usage?.prompt_tokens ?? 0;
    const msg = resp.choices[0]?.message;
    if (!msg) return "";
    messages.push({
      role: "assistant",
      content: msg.content ?? null,
      ...(msg.tool_calls && msg.tool_calls.length > 0 ? { tool_calls: msg.tool_calls } : {}),
    });
    if (!msg.tool_calls || msg.tool_calls.length === 0) return msg.content ?? "";
    for (const call of msg.tool_calls) {
      log(`🔧 ${call.function.name}(${call.function.arguments.slice(0, 80)})`);
      const result = await handleCall(call, session.perms, session.tools);
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: truncateToolResult(result),
      });
    }
  }
  return "（达到最大步数，已停止）";
}

export async function main(): Promise<void> {
  const client = makeClient();
  await mcpClient.loadServers();
  const session = new Session("default");
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    while (true) {
      let q: string;
      try {
        q = (await rl.question("你> ")).trim();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ERR_USE_AFTER_CLOSE") break;
        throw e;
      }
      if (q === "exit" || q === "quit") break;
      if (!q) continue;
      const backup = structuredClone(session.messages);
      const backupTokens = session.promptTokens;
      const backupMode = session.perms.mode;
      try {
        if (q.startsWith("/plan ")) q = planning.enterPlanMode(session, q.slice("/plan ".length));
        const reply = await run(session, q, client);
        console.log(`\n${reply}\n`);
        session.save();
      } catch (e) {
        session.messages.splice(0, session.messages.length, ...backup);
        session.promptTokens = backupTokens;
        session.perms.mode = backupMode;
        const msg = e instanceof Error ? `${e.name || "Error"}: ${e.message}` : String(e);
        console.error(`\n[出错，本轮已撤销] ${msg}\n`);
      }
    }
  } finally {
    rl.close();
    await mcpClient.closeAll();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
)
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
