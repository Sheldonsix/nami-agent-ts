/** demo_mcp_server.ts —— 只用 Node 标准库写的最小 MCP 服务器，用于测试客户端 */
import readline from "node:readline";
import { formatLocalIso } from "./scheduler.js";

const DEMO_TOOLS = [
  {
    name: "now",
    description: "返回当前的本地时间。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "word_count",
    description: "统计一段文字的字符数和行数。",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
];

function callTool(name: string, args: Record<string, unknown>): [string, boolean] {
  if (name === "now") return [formatLocalIso(new Date()), false];
  if (name === "word_count") {
    const text = String(args.text ?? "");
    const lines = text ? text.split(/\r?\n/).length : 1;
    return [`${text.length} 个字符，${lines} 行`, false];
  }
  return [`没有工具 ${name}`, true];
}

function handle(msg: { method?: string; params?: Record<string, unknown> }): unknown {
  const method = msg.method;
  const params = msg.params ?? {};
  if (method === "initialize") {
    return {
      protocolVersion: params.protocolVersion ?? "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "demo", version: "1.0" },
    };
  }
  if (method === "tools/list") return { tools: DEMO_TOOLS };
  if (method === "tools/call") {
    const [text, isError] = callTool(
      String(params.name ?? ""),
      (params.arguments as Record<string, unknown>) ?? {},
    );
    return { content: [{ type: "text", text }], isError };
  }
  throw new Error(`UNKNOWN_METHOD:${method}`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line) as {
    id?: number;
    method?: string;
    params?: Record<string, unknown>;
  };
  if (msg.id === undefined) return;
  let reply: Record<string, unknown>;
  try {
    reply = { jsonrpc: "2.0", id: msg.id, result: handle(msg) };
  } catch {
    reply = {
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32601, message: `未知方法 ${msg.method}` },
    };
  }
  process.stdout.write(JSON.stringify(reply) + "\n");
  process.stderr.write(`[demo] 处理了 ${msg.method}\n`);
});
