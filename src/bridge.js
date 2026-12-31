import fs from "node:fs";
import path from "node:path";
import {
  ActionRowBuilder,
  ActivityType,
  AuditLogEvent,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  GatewayIntentBits,
  OverwriteType,
  Partials,
  PermissionFlagsBits,
  PresenceUpdateStatus,
} from "discord.js";
import { filterSyncDiscordChannels, isAllowedAuthor, privateChannelViewerIds } from "./access.js";
import { readMessageSyncConfig } from "./chat-catalog.js";
import { loadMessageSyncState, messageSyncDiscordIds } from "./message-sync.js";
import { memberAgentIds, readOpenBotChannels } from "./channels.js";
import {
  BUTTON_CANCEL,
  BUTTON_NOTE,
  BUTTON_RETRY,
  buttonId,
  formatAgentsText,
  formatStatusText,
  parseButtonId,
  slashCommandBodies,
} from "./commands.js";
import { configRevision, loadConfig, readToken, saveConfig, writeJsonAtomic } from "./config.js";
import { readDiscordHistory } from "./discord-history.js";
import { readChannelHistory } from "./history.js";
import { localGitSummary } from "./local-git.js";
import { dueReminders, loadReminders, markReminderSent, saveNote, saveReminder } from "./notes.js";
import { defaultOutboundRoots, extractOutboundFiles, stripFileMarkers } from "./outbound-files.js";
import { formatThoughtStatus, readTurnThoughts, showThoughtsEnabled } from "./thoughts.js";
import { askAgent, automationReady, waitForAnswer } from "./openbot.js";
import { createLogger } from "./logger.js";
import { APP_LOG_PATH, ensureDataDir, INBOX_DIR, STATUS_INTERVAL_MS, STATUS_PATH, openbotDbPath } from "./paths.js";
import { buildPrompt } from "./prompt.js";
import { transcribeVoiceFiles } from "./transcribe.js";
import { isVoiceAttachment } from "./voice.js";
import {
  addressedBots,
  botShouldRespond,
  botsForLinkedChannel,
  everyoneRespondsEnabled,
  isBroadcast,
  resolveChannelLink,
  resolveDispatchRoute,
  shouldDispatch,
  stripAllBotMentions,
} from "./routing.js";
import { createOpenBotChannelViaCoordinator, runSyncTick } from "./sync-runner.js";
import { messageNonce, runMessageSyncTick } from "./message-sync-runner.js";
import {
  acquireInstanceLockRetry,
  handledToken,
  loadHandled,
  logRequest,
  safeFilename,
  saveHandled,
  splitDiscord,
} from "./state.js";
import { ensureUiServer } from "./ui-server.js";

const SAFE_MENTIONS = { parse: [], repliedUser: false };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function saveAttachments(message) {
  if (!message.attachments?.size) return [];
  const folder = path.join(INBOX_DIR, String(message.id));
  fs.mkdirSync(folder, { recursive: true });
  const saved = [];
  let index = 0;
  for (const attachment of message.attachments.values()) {
    index += 1;
    let filename = safeFilename(attachment.name || `arquivo-${index}`);
    if (saved.some((existing) => path.basename(existing).toLowerCase() === filename.toLowerCase())) {
      const parsed = path.parse(filename);
      filename = `${parsed.name}-${index}${parsed.ext}`;
    }
    const dest = path.join(folder, filename);
    const response = await fetch(attachment.url);
    if (!response.ok) throw new Error(`falha ao baixar anexo ${filename}`);
    fs.writeFileSync(dest, Buffer.from(await response.arrayBuffer()));
    saved.push(dest);
  }
  return saved;
}

function actionButtons(messageId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(buttonId(BUTTON_RETRY, messageId)).setLabel("Tentar de novo").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(buttonId(BUTTON_CANCEL, messageId)).setLabel("Cancelar").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(buttonId(BUTTON_NOTE, messageId)).setLabel("Salvar nota").setStyle(ButtonStyle.Primary),
  );
}

function threadName(text) {
  const compact = String(text || "pedido").split(/\s+/).join(" ").trim() || "pedido";
  return compact.slice(0, 90);
}

