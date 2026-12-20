"""Real installed transport for seven local photo sources; extraction remains fixture based."""
import base64
import functools
import hashlib
import http.server
import json
from pathlib import Path
import subprocess
import threading

ROOT = Path(__file__).resolve().parents[1]
directory = ROOT / "target/photo-original-check"
directory.mkdir(parents=True, exist_ok=True)
png = directory / "fixture.png"
png.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
ffmpeg = next((ROOT / "tools/ffmpeg").rglob("ffmpeg.exe"))
for ext in ("jpg", "webp"):
    # Generate test inputs only. The downloader below must never convert these originals.
    subprocess.run([str(ffmpeg), "-y", "-i", str(png), "-vf", "scale=16:16", "-frames:v", "1",
                    str(directory / ("fixture." + ext))], capture_output=True, check=True)

requests = []


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        requests.append(self.path)
        super().do_GET()


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(directory)))
threading.Thread(target=server.serve_forever, daemon=True).start()
checks = []
try:
    for index, ext in enumerate(["png", "jpg", "webp", "png", "jpg", "webp", "png"], 1):
        detail = {"id": f"123_{index}", "extractor": "generic", "extractor_key": "Generic", "title": "photo fixture",
                  "webpage_url": "https://www.tiktok.com/@fixture/photo/123",
                  "url": f"http://127.0.0.1:{server.server_port}/fixture.{ext}", "ext": ext,
                  "_bmz_photo": True, "_bmz_post_type": "SLIDESHOW"}
        info = directory / f"media_{index}.info.json"
        info.write_text(json.dumps(detail), encoding="utf-8")
        output = directory / f"tiktok_fixture_123_{index:02}.{ext}"
        result = subprocess.run([str(ROOT / "tools/yt-dlp.exe"), "--ignore-config", "--no-cache-dir",
                                 "--no-check-formats", "--continue", "--force-overwrites", "-f", "best",
                                 "-o", str(output), "--load-info-json", str(info)], capture_output=True, timeout=45)
        assert result.returncode == 0, "installed transport failed; raw output withheld"
        original = (directory / f"fixture.{ext}").read_bytes()
        assert output.read_bytes() == original, "photo bytes changed"
        checks.append({"index": index, "extension": ext, "originalBytes": len(original),
                       "sha256": hashlib.sha256(original).hexdigest(), "byteIdentical": True})
    assert len(requests) == 7 and all(path.startswith("/fixture.") for path in requests), requests
    report = {"realInstalledTransport": True, "localSourcesOnly": True, "postReExtraction": False,
              "recompression": False, "images": checks}
    (ROOT / "verification/results/photo-original-check.json").write_text(json.dumps(report, indent=2))
    print("Seven original PNG/JPEG/WebP files downloaded byte-identically.")
finally:
    server.shutdown()
    server.server_close()
