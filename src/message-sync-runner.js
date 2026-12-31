import crypto from "node:crypto";
import path from "node:path";
import { readChatMessages, formatDiscordMessage, outboundAttachments } from "./chat-messages.js";
import { readMessageSyncConfig } from "./chat-catalog.js";
import {
  buildMessageSyncPreview,
  chatAllowed,
  diffChatMessages,
  loadMessageSyncState,
  saveMessageSyncState,
  writeMessageSyncPreview,
} from "./message-sync.js";
import { defaultOutboundRoots, isSafeOutboundFile } from "./outbound-files.js";
import { resolveVaultDir, writeVaultIndex, writeVaultTranscript } from "./vault-sync.js";
import { splitDiscord } from "./state.js";
import { MESSAGE_SYNC_PATH, MESSAGE_SYNC_PREVIEW_PATH } from "./paths.js";

// Mesmo trecho, mesmo nonce: o Discord devolve o post existente se a ponte cair antes de gravar o ID.
export function messageNonce(messageId, index, content) {
  return crypto.createHash("sha256").update(`${messageId}\n${index}\n${content}`).digest("hex").slice(0, 25);
}

function speakerFor(chat, message, config) {
  if (message.authorKind === "member") {
    return (config.bots || []).find((bot) => bot.discordName === config.defaultHandler) || config.bots?.[0];
  }
  const byAgent = (config.bots || []).find((bot) => String(bot.agentId) === String(chat.agentId));
  if (byAgent) return byAgent;
  const byName = (config.bots || []).find(
    (bot) => String(bot.agentName || "").toLowerCase() === String(message.authorName || "").toLowerCase(),
  );
  return byName || (config.bots || []).find((bot) => bot.discordName === config.defaultHandler) || config.bots?.[0];
}

function outboundRoots() {
  // Anexos de chat do OpenBot ficam na pasta de dados do app; nomes sensíveis seguem bloqueados em isSafeOutboundFile.
  const appData = String(process.env.APPDATA || "").trim();
  return [...defaultOutboundRoots(), appData ? path.join(appData, "OpenBot") : ""].filter(Boolean);
}

function persist(state, statePath) {
  saveMessageSyncState(state, statePath);
}

async function ensureDestination({
  chat,
  record,
  state,
  statePath,
  createDiscordChannel,
  createDiscordThread,
}) {
  if (chat.kind === "side-thread") {
    const parent = state.chats[chat.parentChatKey] || {};
    record.parentDiscordId = parent.discordId || record.parentDiscordId || "";
    if (!record.discordId && record.parentDiscordId && typeof createDiscordThread === "function") {
      const created = await createDiscordThread(record.parentDiscordId, chat.name || chat.discordName);
      record.discordId = String(created.id);
      state.chats[chat.key] = record;
      persist(state, statePath);
    }
    return record;
  }
  if (!record.discordId && chat.discordId) record.discordId = chat.discordId;
  if (!record.discordId && chat.createDiscord && typeof createDiscordChannel === "function") {
    const created = await createDiscordChannel(chat.discordName);
    record.discordId = String(created.id);
    state.chats[chat.key] = record;
    persist(state, statePath);
  }
  return record;
}

function destinationFor(chat, record, message) {
  if (!chat.reuseLinkedChannel) return record.discordId;
  const historyIds = new Set(record.historyIds || []);
  if (!record.historySeeded || historyIds.has(message.id)) return record.discordId;
  if (chat.livePrivate) return chat.liveDiscordId || record.discordId;
  return record.discordId;
}

function recordedChannelId(record, previous) {
  return String(previous?.channelId || record.discordId || "");
}

