import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import {
  isValidTokenEnv,
  loadConfig,
  looksLikeDiscordToken,
  mergePublicConfig,
  publicConfig,
  saveConfigSafe,
  saveTokenFile,
} from "./config.js";
import { runCheck } from "./check.js";
import { CONFIG_PATH, LOCK_PATH, MESSAGE_SYNC_PATH, MESSAGE_SYNC_PREVIEW_PATH, REQUEST_LOG_PATH, ROOT, STATUS_PATH, SYNC_PATH, SYNC_PREVIEW_PATH, UI_HOST, UI_PORT } from "./paths.js";
import { loadMessageSyncState } from "./message-sync.js";
import { readBridgeState, readPanelOptions, restartBridgeProcess } from "./panel-api.js";
import { summarizeMetrics } from "./metrics.js";
import { readActivityEvents } from "./state.js";
import { loadSyncState } from "./sync.js";

function previousPathFor(configPath) {
  return configPath.replace(/\.json$/i, ".previous.json");
}

function publicSyncSummary(syncPath) {
  try {
    const state = loadSyncState(syncPath);
    return {
      lastAt: state.lastSyncAt ?? null,
      pending: (state.jobs || [])
        .filter((job) => job.status === "creating" || job.status === "pending")
        .map((job) => ({
          direction: job.direction ?? null,
          discordName: job.discordName ?? null,
          openbotName: job.openbotName ?? null,
          status: job.status ?? null,
          error: job.error ?? null,
        })),
    };
  } catch {
    return null;
  }
}

const PUBLIC_DIR = path.join(ROOT, "public");
const runFile = promisify(execFile);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(payload);
}

