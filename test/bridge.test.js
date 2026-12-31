import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig, readToken, tokenPresent, validateConfig } from "../src/config.js";
import { readChannelHistory } from "../src/history.js";
import { deliveryStatusLabel } from "../src/openbot.js";
import { buildPrompt } from "../src/prompt.js";
import {
  addressedBots,
  botShouldRespond,
  everyoneRespondsEnabled,
  isBroadcast,
  keywordInText,
  labelInText,
  guessSpecialist,
  isCoordinatorSmallTalk,
  parseRoute,
  resolveChannelLink,
  resolveDispatchRoute,
  shouldDispatch,
  stripAllBotMentions,
  stripBotMention,
} from "../src/routing.js";
import { loadHandled, logRequest, safeFilename, saveHandled, splitDiscord } from "../src/state.js";

// Configuração fictícia com 10 bots; não depende do bots.json de quem roda os testes.
const FIXTURE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "bots.json");

const IDS = new Map([
  ["Agente de dados", "1"],
  ["Agente Geral", "2"],
  ["Arquiteto de software", "3"],
  ["Coordenador", "4"],
  ["Programador", "5"],
  ["UIUXAgent", "6"],
  ["TestingAgent", "7"],
  ["GamesSpecialist", "8"],
  ["MarketingSpecialist", "9"],
  ["IT-InfraOps", "10"],
]);

