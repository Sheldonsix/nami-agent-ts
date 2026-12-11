/** scheduler.ts —— 定时任务与心跳 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getStateDir } from "./context.js";
import { registerTool } from "./tools.js";
import type { AskFn, ScheduledTask, TaskKind } from "./types.js";

export function getTasksFile(): string {
  return path.join(getStateDir(), "tasks.json");
}
export const MIN_INTERVAL_MS = 5 * 60 * 1000;
export const MAX_TASKS = 20;
export const PREAUTHORIZABLE = new Set<string>(["fetch_url", "write_file"]);
export const HEARTBEAT_OK = "HEARTBEAT_OK";
export const CURRENT_CHAT: { chatId: number | null } = { chatId: null };

export function formatLocalIso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function nextRun(spec: string, after: Date): Date {
  const s = spec.trim().toLowerCase();
  const mEvery = /^every\s+(\d+)\s*([mh])$/.exec(s);
  if (mEvery) {
    const n = Number(mEvery[1]);
    const deltaMs = mEvery[2] === "m" ? n * 60 * 1000 : n * 60 * 60 * 1000;
    if (deltaMs < MIN_INTERVAL_MS) throw new Error(`间隔不能小于 ${MIN_INTERVAL_MS / 60000} 分钟`);
    return new Date(after.getTime() + deltaMs);
  }
  const mDaily = /^daily\s+(\d{1,2}):(\d{2})$/.exec(s);
  if (mDaily) {
    const h = Number(mDaily[1]);
    const mi = Number(mDaily[2]);
    if (h > 23 || mi > 59) throw new Error("时间不合法");
    const t = new Date(after.getTime());
    t.setHours(h, mi, 0, 0);
    if (t.getTime() > after.getTime()) return t;
    t.setDate(t.getDate() + 1);
    return t;
  }
  throw new Error(`看不懂的时间规则：'${spec}'，支持 every 30m / every 2h / daily 09:00`);
}

export class Scheduler {
  filePath: string;
  now: () => Date;
  tasks: ScheduledTask[];

  constructor(filePath?: string, now: () => Date = () => new Date()) {
    this.filePath = filePath ?? getTasksFile();
    this.now = now;
    this.tasks = fs.existsSync(this.filePath)
      ? (JSON.parse(fs.readFileSync(this.filePath, "utf8")) as ScheduledTask[])
      : [];
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.tasks, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  add(
    spec: string,
    prompt: string,
    chatId: number,
    allow: Iterable<string> = [],
    kind: TaskKind = "task",
  ): ScheduledTask {
    if (this.tasks.length >= MAX_TASKS) throw new Error(`最多 ${MAX_TASKS} 个任务`);
    const allowArr = Array.from(new Set(allow));
    const bad = allowArr.filter((a) => !PREAUTHORIZABLE.has(a)).sort();
    if (bad.length > 0) throw new Error(`这些工具不能预授权：${bad.join(", ")}`);
    const task: ScheduledTask = {
      id: crypto.randomUUID().replace(/-/g, "").slice(0, 6),
      spec,
      prompt,
      chat_id: chatId,
      allow: allowArr.sort(),
      kind,
      next_run: formatLocalIso(nextRun(spec, this.now())),
    };
    this.tasks.push(task);
    this.save();
    return task;
  }

  remove(taskId: string, chatId: number | null = null): boolean {
    const before = this.tasks.length;
    this.tasks = this.tasks.filter(
      (t) => !(t.id === taskId && (chatId === null || t.chat_id === chatId)),
    );
    this.save();
    return this.tasks.length < before;
  }

  due(): ScheduledTask[] {
    const now = this.now().getTime();
    return this.tasks.filter((t) => new Date(t.next_run).getTime() <= now);
  }

  markStarted(task: ScheduledTask): void {
    task.next_run = formatLocalIso(nextRun(task.spec, this.now()));
    this.save();
  }
}

let schedInstance: Scheduler | null = null;
export function getScheduler(): Scheduler {
  if (schedInstance === null) schedInstance = new Scheduler();
  return schedInstance;
}
export function setScheduler(s: Scheduler | null): void {
  schedInstance = s;
}

export function makeTaskAsk(task: Pick<ScheduledTask, "allow">): AskFn {
  const allowed = new Set(task.allow ?? []);
  return (name: string) =>
    allowed.has(name) ? ["y", ""] : ["n", "这是无人值守的定时任务，该操作没有被预授权"];
}

export const HEARTBEAT_PROMPT = `这是一次例行检查。按下面的要求检查；如果没有任何需要告诉用户的内容，只回复 ${HEARTBEAT_OK}，不要回复其他任何文字。\n要求：`;
export function taskInput(task: ScheduledTask): string {
  const head = `[定时任务 ${task.id}，无人值守，需要确认的操作会被拒绝]\n`;
  return task.kind === "heartbeat" ? head + HEARTBEAT_PROMPT + task.prompt : head + task.prompt;
}

export function formatTasks(tasks: ScheduledTask[]): string {
  if (tasks.length === 0) return "当前没有定时任务。";
  return tasks
    .map(
      (t) =>
        `${t.id}  ${t.spec}  下次 ${t.next_run}  ${t.kind === "heartbeat" ? "[心跳] " : ""}${t.prompt.slice(0, 40)}${t.allow.length > 0 ? `  预授权：${t.allow.join(",")}` : ""}`,
    )
    .join("\n");
}

export function scheduleTask(
  spec: string,
  prompt: string,
  kind: TaskKind = "task",
  allow = "",
): string {
  if (CURRENT_CHAT.chatId === null) return "Error: 只能在消息渠道里创建定时任务";
  const allowSet = new Set(
    allow
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean),
  );
  try {
    const t = getScheduler().add(spec, prompt, CURRENT_CHAT.chatId, allowSet, kind);
    return `已创建任务 ${t.id}，下次执行：${t.next_run}`;
  } catch (e) {
    return `Error: ${(e as Error).message}`;
  }
}

export function listTasks(): string {
  return formatTasks(getScheduler().tasks.filter((t) => t.chat_id === CURRENT_CHAT.chatId));
}

export function cancelTask(taskId: string): string {
  const ok = getScheduler().remove(taskId, CURRENT_CHAT.chatId);
  return ok ? `已取消 ${taskId}` : `Error: 没有找到任务 ${taskId}`;
}

registerTool(
  "schedule_task",
  "创建一个定时任务，到时间后 Agent 会在无人值守的情况下执行 prompt，并把结果发给用户。spec 写法：every 30m / every 2h / daily 09:00。kind=heartbeat 表示例行检查，没有需要汇报的内容时不打扰用户。allow 是逗号分隔的预授权工具，只能从 fetch_url、write_file 中选，可以为空。",
  {
    type: "object",
    properties: {
      spec: { type: "string" },
      prompt: { type: "string" },
      kind: { type: "string", enum: ["task", "heartbeat"] },
      allow: { type: "string" },
    },
    required: ["spec", "prompt"],
  },
  (args) =>
    scheduleTask(
      String(args.spec ?? ""),
      String(args.prompt ?? ""),
      (args.kind as TaskKind) || "task",
      args.allow !== undefined ? String(args.allow) : "",
    ),
);
registerTool("list_tasks", "列出当前聊天的所有定时任务。", { type: "object", properties: {} }, () =>
  listTasks(),
);
registerTool(
  "cancel_task",
  "取消一个定时任务。",
  { type: "object", properties: { task_id: { type: "string" } }, required: ["task_id"] },
  (args) => cancelTask(String(args.task_id ?? "")),
);
