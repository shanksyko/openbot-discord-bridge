import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ownerDisplayName } from "./chat-catalog.js";
import { redact } from "./logger.js";
import { openbotDbPath, openbotHomeDir } from "./paths.js";

const CHANNEL_AGENT_ITEMS = new Set([null, undefined, "final_answer", "agent_attachment", "question_prompt", "agentMessage"]);
const THREAD_VISIBLE_ITEMS = new Set([
  null,
  undefined,
  "final_answer",
  "agent_attachment",
  "question_prompt",
  "agentMessage",
  "channel_resume",
  "routine",
  "agent_welcome",
]);
function generatedAttachDir() {
  const explicit = String(process.env.OPENBOT_ATTACH_DIR || "").trim();
  if (explicit) return explicit;
  return path.join(openbotHomeDir(), "Shared", "Transfers", "generated");
}

function parseJson(raw) {
  try {
    const data = JSON.parse(String(raw || ""));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function compactText(value) {
  return redact(String(value || "").replace(/\u0000/g, "").trim());
}

export function isDiscordEnvelope(text) {
  return /^Mensagem do Discord no canal\b/m.test(String(text || "").trim());
}

export function personTextFromEnvelope(text) {
  const raw = String(text || "").trim();
  if (!isDiscordEnvelope(raw)) return compactText(raw);
  const parts = raw.split(/\n\s*\n/);
  return compactText(parts[parts.length - 1] || "");
}

export function resolveAttachmentPath(filePath, previewUrl = "") {
  const direct = String(filePath || "").trim();
  if (direct && fs.existsSync(direct)) return direct;
  const url = String(previewUrl || "").trim();
  const match = url.match(/^openbot-attachment:\/\/file\/([A-Za-z0-9._-]+)$/i);
  if (match) {
    const candidate = path.join(generatedAttachDir(), match[1]);
    if (fs.existsSync(candidate)) return candidate;
  }
  return direct;
}

export function messageHash(message) {
  const payload = JSON.stringify({
    text: message.text || "",
    author: message.authorName || "",
    attachments: (message.attachments || []).map((item) => item.name || item.path || ""),
    deleted: Boolean(message.deleted),
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function attachmentFromRow(row) {
  const meta = parseJson(row.metadata_json) || {};
  const resolved = resolveAttachmentPath(row.path || meta.path || "", meta.previewUrl || "");
  const name = redact(String(row.name || meta.name || "arquivo"));
  return {
    id: String(row.attachment_id),
    name,
    path: resolved,
    size: Number(meta.size || 0),
    exists: Boolean(resolved && fs.existsSync(resolved)),
  };
}

function attachmentRows(db, ownerKind, ownerId) {
  try {
    const exact = db
      .prepare(
        "SELECT attachment_id, name, path, metadata_json FROM projection_attachments WHERE owner_kind=? AND owner_id=?",
      )
      .all(ownerKind, ownerId)
      .map(attachmentFromRow);
    if (exact.length) return exact;
    return db
      .prepare(
        "SELECT attachment_id, owner_id, name, path, metadata_json FROM projection_attachments WHERE owner_kind=?",
      )
      .all(ownerKind)
      .filter((row) => {
        const owner = String(row.owner_id || "");
        return owner === ownerId || owner.startsWith(`${ownerId}:`) || owner.includes(ownerId);
      })
      .map(attachmentFromRow);
  } catch {
    return [];
  }
}

function generatedAttachments(db, threadId) {
  try {
    return db
      .prepare(
        "SELECT attachment_id, name, path, metadata_json FROM projection_attachments WHERE owner_kind='generated'",
      )
      .all()
      .filter((row) => {
        const meta = parseJson(row.metadata_json) || {};
        return String(meta.ownerThreadId || "") === String(threadId);
      })
      .map(attachmentFromRow);
  } catch {
    return [];
  }
}

function mailboxAttachments(db, messageId) {
  try {
    return db
      .prepare(
        "SELECT attachment_id, name, path, metadata_json FROM projection_attachments WHERE owner_kind='mailbox-message' AND owner_id=?",
      )
      .all(messageId)
      .map(attachmentFromRow);
  } catch {
    return [];
  }
}

function visibleChannelMessage(data) {
  if (!data || data.superseded) return null;
  const inner = data.message || {};
  const text = compactText(inner.text);
  const kind = String(data.author?.kind || "");
  const item = inner.itemType ?? null;
  if (kind === "member" || kind === "coordinator") {
    if (!text && !(inner.attachments || []).length) return null;
  } else if (kind === "agent") {
    if (!CHANNEL_AGENT_ITEMS.has(item)) return null;
    if (!text && !(inner.attachments || []).length) return null;
  } else {
    return null;
  }
  return {
    id: String(data.id || inner.id || ""),
    turnId: String(inner.turnId || data.turnId || ""),
    authorKind: kind,
    authorName: String(data.author?.name || kind || "alguem"),
    createdAt: inner.createdAt || data.createdAt || null,
    text,
    itemType: item,
    inlineAttachments: Array.isArray(inner.attachments) ? inner.attachments : [],
  };
}

function readAgentNames(db) {
  try {
    return new Map(
      db
        .prepare("SELECT agent_id, agent_json FROM projection_agents")
        .all()
        .map((row) => [String(row.agent_id), String(parseJson(row.agent_json)?.name || "").trim()]),
    );
  } catch {
    return new Map();
  }
}

// O OpenBot grava rotinas e boas-vindas como author "user"; elas nao foram escritas pelo dono.
function threadAuthorName({ author, item, data, chat, config, agentNames }) {
  if (author === "agent") {
    const senderId = String(data.senderAgentId || data.exchange?.senderAgentId || "");
    return String(agentNames.get(senderId) || data.authorName || "Outro agente");
  }
  if (author === "assistant") return String(chat?.agentName || data.authorName || "Assistente");
  if (author === "user") {
    if (item === "routine" || data.source === "routine") return "Tarefa automática";
    if (item === "agent_welcome") return "OpenBot";
    return ownerDisplayName(config);
  }
  return String(data.authorName || author || "alguem");
}

function visibleThreadMessage(row, data, chat, config, agentNames = new Map()) {
  if (!data) return null;
  const author = String(row.author || data.author || "");
  const item = row.item_type ?? data.itemType ?? null;
  const text = compactText(data.text);
  const attachments = Array.isArray(data.attachments) ? data.attachments : [];
  if (author === "system") return null;
  if (author === "assistant" && item === "commentary") return null;
  if (author === "assistant" && item && !THREAD_VISIBLE_ITEMS.has(item)) return null;
  if (author === "user" && item && !THREAD_VISIBLE_ITEMS.has(item) && item !== "null") return null;
  if (!text && !attachments.length) return null;
  const authorName = threadAuthorName({ author, item, data, chat, config, agentNames });
  return {
    id: String(row.message_id || data.id || ""),
    turnId: String(row.turn_id || data.turnId || ""),
    authorKind: author === "user" ? "member" : author === "agent" ? "agent" : "assistant",
    authorName,
    createdAt: data.createdAt || row.created_at || null,
    text,
    itemType: item,
    inlineAttachments: attachments,
  };
}

function markEchoTurns(messages) {
  const echoTurns = new Set(
    messages.filter((item) => item.turnId && isDiscordEnvelope(item.text)).map((item) => item.turnId),
  );
  return messages.map((item) => {
    const envelope = isDiscordEnvelope(item.text);
    const echoTurn = Boolean(item.turnId && echoTurns.has(item.turnId));
    const skipDiscord = envelope || echoTurn;
    const vaultText = envelope ? personTextFromEnvelope(item.text) : item.text;
    return { ...item, skipDiscord, vaultText, envelope };
  });
}

export function readChatMessages(chat, { dbPath = openbotDbPath(), config = {} } = {}) {
  if (!chat?.id || !dbPath || !fs.existsSync(dbPath)) {
    const error = new Error("OpenBot fechado ou banco local ausente.");
    error.code = "OPENBOT_DB_MISSING";
    throw error;
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const deleted = new Set(
      db
        .prepare("SELECT message_id FROM sync_message_changes WHERE scope=? AND owner_id=? AND deleted=1")
        .all(chat.kind === "channel" || chat.kind === "history" ? "channel" : "thread", chat.id)
        .map((row) => String(row.message_id)),
    );
    const messages = [];
    if (chat.kind === "channel" || chat.kind === "history") {
      const rows = db
        .prepare(
          "SELECT message_id, sequence, message_json FROM projection_channel_messages WHERE channel_id=? ORDER BY sequence ASC",
        )
        .all(chat.id);
      for (const row of rows) {
        const parsed = visibleChannelMessage(parseJson(row.message_json));
        const id = parsed?.id || String(row.message_id);
        if (deleted.has(id) || deleted.has(String(row.message_id))) {
          messages.push({
            id,
            turnId: "",
            authorKind: "system",
            authorName: "sistema",
            createdAt: null,
            text: "",
            attachments: [],
            deleted: true,
            explicitDelete: true,
            hash: messageHash({ text: "", attachments: [], deleted: true }),
          });
          continue;
        }
        if (!parsed) continue;
        const attachments = [
          ...attachmentRows(db, "channel-message", parsed.id),
          ...mailboxAttachments(db, parsed.id),
          ...parsed.inlineAttachments.map((item, index) => {
            const resolved = resolveAttachmentPath(item.path || "", item.previewUrl || "");
            return {
              id: String(item.id || `${parsed.id}-${index}`),
              name: redact(String(item.name || `arquivo-${index + 1}`)),
              path: resolved,
              size: Number(item.size || 0),
              exists: Boolean(resolved && fs.existsSync(resolved)),
            };
          }),
        ];
        const message = { ...parsed, attachments, deleted: false };
        message.hash = messageHash(message);
        messages.push(message);
      }
      return markEchoTurns(messages);
    }
    const rows = db
      .prepare(
        "SELECT message_id, author, item_type, created_at, ordinal, turn_id, message_json FROM projection_thread_messages WHERE thread_id=? ORDER BY ordinal ASC",
      )
      .all(chat.id);
    const agentNames = readAgentNames(db);
    for (const row of rows) {
      const parsed = visibleThreadMessage(row, parseJson(row.message_json), chat, config, agentNames);
      const id = parsed?.id || String(row.message_id);
      if (deleted.has(id) || deleted.has(String(row.message_id))) {
        messages.push({
          id,
          turnId: String(row.turn_id || ""),
          authorKind: "system",
          authorName: "sistema",
          createdAt: null,
          text: "",
          attachments: [],
          deleted: true,
          explicitDelete: true,
          hash: messageHash({ text: "", attachments: [], deleted: true }),
        });
        continue;
      }
      if (!parsed) continue;
      const attachments = [
        ...attachmentRows(db, "thread-message", parsed.id),
        ...generatedAttachments(db, chat.id).filter((item) => item.name && parsed.text.includes(item.name)),
        ...mailboxAttachments(db, parsed.id),
        ...parsed.inlineAttachments.map((item, index) => {
          const resolved = resolveAttachmentPath(item.path || "", item.previewUrl || "");
          return {
            id: String(item.id || `${parsed.id}-${index}`),
            name: redact(String(item.name || `arquivo-${index + 1}`)),
            path: resolved,
            size: Number(item.size || 0),
            exists: Boolean(resolved && fs.existsSync(resolved)),
          };
        }),
      ];
      const message = { ...parsed, attachments, deleted: false };
      message.hash = messageHash(message);
      messages.push(message);
    }
    return markEchoTurns(messages);
  } finally {
    db.close();
  }
}

export function formatDiscordMessage(chat, message) {
  if (message.deleted) return "";
  const when = message.createdAt ? String(message.createdAt).replace("T", " ").slice(0, 19) : "";
  const header = [`**${message.authorName}**`, chat.name, when].filter(Boolean).join(" · ");
  const files = (message.attachments || [])
    .map((item) => (item.exists ? `arquivo: ${item.name}` : `arquivo ausente: ${item.name}`))
    .join("\n");
  return [header, message.text, files, `openbot:${message.id}`].filter(Boolean).join("\n");
}

export function outboundAttachments(message, roots, isSafe) {
  const files = [];
  const missing = [];
  for (const item of message.attachments || []) {
    if (item.exists && item.path && isSafe(item.path, roots)) files.push(item.path);
    else missing.push(item.name || "arquivo");
  }
  return { files, missing };
}
