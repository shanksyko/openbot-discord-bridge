import {
  CHANNEL_HISTORY_CHARS,
  CHANNEL_HISTORY_ITEM_CHARS,
  CHANNEL_HISTORY_LIMIT,
} from "./paths.js";

function compactText(text) {
  let compact = String(text || "").split(/\s+/).join(" ").trim();
  if (compact.length > CHANNEL_HISTORY_ITEM_CHARS) {
    compact = `${compact.slice(0, CHANNEL_HISTORY_ITEM_CHARS - 1).trim()}…`;
  }
  return compact;
}

export function formatDiscordHistory(messages, { excludeId = null, limit = CHANNEL_HISTORY_LIMIT } = {}) {
  const rows = [];
  for (const message of messages || []) {
    if (!message) continue;
    if (excludeId && String(message.id) === String(excludeId)) continue;
    const text = compactText(message.content || (message.attachments?.size ? "(arquivo anexado)" : ""));
    if (!text) continue;
    const name = String(message.author?.username || message.author?.tag || "alguem").trim() || "alguem";
    rows.push([name, text]);
  }
  return rows.slice(-Math.max(1, Number(limit) || CHANNEL_HISTORY_LIMIT));
}

export async function readDiscordHistory(
  channel,
  { excludeId = null, limit = CHANNEL_HISTORY_LIMIT, maxChars = CHANNEL_HISTORY_CHARS } = {},
) {
  if (!channel?.messages?.fetch) return [];
  try {
    const fetched = await channel.messages.fetch({ limit: Math.min(50, Math.max(limit + 4, 12)) });
    const ordered = [...fetched.values()].sort((a, b) => Number(a.createdTimestamp) - Number(b.createdTimestamp));
    const picked = [];
    let used = 0;
    for (const [name, text] of formatDiscordHistory(ordered, { excludeId, limit: 50 }).reverse()) {
      const extra = name.length + text.length + 4;
      if (picked.length && used + extra > maxChars) break;
      picked.push([name, text]);
      used += extra;
      if (picked.length >= limit) break;
    }
    return picked.reverse();
  } catch {
    return [];
  }
}

export function discordHistoryBlock(history = []) {
  if (!history.length) return "";
  const lines = ["Historico recente deste canal do Discord:"];
  for (const [name, text] of history) lines.push(`- ${name}: ${text}`);
  return `${lines.join("\n")}\n`;
}
