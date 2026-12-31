"""Install a private Streamlink environment without changing distro packages."""
import fcntl
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

root, version = Path(sys.argv[1]), sys.argv[2]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
    sys.exit("Invalid release number.")
root.mkdir(mode=0o700, parents=True, exist_ok=True)
lock = (root / "update.lock").open("a")
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
current = root / "current"
previous = current.readlink() if current.is_symlink() else None
stage = Path(tempfile.mkdtemp(prefix="env-", dir=root))
link = root / (stage.name + ".link")
try:
    subprocess.run([sys.executable, "-I", "-m", "venv", stage], check=True, timeout=60)
    subprocess.run([stage / "bin/python", "-I", "-m", "pip", "--isolated",
                    "--disable-pip-version-check", "install", "--only-binary=:all:",
                    "--index-url", "https://pypi.org/simple", "streamlink==" + version],
                   env={**os.environ, "PIP_CONFIG_FILE": os.devnull}, check=True, timeout=300)
    output = subprocess.check_output([stage / "bin/streamlink", "--version"], text=True, timeout=20)
    if output.strip().split() != ["streamlink", version]:
        raise RuntimeError("Streamlink version check failed")
    link.symlink_to(stage.name)
    link.replace(current)
except Exception as exc:
    link.unlink(missing_ok=True)
    shutil.rmtree(stage, ignore_errors=True)
    sys.exit(f"Streamlink installation failed. Previous copy retained. {exc}")
if previous and re.fullmatch(r"env-[a-z0-9_]{8}", str(previous)):
    shutil.rmtree(root / previous, ignore_errors=True)
