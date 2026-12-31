import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { formatThoughtStatus, readTurnThoughts, showThoughtsEnabled } from "../src/thoughts.js";

test("reads commentary for a turn and hides secrets in the Discord status", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-thoughts-"));
  const dbPath = path.join(folder, "openbot.db");
  const db = new DatabaseSync(dbPath);
  db.exec(
    "CREATE TABLE projection_thread_messages (thread_id TEXT, message_id TEXT, turn_id TEXT, item_type TEXT, ordinal INTEGER, message_json TEXT)",
  );
  const insert = db.prepare(
    "INSERT INTO projection_thread_messages (thread_id, message_id, turn_id, item_type, ordinal, message_json) VALUES (?, ?, ?, ?, ?, ?)",
  );
  insert.run("t1", "m1", "turn-1", "commentary", 1, JSON.stringify({ text: "Vou conferir o serviço." }));
  insert.run(
    "t1",
    "m2",
    "turn-1",
    "commentary",
    2,
    JSON.stringify({ text: "Token token=abc123 e o painel local." }),
  );
  insert.run("t1", "m3", "turn-1", "final_answer", 3, JSON.stringify({ text: "Pronto." }));
  db.close();

  const thoughts = readTurnThoughts("turn-1", { dbPath });
  assert.deepEqual(thoughts, ["Vou conferir o serviço.", "Token [redacted] e o painel local."]);
  const status = formatThoughtStatus("Programador", thoughts);
  assert.match(status, /Programador está pensando/);
  assert.match(status, /Vou conferir o serviço/);
  assert.equal(status.includes("abc123"), false);
  assert.equal(showThoughtsEnabled({}), true);
  assert.equal(showThoughtsEnabled({ showThoughts: false }), false);
  fs.rmSync(folder, { recursive: true, force: true });
});
