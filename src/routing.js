const BROADCAST_WORDS = new Set(["everyone", "todos", "all", "@everyone", "@here", "here", "!todos", "/todos"]);
const BROADCAST_PREFIX_RE = /^\s*(?:!todos|\/todos|todos\s*:)\s*/i;
const ROUTE_RE = /^\s*(?:ROUTE|ENCAMINHAR|ENCAMINHE)\s*:\s*(.+?)\s*$/im;
const ROUTE_LOOSE_RE = /^\s*ROUTE\s+(.+?)\s*$/im;
const HANDOFF_RE = /\b(route|encaminh|passei|passar|deleg)\w*/i;

export function normalizeChannelName(name) {
  let text = String(name || "").split(/\s+/).join(" ").trim().toLowerCase();
  if (text.startsWith("#")) text = text.slice(1);
  return text.replaceAll(" ", "-");
}

export function stripBotMention(content, botUserId) {
  const text = String(content || "")
    .replaceAll(`<@${botUserId}>`, " ")
    .replaceAll(`<@!${botUserId}>`, " ");
  return text.split(/\s+/).join(" ").trim();
}

export function stripBroadcastMarkers(content) {
  return String(content || "")
    .replaceAll("@everyone", " ")
    .replaceAll("@here", " ")
    .replace(BROADCAST_PREFIX_RE, " ");
}

export function stripAllBotMentions(content, botUserIds) {
  let text = stripBroadcastMarkers(content);
  for (const botUserId of botUserIds) {
    text = text.replaceAll(`<@${botUserId}>`, " ").replaceAll(`<@!${botUserId}>`, " ");
  }
  return text.split(/\s+/).join(" ").trim();
}

export function botLabels(bot) {
  const labels = [bot.discordName || "", bot.agentName || "", ...(bot.aliases || [])];
  const cleaned = [];
  const seen = new Set();
  for (const label of labels) {
    const value = String(label).split(/\s+/).join(" ").trim().toLowerCase();
    if (value && !seen.has(value)) {
      seen.add(value);
      cleaned.push(value);
    }
  }
  return cleaned.sort((a, b) => b.length - a.length);
}

export function labelInText(label, text) {
  if (!label) return false;
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "iu").test(text);
}

export function isBroadcast(content, mentionEveryone = false) {
  if (mentionEveryone) return true;
  const raw = String(content || "");
  const lowered = raw.toLowerCase();
  if (lowered.includes("@everyone") || lowered.includes("@here")) return true;
  if (BROADCAST_PREFIX_RE.test(raw)) return true;
  return BROADCAST_WORDS.has(lowered.split(/\s+/).join(" ").trim());
}

export function addressedBots(content, mentionedIds, replyAuthorId, bots, idsByName) {
  const namesById = new Map([...idsByName.entries()].map(([name, id]) => [String(id), name]));
  const found = [];
  for (const userId of mentionedIds) {
    const name = namesById.get(String(userId));
    if (name && !found.includes(name)) found.push(name);
  }
  if (replyAuthorId != null) {
    const name = namesById.get(String(replyAuthorId));
    if (name && !found.includes(name)) found.push(name);
  }
  for (const bot of bots) {
    if (found.includes(bot.discordName)) continue;
    if (botLabels(bot).some((label) => labelInText(label, content))) found.push(bot.discordName);
  }
  return found;
}

export function findBot(bots, name) {
  const wanted = String(name || "").split(/\s+/).join(" ").trim().toLowerCase();
  if (!wanted) return null;
  return bots.find((bot) => wanted === bot.discordName.toLowerCase() || botLabels(bot).includes(wanted)) || null;
}

export function parseRoute(answer, bots, defaultHandler = "") {
  const text = answer || "";
  for (const pattern of [ROUTE_RE, ROUTE_LOOSE_RE]) {
    const match = text.match(pattern);
    if (match) {
      const found = findBot(bots, match[1].replace(/[ .]+$/g, ""));
      if (found) return found;
    }
  }
  const compact = text.split(/\s+/).join(" ").trim();
  if (compact) {
    const found = findBot(bots, compact);
    if (found && found.discordName !== defaultHandler) return found;
  }
  if (compact && HANDOFF_RE.test(compact)) {
    const specialists = bots.filter((bot) => !defaultHandler || bot.discordName !== defaultHandler);
    const named = specialists.filter((bot) => labelInText(bot.discordName.toLowerCase(), compact));
    if (named.length === 1) return named[0];
    if (named.length > 1) return null;
    const hits = specialists.filter((bot) => botLabels(bot).some((label) => labelInText(label, compact)));
    if (hits.length === 1) return hits[0];
  }
  return null;
}

