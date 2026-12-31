import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaultMessageSync } from "./chat-catalog.js";
import { CONFIG_PATH, DATA_DIR, ROOT, STATUS_INTERVAL_MS, STATUS_PATH } from "./paths.js";
import { normalizeChannelName } from "./routing.js";

const DEFAULT_CHANNEL_SYNC = { enabled: true, apply: false, intervalSec: 8, applyNames: [] };
const TOKEN_ENV_RE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
// Formato de token de bot do Discord: três blocos separados por ponto.
const DISCORD_TOKEN_RE = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/;

// Tira espaços, vazios e repetidos ("Tela" e "tela" contam como um só; fica o primeiro).
function cleanList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  return value
    .map((item) => String(item).trim())
    .filter((item) => {
      const key = item.toLowerCase();
      if (!item || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function validateConfig(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("A configuração precisa ser um objeto JSON.");
  }
  const bots = data.bots;
  if (!Array.isArray(bots) || bots.length === 0) {
    throw new Error("bots.json precisa da lista bots");
  }
  const seenEnv = new Set();
  const seenAgent = new Set();
  const seenNames = new Set();
  for (const bot of bots) {
    if (!bot || typeof bot !== "object") throw new Error("Bot inválido na configuração.");
    for (const key of ["discordName", "tokenEnv", "agentId", "agentName"]) {
      if (typeof bot[key] !== "string" || !bot[key].trim()) {
        throw new Error(`bot sem campo ${key}`);
      }
    }
    const name = bot.discordName.trim().toLowerCase();
    if (seenNames.has(name)) throw new Error("Há nomes de bot duplicados no Discord.");
    seenNames.add(name);
    if (seenEnv.has(bot.tokenEnv)) throw new Error(`tokenEnv repetido: ${bot.tokenEnv}`);
    if (seenAgent.has(bot.agentId)) throw new Error(`agentId repetido: ${bot.agentId}`);
    seenEnv.add(bot.tokenEnv);
    seenAgent.add(bot.agentId);
    if (bot.keywords != null && (!Array.isArray(bot.keywords) || bot.keywords.some((item) => typeof item !== "string"))) {
      throw new Error(`keywords de ${bot.discordName} precisa ser uma lista de textos.`);
    }
  }
  for (const [key, fallback] of [
    ["waitTimeoutSec", 1800],
    ["pollIntervalSec", 2],
  ]) {
    const value = Number(data[key] ?? fallback);
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`${key} precisa ser um número positivo.`);
    }
  }
  const handler = String(data.defaultHandler || bots[0].discordName).trim();
  if (!bots.some((bot) => bot.discordName === handler)) {
    throw new Error("Selecione um bot padrão da lista.");
  }
  const fallback = String(data.fallbackHandler || "").trim();
  if (fallback && !bots.some((bot) => bot.discordName === fallback)) {
    throw new Error("O bot reserva (fallbackHandler) precisa estar na lista de bots.");
  }
  if (data.replyLanguage != null && (typeof data.replyLanguage !== "string" || data.replyLanguage.length > 40)) {
    throw new Error("replyLanguage precisa ser um texto curto, como pt-BR ou en.");
  }
  const links = data.channelLinks || [];
  if (links && !Array.isArray(links)) throw new Error("channelLinks precisa ser uma lista");
  const seenDiscord = new Set();
  for (const link of links) {
    if (!link || typeof link !== "object") throw new Error("channelLinks tem item invalido");
    for (const key of ["discord", "openbotName", "openbotId"]) {
      if (!String(link[key] || "").trim()) throw new Error(`channelLinks sem campo ${key}`);
    }
    const discordName = normalizeChannelName(link.discord);
    const discordKey = String(link.discordId || discordName);
    if (seenDiscord.has(discordKey) || seenDiscord.has(discordName)) {
      throw new Error(`canal Discord repetido: ${discordName}`);
    }
    seenDiscord.add(discordKey);
    seenDiscord.add(discordName);
  }
  return data;
}

export function loadConfig(configPath = CONFIG_PATH) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    const error = new Error(`Não achei ${configPath}. Rode "npm run ui" para criar a configuração pelo painel.`);
    error.code = "CONFIG_MISSING";
    throw error;
  }
  return validateConfig(JSON.parse(raw.replace(/^\uFEFF/, "")));
}

