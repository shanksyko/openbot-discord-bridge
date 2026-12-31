import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createLogger, redact } from "../src/logger.js";

describe("logger", () => {
  it("writes info always, debug only when enabled, and redacts secrets", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "discord-log-"));
    const filePath = path.join(dir, "bridge.jsonl");
    let debug = false;
    const log = createLogger({
      filePath,
      getConfig: () => ({ debug }),
      writeConsole: false,
    });

    log.info("pedido ok", { token: "Bot abc.def.ghi" });
    log.debug("detalhe interno");
    debug = true;
    log.debug("detalhe interno");

    const rows = fs
      .readFileSync(filePath, "utf8")
      .trim()
      .split(/\n/)
      .map((line) => JSON.parse(line));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].level, "info");
    assert.equal(rows[0].token, "[redacted]");
    assert.equal(rows[1].level, "debug");
    assert.equal(redact("Authorization: Bot secret-value").includes("secret-value"), false);
    assert.equal(redact("OpenBot e a ponte"), "OpenBot e a ponte");
    assert.equal(redact("OpenBot this setup").includes("OpenBot"), true);
    assert.equal(redact("Bot abc.def.ghi").includes("abc.def.ghi"), false);
    assert.equal(redact("senha: valor-falso").includes("valor-falso"), false);
    assert.equal(redact("Bearer abc.def.ghi").includes("abc.def.ghi"), false);
    assert.equal(redact("sk-abcdefghijklmnop").includes("abcdefghijklmnop"), false);
    assert.equal(redact("ghp_abcdefghijklmnopqrstuv").includes("abcdefghijklmnopqrstuv"), false);
    assert.equal(redact("AIzaSyA-abcdefghijklmnopqrstuv").includes("abcdefghijklmnopqrstuv"), false);
    assert.equal(redact("https://user:pass@example.com").includes("user:pass"), false);
    assert.equal(redact("-----BEGIN KEY-----\nabc\n-----END KEY-----").includes("abc"), false);
  });
});
