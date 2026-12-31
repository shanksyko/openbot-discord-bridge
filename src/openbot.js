import fs from "node:fs";
import path from "node:path";
import { automationDir } from "./paths.js";

const FINAL_STATUSES = new Set(["completed", "failed", "interrupted", "cancelled"]);

export function automationReady() {
  const dir = automationDir();
  return fs.existsSync(path.join(dir, "url")) && fs.existsSync(path.join(dir, "token"));
}

function readAutomation() {
  const dir = automationDir();
  const urlPath = path.join(dir, "url");
  const tokenPath = path.join(dir, "token");
  if (!fs.existsSync(urlPath) || !fs.existsSync(tokenPath)) {
    throw new Error(
      "Local scripts desligado: ligue em cada agente (Configuracoes > Permissoes > Local scripts) e deixe o OpenBot aberto.",
    );
  }
  const url = fs.readFileSync(urlPath, "utf8").trim().replace(/\/+$/, "");
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  if (!url || !token) throw new Error("Arquivos de Local scripts vazios.");
  return { url, token };
}

export async function openbotRequest(method, route, body = null, timeoutMs = 30000) {
  const { url, token } = readAutomation();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${url}${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: body == null ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await response.text();
    let payload = null;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = { error: raw };
      }
    }
    return { status: response.status, payload };
  } finally {
    clearTimeout(timer);
  }
}

export async function listLocalAgents() {
  const { status, payload } = await openbotRequest("GET", "/v1/agents");
  if (status !== 200 || !Array.isArray(payload)) {
    throw new Error(`GET /v1/agents falhou (${status}): ${JSON.stringify(payload)}`);
  }
  return payload;
}

export async function askAgent(agentId, text, clientMessageId) {
  const { status, payload } = await openbotRequest("POST", `/v1/agents/${agentId}/messages`, {
    text,
    clientMessageId,
  });
  if (status !== 202 || !payload || typeof payload !== "object") {
    throw new Error(`envio ao agente falhou (${status}): ${JSON.stringify(payload)}`);
  }
  const deliveryId = payload.deliveries?.[0]?.id;
  if (!deliveryId) throw new Error("OpenBot nao devolveu delivery");
  return String(deliveryId);
}

async function readDelivery(agentId, deliveryId) {
  const { status, payload } = await openbotRequest(
    "GET",
    `/v1/agents/${agentId}/deliveries/${deliveryId}`,
  );
  if (status !== 200 || !payload || typeof payload !== "object") {
    throw new Error(`leitura da delivery falhou (${status}): ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function readPending(agentId) {
  const { status, payload } = await openbotRequest("GET", `/v1/agents/${agentId}/pending`);
  if (status !== 200 || !payload || typeof payload !== "object") return {};
  return payload;
}

function pendingNeedsPerson(pending) {
  return ["prompts", "approvals", "browserTakeovers"].some((key) => (pending[key] || []).length);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForAnswer(agentId, deliveryId, timeoutSec, pollSec, onProgress = null) {
  const deadline = Date.now() + timeoutSec * 1000;
  let warnedPending = false;
  while (Date.now() < deadline) {
    const delivery = await readDelivery(agentId, deliveryId);
    if (typeof onProgress === "function") {
      try {
        await onProgress(delivery);
      } catch {
        // progress on Discord is best-effort
      }
    }
    const status = String(delivery.status || "");
    if (FINAL_STATUSES.has(status)) {
      if (status === "completed") {
        const answer = delivery.answer;
        if (typeof answer === "string" && answer.trim()) return answer.trim();
        return "(o agente terminou sem texto)";
      }
      return `Nao consegui concluir (status: ${status}): ${delivery.error || status}`;
    }
    if (!warnedPending && pendingNeedsPerson(await readPending(agentId))) {
      warnedPending = true;
      return "O agente precisa de uma resposta sua no OpenBot (pergunta, aprovacao ou navegador). Abra o app e continue la.";
    }
    await sleep(pollSec * 1000);
  }
  return "O agente ainda esta trabalhando. Tente de novo em instantes.";
}

export function deliveryStatusLabel(status) {
  return (
    {
      queued: "na fila",
      accepted: "na fila",
      running: "trabalhando",
      in_progress: "trabalhando",
      waiting: "aguardando uma etapa",
    }[status] || "trabalhando"
  );
}
