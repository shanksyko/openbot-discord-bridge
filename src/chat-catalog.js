import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { discordChannelName, sanitizeChannelName } from "./channels.js";
import { openbotDbPath } from "./paths.js";
import { normalizeChannelName } from "./routing.js";

const SKIP_AGENT_IDS = new Set(["openbot-workflow-builder"]);
const APP_STUDIO_RE = /app studio/i;

function parseJson(raw) {
  try {
    const data = JSON.parse(String(raw || ""));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

// Cópia dos chats do OpenBot para o Discord e para o vault: desligada até a pessoa ligar no bots.json.
export function defaultMessageSync() {
  return {
    enabled: false,
    apply: false,
    vault: false,
    vaultApply: false,
    intervalSec: 15,
    maxMessagesPerTick: 25,
    includeAppStudio: false,
    includeArchivedChannels: true,
    includeSideThreads: true,
    vaultDir: "",
    applyChats: [],
    ownerName: "",
    pauseAfterErrors: 3,
    skipAttachments: false,
  };
}

export function readMessageSyncConfig(config) {
  return { ...defaultMessageSync(), ...(config?.messageSync || {}) };
}

function agentRecord(row) {
  const data = parseJson(row.agent_json) || {};
  const name = sanitizeChannelName(data.name || data.agentName || row.agent_id);
  const title = sanitizeChannelName(data.title || "");
  const description = String(data.description || "");
  return {
    id: String(row.agent_id),
    threadId: row.thread_id ? String(row.thread_id) : "",
    name,
    title,
    description,
    appStudio: APP_STUDIO_RE.test(description) || APP_STUDIO_RE.test(name),
  };
}

export function readChatCatalog({ dbPath = openbotDbPath(), config = {} } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) {
    const error = new Error("OpenBot fechado ou banco local ausente.");
    error.code = "OPENBOT_DB_MISSING";
    throw error;
  }
  const options = readMessageSyncConfig(config);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const agents = db
      .prepare("SELECT agent_id, thread_id, agent_json FROM projection_agents")
      .all()
      .map(agentRecord)
      .filter((agent) => !SKIP_AGENT_IDS.has(agent.id));
    const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
    const botAgentIds = new Set((config.bots || []).map((bot) => String(bot.agentId || "")).filter(Boolean));
    const channels = db
      .prepare("SELECT channel_id, channel_json FROM projection_channels")
      .all()
      .map((row) => {
        const data = parseJson(row.channel_json) || {};
        return {
          kind: "channel",
          id: String(row.channel_id),
          name: sanitizeChannelName(data.name || data.title || ""),
          archived: Boolean(data.archived),
        };
      })
      .filter((channel) => options.includeArchivedChannels || !channel.archived);
    const channelNames = new Set(channels.map((channel) => normalizeChannelName(channel.name)));
    const threads = db
      .prepare("SELECT thread_id, agent_id, title FROM projection_threads")
      .all()
      .map((row) => ({
        threadId: String(row.thread_id),
        agentId: String(row.agent_id || ""),
        title: sanitizeChannelName(row.title || ""),
      }));
    const chats = [];
    for (const channel of channels) {
      chats.push({
        key: `channel:${channel.id}`,
        kind: "channel",
        id: channel.id,
        name: channel.name,
        archived: channel.archived,
        agentId: "",
        agentName: "",
      });
    }
    for (const agent of agents) {
      if (agent.appStudio && !options.includeAppStudio) continue;
      if (botAgentIds.size && !botAgentIds.has(agent.id)) continue;
      if (!agent.threadId) continue;
      chats.push({
        key: `agent-main:${agent.id}`,
        kind: "agent-main",
        id: agent.threadId,
        name: agent.name,
        archived: false,
        agentId: agent.id,
        agentName: agent.name,
      });
    }
    if (options.includeSideThreads) {
      for (const thread of threads) {
        const agent = agentsById.get(thread.agentId);
        if (!agent) continue;
        if (agent.appStudio && !options.includeAppStudio) continue;
        if (botAgentIds.size && !botAgentIds.has(agent.id)) continue;
        if (thread.threadId === agent.threadId) continue;
        if (channelNames.has(normalizeChannelName(thread.title))) continue;
        chats.push({
          key: `side-thread:${thread.threadId}`,
          kind: "side-thread",
          id: thread.threadId,
          name: thread.title || thread.threadId,
          archived: false,
          agentId: agent.id,
          agentName: agent.name,
        });
      }
    }
    return { agents, channels, chats };
  } finally {
    db.close();
  }
}

export function proposedDiscordName(chat, bots = []) {
  if (chat.kind === "channel") return discordChannelName(`historico-${chat.name}`);
  if (chat.kind === "agent-main") {
    const bot = (bots || []).find((item) => String(item.agentId) === String(chat.agentId));
    return discordChannelName(`chat-${bot?.discordName || chat.agentName || chat.name}`);
  }
  if (chat.kind === "history") return discordChannelName(`historico-${chat.name}`);
  return discordChannelName(chat.name);
}

export function ownerDisplayName(config) {
  const named = String(config?.messageSync?.ownerName || config?.ownerName || "").trim();
  return named || "Dono";
}
