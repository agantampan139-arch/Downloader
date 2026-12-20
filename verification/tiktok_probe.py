"""Live CLI verification. Keep metadata/cookies/stderr in memory; save only safe outcomes."""
import json
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXE = ROOT / "tools" / "yt-dlp.exe"
URLS = [
    "https://www.tiktok.com/@patroxofficial/video/6742501081818877190",
    "https://www.tiktok.com/@hankgreen1/video/7047596209028074758",
    "https://www.tiktok.com/@chillezy/photo/7240568259186019630",
]


def run(url, browser=False):
    args = [str(EXE), "--ignore-config", "--no-cache-dir", "--dump-single-json",
            "--skip-download", "--no-playlist", "--impersonate", "chrome"]
    if browser:
        args += ["--cookies-from-browser", "chrome"]
    args += ["--", url]
    started = time.monotonic()
    process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        stdout, stderr = process.communicate(timeout=60)
    except subprocess.TimeoutExpired:
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        process.communicate()
        return {"attempt": "browser" if browser else "anonymous", "code": "extractor_timeout"}, False
    error = stderr.decode("utf-8", errors="replace").lower()
    code = "success"
    if process.returncode:
        if "cookie database" in error or "cookies database" in error or "dpapi" in error or "decrypt" in error:
            code = "browser_session_inaccessible"
        elif "403" in error or "unexpected response" in error or "challenge" in error:
            code = "tiktok_rejected"
        elif "429" in error:
            code = "rate_limit"
        elif "no video formats" in error or "unsupported url" in error:
            code = "extraction_failed"
        else:
            code = "extractor_failed"
    result = {"attempt": "browser" if browser else "anonymous", "exit": process.returncode,
              "code": code, "seconds": round(time.monotonic() - started, 2)}
    if process.returncode == 0:
        metadata = json.loads(stdout)
        result.update({"id": metadata.get("id"), "formats": len(metadata.get("formats", []))})
    eligible = process.returncode != 0 and any(term in error for term in
        ("login", "sign in", "cookie", "challenge", "403", "forbidden", "unexpected response", "authentication"))
    return result, eligible


if __name__ == "__main__":
    (ROOT / "verification" / "results").mkdir(parents=True, exist_ok=True)
    outcomes = []
    for url in URLS:
        first, retry = run(url)
        item = {"url": url, "attempts": [first]}
        if retry:
            second, _ = run(url, browser=True)
            item["attempts"].append(second)
        outcomes.append(item)
        print(json.dumps(item), flush=True)
    (ROOT / "verification" / "results" / "tiktok-cli-results.json").write_text(
        json.dumps(outcomes, indent=2), encoding="utf-8")
