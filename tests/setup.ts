import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (!process.env.NAMI_WORKSPACE) {
  process.env.NAMI_WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "nami-ws-"));
}
if (!process.env.NAMI_STATE_DIR) {
  process.env.NAMI_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "nami-state-"));
}
process.env.API_KEY = process.env.API_KEY || "test";
