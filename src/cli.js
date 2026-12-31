#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import { parseArgs } from "node:util";
import { runCheck } from "./check.js";
import { runBridge } from "./bridge.js";
import { readOpenBotChannels } from "./channels.js";
import { readMessageSyncConfig } from "./chat-catalog.js";
import { ensureConfigFile, loadConfig } from "./config.js";
import { formatSearchResults, searchDiscord } from "./discord-search.js";
import { buildMessageSyncPreview, writeMessageSyncPreview } from "./message-sync.js";
import { resolveVaultDir, writeVaultIndex } from "./vault-sync.js";
import { APP_LOG_PATH, LOCK_PATH, UI_HOST, UI_PORT, openbotDbPath } from "./paths.js";
import { createLogger } from "./logger.js";
import { pidAlive } from "./state.js";
import {
  probeUiPanel,
  startUiServer,
  startWindowsBridgeService,
  waitForUiPanel,
  windowsBridgeServiceStatus,
} from "./ui-server.js";

for (const stream of [process.stdout, process.stderr]) {
  if (stream?._handle?.setBlocking) stream._handle.setBlocking(true);
}

function usage() {
  console.log(`Uso:
  node src/cli.js check           Confere tokens, Local scripts e discord.js
  node src/cli.js start           Sobe os bots e o painel local
  node src/cli.js ui              Abre o painel local de configuracao
  node src/cli.js status          Mostra se o bridge esta rodando
  node src/cli.js chats-preview   Monta a previa dos chats, sem publicar
  node src/cli.js buscar "termo" [--canal nome] [--limite 5]
                                  Busca no Discord, so leitura, com trechos curtos`);
}

async function main() {
  const command = process.argv[2] || "start";
  if (command === "help" || command === "--help" || command === "-h") {
    usage();
    return 0;
  }
  if (command === "check" || command === "--check") {
    return runCheck();
  }
  if (command === "buscar") {
    const { values, positionals } = parseArgs({
      args: process.argv.slice(3),
      options: { canal: { type: "string" }, limite: { type: "string" } },
      allowPositionals: true,
    });
    const result = await searchDiscord({
      config: loadConfig(),
      query: positionals.join(" "),
      channel: values.canal,
      limit: values.limite,
    });
    console.log(formatSearchResults(result));
    return 0;
  }
  if (command === "chats-preview") {
    const config = loadConfig();
    const preview = buildMessageSyncPreview({ config, dbPath: openbotDbPath() });
    console.log(`anexos faltando: ${preview.missingAttachments || 0}`);
    writeMessageSyncPreview(preview);
    if (readMessageSyncConfig(config).vault) {
      writeVaultIndex({ vaultDir: resolveVaultDir(config), preview, apply: false });
    }
    console.log(`chats: ${preview.chats.length}`);
    console.log(`mensagens visiveis: ${preview.visibleMessages}`);
    console.log(`anexos: ${preview.attachments}`);
    console.log(`apply: ${preview.apply}`);
    for (const chat of preview.chats) {
      const dest = chat.createThread ? `thread ${chat.discordName}` : `#${chat.discordName}`;
      console.log(`  ${chat.kind} ${chat.name} -> ${dest} (${chat.visibleMessages} msg)`);
    }
    return 0;
  }
  if (command === "status") {
    if (!fs.existsSync(LOCK_PATH)) {
      console.log("bridge: parado");
      return 1;
    }
    const pid = Number(fs.readFileSync(LOCK_PATH, "utf8").trim());
    if (pidAlive(pid)) {
      console.log(`bridge: rodando (pid ${pid})`);
      return 0;
    }
    console.log("bridge: lock antigo, processo ausente");
    return 1;
  }
  if (command === "ui") {
    const url = `http://${UI_HOST}:${UI_PORT}`;
    const openPanel = () => {
      const [command, args] =
        process.platform === "win32"
          ? ["cmd.exe", ["/c", "start", "", url]]
          : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
      const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
      child.on("error", () => {}); // sem navegador: o endereço já foi impresso
      child.unref();
    };
    if (await probeUiPanel()) {
      console.log(`Painel local: ${url}`);
      openPanel();
      return 0;
    }
    const serviceStatus = await windowsBridgeServiceStatus();
    if (serviceStatus) {
      if (serviceStatus !== "Running") await startWindowsBridgeService();
      if (!(await waitForUiPanel())) {
        throw new Error("O servico esta instalado, mas o painel local ainda nao respondeu. Nenhum segundo processo foi iniciado.");
      }
      console.log(`Painel local: ${url}`);
      openPanel();
      return 0;
    }
    const first = ensureConfigFile();
    if (first.created) console.log(`Configuração inicial criada em ${first.configPath}`);
    await startUiServer();
    console.log(`Painel local: ${url}`);
    openPanel();
    return new Promise(() => {});
  }
  if (command === "start") {
    await runBridge();
    return 0;
  }
  if (["service-start", "service-preflight"].includes(command) && process.platform === "win32") {
    const [, , , automationDir, dbPath] = process.argv;
    if (automationDir) process.env.OPENBOT_AUTOMATION_DIR = automationDir;
    if (dbPath) process.env.OPENBOT_DB = dbPath;
    const log = createLogger({ filePath: APP_LOG_PATH });
    try {
      if (command === "service-preflight") {
        if (await runCheck({ log: () => {} })) throw new Error("Verificacao dos tokens ou Local scripts falhou.");
        readOpenBotChannels();
        const gateway = await fetch("https://discord.com/api/v10/gateway", { signal: AbortSignal.timeout(10000) });
        if (!gateway.ok) throw new Error(`Gateway Discord retornou HTTP ${gateway.status}.`);
        await gateway.body?.cancel();
        log.info("servico Windows: tokens, Local scripts, banco e rede validados na conta da tarefa.");
        return 0;
      }
      await runBridge();
    } catch (error) {
      log.error(`servico Windows: ${error.message}`);
      return 1;
    }
    return 0;
  }
  usage();
  return 1;
}

main()
  .then((code) => {
    if (typeof code === "number") process.exit(code);
  })
  .catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
