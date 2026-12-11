/** mcp_client.ts —— 最小的 MCP 客户端（stdio 传输，不依赖 SDK） */
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { getStateDir } from "./context.js";
import { Risk, TOOL_RISK } from "./permissions.js";
import { TOOLS } from "./tools.js";
import type { LogFn } from "./types.js";

export const PROTOCOL_VERSION = "2025-11-25";
export const TIMEOUT_MS = 30_000;
export function getConfigFile(): string {
  return path.join(getStateDir(), "mcp.json");
}

export class MCPError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MCPError";
  }
}

export interface MCPToolSpec {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}
interface JsonRpcResponse {
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export class MCPServer {
  name: string;
  private proc: ChildProcessByStdio<Writable, Readable, null>;
  private nextId = 0;
  private lineQueue: string[] = [];
  private waiters: Array<{ resolve: (line: string) => void; reject: (err: Error) => void }> = [];
  private closed = false;
  private spawnError: Error | null = null;
  private mutex: Promise<void> = Promise.resolve();

  constructor(name: string, command: string, args: string[] = [], env?: Record<string, string>) {
    this.name = name;
    this.proc = spawn(command, args, {
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, ...(env ?? {}) },
    });
    this.proc.on("error", (err) => {
      this.spawnError = new MCPError(`MCP 服务器 ${this.name} 启动失败：${err.message}`);
      this.closed = true;
      this.rejectAllWaiters(this.spawnError);
    });
    this.proc.on("exit", () => {
      this.closed = true;
      this.rejectAllWaiters(
        this.spawnError ?? new MCPError(`MCP 服务器 ${this.name} 没有响应或已退出`),
      );
    });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on("line", (line) => {
      const waiter = this.waiters.shift();
      if (waiter) waiter.resolve(line);
      else this.lineQueue.push(line);
    });
    rl.on("close", () => {
      this.closed = true;
      this.rejectAllWaiters(
        this.spawnError ?? new MCPError(`MCP 服务器 ${this.name} 没有响应或已退出`),
      );
    });
  }

  private rejectAllWaiters(err: Error): void {
    while (this.waiters.length > 0) this.waiters.shift()?.reject(err);
  }
  private send(msg: Record<string, unknown>): void {
    if (this.spawnError) throw this.spawnError;
    this.proc.stdin.write(JSON.stringify(msg) + "\n", "utf8");
  }

  private readLine(): Promise<string> {
    if (this.lineQueue.length > 0) return Promise.resolve(this.lineQueue.shift()!);
    if (this.closed)
      return Promise.reject(
        this.spawnError ?? new MCPError(`MCP 服务器 ${this.name} 没有响应或已退出`),
      );
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(entry);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new MCPError(`MCP 服务器 ${this.name} 没有响应或已退出`));
      }, TIMEOUT_MS);
      const entry = {
        resolve: (line: string) => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.waiters.push(entry);
    });
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutex.then(fn, fn);
    this.mutex = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  request<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    return this.withLock(async () => {
      this.nextId += 1;
      const rid = this.nextId;
      this.send({ jsonrpc: "2.0", id: rid, method, params });
      while (true) {
        const line = await this.readLine();
        const msg = JSON.parse(line) as JsonRpcResponse;
        if (msg.id !== rid) continue;
        if (msg.error) throw new MCPError(`${msg.error.code}: ${msg.error.message}`);
        return msg.result as T;
      }
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): Promise<void> {
    return this.withLock(async () => {
      this.send({ jsonrpc: "2.0", method, params });
    });
  }

  async initialize(): Promise<Record<string, unknown>> {
    const info = await this.request<Record<string, unknown>>("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "nami-agent", version: "0.8" },
    });
    await this.notify("notifications/initialized");
    return info;
  }

  async listTools(): Promise<MCPToolSpec[]> {
    const tools: MCPToolSpec[] = [];
    let cursor: string | undefined;
    while (true) {
      const result = await this.request<{ tools?: MCPToolSpec[]; nextCursor?: string }>(
        "tools/list",
        cursor ? { cursor } : {},
      );
      if (result.tools) tools.push(...result.tools);
      cursor = result.nextCursor;
      if (!cursor) return tools;
    }
  }

  async callTool(tool: string, argumentsObj: Record<string, unknown>): Promise<string> {
    const result = await this.request<{
      content?: Array<{ type?: string; text?: string }>;
      isError?: boolean;
    }>("tools/call", { name: tool, arguments: argumentsObj });
    const parts: string[] = [];
    for (const block of result.content ?? []) {
      if (block.type === "text") parts.push(block.text ?? "");
      else parts.push(`[${block.type ?? "unknown"} 内容，已省略]`);
    }
    const text = parts.join("\n") || "(空结果)";
    return result.isError ? `Error: ${text}` : text;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try {
      this.proc.stdin.end();
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          this.proc.kill();
          resolve();
        }, 3000);
        this.proc.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
    } catch {
      this.proc.kill();
    }
  }
}

export const SERVERS: Record<string, MCPServer> = {};

export async function registerServer(
  server: MCPServer,
  safe: Iterable<string> = [],
): Promise<void> {
  const safeSet = new Set(safe);
  for (const t of await server.listTools()) {
    const full = `mcp__${server.name}__${t.name}`;
    const desc = (t.description ?? "").slice(0, 1000);
    TOOLS[full] = {
      schema: {
        type: "function",
        function: {
          name: full,
          description: `[MCP:${server.name}] ${desc}`,
          parameters: t.inputSchema ?? { type: "object", properties: {} },
        },
      },
      func: (args) => server.callTool(t.name, args),
    };
    if (safeSet.has(t.name)) TOOL_RISK[full] = Risk.SAFE;
  }
  SERVERS[server.name] = server;
}

interface MCPConfig {
  servers?: Record<
    string,
    { command: string; args?: string[]; env?: Record<string, string>; safe_tools?: string[] }
  >;
}

export async function loadServers(configFile?: string, log: LogFn = console.log): Promise<void> {
  const file = configFile ?? getConfigFile();
  if (!fs.existsSync(file)) return;
  const config = JSON.parse(fs.readFileSync(file, "utf8")) as MCPConfig;
  for (const [name, spec] of Object.entries(config.servers ?? {})) {
    try {
      const s = new MCPServer(name, spec.command, spec.args ?? [], spec.env);
      await s.initialize();
      await registerServer(s, spec.safe_tools ?? []);
      const count = Object.keys(TOOLS).filter((k) => k.startsWith(`mcp__${name}__`)).length;
      log(`[MCP] ${name}：已接入 ${count} 个工具`);
    } catch (e) {
      log(`[MCP] ${name} 启动失败：${(e as Error).message}`);
    }
  }
}

export async function closeAll(): Promise<void> {
  await Promise.all(Object.values(SERVERS).map((s) => s.close()));
  for (const k of Object.keys(SERVERS)) delete SERVERS[k];
}
