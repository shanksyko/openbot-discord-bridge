import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { redact } from "./logger.js";
import { openbotDbPath } from "./paths.js";

const THOUGHT_LIMIT = 4;
const THOUGHT_CHARS = 220;
const STATUS_CHARS = 1800;

export function showThoughtsEnabled(config) {
  return config?.showThoughts !== false;
}

export function readTurnThoughts(
  turnId,
  { limit = THOUGHT_LIMIT, maxChars = THOUGHT_CHARS, dbPath = openbotDbPath() } = {},
) {
  if (!turnId || !fs.existsSync(dbPath)) return [];
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT message_json FROM projection_thread_messages WHERE turn_id=? AND item_type='commentary' ORDER BY ordinal DESC LIMIT 20",
      )
      .all(String(turnId));
    const thoughts = [];
    for (const row of rows) {
      let data;
      try {
        data = JSON.parse(String(row.message_json));
      } catch {
        continue;
      }
      let text = redact(String(data.text || "").split(/\s+/).join(" ").trim());
      if (!text) continue;
      if (text.length > maxChars) text = `${text.slice(0, maxChars - 1).trim()}…`;
      thoughts.push(text);
      if (thoughts.length >= limit) break;
    }
    return thoughts.reverse();
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

export function formatThoughtStatus(botName, thoughts, headline = "") {
  const title = headline || `${botName} está pensando…`;
  if (!thoughts?.length) return title;
  const lines = [title, ...thoughts.map((item) => `• ${item}`)];
  let text = lines.join("\n");
  if (text.length > STATUS_CHARS) text = `${text.slice(0, STATUS_CHARS - 1).trim()}…`;
  return text;
}
