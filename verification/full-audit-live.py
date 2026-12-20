"""Live checks in the isolated server; never modify the user's history or browser."""
import argparse
import concurrent.futures
import json
import pathlib
import re
import subprocess
import time
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
BASE = "http://127.0.0.1:8772/api"
CASES = [
    ("tiktok", "video", "https://www.tiktok.com/@patroxofficial/video/6742501081818877190"),
    ("tiktok", "photo", "https://www.tiktok.com/@chillezy/photo/7240568259186019630"),
    ("instagram", "image", "https://www.instagram.com/p/BqvsDleB3lV/"),
    ("instagram", "carousel", "https://www.instagram.com/p/BQ0eAlwhDrw/"),
    ("instagram", "reel", "https://www.instagram.com/reel/Chunk8-jurw/"),
    ("x", "video", "https://x.com/captainamerica/status/719944021058060289"),
    ("x", "image", "https://x.com/NASA/status/2040059770237849635"),
]


def api(path, body=None):
    request = urllib.request.Request(BASE + path, data=None if body is None else json.dumps(body).encode(),
                                    headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=240) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        return json.load(error)


def probe(case):
    platform, variant, url = case
    start = time.monotonic()
    result = {"platform": platform, "variant": variant, "url": url, "live": True}
    try:
        analysis = api("/analyze", {"url": url})
        if not analysis.get("success"):
            result.update(analyze="failed", failure=analysis)
        else:
            result.update(analyze="ok", types=[media["type"] for media in analysis["media"]])
            job = api("/download?async=true", {"jobId": analysis["jobId"], "mediaIds": [media["id"] for media in analysis["media"]]})
            deadline = time.monotonic() + 240
            while time.monotonic() < deadline and job.get("state") not in {"complete", "failed", "paused", "canceled"}:
                time.sleep(0.5)
                job = api("/queue/" + job["id"])
            result["download"] = job.get("state", "failed")
            if job.get("state") == "complete":
                result["fileBytes"] = [pathlib.Path(file).stat().st_size for file in job["files"]]
                for index in range(len(job["files"])):
                    with urllib.request.urlopen(BASE + "/files/" + job["id"] + "/" + str(index)) as response:
                        assert len(response.read()) > 0
            else:
                result["downloadFailure"] = {key: job.get(key) for key in ("errorCode", "error", "action")}
    except Exception as error:
        result.update(analyze="error", failure=type(error).__name__)
    result["seconds"] = round(time.monotonic() - start, 2)
    print(platform, variant, result["analyze"], result.get("download", ""), flush=True)
    return result


def cli_probe():
    # Anonymous only: capture the exact stderr independently of the app's session fallback.
    for mode in ("anonymous", "impersonated"):
        command = [str(ROOT / "tools/yt-dlp.exe"), "--ignore-config", "--no-cache-dir", "--socket-timeout", "12",
                   "--retries", "0", "--dump-single-json", "--skip-download"]
        if mode == "impersonated":
            command += ["--impersonate", "chrome"]
        command += ["--", CASES[0][2]]
        try:
            response = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", timeout=40)
            # No credentials are passed; URLs may contain CDN signatures, so redact every URL.
            stderr = re.sub(r"https?://\S+", "[URL]", response.stderr)
            (ROOT / f"verification/logs/full-audit-tiktok-{mode}.log").write_text(stderr, encoding="utf-8")
            print("CLI", mode, "exit", response.returncode, flush=True)
        except subprocess.TimeoutExpired:
            (ROOT / f"verification/logs/full-audit-tiktok-{mode}.log").write_text("TIMEOUT", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("phase", choices=["baseline", "final"])
    args = parser.parse_args()
    settings = api("/settings")
    assert pathlib.Path(settings["output"]).resolve() == ROOT / "target/bookmark-verification/downloads"
    cli_probe()
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(probe, CASES))
    (ROOT / f"verification/results/full-audit-{args.phase}-live.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
