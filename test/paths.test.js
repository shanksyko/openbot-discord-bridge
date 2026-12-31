import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultUserDataDir, resolveDataDir } from "../src/paths.js";

test("existing local bots.json keeps data beside the app", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "discord-root-"));
  fs.writeFileSync(path.join(root, "bots.json"), "{}\n");
  assert.equal(resolveDataDir({ root, env: {}, exists: (filePath) => fs.existsSync(filePath) }), root);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a new install stores data in the user folder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "discord-root-"));
  const data = resolveDataDir({
    root,
    env: { APPDATA: "C:\\Users\\Example\\AppData\\Roaming" },
    exists: () => false,
    platform: "win32",
    home: "C:\\Users\\Example",
  });
  assert.equal(data, path.join("C:\\Users\\Example\\AppData\\Roaming", "OpenBot", "discord-agentes"));
  assert.equal(
    defaultUserDataDir({ platform: "linux", env: {}, home: "/home/example" }),
    path.join("/home/example", ".local", "share", "openbot-discord-agentes"),
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test("OPENBOT_DISCORD_DATA overrides the default folder", () => {
  const custom = path.join(os.tmpdir(), "discord-custom-data");
  assert.equal(resolveDataDir({ root: "C:\\app", env: { OPENBOT_DISCORD_DATA: custom }, exists: () => true }), path.resolve(custom));
});
