"""
Generate Vietnamese TTS invitation audio using gTTS and convert to 16 kHz mono PCM WAV
for NVIDIA Audio2Face-3D offline lip-sync preprocessing.

Reads event configuration from src/config/invitation-data.json and caches outputs by SHA-256
so repeated runs avoid redundant Google Translate TTS network calls.
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from gtts import gTTS

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CONFIG_PATH = os.path.join(ROOT_DIR, "src", "config", "invitation-data.json")
MP3_PATH = os.path.join(ROOT_DIR, "assets", "audio", "invitation.mp3")
WAV_PATH = os.path.join(ROOT_DIR, "assets", "audio", "invitation.wav")
CACHE_META_PATH = os.path.join(ROOT_DIR, ".cache", "tts-cache.json")


def build_speech_text(cfg: dict) -> str:
    spoken_time = cfg.get("spokenTime") or cfg.get("time", "")
    spoken_date = cfg.get("spokenDate") or cfg.get("date", "")
    return (
        cfg["speechTemplate"]
        .replace("{spokenTime}", spoken_time)
        .replace("{spokenDate}", spoken_date)
        .replace("{time}", cfg.get("time", ""))
        .replace("{date}", cfg.get("date", ""))
        .replace("{location}", cfg.get("location", ""))
        .replace("{address}", cfg.get("address", ""))
        .strip()
    )


def convert_mp3_to_wav(mp3_path: str, wav_path: str) -> None:
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        mp3_path,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-sample_fmt",
        "s16",
        "-c:a",
        "pcm_s16le",
        wav_path,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg failed ({res.returncode}): {res.stderr}")


def probe_audio(path: str) -> dict:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "stream=sample_rate,channels,codec_name,duration",
        "-of",
        "json",
        path,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    data = json.loads(res.stdout)
    stream = data["streams"][0]
    return {
        "codec": stream.get("codec_name"),
        "sampleRate": int(stream.get("sample_rate", 0)),
        "channels": int(stream.get("channels", 0)),
        "durationSec": round(float(stream.get("duration", 0.0)), 3),
    }


def synthesize_with_retry(text: str, mp3_path: str, retries: int = 3) -> None:
    last_err = None
    for attempt in range(1, retries + 1):
        try:
            tts = gTTS(text=text, lang="vi", tld="com", slow=False)
            tts.save(mp3_path)
            return
        except Exception as exc:
            last_err = exc
            wait_sec = 2 ** attempt
            print(f"[Attempt {attempt}/{retries}] gTTS error: {exc}. Retrying in {wait_sec}s...", file=sys.stderr)
            time.sleep(wait_sec)
    raise RuntimeError(f"gTTS failed after {retries} attempts: {last_err}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate Vietnamese TTS invitation audio.")
    parser.add_argument("--force", action="store_true", help="Regenerate even if text hash matches cache.")
    args = parser.parse_args()

    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    text = build_speech_text(cfg)
    text_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()

    os.makedirs(os.path.dirname(MP3_PATH), exist_ok=True)
    os.makedirs(os.path.dirname(CACHE_META_PATH), exist_ok=True)

    cache_hit = False
    if not args.force and os.path.isfile(MP3_PATH) and os.path.isfile(WAV_PATH) and os.path.isfile(CACHE_META_PATH):
        try:
            with open(CACHE_META_PATH, "r", encoding="utf-8") as f:
                meta = json.load(f)
            if meta.get("textHash") == text_hash:
                cache_hit = True
        except Exception:
            cache_hit = False

    if cache_hit:
        print("Using cached TTS audio (text unchanged).")
    else:
        print("Generating Vietnamese TTS via gTTS...")
        synthesize_with_retry(text, MP3_PATH)
        print("Converting MP3 -> 16 kHz mono PCM WAV via ffmpeg...")
        convert_mp3_to_wav(MP3_PATH, WAV_PATH)
        with open(CACHE_META_PATH, "w", encoding="utf-8") as f:
            json.dump({"textHash": text_hash, "text": text}, f, indent=2, ensure_ascii=False)

    mp3_info = probe_audio(MP3_PATH)
    wav_info = probe_audio(WAV_PATH)
    print("TTS text:\n" + text)
    print("MP3:", MP3_PATH, f"({os.path.getsize(MP3_PATH)} bytes)", mp3_info)
    print("WAV:", WAV_PATH, f"({os.path.getsize(WAV_PATH)} bytes)", wav_info)


if __name__ == "__main__":
    main()