export function shouldMirrorToParent(replyChannelId, parentChannelId) {
  return Boolean(replyChannelId && parentChannelId && String(replyChannelId) !== String(parentChannelId));
}

async function publishAnswer(speaker, message, answer, statusMessage, useStatusMessage, extra = {}) {
  const files = extra.files || [];
  const components = extra.components || [];
  let channel = extra.channel || speaker.channels.cache.get(message.channel.id);
  if (!channel) channel = await speaker.channels.fetch(extra.channelId || message.channel.id);
  const visible = stripFileMarkers(answer) || (files.length ? "Segue o arquivo." : answer);
  const chunks = splitDiscord(visible);
  const firstPayload = { content: chunks[0], allowedMentions: SAFE_MENTIONS, components };
  if (statusMessage && useStatusMessage) {
    await statusMessage.edit(firstPayload);
  } else {
    try {
      const target = await channel.messages.fetch(message.id);
      await target.reply(firstPayload);
    } catch {
      await channel.send(firstPayload);
    }
  }
  for (const chunk of chunks.slice(1)) {
    await channel.send({ content: chunk, allowedMentions: SAFE_MENTIONS });
  }
  if (files.length) {
    await channel.send({ content: "Arquivo:", files, allowedMentions: SAFE_MENTIONS });
  }
}

