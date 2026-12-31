import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import { ROOT } from "./paths.js";

const runFile = promisify(execFile);
const WINDOWS_GIT = "C:\\Program Files\\Git\\cmd\\git.exe";

// GIT_PATH aponta um git específico; sem ele, tenta o Git for Windows e depois o PATH.
export function gitExecutable({ env = process.env, exists = fs.existsSync, platform = process.platform } = {}) {
  const explicit = String(env.GIT_PATH || "").trim();
  if (explicit) return explicit;
  if (platform === "win32" && exists(WINDOWS_GIT)) return WINDOWS_GIT;
  return "git";
}

async function git(args) {
  const { stdout } = await runFile(gitExecutable(), ["-C", ROOT, ...args], {
    windowsHide: true,
    timeout: 15000,
  });
  return String(stdout || "").trim();
}

export async function localGitSummary() {
  try {
    const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
    const status = await git(["status", "-sb"]);
    let last = "ainda sem commit";
    try {
      last = await git(["log", "-1", "--pretty=%h %s"]);
    } catch {
      last = "ainda sem commit";
    }
    return [`Repositorio local da ponte`, `Ramo: ${branch || "master"}`, `Ultimo commit: ${last}`, status || "limpo"].join("\n");
  } catch (err) {
    return `Nao consegui ler o Git local: ${err.message}`;
  }
}
