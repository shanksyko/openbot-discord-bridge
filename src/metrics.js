import fs from "node:fs";
import { REQUEST_LOG_PATH } from "./paths.js";

function readRows(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const rows = [];
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // skip malformed lines
    }
  }
  return rows;
}

export function summarizeMetrics(filePath = REQUEST_LOG_PATH) {
  const rows = readRows(filePath);
  const byAgent = new Map();
  let completed = 0;
  let failed = 0;
  let elapsedTotal = 0;
  let elapsedCount = 0;
  for (const row of rows) {
    const agent = String(row.agent || "desconhecido");
    if (!byAgent.has(agent)) {
      byAgent.set(agent, { agent, requests: 0, completed: 0, failed: 0, elapsedTotal: 0, elapsedCount: 0 });
    }
    const item = byAgent.get(agent);
    if (row.event === "submitted") item.requests += 1;
    if (row.event === "finished") {
      if (row.status === "completed") {
        completed += 1;
        item.completed += 1;
      } else {
        failed += 1;
        item.failed += 1;
      }
      const elapsed = Number(row.elapsed_sec);
      if (Number.isFinite(elapsed)) {
        elapsedTotal += elapsed;
        elapsedCount += 1;
        item.elapsedTotal += elapsed;
        item.elapsedCount += 1;
      }
    }
    if (row.event === "failed") {
      failed += 1;
      item.failed += 1;
    }
  }
  const agents = [...byAgent.values()]
    .map((item) => ({
      agent: item.agent,
      requests: item.requests,
      completed: item.completed,
      failed: item.failed,
      avgSec: item.elapsedCount ? Number((item.elapsedTotal / item.elapsedCount).toFixed(1)) : null,
    }))
    .sort((a, b) => b.requests - a.requests || a.agent.localeCompare(b.agent));
  return {
    requests: agents.reduce((sum, item) => sum + item.requests, 0),
    completed,
    failed,
    avgSec: elapsedCount ? Number((elapsedTotal / elapsedCount).toFixed(1)) : null,
    agents,
  };
}
