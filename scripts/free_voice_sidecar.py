#!/usr/bin/env python3
"""Local free OpenAI-compatible Audio Sidecar (ASR: faster-whisper in-memory, TTS: edge-tts + LRU cache).

Binds strictly to 127.0.0.1. Speaks standard OpenAI endpoints so apps/server can connect
via VOICE_AGENT_ASR_BASE_URL / VOICE_AGENT_TTS_BASE_URL with zero Node native dependencies:
  - GET  /health
  - POST /v1/audio/transcriptions  (multipart/form-data: file=audio.wav)
  - POST /v1/audio/speech          (application/json: {input, voice})
"""

import asyncio
from collections import OrderedDict
import email
from email import policy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import struct
import sys
import threading
import time
import numpy as np

HOST = os.environ.get("FREE_VOICE_HOST", "127.0.0.1").strip()
PORT = int(os.environ.get("FREE_VOICE_PORT", "8310"))
DEFAULT_TOKEN = "local-free-voice"
TOKEN = os.environ.get("FREE_VOICE_TOKEN", DEFAULT_TOKEN).strip()
ALLOW_REMOTE = os.environ.get("FREE_VOICE_ALLOW_REMOTE", "0").strip() == "1"
MAX_CONCURRENT = max(1, int(os.environ.get("FREE_VOICE_MAX_CONCURRENT", "4")))
SOCKET_TIMEOUT = max(1.0, float(os.environ.get("FREE_VOICE_SOCKET_TIMEOUT", "15.0")))
WHISPER_MODEL = os.environ.get("FREE_VOICE_ASR_MODEL", "base")
WHISPER_DEVICE = os.environ.get("FREE_VOICE_ASR_DEVICE", "cpu")
WHISPER_COMPUTE = os.environ.get("FREE_VOICE_ASR_COMPUTE", "int8")
WHISPER_THREADS = int(os.environ.get("FREE_VOICE_ASR_THREADS", "4"))
DEFAULT_VOICE = os.environ.get("FREE_VOICE_TTS_VOICE", "zh-CN-XiaoxiaoNeural")
TTS_TIMEOUT = float(os.environ.get("FREE_VOICE_TTS_TIMEOUT", "6.0"))
TTS_CACHE_MAX = int(os.environ.get("FREE_VOICE_TTS_CACHE_MAX", "128"))
INITIAL_PROMPT = os.environ.get(
    "FREE_VOICE_ASR_PROMPT",
    "以下是普通话服装试穿导购对话：推荐、女装、男装、童装、约会、换一批、试穿、下一件、上一件、拍留念、拍照、门店在哪。",
)
PREWARM_PHRASES = (
    "为您切换服饰。",
    "为您推荐六件服饰。",
    "请在屏幕上确认试穿。",
    "请在屏幕上确认拍留念。",
)

_model_lock = threading.Lock()
_whisper_model = None
_tts_cache_lock = threading.Lock()
_tts_cache: "OrderedDict[tuple[str, str], bytes]" = OrderedDict()
_request_slots = threading.BoundedSemaphore(MAX_CONCURRENT)


def get_whisper():
    global _whisper_model
    with _model_lock:
        if _whisper_model is None:
            from faster_whisper import WhisperModel
            t0 = time.time()
            _whisper_model = WhisperModel(
                WHISPER_MODEL,
                device=WHISPER_DEVICE,
                compute_type=WHISPER_COMPUTE,
                cpu_threads=WHISPER_THREADS,
                local_files_only=True,
            )
            print(
                f"[free-voice-sidecar] loaded faster-whisper={WHISPER_MODEL} ({WHISPER_DEVICE}/{WHISPER_COMPUTE}, threads={WHISPER_THREADS}) in {int((time.time()-t0)*1000)}ms",
                flush=True,
            )
        return _whisper_model


def wav_to_float32_16k(wav_bytes: bytes) -> np.ndarray:
    """Fast zero-disk PCM extractor for standard 16kHz mono 16-bit PCM WAV."""
    if len(wav_bytes) < 44 or wav_bytes[0:4] != b"RIFF" or wav_bytes[8:12] != b"WAVE":
        raise ValueError("not wav")
    offset = 12
    pcm = None
    for _ in range(8):
        if offset + 8 > len(wav_bytes):
            break
        cid = wav_bytes[offset:offset + 4]
        size = struct.unpack_from("<I", wav_bytes, offset + 4)[0]
        body_start = offset + 8
        body_end = body_start + size
        if body_end > len(wav_bytes):
            break
        if cid == b"data":
            pcm = wav_bytes[body_start:body_end]
            break
        offset = body_end + (size & 1)
    if not pcm or len(pcm) % 2 != 0:
        raise ValueError("missing data chunk")
    return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0


def transcribe_wav(wav_bytes: bytes) -> str:
    audio = wav_to_float32_16k(wav_bytes)
    model = get_whisper()
    segments, _ = model.transcribe(
        audio,
        language="zh",
        beam_size=1,
        vad_filter=False,
        without_timestamps=True,
        condition_on_previous_text=False,
        initial_prompt=INITIAL_PROMPT,
    )
    return "".join(seg.text for seg in segments).strip()


async def _edge_tts_bytes(text: str, voice: str) -> bytes:
    import edge_tts
    comm = edge_tts.Communicate(text, voice=voice)
    buf = bytearray()
    async for chunk in comm.stream():
        if chunk.get("type") == "audio":
            buf.extend(chunk["data"])
    return bytes(buf)


