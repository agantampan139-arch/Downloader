"""Public platform probes against the running real Java app; no mock/cookies/bypass."""
import concurrent.futures
import hashlib
import json
import os
import pathlib
import time
import urllib.error
import urllib.request

pathlib.Path("verification/results").mkdir(parents=True, exist_ok=True)

BASE = os.environ.get("BMZ_URL", "http://127.0.0.1:8765")
URLS = [
    ("instagram", "https://www.instagram.com/reel/Chunk8-jurw/"),
    ("instagram", "https://www.instagram.com/p/BQ0eAlwhDrw/"),
    ("x", "https://x.com/starwars/status/665052190608723968"),
    ("x", "https://x.com/captainamerica/status/719944021058060289"),
    ("tiktok", "https://www.tiktok.com/@patroxofficial/video/6742501081818877190"),
    ("tiktok", "https://www.tiktok.com/@hankgreen1/video/7047596209028074758"),
]


def api(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(BASE + "/api" + path, data=data, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=330) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        return json.load(exc)


def probe(entry):
    platform, url = entry
    started = time.monotonic()
    result = {"platform": platform, "url": url, "mock": False}
    try:
        info = api("/analyze", {"url": url})
        if not info.get("success"):
            result.update(status="analyze_failed", error=info)
            return result
        result["mediaCount"] = len(info["media"])
        job = api("/download?async=true", {"jobId": info["jobId"], "mediaIds": [m["id"] for m in info["media"]]})
        if "id" not in job:
            result.update(status="enqueue_failed", error=job)
            return result
        deadline = time.monotonic() + 600
        while time.monotonic() < deadline:
            job = api("/queue/" + job["id"])
            if job["state"] in {"complete", "failed", "canceled", "paused"}:
                break
            time.sleep(1)
        result["jobId"] = job["id"]
        result["status"] = job["state"]
        if job["state"] == "complete":
            files = []
            for file in job["files"]:
                p = pathlib.Path(file)
                files.append({"path": str(p), "bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()})
            result["files"] = files
            with urllib.request.urlopen(BASE + "/api/files/" + job["id"] + "/0", timeout=120) as response:
                content = response.read()
                result["browserDeliveryBytes"] = len(content)
                assert len(content) > 0
        else:
            result["error"] = {"code": job.get("errorCode"), "message": job.get("error"), "action": job.get("action")}
    except Exception as exc:
        result.update(status="probe_error", error=str(exc))
    finally:
        result["seconds"] = round(time.monotonic() - started, 2)
        print(json.dumps(result, ensure_ascii=True), flush=True)
    return result


if __name__ == "__main__":
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(probe, URLS))
    pathlib.Path("verification").mkdir(exist_ok=True)
    pathlib.Path("verification/results/live-results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
