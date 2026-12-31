import fs from "node:fs";
import path from "node:path";
import { HANDLED_LIMIT, HANDLED_PATH, LOCK_PATH, REQUEST_LOG_PATH } from "./paths.js";

export function handledToken(botName, messageId) {
  return `${botName}:${messageId}`;
}

export function loadHandled(filePath = HANDLED_PATH) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(data)) return [];
    return data.map(String).filter((item) => item.trim());
  } catch {
    return [];
  }
}

export function saveHandled(items, filePath = HANDLED_PATH) {
  const trimmed = items.slice(-HANDLED_LIMIT);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(trimmed), "utf8");
  fs.renameSync(tmp, filePath);
  return trimmed;
}

export function readActivityEvents(filePath = REQUEST_LOG_PATH, limit = 50) {
  if (!fs.existsSync(filePath)) return [];
  const events = [];
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      events.push({
        event: row.event ?? null,
        at: row.at ?? null,
        channel: row.channel ?? null,
        agent: row.agent ?? null,
        status: row.status ?? null,
        elapsed_sec: row.elapsed_sec ?? null,
        error: row.error ?? null,
      });
    } catch {
      // skip malformed log lines
    }
  }
  return events.slice(-Math.max(1, Number(limit) || 50));
}

export function logRequest(event, filePath = REQUEST_LOG_PATH) {
  const allowed = [
    "event",
    "at",
    "discord_message_id",
    "channel_id",
    "channel",
    "agent",
    "delivery_id",
    "status",
    "elapsed_sec",
    "error",
  ];
  const safe = {};
  for (const key of allowed) {
    if (event[key] != null) safe[key] = event[key];
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(safe)}\n`, "utf8");
}

export function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Windows can deny signaling a live process in the service's noninteractive session.
    return error.code === "EPERM";
  }
}

export async function acquireInstanceLockRetry(lockPath = LOCK_PATH, attempts = 20, waitMs = 500) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      acquireInstanceLock(lockPath);
      return;
    } catch (error) {
      lastError = error;
      if (!String(error.message || "").includes("Ja existe uma copia")) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  throw lastError;
}

export function acquireInstanceLock(lockPath = LOCK_PATH) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  if (fs.existsSync(lockPath)) {
    const current = Number(fs.readFileSync(lockPath, "utf8").trim());
    if (pidAlive(current) && current !== process.pid) {
      throw new Error("Ja existe uma copia do script dos bots rodando.");
    }
  }
  fs.writeFileSync(lockPath, String(process.pid), "utf8");
  const release = () => {
    try {
      if (fs.existsSync(lockPath) && fs.readFileSync(lockPath, "utf8").trim() === String(process.pid)) {
        fs.rmSync(lockPath, { force: true });
      }
    } catch {
      // lock cleanup is best-effort
    }
  };
  process.on("exit", release);
  process.on("SIGINT", () => {
    release();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    release();
    process.exit(0);
  });
}

export function safeFilename(name) {
  const cleaned = String(name || "")
    .replace(/[^\w.\-]+/gu, "_")
    .replace(/^[._]+|[._]+$/g, "");
  return cleaned || "arquivo";
}

export function splitDiscord(text, limit = 2000) {
  let rest = String(text || "").trim() || "(sem resposta)";
  if (rest.length <= limit) return [rest];
  const chunks = [];
  while (rest) {
    if (rest.length <= limit) {
      chunks.push(rest);
      break;
    }
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit / 2) cut = limit;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return chunks;
}
