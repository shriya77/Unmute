#!/usr/bin/env python3
"""Whisper large-v3 on this computer, for development and the benchmark.

deAPI's transcription model is Whisper large-v3. This runs the same model
locally (via faster-whisper), so testing doesn't use up deAPI's free-tier
quota. Turn it on with UNMUTE_LOCAL_WHISPER=1 in .env.local (the app and
`npm run bench` then send audio here), and remove that line before the demo.

    pip install faster-whisper
    python scripts/whisper_server.py                 # large-v3, port 8765
    python scripts/whisper_server.py --model small   # faster, less accurate

The first run downloads the model (about 3 GB for large-v3). Listens on
127.0.0.1 only, so nothing outside this computer can reach it.
"""

import argparse
import io
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

try:
    from faster_whisper import WhisperModel
except ImportError:
    sys.exit("faster-whisper isn't installed. Run: pip install faster-whisper")

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument("--model", default="large-v3", help="Whisper model (default: large-v3, the one deAPI serves)")
parser.add_argument("--port", type=int, default=8765)
parser.add_argument("--compute-type", default="int8", help="int8 is fastest on a laptop CPU")
args = parser.parse_args()

print(f"Loading Whisper {args.model} (the first run downloads it)...", flush=True)
started = time.time()
model = WhisperModel(args.model, device="cpu", compute_type=args.compute_type)
print(f"Ready in {time.time() - started:.0f}s. Listening on http://127.0.0.1:{args.port}", flush=True)


def transcribe(data: bytes) -> dict:
    segments, info = model.transcribe(io.BytesIO(data), language="en", word_timestamps=True, beam_size=5)
    out = []
    for s in segments:
        out.append(
            {
                "start": round(s.start, 3),
                "end": round(s.end, 3),
                "text": s.text.strip(),
                "avg_logprob": s.avg_logprob,
                "words": [
                    {"word": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3), "probability": round(w.probability, 4)}
                    for w in (s.words or [])
                ],
            }
        )
    # Same shape deAPI returns, so the app's normalizer reads it unchanged.
    return {"text": " ".join(s["text"] for s in out).strip(), "language": info.language, "segments": out}


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: dict) -> None:
        payload = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"ok": True, "model": args.model})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/transcribe":
            return self._send(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= 30 * 1024 * 1024:
            return self._send(400, {"error": "Send the audio file as the request body (up to 30 MB)."})
        data = self.rfile.read(length)
        t = time.time()
        try:
            result = transcribe(data)
        except Exception as e:  # bad audio, etc.
            return self._send(422, {"error": f"Couldn't transcribe that audio: {e}"})
        print(f"  {time.time() - t:.1f}s  {result['text'][:80]!r}", flush=True)
        self._send(200, result)

    def log_message(self, *a):  # quiet: one line per transcription is printed above
        pass


HTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
