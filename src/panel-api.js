import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { readOpenBotChannels } from "./channels.js";
import { loadConfig, readToken, configRevision } from "./config.js";
import { listLocalAgents } from "./openbot.js";
import { LOCK_PATH, REQUEST_LOG_PATH, STATUS_PATH } from "./paths.js";
import { pidAlive } from "./state.js";

const runFile = promisify(execFile);

async function restartWindowsService() {
  const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "$service = Get-Service -Name 'OpenBotDiscordBridge' -ErrorAction SilentlyContinue",
    "if ($service) { Restart-Service -InputObject $service; Write-Output 'service-restarted' }",
  ].join("; ");
  const { stdout } = await runFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", command], {
    windowsHide: true,
    timeout: 30000,
  });
  return stdout.trim() === "service-restarted";
}

function publicName(value) {
  return String(value || "").trim();
}

export async function listPanelAgents(config) {
  try {
    const agents = await listLocalAgents();
    const mapped = agents
      .map((item) => ({ id: String(item.id || ""), name: publicName(item.name || item.agentName) }))
      .filter((item) => item.id && item.name);
    if (mapped.length) return mapped;
  } catch {
    // fall back to bots.json names
  }
  return (config.bots || []).map((bot) => ({ id: String(bot.agentId), name: publicName(bot.agentName) }));
}

export function listPanelOpenBotChannels() {
  try {
    return readOpenBotChannels().map((channel) => ({ id: channel.id, name: channel.name }));
  } catch {
    return [];
  }
}

export async function listPanelDiscordChannels(config) {
  const bot = (config.bots || []).find((item) => item.discordName === config.defaultHandler) || config.bots?.[0];
  if (!bot) return [];
  let token;
  try {
    token = readToken(bot);
  } catch {
    return [];
  }
  const headers = { Authorization: `Bot ${token}` };
  const guildsResponse = await fetch("https://discord.com/api/v10/users/@me/guilds", { headers });
  if (!guildsResponse.ok) return [];
  const guilds = await guildsResponse.json();
  const hint = String(config.guildHint || "").trim().toLowerCase();
  const guild = (Array.isArray(guilds) ? guilds : []).find((item) => String(item.name || "").toLowerCase() === hint)
    || guilds?.[0];
  if (!guild?.id) return [];
  const channelsResponse = await fetch(`https://discord.com/api/v10/guilds/${guild.id}/channels`, { headers });
  if (!channelsResponse.ok) return [];
  const channels = await channelsResponse.json();
  return (Array.isArray(channels) ? channels : [])
    .filter((channel) => Number(channel.type) === 0)
    .map((channel) => ({ id: String(channel.id), name: publicName(channel.name) }))
    .filter((channel) => channel.id && channel.name);
}

export async function readPanelOptions(configPath, loaders = {}) {
  const config = loadConfig(configPath);
  const agents = await (loaders.listAgents || listPanelAgents)(config);
  const openbotChannels = await (loaders.listOpenBotChannels || listPanelOpenBotChannels)();
  const discordChannels = await (loaders.listDiscordChannels || listPanelDiscordChannels)(config);
  return { agents, openbotChannels, discordChannels };
}

export function readBridgeState({
  lockPath = LOCK_PATH,
  statusPath = STATUS_PATH,
  configPath,
} = {}) {
  let running = false;
  if (fs.existsSync(lockPath)) {
    const pid = Number(fs.readFileSync(lockPath, "utf8").trim());
    running = pidAlive(pid);
  }
  let startedAt = null;
  try {
    const status = JSON.parse(fs.readFileSync(statusPath, "utf8"));
    if (status.startedAt != null) startedAt = Number(status.startedAt);
  } catch {
    startedAt = null;
  }
  if (startedAt == null && fs.existsSync(lockPath)) {
    const stat = fs.statSync(lockPath);
    startedAt = (stat.birthtimeMs || stat.mtimeMs) / 1000;
  }
  return {
    running,
    startedAt,
    configRevision: configRevision(loadConfig(configPath)),
  };
}

export function hasInFlightRequests(requestLogPath = REQUEST_LOG_PATH, maxAgeSec = 1800) {
  if (!fs.existsSync(requestLogPath)) return false;
  const open = new Map();
  const now = Date.now() / 1000;
  for (const line of fs.readFileSync(requestLogPath, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      const key = `${row.discord_message_id || ""}:${row.agent || ""}`;
      if (row.event === "submitted" || row.event === "accepted") {
        open.set(key, Number(row.at) || now);
      }
      if (row.event === "finished" || row.event === "failed") open.delete(key);
    } catch {
      // skip bad lines
    }
  }
  for (const startedAt of open.values()) {
    if (now - startedAt <= maxAgeSec) return true;
  }
  return false;
}

export async function restartBridgeProcess({
  lockPath = LOCK_PATH,
  requestLogPath = REQUEST_LOG_PATH,
} = {}) {
  if (hasInFlightRequests(requestLogPath)) {
    const error = new Error("Há pedido em andamento. Espere terminar para reiniciar.");
    error.status = 409;
    throw error;
  }
  if (process.platform === "win32" && lockPath === LOCK_PATH && await restartWindowsService()) {
    return { ok: true, message: "Servico do bridge reiniciado." };
  }
  if (!fs.existsSync(lockPath)) {
    return { ok: true, message: "Bridge já estava parado. O vigia sobe de novo se estiver ligado." };
  }
  const pid = Number(fs.readFileSync(lockPath, "utf8").trim());
  if (pidAlive(pid) && pid !== process.pid) {
    process.kill(pid);
  }
  return { ok: true, message: "Reinicio solicitado" };
}
