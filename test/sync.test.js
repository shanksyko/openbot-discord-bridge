import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { filterSyncDiscordChannels, isAllowedAuthor, isAllowedChannelActor, privateChannelViewerIds } from "../src/access.js";
import { readOpenBotChannels } from "../src/channels.js";
import { resolveChannelLink } from "../src/routing.js";
import { migrateLinks, planSync } from "../src/sync.js";
import { runSyncTick } from "../src/sync-runner.js";

function writeDb(dbPath, channels) {
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE projection_channels (channel_id TEXT PRIMARY KEY, channel_json TEXT)");
  const insert = db.prepare("INSERT INTO projection_channels VALUES (?, ?)");
  for (const channel of channels) {
    insert.run(channel.id, JSON.stringify(channel));
  }
  db.close();
}

describe("channel sync", () => {
  it("resolves links by Discord id and migrates the current names", () => {
    const config = {
      channelLinks: [{ discord: "geral", openbotName: "TI", openbotId: "ob-1" }],
    };
    assert.equal(resolveChannelLink(config, "geral").openbotName, "TI");
    const migrated = migrateLinks(
      config.channelLinks,
      [{ id: "d-1", name: "geral" }],
      [{ id: "ob-1", name: "TI", members: [] }],
    );
    assert.equal(migrated[0].discordId, "d-1");
    assert.equal(resolveChannelLink({ channelLinks: migrated }, "outro", "d-1").openbotId, "ob-1");
  });

  it("does not treat chat- history channels as new OpenBot pairs", () => {
    const plan = planSync({
      links: [{ discord: "geral", discordId: "d-1", openbotName: "TI", openbotId: "ob-1" }],
      discordChannels: [
        { id: "d-1", name: "geral", type: "text" },
        { id: "d-chat", name: "chat-programador", type: "text" },
      ],
      openbotChannels: [{ id: "ob-1", name: "TI", members: [] }],
      jobs: [],
    });
    assert.deepEqual(plan, []);
  });

  it("does not plan a second pair for an already linked channel", () => {
    const plan = planSync({
      links: [{ discord: "geral", discordId: "d-1", openbotName: "TI", openbotId: "ob-1" }],
      discordChannels: [{ id: "d-1", name: "geral", type: "text" }],
      openbotChannels: [{ id: "ob-1", name: "TI", members: [] }],
      jobs: [],
    });
    assert.deepEqual(plan, []);
  });

  it("keeps a pending job when the OpenBot database is missing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-sync-"));
    const statePath = path.join(dir, "channel-sync.json");
    const result = await runSyncTick({
      config: { channelLinks: [], channelSync: { apply: true } },
      discordChannels: [],
      persistLinks: () => {},
      createDiscordChannel: async () => {
        throw new Error("should not create");
      },
      createOpenBotChannel: async () => {
        throw new Error("should not create");
      },
      dbPath: path.join(dir, "missing.db"),
      statePath,
    });
    assert.match(result.state.lastError, /OpenBot fechado/);
  });

  it("links an existing pair after a restart in the middle of creation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-sync-"));
    const dbPath = path.join(dir, "openbot.db");
    const statePath = path.join(dir, "channel-sync.json");
    writeDb(dbPath, [{ id: "ob-2", name: "teste-sync", archived: false, members: [] }]);
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        previewCompleted: true,
        jobs: [
          {
            id: "discord-to-openbot:d-2:teste-sync",
            direction: "discord-to-openbot",
            discordId: "d-2",
            discordName: "teste-sync",
            status: "creating",
          },
        ],
      }),
    );
    let links = [];
    const result = await runSyncTick({
      config: { channelLinks: [], channelSync: { apply: true } },
      discordChannels: [{ id: "d-2", name: "teste-sync", type: "text" }],
      persistLinks: (next) => {
        links = next;
      },
      createDiscordChannel: async () => {
        throw new Error("duplicate discord");
      },
      createOpenBotChannel: async () => {
        throw new Error("duplicate openbot");
      },
      dbPath,
      statePath,
    });
    assert.equal(result.applied.length, 1);
    assert.equal(links[0].openbotId, "ob-2");
    assert.equal(links[0].discordId, "d-2");

    const second = await runSyncTick({
      config: { channelLinks: links, channelSync: { apply: true } },
      discordChannels: [{ id: "d-2", name: "teste-sync", type: "text" }],
      persistLinks: (next) => {
        links = next;
      },
      createDiscordChannel: async () => {
        throw new Error("duplicate discord");
      },
      createOpenBotChannel: async () => {
        throw new Error("duplicate openbot");
      },
      dbPath,
      statePath,
    });
    assert.equal(second.applied.length, 0);
    assert.equal(links.length, 1);
  });

  it("plans a single pair when both sides already exist with the same name", () => {
    const plan = planSync({
      links: [],
      discordChannels: [{ id: "d-2", name: "teste-sync", type: "text" }],
      openbotChannels: [{ id: "ob-2", name: "teste-sync", members: [] }],
      jobs: [],
    });
    assert.equal(plan.length, 1);
    assert.equal(plan[0].createDiscord, false);
  });

  it("keeps a Discord create pending while OpenBot is closed and finishes after the database returns", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-sync-"));
    const dbPath = path.join(dir, "openbot.db");
    const statePath = path.join(dir, "channel-sync.json");
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        previewCompleted: true,
        jobs: [
          {
            id: "discord-to-openbot:d-3:teste-pendente",
            direction: "discord-to-openbot",
            discordId: "d-3",
            discordName: "teste-pendente",
            status: "pending",
          },
        ],
      }),
    );
    const closed = await runSyncTick({
      config: { channelLinks: [], channelSync: { apply: true } },
      discordChannels: [{ id: "d-3", name: "teste-pendente", type: "text" }],
      persistLinks: () => {},
      createDiscordChannel: async () => {
        throw new Error("should not create discord");
      },
      createOpenBotChannel: async () => {
        const error = new Error("OpenBot fechado");
        error.code = "OPENBOT_OFFLINE";
        throw error;
      },
      dbPath,
      statePath,
    });
    assert.match(closed.state.lastError, /OpenBot fechado/);

    writeDb(dbPath, [{ id: "ob-3", name: "teste-pendente", archived: false, members: [] }]);
    let links = [];
    const opened = await runSyncTick({
      config: { channelLinks: [], channelSync: { apply: true } },
      discordChannels: [{ id: "d-3", name: "teste-pendente", type: "text" }],
      persistLinks: (next) => {
        links = next;
      },
      createDiscordChannel: async () => {
        throw new Error("duplicate discord");
      },
      createOpenBotChannel: async () => {
        throw new Error("duplicate openbot");
      },
      dbPath,
      statePath,
    });
    assert.equal(opened.applied.length, 1);
    assert.equal(links[0].openbotId, "ob-3");
  });

  it("reads only active OpenBot channels by default", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-sync-"));
    const dbPath = path.join(dir, "openbot.db");
    writeDb(dbPath, [
      { id: "ob-1", name: "TI", archived: false, members: [{ agentId: "a1" }] },
      { id: "ob-x", name: "Antigo", archived: true, members: [] },
    ]);
    const channels = readOpenBotChannels({ dbPath });
    assert.deepEqual(channels.map((item) => item.name), ["TI"]);
  });

  it("denies unknown authors only when access control is enabled", () => {
    assert.equal(isAllowedAuthor({ accessControl: { enabled: false } }, "1"), true);
    assert.equal(
      isAllowedAuthor({ accessControl: { enabled: true, allowedUserIds: ["100000000000000001"] } }, "1"),
      false,
    );
    assert.equal(
      isAllowedAuthor(
        { accessControl: { enabled: true, allowedUserIds: ["100000000000000001"] } },
        "100000000000000001",
      ),
      true,
    );
  });

  it("syncs a new Discord channel only when the creator is allowed or is a local bot", () => {
    const config = {
      accessControl: { enabled: true, allowedUserIds: ["100000000000000001"] },
      channelLinks: [{ discord: "geral", discordId: "d-1", openbotId: "ob-1" }],
    };
    const channels = [
      { id: "d-1", name: "geral", createdBy: "999" },
      { id: "d-2", name: "novo-ana", createdBy: "100000000000000001" },
      { id: "d-3", name: "novo-bot", createdBy: "bot-1" },
      { id: "d-4", name: "novo-outro", createdBy: "42" },
      { id: "d-5", name: "novo-sem-autor", createdBy: "" },
    ];
    assert.deepEqual(
      filterSyncDiscordChannels(config, channels, ["bot-1"]).map((channel) => channel.name),
      ["geral", "novo-ana", "novo-bot"],
    );
    assert.equal(isAllowedChannelActor(config, "", ["bot-1"]), false);
  });

  it("keeps message-sync channels out of channel sync", () => {
    const config = {
      accessControl: { enabled: true, allowedUserIds: ["100000000000000001"] },
      channelLinks: [{ discord: "geral", discordId: "d-1", openbotId: "ob-1" }],
    };
    const channels = [
      { id: "d-1", name: "geral", createdBy: "bot-1" },
      { id: "d-chat", name: "chat-programador", createdBy: "bot-1" },
      { id: "d-hist", name: "historico-ti", createdBy: "bot-1" },
      { id: "d-keep", name: "novo-ana", createdBy: "100000000000000001" },
    ];
    assert.deepEqual(
      filterSyncDiscordChannels(config, channels, ["bot-1"], ["d-chat"]).map((channel) => channel.name),
      ["geral", "novo-ana"],
    );
  });

  it("lets the owner and allowed users see a new private channel", () => {
    assert.deepEqual(
      privateChannelViewerIds(
        { accessControl: { allowedUserIds: ["100000000000000001"] } },
        "owner-1",
      ),
      ["owner-1", "100000000000000001"],
    );
  });
});