export async function runMessageSyncTick({
  config,
  dbPath,
  discordChannels = [],
  createDiscordChannel,
  createDiscordThread,
  postMessage,
  editMessage,
  deleteMessage,
  statePath = MESSAGE_SYNC_PATH,
  previewPath = MESSAGE_SYNC_PREVIEW_PATH,
  now = Date.now(),
} = {}) {
  const options = readMessageSyncConfig(config);
  let state = loadMessageSyncState(statePath);
  if (options.enabled === false) {
    return { state, preview: null, applied: [] };
  }
  let preview;
  try {
    preview = buildMessageSyncPreview({ config, dbPath, discordChannels, state });
  } catch (err) {
    if (err.code === "MESSAGE_SYNC_STATE_CORRUPT") throw err;
    state = { ...state, lastSyncAt: now / 1000, lastError: String(err.message || err).slice(0, 300) };
    saveMessageSyncState(state, statePath);
    return { state, preview: null, applied: [] };
  }
  writeMessageSyncPreview(preview, previewPath);
  if (options.vault) {
    writeVaultIndex({
      vaultDir: resolveVaultDir(config),
      preview,
      apply: Boolean(options.apply),
    });
  }

  const vaultDir = resolveVaultDir(config);
  if (options.vault && options.vaultApply) {
    for (const chat of preview.chats) {
      if (!chatAllowed(chat, options)) continue;
      try {
        const messages = readChatMessages(chat, { dbPath, config });
        writeVaultTranscript({ vaultDir, chat, messages });
      } catch (err) {
        state.lastError = String(err.message || err).slice(0, 300);
      }
    }
  }

  if (!options.apply) {
    state = { ...state, lastSyncAt: now / 1000, lastError: state.lastError || null };
    saveMessageSyncState(state, statePath);
    return { state, preview, applied: [] };
  }
  if (state.paused) {
    return { state, preview, applied: [] };
  }

  const applied = [];
  const missingFiles = [];
  let budget = Math.max(1, Number(options.maxMessagesPerTick || 25));
  const pauseAfter = Math.max(1, Number(options.pauseAfterErrors || 3));

  for (const chat of preview.chats) {
    if (budget <= 0) break;
    if (!chatAllowed(chat, options)) continue;
    const record = state.chats[chat.key] || { discordId: chat.discordId || "", messages: {} };
    try {
      await ensureDestination({
        chat,
        record,
        state,
        statePath,
        createDiscordChannel,
        createDiscordThread,
      });
    } catch (err) {
      state.consecutiveErrors = Number(state.consecutiveErrors || 0) + 1;
      state.lastError = String(err.message || err).slice(0, 300);
      if (state.consecutiveErrors >= pauseAfter) state.paused = true;
      persist(state, statePath);
      continue;
    }
    if (!record.discordId) {
      state.chats[chat.key] = record;
      persist(state, statePath);
      continue;
    }

    let messages;
    try {
      messages = readChatMessages(chat, { dbPath, config });
    } catch (err) {
      state.lastError = String(err.message || err).slice(0, 300);
      state.chats[chat.key] = record;
      persist(state, statePath);
      continue;
    }
    if (!messages.length && Object.keys(record.messages || {}).length) {
      state.lastError = "Leitura vazia; exclusoes ignoradas.";
      state.chats[chat.key] = record;
      persist(state, statePath);
      continue;
    }

    if (chat.reuseLinkedChannel && !record.historySeeded) {
      record.historyIds = messages.filter((item) => !item.deleted).map((item) => item.id);
      record.historySeeded = true;
      record.liveDiscordId = chat.liveDiscordId || "";
      persist({ ...state, chats: { ...state.chats, [chat.key]: record } }, statePath);
    }

    const actions = diffChatMessages(messages, record.messages || {});
    for (const action of actions) {
      if (budget <= 0) break;
      const speaker = speakerFor(chat, action.message, config);
      try {
        if (action.type === "skip") {
          record.messages[action.message.id] = {
            hash: action.message.hash,
            discordIds: [],
            skipped: true,
            deleted: false,
          };
        } else if ((action.type === "create" || action.type === "resume") && typeof postMessage === "function") {
          const previous = record.messages[action.message.id] || { discordIds: [], chunkCount: 0 };
          const chunks = splitDiscord(formatDiscordMessage(chat, action.message));
          const filesInfo = options.skipAttachments
            ? { files: [], missing: [] }
            : outboundAttachments(action.message, outboundRoots(), isSafeOutboundFile);
          missingFiles.push(...filesInfo.missing.map((name) => ({ chat: chat.key, messageId: action.message.id, name })));
          const posted = [...(previous.discordIds || [])];
          const targetId = previous.channelId || destinationFor(chat, record, action.message);
          record.messages[action.message.id] = {
            hash: action.message.hash,
            discordIds: posted,
            chunkCount: chunks.length,
            channelId: targetId,
            deleted: false,
          };
          state.chats[chat.key] = record;
          persist(state, statePath);
          for (let i = posted.length; i < chunks.length; i += 1) {
            const sent = await postMessage({
              chat,
              record: { ...record, discordId: targetId },
              speaker,
              content: chunks[i],
              message: action.message,
              index: i,
              files: i === 0 ? filesInfo.files : [],
            });
            posted.push(String(sent.id));
            record.messages[action.message.id] = {
              hash: action.message.hash,
              discordIds: [...posted],
              chunkCount: chunks.length,
              channelId: targetId,
              deleted: false,
            };
            state.chats[chat.key] = record;
            persist(state, statePath);
          }
        } else if (action.type === "edit" && typeof editMessage === "function") {
          const previous = record.messages[action.message.id] || { discordIds: [] };
          const chunks = splitDiscord(formatDiscordMessage(chat, action.message));
          const targetId = recordedChannelId(record, previous);
          const edited = await editMessage({
            chat,
            record: { ...record, discordId: targetId },
            speaker,
            previous,
            chunks,
            message: action.message,
          });
          record.messages[action.message.id] = {
            ...previous,
            hash: action.message.hash,
            discordIds: edited?.discordIds || previous.discordIds,
            chunkCount: chunks.length,
            channelId: targetId,
            deleted: false,
          };
        } else if (action.type === "delete" && typeof deleteMessage === "function") {
          const previous = record.messages[action.message.id];
          const targetId = recordedChannelId(record, previous);
          if (previous) {
            await deleteMessage({
              chat,
              record: { ...record, discordId: targetId },
              speaker,
              previous,
              message: action.message,
            });
          }
          record.messages[action.message.id] = {
            ...(previous || {}),
            channelId: targetId,
            deleted: true,
            hash: action.message.hash || "",
          };
        }
        applied.push({ chat: chat.key, type: action.type, messageId: action.message.id });
        budget -= 1;
        state.consecutiveErrors = 0;
      } catch (err) {
        state.consecutiveErrors = Number(state.consecutiveErrors || 0) + 1;
        state.lastError = String(err.message || err).slice(0, 300);
        if (state.consecutiveErrors >= pauseAfter) state.paused = true;
        persist(state, statePath);
        break;
      }
    }
    state.chats[chat.key] = record;
    persist(state, statePath);
  }
  state = { ...state, lastSyncAt: now / 1000, missingFiles: missingFiles.slice(0, 50) };
  saveMessageSyncState(state, statePath);
  return { state, preview, applied, missingFiles };
}