describe("bridge node", () => {
  it("loads the example bots.json", () => {
    const examplePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bots.example.json");
    const data = loadConfig(examplePath);
    assert.equal(data.bots.length, 1);
    assert.equal(data.bots[0].discordName, "Example bot");
    assert.equal((data.channelLinks || []).length, 1);
    assert.equal(data.channelLinks[0].discord, "discord-channel-name");
    assert.equal(data.defaultHandler, "Example bot");
    assert.equal(data.channelSync.apply, false);
    assert.equal(data.accessControl.enabled, true);
    assert.deepEqual(data.accessControl.allowedUserIds, []);
  });

  it("validates the test fixture bots.json", () => {
    const data = loadConfig(FIXTURE_PATH);
    assert.equal(data.bots.length, 10);
    assert.ok(Array.isArray(data.channelLinks));
    assert.equal(data.fallbackHandler, "Agente Geral");
  });

  it("explains how to create a missing bots.json", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-missing-"));
    assert.throws(() => loadConfig(path.join(dir, "bots.json")), (err) => err.code === "CONFIG_MISSING" && /npm run ui/.test(err.message));
  });

  it("strips mentions and splits long Discord text", () => {
    assert.equal(stripBotMention("oi <@123> faz isso", 123), "oi faz isso");
    const longText = "palavra ".repeat(400).trim();
    const chunks = splitDiscord(longText, 80);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((chunk) => chunk.length <= 80));
    assert.equal(chunks.join(" "), longText);
  });

  it("reads a token from file without exposing it in assertions beyond equality", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-token-"));
    const tokenPath = path.join(dir, "token.txt");
    fs.writeFileSync(tokenPath, "secret-token-value\n", "utf8");
    const bot = {
      discordName: "Programador",
      tokenEnv: "DISCORD_TOKEN_PROGRAMADOR",
      tokenFile: tokenPath,
      agentId: "agent-x",
      agentName: "IT Specialist - DEV",
    };
    assert.equal(readToken(bot), "secret-token-value");
    assert.equal(tokenPresent(bot), true);
  });

  it("rejects a missing token", () => {
    const bot = {
      discordName: "Programador",
      tokenEnv: "DISCORD_TOKEN_DOES_NOT_EXIST",
      agentId: "agent-x",
      agentName: "IT Specialist - DEV",
    };
    delete process.env.DISCORD_TOKEN_DOES_NOT_EXIST;
    delete process.env.DISCORD_TOKEN_DOES_NOT_EXIST_FILE;
    assert.throws(() => readToken(bot), /Token ausente/);
  });

  it("routes unmarked, named, mentioned, replied and broadcast messages", () => {
    const bots = loadConfig(FIXTURE_PATH).bots;
    const addressed = addressedBots("ola", [], null, bots, IDS);
    assert.deepEqual(addressed, []);
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Coordenador"), {
        isDm: false,
        addressed,
        defaultHandler: "Coordenador",
      }),
      true,
    );
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Programador"), {
        isDm: false,
        addressed,
        defaultHandler: "Coordenador",
      }),
      false,
    );
    assert.deepEqual(addressedBots("Programador, corrige o script", [], null, bots, IDS), ["Programador"]);
    assert.deepEqual(addressedBots("oi", ["6"], null, bots, IDS), ["UIUXAgent"]);
    assert.deepEqual(addressedBots("continua", [], "2", bots, IDS), ["Agente Geral"]);
    assert.deepEqual(addressedBots("GamesSpecialist, monta uma build", [], null, bots, IDS), ["GamesSpecialist"]);
    assert.deepEqual(addressedBots("InfraOps, confere a rede", [], null, bots, IDS), ["IT-InfraOps"]);
    assert.deepEqual(
      addressedBots("passe pro dev, ai ele responde se e possivel fazer essa aplicacao", [], null, bots, IDS),
      ["Programador"],
    );
    assert.equal(labelInText("dev", "developer tools"), false);
    assert.equal(isBroadcast("@everyone voces devem retornar as respostas", true), true);
    assert.equal(isBroadcast("se quiser @everyone , falem pro coordenador que esta tudo funcionando", true), true);
    assert.equal(isBroadcast("!todos falem o status"), true);
    assert.equal(isBroadcast("todos: confirmem"), true);
    assert.equal(isBroadcast("everyone"), true);
    assert.equal(isBroadcast("ola"), false);
    assert.equal(everyoneRespondsEnabled({}), true);
    assert.equal(everyoneRespondsEnabled({ everyoneResponds: false }), false);
    const live = "se quiser @everyone , falem pro coordenador que esta tudo funcionando";
    const liveAddressed = addressedBots(live, [], null, bots, IDS);
    assert.deepEqual(liveAddressed, ["Coordenador"]);
    for (const bot of bots) {
      assert.equal(
        botShouldRespond(bot, {
          isDm: false,
          addressed: liveAddressed,
          defaultHandler: "Coordenador",
          broadcast: true,
        }),
        true,
      );
    }
    assert.equal(stripAllBotMentions("!todos falem o status", []), "falem o status");
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Programador"), {
        isDm: false,
        addressed: [],
        defaultHandler: "Coordenador",
        broadcast: true,
      }),
      true,
    );
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Programador"), {
        isDm: false,
        addressed: ["Coordenador"],
        defaultHandler: "Coordenador",
        broadcast: true,
      }),
      true,
    );
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Coordenador"), {
        isDm: false,
        addressed: ["Coordenador"],
        defaultHandler: "Coordenador",
        broadcast: true,
      }),
      true,
    );
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Coordenador"), {
        isDm: false,
        addressed: ["Coordenador", "Programador"],
        defaultHandler: "Coordenador",
      }),
      false,
    );
    assert.equal(parseRoute("ROUTE: Programador", bots, "Coordenador").discordName, "Programador");
    assert.equal(parseRoute("ROUTE Programador", bots, "Coordenador").discordName, "Programador");
    assert.equal(parseRoute("ROUTE: dev", bots, "Coordenador").discordName, "Programador");
    assert.equal(parseRoute("Encaminhei ao Programador.", bots, "Coordenador").discordName, "Programador");
    assert.equal(
      parseRoute(
        "Encaminhei ao Programador a revisão do serviço e do roteamento para que o agente chamado responda no Discord. Pedi testes locais sem mensagens reais no canal.",
        bots,
        "Coordenador",
      ).discordName,
      "Programador",
    );
    assert.equal(parseRoute("Olá, Ana.", bots, "Coordenador"), null);
    assert.equal(parseRoute("Mesa", [
      { discordName: "Mesa", agentName: "Desk", aliases: [] },
      { discordName: "Programador", agentName: "Dev", aliases: [] },
    ], "Mesa"), null);
    assert.equal(isCoordinatorSmallTalk("oi"), true);
    assert.equal(isCoordinatorSmallTalk("ok, e sobre o servico subir a interface grafica?"), false);
    assert.equal(guessSpecialist("ok, e sobre o servico subir a interface grafica?", bots).discordName, "UIUXAgent");
    assert.equal(
      guessSpecialist("ok, e as mensagens aleatorias que eu mando? podem ser direcionadas tambem", bots).discordName,
      "Programador",
    );
    assert.equal(guessSpecialist("oi", bots), null);
    assert.equal(resolveDispatchRoute("Olá, Ana.", "bom dia", bots, "Coordenador"), null);
    assert.equal(
      resolveDispatchRoute("O serviço inicia o bridge em segundo plano.", "como sobe o servico?", bots, "Coordenador").discordName,
      "IT-InfraOps",
    );
    assert.equal(
      shouldDispatch({
        botName: "Coordenador",
        defaultHandler: "Coordenador",
        isDm: false,
        addressed: [],
      }),
      true,
    );
    assert.equal(
      shouldDispatch({
        botName: "Coordenador",
        defaultHandler: "Coordenador",
        isDm: false,
        addressed: ["Programador"],
      }),
      false,
    );
    assert.equal(
      shouldDispatch({
        botName: "Programador",
        defaultHandler: "Coordenador",
        isDm: false,
        addressed: ["Programador"],
      }),
      false,
    );
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Programador"), {
        isDm: false,
        addressed: ["Programador"],
        defaultHandler: "Coordenador",
      }),
      true,
    );
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Coordenador"), {
        isDm: false,
        addressed: ["Programador"],
        defaultHandler: "Coordenador",
      }),
      false,
    );
    assert.equal(
      botShouldRespond(bots.find((bot) => bot.discordName === "Coordenador"), {
        isDm: false,
        addressed: ["Coordenador"],
        defaultHandler: "Coordenador",
      }),
      true,
    );
  });

  it("matches configurable keywords by word, phrase or prefix, ignoring accents", () => {
    assert.equal(keywordInText("servico", "Como sobe o SERVIÇO?"), true);
    assert.equal(keywordInText("api", "rapido"), false);
    assert.equal(keywordInText("teste*", "rodem os testes de novo"), true);
    assert.equal(keywordInText("teste*", "contestem"), false);
    assert.equal(keywordInText("desenho tecnico", "faz o desenho   técnico"), true);
    assert.equal(keywordInText("ui/ux", "revisa o ui/ux da tela"), true);
    assert.equal(keywordInText("*", "qualquer coisa"), false);
    assert.equal(keywordInText("", "qualquer coisa"), false);
  });

  it("uses the fallback bot only when configured", () => {
    const data = loadConfig(FIXTURE_PATH);
    const vague = "me explica como isso funciona";
    assert.equal(guessSpecialist(vague, data.bots, "Coordenador", "Agente Geral").discordName, "Agente Geral");
    assert.equal(guessSpecialist(vague, data.bots, "Coordenador"), null);
    assert.equal(guessSpecialist(vague, data.bots, "Coordenador", "Coordenador"), null);
    assert.equal(resolveDispatchRoute("Posso ajudar a organizar isso.", vague, data.bots, "Coordenador"), null);
    assert.equal(isCoordinatorSmallTalk("hello"), true);
    assert.equal(isCoordinatorSmallTalk("Thanks!"), true);
    assert.equal(isCoordinatorSmallTalk("hello, can you fix the bug?"), false);
  });

  it("never publishes a raw ROUTE line that points to an unknown bot", () => {
    const bots = loadConfig(FIXTURE_PATH).bots;
    const routed = resolveDispatchRoute("ROUTE: Bot que nao existe", "me explica isso", bots, "Coordenador");
    assert.ok(routed);
    assert.notEqual(routed.discordName, "Coordenador");
    assert.equal(
      resolveDispatchRoute("ROUTE: Bot que nao existe", "me explica isso", bots, "Coordenador", "Agente Geral").discordName,
      "Agente Geral",
    );
  });

  it("does not dispatch when the default bot is alone in the channel", () => {
    const base = { botName: "Solo", defaultHandler: "Solo", isDm: false, addressed: [] };
    assert.equal(shouldDispatch({ ...base, hasSpecialists: false }), false);
    assert.equal(shouldDispatch(base), true);
  });

  it("answers in the configured language or in the language of the person", () => {
    const bot = { discordName: "Programador", agentName: "IT Specialist - DEV" };
    assert.match(buildPrompt(bot, "Ana", "geral", "hi"), /Responda no idioma da pessoa/);
    assert.match(buildPrompt(bot, "Ana", "geral", "hi", { replyLanguage: "en" }), /Responda em en,/);
    assert.doesNotMatch(buildPrompt(bot, "Ana", "geral", "oi"), /pt-BR/);
  });

  it("persists handled ids across restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-handled-"));
    const filePath = path.join(dir, "handled.json");
    const saved = saveHandled(["Programador:10", "Coordenador:11"], filePath);
    assert.deepEqual(loadHandled(filePath), saved);
    assert.equal(fs.existsSync(`${filePath}.tmp`), false);
  });

  it("logs request metadata without the prompt", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-log-"));
    const filePath = path.join(dir, "requests.jsonl");
    logRequest(
      {
        event: "accepted",
        discord_message_id: "123",
        channel_id: "456",
        channel: "geral",
        agent: "Programador",
        delivery_id: "delivery-1",
        prompt: "private user content",
      },
      filePath,
    );
    const row = JSON.parse(fs.readFileSync(filePath, "utf8"));
    assert.equal(row.delivery_id, "delivery-1");
    assert.equal(row.discord_message_id, "123");
    assert.equal("prompt" in row, false);
  });

  it("maps delivery status labels", () => {
    assert.equal(deliveryStatusLabel("queued"), "na fila");
    assert.equal(deliveryStatusLabel("running"), "trabalhando");
    assert.equal(deliveryStatusLabel("unrecognized"), "trabalhando");
  });

  it("creates handled parent folders and keeps unicode", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-handled-"));
    const filePath = path.join(dir, "state", "handled.json");
    const saved = saveHandled(["Agente Geral:123"], filePath);
    assert.deepEqual(saved, ["Agente Geral:123"]);
    assert.deepEqual(loadHandled(filePath), saved);
  });

  it("lists attachment paths in the prompt", () => {
    const prompt = buildPrompt(
      { discordName: "Programador", agentName: "IT Specialist - DEV" },
      "Ana",
      "geral",
      "(arquivo anexado)",
      { unaddressed: true, attachments: [String.raw`C:\tmp\print.png`] },
    );
    assert.match(prompt, /C:\\tmp\\print\.png/);
    assert.equal(safeFilename("a b.png"), "a_b.png");
    const broadcastPrompt = buildPrompt(
      { discordName: "Programador", agentName: "IT Specialist - DEV" },
      "Ana",
      "geral",
      "falem o status",
      { broadcast: true },
    );
    assert.match(broadcastPrompt, /convocou todos os bots/);
    assert.doesNotMatch(broadcastPrompt, /ROUTE:/);
  });

  it("rejects duplicate agent ids", () => {
    assert.throws(
      () =>
        validateConfig({
          bots: [
            { discordName: "A", tokenEnv: "T1", agentId: "same", agentName: "A" },
            { discordName: "B", tokenEnv: "T2", agentId: "same", agentName: "B" },
          ],
        }),
      /agentId repetido/,
    );
  });

  it("resolves channel links and injects OpenBot history into the prompt", () => {
    const data = loadConfig(FIXTURE_PATH);
    const live = resolveChannelLink(data, "#projeto-site");
    assert.equal(live.openbotName, "Projeto Site");
    assert.equal(resolveChannelLink(data, "geral").openbotName, "TI");
    assert.equal(resolveChannelLink(data, "dm"), null);
    assert.equal(resolveChannelLink(data, "outro-canal"), null);
    const prompt = buildPrompt(
      { discordName: "Agente Geral", agentName: "General Agent" },
      "Ana",
      "projeto-site",
      "resume o projeto",
      {
        unaddressed: true,
        channelLink: live,
        channelHistory: [["Ana", "vamos fechar o instalador"]],
      },
    );
    assert.match(prompt, /Projeto Site/);
    assert.match(prompt, /vamos fechar o instalador/);
    assert.match(prompt, /voltar agora para o Discord/);
  });

  it("reads recent OpenBot channel history from sqlite", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-db-"));
    const dbPath = path.join(dir, "openbot.db");
    const db = new DatabaseSync(dbPath);
    db.exec(
      "CREATE TABLE projection_channel_messages (channel_id TEXT, message_id TEXT, sequence INTEGER, message_json TEXT)",
    );
    const insert = db.prepare("INSERT INTO projection_channel_messages VALUES (?, ?, ?, ?)");
    insert.run(
      "ch1",
      "m1",
      1,
      JSON.stringify({
        author: { kind: "member", name: "Ana" },
        superseded: false,
        message: { text: "pedido antigo", itemType: null },
      }),
    );
    insert.run(
      "ch1",
      "m2",
      2,
      JSON.stringify({
        author: { kind: "agent", name: "DEV" },
        superseded: false,
        message: { text: "comentario interno", itemType: "commentary" },
      }),
    );
    insert.run(
      "ch1",
      "m3",
      3,
      JSON.stringify({
        author: { kind: "agent", name: "DEV" },
        superseded: false,
        message: { text: "instalador pronto", itemType: "final_answer" },
      }),
    );
    db.close();
    assert.deepEqual(readChannelHistory("ch1", { dbPath }), [
      ["Ana", "pedido antigo"],
      ["DEV", "instalador pronto"],
    ]);
  });
});
