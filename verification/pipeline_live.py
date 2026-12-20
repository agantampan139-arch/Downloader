"""Safe live regression evidence for the patched pipeline; no mocked extraction."""
import hashlib
import json
import pathlib
import time
import urllib.request
import zipfile

from live_probe import BASE, api

URLS = [
    ("tiktok-playback", "https://www.tiktok.com/@patroxofficial/video/6742501081818877190?is_from_webapp=1&sender_device=pc"),
    ("tiktok-second", "https://www.tiktok.com/@hankgreen1/video/7047596209028074758"),
    ("instagram-carousel", "https://www.instagram.com/p/BQ0eAlwhDrw/"),
    ("instagram-reel", "https://www.instagram.com/reel/Chunk8-jurw/"),
    ("x-video", "https://x.com/captainamerica/status/719944021058060289"),
    ("x-image", "https://x.com/NASA/status/2040059770237849635"),
    ("x-mixed", "https://x.com/TopHeroes_/status/2001950365332455490"),
    ("tiktok-slideshow", "https://www.tiktok.com/@chillezy/photo/7240568259186019630"),
]


def download(info, media_ids=None, audio="video"):
    job = api("/download?async=true", {
        "jobId": info["jobId"],
        "mediaIds": media_ids or [m["id"] for m in info["media"]],
        "options": {"audio": audio},
    })
    assert "id" in job, job
    decisions = {}
    deadline = time.monotonic() + 600
    while time.monotonic() < deadline:
        for path in pathlib.Path("data/temp", job["id"]).glob("*/selection.json"):
            try:
                decisions[path.parent.name] = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                pass
        job = api("/queue/" + job["id"])
        if job["state"] in {"complete", "failed", "canceled", "paused"}:
            break
        time.sleep(0.05)
    result = {"jobId": job["id"], "status": job["state"], "selectedSources": list(decisions.values())}
    if job["state"] != "complete":
        result["error"] = {k: job.get(k) for k in ("errorCode", "error", "action")}
        return result
    files = []
    for file in job["files"]:
        path = pathlib.Path(file)
        evidence = {"path": str(path), "bytes": path.stat().st_size,
                    "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
        if path.suffix == ".zip":
            with zipfile.ZipFile(path) as archive:
                evidence["zipEntries"] = archive.namelist()
                assert archive.testzip() is None
        files.append(evidence)
    result["files"] = files
    with urllib.request.urlopen(BASE + "/api/files/" + job["id"] + "/0", timeout=120) as response:
        result["browserDeliveryBytes"] = len(response.read())
        assert result["browserDeliveryBytes"] > 0
    return result


def probe(name, url):
    started = time.monotonic()
    result = {"case": name, "url": url, "mock": False}
    try:
        info = api("/analyze", {"url": url})
        if not info.get("success"):
            result.update(status="analyze_failed", error=info)
            return result
        result["media"] = [{k: m.get(k) for k in ("id", "type", "width", "height", "formats")} for m in info["media"]]
        if name.startswith("tiktok"):
            assert all("watermarked" not in f["label"].lower() for m in info["media"] for f in m["formats"])
        result.update(download(info))
        if name == "instagram-carousel" and len(info["media"]) > 1:
            result["singleSelectedItem"] = download(info, [info["media"][1]["id"]])
        if name == "tiktok-playback":
            result["audioOnly"] = download(info, audio="mp3")
    except Exception as error:
        result.update(status="probe_error", error=str(error))
    finally:
        result["seconds"] = round(time.monotonic() - started, 2)
        print(json.dumps(result, ensure_ascii=True), flush=True)
    return result


if __name__ == "__main__":
    results = []
    for name, url in URLS:
        results.append(probe(name, url))
        pathlib.Path("verification/results/pipeline-live-results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
