import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  CHANNEL_HISTORY_CHARS,
  CHANNEL_HISTORY_ITEM_CHARS,
  CHANNEL_HISTORY_LIMIT,
  openbotDbPath,
} from "./paths.js";

function historyText(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || data.superseded) return null;
  const message = data.message || {};
  const text = message.text;
  if (typeof text !== "string" || !text.trim()) return null;
  const author = data.author || {};
  const kind = String(author.kind || "");
  const item = message.itemType;
  if (kind !== "member" && item != null && item !== "final_answer") return null;
  const name = String(author.name || kind || "alguem").trim() || "alguem";
  let compact = text.split(/\s+/).join(" ").trim();
  if (compact.length > CHANNEL_HISTORY_ITEM_CHARS) {
    compact = `${compact.slice(0, CHANNEL_HISTORY_ITEM_CHARS - 1).trim()}…`;
  }
  return [name, compact];
}

export function readChannelHistory(
  channelId,
  { limit = CHANNEL_HISTORY_LIMIT, maxChars = CHANNEL_HISTORY_CHARS, dbPath = openbotDbPath() } = {},
) {
  if (!channelId || !fs.existsSync(dbPath)) return [];
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT message_json FROM projection_channel_messages WHERE channel_id=? ORDER BY sequence DESC LIMIT 80",
      )
      .all(channelId);
    const picked = [];
    let used = 0;
    for (const row of rows) {
      const parsed = historyText(String(row.message_json));
      if (!parsed) continue;
      const [name, text] = parsed;
      const extra = name.length + text.length + 4;
      if (picked.length && used + extra > maxChars) break;
      picked.push([name, text]);
      used += extra;
      if (picked.length >= limit) break;
    }
    return picked.reverse();
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

export function channelContextBlock(link, history = []) {
  if (!link) return "";
  const lines = [
    `Este canal do Discord (#${link.discord}) esta vinculado ao canal OpenBot "${link.openbotName}".`,
    "Use o contexto desse projeto. Nao diga que o canal nao existe.",
    "Nao encaminhe o pedido para o canal OpenBot: a resposta precisa voltar agora para o Discord.",
  ];
  if (history.length) {
    lines.push("Historico recente do canal OpenBot:");
    for (const [name, text] of history) lines.push(`- ${name}: ${text}`);
  } else {
    lines.push("Nao achei historico recente desse canal OpenBot. Responda com o que souber do projeto.");
  }
  return `${lines.join("\n")}\n`;
}
