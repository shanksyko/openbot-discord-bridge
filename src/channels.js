import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { openbotDbPath } from "./paths.js";
import { normalizeChannelName } from "./routing.js";

export function sanitizeChannelName(name) {
  return String(name || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .split(/\s+/)
    .join(" ")
    .trim()
    .slice(0, 80);
}

export function discordChannelName(name) {
  const cleaned = sanitizeChannelName(name)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9\-_ ]/g, "")
    .replaceAll(" ", "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned.slice(0, 90) || "canal";
}

export function readOpenBotChannels({ dbPath = openbotDbPath(), includeArchived = false } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) {
    const error = new Error("OpenBot fechado ou banco local ausente.");
    error.code = "OPENBOT_DB_MISSING";
    throw error;
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare("SELECT channel_id, channel_json FROM projection_channels").all();
    const channels = [];
    for (const row of rows) {
      let data;
      try {
        data = JSON.parse(String(row.channel_json));
      } catch {
        continue;
      }
      if (!data || typeof data !== "object") continue;
      const archived = Boolean(data.archived);
      if (archived && !includeArchived) continue;
      const members = Array.isArray(data.members)
        ? data.members.map((item) => String(item.agentId || item.id || "")).filter(Boolean)
        : [];
      channels.push({
        id: String(row.channel_id),
        name: sanitizeChannelName(data.name || data.title || ""),
        archived,
        members,
        leadAgentId: data.leadAgentId ? String(data.leadAgentId) : "",
      });
    }
    return channels;
  } finally {
    db?.close();
  }
}

export function findOpenBotChannel(channels, { id, name } = {}) {
  if (id) {
    const byId = channels.find((channel) => channel.id === String(id));
    if (byId) return byId;
  }
  const wanted = normalizeChannelName(name);
  if (!wanted) return null;
  return channels.find((channel) => normalizeChannelName(channel.name) === wanted) || null;
}

export function memberAgentIds(channel) {
  return new Set((channel?.members || []).map(String));
}
