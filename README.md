# nami-agent-ts

将 `NamiAgent/lessons/lesson-11` 完整重构为 TypeScript（ESM + 严格类型 + Node.js 原生异步 API）。

## 模块对照

| Python (`lesson-11`) | TypeScript (`src/`) | 职责 |
|---|---|---|
| `agent.py` | `src/agent.ts` | Agent 主循环、会话管理、`AsyncLocalStorage` 运行上下文、CLI 入口 |
| `permissions.py` | `src/permissions.ts` | 工作区边界、符号链接防逃逸、风险分级、计划模式硬拦截 |
| `context.py` | `src/context.ts` | 工具结果截断、旧结果清理、摘要压缩、会话持久化 |
| `tools.py` | `src/tools.ts` | 工具注册表与内置文件 / Shell / 网页工具 |
| `skills.py` | `src/skills.ts` | `AGENTS.md` 与 `skills/*/SKILL.md` 按需加载 |
| `memory.py` | `src/memory.ts` | `MEMORY.md` 长期记忆管理与历史会话关键词检索 |
| `planning.py` | `src/planning.ts` | `update_plan` 待办清单与 `/plan` 只读计划审批模式 |
| `scheduler.py` | `src/scheduler.ts` | 定时任务（`every` / `daily`）、心跳静默与工具预授权 |
| `mcp_client.py` | `src/mcp_client.ts` | 零 SDK 的 stdio JSON-RPC 2.0 MCP 客户端与并发锁 |
| `demo_mcp_server.py` | `src/demo_mcp_server.ts` | 用于本地测试的最小 MCP 服务器（`now` / `word_count`） |
| `subagent.py` | `src/subagent.ts` | 子 Agent 独立上下文派生与 `Promise.all` 并发只读探索 |
| `telegram.py` | `src/telegram.ts` | 基于原生 `fetch` 的 Telegram 长轮询渠道 |
| `bot.ts` | `src/bot.ts` | 常驻 Telegram Bot、白名单、会话确认与定时任务调度 |
| — | `src/types.ts` | 公共类型定义 |

## 使用方式

```bash
# 类型检查
npm run typecheck

# 编译到 dist/
npm run build

# 运行全部测试（Node 原生 node:test）
npm test

# 启动命令行 Agent
API_KEY=your_key BASE_URL=https://api.deepseek.com npm run dev

# 启动 Telegram Bot
API_KEY=your_key TG_BOT_TOKEN=your_token TG_ALLOWED_USERS=123456 npm run bot
```

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `NAMI_SOFT_LIMIT` | 16000 | 提示 token 超过此值时清理旧工具结果 |
| `NAMI_HARD_LIMIT` | 24000 | 提示 token 超过此值时摘要压缩历史 |
| `LLM_MAX_RETRIES` | 3 | 模型请求失败（429 / 5xx / 网络错误）时的重试次数 |
| `LLM_TIMEOUT_MS` | 120000 | 单次模型请求超时（毫秒） |
