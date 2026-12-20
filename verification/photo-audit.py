"""Photo audit evidence; no changes to the main history, output or browser profile."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import zipfile
import importlib.util
import urllib.request
import shutil

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "verification/results"


def fingerprint():
    history = ROOT / "data/queue.json"
    outputs = {str(p.relative_to(ROOT / "downloads")): hashlib.sha256(p.read_bytes()).hexdigest()
               for p in (ROOT / "downloads").rglob("*") if p.is_file()}
    return {"historySha256": hashlib.sha256(history.read_bytes()).hexdigest(),
            "jobs": len(json.loads(history.read_text(encoding="utf-8"))),
            "outputFiles": outputs,
            "extractorSha256": hashlib.sha256((ROOT / "tools/yt-dlp.exe").read_bytes()).hexdigest()}


def baseline():
    (RESULTS / "photo-baseline.json").write_text(json.dumps(fingerprint(), indent=2))
    with zipfile.ZipFile(ROOT / "verification/checkpoints/pre-photo-audit.zip", "w", zipfile.ZIP_DEFLATED) as archive:
        for directory in ("src", "docs", "verification"):
            for path in (ROOT / directory).rglob("*"):
                if path.is_file() and not any(part in {"logs", "results", "checkpoints", "__pycache__"} for part in path.parts):
                    archive.write(path, path.relative_to(ROOT))
        for name in ("pom.xml", "package.json", "requirements.txt", "clean-cache.ps1"):
            archive.write(ROOT / name, name)
    print("Baseline and source checkpoint saved; user data excluded.")


def preserve():
    previous = json.loads((RESULTS / "photo-baseline.json").read_text())
    current = fingerprint()
    result = {"historyUnchanged": current["historySha256"] == previous["historySha256"],
              "outputUnchanged": current["outputFiles"] == previous["outputFiles"],
              "extractorUnchanged": current["extractorSha256"] == previous["extractorSha256"],
              "jobs": current["jobs"], "files": len(current["outputFiles"])}
    (RESULTS / "photo-preservation.json").write_text(json.dumps(result, indent=2))
    assert all(result[key] for key in ("historyUnchanged", "outputUnchanged", "extractorUnchanged")), result
    print(result)


def probe():
    url = "https://www.tiktok.com/@chillezy/photo/7240568259186019630"
    results = []
    commands = [
        ("gallery-dl", [str(ROOT / ".venv/Scripts/gallery-dl.exe"), "--config-ignore", "--no-input", "--retries", "0", "--http-timeout", "10",
                        "-o", "extractor.tiktok.audio=false", "-o", "extractor.tiktok.videos=false", "--resolve-json", "--", url]),
        ("yt-dlp", [str(ROOT / "tools/yt-dlp.exe"), "--ignore-config", "--no-cache-dir", "--retries", "0", "--socket-timeout", "10", "--dump-single-json", "--skip-download", "--", url]),
    ]
    for tool, command in commands:
        try:
            response = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", timeout=45)
            stderr = re.sub(r"https?://\S+", "[URL]", response.stderr)
            stderr = "\n".join(line for line in stderr.splitlines() if not re.search(r"cookie|token|authorization|password", line, re.I))
            result = {"tool": tool, "exit": response.returncode, "stderr": stderr,
                      "hasMetadata": bool(response.stdout.strip() and response.stdout.strip() != "[]")}
        except subprocess.TimeoutExpired:
            result = {"tool": tool, "failure": "TIMEOUT"}
        results.append(result)
        print(tool, result.get("exit", result.get("failure")), flush=True)
    (RESULTS / "photo-root-cause-live.json").write_text(json.dumps(results, indent=2), encoding="utf-8")


def live(photos_only=False, result_name="photo-final-live.json"):
    spec = importlib.util.spec_from_file_location("audit_live", ROOT / "verification/full-audit-live.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    settings = module.api("/settings")
    assert Path(settings["output"]).resolve() == ROOT / "target/bookmark-verification/downloads"
    cases = [
        ("tiktok", "single-photo", "https://www.tiktok.com/@hullcity/photo/7557376330036153622"),
        ("tiktok", "slideshow", "https://www.tiktok.com/@chillezy/photo/7240568259186019630"),
    ] + ([] if photos_only else [case for case in module.CASES if case[1] != "photo"])
    results = []
    log = ROOT / "verification/logs/photo-isolated-server.log"
    for case in cases:
        start = len(log.read_text(encoding="utf-8", errors="replace"))
        result = module.probe(case)
        section = log.read_text(encoding="utf-8", errors="replace")[start:]
        attempts = re.findall(r"\[tiktok\] tool=(\S+).*?phase=(photo analyze|photo fallback).*?result=(\S+)", section)
        if case[1] in {"single-photo", "slideshow"}:
            result.update(primaryExtractor="gallery-dl", fallbackUsed=any(phase == "photo fallback" for _, phase, _ in attempts),
                          attemptChain=[{"tool": tool, "phase": phase, "result": status} for tool, phase, status in attempts])
        results.append(result)
    (RESULTS / result_name).write_text(json.dumps(results, indent=2), encoding="utf-8")


def session_live():
    source = ROOT / "data/cookies/tiktok.txt"
    original = source.read_bytes()
    target = ROOT / "target/bookmark-verification/data/cookies/tiktok.txt"
    marker = target.with_suffix(".logged-out")
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        marker.unlink(missing_ok=True)
        live(photos_only=True, result_name="photo-final-live-app-session.json")
    finally:
        target.unlink(missing_ok=True)
        marker.write_text("explicit login required\n")
        assert source.read_bytes() == original, "app session must remain unchanged"


def audit_files():
    archive_path = ROOT / "verification/checkpoints/pre-photo-audit.zip"
    with zipfile.ZipFile(archive_path) as archive:
        previous = {name: archive.read(name) for name in archive.namelist()}
    current = {}
    for directory in ("src", "docs", "verification"):
        for path in (ROOT / directory).rglob("*"):
            if path.is_file() and not any(part in {"logs", "results", "checkpoints", "artifacts", "__pycache__"} for part in path.parts):
                current[path.relative_to(ROOT).as_posix()] = path.read_bytes()
    for name in ("pom.xml", "package.json", "requirements.txt", "clean-cache.ps1"):
        current[name] = (ROOT / name).read_bytes()
    comparable = {name: data for name, data in previous.items() if not name.startswith("verification/artifacts/")}
    modified = [name for name in comparable if name in current and current[name] != comparable[name]]
    added = [name for name in current if name not in comparable]
    deleted = [name for name in comparable if name not in current]
    frozen = [name for name in comparable if name.startswith("src/main/resources/static/")]
    frozen += ["src/main/java/com/bmz/downlod/InstagramAdapter.java", "src/main/java/com/bmz/downlod/XAdapter.java",
               "src/main/java/com/bmz/downlod/TikTokFormats.java", "clean-cache.ps1", "requirements.txt", "pom.xml", "package.json"]
    assert not deleted, deleted
    assert all(current[name] == comparable[name] for name in frozen), "protected source changed"
    result = {"modified": sorted(modified), "added": sorted(added), "deleted": deleted,
              "frontendAndBrowserBridgeUnchanged": True, "instagramAndXAdaptersUnchanged": True,
              "videoFormatsUnchanged": True, "cleanupAndDependenciesUnchanged": True}
    (RESULTS / "photo-files.json").write_text(json.dumps(result, indent=2))
    print("Reviewed", len(modified), "modified and", len(added), "added source/docs files; protected paths unchanged.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["baseline", "preserve", "probe", "live", "session-live", "audit-files"])
    globals()[parser.parse_args().action.replace("-", "_")]()
