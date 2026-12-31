import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatSearchResults, searchDiscord, snippet } from "../src/discord-search.js";
import { buildPrompt } from "../src/prompt.js";

const config = { defaultHandler: "A", bots: [{ discordName: "A" }] };
const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

describe("discord search", () => {
  it("waits for the index, filters by channel and only reads", async () => {
    const calls = [];
    let searches = 0;
    const fetchImpl = async (url, options) => {
      calls.push(url);
      assert.equal(options.method, undefined);
      if (url.endsWith("/guilds")) return reply(200, [{ id: "g" }]);
      if (url.endsWith("/channels")) return reply(200, [{ id: "c", name: "geral" }]);
      searches += 1;
      if (searches === 1) return reply(202, { retry_after: 1 });
      return reply(200, { total_results: 1, messages: [[{ id: "m", channel_id: "c", content: "ola ponte\nopenbot:x", timestamp: "2026-12-24T00:00:00Z" }]] });
    };
    const result = await searchDiscord({ config, query: "ponte", channel: "#geral", token: "t", fetchImpl, wait: async () => {} });
    assert.equal(searches, 2);
    assert.match(calls.at(-1), /content=ponte&limit=5&channel_id=c$/);
    const text = formatSearchResults(result);
    assert.match(text, /#geral · 2026-12-24 · ola ponte\n/);
    assert.match(text, /channels\/g\/c\/m/);
  });

  it("keeps the snippet short, near the term and without secrets", () => {
    const text = snippet(`${"a ".repeat(400)} alvo senha: abc123 ${"b ".repeat(400)}`, "alvo");
    assert.ok(text.length <= 242);
    assert.match(text, /alvo/);
    assert.doesNotMatch(text, /abc123/);
  });

  it("tells specialists how to search, but not the dispatcher", () => {
    const bot = { discordName: "A", agentName: "A" };
    assert.match(buildPrompt(bot, "x", "geral", "oi"), /cli\.js" buscar/);
    assert.doesNotMatch(buildPrompt(bot, "x", "geral", "oi", { dispatch: true }), /buscar/);
  });
});