def synthesize_mp3(text: str, voice: str) -> bytes:
    key = (voice, text)
    with _tts_cache_lock:
        hit = _tts_cache.get(key)
        if hit is not None:
            _tts_cache.move_to_end(key)
            return hit
    mp3 = asyncio.run(asyncio.wait_for(_edge_tts_bytes(text, voice), timeout=TTS_TIMEOUT))
    if mp3 and TTS_CACHE_MAX > 0:
        with _tts_cache_lock:
            _tts_cache[key] = mp3
            _tts_cache.move_to_end(key)
            while len(_tts_cache) > TTS_CACHE_MAX:
                _tts_cache.popitem(last=False)
    return mp3


def prewarm_tts():
    async def _all():
        for phrase in PREWARM_PHRASES:
            try:
                mp3 = await asyncio.wait_for(_edge_tts_bytes(phrase, DEFAULT_VOICE), timeout=TTS_TIMEOUT)
                if mp3:
                    with _tts_cache_lock:
                        _tts_cache[(DEFAULT_VOICE, phrase)] = mp3
            except Exception:
                pass
    try:
        t0 = time.time()
        asyncio.run(_all())
        print(f"[free-voice-sidecar] prewarmed {len(_tts_cache)}/{len(PREWARM_PHRASES)} TTS phrases in {int((time.time()-t0)*1000)}ms", flush=True)
    except Exception:
        pass


def parse_multipart_file(content_type: str, body: bytes) -> bytes | None:
    raw = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin1") + body
    msg = email.message_from_bytes(raw, policy=policy.default)
    if not msg.is_multipart():
        return None
    for part in msg.iter_parts():
        if part.get_param("name", header="content-disposition") == "file":
            payload = part.get_payload(decode=True)
            return payload if isinstance(payload, bytes) else None
    return None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = SOCKET_TIMEOUT

    def setup(self):
        super().setup()
        self.connection.settimeout(SOCKET_TIMEOUT)

    def log_message(self, fmt: str, *args):
        sys.stderr.write(f"[free-voice-sidecar] {fmt % args}\n")

    def _send(self, status: int, content_type: str, data: bytes):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _json(self, status: int, obj: dict):
        self._send(status, "application/json; charset=utf-8", json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _check_auth(self) -> bool:
        if not TOKEN:
            return True
        auth = self.headers.get("Authorization", "")
        if auth == f"Bearer {TOKEN}":
            return True
        self._json(401, {"error": {"message": "unauthorized"}})
        return False

    def do_GET(self):
        if self.path == "/health":
            self._json(200, {
                "ok": True,
                "asr": f"faster-whisper:{WHISPER_MODEL}",
                "tts": f"edge-tts:{DEFAULT_VOICE}",
                "ttsCached": len(_tts_cache),
            })
            return
        self._json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        if not self._check_auth():
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._json(400, {"error": {"message": "invalid content-length"}})
            return
        if length <= 0 or length > 2 * 1024 * 1024:
            self._json(413, {"error": {"message": "payload size invalid"}})
            return
        if not _request_slots.acquire(blocking=False):
            self._json(503, {"error": {"message": "sidecar busy"}})
            return
        try:
            try:
                body = self.rfile.read(length)
            except TimeoutError:
                self._json(408, {"error": {"message": "request timeout"}})
                return
            if len(body) != length:
                self._json(400, {"error": {"message": "incomplete body"}})
                return
            if self.path in ("/v1/audio/transcriptions", "/audio/transcriptions"):
                wav_bytes = parse_multipart_file(self.headers.get("Content-Type", ""), body)
                if not wav_bytes or len(wav_bytes) < 44:
                    self._json(400, {"error": {"message": "missing audio file"}})
                    return
                try:
                    text = transcribe_wav(wav_bytes)
                    self._json(200, {"text": text})
                except Exception as exc:
                    self._json(502, {"error": {"message": f"asr_error: {type(exc).__name__}"}})
                return
            if self.path in ("/v1/audio/speech", "/audio/speech"):
                try:
                    req = json.loads(body.decode("utf-8"))
                    text = str(req.get("input", "")).strip()
                    voice = str(req.get("voice") or DEFAULT_VOICE).strip() or DEFAULT_VOICE
                    if not text or len(text) > 200:
                        self._json(400, {"error": {"message": "invalid input"}})
                        return
                    mp3 = synthesize_mp3(text, voice)
                    if not mp3:
                        self._json(502, {"error": {"message": "empty audio"}})
                        return
                    self._send(200, "audio/mpeg", mp3)
                except Exception as exc:
                    self._json(502, {"error": {"message": f"tts_error: {type(exc).__name__}"}})
                return
            self._json(404, {"error": {"message": "not found"}})
        finally:
            _request_slots.release()


def main():
    if HOST not in ("127.0.0.1", "::1", "localhost"):
        if not ALLOW_REMOTE:
            raise SystemExit(
                f"[free-voice-sidecar] refusing non-loopback bind {HOST}; set FREE_VOICE_ALLOW_REMOTE=1 with a custom FREE_VOICE_TOKEN to override"
            )
        if not TOKEN or TOKEN == DEFAULT_TOKEN or len(TOKEN) < 16:
            raise SystemExit("[free-voice-sidecar] remote bind requires a non-default FREE_VOICE_TOKEN (>= 16 chars)")
    if os.environ.get("FREE_VOICE_PRELOAD", "1") == "1":
        get_whisper()
    if os.environ.get("FREE_VOICE_PREWARM_TTS", "1") == "1":
        threading.Thread(target=prewarm_tts, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print(f"[free-voice-sidecar] listening on http://{HOST}:{PORT}/v1", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
