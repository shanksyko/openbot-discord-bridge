import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { formatAgentsText, formatStatusText, parseButtonId, buttonId, BUTTON_RETRY } from "../src/commands.js";
import { discordHistoryBlock, formatDiscordHistory } from "../src/discord-history.js";
import { summarizeMetrics } from "../src/metrics.js";
import { saveNote } from "../src/notes.js";
import { defaultOutboundRoots, extractOutboundFiles, isSafeOutboundFile, stripFileMarkers } from "../src/outbound-files.js";
import { shouldMirrorToParent } from "../src/bridge.js";
import { gitExecutable } from "../src/local-git.js";
import { buildPrompt } from "../src/prompt.js";
import { pythonExecutable, transcriberReady } from "../src/transcribe.js";
import { isVoiceAttachment, voiceNote } from "../src/voice.js";

test("discord history keeps recent messages and skips the current one", () => {
  const history = formatDiscordHistory(
    [
      { id: "1", content: "podem fazer", author: { username: "Ana" } },
      { id: "2", content: "atualizem o meu tambem", author: { username: "Ana" } },
    ],
    { excludeId: "2" },
  );
  assert.deepEqual(history, [["Ana", "podem fazer"]]);
  assert.match(discordHistoryBlock(history), /Historico recente deste canal do Discord/);
});

test("prompt includes Discord history and file instruction", () => {
  const prompt = buildPrompt(
    { discordName: "Programador", agentName: "IT Specialist - DEV" },
    "Ana",
    "geral",
    "podem fazer todos",
    { unaddressed: true, discordHistory: [["Ana", "showw"]] },
  );
  assert.match(prompt, /Historico recente deste canal do Discord/);
  assert.match(prompt, /Ana: showw/);
  assert.match(prompt, /ARQUIVO:/);
});

test("outbound files only accept safe existing paths", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-out-"));
  const ok = path.join(folder, "print.png");
  const secret = path.join(folder, "bots.json");
  fs.writeFileSync(ok, "png");
  fs.writeFileSync(secret, "{}");
  assert.equal(isSafeOutboundFile(ok, [folder]), true);
  assert.equal(isSafeOutboundFile(secret, [folder]), false);
  const files = extractOutboundFiles(`Segue.\nARQUIVO: ${ok}\nARQUIVO: ${secret}`, { roots: [folder] });
  assert.deepEqual(files, [ok]);
  assert.equal(stripFileMarkers(`Segue.\nARQUIVO: ${ok}`), "Segue.");
  fs.rmSync(folder, { recursive: true, force: true });
});

test("metrics summarize finished requests", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-metrics-"));
  const filePath = path.join(folder, "requests.jsonl");
  fs.writeFileSync(
    filePath,
    [
      JSON.stringify({ event: "submitted", agent: "Programador" }),
      JSON.stringify({ event: "finished", agent: "Programador", status: "completed", elapsed_sec: 4 }),
      JSON.stringify({ event: "submitted", agent: "Coordenador" }),
      JSON.stringify({ event: "failed", agent: "Coordenador", error: "timeout" }),
    ].join("\n") + "\n",
  );
  const metrics = summarizeMetrics(filePath);
  assert.equal(metrics.requests, 2);
  assert.equal(metrics.completed, 1);
  assert.equal(metrics.failed, 1);
  assert.equal(metrics.avgSec, 4);
  fs.rmSync(folder, { recursive: true, force: true });
});

test("slash helpers and buttons stay local", () => {
  assert.match(formatStatusText({ running: true, bots: { Programador: true, Coordenador: false }, panel: true }), /Offline: Coordenador/);
  assert.match(formatAgentsText([{ discordName: "Programador", agentName: "IT Specialist - DEV" }]), /Programador/);
  assert.deepEqual(parseButtonId(buttonId(BUTTON_RETRY, "123")), { action: BUTTON_RETRY, messageId: "123" });
  assert.equal(isVoiceAttachment({ contentType: "audio/ogg", name: "voz.ogg" }), true);
  assert.match(voiceNote(["C:\\tmp\\voz.ogg"], ["liga o painel"]), /Transcricao de C:\\tmp\\voz.ogg/);
  assert.match(voiceNote(["C:\\tmp\\voz.ogg"], ["liga o painel"]), /liga o painel/);
  assert.match(voiceNote(["C:\\tmp\\voz.ogg"], [""]), /sem transcricao/);
  // A transcrição é opcional (requirements-voice.txt): aqui só importa responder sem erro.
  assert.equal(typeof transcriberReady(), "boolean");
});

test("python and git come from the environment, never from a personal path", () => {
  assert.equal(pythonExecutable({ env: { OPENBOT_PYTHON: "C:/py/python.exe" } }), "C:/py/python.exe");
  assert.equal(pythonExecutable({ env: {}, platform: "win32" }), "python");
  assert.equal(pythonExecutable({ env: {}, platform: "linux" }), "python3");
  assert.equal(gitExecutable({ env: { GIT_PATH: "/opt/git" } }), "/opt/git");
  assert.equal(gitExecutable({ env: {}, platform: "linux", exists: () => false }), "git");
  assert.equal(gitExecutable({ env: {}, platform: "win32", exists: () => false }), "git");
});

test("outbound files never attach config, tokens or bridge state", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-out-"));
  const blocked = ["bots.previous.json", ".env", "token", "openbot.db", "handled.json", "requests.jsonl", "message-sync.json"];
  for (const name of blocked) {
    fs.writeFileSync(path.join(folder, name), "x");
    assert.equal(isSafeOutboundFile(path.join(folder, name), [folder]), false, name);
  }
  fs.mkdirSync(path.join(folder, "tokens"));
  fs.writeFileSync(path.join(folder, "tokens", "BOT.token"), "x");
  assert.equal(isSafeOutboundFile(path.join(folder, "tokens", "BOT.token"), [folder]), false);
  fs.writeFileSync(path.join(folder, "relatorio.pdf"), "pdf");
  assert.equal(isSafeOutboundFile(path.join(folder, "relatorio.pdf"), [folder]), true);
  const roots = defaultOutboundRoots({ home: path.join(folder, "OpenBot"), inboxDir: path.join(folder, "inbox") });
  assert.deepEqual(roots, [path.join(folder, "inbox"), path.join(folder, "OpenBot", "Shared"), path.join(folder, "OpenBot", "Agents")]);
  fs.rmSync(folder, { recursive: true, force: true });
});

test("thread replies also go back to the parent channel", () => {
  assert.equal(shouldMirrorToParent("thread-1", "geral-1"), true);
  assert.equal(shouldMirrorToParent("geral-1", "geral-1"), false);
});

test("notes stay in the given file", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "discord-notes-"));
  const filePath = path.join(folder, "notes.jsonl");
  const note = saveNote({ text: "fechar versao 1", author: "Ana", channel: "geral", messageId: "1" }, filePath);
  assert.equal(note.text, "fechar versao 1");
  assert.match(fs.readFileSync(filePath, "utf8"), /fechar versao 1/);
  fs.rmSync(folder, { recursive: true, force: true });
});
