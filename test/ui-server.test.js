import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CONFIG_PATH } from "../src/paths.js";
import {
  ensureUiServer,
  probeUiPanel,
  startUiServer,
  verifyDiscordToken,
  windowsBridgeServiceStatus,
} from "../src/ui-server.js";

// Valor falso com o formato de token do Discord; nenhum teste fala com o Discord de verdade.
const FAKE_TOKEN = `${"A".repeat(24)}.${"B".repeat(6)}.${"C".repeat(27)}`;

test("the panel stores a pasted token locally, checks it first and never echoes it", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-panel-"));
  const configPath = path.join(folder, "bots.json");
  const tokenPath = path.join(folder, "tokens", "TOKEN_EXAMPLE.token");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      defaultHandler: "Example",
      bots: [{ discordName: "Example", tokenEnv: "TOKEN_EXAMPLE", agentId: "example", agentName: "Agent" }],
    }),
  );
  let mode = "ok";
  const checked = [];
  const server = await startUiServer({
    port: 0,
    configPath,
    verifyToken: async (token) => {
      checked.push(token);
      if (mode === "offline") throw new Error("sem rede");
      if (mode === "rejected") return { ok: false, status: 401 };
      return { ok: true, status: 200, botName: "Example" };
    },
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (body, source = origin) =>
    fetch(`${origin}/api/token`, {
      method: "POST",
      headers: { Origin: source, "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  assert.equal((await post({ tokenEnv: "TOKEN_EXAMPLE", token: FAKE_TOKEN }, "https://example.invalid")).status, 403);
  assert.equal((await post({ tokenEnv: "../fora", token: FAKE_TOKEN })).status, 400);
  assert.equal((await post({ tokenEnv: "TOKEN_EXAMPLE", token: "nao-e-token" })).status, 400);
  assert.equal(checked.length, 0, "formato inválido não chega a ser conferido");

  mode = "rejected";
  const rejected = await post({ tokenEnv: "TOKEN_EXAMPLE", token: FAKE_TOKEN });
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /recusou/);
  assert.equal(fs.existsSync(tokenPath), false);

  mode = "ok";
  const saved = await post({ tokenEnv: "TOKEN_EXAMPLE", token: FAKE_TOKEN });
  assert.equal(saved.status, 200);
  const savedText = await saved.text();
  assert.equal(savedText.includes(FAKE_TOKEN), false);
  assert.deepEqual(JSON.parse(savedText), {
    ok: true,
    tokenEnv: "TOKEN_EXAMPLE",
    tokenPresent: true,
    verified: true,
    botName: "Example",
    warning: "",
  });
  assert.equal(fs.readFileSync(tokenPath, "utf8").trim(), FAKE_TOKEN);
  const configText = await (await fetch(`${origin}/api/config`)).text();
  assert.equal(configText.includes(FAKE_TOKEN), false);
  assert.equal(JSON.parse(configText).bots[0].tokenPresent, true);

  mode = "offline";
  const offline = await (await post({ tokenEnv: "TOKEN_OTHER", token: FAKE_TOKEN })).json();
  assert.equal(offline.verified, false);
  assert.match(offline.warning, /Sem conexão/);
  assert.equal(fs.existsSync(path.join(folder, "tokens", "TOKEN_OTHER.token")), true);

  const huge = await post(JSON.stringify({ tokenEnv: "TOKEN_EXAMPLE", token: "x".repeat(1024 * 1024 + 10) }));
  assert.equal(huge.status, 413);
});

test("verifyDiscordToken asks Discord who the bot is with the bot authorization header", async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, auth: options.headers.Authorization });
    return { ok: true, status: 200, json: async () => ({ username: "Meu bot" }) };
  };
  assert.deepEqual(await verifyDiscordToken(FAKE_TOKEN, { fetchImpl: fakeFetch }), {
    ok: true,
    status: 200,
    botName: "Meu bot",
  });
  assert.equal(calls[0].url, "https://discord.com/api/v10/users/@me");
  assert.equal(calls[0].auth, `Bot ${FAKE_TOKEN}`);
  const denied = await verifyDiscordToken(FAKE_TOKEN, { fetchImpl: async () => ({ ok: false, status: 401 }) });
  assert.deepEqual(denied, { ok: false, status: 401 });
});

test("the local panel saves only from its own origin and preserves the previous configuration", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-panel-"));
  const configPath = path.join(folder, "bots.json");
  const config = {
    defaultHandler: "Example",
    waitTimeoutSec: 60,
    pollIntervalSec: 1,
    bots: [{ discordName: "Example", tokenEnv: "TOKEN_EXAMPLE", agentId: "example", agentName: "Agent" }],
  };
  fs.writeFileSync(configPath, JSON.stringify(config));
  const server = await startUiServer({ port: 0, configPath });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = `${origin}/api/config`;
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  await page.text();
  const current = await (await fetch(url)).json();
  const draft = { ...current, waitTimeoutSec: 90 };
  const save = (source) => fetch(url, {
    method: "PUT",
    headers: { Origin: source, "Content-Type": "application/json" },
    body: JSON.stringify(draft),
  });

  assert.equal((await save("https://example.invalid")).status, 403);
  const saved = await save(origin);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).waitTimeoutSec, 90);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, "bots.previous.json"))), config);
  assert.equal((await save(origin)).status, 400);
});

