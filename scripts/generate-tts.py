"""
Generate Vietnamese TTS invitation audio using the ElevenLabs API and convert to
16 kHz mono PCM WAV for NVIDIA Audio2Face-3D offline lip-sync preprocessing.

Reads event configuration from src/config/invitation-data.json and caches outputs
by SHA-256 (text + voice_id + model_id) so repeated runs avoid redundant API calls.

Environment variables:
  ELEVENLABS_API_KEY   Required ElevenLabs API key (or pass --api-key)
  ELEVENLABS_VOICE_ID  Optional voice ID (default: EXAVITQu4vr4xnSDxMaL)
  ELEVENLABS_MODEL_ID  Optional model ID (default: eleven_multilingual_v2)
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CONFIG_PATH = os.path.join(ROOT_DIR, "src", "config", "invitation-data.json")
MP3_PATH = os.path.join(ROOT_DIR, "assets", "audio", "invitation.mp3")
WAV_PATH = os.path.join(ROOT_DIR, "assets", "audio", "invitation.wav")
CACHE_META_PATH = os.path.join(ROOT_DIR, ".cache", "tts-cache.json")

DEFAULT_VOICE_ID = "EXAVITQu4vr4xnSDxMaL"
DEFAULT_MODEL_ID = "eleven_multilingual_v2"


def load_dotenv(env_path: str) -> None:
    if not os.path.isfile(env_path):
        return
    with open(env_path, "r", encoding="utf-8") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value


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


def synthesize_elevenlabs(
    text: str,
    mp3_path: str,
    api_key: str,
    voice_id: str,
    model_id: str,
    retries: int = 3,
) -> None:
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128"
    payload = json.dumps(
        {
            "text": text,
            "model_id": model_id,
            "voice_settings": {
                "stability": 0.55,
                "similarity_boost": 0.78,
                "style": 0.25,
                "use_speaker_boost": True,
            },
        }
    ).encode("utf-8")

    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg",
    }

    last_err = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=60) as resp:
                audio_bytes = resp.read()
            if len(audio_bytes) < 1024:
                raise RuntimeError(f"Unexpectedly small ElevenLabs response ({len(audio_bytes)} bytes)")
            with open(mp3_path, "wb") as f:
                f.write(audio_bytes)
            return
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            last_err = f"HTTP {exc.code}: {body}"
            if exc.code in (400, 401, 402, 403, 404, 422):
                raise RuntimeError(f"ElevenLabs API error ({last_err})") from exc
        except Exception as exc:
            last_err = str(exc)

        wait_sec = 2 ** attempt
        print(
            f"[Attempt {attempt}/{retries}] ElevenLabs error: {last_err}. Retrying in {wait_sec}s...",
            file=sys.stderr,
        )
        time.sleep(wait_sec)

    raise RuntimeError(f"ElevenLabs TTS failed after {retries} attempts: {last_err}")


def main() -> None:
    load_dotenv(os.path.join(ROOT_DIR, ".env"))
    parser = argparse.ArgumentParser(description="Generate Vietnamese TTS invitation audio via ElevenLabs.")
    parser.add_argument("--force", action="store_true", help="Regenerate even if cache key matches.")
    parser.add_argument("--api-key", default=os.environ.get("ELEVENLABS_API_KEY", ""), help="ElevenLabs API key.")
    parser.add_argument("--voice-id", default=os.environ.get("ELEVENLABS_VOICE_ID", DEFAULT_VOICE_ID), help="ElevenLabs voice ID.")
    parser.add_argument("--model-id", default=os.environ.get("ELEVENLABS_MODEL_ID", DEFAULT_MODEL_ID), help="ElevenLabs model ID.")
    args = parser.parse_args()

    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    text = build_speech_text(cfg)
    cache_key_src = json.dumps(
        {"provider": "elevenlabs", "voiceId": args.voice_id, "modelId": args.model_id, "text": text},
        sort_keys=True,
        ensure_ascii=False,
    )
    text_hash = hashlib.sha256(cache_key_src.encode("utf-8")).hexdigest()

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
        print("Using cached ElevenLabs TTS audio (config unchanged).")
    else:
        if not args.api_key:
            raise RuntimeError(
                "Missing ELEVENLABS_API_KEY. Set ELEVENLABS_API_KEY in your environment or pass --api-key."
            )
        print(f"Generating Vietnamese TTS via ElevenLabs (voice={args.voice_id}, model={args.model_id})...")
        synthesize_elevenlabs(text, MP3_PATH, args.api_key, args.voice_id, args.model_id)
        print("Converting MP3 -> 16 kHz mono PCM WAV via ffmpeg...")
        convert_mp3_to_wav(MP3_PATH, WAV_PATH)
        with open(CACHE_META_PATH, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "provider": "elevenlabs",
                    "voiceId": args.voice_id,
                    "modelId": args.model_id,
                    "textHash": text_hash,
                    "text": text,
                },
                f,
                indent=2,
                ensure_ascii=False,
            )

    mp3_info = probe_audio(MP3_PATH)
    wav_info = probe_audio(WAV_PATH)
    print("TTS text:\n" + text)
    print("MP3:", MP3_PATH, f"({os.path.getsize(MP3_PATH)} bytes)", mp3_info)
    print("WAV:", WAV_PATH, f"({os.path.getsize(WAV_PATH)} bytes)", wav_info)


if __name__ == "__main__":
    main()
