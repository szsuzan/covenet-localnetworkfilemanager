#!/usr/bin/env python3
"""Alert by email when the Cove security sync stack is unhealthy or stale."""
import json
import os
import subprocess
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
ENV_FILE = BASE / "sync" / "cloudflare-sync.env"
STATE_FILE = BASE / "logs" / "security-health-alert.json"
STALE_SECONDS = int(os.environ.get("SECURITY_STALE_SECONDS", "600"))
COOLDOWN_SECONDS = int(os.environ.get("SECURITY_ALERT_COOLDOWN", "3600"))


def load_env():
    values = {}
    for line in ENV_FILE.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip()
    return values


def check():
    problems = []
    for unit in (
        "fileshare.service",
        "cove-caddy.service",
        "cloudflared-cove.service",
        "cloudflare-list-sync.service",
        "ssh-journal-shipper.service",
    ):
        result = subprocess.run(
            ["systemctl", "--user", "is-active", "--quiet", unit],
            capture_output=True,
            timeout=10,
        )
        if result.returncode != 0:
            problems.append(f"{unit} is not active")
    try:
        result = subprocess.run(
            ["docker", "inspect", "-f", "{{.State.Running}}", "crowdsec"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if result.returncode != 0 or result.stdout.strip() != "true":
            problems.append("crowdsec container is not running")
    except Exception as exc:
        problems.append(f"docker check failed: {exc}")
    try:
        with urllib.request.urlopen("http://127.0.0.1:8080/health", timeout=5) as res:
            res.read()
    except Exception as exc:
        problems.append(f"CrowdSec LAPI health failed: {exc}")
    env = load_env()
    url = env.get("SUPABASE_URL", "").rstrip("/")
    key = env.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if url and key:
        try:
            req = urllib.request.Request(
                f"{url}/rest/v1/security_snapshots?select=updated_at&key=eq.cove-security",
                headers={"apikey": key, "Authorization": f"Bearer {key}", "User-Agent": "cove-security-health/1.0"},
            )
            rows = json.loads(urllib.request.urlopen(req, timeout=10).read())
            if not rows:
                problems.append("security snapshot is missing")
            else:
                updated = datetime.fromisoformat(str(rows[0]["updated_at"]).replace("Z", "+00:00"))
                age = (datetime.now(timezone.utc) - updated).total_seconds()
                if age > STALE_SECONDS:
                    problems.append(f"security snapshot is {int(age)}s old (limit {STALE_SECONDS}s)")
        except Exception as exc:
            problems.append(f"snapshot check failed: {exc}")
    else:
        problems.append("Supabase env is missing")
    return env, problems


def send_email(env, subject, body):
    api_key = env.get("RESEND_API_KEY", "")
    recipient = env.get("ALERT_EMAIL", "")
    if not api_key or not recipient:
        return False
    payload = {
        "from": "Cove Security <onboarding@resend.dev>",
        "to": [recipient],
        "subject": subject,
        "html": f"<pre>{body}</pre>",
        "text": body,
    }
    req = urllib.request.Request(
        "https://api.resend.com/emails",
        data=json.dumps(payload).encode(),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "cove-security-health/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as res:
        res.read()
    return True


def main():
    env, problems = check()
    if not problems:
        try:
            STATE_FILE.unlink()
        except FileNotFoundError:
            pass
        print("security health: ok", flush=True)
        return 0
    message = "; ".join(problems)
    now = time.time()
    last_sent = 0
    try:
        last_sent = float(json.loads(STATE_FILE.read_text()).get("last_sent", 0))
    except (FileNotFoundError, ValueError, OSError):
        pass
    print(f"security health problem: {message}", flush=True)
    if now - last_sent >= COOLDOWN_SECONDS:
        try:
            if send_email(env, "Cove security health problem", message):
                print("security health alert email sent", flush=True)
            STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
            STATE_FILE.write_text(json.dumps({"last_sent": now, "message": message}))
        except Exception as exc:
            print(f"security health alert email error: {exc}", flush=True)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
