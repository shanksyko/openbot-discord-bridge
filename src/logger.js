import fs from "node:fs";
import path from "node:path";
import { LOG_DIR } from "./paths.js";

const SECRET_RE = [
  /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g,
  /\bBot\s+[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gi,
  /Bearer\s+[A-Za-z0-9._\-+=\/]+/gi,
  /[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g,
  /\b(?:sk|rk)-[A-Za-z0-9]{10,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
  /\b(?:xox[baprs]-)[A-Za-z0-9-]{10,}\b/g,
  /[a-z][a-z0-9+.-]*:\/\/[^\/\s:]+:[^\/\s@]+@/gi,
  /authorization\s*[:=]\s*.+$/gim,
  /(token|password|passwd|secret|senha|pwd|psk|chave|api[_-]?key)\s*[:=]\s*\S+/gi,
];

export function debugEnabled(config) {
  return Boolean(config?.debug) || String(process.env.OPENBOT_DISCORD_DEBUG || "").trim() === "1";
}

export function redact(value) {
  let text = String(value ?? "");
  for (const pattern of SECRET_RE) text = text.replace(pattern, "[redacted]");
  return text;
}

export function createLogger({
  filePath = path.join(LOG_DIR, "bridge.jsonl"),
  getConfig = () => ({}),
  writeConsole = true,
} = {}) {
  function write(level, message, extra = {}) {
    if (level === "debug" && !debugEnabled(getConfig())) return;
    const row = {
      at: Date.now() / 1000,
      level,
      message: redact(message),
    };
    for (const [key, value] of Object.entries(extra || {})) {
      if (value == null) continue;
      row[key] = typeof value === "string" ? redact(value) : value;
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(row)}\n`, "utf8");
    if (writeConsole) {
      const line = `${level}: ${row.message}`;
      if (level === "error") console.error(line);
      else console.log(line);
    }
  }

  return {
    debug: (message, extra) => write("debug", message, extra),
    info: (message, extra) => write("info", message, extra),
    warn: (message, extra) => write("warn", message, extra),
    error: (message, extra) => write("error", message, extra),
  };
}
