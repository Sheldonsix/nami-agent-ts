/** subagent.ts —— 子 Agent（独立上下文与并发探索） */
import { CURRENT, Session, run, type RunContext } from "./agent.js";
import { Risk, TOOL_RISK } from "./permissions.js";
import { TOOLS, registerTool } from "./tools.js";
import type { LLMClient, LogFn } from "./types.js";

export const MAX_DEPTH = 1;
export const SUB_MAX_STEPS = 15;
export const MAX_PARALLEL = 3;
export const RESULT_LIMIT = 3000;
export const NEVER_FOR_SUB = new Set<string>([
  "delegate",
  "delegate_parallel",
  "schedule_task",
  "cancel_task",
  "list_tasks",
  "submit_plan",
  "remember",
]);

export const SUB_SYSTEM =
  "你是一个子 Agent，被主 Agent 派来完成一件具体的事。" +
  "你看不到主 Agent 和用户之前的对话，只能根据下面的任务说明行动。" +
  "完成后用简洁的文字汇报结论，写清楚依据（读了哪些文件、看到了什么），" +
  "不要贴大段原文。做不到就直接说明原因。";

export type SubagentKind = "explore" | "worker";

export function toolset(kind: SubagentKind): Set<string> {
  const names = Object.keys(TOOLS).filter((n) => !NEVER_FOR_SUB.has(n));
  if (kind === "explore") return new Set(names.filter((n) => TOOL_RISK[n] === Risk.SAFE));
  return new Set(names);
}

async function spawnSub(
  task: string,
  kind: SubagentKind,
  parent: Session,
  client: LLMClient,
  model: string,
  log: LogFn,
  idx?: number,
): Promise<string> {
  const tag = `子Agent${idx === undefined ? "" : idx}`;
  const sub = new Session(`${parent.name}/${tag}`, {
    ask: parent.perms.ask,
    persist: false,
    tools: toolset(kind),
    system: SUB_SYSTEM,
    depth: parent.depth + 1,
  });
  sub.perms.mode = parent.perms.mode;
  let result: string;
  try {
    result = await run(sub, task, client, {
      model,
      log: (m) => log(`  [${tag}] ${m}`),
      maxSteps: SUB_MAX_STEPS,
    });
  } catch (e) {
    const err = e as Error;
    return `[${tag} 出错] ${err.name || "Error"}: ${err.message || String(e)}`;
  }
  if (result.length > RESULT_LIMIT)
    result = result.slice(0, RESULT_LIMIT) + "\n...（子 Agent 的结论过长，已截断）";
  return `[${tag} 的结论]\n${result}`;
}

function getCurrentRun(): RunContext {
  const cur = CURRENT.getStore();
  if (!cur) throw new Error("只能在 Agent 运行时调用");
  if (cur.session.depth >= MAX_DEPTH) throw new Error("子 Agent 不能再派生子 Agent");
  return cur;
}

export async function delegate(task: string, kind: SubagentKind = "explore"): Promise<string> {
  let cur: RunContext;
  try {
    cur = getCurrentRun();
  } catch (e) {
    return `Error: ${(e as Error).message}`;
  }
  return spawnSub(task, kind, cur.session, cur.client, cur.model, cur.log);
}

export async function delegateParallel(tasks: string[]): Promise<string> {
  let cur: RunContext;
  try {
    cur = getCurrentRun();
  } catch (e) {
    return `Error: ${(e as Error).message}`;
  }
  if (!Array.isArray(tasks) || tasks.length === 0) return "Error: tasks 不能为空";
  if (tasks.length > MAX_PARALLEL)
    return `Error: 一次最多 ${MAX_PARALLEL} 个子 Agent，你给了 ${tasks.length} 个`;
  const results = await Promise.all(
    tasks.map((t, i) => spawnSub(t, "explore", cur.session, cur.client, cur.model, cur.log, i + 1)),
  );
  return results.join("\n\n");
}

registerTool(
  "delegate",
  "把一件边界清楚的子任务交给一个子 Agent。它有独立的上下文，看不到当前对话，所以 task 里要写清目标、范围和希望交回的格式。kind=explore 只能读（查资料、读代码、找文件），kind=worker 还能写文件和执行命令，每个有副作用的操作照样需要用户确认。适合：要读很多内容但只需要结论的任务。",
  {
    type: "object",
    properties: {
      task: { type: "string", description: "完整的任务说明" },
      kind: { type: "string", enum: ["explore", "worker"] },
    },
    required: ["task"],
  },
  (args) => delegate(String(args.task ?? ""), (args.kind as SubagentKind) || "explore"),
);
registerTool(
  "delegate_parallel",
  `同时派出多个只读子 Agent（最多 ${MAX_PARALLEL} 个），各自完成一件互不依赖的调查，返回所有结论。tasks 是任务说明的列表。只能读，不能写。`,
  {
    type: "object",
    properties: { tasks: { type: "array", items: { type: "string" } } },
    required: ["tasks"],
  },
  (args) => delegateParallel(args.tasks as string[]),
);
