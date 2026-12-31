import fs from "node:fs";
import { findLink } from "./sync.js";
import { discordChannelName } from "./channels.js";
import { proposedDiscordName, readChatCatalog, readMessageSyncConfig } from "./chat-catalog.js";
import { readChatMessages } from "./chat-messages.js";
import { MESSAGE_SYNC_PATH, MESSAGE_SYNC_PREVIEW_PATH } from "./paths.js";
import { writeJsonAtomic } from "./config.js";

export function emptyMessageSyncState() {
  return {
    lastSyncAt: null,
    lastError: null,
    paused: false,
    consecutiveErrors: 0,
    chats: {},
  };
}

export function loadMessageSyncState(filePath = MESSAGE_SYNC_PATH) {
  if (!fs.existsSync(filePath)) return emptyMessageSyncState();
  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    const error = new Error("message-sync.json corrompido. A sincronizacao parou para nao republicar o historico.");
    error.code = "MESSAGE_SYNC_STATE_CORRUPT";
    error.cause = err;
    throw error;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    const error = new Error("message-sync.json corrompido. A sincronizacao parou para nao republicar o historico.");
    error.code = "MESSAGE_SYNC_STATE_CORRUPT";
    throw error;
  }
  return {
    ...emptyMessageSyncState(),
    ...data,
    chats: data.chats && typeof data.chats === "object" ? data.chats : {},
  };
}

export function saveMessageSyncState(state, filePath = MESSAGE_SYNC_PATH) {
  writeJsonAtomic(filePath, state);
  return state;
}

export function messageSyncDiscordIds(state) {
  const ids = [];
  for (const record of Object.values(state?.chats || {})) {
    if (record?.discordId) ids.push(String(record.discordId));
    if (record?.historyDiscordId) ids.push(String(record.historyDiscordId));
    if (record?.privateDiscordId) ids.push(String(record.privateDiscordId));
  }
  return [...new Set(ids)];
}

function recordedDiscordId(stateChats, key) {
  return String(stateChats?.[key]?.discordId || "");
}

export function planChatMapping({ catalog, config, discordChannels = [], state = emptyMessageSyncState() }) {
  const options = readMessageSyncConfig(config);
  const links = config.channelLinks || [];
  const bots = config.bots || [];
  const planned = [];
  const channelsById = new Map((discordChannels || []).map((channel) => [String(channel.id), channel]));
  for (const chat of catalog.chats || []) {
    const discordName = proposedDiscordName(chat, bots);
    const existingLink = chat.kind === "channel" ? findLink(links, { openbotId: chat.id }) : null;
    const recordedId = recordedDiscordId(state.chats, chat.key);
    const recorded = recordedId ? channelsById.get(recordedId) : null;
    if (existingLink) {
      const live = channelsById.get(String(existingLink.discordId || ""));
      const livePrivate = live ? live.everyoneCanView === false : false;
      planned.push({
        ...chat,
        discordName: discordChannelName(`historico-${chat.name}`),
        discordId: recordedId,
        liveDiscordId: String(existingLink.discordId || ""),
        liveDiscordName: existingLink.discord,
        createDiscord: !recordedId,
        createThread: false,
        reuseLinkedChannel: true,
        historyOnlyUntilLive: true,
        livePrivate,
        parentChatKey: "",
        access: "privado",
      });
      continue;
    }
    planned.push({
      ...chat,
      discordName: recorded?.name || discordName,
      discordId: recordedId,
      liveDiscordId: "",
      liveDiscordName: "",
      createDiscord: chat.kind !== "side-thread" && !recordedId,
      createThread: chat.kind === "side-thread",
      reuseLinkedChannel: false,
      historyOnlyUntilLive: false,
      livePrivate: true,
      parentChatKey: chat.kind === "side-thread" ? `agent-main:${chat.agentId}` : "",
      access: "privado",
    });
  }
  return {
    options,
    chats: planned,
  };
}

export function chatAllowed(chat, options) {
  const allow = (options.applyChats || []).map((item) => String(item).trim()).filter(Boolean);
  if (allow.includes("*")) return true;
  if (!allow.length) return false;
  return allow.includes(chat.key) || allow.includes(chat.name) || allow.includes(chat.discordName);
}

export function buildMessageSyncPreview({ config, dbPath, discordChannels = [], state } = {}) {
  const catalog = readChatCatalog({ dbPath, config });
  const mapping = planChatMapping({
    catalog,
    config,
    discordChannels,
    state: state || emptyMessageSyncState(),
  });
  const chats = [];
  let visibleMessages = 0;
  let attachments = 0;
  let missingAttachments = 0;
  for (const chat of mapping.chats) {
    const messages = readChatMessages(chat, { dbPath, config }).filter((item) => !item.deleted);
    visibleMessages += messages.length;
    const attachCount = messages.reduce((sum, item) => sum + (item.attachments || []).length, 0);
    attachments += attachCount;
    const missing = messages.reduce(
      (sum, item) => sum + (item.attachments || []).filter((file) => !file.exists).length,
      0,
    );
    missingAttachments += missing;
    chats.push({
      key: chat.key,
      id: chat.id,
      kind: chat.kind,
      name: chat.name,
      archived: Boolean(chat.archived),
      agentId: chat.agentId || "",
      agentName: chat.agentName || "",
      discordName: chat.discordName,
      discordId: chat.discordId,
      liveDiscordId: chat.liveDiscordId || "",
      liveDiscordName: chat.liveDiscordName || "",
      createDiscord: Boolean(chat.createDiscord),
      createThread: Boolean(chat.createThread),
      reuseLinkedChannel: Boolean(chat.reuseLinkedChannel),
      livePrivate: Boolean(chat.livePrivate),
      parentChatKey: chat.parentChatKey || "",
      access: chat.access,
      visibleMessages: messages.length,
      attachments: attachCount,
      missingAttachments: missing,
      echoSkipped: messages.filter((item) => item.skipDiscord).length,
    });
  }
  return {
    at: Date.now() / 1000,
    apply: Boolean(mapping.options.apply),
    vaultApply: Boolean(mapping.options.vaultApply),
    applyChats: mapping.options.applyChats || [],
    visibleMessages,
    attachments,
    missingAttachments,
    skipped: {
      appStudio: mapping.options.includeAppStudio ? [] : catalog.agents.filter((agent) => agent.appStudio).map((agent) => agent.name),
      channelWorkThreads: true,
    },
    chats,
  };
}

export function writeMessageSyncPreview(preview, filePath = MESSAGE_SYNC_PREVIEW_PATH) {
  writeJsonAtomic(filePath, preview);
  return preview;
}

export function diffChatMessages(messages, recorded = {}) {
  const actions = [];
  const seen = new Set();
  for (const message of messages || []) {
    seen.add(message.id);
    const previous = recorded[message.id];
    if (message.deleted) {
      if (message.explicitDelete && previous && !previous.deleted) actions.push({ type: "delete", message });
      continue;
    }
    if (message.skipDiscord) {
      if (!previous) actions.push({ type: "skip", message });
      continue;
    }
    if (!previous) actions.push({ type: "create", message });
    else if (previous.skipped) continue;
    else if ((previous.discordIds || []).length < Number(previous.chunkCount || 0)) {
      actions.push({ type: "resume", message });
    } else if (previous.hash !== message.hash) actions.push({ type: "edit", message });
  }
  return actions;
}
