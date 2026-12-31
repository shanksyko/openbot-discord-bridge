import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { hasInFlightRequests } from "../src/panel-api.js";

test("stale unfinished requests do not block a restart", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-panel-api-"));
  const requestLogPath = path.join(folder, "requests.jsonl");
  const now = Date.now() / 1000;
  fs.writeFileSync(
    requestLogPath,
    [
      JSON.stringify({ event: "submitted", at: now - 4000, discord_message_id: "old", agent: "Coordenador" }),
      JSON.stringify({ event: "accepted", at: now - 10, discord_message_id: "live", agent: "Programador" }),
    ].join("\n") + "\n",
  );
  assert.equal(hasInFlightRequests(requestLogPath, 1800), true);
  fs.appendFileSync(
    requestLogPath,
    `${JSON.stringify({ event: "finished", at: now, discord_message_id: "live", agent: "Programador" })}\n`,
  );
  assert.equal(hasInFlightRequests(requestLogPath, 1800), false);
  fs.rmSync(folder, { recursive: true, force: true });
});
