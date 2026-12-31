import fs from "node:fs";
import path from "node:path";
import { INBOX_DIR, openbotHomeDir } from "./paths.js";

const FILE_LINE_RE = /^(?:ARQUIVO|FILE)\s*:\s*(.+)$/gim;
const WIN_PATH_RE = /[A-Za-z]:\\[^\s"'<>|*?]+/g;
const MAX_FILES = 8;
const MAX_BYTES = 8 * 1024 * 1024;
// Configuração, tokens, banco do OpenBot e estado da ponte nunca saem como anexo.
const BLOCKED_NAMES = new Set([
  "bots.json",
  "bots.previous.json",
  ".env",
  "token",
  "openbot.db",
  "openbot.db-wal",
  "openbot.db-shm",
  "handled.json",
  "requests.jsonl",
  "bridge-status.json",
  "bridge.lock",
  "channel-sync.json",
  "channel-sync-preview.json",
  "message-sync.json",
  "message-sync-preview.json",
]);
const BLOCKED_EXT = new Set([".token", ".env"]);
const BLOCKED_DIRS = ["tokens", ".vault", "automation"];

function normalizeCandidate(raw) {
  return String(raw || "")
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/[),.;]+$/g, "");
}

export function isSafeOutboundFile(filePath, roots = []) {
  const resolved = path.resolve(String(filePath || ""));
  if (!resolved || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return false;
  const base = path.basename(resolved).toLowerCase();
  if (BLOCKED_NAMES.has(base) || base.endsWith(".token")) return false;
  if (BLOCKED_EXT.has(path.extname(base))) return false;
  const lowered = resolved.toLowerCase();
  if (BLOCKED_DIRS.some((dir) => lowered.includes(`${path.sep}${dir}${path.sep}`))) return false;
  const size = fs.statSync(resolved).size;
  if (size <= 0 || size > MAX_BYTES) return false;
  if (!roots.length) return true;
  return roots.some((root) => {
    const allowed = path.resolve(root);
    return resolved === allowed || resolved.startsWith(allowed + path.sep);
  });
}

export function extractOutboundFiles(answer, { roots = [] } = {}) {
  const text = String(answer || "");
  const found = [];
  const seen = new Set();
  const consider = (raw) => {
    const candidate = normalizeCandidate(raw);
    if (!candidate || seen.has(candidate.toLowerCase())) return;
    if (!isSafeOutboundFile(candidate, roots)) return;
    seen.add(candidate.toLowerCase());
    found.push(path.resolve(candidate));
  };
  for (const match of text.matchAll(FILE_LINE_RE)) consider(match[1]);
  for (const match of text.matchAll(WIN_PATH_RE)) consider(match[0]);
  return found.slice(0, MAX_FILES);
}

export function stripFileMarkers(answer) {
  return String(answer || "")
    .replace(FILE_LINE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function outboundRoots({ dataDir, sharedDir, workspaceDir } = {}) {
  return [dataDir, sharedDir, workspaceDir].filter(Boolean);
}

// Pastas de onde um agente pode mandar arquivo para o Discord: anexos recebidos e as pastas Shared/Agents do OpenBot.
export function defaultOutboundRoots({ home = openbotHomeDir(), inboxDir = INBOX_DIR } = {}) {
  return outboundRoots({
    dataDir: inboxDir,
    sharedDir: path.join(home, "Shared"),
    workspaceDir: path.join(home, "Agents"),
  });
}
