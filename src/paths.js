import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const STATUS_INTERVAL_MS = 5000;
export const HANDLED_LIMIT = 2000;
export const DISCORD_LIMIT = 2000;
export const CHANNEL_HISTORY_LIMIT = 8;
export const CHANNEL_HISTORY_CHARS = 6000;
export const CHANNEL_HISTORY_ITEM_CHARS = 700;
export const UI_HOST = "127.0.0.1";
export const UI_PORT = Number(process.env.OPENBOT_DISCORD_UI_PORT || 8787);

export function defaultUserDataDir({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  if (platform === "win32") {
    return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "OpenBot", "discord-agentes");
  }
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "openbot-discord-agentes");
}

export function resolveDataDir({
  root = ROOT,
  env = process.env,
  exists = (filePath) => fs.existsSync(filePath),
  platform = process.platform,
  home = os.homedir(),
} = {}) {
  const explicit = String(env.OPENBOT_DISCORD_DATA || "").trim();
  if (explicit) return path.resolve(explicit);
  if (exists(path.join(root, "bots.json"))) return root;
  return defaultUserDataDir({ platform, env, home });
}

export function ensureDataDir(dataDir = DATA_DIR) {
  fs.mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

export const DATA_DIR = resolveDataDir();
export const CONFIG_PATH = path.join(DATA_DIR, "bots.json");
export const LOCK_PATH = path.join(DATA_DIR, "bridge.lock");
export const STATUS_PATH = path.join(DATA_DIR, "bridge-status.json");
export const HANDLED_PATH = path.join(DATA_DIR, "handled.json");
export const INBOX_DIR = path.join(DATA_DIR, "inbox");
export const REQUEST_LOG_PATH = path.join(DATA_DIR, "requests.jsonl");
export const LOG_DIR = path.join(DATA_DIR, "logs");
export const APP_LOG_PATH = path.join(LOG_DIR, "bridge.jsonl");
export const SYNC_PATH = path.join(DATA_DIR, "channel-sync.json");
export const SYNC_PREVIEW_PATH = path.join(DATA_DIR, "channel-sync-preview.json");
export const MESSAGE_SYNC_PATH = path.join(DATA_DIR, "message-sync.json");
export const MESSAGE_SYNC_PREVIEW_PATH = path.join(DATA_DIR, "message-sync-preview.json");

// Pasta do OpenBot com Shared/ e Agents/ (onde os agentes gravam arquivos). Mude com OPENBOT_HOME.
export function openbotHomeDir({ env = process.env, home = os.homedir() } = {}) {
  const explicit = String(env.OPENBOT_HOME || "").trim();
  return explicit ? path.resolve(explicit) : path.join(home, "OpenBot");
}

export function automationDir() {
  return (
    process.env.OPENBOT_AUTOMATION_DIR ||
    path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "OpenBot", "automation")
  );
}

export function openbotDbPath() {
  return (
    process.env.OPENBOT_DB ||
    path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "OpenBot", "openbot.db")
  );
}
