import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./paths.js";

const SCRIPT_PATH = path.join(ROOT, "transcribe.py");
const VENDOR_DIR = path.join(ROOT, "runtime", "py");
const MODEL_DIR = path.join(ROOT, "models", "whisper");

// OPENBOT_PYTHON aponta um Python específico; sem ele, usa o do PATH.
export function pythonExecutable({ env = process.env, platform = process.platform } = {}) {
  const explicit = String(env.OPENBOT_PYTHON || "").trim();
  if (explicit) return explicit;
  return platform === "win32" ? "python" : "python3";
}

export function transcriberReady() {
  return fs.existsSync(SCRIPT_PATH) && fs.existsSync(path.join(VENDOR_DIR, "faster_whisper"));
}

function runPython(args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExecutable(), args, {
      cwd: ROOT,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONPATH: VENDOR_DIR,
        HF_HOME: path.join(ROOT, "models", "huggingface"),
        HUGGINGFACE_HUB_CACHE: path.join(ROOT, "models", "huggingface", "hub"),
        HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
        OPENBOT_WHISPER_MODEL: process.env.OPENBOT_WHISPER_MODEL || "small",
      },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("transcricao excedeu o tempo"));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `transcricao falhou (${code})`));
    });
  });
}

export async function transcribeFile(filePath, options = {}) {
  if (!transcriberReady()) throw new Error("transcritor ausente");
  if (!filePath || !fs.existsSync(filePath)) throw new Error("arquivo de audio ausente");
  fs.mkdirSync(MODEL_DIR, { recursive: true });
  return runPython([SCRIPT_PATH, filePath], options);
}

export async function transcribeVoiceFiles(paths = []) {
  const transcripts = [];
  for (const filePath of paths) {
    try {
      transcripts.push(await transcribeFile(filePath));
    } catch {
      transcripts.push("");
    }
  }
  return transcripts;
}
