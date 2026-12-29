#!/usr/bin/env python3
"""Forward sshd journal lines to a CrowdSec-readable file with simple size rotation."""
import subprocess
from pathlib import Path

LOG = Path(__file__).resolve().parent.parent / "logs" / "ssh.log"
MAX_BYTES = 5 * 1024 * 1024


def rotate():
    try:
        if LOG.exists() and LOG.stat().st_size > MAX_BYTES:
            lines = LOG.read_text(errors="replace").splitlines()[-2000:]
            LOG.write_text("\n".join(lines) + "\n")
    except OSError:
        pass


def main():
    LOG.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen(
        ["journalctl", "_COMM=sshd", "-f", "-n", "0", "-o", "short"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        bufsize=1,
    )
    try:
        with LOG.open("a", buffering=1, errors="replace") as out:
            for line in proc.stdout:
                out.write(line)
                out.flush()
                rotate()
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
