import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { redact } from "./logger.js";
import { writeJsonAtomic } from "./config.js";
import { DATA_DIR } from "./paths.js";

// Sem messageSync.vaultDir nem OPENBOT_VAULT_DIR, as notas ficam na pasta de dados da ponte.
export function defaultVaultDir(dataDir = DATA_DIR) {
  return path.join(dataDir, "vault");
}

export function resolveVaultDir(config) {
  const explicit = String(config?.messageSync?.vaultDir || process.env.OPENBOT_VAULT_DIR || "").trim();
  return explicit || defaultVaultDir();
}

function safeSlug(value) {
  return String(value || "chat")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "chat";
}

function stableChatId(chat) {
  return crypto.createHash("sha1").update(String(chat.key || chat.id || chat.name)).digest("hex").slice(0, 10);
}

function monthKey(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return new Date().toISOString().slice(0, 7);
  return date.toISOString().slice(0, 7);
}

function writeIfChanged(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === content) return false;
  fs.writeFileSync(filePath, content, "utf8");
  return true;
}

function frontmatter({ id, title, summary, created, updated, status = "draft" }) {
  return [
    "---",
    `id: ${JSON.stringify(id)}`,
    `title: ${JSON.stringify(title)}`,
    "type: reference",
    `status: ${status}`,
    "tags:",
    "  - ti",
    "  - discord",
    "  - registro",
    `summary: ${JSON.stringify(summary)}`,
    `created: ${created}`,
    `updated: ${updated}`,
    "---",
    "",
  ];
}

export function writeVaultIndex({ vaultDir, preview, apply = false }) {
  if (!vaultDir) return null;
  const folder = path.join(vaultDir, "04-Referencias", "openbot-chats");
  const indexPath = path.join(folder, "indice.md");
  const today = new Date().toISOString().slice(0, 10);
  const created = fs.existsSync(indexPath)
    ? (fs.readFileSync(indexPath, "utf8").match(/^created:\s*(\S+)/m) || [])[1] || today
    : today;
  const lines = [
    ...frontmatter({
      id: "openbot-chats-indice",
      title: "OpenBot: indice dos chats para Discord e vault",
      summary: "Indice dos chats OpenBot sincronizados com o Discord e o vault.",
      created,
      updated: today,
    }),
    "Registro gerado pelo bridge. Relacionado a [[bridge-de-agentes-do-discord]].",
    "",
    `- Chats no plano: ${preview?.chats?.length || 0}`,
    `- Mensagens visiveis: ${preview?.visibleMessages || 0}`,
    `- Publicacao no Discord: ${apply ? "ligada" : "desligada"}`,
    "",
    "| Tipo | Chat | Destino Discord | Mensagens |",
    "|---|---|---|---|",
  ];
  for (const chat of preview?.chats || []) {
    lines.push(`| ${chat.kind} | ${chat.name} | ${chat.discordName || "-"} | ${chat.visibleMessages || 0} |`);
  }
  writeIfChanged(indexPath, `${lines.join("\n")}\n`);
  return indexPath;
}

export function writeVaultTranscript({ vaultDir, chat, messages }) {
  if (!vaultDir || !chat) return [];
  const folder = path.join(vaultDir, "04-Referencias", "openbot-chats");
  const groups = new Map();
  for (const message of messages || []) {
    const month = monthKey(message.createdAt);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(message);
  }
  if (!groups.size) groups.set(monthKey(), []);
  const written = [];
  const chatId = stableChatId(chat);
  for (const [month, items] of groups) {
    const fileName = `${safeSlug(chat.kind)}-${safeSlug(chat.name)}-${chatId}-${month}.md`;
    const filePath = path.join(folder, fileName);
    const today = new Date().toISOString().slice(0, 10);
    const created = fs.existsSync(filePath)
      ? (fs.readFileSync(filePath, "utf8").match(/^created:\s*(\S+)/m) || [])[1] || today
      : today;
    const lines = [
      ...frontmatter({
        id: `openbot-chat-${chatId}-${month}`,
        title: `OpenBot chat: ${chat.name} (${month})`,
        summary: `Transcricao de ${chat.name} em ${month}, com valores sensiveis ocultos.`,
        status: "archived",
        created,
        updated: today,
      }),
      `Chat OpenBot \`${chat.key}\`. Registro listado em [[openbot-chats/indice|indice dos chats]].`,
      "",
    ];
    for (const message of items) {
      if (message.deleted) {
        lines.push(`- ~~mensagem ${message.id} apagada~~`);
        continue;
      }
      const text = redact(message.vaultText || message.text || "(sem texto)");
      const files = (message.attachments || []).map((item) => redact(item.name)).join(", ");
      lines.push(`### ${message.authorName}${message.createdAt ? ` · ${message.createdAt}` : ""}`);
      lines.push("");
      lines.push(text || "(sem texto)");
      if (files) lines.push("", `Anexos: ${files}`);
      lines.push("");
    }
    writeIfChanged(filePath, `${lines.join("\n")}\n`);
    written.push(filePath);
  }
  return written;
}

export function writeVaultPreviewJson(filePath, preview) {
  writeJsonAtomic(filePath, preview);
  return preview;
}