// Primeiro uso: copia o modelo para a pasta de dados. Nunca sobrescreve um bots.json existente.
export function ensureConfigFile({
  configPath = CONFIG_PATH,
  examplePath = path.join(ROOT, "bots.example.json"),
} = {}) {
  if (fs.existsSync(configPath)) return { created: false, configPath };
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.copyFileSync(examplePath, configPath, fs.constants.COPYFILE_EXCL);
  return { created: true, configPath };
}

export function configRevision(data) {
  return crypto.createHash("sha256").update(JSON.stringify(sortValue(data))).digest("hex");
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortValue(value[key])]),
    );
  }
  return value;
}

// No Windows, o rename falha com EPERM/EBUSY enquanto outro processo le o destino.
export function renameWithRetry(from, to, { rename = fs.renameSync, attempts = 10, waitMs = 50 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      if (attempt >= attempts || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}

export function writeJsonAtomic(filePath, data) {
  const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.tmp`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameWithRetry(tmp, filePath);
}

export function saveConfig(data, configPath = CONFIG_PATH) {
  validateConfig(data);
  writeJsonAtomic(configPath, data);
  return data;
}

export function saveConfigSafe(data, { configPath = CONFIG_PATH, expectedRevision = null } = {}) {
  validateConfig(data);
  const previous = fs.existsSync(configPath) ? loadConfig(configPath) : null;
  if (expectedRevision != null && (!previous || configRevision(previous) !== expectedRevision)) {
    throw new Error("O arquivo mudou desde que o painel foi aberto. Recarregue para revisar.");
  }
  if (previous && JSON.stringify(previous) === JSON.stringify(data)) return previous;
  if (previous) writeJsonAtomic(`${configPath.replace(/\.json$/i, "")}.previous.json`, previous);
  writeJsonAtomic(configPath, data);
  return data;
}

export function readGatewayStatus(revision, statusPath = STATUS_PATH) {
  try {
    const data = JSON.parse(fs.readFileSync(statusPath, "utf8"));
    const ageMs = Date.now() - Number(data.updatedAt) * 1000;
    if (data.revision !== revision || ageMs < 0 || ageMs > 3 * STATUS_INTERVAL_MS) return null;
    if (!data.bots || typeof data.bots !== "object") return null;
    if (!Object.values(data.bots).every((value) => typeof value === "boolean")) return null;
    return data.bots;
  } catch {
    return null;
  }
}

export function looksLikeDiscordToken(value) {
  return DISCORD_TOKEN_RE.test(String(value || "").trim());
}

export function isValidTokenEnv(value) {
  return TOKEN_ENV_RE.test(String(value || "").trim());
}

// Arquivo que o painel grava ao colar um token: <pasta de dados>/tokens/<tokenEnv>.token
export function defaultTokenFile(bot, dataDir = DATA_DIR) {
  const name = String(bot?.tokenEnv || "").replace(/[^A-Za-z0-9_]/g, "_");
  return name ? path.join(dataDir, "tokens", `${name}.token`) : null;
}

// Ordem: tokenFile do bots.json, variável <tokenEnv>_FILE, arquivo salvo pelo painel.
export function tokenFileFor(bot, { dataDir = DATA_DIR, env = process.env } = {}) {
  const explicit = String(bot.tokenFile || "").trim();
  if (explicit) return explicit;
  const envPath = String(env[`${bot.tokenEnv}_FILE`] || "").trim();
  if (envPath) return envPath;
  const saved = defaultTokenFile(bot, dataDir);
  return saved && fs.existsSync(saved) ? saved : null;
}

export function readToken(bot, { dataDir = DATA_DIR, env = process.env } = {}) {
  const filePath = tokenFileFor(bot, { dataDir, env });
  if (filePath) {
    const token = fs.readFileSync(filePath, "utf8").trim();
    if (token) return token;
  }
  const token = String(env[bot.tokenEnv] || "").trim();
  if (token) return token;
  throw new Error(
    `Token ausente para ${bot.discordName}: cole o token no painel ou defina ${bot.tokenEnv} / ${bot.tokenEnv}_FILE`,
  );
}

export function tokenPresent(bot, options = {}) {
  try {
    return Boolean(readToken(bot, options));
  } catch {
    return false;
  }
}

// Grava o token só neste computador. Devolve o caminho, nunca o token.
export function saveTokenFile({ tokenEnv, token, dataDir = DATA_DIR }) {
  const name = String(tokenEnv || "").trim();
  if (!isValidTokenEnv(name)) throw new Error("tokenEnv inválido: use letras, números e _.");
  const value = String(token || "").trim();
  if (!looksLikeDiscordToken(value)) throw new Error("Isso não parece um token de bot do Discord.");
  const filePath = defaultTokenFile({ tokenEnv: name }, dataDir);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${name}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${value}\n`, { encoding: "utf8", mode: 0o600 });
  renameWithRetry(tmp, filePath);
  return filePath;
}

export function publicConfig(data, { dataDir = DATA_DIR } = {}) {
  return {
    revision: configRevision(data),
    guildHint: data.guildHint || "",
    waitTimeoutSec: data.waitTimeoutSec || 1800,
    pollIntervalSec: data.pollIntervalSec || 2,
    defaultHandler: data.defaultHandler || data.bots?.[0]?.discordName || "",
    fallbackHandler: data.fallbackHandler || "",
    replyLanguage: data.replyLanguage || "",
    channelLinks: data.channelLinks || [],
    channelSync: data.channelSync || { ...DEFAULT_CHANNEL_SYNC },
    messageSync: data.messageSync || defaultMessageSync(),
    accessControl: data.accessControl || { enabled: false, allowedUserIds: [] },
    debug: Boolean(data.debug),
    everyoneResponds: data.everyoneResponds !== false,
    showThoughts: data.showThoughts !== false,
    discordHistory: data.discordHistory !== false,
    taskThreads: data.taskThreads !== false,
    alerts: data.alerts !== false,
    slashCommands: data.slashCommands !== false,
    bots: (data.bots || []).map((bot) => ({
      discordName: bot.discordName,
      tokenEnv: bot.tokenEnv,
      tokenFile: bot.tokenFile || "",
      agentId: bot.agentId,
      agentName: bot.agentName,
      aliases: bot.aliases || [],
      keywords: bot.keywords || [],
      tokenPresent: tokenPresent(bot, { dataDir }),
    })),
    gateway: readGatewayStatus(configRevision(data)),
  };
}

export function mergePublicConfig(current, incoming) {
  const next = {
    ...current,
    guildHint: incoming.guildHint ?? current.guildHint,
    waitTimeoutSec: Number(incoming.waitTimeoutSec ?? current.waitTimeoutSec),
    pollIntervalSec: Number(incoming.pollIntervalSec ?? current.pollIntervalSec),
    defaultHandler: String(incoming.defaultHandler || current.defaultHandler || current.bots?.[0]?.discordName || ""),
    fallbackHandler: String(incoming.fallbackHandler ?? current.fallbackHandler ?? "").trim(),
    replyLanguage: String(incoming.replyLanguage ?? current.replyLanguage ?? "").trim().slice(0, 40),
    channelLinks: Array.isArray(incoming.channelLinks) ? incoming.channelLinks : current.channelLinks,
    channelSync: incoming.channelSync || current.channelSync || { ...DEFAULT_CHANNEL_SYNC },
    messageSync: incoming.messageSync || current.messageSync || defaultMessageSync(),
    accessControl: incoming.accessControl || current.accessControl || { enabled: false, allowedUserIds: [] },
    debug: incoming.debug ?? current.debug ?? false,
    everyoneResponds: incoming.everyoneResponds ?? current.everyoneResponds ?? true,
    showThoughts: incoming.showThoughts ?? current.showThoughts ?? true,
    discordHistory: incoming.discordHistory ?? current.discordHistory ?? true,
    taskThreads: incoming.taskThreads ?? current.taskThreads ?? true,
    alerts: incoming.alerts ?? current.alerts ?? true,
    slashCommands: incoming.slashCommands ?? current.slashCommands ?? true,
    bots: (incoming.bots || current.bots || []).map((bot, index) => {
      const previous = (current.bots || []).find((item) => item.agentId === bot.agentId) || current.bots?.[index] || {};
      return {
        discordName: String(bot.discordName || "").trim(),
        tokenEnv: String(bot.tokenEnv || previous.tokenEnv || "").trim(),
        tokenFile: String(bot.tokenFile ?? previous.tokenFile ?? "").trim(),
        agentId: String(bot.agentId || "").trim(),
        agentName: String(bot.agentName || "").trim(),
        aliases: Array.isArray(bot.aliases)
          ? bot.aliases.map((alias) => String(alias).trim()).filter(Boolean)
          : previous.aliases || [],
        keywords: Array.isArray(bot.keywords) ? cleanList(bot.keywords) : previous.keywords || [],
      };
    }),
  };
  delete next.revision;
  delete next.gateway;
  return validateConfig(next);
}