const MAX_BODY_BYTES = 1024 * 1024;

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > limit) {
        const err = new Error("Pedido grande demais para o painel.");
        err.status = 413;
        reject(err);
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(req, res) {
  const urlPath = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  const filePath = path.normalize(path.join(PUBLIC_DIR, urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    send(res, 403, { error: "forbidden" });
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    send(res, 404, { error: "not found" });
    return;
  }
  send(res, 200, fs.readFileSync(filePath, "utf8"), MIME[path.extname(filePath)] || "text/plain; charset=utf-8");
}

// Confere o token com o Discord (GET /users/@me). Nunca registra nem devolve o token.
export async function verifyDiscordToken(token, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const response = await fetchImpl("https://discord.com/api/v10/users/@me", {
    headers: { Authorization: `Bot ${token}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) return { ok: false, status: response.status };
  const user = await response.json().catch(() => ({}));
  return { ok: true, status: response.status, botName: String(user?.username || "") };
}

async function saveTokenFromPanel(body, { dataDir, verifyToken }) {
  const tokenEnv = String(body?.tokenEnv || "").trim();
  const token = String(body?.token || "").trim();
  if (!isValidTokenEnv(tokenEnv)) {
    return { status: 400, body: { error: "Nome da variável do token inválido: use letras, números e _." } };
  }
  if (!looksLikeDiscordToken(token)) {
    return { status: 400, body: { error: "Isso não parece um token de bot. Copie em Developer Portal > Bot > Reset Token." } };
  }
  let verified = false;
  let botName = "";
  let warning = "";
  try {
    const check = await verifyToken(token);
    if (check?.ok) {
      verified = true;
      botName = String(check.botName || "");
    } else if (check?.status === 401) {
      return { status: 400, body: { error: "O Discord recusou este token. Gere um novo em Developer Portal > Bot > Reset Token." } };
    } else {
      warning = `O Discord não confirmou o token agora (HTTP ${check?.status ?? "?"}). Ele foi salvo assim mesmo.`;
    }
  } catch {
    warning = "Sem conexão com o Discord para conferir o token. Ele foi salvo assim mesmo.";
  }
  saveTokenFile({ tokenEnv, token, dataDir });
  return { status: 200, body: { ok: true, tokenEnv, tokenPresent: true, verified, botName, warning } };
}

export function startUiServer({
  host = UI_HOST,
  port = UI_PORT,
  configPath = CONFIG_PATH,
  requestLogPath = REQUEST_LOG_PATH,
  syncPath = SYNC_PATH,
  lockPath = LOCK_PATH,
  statusPath = STATUS_PATH,
  loaders = {},
  restartBridge = restartBridgeProcess,
  verifyToken = verifyDiscordToken,
} = {}) {
  if (host !== UI_HOST) throw new Error("O painel precisa escutar no endereço local.");
  // Tokens colados no painel ficam ao lado do bots.json, em tokens/.
  const dataDir = path.dirname(configPath);
  const view = (data) => publicConfig(data, { dataDir });
  const server = http.createServer(async (req, res) => {
    try {
      const authority = req.headers.host;
      if (authority !== `${UI_HOST}:${req.socket.localPort}`) {
        send(res, 403, { error: "Abra o painel pelo endereço local indicado." });
        return;
      }
      if (req.method !== "GET" && req.headers.origin !== `http://${authority}`) {
        send(res, 403, { error: "Abra o painel local para alterar a configuração." });
        return;
      }
      if (req.method === "GET" && req.url === "/api/config") {
        send(res, 200, view(loadConfig(configPath)));
        return;
      }
      if (req.method === "POST" && req.url === "/api/token") {
        const result = await saveTokenFromPanel(await readBody(req), { dataDir, verifyToken });
        send(res, result.status, result.body);
        return;
      }
      if (req.method === "PUT" && req.url === "/api/config") {
        const incoming = await readBody(req);
        if (typeof incoming?.revision !== "string" || !incoming.revision) {
          send(res, 400, { error: "Recarregue o painel antes de salvar." });
          return;
        }
        const current = loadConfig(configPath);
        const next = mergePublicConfig(current, incoming);
        saveConfigSafe(next, { configPath, expectedRevision: incoming.revision });
        send(res, 200, view(loadConfig(configPath)));
        return;
      }
      if (req.method === "GET" && req.url === "/api/sync") {
        const preview = fs.existsSync(SYNC_PREVIEW_PATH)
          ? JSON.parse(fs.readFileSync(SYNC_PREVIEW_PATH, "utf8"))
          : { actions: [] };
        send(res, 200, { state: loadSyncState(syncPath), preview });
        return;
      }
      if (req.method === "GET" && req.url === "/api/message-sync") {
        const preview = fs.existsSync(MESSAGE_SYNC_PREVIEW_PATH)
          ? JSON.parse(fs.readFileSync(MESSAGE_SYNC_PREVIEW_PATH, "utf8"))
          : { chats: [] };
        send(res, 200, { state: loadMessageSyncState(MESSAGE_SYNC_PATH), preview });
        return;
      }
      if (req.method === "GET" && req.url === "/api/activity") {
        send(res, 200, {
          events: readActivityEvents(requestLogPath, 50),
          metrics: summarizeMetrics(requestLogPath),
          sync: publicSyncSummary(syncPath),
        });
        return;
      }
      if (req.method === "GET" && req.url === "/api/options") {
        send(res, 200, await readPanelOptions(configPath, loaders));
        return;
      }
      if (req.method === "GET" && req.url === "/api/bridge") {
        send(res, 200, readBridgeState({ lockPath, statusPath, configPath }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/restart") {
        const result = await restartBridge({ lockPath, requestLogPath });
        send(res, 200, result);
        return;
      }
      if (req.method === "GET" && req.url === "/api/check") {
        const lines = [];
        const code = await runCheck({ log: (line) => lines.push(String(line)) });
        send(res, 200, { ok: code === 0, output: lines.join("\n") });
        return;
      }
      if (req.method === "POST" && req.url === "/api/restore") {
        const previousPath = previousPathFor(configPath);
        if (!fs.existsSync(previousPath)) {
          send(res, 400, { error: "Não há bots.previous.json para restaurar." });
          return;
        }
        const previous = loadConfig(previousPath);
        saveConfigSafe(previous, { configPath });
        send(res, 200, view(loadConfig(configPath)));
        return;
      }
      if (req.method === "POST" && req.url === "/api/start") {
        const script = path.join(ROOT, process.platform === "win32" ? "start.ps1" : "start.sh");
        if (process.platform === "win32") {
          spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], {
            cwd: ROOT,
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          }).unref();
        } else {
          spawn("bash", [script], { cwd: ROOT, detached: true, stdio: "ignore" }).unref();
        }
        send(res, 200, { ok: true, message: "Inicializacao solicitada" });
        return;
      }
      if (req.method === "GET") {
        serveStatic(req, res);
        return;
      }
      send(res, 405, { error: "method not allowed" });
    } catch (err) {
      send(res, Number(err.status) || 400, { error: err.message });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

export async function probeUiPanel({ host = UI_HOST, port = UI_PORT } = {}) {
  try {
    const response = await fetch(`http://${host}:${port}/api/bridge`, {
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function windowsBridgeServiceStatus() {
  if (process.platform !== "win32") return null;
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const { stdout } = await runFile(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$s = Get-Service -Name 'OpenBotDiscordBridge' -ErrorAction SilentlyContinue; if ($s) { $s.Status }",
      ],
      { windowsHide: true, timeout: 8000 },
    );
    const status = String(stdout || "").trim();
    return status || null;
  } catch {
    return null;
  }
}

export async function startWindowsBridgeService() {
  if (process.platform !== "win32") return false;
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await runFile(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$s = Get-Service -Name 'OpenBotDiscordBridge' -ErrorAction Stop; if ($s.Status -ne 'Running') { Start-Service -InputObject $s }",
    ],
    { windowsHide: true, timeout: 20000 },
  );
  return true;
}

export async function waitForUiPanel({ host = UI_HOST, port = UI_PORT, timeoutMs = 25000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeUiPanel({ host, port })) return true;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return probeUiPanel({ host, port });
}

export async function ensureUiServer(options = {}) {
  const port = options.port ?? UI_PORT;
  const host = options.host || UI_HOST;
  const attempts = Math.max(1, Number(options.bindAttempts || 8));
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const server = await startUiServer(options);
      return { server, owned: true, alreadyRunning: false, port: server.address().port };
    } catch (err) {
      lastError = err;
      if (err?.code !== "EADDRINUSE") throw err;
      if (await probeUiPanel({ host, port })) {
        return { server: null, owned: false, alreadyRunning: true, port };
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw lastError;
}
