#!/usr/bin/env python3
"""Transcreve audio local com faster-whisper. Nao envia o arquivo para fora do PC."""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENDOR = ROOT / "runtime" / "py"
MODEL_DIR = ROOT / "models" / "whisper"
HF_HOME = ROOT / "models" / "huggingface"

if VENDOR.is_dir():
    sys.path.insert(0, str(VENDOR))

os.environ.setdefault("HF_HOME", str(HF_HOME))
os.environ.setdefault("HUGGINGFACE_HUB_CACHE", str(HF_HOME / "hub"))
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")


def patch_av_open() -> None:
    import av

    original = av.open

    def open_compat(*args, **kwargs):
        kwargs.pop("metadata_errors", None)
        return original(*args, **kwargs)

    av.open = open_compat


def transcriber_ready() -> bool:
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        return False
    return True


def transcribe(audio_path: str) -> str:
    patch_av_open()
    from faster_whisper import WhisperModel

    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    HF_HOME.mkdir(parents=True, exist_ok=True)
    model_size = os.environ.get("OPENBOT_WHISPER_MODEL", "small").strip() or "small"
    model = WhisperModel(
        model_size,
        device="cpu",
        compute_type="int8",
        download_root=str(MODEL_DIR),
    )
    # OPENBOT_WHISPER_LANG fixa o idioma (pt, en...); vazio = detecção automática.
    language = os.environ.get("OPENBOT_WHISPER_LANG", "").strip() or None
    segments, _info = model.transcribe(audio_path, language=language, vad_filter=True)
    return " ".join(segment.text.strip() for segment in segments if segment.text.strip()).strip()


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "--ready":
        if transcriber_ready():
            print("ok")
            return 0
        print("FALTA")
        return 1
    if len(sys.argv) < 2:
        print("uso: transcribe.py <arquivo>", file=sys.stderr)
        return 2
    audio_path = sys.argv[1]
    if not Path(audio_path).is_file():
        print(f"arquivo ausente: {audio_path}", file=sys.stderr)
        return 1
    print(transcribe(audio_path))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