export async function runBridge() {
  ensureDataDir();
  let config = loadConfig();
  const log = createLogger({ filePath: APP_LOG_PATH, getConfig: () => config });
  const timeoutSec = Number(config.waitTimeoutSec || 1800);
  const pollSec = Number(config.pollIntervalSec || 2);
  const defaultHandler = String(config.defaultHandler || config.bots[0].discordName);
  const reloadConfig = () => {
    try {
      config = loadConfig();
    } catch (err) {
      log.warn(`config: falha ao recarregar (${err.message})`);
    }
    return config;
  };
  const guildIdRaw = String(process.env.DISCORD_GUILD_ID || "").trim();
  const guildId = guildIdRaw || null;

  await acquireInstanceLockRetry();
  try {
    const panel = await ensureUiServer();
    if (panel.owned) log.info(`painel: http://127.0.0.1:${panel.port}`);
    else log.info(`painel: ja estava no ar em http://127.0.0.1:${panel.port}`);
  } catch (err) {
    log.error(`painel: ${err.message}`);
  }

  while (!automationReady()) {
    log.warn("Local scripts ainda nao esta pronto; o painel continua no ar.");
    await sleep(5000);
  }

  const clientsByName = new Map();
  const idsByName = new Map();
  const connected = new Set();
  const revision = configRevision(config);
  let handledItems = loadHandled();
  const handled = new Set(handledItems);
  let syncing = false;

  const jobs = new Map();
  const cancelled = new Set();
  const lastAlertAt = new Map();
  const startedAt = Date.now() / 1000;
  const writeStatus = () => {
    try {
      writeJsonAtomic(STATUS_PATH, {
        revision,
        startedAt,
        updatedAt: Date.now() / 1000,
        bots: Object.fromEntries(config.bots.map((bot) => [bot.discordName, connected.has(bot.discordName)])),
      });
    } catch {
      // status file is diagnostic only
    }
  };
  const statusTimer = setInterval(writeStatus, STATUS_INTERVAL_MS);
  statusTimer.unref?.();

  async function postAlert(channel, text) {
    const key = String(text);
    const now = Date.now();
    if ((lastAlertAt.get(key) || 0) + 60000 > now) return;
    lastAlertAt.set(key, now);
    try {
      await channel.send({ content: text, allowedMentions: SAFE_MENTIONS });
    } catch (err) {
      log.warn(`alerta: ${err.message}`);
    }
  }

  async function handleSlash(interaction) {
    const name = interaction.commandName;
    if (name === "status") {
      let bots = {};
      try {
        bots = JSON.parse(fs.readFileSync(STATUS_PATH, "utf8")).bots || {};
      } catch {
        bots = Object.fromEntries(config.bots.map((bot) => [bot.discordName, connected.has(bot.discordName)]));
      }
      await interaction.reply({
        content: formatStatusText({ running: true, bots, panel: true }),
        ephemeral: true,
      });
      return;
    }
    if (name === "agentes") {
      await interaction.reply({ content: formatAgentsText(config.bots), ephemeral: true });
      return;
    }
    if (name === "nota") {
      saveNote({
        text: interaction.options.getString("texto", true),
        author: interaction.user?.username,
        channel: interaction.channel?.name || "dm",
        messageId: interaction.id,
      });
      await interaction.reply({ content: "Nota salva neste PC.", ephemeral: true });
      return;
    }
    if (name === "git") {
      await interaction.reply({ content: await localGitSummary(), ephemeral: true });
      return;
    }
    if (name === "lembretes") {
      const pending = loadReminders().filter((item) => !item.sent);
      await interaction.reply({
        content: pending.length ? pending.map((item) => `- ${item.text}`).join("\n") : "Nenhum lembrete pendente.",
        ephemeral: true,
      });
      return;
    }
    if (name === "lembrete") {
      const minutes = interaction.options.getInteger("minutos", true);
      saveReminder({
        text: interaction.options.getString("texto", true),
        dueAt: Math.floor(Date.now() / 1000) + minutes * 60,
        channelId: interaction.channelId,
        author: interaction.user?.username,
      });
      await interaction.reply({ content: `Lembrete salvo para daqui a ${minutes} minuto(s).`, ephemeral: true });
    }
  }

  function remember(botName, messageId) {
    const token = handledToken(botName, messageId);
    if (handled.has(token)) return;
    handled.add(token);
    handledItems.push(token);
    handledItems = saveHandled(handledItems);
  }

  async function askAndWait(botCfg, prompt, messageId, channelId, channelName, onStatus = null) {
    const clientMessageId = `discord-${botCfg.agentId}-${messageId}`.slice(0, 128);
    const started = Date.now();
    logRequest({
      event: "submitted",
      at: Math.floor(Date.now() / 1000),
      discord_message_id: String(messageId),
      channel_id: String(channelId),
      channel: channelName,
      agent: botCfg.discordName,
    });
    const deliveryId = await askAgent(botCfg.agentId, prompt, clientMessageId);
    logRequest({
      event: "accepted",
      at: Math.floor(Date.now() / 1000),
      discord_message_id: String(messageId),
      channel_id: String(channelId),
      channel: channelName,
      agent: botCfg.discordName,
      delivery_id: deliveryId,
    });
    const answer = await waitForAnswer(botCfg.agentId, deliveryId, timeoutSec, pollSec, async (delivery) => {
      if (!showThoughtsEnabled(config) || typeof onStatus !== "function") return;
      const thoughts = readTurnThoughts(delivery.turnId);
      if (!thoughts.length) return;
      await onStatus(formatThoughtStatus(botCfg.discordName, thoughts));
    });
    logRequest({
      event: "finished",
      at: Math.floor(Date.now() / 1000),
      discord_message_id: String(messageId),
      channel_id: String(channelId),
      channel: channelName,
      agent: botCfg.discordName,
      delivery_id: deliveryId,
      elapsed_sec: Number(((Date.now() - started) / 1000).toFixed(1)),
      status:
        !answer.startsWith("Nao consegui") && !answer.startsWith("O agente ainda")
          ? "completed"
          : "needs_attention",
    });
    return answer;
  }

  function makeClient(botCfg) {
    const client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
      ],
      partials: [Partials.Channel, Partials.Message],
    });
    clientsByName.set(botCfg.discordName, client);

    client.once("clientReady", async () => {
      idsByName.set(botCfg.discordName, client.user.id);
      connected.add(botCfg.discordName);
      writeStatus();
      log.info(`online: ${botCfg.discordName} (${client.user.tag})`);
      await client.user.setPresence({
        status: PresenceUpdateStatus.Online,
        activities: [{ name: "mensagens no canal", type: ActivityType.Listening }],
      });
    });

    client.on("messageCreate", async (message) => {
      if (!client.user) return;
      if (message.author?.bot) return;
      reloadConfig();
      if (!isAllowedAuthor(config, message.author?.id)) return;
      if (guildId && (!message.guild || message.guild.id !== guildId)) return;
      const isDm = !message.guild;
      let replyAuthorId = null;
      if (message.reference?.messageId) {
        try {
          const resolved =
            message.reference.resolved ||
            (await message.channel.messages.fetch(message.reference.messageId));
          replyAuthorId = resolved?.author?.id || null;
        } catch {
          replyAuthorId = message.mentions.repliedUser?.id || null;
        }
      }
      const mentionEveryone = Boolean(message.mentions?.everyone) || Boolean(message.mentionEveryone);
      const broadcast = !isDm && everyoneRespondsEnabled(config) && isBroadcast(message.content, mentionEveryone);
      const channelLinkPreview = isDm
        ? null
        : resolveChannelLink(config, String(message.channel.name || ""), message.channel.id);
      let channelBots = config.bots;
      if (channelLinkPreview) {
        try {
          const openbot = readOpenBotChannels({ includeArchived: true }).find(
            (item) => item.id === channelLinkPreview.openbotId,
          );
          channelBots = botsForLinkedChannel(config.bots, memberAgentIds(openbot));
        } catch {
          channelBots = config.bots;
        }
      }
      if (!channelBots.some((bot) => bot.discordName === botCfg.discordName)) return;
      const addressed = addressedBots(
        message.content,
        [...message.mentions.users.keys()],
        replyAuthorId,
        channelBots,
        idsByName,
      );
      if (botCfg.discordName === defaultHandler && !isDm) {
        log.debug(
          `listener: ${idsByName.size} bots canal=#${message.channel.name || "dm"} broadcast=${broadcast} addressed=${addressed.join(",") || "-"}`,
        );
        if (broadcast) {
          log.info(`broadcast: ${channelBots.length} bots canal=#${message.channel.name || "dm"}`);
        }
      }
      if (
        !botShouldRespond(botCfg, {
          isDm,
          addressed,
          defaultHandler,
          broadcast,
        })
      ) {
        return;
      }
      const handleKey = handledToken(botCfg.discordName, message.id);
      if (handled.has(handleKey)) return;
      let text = stripAllBotMentions(message.content, [...idsByName.values(), client.user.id]);
      let attachments = [];
      try {
        attachments = await saveAttachments(message);
      } catch (err) {
        await message.reply({
          content: `Nao consegui salvar o anexo: ${err.message}`,
          allowedMentions: SAFE_MENTIONS,
        });
        return;
      }
      if (!text && !attachments.length) {
        await message.reply({
          content: "Mande o pedido na mensagem.",
          allowedMentions: SAFE_MENTIONS,
        });
        return;
      }
      if (!text) text = "(arquivo anexado)";
      const channelName = message.channel.name || "dm";
      const channelLink = isDm ? null : resolveChannelLink(config, String(channelName), message.channel.id);
      const channelHistory = channelLink ? readChannelHistory(channelLink.openbotId) : [];
      const discordHistory =
        config.discordHistory === false ? [] : await readDiscordHistory(message.channel, { excludeId: message.id });
      const voiceFiles = [...(message.attachments?.values() || [])]
        .map((attachment, index) => (isVoiceAttachment(attachment) ? attachments[index] : null))
        .filter(Boolean);
      let voiceTranscripts = [];
      if (voiceFiles.length) {
        try {
          voiceTranscripts = await transcribeVoiceFiles(voiceFiles);
          const heard = voiceTranscripts.filter(Boolean).length;
          log.info(`audio: ${heard}/${voiceFiles.length} transcrito(s)`);
        } catch (err) {
          log.warn(`audio: ${err.message}`);
          voiceTranscripts = voiceFiles.map(() => "");
        }
      }
      const dispatch = shouldDispatch({
        botName: botCfg.discordName,
        defaultHandler,
        isDm,
        broadcast,
        addressed,
        hasSpecialists: channelBots.some((bot) => bot.discordName !== defaultHandler),
      });
      const prompt = buildPrompt(botCfg, String(message.author), String(channelName), text, {
        unaddressed: !addressed.length && !isDm && !broadcast,
        dispatch,
        broadcast,
        bots: channelBots,
        attachments,
        channelLink,
        channelHistory,
        discordHistory,
        voiceFiles,
        voiceTranscripts,
        replyLanguage: config.replyLanguage || "",
      });
      const linkedName = channelLink?.openbotName || "-";
      log.info(
        `pedido: ${botCfg.discordName} canal=#${channelName} openbot=${linkedName} autor=${message.author.tag}`,
      );
      let speaker = client;
      let speakerCfg = botCfg;
      let statusMessage = null;
      let parentStatusMessage = null;
      let answer = "";
      let replyChannel = message.channel;
      try {
        if (
          config.taskThreads !== false &&
          !broadcast &&
          message.guild &&
          message.channel?.type === ChannelType.GuildText &&
          typeof message.startThread === "function"
        ) {
          try {
            replyChannel = await message.startThread({
              name: threadName(text),
              autoArchiveDuration: 1440,
              reason: "Pedido OpenBot",
            });
          } catch (err) {
            log.warn(`thread: ${err.message}`);
            replyChannel = message.channel;
          }
        }
        const mirrorParent = shouldMirrorToParent(replyChannel.id, message.channel.id);
        if (message.channel.sendTyping) await message.channel.sendTyping();
        if (replyChannel.sendTyping) await replyChannel.sendTyping();
        const received = broadcast
          ? `Recebi a convocação geral. ${botCfg.discordName} está analisando o pedido…`
          : `Recebi. ${botCfg.discordName} está analisando o pedido…`;
        parentStatusMessage = await message.reply({
          content: received,
          allowedMentions: SAFE_MENTIONS,
        });
        statusMessage = parentStatusMessage;
        if (mirrorParent) {
          statusMessage = await replyChannel.send({
            content: received,
            allowedMentions: SAFE_MENTIONS,
          });
        }
        const showStatus = async (content) => {
          for (const target of [parentStatusMessage, statusMessage]) {
            if (!target) continue;
            try {
              await target.edit({ content, allowedMentions: SAFE_MENTIONS });
            } catch {
              // Discord can refuse an edit if the message was deleted
            }
          }
        };
        answer = await askAndWait(botCfg, prompt, message.id, message.channel.id, channelName, showStatus);
        if (dispatch) {
          const routed = resolveDispatchRoute(answer, text, channelBots, defaultHandler, config.fallbackHandler || "");
          if (routed && routed.discordName !== defaultHandler) {
            speakerCfg = routed;
            speaker = clientsByName.get(routed.discordName) || client;
            const specialistPrompt = buildPrompt(
              routed,
              String(message.author),
              String(channelName),
              text,
              {
                unaddressed: true,
                attachments,
                channelLink,
                channelHistory,
                discordHistory,
                voiceFiles,
                voiceTranscripts,
                replyLanguage: config.replyLanguage || "",
              },
            );
            log.info(`rota: ${defaultHandler} -> ${routed.discordName} canal=#${channelName}`);
            await showStatus(`Pedido encaminhado para ${routed.discordName}; aguardando resposta…`);
            remember(routed.discordName, message.id);
            answer = await askAndWait(
              routed,
              specialistPrompt,
              message.id,
              message.channel.id,
              channelName,
              showStatus,
            );
          }
        }
      } catch (err) {
        answer = `Falha ao falar com o OpenBot: ${err.message}`;
        log.error(`erro: ${speakerCfg.discordName}: ${err.message}`);
        logRequest({
          event: "failed",
          at: Math.floor(Date.now() / 1000),
          discord_message_id: String(message.id),
          channel_id: String(message.channel.id),
          channel: channelName,
          agent: speakerCfg.discordName,
          error: String(err.message).slice(0, 500),
        });
      }
      if (cancelled.has(String(message.id))) {
        remember(botCfg.discordName, message.id);
        return;
      }
      if (config.alerts !== false && /ainda esta trabalhando|Falha ao falar|Nao consegui concluir/i.test(answer)) {
        await postAlert(message.channel, `Pedido travou ou falhou com ${speakerCfg.discordName} em #${channelName}.`);
      }
      const files = extractOutboundFiles(answer, { roots: defaultOutboundRoots() });
      jobs.set(String(message.id), {
        prompt,
        botCfg: speakerCfg,
        channelId: String(replyChannel.id),
        channelName,
        text,
        author: String(message.author),
      });
      try {
        const mirrorParent = shouldMirrorToParent(replyChannel.id, message.channel.id);
        await publishAnswer(speaker, message, answer, statusMessage, speaker === client, {
          files,
          channel: replyChannel,
          channelId: replyChannel.id,
          components: [actionButtons(message.id)],
        });
        if (mirrorParent) {
          await publishAnswer(speaker, message, answer, parentStatusMessage, speaker === client, {
            files,
            channel: message.channel,
            channelId: message.channel.id,
            components: [actionButtons(message.id)],
          });
        }
        if (speaker !== client) {
          const routedNote = `${speakerCfg.discordName} respondeu abaixo.`;
          for (const target of [parentStatusMessage, statusMessage]) {
            if (!target) continue;
            try {
              await target.edit({
                content: routedNote,
                allowedMentions: SAFE_MENTIONS,
              });
            } catch {
              // the specialist reply is the visible answer
            }
          }
        }
      } catch (err) {
        log.error(`erro publicando resposta de ${speakerCfg.discordName}: ${err.message}`);
        return;
      }
      remember(botCfg.discordName, message.id);
      if (speakerCfg.discordName !== botCfg.discordName) {
        remember(speakerCfg.discordName, message.id);
      }
    });

    client.on("interactionCreate", async (interaction) => {
      try {
        reloadConfig();
        if (!isAllowedAuthor(config, interaction.user?.id)) {
          if (interaction.isRepliable()) {
            await interaction.reply({ content: "Este bot so aceita pedidos de IDs autorizados.", ephemeral: true });
          }
          return;
        }
        if (interaction.isChatInputCommand() && botCfg.discordName === defaultHandler) {
          await handleSlash(interaction);
          return;
        }
        if (!interaction.isButton()) return;
        const parsed = parseButtonId(interaction.customId);
        if (!parsed) return;
        const job = jobs.get(parsed.messageId);
        if (parsed.action === BUTTON_CANCEL) {
          cancelled.add(parsed.messageId);
          await interaction.reply({ content: "Pedido cancelado neste Discord. O agente no OpenBot pode ainda terminar.", ephemeral: true });
          return;
        }
        if (parsed.action === BUTTON_NOTE) {
          const source = job?.text || interaction.message?.content || "";
          saveNote({
            text: source,
            author: interaction.user?.username,
            channel: interaction.channel?.name || "dm",
            messageId: parsed.messageId,
          });
          await interaction.reply({ content: "Nota salva neste PC.", ephemeral: true });
          return;
        }
        if (parsed.action === BUTTON_RETRY) {
          if (!job) {
            await interaction.reply({ content: "Nao achei o pedido original para repetir.", ephemeral: true });
            return;
          }
          cancelled.delete(parsed.messageId);
          await interaction.reply({ content: `Repetindo com ${job.botCfg.discordName}…`, ephemeral: true });
          const answer = await askAndWait(job.botCfg, job.prompt, `${parsed.messageId}-retry`, job.channelId, job.channelName);
          const files = extractOutboundFiles(answer, { roots: defaultOutboundRoots() });
          const channel = interaction.channel;
          await channel.send({
            content: stripFileMarkers(answer) || answer,
            files,
            allowedMentions: SAFE_MENTIONS,
            components: [actionButtons(parsed.messageId)],
          });
        }
      } catch (err) {
        log.error(`interacao: ${err.message}`);
      }
    });

    client.on("shardDisconnect", async () => {
      connected.delete(botCfg.discordName);
      writeStatus();
      if (config.alerts === false || botCfg.discordName !== defaultHandler) return;
      const guild = client.guilds.cache.first();
      const channel = guild?.channels.cache.find((item) => item.type === ChannelType.GuildText);
      if (channel) await postAlert(channel, `O bot ${botCfg.discordName} desconectou do Discord.`);
    });

    if (botCfg.discordName === defaultHandler) {
      client.on("channelCreate", async (channel) => {
        if (!channel.guild || channel.type !== ChannelType.GuildText) return;
        reloadConfig();
        if (config.channelSync?.enabled === false) return;
        try {
          await syncOnce(channel.guild);
        } catch (err) {
          log.error(`sync: ${err.message}`);
        }
      });
    }

    return client;
  }

  async function listDiscordTextChannels(guild) {
    const channels = await guild.channels.fetch();
    const creators = new Map();
    if (config.accessControl?.enabled) {
      try {
        const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.ChannelCreate, limit: 20 });
        for (const entry of logs.entries.values()) {
          if (entry.targetId) creators.set(String(entry.targetId), String(entry.executorId || ""));
        }
      } catch (err) {
        log.warn(`sync: auditoria indisponivel (${err.message})`);
      }
    }
    return [...channels.values()]
      .filter((channel) => channel && channel.type === ChannelType.GuildText)
      .map((channel) => ({
        id: String(channel.id),
        name: channel.name,
        type: "text",
        createdBy: creators.get(String(channel.id)) || "",
        everyoneCanView: Boolean(channel.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)),
      }));
  }

  async function createPrivateDiscordChannel(guild, name, { reuseByName = true } = {}) {
    const coordinatorId = idsByName.get(defaultHandler);
    const overwrites = [
      { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel], type: OverwriteType.Role },
    ];
    for (const botId of idsByName.values()) {
      overwrites.push({
        id: botId,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
        type: OverwriteType.Member,
      });
    }
    for (const userId of privateChannelViewerIds(config, guild.ownerId)) {
      overwrites.push({
        id: userId,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
        type: OverwriteType.Member,
      });
    }
    const wanted = String(name || "canal")
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, "-")
      .replace(/-+/g, "-")
      .slice(0, 90);
    const existing = reuseByName
      ? [...(await guild.channels.fetch()).values()].find(
          (channel) => channel && channel.type === ChannelType.GuildText && channel.name === wanted,
        )
      : null;
    if (existing) return existing;
    const created = await guild.channels.create({
      name: wanted,
      type: ChannelType.GuildText,
      permissionOverwrites: overwrites,
      reason: "Sincronizacao OpenBot",
    });
    if (coordinatorId) log.info(`sync: canal Discord privado ${created.name}`);
    return created;
  }

  let messageSyncing = false;
  async function messageSyncOnce(guild) {
    if (messageSyncing) return;
    messageSyncing = true;
    try {
      reloadConfig();
      if (!readMessageSyncConfig(config).enabled) return;
      const discordChannels = await listDiscordTextChannels(guild);
      const coordinator = clientsByName.get(defaultHandler);
      const result = await runMessageSyncTick({
        config,
        dbPath: openbotDbPath(),
        discordChannels,
        createDiscordChannel: (name) => createPrivateDiscordChannel(guild, name, { reuseByName: false }),
        createDiscordThread: async (parentId, name) => {
          const client = clientsByName.get(defaultHandler);
          const parent = await client.channels.fetch(parentId);
          return parent.threads.create({ name: String(name || "conversa").slice(0, 90), reason: "Sincronizacao de chat OpenBot" });
        },
        postMessage: async ({ record, speaker, content, message, index = 0, files = [] }) => {
          const client = clientsByName.get(speaker?.discordName) || coordinator;
          const channel = await client.channels.fetch(record.discordId);
          const payload = { content, allowedMentions: SAFE_MENTIONS, nonce: messageNonce(message.id, index, content), enforceNonce: true };
          if (files.length) payload.files = files;
          return channel.send(payload);
        },
        editMessage: async ({ record, speaker, previous, chunks }) => {
          const client = clientsByName.get(speaker?.discordName) || coordinator;
          const channel = await client.channels.fetch(record.discordId);
          const ids = [...(previous.discordIds || [])];
          for (let i = 0; i < chunks.length; i += 1) {
            if (ids[i]) {
              const message = await channel.messages.fetch(ids[i]);
              await message.edit({ content: chunks[i], allowedMentions: SAFE_MENTIONS });
            } else {
              const created = await channel.send({ content: chunks[i], allowedMentions: SAFE_MENTIONS });
              ids.push(String(created.id));
            }
          }
          for (const extra of ids.slice(chunks.length)) {
            const message = await channel.messages.fetch(extra);
            await message.delete();
          }
          return { discordIds: ids.slice(0, chunks.length) };
        },
        deleteMessage: async ({ record, speaker, previous }) => {
          const client = clientsByName.get(speaker?.discordName) || coordinator;
          const channel = await client.channels.fetch(record.discordId);
          for (const id of previous.discordIds || []) {
            const message = await channel.messages.fetch(id);
            await message.delete();
          }
        },
      });
      if (result.preview && !config.messageSync?.apply) {
        log.info(`chats: previa com ${result.preview.chats.length} chat(s); apply=false`);
      }
      for (const item of result.applied) {
        log.info(`chats: ${item.type} ${item.chat}`);
      }
    } finally {
      messageSyncing = false;
    }
  }

  async function syncOnce(guild) {
    if (syncing) return;
    syncing = true;
    try {
      reloadConfig();
      if (config.channelSync?.enabled === false) return;
      const coordinator = config.bots.find((bot) => bot.discordName === defaultHandler);
      let excludedIds = [];
      try {
        excludedIds = messageSyncDiscordIds(loadMessageSyncState());
      } catch (err) {
        log.error(`chats: ${err.message}`);
        return;
      }
      const discordChannels = filterSyncDiscordChannels(
        config,
        await listDiscordTextChannels(guild),
        [...idsByName.values()],
        excludedIds,
      );
      const result = await runSyncTick({
        config,
        discordChannels,
        persistLinks: (links) => {
          const next = { ...loadConfig(), channelLinks: links };
          saveConfig(next);
          config = next;
        },
        createDiscordChannel: (name) => createPrivateDiscordChannel(guild, name),
        createOpenBotChannel: (name) =>
          createOpenBotChannelViaCoordinator({
            coordinator,
            name,
            waitTimeoutSec: timeoutSec,
            pollIntervalSec: pollSec,
          }),
      });
      if (result.preview) {
        log.info(`sync: previa com ${result.preview.length} acao(oes); apply=${Boolean(config.channelSync?.apply)}`);
      }
      for (const item of result.applied) {
        log.info(`sync: ${item.direction} ${item.discordName} <-> ${item.openbotName}`);
      }
    } finally {
      syncing = false;
    }
  }

  const starters = [];
  for (const botCfg of config.bots) {
    const token = readToken(botCfg);
    const client = makeClient(botCfg);
    starters.push(client.login(token));
  }
  await Promise.all(starters);
  const coordinatorClient = clientsByName.get(defaultHandler);
  const guild =
    (guildId && coordinatorClient.guilds.cache.get(guildId)) || coordinatorClient.guilds.cache.first();
  reloadConfig();
  log.info(`threads: ${config.taskThreads === false ? "desligadas" : "ligadas"}`);
  if (guild && config.slashCommands !== false) {
    try {
      await coordinatorClient.application.commands.set(slashCommandBodies(), guild.id);
      log.info("comandos: /status /agentes /nota /git /lembretes /lembrete");
    } catch (err) {
      log.warn(`comandos: ${err.message}`);
    }
  }
  if (guild) {
    await syncOnce(guild);
    const intervalMs = Math.max(5, Number(config.channelSync?.intervalSec || 8)) * 1000;
    setInterval(() => {
      syncOnce(guild).catch((err) => log.error(`sync: ${err.message}`));
    }, intervalMs).unref?.();
    await messageSyncOnce(guild).catch((err) => log.error(`chats: ${err.message}`));
    const chatIntervalMs = Math.max(8, Number(config.messageSync?.intervalSec || 15)) * 1000;
    setInterval(() => {
      messageSyncOnce(guild).catch((err) => log.error(`chats: ${err.message}`));
    }, chatIntervalMs).unref?.();
    setInterval(() => {
      for (const item of dueReminders()) {
        const channel = guild.channels.cache.get(item.channelId) || guild.channels.cache.find((entry) => entry.type === ChannelType.GuildText);
        if (!channel) continue;
        channel
          .send({ content: `Lembrete: ${item.text}`, allowedMentions: SAFE_MENTIONS })
          .then(() => markReminderSent(item.id))
          .catch((err) => log.warn(`lembrete: ${err.message}`));
      }
    }, 30000).unref?.();
  }
  while (true) await sleep(60_000);
}
