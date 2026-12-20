"""Enqueue 12 real URLs and retry transient failures once; writes evidence."""
import json
import pathlib
import time
from live_probe import api

URLS = [
    "https://www.instagram.com/reel/Chunk8-jurw/",
    "https://x.com/captainamerica/status/719944021058060289",
    "https://www.tiktok.com/@patroxofficial/video/6742501081818877190",
] * 4


def wait(ids):
    for _ in range(1200):
        current = [j for j in api("/queue") if j["id"] in ids]
        if all(j["state"] in {"complete", "failed", "canceled"} for j in current):
            return current
        time.sleep(1)
    return current


if __name__ == "__main__":
    jobs = api("/queue", {"urls": URLS})
    ids = [j["id"] for j in jobs]
    print(f"queued {len(ids)} real URLs", flush=True)
    current = wait(ids)
    retried = []
    for job in current:
        if job["state"] == "failed" and job["errorCode"] in {"extraction_failed", "network", "rate_limit"}:
            api(f"/queue/{job['id']}/retry", {})
            retried.append(job["id"])
    current = wait(ids)
    result = {"mock": False, "count": len(current), "complete": sum(j["state"] == "complete" for j in current), "manualRetries": retried, "jobs": current}
    pathlib.Path("verification/results/batch-live-results.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in result.items() if k != "jobs"}), flush=True)
