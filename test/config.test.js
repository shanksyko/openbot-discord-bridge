import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  configRevision,
  defaultTokenFile,
  ensureConfigFile,
  looksLikeDiscordToken,
  mergePublicConfig,
  publicConfig,
  readGatewayStatus,
  readToken,
  renameWithRetry,
  saveConfig,
  saveConfigSafe,
  saveTokenFile,
  tokenFileFor,
  tokenPresent,
  validateConfig,
} from "../src/config.js";
import { defaultMessageSync, readMessageSyncConfig } from "../src/chat-catalog.js";
import { defaultVaultDir } from "../src/vault-sync.js";

// Valor falso com o formato de token do Discord (três blocos separados por ponto).
const FAKE_TOKEN = `${"A".repeat(24)}.${"B".repeat(6)}.${"C".repeat(27)}`;
const EXAMPLE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bots.example.json");

function oneBot(extra = {}) {
  return {
    defaultHandler: "Example",
    waitTimeoutSec: 60,
    pollIntervalSec: 1,
    channelLinks: [],
    bots: [{ discordName: "Example", tokenEnv: "TOKEN_EXAMPLE", agentId: "example", agentName: "Agent", ...extra }],
  };
}

describe("config node", () => {
  it("saves valid json atomically", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-config-"));
    const target = path.join(dir, "bots.json");
    const data = {
      defaultHandler: "Example",
      bots: [
        {
          discordName: "Example",
          tokenEnv: "TOKEN_X",
          tokenFile: "C:/private/token",
          agentId: "agent-x",
          agentName: "Example",
        },
      ],
      channelLinks: [],
    };
    saveConfig(data, target);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), data);
    assert.equal(fs.existsSync(`${target}.tmp`), false);
  });

  it("keeps existing tokenFile when the panel saves public fields", () => {
    const current = {
      defaultHandler: "Programador",
      waitTimeoutSec: 1800,
      pollIntervalSec: 2,
      channelLinks: [],
      bots: [
        {
          discordName: "Programador",
          tokenEnv: "DISCORD_TOKEN_PROGRAMADOR",
          tokenFile: "C:/vault/token",
          agentId: "agent-x",
          agentName: "IT Specialist - DEV",
          aliases: ["dev"],
        },
      ],
    };
    const next = mergePublicConfig(current, {
      ...current,
      bots: [
        {
          discordName: "Programador",
          tokenEnv: "DISCORD_TOKEN_PROGRAMADOR",
          tokenFile: "C:/vault/token",
          agentId: "agent-x",
          agentName: "IT Specialist - DEV",
          aliases: ["dev", "programador"],
          tokenPresent: true,
        },
      ],
    });
    assert.equal(next.bots[0].tokenFile, "C:/vault/token");
    assert.deepEqual(next.bots[0].aliases, ["dev", "programador"]);
    assert.equal("tokenPresent" in next.bots[0], false);
    assert.equal(mergePublicConfig(current, { ...current, everyoneResponds: false }).everyoneResponds, false);
    assert.equal(mergePublicConfig(current, current).everyoneResponds, true);
  });

  it("keeps a backup and rejects a stale panel revision", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-safe-"));
    const target = path.join(dir, "bots.json");
    const first = {
      defaultHandler: "Example",
      waitTimeoutSec: 1800,
      pollIntervalSec: 2,
      channelLinks: [],
      bots: [
        {
          discordName: "Example",
          tokenEnv: "TOKEN_X",
          tokenFile: "C:/private/token",
          agentId: "agent-x",
          agentName: "Example",
        },
      ],
    };
    saveConfig(first, target);
    const changed = { ...first, bots: [{ ...first.bots[0], agentName: "Novo agente" }] };
    saveConfigSafe(changed, { configPath: target, expectedRevision: configRevision(first) });
    assert.equal(JSON.parse(fs.readFileSync(target, "utf8")).bots[0].agentName, "Novo agente");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "bots.previous.json"), "utf8")).bots[0].agentName, "Example");
    assert.throws(
      () => saveConfigSafe(first, { configPath: target, expectedRevision: configRevision(first) }),
      /arquivo mudou/,
    );
  });

  it("shows gateway status only for a fresh matching revision", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-status-"));
    const statusPath = path.join(dir, "bridge-status.json");
    const revision = "abc";
    fs.writeFileSync(
      statusPath,
      JSON.stringify({ updatedAt: Date.now() / 1000, revision, bots: { Example: true } }),
      "utf8",
    );
    assert.deepEqual(readGatewayStatus(revision, statusPath), { Example: true });
    assert.equal(readGatewayStatus("older", statusPath), null);
    fs.writeFileSync(
      statusPath,
      JSON.stringify({ updatedAt: Date.now() / 1000 - 60, revision, bots: { Example: true } }),
      "utf8",
    );
    assert.equal(readGatewayStatus(revision, statusPath), null);
  });

  it("creates bots.json from the example on first use and never overwrites it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-first-"));
    const configPath = path.join(dir, "data", "bots.json");
    assert.deepEqual(ensureConfigFile({ configPath, examplePath: EXAMPLE_PATH }), { created: true, configPath });
    assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).bots[0].discordName, "Example bot");
    fs.writeFileSync(configPath, JSON.stringify(oneBot()));
    assert.equal(ensureConfigFile({ configPath, examplePath: EXAMPLE_PATH }).created, false);
    assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).bots[0].discordName, "Example");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stores a pasted token in the data folder and reads it back without env vars", () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-tokens-"));
    const bot = oneBot().bots[0];
    assert.equal(tokenPresent(bot, { dataDir, env: {} }), false);
    const saved = saveTokenFile({ tokenEnv: bot.tokenEnv, token: ` ${FAKE_TOKEN} `, dataDir });
    assert.equal(saved, path.join(dataDir, "tokens", "TOKEN_EXAMPLE.token"));
    assert.equal(defaultTokenFile(bot, dataDir), saved);
    assert.equal(tokenFileFor(bot, { dataDir, env: {} }), saved);
    assert.equal(readToken(bot, { dataDir, env: {} }), FAKE_TOKEN);
    assert.equal(tokenPresent(bot, { dataDir, env: {} }), true);
    // tokenFile explícito e <tokenEnv>_FILE continuam tendo prioridade.
    assert.equal(tokenFileFor(bot, { dataDir, env: { TOKEN_EXAMPLE_FILE: "C:/outro/token" } }), "C:/outro/token");
    assert.equal(tokenFileFor({ ...bot, tokenFile: "C:/fixo/token" }, { dataDir, env: {} }), "C:/fixo/token");
    assert.throws(() => saveTokenFile({ tokenEnv: "../fora", token: FAKE_TOKEN, dataDir }), /tokenEnv inválido/);
    assert.throws(() => saveTokenFile({ tokenEnv: "TOKEN_EXAMPLE", token: "nao-e-token", dataDir }), /não parece um token/);
    assert.equal(fs.readdirSync(path.join(dataDir, "tokens")).length, 1);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("recognizes the Discord token format only", () => {
    assert.equal(looksLikeDiscordToken(FAKE_TOKEN), true);
    assert.equal(looksLikeDiscordToken("DISCORD_TOKEN_EXAMPLE"), false);
    assert.equal(looksLikeDiscordToken("a.b.c"), false);
    assert.equal(looksLikeDiscordToken(""), false);
  });

  it("exposes routing options in the panel view without exposing the token", () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-view-"));
    saveTokenFile({ tokenEnv: "TOKEN_EXAMPLE", token: FAKE_TOKEN, dataDir });
    const view = publicConfig(
      { ...oneBot({ keywords: ["painel", "teste*"] }), fallbackHandler: "Example", replyLanguage: "en" },
      { dataDir },
    );
    assert.equal(view.fallbackHandler, "Example");
    assert.equal(view.replyLanguage, "en");
    assert.deepEqual(view.bots[0].keywords, ["painel", "teste*"]);
    assert.equal(view.bots[0].tokenPresent, true);
    assert.equal(view.messageSync.enabled, false);
    assert.equal(JSON.stringify(view).includes(FAKE_TOKEN), false);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("merges keywords, fallback bot and reply language from the panel", () => {
    const current = oneBot({ keywords: ["painel"] });
    current.bots.push({ discordName: "Second", tokenEnv: "TOKEN_SECOND", agentId: "second", agentName: "Agent 2" });
    const kept = mergePublicConfig(current, { ...current, bots: current.bots.map(({ keywords, ...bot }) => bot) });
    assert.deepEqual(kept.bots[0].keywords, ["painel"]);
    const next = mergePublicConfig(current, {
      ...current,
      fallbackHandler: "Second",
      replyLanguage: "  pt-BR  ",
      bots: [{ ...current.bots[0], keywords: [" tela ", "tela", "", "layout", "Tela"] }, current.bots[1]],
    });
    assert.equal(next.fallbackHandler, "Second");
    assert.equal(next.replyLanguage, "pt-BR");
    assert.deepEqual(next.bots[0].keywords, ["tela", "layout"]);
    assert.throws(() => mergePublicConfig(current, { ...current, fallbackHandler: "Nobody" }), /bot reserva/);
  });

  it("rejects invalid keywords and unknown fallback bots", () => {
    assert.throws(() => validateConfig(oneBot({ keywords: "painel" })), /keywords/);
    assert.throws(() => validateConfig({ ...oneBot(), fallbackHandler: "Nobody" }), /bot reserva/);
    assert.throws(() => validateConfig({ ...oneBot(), replyLanguage: 5 }), /replyLanguage/);
    assert.equal(validateConfig({ ...oneBot(), fallbackHandler: "", replyLanguage: "" }).bots.length, 1);
  });

  it("keeps message mirroring and the Markdown vault off until enabled", () => {
    assert.equal(defaultMessageSync().enabled, false);
    assert.equal(defaultMessageSync().vault, false);
    assert.equal(readMessageSyncConfig({}).enabled, false);
    assert.equal(readMessageSyncConfig({ messageSync: { enabled: true } }).enabled, true);
    assert.equal(defaultVaultDir(path.join("x", "data")), path.join("x", "data", "vault"));
  });

  it("retries the rename while another process holds the state file", () => {
    let calls = 0;
    const busy = (times, code) => () => {
      calls += 1;
      if (calls <= times) throw Object.assign(new Error(code), { code });
    };
    renameWithRetry("a", "b", { rename: busy(2, "EPERM"), waitMs: 1 });
    assert.equal(calls, 3);
    calls = 0;
    assert.throws(() => renameWithRetry("a", "b", { rename: busy(99, "EPERM"), attempts: 3, waitMs: 1 }), /EPERM/);
    assert.equal(calls, 3);
    calls = 0;
    assert.throws(() => renameWithRetry("a", "b", { rename: busy(1, "ENOENT"), waitMs: 1 }), /ENOENT/);
    assert.equal(calls, 1);
  });
});
