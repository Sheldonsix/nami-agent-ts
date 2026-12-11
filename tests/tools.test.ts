import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { MAX_READ_BYTES, readFile } from "../src/tools.js";

const ws = process.env.NAMI_WORKSPACE!;

describe("readFile", () => {
  it("reads normal files", () => {
    fs.writeFileSync(path.join(ws, "n.txt"), "你好 hello");
    assert.equal(readFile("n.txt"), "你好 hello");
  });
  it("rejects binary files", () => {
    fs.writeFileSync(path.join(ws, "b.bin"), Buffer.from([1, 2, 0, 3]));
    assert.ok(readFile("b.bin").includes("二进制"));
  });
  it("limits large files", () => {
    fs.writeFileSync(path.join(ws, "big.txt"), "a".repeat(MAX_READ_BYTES + 10));
    const out = readFile("big.txt");
    assert.ok(out.startsWith("[注意"));
    assert.ok(out.length <= MAX_READ_BYTES + 200);
  });
  it("rejects directories", () => {
    fs.mkdirSync(path.join(ws, "d"), { recursive: true });
    assert.ok(readFile("d").startsWith("[错误] 不是普通文件"));
  });
});
