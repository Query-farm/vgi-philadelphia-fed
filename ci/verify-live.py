#!/usr/bin/env python3
"""Run live-source assertions separately from deterministic CI fixtures."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
spec = json.loads((root / "ci/live-smoke.json").read_text())
spec["worker"] = [str(root / spec["worker"][0])]
env = dict(os.environ)
env.pop("FED_FIXTURE_DIR", None)
(root / "validation").mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(prefix="fed-live-") as directory:
    target = Path(directory)
    (target / "vgi-worker.json").write_text(json.dumps(spec))
    subprocess.run(
        [sys.executable, str(root / "ci/verify_worker.py"), "--project", str(target),
         "--output", str(root / "validation/live-duckdb.json")],
        cwd=target, env=env, check=True,
    )
