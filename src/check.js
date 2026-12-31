import fs from "node:fs";
import { createRequire } from "node:module";
import { loadConfig, tokenPresent } from "./config.js";
import { readChannelHistory } from "./history.js";
import { automationReady, listLocalAgents } from "./openbot.js";
import { openbotDbPath } from "./paths.js";
import { normalizeChannelName } from "./routing.js";
import { transcriberReady } from "./transcribe.js";

const require = createRequire(import.meta.url);

export async function runCheck({ log = console.log } = {}) {
  const config = loadConfig();
  log(`bots: ${config.bots.length}`);
  const links = config.channelLinks || [];
  log(`canais vinculados: ${links.length}`);
  const dbOk = fs.existsSync(openbotDbPath());
  log(`historico OpenBot: ${dbOk ? "ok" : "FALTA"}`);
  for (const link of links) {
    const history = dbOk ? readChannelHistory(String(link.openbotId)) : [];
    log(
      `  #${normalizeChannelName(String(link.discord))} -> ${link.openbotName} (${history.length} msg recente(s))`,
    );
  }
  const missingTokens = [];
  for (const bot of config.bots) {
    const present = tokenPresent(bot);
    log(`  token ${bot.discordName}: ${present ? "ok" : "FALTA"} (${bot.tokenEnv})`);
    if (!present) missingTokens.push(bot.discordName);
  }
  let localOk = false;
  let allowed = new Set();
  if (!automationReady()) {
    log("local scripts: FALTA (nenhum agente com Local scripts ligado)");
  } else {
    try {
      const agents = await listLocalAgents();
      allowed = new Set(agents.map((item) => String(item.id)));
      log(`local scripts: ok (${agents.length} agente(s) liberado(s))`);
      localOk = true;
    } catch (err) {
      log(`local scripts: erro (${err.message})`);
    }
  }
  const missingAgents = [];
  if (localOk) {
    for (const bot of config.bots) {
      if (!allowed.has(bot.agentId)) {
        missingAgents.push(bot.discordName);
        log(`  agente ${bot.discordName}: Local scripts desligado`);
      } else {
        log(`  agente ${bot.discordName}: ok -> ${bot.agentName}`);
      }
    }
  }
  let discordOk = false;
  try {
    const discord = require("discord.js");
    log(`discord.js: ok (${discord.version || "instalado"})`);
    discordOk = true;
  } catch {
    log("discord.js: FALTA (npm install)");
  }
  log(`transcritor: ${transcriberReady() ? "ok" : "FALTA"}`);
  if (missingTokens.length || !localOk || missingAgents.length || !discordOk) return 1;
  return 0;
}
