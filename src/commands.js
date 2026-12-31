import { SlashCommandBuilder } from "discord.js";

export const BUTTON_RETRY = "ob:retry";
export const BUTTON_CANCEL = "ob:cancel";
export const BUTTON_NOTE = "ob:note";

export function slashCommandBodies() {
  return [
    new SlashCommandBuilder().setName("status").setDescription("Mostra se os bots e o painel estao no ar").toJSON(),
    new SlashCommandBuilder().setName("agentes").setDescription("Lista os bots e os agentes ligados").toJSON(),
    new SlashCommandBuilder()
      .setName("nota")
      .setDescription("Salva uma nota desta conversa")
      .addStringOption((option) => option.setName("texto").setDescription("O que guardar").setRequired(true))
      .toJSON(),
    new SlashCommandBuilder().setName("git").setDescription("Mostra o estado do repositorio local da ponte").toJSON(),
    new SlashCommandBuilder().setName("lembretes").setDescription("Lista os lembretes salvos neste PC").toJSON(),
    new SlashCommandBuilder()
      .setName("lembrete")
      .setDescription("Cria um lembrete neste PC")
      .addStringOption((option) => option.setName("texto").setDescription("O que lembrar").setRequired(true))
      .addIntegerOption((option) =>
        option.setName("minutos").setDescription("Daqui a quantos minutos").setRequired(true).setMinValue(1).setMaxValue(10080),
      )
      .toJSON(),
  ];
}

export function formatStatusText({ running, bots = {}, panel = false } = {}) {
  const names = Object.keys(bots);
  const online = names.filter((name) => bots[name]);
  const offline = names.filter((name) => !bots[name]);
  const lines = [
    running ? "O servico dos bots esta no ar." : "O servico dos bots nao esta no ar.",
    panel ? "O painel local esta respondendo." : "O painel local nao respondeu.",
    `Online: ${online.length}/${names.length || 0}.`,
  ];
  if (offline.length) lines.push(`Offline: ${offline.join(", ")}.`);
  return lines.join("\n");
}

export function formatAgentsText(bots = []) {
  if (!bots.length) return "Nenhum bot configurado.";
  return bots.map((bot) => `- ${bot.discordName}: ${bot.agentName}`).join("\n");
}

export function parseButtonId(customId) {
  const parts = String(customId || "").split(":");
  if (parts.length < 3 || parts[0] !== "ob") return null;
  const action = `${parts[0]}:${parts[1]}`;
  if (![BUTTON_RETRY, BUTTON_CANCEL, BUTTON_NOTE].includes(action)) return null;
  const messageId = parts.slice(2).join(":");
  if (!messageId) return null;
  return { action, messageId };
}

export function buttonId(action, messageId) {
  return `${action}:${messageId}`.slice(0, 100);
}
