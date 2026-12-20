"""Twelve real public URL jobs, using the running queue and configured concurrency."""
import json
import pathlib
import time

from live_probe import api
from pipeline_live import URLS

if __name__ == "__main__":
    urls = [url for name, url in URLS if name not in {"x-mixed", "tiktok-slideshow"}] * 2
    jobs = api("/queue", {"urls": urls})
    assert isinstance(jobs, list) and len(jobs) == 12, jobs
    ids = {job["id"] for job in jobs}
    settings = api("/settings")
    started = time.monotonic()
    deadline = started + 900
    max_active = 0
    progress_seen = set()
    while time.monotonic() < deadline:
        jobs = [j for j in api("/queue") if j["id"] in ids]
        max_active = max(max_active, sum(j["state"] in {"analyzing", "downloading", "retrying"} for j in jobs))
        progress_seen.update(j["id"] for j in jobs if 0 < j["progress"] < 100)
        if all(j["state"] in {"complete", "failed", "paused", "canceled"} for j in jobs):
            break
        time.sleep(0.5)
    evidence = {
        "mock": False, "submitted": 12, "configuredConcurrency": settings["concurrency"],
        "maxObservedActive": max_active, "jobsWithIntermediateProgress": len(progress_seen),
        "seconds": round(time.monotonic() - started, 2),
        "jobs": [{k: j.get(k) for k in ("id", "url", "platform", "state", "progress", "errorCode", "error", "files")} for j in jobs],
    }
    pathlib.Path("verification/results/pipeline-batch-results.json").write_text(json.dumps(evidence, indent=2), encoding="utf-8")
    print(json.dumps(evidence, indent=2))
    assert max_active <= settings["concurrency"], evidence
    assert len(jobs) == 12 and all(j["state"] == "complete" for j in jobs), evidence
