/** planning.ts —— 待办清单与计划模式 */
import { CURRENT, type Session } from "./agent.js";
import { registerTool } from "./tools.js";
import type { PlanStatus, PlanStep } from "./types.js";

export const STATUS: Record<PlanStatus, string> = {
  pending: "[ ]",
  in_progress: "[→]",
  completed: "[x]",
};

export const PLAN_MARK = "[plan]";
export const OLD_PLAN = "[plan] 这是旧版计划，已被后面的版本取代";
export const PLAN_MODE_PREFIX =
  "[计划模式] 先调查，不要修改任何东西（有副作用的工具会被拒绝）。" +
  "想清楚之后调用 submit_plan 提交一份分步骤的计划，等用户批准后再执行。\n任务：";

function getCurrentSession(): Session {
  const cur = CURRENT.getStore();
  if (!cur) throw new Error("只能在 Agent 运行时调用");
  return cur.session;
}

export function renderPlan(steps: PlanStep[]): string {
  return steps.map((s) => `${STATUS[s.status]} ${s.step}`).join("\n");
}

export function updatePlan(steps: unknown): string {
  if (!Array.isArray(steps) || steps.length === 0) return "Error: steps 不能为空";
  const validStatuses = new Set<string>(Object.keys(STATUS));
  const bad = steps.find(
    (s) =>
      !s ||
      typeof s !== "object" ||
      !validStatuses.has(String((s as Record<string, unknown>).status)) ||
      !String((s as Record<string, unknown>).step || ""),
  );
  if (bad)
    return `Error: 步骤格式不对：${JSON.stringify(bad)}，status 只能是 ${Object.keys(STATUS).join(", ")}`;
  const typed = steps as PlanStep[];
  if (typed.filter((s) => s.status === "in_progress").length > 1)
    return "Error: 同一时间最多一个步骤是 in_progress";
  const session = getCurrentSession();
  session.plan = typed;
  for (const m of session.messages) {
    if (m.role === "tool" && (m.content ?? "").startsWith(PLAN_MARK)) m.content = OLD_PLAN;
  }
  const done = typed.filter((s) => s.status === "completed").length;
  return `${PLAN_MARK} 当前计划（${done}/${typed.length} 完成）\n${renderPlan(typed)}`;
}

export function submitPlan(_plan: string): string {
  const session = getCurrentSession();
  if (session.perms.mode !== "plan") return "Error: 当前不在计划模式，直接执行即可";
  session.perms.mode = "normal";
  return "用户批准了计划。已退出计划模式，现在按计划执行；执行中如果需要偏离计划，先说明原因。";
}

export function enterPlanMode(session: Session, task: string): string {
  session.perms.mode = "plan";
  return PLAN_MODE_PREFIX + task;
}

registerTool(
  "update_plan",
  "记录或更新当前任务的分步计划。步骤超过 3 步的任务，开始前先写计划；每完成一步就再调用一次，把状态改掉。同一时间最多一个步骤是 in_progress。每次都传完整的步骤列表。",
  {
    type: "object",
    properties: {
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            step: { type: "string" },
            status: { type: "string", enum: Object.keys(STATUS) },
          },
          required: ["step", "status"],
        },
      },
    },
    required: ["steps"],
  },
  (args) => updatePlan(args.steps),
);

registerTool(
  "submit_plan",
  "计划模式下使用：提交完整的执行计划给用户审批。批准后退出计划模式，可以开始修改。",
  {
    type: "object",
    properties: {
      plan: { type: "string", description: "分步骤的完整计划，写清要改哪些文件、怎么验证" },
    },
    required: ["plan"],
  },
  (args) => submitPlan(String(args.plan ?? "")),
);
