"""Check the cleaner on isolated disposable folders, without touching real downloads."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid

source = Path(__file__).resolve().parents[1] / "clean-cache.ps1"


def run(root, *args):
    return subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
         str(root / source.name), *args], capture_output=True, text=True)


with tempfile.TemporaryDirectory(prefix="bmz-cleanup-test-") as directory:
    root = Path(directory)
    shutil.copyfile(source, root / source.name)
    (root / ".env").write_text("BMZ_PORT=18765\n")
    jobs = [{"id": str(uuid.uuid4()), "state": state}
            for state in ["complete", "failed", "paused", "downloading"]]
    orphan = str(uuid.uuid4())
    for name in [job["id"] for job in jobs] + [orphan, "notes"]:
        folder = root / "data/temp" / name
        folder.mkdir(parents=True)
        (folder / "source.info.json").write_text("{}")
    (root / "data/queue.json").write_text(json.dumps(jobs))
    (root / "downloads").mkdir()
    (root / "downloads/keep.mp4").write_bytes(b"original media")
    (root / "data/cookies").mkdir()
    (root / "data/cookies/instagram.txt").write_text("test cookie")
    preview = run(root)
    assert preview.returncode == 0, preview.stderr
    assert (root / "data/temp" / orphan).exists()
    applied = run(root, "-Apply")
    assert applied.returncode == 0, applied.stderr
    assert not (root / "data/temp" / orphan).exists()
    assert not (root / "data/temp" / jobs[0]["id"]).exists()
    assert all((root / "data/temp" / job["id"]).exists() for job in jobs[1:])
    discarded = run(root, "-Apply", "-DiscardIncomplete")
    assert discarded.returncode == 0, discarded.stderr
    assert not (root / "data/temp" / jobs[1]["id"]).exists()
    assert not (root / "data/temp" / jobs[2]["id"]).exists()
    assert (root / "data/temp" / jobs[3]["id"]).exists()
    assert (root / "data/temp/notes").exists()
    assert (root / "downloads/keep.mp4").read_bytes() == b"original media"
    assert (root / "data/cookies/instagram.txt").read_text() == "test cookie"
    assert json.loads((root / "data/queue.json").read_text()) == jobs
    (root / "data/queue.json").write_text("")
    assert run(root, "-Apply").returncode != 0
    assert (root / "data/temp" / jobs[3]["id"]).exists()
    # A junction must not let temp cleanup reach another directory.
    (root / "data/queue.json").write_text(json.dumps([jobs[3] | {"state": "complete"}]))
    (root / "data/temp").rename(root / "data/saved-temp")
    link = str(root / "data/temp").replace("'", "''")
    destination = str(root / "data/saved-temp").replace("'", "''")
    junction = subprocess.run(["powershell", "-NoProfile", "-Command",
                              f"New-Item -ItemType Junction -Path '{link}' -Target '{destination}'"],
                             capture_output=True)
    assert junction.returncode == 0
    assert run(root, "-Apply").returncode != 0
    assert (root / "data/saved-temp" / jobs[3]["id"] / "source.info.json").exists()
print("Cleanup checks passed: preview, stopped jobs, protected data, malformed history, junction refusal.")
