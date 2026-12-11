/** tools.ts —— 工具注册表与内置文件/Shell/网页工具 */
import { exec } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getWorkspace, resolveInWorkspace } from "./permissions.js";
import type { ToolSchema } from "./types.js";

export const MAX_OUTPUT = 8000;
export const MAX_READ_BYTES = 256 * 1024;
export type ToolHandler = (args: Record<string, unknown>) => string | Promise<string>;
export interface RegisteredTool {
  schema: ToolSchema;
  func: ToolHandler;
}
export const TOOLS: Record<string, RegisteredTool> = {};

export function registerTool(
  name: string,
  description: string,
  parameters: Record<string, unknown>,
  func: ToolHandler,
): void {
  TOOLS[name] = { schema: { type: "function", function: { name, description, parameters } }, func };
}

export function getSchemas(): ToolSchema[] {
  return Object.values(TOOLS).map((t) => t.schema);
}

function stringParams(props: Record<string, string>): Record<string, unknown> {
  const properties: Record<string, { type: string; description: string }> = {};
  for (const [k, v] of Object.entries(props)) properties[k] = { type: "string", description: v };
  return { type: "object", properties, required: Object.keys(props) };
}

export function listDir(dirPath = "."): string {
  const p = resolveInWorkspace(dirPath);
  if (p === null) return "[错误] 路径在工作区之外";
  const entries = fs.readdirSync(p, { withFileTypes: true });
  const names = entries.map((e) => e.name + (e.isDirectory() ? "/" : "")).sort();
  return names.join("\n") || "(空目录)";
}

export function readFile(filePath: string): string {
  const p = resolveInWorkspace(filePath);
  if (p === null) return "[错误] 路径在工作区之外";
  const st = fs.statSync(p);
  if (!st.isFile()) return `[错误] 不是普通文件：${filePath}`;
  const n = Math.min(st.size, MAX_READ_BYTES);
  const buf = Buffer.allocUnsafe(n);
  let totalRead = 0;
  const fd = fs.openSync(p, "r");
  try {
    while (totalRead < n) {
      const read = fs.readSync(fd, buf, totalRead, n - totalRead, totalRead);
      if (read === 0) break;
      totalRead += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  const actual = buf.subarray(0, totalRead);
  if (actual.subarray(0, 8192).includes(0)) {
    return `[错误] ${filePath} 看起来是二进制文件（${st.size} 字节），不读取`;
  }
  const text = actual.toString("utf8");
  if (st.size > MAX_READ_BYTES) {
    return `[注意：文件共 ${st.size} 字节，只读取了前 ${MAX_READ_BYTES} 字节]\n${text}`;
  }
  return text;
}

export function writeFile(filePath: string, content: string): string {
  const p = resolveInWorkspace(filePath);
  if (p === null) return "[错误] 路径在工作区之外";
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, "utf8");
  const rel = path.relative(getWorkspace(), p);
  return `已写入 ${rel}（${content.length} 字符）`;
}

export function runShell(command: string, timeoutSec = 30): Promise<string> {
  return new Promise((resolve) => {
    exec(
      command,
      { cwd: getWorkspace(), timeout: timeoutSec * 1000, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && (error as NodeJS.ErrnoException & { killed?: boolean }).killed) {
          resolve(`[超时] 命令执行超过 ${timeoutSec} 秒，已终止。`);
          return;
        }
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve(`[exit ${code}]\n${stdout}${stderr}`);
      },
    );
  });
}

export async function fetchUrl(url: string): Promise<string> {
  const resp = await fetch(url, {
    headers: { "User-Agent": "nami-agent" },
    signal: AbortSignal.timeout(15_000),
  });
  return await resp.text();
}

registerTool(
  "list_dir",
  "列出工作区内某个目录下的文件和子目录。",
  stringParams({ path: "目录路径，工作区根目录写 ." }),
  (args) => listDir(String(args.path ?? ".")),
);
registerTool("read_file", "读取一个文本文件的内容。", stringParams({ path: "文件路径" }), (args) =>
  readFile(String(args.path ?? "")),
);
registerTool(
  "write_file",
  "把内容写入文件，已存在则覆盖。",
  stringParams({ path: "文件路径", content: "完整内容" }),
  (args) => writeFile(String(args.path ?? ""), String(args.content ?? "")),
);
registerTool(
  "run_shell",
  "在工作区执行一条 shell 命令。",
  stringParams({ command: "要执行的命令" }),
  (args) => runShell(String(args.command ?? "")),
);
registerTool(
  "fetch_url",
  "抓取网页文本，url 以 http/https 开头。",
  stringParams({ url: "完整的 URL" }),
  (args) => fetchUrl(String(args.url ?? "")),
);

export async function execute(name: string, args: Record<string, unknown>): Promise<string> {
  const entry = TOOLS[name];
  if (!entry) return `Error: 不存在工具 '${name}'，可用工具：${Object.keys(TOOLS).join(", ")}`;
  let result: string;
  try {
    result = String(await entry.func(args));
  } catch (e) {
    const err = e as Error;
    return `Error: ${err.name || "Error"}: ${err.message || String(e)}`;
  }
  if (result.length > MAX_OUTPUT)
    result = result.slice(0, MAX_OUTPUT) + `\n...（已截断，共 ${result.length} 字符）`;
  return result;
}
