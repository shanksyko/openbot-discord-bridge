import { readToken } from "./config.js";
import { redact } from "./logger.js";

const API = "https://discord.com/api/v10";
const SNIPPET_CHARS = 240;

export function snippet(content, query, maxChars = SNIPPET_CHARS) {
  const text = redact(content).replace(/\n?openbot:\S+\s*$/, "").replace(/\s+/g, " ").trim();
  if (text.length <= maxChars) return text;
  const word = String(query || "").split(/\s+/)[0].toLowerCase();
  const at = word ? text.toLowerCase().indexOf(word) : -1;
  const start = Math.min(Math.max(0, at - Math.floor(maxChars / 3)), text.length - maxChars);
  return `${start > 0 ? "…" : ""}${text.slice(start, start + maxChars)}${start + maxChars < text.length ? "…" : ""}`;
}

export function formatSearchResults({ messages = [], total = 0, query, channels = new Map(), guildId }) {
  const lines = [`${total} resultado(s) para "${query}"; mostrando ${messages.length}.`];
  for (const item of messages) {
    const place = channels.get(String(item.channel_id)) || item.channel_id;
    const link = `https://discord.com/channels/${guildId}/${item.channel_id}/${item.id}`;
    lines.push(`- #${place} · ${String(item.timestamp || "").slice(0, 10)} · ${snippet(item.content, query)}\n  ${link}`);
  }
  return lines.join("\n");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Somente leitura: usa apenas GET na API do Discord.
export async function searchDiscord({
  config,
  query,
  channel = "",
  limit = 5,
  fetchImpl = fetch,
  token = null,
  wait = sleep,
} = {}) {
  const text = String(query || "").trim();
  if (!text) throw new Error("Informe o que buscar.");
  const bot = config.bots.find((item) => item.discordName === config.defaultHandler) || config.bots[0];
  const headers = { Authorization: `Bot ${token || readToken(bot)}` };
  async function get(route) {
    for (let attempt = 1; ; attempt += 1) {
      const response = await fetchImpl(`${API}${route}`, { headers, signal: AbortSignal.timeout(20000) });
      if (response.status === 202 || response.status === 429) {
        const body = await response.json().catch(() => ({}));
        if (attempt >= 5) throw new Error("O Discord ainda esta montando o indice de busca. Tente mais tarde.");
        await wait(Math.min(15, Math.max(1, Number(body.retry_after) || 3)) * 1000);
        continue;
      }
      if (!response.ok) throw new Error(`Discord retornou HTTP ${response.status}.`);
      return response.json();
    }
  }
  const guilds = await get("/users/@me/guilds");
  const guildId = String(config.guildId || (guilds.length === 1 ? guilds[0].id : ""));
  if (!guildId) throw new Error("O bot esta em mais de um servidor; defina guildId em bots.json.");
  const channels = new Map((await get(`/guilds/${guildId}/channels`)).map((item) => [String(item.id), item.name]));
  const params = new URLSearchParams({ content: text, limit: String(Math.min(25, Math.max(1, Number(limit) || 5))) });
  const wanted = String(channel || "").replace(/^#/, "").trim();
  if (wanted) {
    const found = [...channels].find(([id, name]) => id === wanted || name === wanted);
    if (!found) throw new Error(`Canal #${wanted} nao encontrado.`);
    params.append("channel_id", found[0]);
  }
  const data = await get(`/guilds/${guildId}/messages/search?${params}`);
  for (const thread of data.threads || []) channels.set(String(thread.id), thread.name);
  return { guildId, channels, query: text, total: Number(data.total_results || 0), messages: (data.messages || []).flat() };
}
