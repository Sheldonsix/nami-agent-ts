/** bot.ts —— 常驻的 Telegram Agent + 定时任务调度 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Session, makeClient, run } from "./agent.js";
import { getSessionDir } from "./context.js";
import * as mcpClient from "./mcp_client.js";
import { REMEMBERABLE, renderCall } from "./permissions.js";
import * as planning from "./planning.js";
import * as scheduler from "./scheduler.js";
import { Telegram } from "./telegram.js";
import type { AskAnswer, AskFn, Channel, LLMClient } from "./types.js";

export const CONFIRM_WAIT = 120;
export const POLL_TIMEOUT = 10;
export let ALLOWED = new Set<number>(
  (process.env.TG_ALLOWED_USERS ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => Number(x)),
);
export function setAllowedUsers(users: Set<number>): void {
  ALLOWED = users;
}

export function makeChatAsk(channel: Channel, chatId: number, waitSec = CONFIRM_WAIT): AskFn {
  return async (name, args) => {
    let opts = "y 允许 / n 拒绝（可附原因，如：n 先列出来给我看）";
    if (REMEMBERABLE.has(name)) opts += " / a 本会话一直允许";
    await channel.send(
      chatId,
      `⚠️ Agent 想执行：${name}\n${renderCall(name, args)}\n\n回复 ${opts}\n${waitSec} 秒内不回复视为拒绝。`,
    );
    const deadline = Date.now() + waitSec * 1000;
    while (Date.now() < deadline) {
      const left = Math.max(1, Math.floor((deadline - Date.now()) / 1000));
      const batch = await channel.fetch(Math.min(20, left));
      for (const [c, u, text] of batch) {
        const trimmed = text.trim();
        const sp = trimmed.indexOf(" ");
        const ans = (sp === -1 ? trimmed : trimmed.slice(0, sp)).toLowerCase();
        const note = sp === -1 ? "" : trimmed.slice(sp + 1).trim();
        if (c === chatId && (ans === "y" || ans === "n" || ans === "a"))
          return [ans as AskAnswer, note];
        channel.pending.push([c, u, text]);
      }
      if (batch.length === 0) await new Promise((r) => setTimeout(r, 50));
    }
    return ["n", "确认超时"];
  };
}

export async function handleMessage(
  tg: Channel,
  client: LLMClient,
  sessions: Map<number, Session>,
  chatId: number,
  userId: number,
  text: string,
): Promise<void> {
  if (!ALLOWED.has(userId)) {
    console.log(`[忽略] 非白名单用户 ${userId}`);
    return;
  }
  const cmd = text.trim();
  if (cmd === "/reset") {
    sessions.delete(chatId);
    fs.rmSync(path.join(getSessionDir(), `tg-${chatId}.json`), { force: true });
    await tg.send(chatId, "会话已重置。");
    return;
  }
  if (cmd === "/tasks") {
    await tg.send(
      chatId,
      scheduler.formatTasks(scheduler.getScheduler().tasks.filter((t) => t.chat_id === chatId)),
    );
    return;
  }
  let s = sessions.get(chatId);
  if (!s) {
    s = new Session(`tg-${chatId}`, { ask: makeChatAsk(tg, chatId) });
    sessions.set(chatId, s);
  }
  let input = text;
  if (cmd.startsWith("/plan ")) input = planning.enterPlanMode(s, cmd.slice("/plan ".length));
  const backup = [...s.messages];
  scheduler.CURRENT_CHAT.chatId = chatId;
  let reply: string;
  try {
    reply = await run(s, input, client);
  } catch (e) {
    s.messages.splice(0, s.messages.length, ...backup);
    const err = e as Error;
    reply = `[出错，本轮已撤销] ${err.name || "Error"}: ${err.message || String(e)}`;
  } finally {
    scheduler.CURRENT_CHAT.chatId = null;
  }
  s.save();
  await tg.send(chatId, reply);
}

export async function runDueTasks(tg: Channel, client: LLMClient): Promise<void> {
  const sched = scheduler.getScheduler();
  for (const task of sched.due()) {
    sched.markStarted(task);
    const s = new Session(`task-${task.id}`, { ask: scheduler.makeTaskAsk(task), persist: false });
    let reply: string;
    try {
      reply = await run(s, scheduler.taskInput(task), client);
    } catch (e) {
      const err = e as Error;
      reply = `[定时任务出错] ${err.name || "Error"}: ${err.message || String(e)}`;
    }
    if (task.kind === "heartbeat" && reply.trim() === scheduler.HEARTBEAT_OK) {
      console.log(`[心跳] ${task.id} 无事`);
      continue;
    }
    await tg.send(task.chat_id, `⏰ 任务 ${task.id}\n${reply}`);
  }
}

export async function main(): Promise<void> {
  if (ALLOWED.size === 0) {
    console.error(
      "必须设置 TG_ALLOWED_USERS（逗号分隔的 Telegram 用户 ID），否则任何人都能操作你的电脑。",
    );
    process.exit(1);
  }
  const token = process.env.TG_BOT_TOKEN;
  if (!token) {
    console.error("必须设置环境变量 TG_BOT_TOKEN");
    process.exit(1);
  }
  const tg = new Telegram(token, POLL_TIMEOUT);
  const client = makeClient();
  await mcpClient.loadServers();
  const sessions = new Map<number, Session>();
  console.log("nami-agent 已启动");
  while (true) {
    let batch;
    try {
      batch = await tg.poll();
    } catch (e) {
      console.log(`[轮询出错] ${(e as Error).message}，5 秒后重试`);
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    for (const [chatId, userId, text] of batch)
      await handleMessage(tg, client, sessions, chatId, userId, text);
    await runDueTasks(tg, client);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
)
  void main();
