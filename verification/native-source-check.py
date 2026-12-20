"""Exercise the installed downloader with browser-style metadata and local media only."""
import base64
import functools
import http.server
import json
from pathlib import Path
import subprocess
import threading

root = Path("target/native-source-check").resolve()
root.mkdir(parents=True, exist_ok=True)
ffmpeg = next(Path("tools/ffmpeg").rglob("ffmpeg.exe")).resolve()
photo = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
(root / "photo.png").write_bytes(photo)
subprocess.run([str(ffmpeg), "-y", "-f", "lavfi", "-i", "color=c=gray:s=240x320:d=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(root / "clip.mp4")], check=True, capture_output=True)

requests = []
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass
    def do_GET(self):
        requests.append(self.path)
        super().do_GET()

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(root)))
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    for kind, ext, filename in [("image", "png", "photo.png"), ("video", "mp4", "clip.mp4")]:
        source = f"http://127.0.0.1:{server.server_port}/{filename}"
        detail = {"id": "native_123", "extractor": "generic", "extractor_key": "Generic", "title": "browser fixture", "webpage_url": "https://www.tiktok.com/@fixture/video/123", "url": source, "ext": ext, "_bmz_browser": True, "http_headers": {"Referer": "https://www.tiktok.com/@fixture/video/123", "User-Agent": "fixture-check"}}
        if kind == "video":
            detail["formats"] = [{"format_id": "browser-play", "url": source, "ext": ext, "vcodec": "h264", "acodec": "aac"}]
        info = root / f"{kind}.info.json"
        info.write_text(json.dumps(detail), encoding="utf-8")
        output = root / f"downloaded-{kind}.{ext}"
        result = subprocess.run([str(Path("tools/yt-dlp.exe").resolve()), "--ignore-config", "--no-check-formats", "--no-cache-dir", "--force-overwrites", "--load-info-json", str(info), "-f", "best" if kind == "image" else "browser-play", "-o", str(output)], capture_output=True, text=True, timeout=45)
        assert result.returncode == 0, result.stderr
        assert output.read_bytes() == (root / filename).read_bytes()
    assert set(requests) == {"/photo.png", "/clip.mp4"}, requests
    result = {"installedYtDlp": True, "browserInfoJsonPhotoAndVideo": True, "localFixturesOnly": True, "downloadedBytesMatchOriginal": True}
    Path("verification/results/native-source-check.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result))
finally:
    server.shutdown()
    server.server_close()
