import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { readChatCatalog } from "../src/chat-catalog.js";
import { formatDiscordMessage, personTextFromEnvelope, readChatMessages } from "../src/chat-messages.js";
import { buildMessageSyncPreview, chatAllowed, diffChatMessages, loadMessageSyncState } from "../src/message-sync.js";
import { proposedDiscordName } from "../src/chat-catalog.js";
import { messageNonce, runMessageSyncTick } from "../src/message-sync-runner.js";
import { writeVaultTranscript } from "../src/vault-sync.js";
import { planSync } from "../src/sync.js";

function writeDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE projection_agents (agent_id TEXT, thread_id TEXT, agent_json TEXT);
    CREATE TABLE projection_channels (channel_id TEXT, channel_json TEXT);
    CREATE TABLE projection_threads (thread_id TEXT, agent_id TEXT, title TEXT);
    CREATE TABLE projection_channel_messages (channel_id TEXT, message_id TEXT, sequence INTEGER, message_json TEXT);
    CREATE TABLE projection_thread_messages (thread_id TEXT, message_id TEXT, turn_id TEXT, author TEXT, status TEXT, item_type TEXT, created_at TEXT, ordinal INTEGER, message_json TEXT);
    CREATE TABLE projection_attachments (attachment_id TEXT, owner_kind TEXT, owner_id TEXT, name TEXT, path TEXT, metadata_json TEXT);
    CREATE TABLE sync_message_changes (sequence INTEGER, scope TEXT, owner_id TEXT, message_id TEXT, deleted INTEGER);
  `);
  db.prepare("INSERT INTO projection_agents VALUES (?, ?, ?)").run(
    "agent-dev",
    "thread-dev",
    JSON.stringify({ name: "IT Specialist - DEV", description: "ROLE: Senior Software Engineer." }),
  );
  db.prepare("INSERT INTO projection_agents VALUES (?, ?, ?)").run(
    "agent-app",
    "thread-app",
    JSON.stringify({ name: "My app", description: "You are App Studio." }),
  );
  db.prepare("INSERT INTO projection_channels VALUES (?, ?)").run(
    "ch-ti",
    JSON.stringify({ name: "TI", archived: false }),
  );
  db.prepare("INSERT INTO projection_threads VALUES (?, ?, ?)").run("thread-dev", "agent-dev", "IT Specialist - DEV");
  db.prepare("INSERT INTO projection_threads VALUES (?, ?, ?)").run("thread-side", "agent-dev", "Ajuste do bridge");
  db.prepare("INSERT INTO projection_threads VALUES (?, ?, ?)").run("thread-work", "agent-dev", "TI");
  db.prepare("INSERT INTO projection_threads VALUES (?, ?, ?)").run("thread-app", "agent-app", "My app");
  db.prepare("INSERT INTO projection_channel_messages VALUES (?, ?, ?, ?)").run(
    "ch-ti",
    "m-user",
    1,
    JSON.stringify({
      id: "m-user",
      author: { kind: "member", name: "Ana" },
      message: { id: "m-user", text: "preciso do backup", createdAt: "2026-12-24T10:00:00Z" },
    }),
  );
  db.prepare("INSERT INTO projection_channel_messages VALUES (?, ?, ?, ?)").run(
    "ch-ti",
    "m-thought",
    2,
    JSON.stringify({
      id: "m-thought",
      author: { kind: "agent", name: "DEV" },
      message: { id: "m-thought", itemType: "commentary", text: "pensando" },
    }),
  );
  db.prepare("INSERT INTO projection_channel_messages VALUES (?, ?, ?, ?)").run(
    "ch-ti",
    "m-old",
    3,
    JSON.stringify({
      id: "m-old",
      superseded: true,
      author: { kind: "member", name: "Ana" },
      message: { id: "m-old", text: "texto antigo" },
    }),
  );
  db.prepare(
    "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, item_type, ordinal, message_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("thread-dev", "t-user", "turn-1", "user", null, 1, JSON.stringify({ id: "t-user", turnId: "turn-1", text: "ola", createdAt: "2026-12-24T11:00:00Z" }));
  db.prepare(
    "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, item_type, ordinal, message_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "thread-dev",
    "t-final",
    "turn-1",
    "assistant",
    "final_answer",
    2,
    JSON.stringify({ id: "t-final", turnId: "turn-1", text: "pronto token=abc123", createdAt: "2026-12-24T11:01:00Z" }),
  );
  db.prepare(
    "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, item_type, ordinal, message_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "thread-dev",
    "t-thought",
    "turn-1",
    "assistant",
    "commentary",
    3,
    JSON.stringify({ id: "t-thought", text: "interno" }),
  );
  db.prepare(
    "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, item_type, ordinal, message_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "thread-dev",
    "t-echo",
    "turn-echo",
    "user",
    null,
    4,
    JSON.stringify({
      id: "t-echo",
      turnId: "turn-echo",
      text: "Mensagem do Discord no canal #geral, de ana_dev.\n\npedido original",
      createdAt: "2026-12-24T11:02:00Z",
    }),
  );
  db.prepare(
    "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, item_type, ordinal, message_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "thread-dev",
    "t-echo-reply",
    "turn-echo",
    "assistant",
    "final_answer",
    5,
    JSON.stringify({ id: "t-echo-reply", turnId: "turn-echo", text: "resposta do eco", createdAt: "2026-12-24T11:03:00Z" }),
  );
  db.prepare("INSERT INTO sync_message_changes VALUES (?, ?, ?, ?, ?)").run(1, "thread", "thread-dev", "t-gone", 1);
  db.close();
}

describe("message sync", () => {
  it("maps channels and agent chats, skips App Studio and channel work threads", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-catalog-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const catalog = readChatCatalog({
      dbPath,
      config: {
        bots: [{ discordName: "Programador", agentId: "agent-dev" }],
        messageSync: { includeAppStudio: false, includeSideThreads: true },
      },
    });
    const kinds = catalog.chats.map((chat) => `${chat.kind}:${chat.name}`).sort();
    assert.deepEqual(kinds, ["agent-main:IT Specialist - DEV", "channel:TI", "side-thread:Ajuste do bridge"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps visible messages, hides thoughts, redacts secrets and skips superseded rows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-messages-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const channel = readChatMessages({ kind: "channel", id: "ch-ti" }, { dbPath });
    assert.equal(channel.length, 1);
    assert.equal(channel[0].text, "preciso do backup");
    const thread = readChatMessages(
      { kind: "agent-main", id: "thread-dev", agentName: "IT Specialist - DEV" },
      { dbPath, config: { messageSync: { ownerName: "Ana" } } },
    );
    assert.equal(thread.some((item) => item.text.includes("interno")), false);
    assert.equal(thread.find((item) => item.id === "t-final").text.includes("abc123"), false);
    assert.equal(thread.find((item) => item.id === "t-user").authorName, "Ana");
    assert.equal(thread.find((item) => item.id === "t-final").authorName, "IT Specialist - DEV");
    assert.equal(thread.find((item) => item.id === "t-echo").skipDiscord, true);
    assert.equal(thread.find((item) => item.id === "t-echo-reply").skipDiscord, true);
    assert.equal(personTextFromEnvelope(thread.find((item) => item.id === "t-echo").text), "pedido original");
    assert.match(formatDiscordMessage({ name: "TI" }, channel[0]), /openbot:m-user/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("names the real sender for agent, routine and setup messages", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-authors-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const db = new DatabaseSync(dbPath);
    db.prepare("INSERT INTO projection_agents VALUES (?, ?, ?)").run("agent-arq", "thread-arq", JSON.stringify({ name: "Arquiteto" }));
    const add = db.prepare(
      "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, author, item_type, ordinal, message_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    const put = (id, author, item, extra) =>
      add.run("thread-dev", id, id, author, item, 50, JSON.stringify({ id, author, text: "texto", itemType: item, ...extra }));
    put("a-known", "agent", null, { senderAgentId: "agent-arq" });
    put("a-unknown", "agent", null, { senderAgentId: "agent-sumiu" });
    put("a-routine", "user", "routine", { source: "routine" });
    put("a-welcome", "user", "agent_welcome", { source: "user" });
    put("a-owner", "user", null, { source: "user" });
    db.close();
    const chat = { kind: "agent-main", id: "thread-dev", name: "DEV", agentId: "agent-dev", agentName: "DEV" };
    const config = { messageSync: { ownerName: "Ana" } };
    const names = Object.fromEntries(readChatMessages(chat, { dbPath, config }).map((item) => [item.id, item.authorName]));
    assert.equal(names["a-known"], "Arquiteto");
    assert.equal(names["a-unknown"], "Outro agente");
    assert.equal(names["a-routine"], "Tarefa automática");
    assert.equal(names["a-welcome"], "OpenBot");
    assert.equal(names["a-owner"], "Ana");
  });

  it("writes a preview and does not post while apply is false", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-preview-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    let posted = 0;
    const result = await runMessageSyncTick({
      config: {
        defaultHandler: "Coordenador",
        bots: [{ discordName: "Programador", agentId: "agent-dev", agentName: "IT Specialist - DEV" }],
        channelLinks: [{ discord: "geral", discordId: "d-geral", openbotName: "TI", openbotId: "ch-ti" }],
        messageSync: { enabled: true, apply: false, vault: false },
      },
      dbPath,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      postMessage: async () => {
        posted += 1;
        return { id: "x" };
      },
    });
    assert.equal(posted, 0);
    assert.equal(result.applied.length, 0);
    assert.equal(result.preview.apply, false);
    assert.ok(result.preview.visibleMessages >= 3);
    const preview = JSON.parse(fs.readFileSync(path.join(dir, "message-sync-preview.json"), "utf8"));
    assert.equal(JSON.stringify(preview).includes("preciso do backup"), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("detects create, edit and delete without duplicating the same hash", () => {
    const first = { id: "m1", text: "a", hash: "h1", deleted: false };
    const edited = { id: "m1", text: "b", hash: "h2", deleted: false };
    assert.deepEqual(diffChatMessages([first], {}).map((item) => item.type), ["create"]);
    assert.deepEqual(diffChatMessages([edited], { m1: { hash: "h1" } }).map((item) => item.type), ["edit"]);
    assert.deepEqual(
      diffChatMessages([{ id: "m1", deleted: true, explicitDelete: true, hash: "x" }], { m1: { hash: "h1" } }).map((item) => item.type),
      ["delete"],
    );
    assert.deepEqual(diffChatMessages([{ id: "m1", deleted: true, hash: "x" }], { m1: { hash: "h1" } }), []);
    assert.deepEqual(diffChatMessages([first], { m1: { hash: "h1" } }), []);
  });

  it("writes a vault transcript with redacted secrets", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-vault-"));
    const files = writeVaultTranscript({
      vaultDir: dir,
      chat: { key: "channel:ch-ti", kind: "channel", name: "TI" },
      messages: [{ id: "m1", authorName: "Ana", text: "password=segredo", createdAt: "2026-12-24T10:00:00Z", attachments: [] }],
    });
    const filePath = files[0];
    const text = fs.readFileSync(filePath, "utf8");
    assert.equal(text.includes("segredo"), false);
    assert.match(text, /\[redacted\]/);
    assert.match(text, /\[\[openbot-chats\/indice/);
    assert.match(text, /^id:/m);
    assert.match(text, /^summary:/m);
    assert.match(filePath, /2026-12\.md$/);
    const again = writeVaultTranscript({
      vaultDir: dir,
      chat: { key: "channel:ch-ti", kind: "channel", name: "TI" },
      messages: [{ id: "m1", authorName: "Ana", text: "password=segredo", createdAt: "2026-12-24T10:00:00Z", attachments: [] }],
    });
    assert.equal(again[0], filePath);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("builds a mapping preview that reuses the linked Discord channel", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-map-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const preview = buildMessageSyncPreview({
      dbPath,
      config: {
        bots: [{ discordName: "Programador", agentId: "agent-dev" }],
        channelLinks: [{ discord: "geral", discordId: "d-geral", openbotName: "TI", openbotId: "ch-ti" }],
        messageSync: { apply: false },
      },
    });
    const ti = preview.chats.find((chat) => chat.name === "TI");
    assert.equal(ti.discordName, "historico-ti");
    assert.equal(ti.reuseLinkedChannel, true);
    assert.equal(ti.liveDiscordName, "geral");
    assert.equal(ti.createDiscord, true);
    const main = preview.chats.find((chat) => chat.kind === "agent-main");
    assert.equal(main.discordName, "chat-programador");
    assert.equal(main.createDiscord, true);
    const side = preview.chats.find((chat) => chat.kind === "side-thread");
    assert.equal(side.createDiscord, false);
    assert.equal(side.createThread, true);
    assert.equal(side.parentChatKey, "agent-main:agent-dev");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("does not treat a side thread named geral as the linked channel", () => {
    const preview = planSync({
      links: [{ discord: "geral", discordId: "d-geral", openbotId: "ch-ti", openbotName: "TI" }],
      discordChannels: [
        { id: "d-geral", name: "geral", type: "text" },
        { id: "d-chat", name: "chat-programador", type: "text" },
      ],
      openbotChannels: [{ id: "ch-ti", name: "TI" }],
      jobs: [],
    });
    assert.equal(preview.some((item) => item.discordName === "chat-programador"), false);
  });

  it("stops when message-sync.json is corrupt", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-corrupt-"));
    const statePath = path.join(dir, "message-sync.json");
    fs.writeFileSync(statePath, "{nao-json", "utf8");
    assert.throws(() => loadMessageSyncState(statePath), /corrompido/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("publishes only the allowed chat, saves each chunk and skips echo", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-apply-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const posted = [];
    const created = [];
    const result = await runMessageSyncTick({
      config: {
        defaultHandler: "Coordenador",
        bots: [
          { discordName: "Coordenador", agentId: "agent-coord", agentName: "Coordinator" },
          { discordName: "Programador", agentId: "agent-dev", agentName: "IT Specialist - DEV" },
        ],
        channelLinks: [{ discord: "geral", discordId: "d-geral", openbotName: "TI", openbotId: "ch-ti" }],
        messageSync: {
          enabled: true,
          apply: true,
          vault: false,
          applyChats: ["agent-main:agent-dev"],
          ownerName: "Ana",
          maxMessagesPerTick: 25,
        },
      },
      dbPath,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      createDiscordChannel: async (name) => {
        created.push(name);
        return { id: `id-${name}` };
      },
      postMessage: async ({ content }) => {
        posted.push(content);
        return { id: `m-${posted.length}` };
      },
    });
    assert.deepEqual(created, ["chat-programador"]);
    assert.equal(posted.some((item) => item.includes("pedido original")), false);
    assert.equal(posted.some((item) => item.includes("resposta do eco")), false);
    assert.equal(posted.some((item) => item.includes("ola")), true);
    const state = JSON.parse(fs.readFileSync(path.join(dir, "message-sync.json"), "utf8"));
    assert.equal(state.chats["agent-main:agent-dev"].discordId, "id-chat-programador");
    const second = await runMessageSyncTick({
      config: {
        defaultHandler: "Coordenador",
        bots: [
          { discordName: "Coordenador", agentId: "agent-coord", agentName: "Coordinator" },
          { discordName: "Programador", agentId: "agent-dev", agentName: "IT Specialist - DEV" },
        ],
        channelLinks: [{ discord: "geral", discordId: "d-geral", openbotName: "TI", openbotId: "ch-ti" }],
        messageSync: {
          enabled: true,
          apply: true,
          vault: false,
          applyChats: ["agent-main:agent-dev"],
          ownerName: "Ana",
        },
      },
      dbPath,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      createDiscordChannel: async (name) => {
        created.push(name);
        return { id: `dup-${name}` };
      },
      postMessage: async ({ content }) => {
        posted.push(content);
        return { id: `m-${posted.length}` };
      },
    });
    assert.equal(created.length, 1);
    assert.equal(second.applied.filter((item) => item.type === "create").length, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("posts text without files when skipAttachments is true", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-skip-files-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const posted = [];
    await runMessageSyncTick({
      config: {
        defaultHandler: "Coordenador",
        bots: [
          { discordName: "Coordenador", agentId: "agent-coord", agentName: "Coordinator" },
          { discordName: "Programador", agentId: "agent-dev", agentName: "IT Specialist - DEV" },
        ],
        messageSync: {
          enabled: true,
          apply: true,
          vault: false,
          applyChats: ["agent-main:agent-dev"],
          ownerName: "Ana",
          skipAttachments: true,
        },
      },
      dbPath,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      createDiscordChannel: async (name) => ({ id: `id-${name}` }),
      postMessage: async ({ content, files }) => {
        posted.push({ content, files: files || [] });
        return { id: `m-${posted.length}` };
      },
    });
    assert.equal(posted.length > 0, true);
    assert.equal(posted.every((item) => item.files.length === 0), true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("does not publish when applyChats is empty", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-empty-allow-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    let posted = 0;
    const created = [];
    await runMessageSyncTick({
      config: {
        bots: [{ discordName: "Programador", agentId: "agent-dev", agentName: "IT Specialist - DEV" }],
        messageSync: { enabled: true, apply: true, vault: false, applyChats: [] },
      },
      dbPath,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      createDiscordChannel: async (name) => {
        created.push(name);
        return { id: `id-${name}` };
      },
      postMessage: async () => {
        posted += 1;
        return { id: "x" };
      },
    });
    assert.equal(posted, 0);
    assert.deepEqual(created, []);
    assert.equal(chatAllowed({ key: "agent-main:agent-dev" }, { applyChats: ["*"] }), true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps public linked history and new messages off the live channel", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-public-link-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const posted = [];
    const config = {
      bots: [{ discordName: "Programador", agentId: "agent-dev" }],
      channelLinks: [{ discord: "geral", discordId: "d-geral", openbotName: "TI", openbotId: "ch-ti" }],
      messageSync: { enabled: true, apply: true, vault: false, applyChats: ["channel:ch-ti"] },
    };
    const discordChannels = [{ id: "d-geral", name: "geral", everyoneCanView: true }];
    await runMessageSyncTick({
      config,
      dbPath,
      discordChannels,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      createDiscordChannel: async (name) => ({ id: `id-${name}` }),
      postMessage: async ({ record, content }) => {
        posted.push({ channelId: record.discordId, content });
        return { id: `m-${posted.length}` };
      },
    });
    const db = new DatabaseSync(dbPath);
    db.prepare("INSERT INTO projection_channel_messages VALUES (?, ?, ?, ?)").run(
      "ch-ti",
      "m-new",
      4,
      JSON.stringify({
        id: "m-new",
        author: { kind: "member", name: "Ana" },
        message: { id: "m-new", text: "mensagem nova", createdAt: "2026-12-24T12:00:00Z" },
      }),
    );
    db.close();
    await runMessageSyncTick({
      config,
      dbPath,
      discordChannels,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      createDiscordChannel: async (name) => ({ id: `id-${name}` }),
      postMessage: async ({ record, content }) => {
        posted.push({ channelId: record.discordId, content });
        return { id: `m-${posted.length}` };
      },
    });
    assert.equal(posted.length > 0, true);
    assert.equal(posted.every((item) => item.channelId === "id-historico-ti"), true);
    assert.equal(posted.some((item) => item.channelId === "d-geral"), false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("edits and deletes a private linked message on the recorded channel", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-private-link-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const posted = [];
    const edited = [];
    const deleted = [];
    const config = {
      bots: [{ discordName: "Programador", agentId: "agent-dev" }],
      channelLinks: [{ discord: "geral", discordId: "d-geral", openbotName: "TI", openbotId: "ch-ti" }],
      messageSync: { enabled: true, apply: true, vault: false, applyChats: ["TI"] },
    };
    const discordChannels = [{ id: "d-geral", name: "geral", everyoneCanView: false }];
    await runMessageSyncTick({
      config,
      dbPath,
      discordChannels,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      createDiscordChannel: async (name) => ({ id: `id-${name}` }),
      postMessage: async ({ record, content }) => {
        posted.push({ channelId: record.discordId, content });
        return { id: `m-${posted.length}` };
      },
    });
    const db = new DatabaseSync(dbPath);
    db.prepare("INSERT INTO projection_channel_messages VALUES (?, ?, ?, ?)").run(
      "ch-ti",
      "m-new",
      4,
      JSON.stringify({
        id: "m-new",
        author: { kind: "member", name: "Ana" },
        message: { id: "m-new", text: "mensagem nova", createdAt: "2026-12-24T12:00:00Z" },
      }),
    );
    db.close();
    await runMessageSyncTick({
      config,
      dbPath,
      discordChannels,
      statePath: path.join(dir, "message-sync.json"),
      previewPath: path.join(dir, "message-sync-preview.json"),
      postMessage: async ({ record, content }) => {
        posted.push({ channelId: record.discordId, content });
        return { id: `live-${posted.length}` };
      },
    });
    const live = posted.find((item) => item.content.includes("mensagem nova"));
    assert.equal(live.channelId, "d-geral");
    const statePath = path.join(dir, "message-sync.json");
    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    assert.equal(state.chats["channel:ch-ti"].messages["m-new"].channelId, "d-geral");
    const dbEdit = new DatabaseSync(dbPath);
    dbEdit.prepare("UPDATE projection_channel_messages SET message_json = ? WHERE message_id = ?").run(
      JSON.stringify({
        id: "m-new",
        author: { kind: "member", name: "Ana" },
        message: { id: "m-new", text: "mensagem editada", createdAt: "2026-12-24T12:00:00Z" },
      }),
      "m-new",
    );
    dbEdit.close();
    await runMessageSyncTick({
      config,
      dbPath,
      discordChannels: [{ id: "d-geral", name: "geral", everyoneCanView: true }],
      statePath,
      previewPath: path.join(dir, "message-sync-preview.json"),
      editMessage: async ({ record, chunks }) => {
        edited.push({ channelId: record.discordId, text: chunks.join("\n") });
        return { discordIds: ["live-edit"] };
      },
    });
    assert.equal(edited[0].channelId, "d-geral");
    const dbDel = new DatabaseSync(dbPath);
    dbDel.prepare("INSERT INTO sync_message_changes VALUES (?, ?, ?, ?, ?)").run(2, "channel", "ch-ti", "m-new", 1);
    dbDel.close();
    await runMessageSyncTick({
      config,
      dbPath,
      discordChannels,
      statePath,
      previewPath: path.join(dir, "message-sync-preview.json"),
      deleteMessage: async ({ record }) => {
        deleted.push(record.discordId);
      },
    });
    assert.deepEqual(deleted, ["d-geral"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("does not create channels when message-sync.json is corrupt", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-corrupt-tick-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath);
    const statePath = path.join(dir, "message-sync.json");
    fs.writeFileSync(statePath, "{nao-json", "utf8");
    let created = 0;
    await assert.rejects(
      () =>
        runMessageSyncTick({
          config: {
            bots: [{ discordName: "Programador", agentId: "agent-dev" }],
            messageSync: { enabled: true, apply: true, vault: false, applyChats: ["*"] },
          },
          dbPath,
          statePath,
          previewPath: path.join(dir, "message-sync-preview.json"),
          createDiscordChannel: async () => {
            created += 1;
            return { id: "x" };
          },
        }),
      /corrompido/,
    );
    assert.equal(created, 0);
    assert.equal(proposedDiscordName({ kind: "channel", name: "Projeto Exemplo" }), "historico-projeto-exemplo");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("uses a stable nonce per chunk so a repost after a crash is ignored by Discord", () => {
    assert.equal(messageNonce("m1", 0, "oi"), messageNonce("m1", 0, "oi"));
    assert.notEqual(messageNonce("m1", 0, "oi"), messageNonce("m1", 1, "oi"));
    assert.equal(messageNonce("m1", 0, "oi").length, 25);
  });
});
