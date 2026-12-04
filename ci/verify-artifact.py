#!/usr/bin/env python3
"""Run the same stock-DuckDB assertions from outside the source checkout."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
binary = root / 'dist' / ('vgi-philadelphia-fed-worker.exe' if os.name == 'nt' else 'vgi-philadelphia-fed-worker')
subprocess.run(['bun', 'build', 'src/worker.ts', '--compile', '--outfile', str(binary)], cwd=root, check=True)
with tempfile.TemporaryDirectory(prefix='vgi-philadelphia-fed-artifact-') as directory:
    target = Path(directory)
    installed = target / binary.name
    shutil.copy2(binary, installed)
    shutil.copytree(root / 'test/fixtures', target / 'fixtures')
    spec = json.loads((root / 'vgi-worker.json').read_text())
    spec['worker'] = [str(installed)]
    (target / 'vgi-worker.json').write_text(json.dumps(spec))
    env = {**os.environ, 'FED_FIXTURE_DIR': str(target / 'fixtures')}
    subprocess.run([sys.executable, str(root / 'ci/verify_worker.py'), '--project', str(target)], cwd=target, env=env, check=True)
