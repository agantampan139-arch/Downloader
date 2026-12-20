"""Candidate acceptance uses real extraction AND downloaded, non-empty media on all platforms."""
import argparse
import json
import pathlib
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]


def execute(command):
    result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", timeout=90)
    if result.returncode:
        raise RuntimeError("extractor failed (raw output withheld)")
    return result.stdout


def check(binary, platform, url):
    host = __import__("urllib.parse", fromlist=["urlsplit"]).urlsplit(url)
    allowed = {"tiktok": {"www.tiktok.com", "tiktok.com"}, "instagram": {"www.instagram.com", "instagram.com"},
               "x": {"x.com", "twitter.com", "www.x.com", "www.twitter.com"}}
    if host.scheme != "https" or host.hostname not in allowed[platform] or host.username or host.port not in (None, 443):
        raise ValueError("smoke URL must belong to its platform")
    options = [binary, "--ignore-config", "--no-cache-dir", "--no-warnings", "--socket-timeout", "15", "--retries", "0"]
    if platform == "instagram":
        options += ["--plugin-dirs", str(ROOT / "src/main/resources/extractor-plugins")]
    data = json.loads(execute(options + ["--dump-single-json", "--skip-download", "--", url]))
    entries = [entry for entry in data.get("entries", [data]) if entry]
    assert entries, "missing media"
    for entry in entries:
        assert entry.get("url") or entry.get("formats"), "missing formats"
        assert not entry.get("has_drm"), "protected media cannot be accepted"
    with tempfile.TemporaryDirectory(prefix="bmz-candidate-") as directory:
        info = pathlib.Path(directory) / "source.info.json"
        info.write_text(json.dumps(data), encoding="utf-8")
        execute(options + ["--ffmpeg-location", str(ROOT / "tools/ffmpeg/bin"), "-f", "b",
                           "-o", str(pathlib.Path(directory) / "media_%(id)s.%(ext)s"), "--load-info-json", str(info)])
        files = [file for file in pathlib.Path(directory).iterdir() if file.suffix.lower() in {".mp4", ".webm", ".jpg", ".png", ".mkv", ".webp"}]
        assert files and all(file.stat().st_size > 0 for file in files), "download produced no media"
    print(platform, "analyze=OK download=OK", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True)
    for platform in ("tiktok", "instagram", "x"):
        parser.add_argument("--" + platform, required=True)
    arguments = parser.parse_args()
    try:
        for platform in ("tiktok", "instagram", "x"):
            check(arguments.binary, platform, getattr(arguments, platform))
    except Exception as error:
        print("SMOKE FAILED:", type(error).__name__, str(error) if isinstance(error, (AssertionError, ValueError, RuntimeError)) else "probe could not complete", flush=True)
        raise SystemExit(1)
