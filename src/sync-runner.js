import { findOpenBotChannel, readOpenBotChannels, sanitizeChannelName } from "./channels.js";
import { askAgent, automationReady, waitForAnswer } from "./openbot.js";
import { SYNC_PATH } from "./paths.js";
import {
  loadSyncState,
  migrateLinks,
  planSync,
  readOpenBotChannelsSafe,
  saveSyncState,
  upsertJob,
  writePreview,
} from "./sync.js";

function jobId(action) {
  return `${action.direction}:${action.discordId || action.discordName}:${action.openbotId || action.openbotName}`;
}

function parseAgentChannel(answer) {
  const text = String(answer || "");
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const data = JSON.parse(match[0]);
    if (data.openbotId) return { id: String(data.openbotId), name: sanitizeChannelName(data.openbotName || "") };
  } catch {
    return null;
  }
  return null;
}

export async function createOpenBotChannelViaCoordinator({
  coordinator,
  name,
  waitTimeoutSec,
  pollIntervalSec,
  dbPath,
}) {
  if (!automationReady()) {
    const error = new Error("OpenBot fechado ou Local scripts desligado.");
    error.code = "OPENBOT_OFFLINE";
    throw error;
  }
  const safeName = sanitizeChannelName(name);
  const prompt = [
    "Tarefa interna do bridge Discord. Nao e pedido de usuario.",
    "Liste os canais do OpenBot.",
    `Se ainda nao existir um canal chamado exatamente \"${safeName}\", crie esse canal com a ferramenta de criar canal.`,
    "Nao apague, nao arquive e nao renomeie outros canais.",
    'Responda somente JSON: {"openbotId":"...","openbotName":"..."}',
  ].join("\n");
  const deliveryId = await askAgent(
    coordinator.agentId,
    prompt,
    `channel-sync-${safeName}`.slice(0, 128),
  );
  const answer = await waitForAnswer(coordinator.agentId, deliveryId, waitTimeoutSec, pollIntervalSec);
  const parsed = parseAgentChannel(answer);
  const channels = readOpenBotChannels({ dbPath, includeArchived: true });
  const found = findOpenBotChannel(channels, { id: parsed?.id, name: safeName });
  if (!found) throw new Error("Canal OpenBot ainda nao apareceu no banco local.");
  return found;
}

export async function runSyncTick({
  config,
  discordChannels,
  persistLinks,
  createDiscordChannel,
  createOpenBotChannel,
  dbPath,
  statePath = SYNC_PATH,
  now = Date.now(),
}) {
  let state = loadSyncState(statePath);
  const db = readOpenBotChannelsSafe({ dbPath, includeArchived: true });
  if (!db.ok) {
    state = {
      ...state,
      lastSyncAt: now / 1000,
      lastError: "OpenBot fechado ou banco local ausente.",
    };
    saveSyncState(state, statePath);
    return { state, preview: null, applied: [] };
  }

  const activeOpenBot = db.channels.filter((channel) => !channel.archived);
  const migrated = migrateLinks(config.channelLinks || [], discordChannels, db.channels);
  if (JSON.stringify(migrated) !== JSON.stringify(config.channelLinks || [])) {
    persistLinks(migrated);
    config = { ...config, channelLinks: migrated };
  }

  for (const job of resumeCreatingJobs(state)) {
    if (job.status === "creating" || job.status === "pending") {
      state = upsertJob(state, { id: job.id, status: "pending" });
    }
  }

  const plan = planSync({
    links: config.channelLinks || [],
    discordChannels,
    openbotChannels: activeOpenBot,
    jobs: [],
  });

  const apply = Boolean(config.channelSync?.apply);
  const applyNames = new Set(
    (config.channelSync?.applyNames || []).map((name) => String(name).trim().toLowerCase()).filter(Boolean),
  );
  if (!state.previewCompleted || !apply) {
    writePreview(plan);
    state = { ...state, previewCompleted: true, lastSyncAt: now / 1000, lastError: null };
    saveSyncState(state, statePath);
    if (!apply) return { state, preview: plan, applied: [] };
  }

  const applied = [];
  const selected = applyNames.size
    ? plan.filter((action) =>
        [action.discordName, action.openbotName].some((name) => applyNames.has(String(name || "").toLowerCase())),
      )
    : plan;
  for (const action of selected) {
    const already = (config.channelLinks || []).some(
      (link) =>
        (action.discordId && String(link.discordId || "") === String(action.discordId)) ||
        (action.openbotId && String(link.openbotId) === String(action.openbotId)),
    );
    if (already) continue;
    const id = jobId(action);
    state = upsertJob(state, { id, ...action, status: "creating" });
    saveSyncState(state, statePath);
    try {
      let discordId = action.discordId;
      let discordName = action.discordName;
      let openbotId = action.openbotId;
      let openbotName = action.openbotName;
      if (action.direction === "openbot-to-discord" && action.createDiscord) {
        const created = await createDiscordChannel(action.openbotName);
        discordId = String(created.id);
        discordName = created.name;
      }
      if (action.direction === "discord-to-openbot" && action.createOpenBot) {
        const created = await createOpenBotChannel(action.openbotName || action.discordName);
        openbotId = created.id;
        openbotName = created.name;
      }
      if (!discordId || !openbotId) throw new Error("Par incompleto depois da criacao.");
      const nextLinks = [
        ...(config.channelLinks || []).filter(
          (link) => String(link.openbotId) !== String(openbotId) && String(link.discordId || "") !== String(discordId),
        ),
        {
          discord: discordName,
          discordId,
          openbotName,
          openbotId,
        },
      ];
      persistLinks(nextLinks);
      config = { ...config, channelLinks: nextLinks };
      state = upsertJob(state, { id, status: "linked", discordId, openbotId });
      applied.push({ ...action, discordId, openbotId, status: "linked" });
    } catch (err) {
      const pending = err.code === "OPENBOT_OFFLINE" || err.code === "OPENBOT_DB_MISSING";
      state = upsertJob(state, {
        id,
        status: pending ? "pending" : "failed",
        error: String(err.message || err).slice(0, 300),
      });
      state.lastError = String(err.message || err).slice(0, 300);
    }
    saveSyncState(state, statePath);
  }

  state = { ...state, lastSyncAt: now / 1000 };
  saveSyncState(state, statePath);
  return { state, preview: null, applied };
}

export function resumeCreatingJobs(state) {
  return (state.jobs || []).filter((job) => job.status === "creating" || job.status === "pending");
}