// Com um bot só no canal não há para quem encaminhar: ele responde direto.
export function shouldDispatch({ botName, defaultHandler, isDm, broadcast = false, addressed = [], hasSpecialists = true }) {
  return hasSpecialists && botName === defaultHandler && !isDm && !broadcast && addressed.length === 0;
}

const SMALL_TALK_RE =
  /^(oi+|ola|olá|eai|e ai|fala|bom dia|boa tarde|boa noite|obrigad[oa]|valeu|show|ok|okay|beleza|blz|tmj|tudo bem\??|tudo bom\??|hi|hello|hey|thanks|thank you|thx|good morning|good afternoon|good evening)[\s!.?]*$/i;

function foldText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

// Palavras-chave do bots.json: "teste*" casa com o começo da palavra; o resto casa com a palavra ou frase inteira.
// Acentos e maiúsculas não contam ("gráfica" casa com "grafica").
export function keywordInText(keyword, text) {
  let word = foldText(keyword).split(/\s+/).join(" ").trim();
  if (!word) return false;
  const prefix = word.endsWith("*");
  if (prefix) word = word.replace(/\*+$/, "").trim();
  if (!word) return false;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
  const tail = prefix ? "" : "(?![\\p{L}\\p{N}_])";
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}${tail}`, "u").test(foldText(text));
}

export function keywordScore(bot, text) {
  const seen = new Set();
  let score = 0;
  for (const keyword of bot?.keywords || []) {
    const key = foldText(keyword).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (keywordInText(keyword, text)) score += 1;
  }
  return score;
}

export function isCoordinatorSmallTalk(text) {
  return SMALL_TALK_RE.test(String(text || "").trim());
}

// Escolhe o especialista pelas palavras-chave de cada bot (mais acertos vence; empate fica com o primeiro da lista).
// Sem acerto, usa o bot reserva (fallbackHandler); sem reserva, devolve null e o coordenador responde.
export function guessSpecialist(text, bots, defaultHandler = "", fallbackHandler = "") {
  const raw = String(text || "");
  if (!raw.trim() || isCoordinatorSmallTalk(raw)) return null;
  let best = null;
  let bestScore = 0;
  for (const bot of bots) {
    if (bot.discordName === defaultHandler) continue;
    const score = keywordScore(bot, raw);
    if (score > bestScore) {
      best = bot;
      bestScore = score;
    }
  }
  if (best) return best;
  const fallback = fallbackHandler ? findBot(bots, fallbackHandler) : null;
  return fallback && fallback.discordName !== defaultHandler ? fallback : null;
}

export function resolveDispatchRoute(answer, text, bots, defaultHandler = "", fallbackHandler = "") {
  const parsed = parseRoute(answer, bots, defaultHandler);
  if (parsed && parsed.discordName !== defaultHandler) return parsed;
  const guessed = guessSpecialist(text, bots, defaultHandler, fallbackHandler);
  if (guessed) return guessed;
  // Pediu encaminhamento para um nome inexistente: não publica a linha "ROUTE:" crua.
  const raw = String(answer || "");
  if (ROUTE_RE.test(raw) || ROUTE_LOOSE_RE.test(raw)) {
    return bots.find((bot) => bot.discordName !== defaultHandler) || null;
  }
  return parsed;
}

export function everyoneRespondsEnabled(config) {
  return config?.everyoneResponds !== false;
}

export function botShouldRespond(bot, { isDm, addressed, defaultHandler, broadcast = false }) {
  if (isDm) return true;
  if (broadcast) return true;
  if (addressed.length) {
    const others = addressed.filter((name) => name !== defaultHandler);
    if (bot.discordName === defaultHandler && others.length) return false;
    return addressed.includes(bot.discordName);
  }
  return bot.discordName === defaultHandler;
}

export function resolveChannelLink(config, discordChannel, discordChannelId = "") {
  const wantedId = String(discordChannelId || "").trim();
  const wanted = normalizeChannelName(discordChannel);
  if ((!wanted || wanted === "dm") && !wantedId) return null;
  for (const link of config.channelLinks || []) {
    const idMatch = wantedId && String(link.discordId || "") === wantedId;
    const nameMatch = wanted && wanted !== "dm" && normalizeChannelName(link.discord) === wanted;
    if (idMatch || nameMatch) {
      return {
        discord: normalizeChannelName(link.discord) || wanted,
        discordId: String(link.discordId || wantedId || ""),
        openbotName: String(link.openbotName).trim(),
        openbotId: String(link.openbotId).trim(),
      };
    }
  }
  return null;
}

export function botsForLinkedChannel(bots, memberIds) {
  if (!memberIds || !memberIds.size) return bots;
  return bots.filter((bot) => memberIds.has(String(bot.agentId)));
}
