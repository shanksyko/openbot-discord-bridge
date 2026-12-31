import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./paths.js";

export const NOTES_PATH = path.join(DATA_DIR, "notes.jsonl");
export const REMINDERS_PATH = path.join(DATA_DIR, "reminders.json");

export function saveNote({ text, author, channel, messageId }, filePath = NOTES_PATH) {
  const note = {
    at: Math.floor(Date.now() / 1000),
    author: String(author || "").slice(0, 80),
    channel: String(channel || "").slice(0, 80),
    messageId: String(messageId || ""),
    text: String(text || "").trim().slice(0, 1500),
  };
  if (!note.text) throw new Error("A nota esta vazia.");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(note)}\n`, "utf8");
  return note;
}

export function loadReminders(filePath = REMINDERS_PATH) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export function saveReminder({ text, dueAt, channelId, author }, filePath = REMINDERS_PATH) {
  const items = loadReminders(filePath);
  const reminder = {
    id: `${Date.now()}`,
    text: String(text || "").trim().slice(0, 500),
    dueAt: Number(dueAt),
    channelId: String(channelId || ""),
    author: String(author || "").slice(0, 80),
    sent: false,
  };
  if (!reminder.text || !Number.isFinite(reminder.dueAt)) throw new Error("Lembrete invalido.");
  items.push(reminder);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(items, null, 2)}\n`, "utf8");
  return reminder;
}

export function dueReminders(nowSec = Date.now() / 1000, filePath = REMINDERS_PATH) {
  return loadReminders(filePath).filter((item) => !item.sent && Number(item.dueAt) <= nowSec);
}

export function markReminderSent(id, filePath = REMINDERS_PATH) {
  const items = loadReminders(filePath).map((item) => (item.id === id ? { ...item, sent: true } : item));
  fs.writeFileSync(filePath, `${JSON.stringify(items, null, 2)}\n`, "utf8");
}
