import fs from "node:fs";
import { findOpenBotChannel, readOpenBotChannels, sanitizeChannelName } from "./channels.js";
import { SYNC_PATH, SYNC_PREVIEW_PATH } from "./paths.js";
import { writeJsonAtomic } from "./config.js";
import { normalizeChannelName } from "./routing.js";

export function emptySyncState() {
  return {
    previewCompleted: false,
    lastSyncAt: null,
    lastError: null,
    jobs: [],
  };
}

export function loadSyncState(filePath = SYNC_PATH) {
  if (!fs.existsSync(filePath)) return emptySyncState();
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return {
      ...emptySyncState(),
      ...data,
      jobs: Array.isArray(data.jobs) ? data.jobs : [],
    };
  } catch {
    return emptySyncState();
  }
}

export function saveSyncState(state, filePath = SYNC_PATH) {
  writeJsonAtomic(filePath, state);
  return state;
}

export function linkKey(link) {
  return `${link.discordId || normalizeChannelName(link.discord)}::${link.openbotId}`;
}

export function findLink(links, { discordId, discordName, openbotId } = {}) {
  return (links || []).find((link) => {
    if (discordId && link.discordId && String(link.discordId) === String(discordId)) return true;
    if (openbotId && String(link.openbotId) === String(openbotId)) return true;
    if (discordName && normalizeChannelName(link.discord) === normalizeChannelName(discordName)) return true;
    return false;
  }) || null;
}

export function migrateLinks(links, discordChannels, openbotChannels) {
  return (links || []).map((link) => {
    const discord = (discordChannels || []).find(
      (channel) =>
        (link.discordId && String(channel.id) === String(link.discordId)) ||
        normalizeChannelName(channel.name) === normalizeChannelName(link.discord),
    );
    const openbot =
      findOpenBotChannel(openbotChannels, { id: link.openbotId, name: link.openbotName }) || null;
    return {
      discord: discord ? normalizeChannelName(discord.name) : normalizeChannelName(link.discord),
      discordId: discord ? String(discord.id) : String(link.discordId || ""),
      openbotName: openbot ? openbot.name : String(link.openbotName || "").trim(),
      openbotId: openbot ? openbot.id : String(link.openbotId || "").trim(),
    };
  });
}

export function planSync({ links, discordChannels, openbotChannels, jobs }) {
  const actions = [];
  const linkedDiscord = new Set(
    (links || []).flatMap((link) => [String(link.discordId || ""), normalizeChannelName(link.discord)]).filter(Boolean),
  );
  const linkedOpenBot = new Set((links || []).map((link) => String(link.openbotId)));
  const busy = new Set(
    (jobs || [])
      .filter((job) => ["creating", "pending"].includes(job.status))
      .flatMap((job) => [job.discordId, job.openbotId, normalizeChannelName(job.discordName), normalizeChannelName(job.openbotName)])
      .filter(Boolean),
  );

  const claimedDiscordIds = new Set();
  const claimedDiscordNames = new Set();
  const claimedOpenBotIds = new Set();

  for (const channel of openbotChannels || []) {
    if (linkedOpenBot.has(channel.id) || busy.has(channel.id) || busy.has(normalizeChannelName(channel.name))) continue;
    const existingDiscord = (discordChannels || []).find(
      (item) => normalizeChannelName(item.name) === normalizeChannelName(channel.name),
    );
    if (existingDiscord && (linkedDiscord.has(String(existingDiscord.id)) || linkedDiscord.has(normalizeChannelName(existingDiscord.name)))) {
      continue;
    }
    actions.push({
      direction: "openbot-to-discord",
      openbotId: channel.id,
      openbotName: channel.name,
      discordId: existingDiscord ? String(existingDiscord.id) : "",
      discordName: existingDiscord ? existingDiscord.name : channel.name,
      createDiscord: !existingDiscord,
    });
    claimedOpenBotIds.add(channel.id);
    if (existingDiscord) {
      claimedDiscordIds.add(String(existingDiscord.id));
      claimedDiscordNames.add(normalizeChannelName(existingDiscord.name));
    }
  }

  for (const channel of discordChannels || []) {
    if (channel.type && channel.type !== "text") continue;
    const rawName = String(channel.name || "").toLowerCase();
    if (rawName.startsWith("chat-") || rawName.startsWith("historico-")) continue;
    const name = normalizeChannelName(channel.name);
    if (
      linkedDiscord.has(String(channel.id)) ||
      linkedDiscord.has(name) ||
      busy.has(String(channel.id)) ||
      busy.has(name) ||
      claimedDiscordIds.has(String(channel.id)) ||
      claimedDiscordNames.has(name)
    ) {
      continue;
    }
    const existingOpenBot = findOpenBotChannel(openbotChannels, { name: channel.name });
    if (existingOpenBot && (linkedOpenBot.has(existingOpenBot.id) || claimedOpenBotIds.has(existingOpenBot.id))) continue;
    actions.push({
      direction: "discord-to-openbot",
      discordId: String(channel.id),
      discordName: channel.name,
      openbotId: existingOpenBot ? existingOpenBot.id : "",
      openbotName: existingOpenBot ? existingOpenBot.name : sanitizeChannelName(channel.name),
      createOpenBot: !existingOpenBot,
    });
  }
  return actions;
}

export function upsertJob(state, job) {
  const jobs = [...(state.jobs || [])];
  const index = jobs.findIndex((item) => item.id === job.id);
  if (index >= 0) jobs[index] = { ...jobs[index], ...job, updatedAt: Date.now() / 1000 };
  else jobs.push({ ...job, updatedAt: Date.now() / 1000 });
  return { ...state, jobs };
}

export function writePreview(plan, filePath = SYNC_PREVIEW_PATH) {
  writeJsonAtomic(filePath, { at: Date.now() / 1000, actions: plan });
  return plan;
}

export function readOpenBotChannelsSafe(options) {
  try {
    return { ok: true, channels: readOpenBotChannels(options) };
  } catch (err) {
    return { ok: false, error: err, channels: [] };
  }
}