test("restore uses the panel configPath and activity omits message ids", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-panel-"));
  const configPath = path.join(folder, "bots.json");
  const requestLogPath = path.join(folder, "requests.jsonl");
  const syncPath = path.join(folder, "channel-sync.json");
  // O bots.json padrão desta máquina (se existir) não pode ser tocado pelo restore do teste.
  const readDefault = () => (fs.existsSync(CONFIG_PATH) ? fs.readFileSync(CONFIG_PATH, "utf8") : null);
  const defaultBefore = readDefault();
  const original = {
    defaultHandler: "Example",
    waitTimeoutSec: 60,
    pollIntervalSec: 1,
    bots: [{ discordName: "Example", tokenEnv: "TOKEN_EXAMPLE", agentId: "example", agentName: "Agent" }],
  };
  const changed = { ...original, waitTimeoutSec: 90 };
  fs.writeFileSync(configPath, JSON.stringify(changed));
  fs.writeFileSync(path.join(folder, "bots.previous.json"), JSON.stringify(original));
  fs.writeFileSync(
    requestLogPath,
    `${JSON.stringify({
      event: "finished",
      at: 1798143136,
      discord_message_id: "secret-message",
      channel_id: "secret-channel",
      channel: "teste-sync-discord",
      agent: "Coordenador",
      delivery_id: "secret-delivery",
      status: "completed",
      elapsed_sec: 2.1,
    })}\n`,
  );
  fs.writeFileSync(
    syncPath,
    JSON.stringify({
      lastSyncAt: 1798143172,
      jobs: [{ direction: "discord-to-openbot", discordName: "teste-sync-discord", status: "pending" }],
    }),
  );

  const server = await startUiServer({ port: 0, configPath, requestLogPath, syncPath });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const restored = await fetch(`${origin}/api/restore`, {
    method: "POST",
    headers: { Origin: origin },
  });
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).waitTimeoutSec, 60);
  assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).waitTimeoutSec, 60);
  assert.equal(readDefault(), defaultBefore);

  const activity = await (await fetch(`${origin}/api/activity`)).json();
  assert.equal(activity.events.length, 1);
  assert.deepEqual(activity.events[0], {
    event: "finished",
    at: 1798143136,
    channel: "teste-sync-discord",
    agent: "Coordenador",
    status: "completed",
    elapsed_sec: 2.1,
    error: null,
  });
  assert.equal(JSON.stringify(activity).includes("secret-"), false);
  assert.equal(activity.sync.lastAt, 1798143172);
  assert.equal(activity.sync.pending[0].status, "pending");
});

test("options and bridge routes stay local and restart does not touch the live process", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-panel-"));
  const configPath = path.join(folder, "bots.json");
  const lockPath = path.join(folder, "bridge.lock");
  const statusPath = path.join(folder, "bridge-status.json");
  const requestLogPath = path.join(folder, "requests.jsonl");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      defaultHandler: "Example",
      waitTimeoutSec: 60,
      pollIntervalSec: 1,
      bots: [{ discordName: "Example", tokenEnv: "TOKEN_EXAMPLE", agentId: "example", agentName: "Agent" }],
    }),
  );
  fs.writeFileSync(lockPath, String(process.pid));
  fs.writeFileSync(statusPath, JSON.stringify({ startedAt: 1798143000, updatedAt: 1798143001, bots: {} }));
  let restarted = 0;
  const server = await startUiServer({
    port: 0,
    configPath,
    lockPath,
    statusPath,
    requestLogPath,
    loaders: {
      listAgents: async () => [{ id: "agent-1", name: "Coordinator" }],
      listOpenBotChannels: async () => [{ id: "ob-1", name: "TI" }],
      listDiscordChannels: async () => [{ id: "d-1", name: "geral" }],
    },
    restartBridge: async () => {
      restarted += 1;
      return { ok: true, message: "Reinicio solicitado" };
    },
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const options = await (await fetch(`${origin}/api/options`)).json();
  assert.deepEqual(options, {
    agents: [{ id: "agent-1", name: "Coordinator" }],
    openbotChannels: [{ id: "ob-1", name: "TI" }],
    discordChannels: [{ id: "d-1", name: "geral" }],
  });
  assert.equal(JSON.stringify(options).toLowerCase().includes("token"), false);

  const bridge = await (await fetch(`${origin}/api/bridge`)).json();
  assert.equal(bridge.running, true);
  assert.equal(bridge.startedAt, 1798143000);
  assert.equal(typeof bridge.configRevision, "string");
  assert.equal(bridge.configRevision.length, 64);

  const denied = await fetch(`${origin}/api/restart`, {
    method: "POST",
    headers: { Origin: "https://example.invalid" },
  });
  assert.equal(denied.status, 403);
  assert.equal(restarted, 0);

  const restartedResponse = await fetch(`${origin}/api/restart`, {
    method: "POST",
    headers: { Origin: origin },
  });
  assert.equal(restartedResponse.status, 200);
  assert.equal((await restartedResponse.json()).ok, true);
  assert.equal(restarted, 1);
});

test("ensureUiServer reuses a panel that is already listening", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-panel-"));
  const configPath = path.join(folder, "bots.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      defaultHandler: "Example",
      waitTimeoutSec: 60,
      pollIntervalSec: 1,
      bots: [{ discordName: "Example", tokenEnv: "TOKEN_EXAMPLE", agentId: "example", agentName: "Agent" }],
    }),
  );
  const first = await startUiServer({ port: 0, configPath });
  t.after(async () => {
    await new Promise((resolve) => first.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const port = first.address().port;
  assert.equal(await probeUiPanel({ port }), true);
  const reused = await ensureUiServer({ port, configPath });
  assert.equal(reused.owned, false);
  assert.equal(reused.alreadyRunning, true);
  assert.equal(reused.server, null);
});

test("windows service status is empty only when the bridge service is absent", async () => {
  const status = await windowsBridgeServiceStatus();
  if (process.platform !== "win32") {
    assert.equal(status, null);
    return;
  }
  if (status == null) return;
  assert.match(status, /^(Running|Stopped|StartPending|StopPending|Paused)$/);
});
