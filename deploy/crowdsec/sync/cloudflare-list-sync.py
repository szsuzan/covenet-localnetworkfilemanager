#!/usr/bin/env python3
"""Sync CrowdSec bans to Cloudflare edge IP list and push security snapshot for the CMS."""
import hashlib
import ipaddress
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from crowdsec_control import (
    EngineUnavailable,
    engine_available,
    engine_snapshot,
    execute_control,
)

LAPI = os.environ.get("CROWDSEC_LAPI_URL", "http://127.0.0.1:8080").rstrip("/")
LAPI_KEY = os.environ["CROWDSEC_BOUNCER_KEY"]
CF_TOKEN = os.environ["CF_BOUNCER_TOKEN"]
ACCOUNT_ID = os.environ["CF_ACCOUNT_ID"]
ZONE_ID = os.environ.get("CF_ZONE_ID", "")
LIST_ID = os.environ["CF_LIST_ID"]
INTERVAL = max(10, int(os.environ.get("SYNC_INTERVAL", "30")))
SNAPSHOT_INTERVAL = max(30, int(os.environ.get("SNAPSHOT_INTERVAL", "60")))
ORIGINS = {o.strip() for o in os.environ.get("SYNC_ORIGINS", "crowdsec,cscli,CAPI").split(",") if o.strip()}
SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_SERVICE_ROLE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
RESEND_API_KEY = os.environ.get("RESEND_API_KEY", "")
ALERT_EMAIL = os.environ.get("ALERT_EMAIL", "")
ALERT_WEBHOOK_URL = os.environ.get("ALERT_WEBHOOK_URL", "")
ALERT_COOLDOWN = max(0, int(os.environ.get("ALERT_COOLDOWN_SECONDS", "300")))
MAX_EDGE_ITEMS = max(1, int(os.environ.get("MAX_EDGE_ITEMS", "9500")))
NOTIFY_STATE_KEY = "state:notified-alerts"
LAST_HISTORY_PRUNE = 0.0
EDGE_CACHE = None
ARCHIVED_KEYS = set()
LAST_ARCHIVE_PRUNE = 0.0
ARCHIVE_RETENTION_DAYS = max(1, int(os.environ.get("ARCHIVE_RETENTION_DAYS", "30")))
COVE_ACCESS_LOG = Path(
    os.environ.get(
        "COVE_ACCESS_LOG",
        str(Path(__file__).resolve().parent.parent / "logs" / "cove-access.log"),
    )
)
CF_BASE = "https://api.cloudflare.com/client/v4"
GRAPHQL_URL = f"{CF_BASE}/graphql"
ALLOWLIST_PARSER = "/etc/crowdsec/parsers/s02-enrich/cove-allowlist.yaml"
ALLOWLIST_IPS = set()
LAST_SYNC_AT = None
LAST_SYNC_ERROR = None
SYNC_STARTED_AT = time.time()
OUTBOX_FILE = Path(__file__).resolve().parent.parent / "logs" / "sync-outbox.json"


def api(url, headers, method="GET", body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            payload = json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")[:300]
        raise RuntimeError(f"{method} {url} -> HTTP {err.code}: {detail}") from None
    if payload is None:
        return None
    if isinstance(payload, dict) and payload.get("success") is False:
        raise RuntimeError(f"{method} {url} -> {payload.get('errors')}")
    return payload


def desired_items():
    url = f"{LAPI}/v1/decisions?scopes=Ip&scopes=Range&types=ban"
    decisions = api(url, {"X-Api-Key": LAPI_KEY}) or []
    local_items = {}
    capi_items = {}
    for decision in decisions:
        if decision.get("scope") not in ("Ip", "Range") or decision.get("type") != "ban":
            continue
        origin = decision.get("origin") or ""
        if ORIGINS and origin not in ORIGINS:
            continue
        try:
            net = ipaddress.ip_network(decision["value"], strict=False)
        except ValueError:
            continue
        if not net.is_global:
            continue
        if (net.version == 4 and net.prefixlen < 8) or (net.version == 6 and net.prefixlen < 12):
            continue
        # Cloudflare IP lists accept individual IPv6 addresses but not ranges narrower than /64.
        if net.version == 6 and 64 < net.prefixlen < 128:
            net = net.supernet(new_prefix=64)
        ip = str(net.network_address) if net.num_addresses == 1 else str(net)
        if ip in ALLOWLIST_IPS or decision.get("value") in ALLOWLIST_IPS:
            continue
        entry = f"{origin}:{decision.get('scenario', '')}"[:200]
        if origin == "CAPI":
            capi_items[ip] = entry
        else:
            local_items[ip] = entry
    if len(local_items) >= MAX_EDGE_ITEMS:
        return dict(sorted(local_items.items())[:MAX_EDGE_ITEMS])
    items = dict(local_items)
    remaining = MAX_EDGE_ITEMS - len(local_items)
    for ip in sorted(capi_items)[:remaining]:
        items[ip] = capi_items[ip]
    return items


def cf_headers():
    return {"Authorization": f"Bearer {CF_TOKEN}", "Content-Type": "application/json"}


def current_items():
    items = {}
    cursor = None
    while True:
        url = f"{CF_BASE}/accounts/{ACCOUNT_ID}/rules/lists/{LIST_ID}/items?per_page=500"
        if cursor:
            url += "&cursor=" + urllib.parse.quote(cursor, safe="")
        payload = api(url, cf_headers())
        result = payload.get("result") or []
        if isinstance(result, dict):
            result = result.values()
        for item in result:
            if isinstance(item, dict) and "ip" in item:
                items[item["ip"]] = item.get("comment") or ""
        cursor = ((payload.get("result_info") or {}).get("cursors") or {}).get("after")
        if not cursor:
            return items


def push_items(items):
    payload = api(
        f"{CF_BASE}/accounts/{ACCOUNT_ID}/rules/lists/{LIST_ID}/items",
        cf_headers(),
        method="PUT",
        body=[{"ip": ip, "comment": comment} for ip, comment in sorted(items.items())],
    )
    op_id = (payload.get("result") or {}).get("operation_id")
    if not op_id:
        return
    deadline = time.time() + 30
    while time.time() < deadline:
        status = api(f"{CF_BASE}/accounts/{ACCOUNT_ID}/rules/lists/bulk_operations/{op_id}", cf_headers())
        state = (status.get("result") or {}).get("status")
        if state == "completed":
            return
        if state in ("failed", "timed_out"):
            raise RuntimeError(f"Cloudflare bulk operation {op_id} ended with status {state}")
        time.sleep(1)
    raise RuntimeError(f"Cloudflare bulk operation {op_id} did not complete within 30s")


def sync_once():
    global EDGE_CACHE
    wanted = desired_items()
    current = current_items()
    if not wanted and len(current) > 100 and time.time() - SYNC_STARTED_AT < 120:
        EDGE_CACHE = current
        print(
            f"sync guard: keeping {len(current)} edge entries while CrowdSec/CAPI starts up",
            flush=True,
        )
        return
    if set(wanted) == set(current):
        EDGE_CACHE = current
        return
    push_items(wanted)
    EDGE_CACHE = wanted
    print(f"synced {len(wanted)} ban(s) to Cloudflare list {LIST_ID} (was {len(current)})", flush=True)


def run_cmd(cmd):
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or "").strip()[:300])
    return proc.stdout


def allowlist_rows():
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return []
    return (
        api(
            f"{SUPABASE_URL}/rest/v1/security_snapshots?select=key,data&key=like.allowlist:*&order=updated_at.asc&limit=1000",
            supabase_headers(),
        )
        or []
    )


def delete_row(key):
    api(
        f"{SUPABASE_URL}/rest/v1/security_snapshots?key=eq.{urllib.parse.quote(key, safe='')}",
        supabase_headers("return=minimal"),
        method="DELETE",
    )


def refresh_allowlist():
    global ALLOWLIST_IPS
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return False
    now = datetime.now(timezone.utc)
    ips = set()
    changed = False
    for row in allowlist_rows():
        data = row.get("data") or {}
        ip = str(data.get("ip") or "").strip()
        if not ip:
            continue
        expires = data.get("expires_at")
        if expires:
            try:
                expires_at = datetime.fromisoformat(str(expires).replace("Z", "+00:00"))
                if expires_at <= now:
                    delete_row(row["key"])
                    changed = True
                    continue
            except ValueError:
                pass
        ips.add(ip)
    ALLOWLIST_IPS = ips
    content = ""
    if ips:
        lines = "\n".join(f'    - "{ip}"' for ip in sorted(ips))
        content = (
            'name: cove/cms-allowlist\n'
            'description: "CMS allowlisted IPs"\n'
            "whitelist:\n"
            '  reason: "CMS allowlist"\n'
            "  ip:\n"
            f"{lines}\n"
        )
    try:
        current = run_cmd(["docker", "exec", "crowdsec", "cat", ALLOWLIST_PARSER])
    except Exception:
        current = ""
    if current != content:
        if content:
            proc = subprocess.run(
                ["docker", "exec", "-i", "crowdsec", "sh", "-c", f"cat > {ALLOWLIST_PARSER}"],
                input=content,
                capture_output=True,
                text=True,
                timeout=25,
            )
            if proc.returncode != 0:
                raise RuntimeError((proc.stderr or proc.stdout or "").strip()[:300])
        else:
            run_cmd(["docker", "exec", "crowdsec", "rm", "-f", ALLOWLIST_PARSER])
        run_cmd(["docker", "exec", "crowdsec", "kill", "-HUP", "1"])
        time.sleep(2)
        print(f"updated CrowdSec allowlist ({len(ips)} IPs)", flush=True)
        changed = True
    return changed


def crowdsec_alerts():
    try:
        out = run_cmd(["docker", "exec", "crowdsec", "cscli", "alerts", "list", "-o", "json", "--limit", "100"])
        alerts = json.loads(out) if out.strip() else []
        rows = []
        for alert in alerts or []:
            source = alert.get("source") or {}
            rows.append(
                {
                    "id": alert.get("id"),
                    "created_at": alert.get("created_at") or alert.get("start_at"),
                    "scenario": alert.get("scenario"),
                    "message": alert.get("message"),
                    "ip": source.get("ip") or source.get("value"),
                    "country": source.get("cn"),
                    "asn": source.get("as_number"),
                    "as_name": source.get("as_name"),
                    "events_count": alert.get("events_count"),
                    "decisions": [
                        {
                            "id": decision.get("id"),
                            "type": decision.get("type"),
                            "scope": decision.get("scope"),
                            "value": decision.get("value"),
                            "duration": decision.get("duration"),
                        }
                        for decision in (alert.get("decisions") or [])
                    ],
                }
            )
        return {"alerts": rows, "error": None}
    except Exception as exc:
        return {"alerts": [], "error": str(exc)}


def crowdsec_decisions():
    try:
        url = f"{LAPI}/v1/decisions"
        decisions = api(url, {"X-Api-Key": LAPI_KEY}) or []
        rows = []
        capi_count = 0
        for decision in decisions:
            if decision.get("origin") == "CAPI":
                capi_count += 1
                continue
            rows.append(
                {
                    "id": decision.get("id"),
                    "value": decision.get("value"),
                    "scope": decision.get("scope"),
                    "type": decision.get("type"),
                    "origin": decision.get("origin"),
                    "scenario": decision.get("scenario"),
                    "duration": decision.get("duration"),
                }
            )
        return {"decisions": rows[:500], "capi_count": capi_count, "error": None}
    except Exception as exc:
        return {"decisions": [], "capi_count": 0, "error": str(exc)}


def cove_logs():
    try:
        with COVE_ACCESS_LOG.open("rb") as handle:
            handle.seek(0, 2)
            size = handle.tell()
            handle.seek(max(0, size - 512 * 1024))
            lines = handle.read().decode(errors="replace").splitlines()
            if size > 512 * 1024 and lines:
                lines = lines[1:]
        entries = []
        for line in lines[-300:]:
            try:
                data = json.loads(line)
            except ValueError:
                continue
            request = data.get("request") or {}
            headers = request.get("headers") or {}
            user_agent = ""
            for key, value in headers.items():
                if key.lower() == "user-agent":
                    if isinstance(value, list) and value:
                        user_agent = str(value[0])
                    elif isinstance(value, str):
                        user_agent = value
                    break
            ts = data.get("ts")
            try:
                occurred = datetime.fromtimestamp(float(ts), timezone.utc).isoformat()
            except (TypeError, ValueError):
                occurred = str(ts)
            entries.append(
                {
                    "ts": occurred,
                    "status": data.get("status"),
                    "client_ip": request.get("client_ip") or request.get("remote_ip"),
                    "method": request.get("method"),
                    "host": request.get("host"),
                    "path": request.get("uri"),
                    "user_agent": user_agent[:300],
                }
            )
        entries.reverse()
        return {"entries": entries, "error": None}
    except Exception as exc:
        return {"entries": [], "error": str(exc)}


def cloudflare_snapshot():
    empty = {
        "error": None,
        "range_hours": 24,
        "events": [],
        "totals": {"requests": 0, "events": 0, "blocked": 0, "challenged": 0},
        "top_paths": [],
        "top_countries": [],
        "top_statuses": [],
        "top_user_agents": [],
    }
    if not ZONE_ID:
        return {**empty, "error": "CF_ZONE_ID is not configured"}
    now = datetime.now(timezone.utc)
    since = (now - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
    until = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    time_filter = f'filter: {{datetime_geq: "{since}", datetime_leq: "{until}"}}'
    query = f'''query {{
      viewer {{
        zones(filter: {{zoneTag: "{ZONE_ID}"}}) {{
          firewallEventsAdaptive({time_filter}, limit: 100, orderBy: [datetime_DESC]) {{
            action
            clientAsn
            clientCountryName
            clientIp
            clientRequestHttpHost
            clientRequestHttpMethodName
            clientRequestPath
            edgeResponseStatus
            datetime
            description
            ruleId
            source
            userAgent
          }}
          totalRequests: httpRequestsAdaptiveGroups({time_filter}, limit: 1) {{ count }}
          eventActions: firewallEventsAdaptive({time_filter}, limit: 10000) {{
            action
          }}
          topPaths: httpRequestsAdaptiveGroups({time_filter}, limit: 10, orderBy: [count_DESC]) {{
            count
            dimensions {{ clientRequestPath }}
          }}
          topCountries: httpRequestsAdaptiveGroups({time_filter}, limit: 10, orderBy: [count_DESC]) {{
            count
            dimensions {{ clientCountryName }}
          }}
          topStatuses: httpRequestsAdaptiveGroups({time_filter}, limit: 10, orderBy: [count_DESC]) {{
            count
            dimensions {{ edgeResponseStatus }}
          }}
          topAgents: httpRequestsAdaptiveGroups({time_filter}, limit: 10, orderBy: [count_DESC]) {{
            count
            dimensions {{ userAgent }}
          }}
        }}
      }}
    }}'''
    try:
        payload = api(
            GRAPHQL_URL,
            {"Authorization": f"Bearer {CF_TOKEN}", "Content-Type": "application/json"},
            method="POST",
            body={"query": query},
        )
    except Exception as exc:
        return {**empty, "error": str(exc)}
    if payload.get("errors"):
        message = "; ".join(str(err.get("message", err)) for err in payload["errors"])
        return {**empty, "error": message}
    zones = (
        (((payload.get("data") or {}).get("viewer") or {}).get("zones") or [])
    )
    if not zones:
        return {**empty, "error": "zone not found in Cloudflare response"}
    zone = zones[0]
    raw_events = zone.get("firewallEventsAdaptive") or []
    events = [
        {
            "datetime": event.get("datetime"),
            "action": event.get("action"),
            "ip": event.get("clientIP") or event.get("clientIp"),
            "country": event.get("clientCountryName"),
            "asn": event.get("clientAsn"),
            "host": event.get("clientRequestHttpHost"),
            "method": event.get("clientRequestHttpMethodName"),
            "path": event.get("clientRequestPath"),
            "status": event.get("edgeResponseStatus"),
            "source": event.get("source"),
            "rule": event.get("description") or event.get("ruleId"),
            "user_agent": event.get("userAgent"),
        }
        for event in raw_events
    ]

    def bars(nodes, dimension):
        rows = []
        for node in nodes or []:
            dimensions = node.get("dimensions") or {}
            value = dimensions.get(dimension)
            rows.append({"key": "(unknown)" if value is None else str(value), "count": node.get("count") or 0})
        return rows

    total_requests = ((zone.get("totalRequests") or [{}])[0]).get("count") or 0
    all_actions = [
        str(node.get("action") or "").lower()
        for node in (zone.get("eventActions") or zone.get("firewallEventsAdaptive") or [])
    ]
    return {
        "error": None,
        "range_hours": 24,
        "events": events,
        "totals": {
            "requests": total_requests,
            "events": len(all_actions) if all_actions else len(events),
            "blocked": sum(1 for action in all_actions if action == "block"),
            "challenged": sum(
                1 for action in all_actions if "challenge" in action and "bypassed" not in action
            ),
        },
        "top_paths": bars(zone.get("topPaths"), "clientRequestPath"),
        "top_countries": bars(zone.get("topCountries"), "clientCountryName"),
        "top_statuses": bars(zone.get("topStatuses"), "edgeResponseStatus"),
        "top_user_agents": bars(zone.get("topAgents"), "userAgent"),
    }


def supabase_headers(prefer=None):
    headers = {
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    return headers


def load_outbox():
    try:
        data = json.loads(OUTBOX_FILE.read_text())
        return data if isinstance(data, dict) else {}
    except (FileNotFoundError, OSError, ValueError):
        return {}


def save_outbox(outbox):
    OUTBOX_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUTBOX_FILE.with_name(OUTBOX_FILE.name + ".tmp")
    tmp.write_text(json.dumps(outbox))
    tmp.replace(OUTBOX_FILE)


def mark_started(key):
    outbox = load_outbox()
    outbox[key] = {"status": "started", "started_at": datetime.now(timezone.utc).isoformat()}
    save_outbox(outbox)


def clear_started(key):
    outbox = load_outbox()
    entry = outbox.get(key)
    if isinstance(entry, dict) and entry.get("status") == "started" and not entry.get("data"):
        outbox.pop(key, None)
        save_outbox(outbox)


def patch_snapshot_row(key, data, updated_at=None):
    api(
        f"{SUPABASE_URL}/rest/v1/security_snapshots?key=eq.{urllib.parse.quote(key, safe='')}",
        supabase_headers("return=minimal"),
        method="PATCH",
        body={"data": data, "updated_at": updated_at or datetime.now(timezone.utc).isoformat()},
    )


def flush_outbox():
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return True
    outbox = load_outbox()
    if not outbox:
        return True
    changed = False
    pending = False
    for key, entry in list(outbox.items()):
        if not isinstance(entry, dict):
            outbox.pop(key, None)
            changed = True
            continue
        data = entry.get("data")
        if not isinstance(data, dict):
            continue
        try:
            patch_snapshot_row(key, data, entry.get("updated_at"))
            outbox.pop(key, None)
            changed = True
            save_outbox(outbox)
            print(f"outbox flushed {key}", flush=True)
        except Exception as exc:
            print(f"outbox retry pending for {key}: {exc}", flush=True)
            pending = True
            break
    if changed:
        save_outbox(outbox)
    return not pending


def commit_row(key, data):
    outbox = load_outbox()
    updated = data.get("processed_at") or datetime.now(timezone.utc).isoformat()
    outbox[key] = {"data": data, "updated_at": updated}
    save_outbox(outbox)
    try:
        patch_snapshot_row(key, data, updated)
        outbox = load_outbox()
        outbox.pop(key, None)
        save_outbox(outbox)
        return True
    except Exception as exc:
        print(f"outbox queued {key}: {exc}", flush=True)
        return False


def process_controls():
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return False
    rows = api(
        f"{SUPABASE_URL}/rest/v1/security_snapshots?select=key,data&key=like.control:*&order=updated_at.asc&limit=20",
        supabase_headers(),
    ) or []
    processed = False
    for row in rows:
        key = row.get("key")
        data = dict(row.get("data") or {})
        if data.get("status") != "pending":
            continue
        operation = str(data.get("operation") or "")
        params = data.get("params") if isinstance(data.get("params"), dict) else {}
        prior = load_outbox().get(key)
        if isinstance(prior, dict):
            if isinstance(prior.get("data"), dict):
                print(f"control {operation}: retrying previously completed result", flush=True)
                commit_row(key, prior["data"])
                processed = True
                continue
            if prior.get("status") == "started":
                data["status"] = "error"
                data["result"] = "interrupted by host/sync restart; re-queue if needed"
                data["output"] = ""
                if operation == "console_enroll" and isinstance(data.get("params"), dict):
                    data["params"] = {**data["params"], "key": "[redacted]"}
                data["processed_at"] = datetime.now(timezone.utc).isoformat()
                commit_row(key, data)
                print(f"control {operation}: {data['status']} ({data['result']})", flush=True)
                processed = True
                continue
        if not engine_available():
            print(f"control {operation}: engine not ready; keeping pending", flush=True)
            return processed
        mark_started(key)
        try:
            summary, output = execute_control(operation, params)
            data["status"] = "done"
            data["result"] = str(summary)[:500]
            data["output"] = str(output or "")[:8000]
        except EngineUnavailable as exc:
            clear_started(key)
            print(f"control {operation}: engine not ready ({exc}); keeping pending", flush=True)
            return processed
        except Exception as exc:
            data["status"] = "error"
            data["result"] = str(exc)[:500]
            data["output"] = ""
        if operation == "console_enroll" and isinstance(data.get("params"), dict):
            data["params"] = {**data["params"], "key": "[redacted]"}
        data["processed_at"] = datetime.now(timezone.utc).isoformat()
        commit_row(key, data)
        print(f"control {operation}: {data['status']} ({data['result']})", flush=True)
        processed = True
    return processed


def process_actions():
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return False
    if not engine_available():
        print("actions: engine not ready; keeping pending", flush=True)
        return False
    rows = api(
        f"{SUPABASE_URL}/rest/v1/security_snapshots?select=key,data&key=like.action:*&order=updated_at.asc&limit=20",
        supabase_headers(),
    ) or []
    processed = False
    for row in rows:
        key = row.get("key")
        data = dict(row.get("data") or {})
        if data.get("status") != "pending":
            continue
        ip = str(data.get("ip") or "").strip()
        action = data.get("action")
        prior = load_outbox().get(key)
        if isinstance(prior, dict):
            if isinstance(prior.get("data"), dict):
                print(f"action {action} {ip}: retrying previously completed result", flush=True)
                commit_row(key, prior["data"])
                processed = True
                continue
            if prior.get("status") == "started":
                data["status"] = "error"
                data["result"] = "interrupted by host/sync restart; re-queue if needed"
                data["processed_at"] = datetime.now(timezone.utc).isoformat()
                commit_row(key, data)
                print(f"action {action} {ip}: {data['status']} ({data['result']})", flush=True)
                processed = True
                continue
        if not engine_available():
            print("actions: engine not ready; keeping remaining pending", flush=True)
            return processed
        mark_started(key)
        try:
            if not ip:
                raise RuntimeError("missing IP address")
            if action == "ban":
                duration = max(60, int(data.get("duration_seconds") or 3600))
                reason = str(data.get("reason") or "manual from CMS")[:200]
                run_cmd(
                    [
                        "docker",
                        "exec",
                        "crowdsec",
                        "cscli",
                        "decisions",
                        "add",
                        "--ip",
                        ip,
                        "--duration",
                        f"{duration}s",
                        "--reason",
                        reason,
                    ]
                )
                result = f"banned for {duration}s"
            elif action == "unban":
                out = run_cmd(
                    ["docker", "exec", "crowdsec", "cscli", "decisions", "delete", "--ip", ip]
                )
                result = (out.strip().splitlines()[-1] if out.strip() else "unbanned")[:300]
            elif action == "allow":
                for row in allowlist_rows():
                    if (row.get("data") or {}).get("ip") == ip:
                        delete_row(row["key"])
                duration = int(data.get("duration_seconds") or 0)
                expires_at = None
                now_iso = datetime.now(timezone.utc).isoformat()
                if duration > 0:
                    expires_at = (
                        datetime.now(timezone.utc) + timedelta(seconds=duration)
                    ).isoformat()
                allow = {
                    "id": data.get("id"),
                    "ip": ip,
                    "note": data.get("reason"),
                    "requested_by": data.get("requested_by"),
                    "created_at": now_iso,
                    "expires_at": expires_at,
                }
                api(
                    f"{SUPABASE_URL}/rest/v1/security_snapshots",
                    supabase_headers("return=minimal"),
                    method="POST",
                    body=[{"key": f"allowlist:{data.get('id')}", "data": allow, "updated_at": now_iso}],
                )
                run_cmd(
                    ["docker", "exec", "crowdsec", "cscli", "decisions", "delete", "--ip", ip]
                )
                refresh_allowlist()
                result = f"allowlisted until {expires_at}" if expires_at else "allowlisted until removed"
            elif action == "unallow":
                removed = 0
                for row in allowlist_rows():
                    if (row.get("data") or {}).get("ip") == ip:
                        delete_row(row["key"])
                        removed += 1
                refresh_allowlist()
                result = f"removed {removed} allowlist entr{'y' if removed == 1 else 'ies'}"
            else:
                raise RuntimeError(f"unsupported action {action}")
            data["status"] = "done"
            data["result"] = result
        except Exception as exc:
            if not engine_available():
                clear_started(key)
                print(f"action {action} {ip}: engine unavailable ({exc}); keeping pending", flush=True)
                return processed
            data["status"] = "error"
            data["result"] = str(exc)[:300]
        data["processed_at"] = datetime.now(timezone.utc).isoformat()
        commit_row(key, data)
        print(f"action {action} {ip}: {data['status']} ({data['result']})", flush=True)
        processed = True
    return processed


def logs_cleared_at():
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return None
    try:
        rows = (
            api(
                f"{SUPABASE_URL}/rest/v1/security_snapshots?select=data&key=eq."
                + urllib.parse.quote("state:logs-cleared", safe=""),
                supabase_headers(),
            )
            or []
        )
        value = ((rows[0].get("data") or {}).get("cleared_at")) if rows else None
        if not value:
            return None
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except Exception:
        return None


def build_snapshot():
    alerts = crowdsec_alerts()
    decisions = crowdsec_decisions()
    cleared_at = logs_cleared_at()

    def keep_after_clear(value):
        if cleared_at is None:
            return True
        try:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00")) >= cleared_at
        except (TypeError, ValueError):
            return True

    alerts["alerts"] = [alert for alert in alerts["alerts"] if keep_after_clear(alert.get("created_at"))]
    cloudflare = cloudflare_snapshot()
    cloudflare["events"] = [event for event in cloudflare.get("events", []) if keep_after_clear(event.get("datetime"))]
    cove = cove_logs()
    cove["entries"] = [entry for entry in cove.get("entries", []) if keep_after_clear(entry.get("ts"))]
    try:
        edge_all = EDGE_CACHE if EDGE_CACHE is not None else current_items()
        edge_items = [
            {"ip": ip, "comment": comment}
            for ip, comment in sorted(edge_all.items())
            if not str(comment).startswith("CAPI:")
        ][:500]
        edge_total = len(edge_all)
        edge_error = None
    except Exception as exc:
        edge_items = []
        edge_total = 0
        edge_error = str(exc)
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "range_hours": 24,
        "sync": {"last_check": LAST_SYNC_AT, "error": LAST_SYNC_ERROR},
        "edge": {"items": edge_items, "total": edge_total, "error": edge_error},
        "cloudflare": cloudflare,
        "crowdsec": {
            "alerts": alerts["alerts"],
            "decisions": decisions["decisions"],
            "capi_count": decisions.get("capi_count", 0),
            "error": alerts.get("error") or decisions.get("error"),
            "engine": engine_snapshot(),
        },
        "cove_logs": cove,
    }


def push_history(snapshot):
    global LAST_HISTORY_PRUNE
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return
    bucket = int(time.time() // 300) * 300
    ts = datetime.fromtimestamp(bucket, timezone.utc).isoformat()
    cloudflare = snapshot.get("cloudflare") or {}
    totals = cloudflare.get("totals") or {}
    point = {
        "ts": ts,
        "requests": totals.get("requests", 0),
        "events": totals.get("events", 0),
        "blocked": totals.get("blocked", 0),
        "challenged": totals.get("challenged", 0),
        "alerts": len((snapshot.get("crowdsec") or {}).get("alerts") or []),
        "decisions": len((snapshot.get("crowdsec") or {}).get("decisions") or [])
        + int((snapshot.get("crowdsec") or {}).get("capi_count") or 0),
        "edge_ips": len((snapshot.get("edge") or {}).get("items") or []),
        "cove_requests": len((snapshot.get("cove_logs") or {}).get("entries") or []),
    }
    api(
        f"{SUPABASE_URL}/rest/v1/security_snapshots?on_conflict=key",
        supabase_headers("resolution=merge-duplicates,return=minimal"),
        method="POST",
        body=[{"key": f"history:{bucket}", "data": point, "updated_at": ts}],
    )
    now_mono = time.monotonic()
    if now_mono - LAST_HISTORY_PRUNE > 3600:
        LAST_HISTORY_PRUNE = now_mono
        cutoff = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
        query = urllib.parse.urlencode({"key": "like.history:*", "updated_at": f"lt.{cutoff}"})
        try:
            api(
                f"{SUPABASE_URL}/rest/v1/security_snapshots?{query}",
                supabase_headers("return=minimal"),
                method="DELETE",
            )
        except Exception as exc:
            print(f"history prune error: {exc}", flush=True)


def send_http(url, headers, body):
    request_headers = dict(headers)
    request_headers.setdefault("User-Agent", "cove-security-sync/1.0")
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(), headers=request_headers, method="POST"
    )
    with urllib.request.urlopen(req, timeout=20) as res:
        res.read()


def notify_new_alerts(snapshot):
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return
    alerts = (snapshot.get("crowdsec") or {}).get("alerts") or []
    by_id = {str(alert.get("id")): alert for alert in alerts if alert.get("id") is not None}
    ids = list(by_id.keys())
    if not ids:
        return
    state_url = (
        f"{SUPABASE_URL}/rest/v1/security_snapshots?select=key,data&key=eq."
        + urllib.parse.quote(NOTIFY_STATE_KEY, safe="")
    )
    rows = api(state_url, supabase_headers()) or []
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    if not rows:
        api(
            f"{SUPABASE_URL}/rest/v1/security_snapshots?on_conflict=key",
            supabase_headers("resolution=merge-duplicates,return=minimal"),
            method="POST",
            body=[
                {
                    "key": NOTIFY_STATE_KEY,
                    "data": {"ids": ids[-500:], "pending": [], "last_sent": None},
                    "updated_at": now_iso,
                }
            ],
        )
        return
    data = rows[0].get("data") or {}
    previous = set(data.get("ids") or [])
    pending = [item for item in (data.get("pending") or []) if isinstance(item, dict)]
    pending_ids = {str(item.get("id")) for item in pending}
    for alert_id in ids:
        if alert_id in previous or alert_id in pending_ids:
            continue
        alert = by_id[alert_id]
        pending.append({key: alert.get(key) for key in ("id", "created_at", "scenario", "ip", "country", "as_name")})
        pending_ids.add(alert_id)
    last_sent = None
    if data.get("last_sent"):
        try:
            last_sent = datetime.fromisoformat(str(data["last_sent"]).replace("Z", "+00:00"))
        except ValueError:
            last_sent = None
    configured = bool((RESEND_API_KEY and ALERT_EMAIL) or ALERT_WEBHOOK_URL)
    due = (
        not configured
        or not pending
        or last_sent is None
        or (now - last_sent).total_seconds() >= ALERT_COOLDOWN
    )
    if pending and due:
        shown = pending[:25]
        lines = [
            f"{alert.get('scenario')} — {alert.get('ip')} ({alert.get('country') or '??'}) at {alert.get('created_at')}"
            for alert in shown
        ]
        if len(pending) > len(shown):
            lines.append(f"...and {len(pending) - len(shown)} more alert(s)")
        text = "New CrowdSec alert(s):\n" + "\n".join(lines)
        html = (
            "<h2>New CrowdSec alert(s)</h2><ul>"
            + "".join(
                f"<li><b>{alert.get('scenario')}</b> — {alert.get('ip')} "
                f"({alert.get('country') or '??'}, {alert.get('as_name') or 'unknown AS'}) "
                f"at {alert.get('created_at')}</li>"
                for alert in shown
            )
            + "</ul>"
            + (f"<p>...and {len(pending) - len(shown)} more alert(s)</p>" if len(pending) > len(shown) else "")
        )
        attempted = False
        sent = False
        if RESEND_API_KEY and ALERT_EMAIL:
            attempted = True
            try:
                send_http(
                    "https://api.resend.com/emails",
                    {
                        "Authorization": f"Bearer {RESEND_API_KEY}",
                        "Content-Type": "application/json",
                    },
                    {
                        "from": "Cove Security <onboarding@resend.dev>",
                        "to": [ALERT_EMAIL],
                        "subject": f"Cove security: {len(pending)} new alert(s)",
                        "html": html,
                        "text": text,
                    },
                )
                sent = True
                print(f"alert email sent ({len(pending)} new alert(s))", flush=True)
            except Exception as exc:
                print(f"alert email error: {exc}", flush=True)
        if ALERT_WEBHOOK_URL:
            attempted = True
            try:
                send_http(
                    ALERT_WEBHOOK_URL,
                    {"Content-Type": "application/json"},
                    {"text": text, "alerts": pending},
                )
                sent = True
                print(f"alert webhook sent ({len(pending)} new alert(s))", flush=True)
            except Exception as exc:
                print(f"alert webhook error: {exc}", flush=True)
        if not attempted:
            sent = True
        if sent:
            pending = []
            last_sent = now
    merged_ids = (list(previous) + [alert_id for alert_id in ids if alert_id not in previous])[-500:]
    api(
        f"{SUPABASE_URL}/rest/v1/security_snapshots?on_conflict=key",
        supabase_headers("resolution=merge-duplicates,return=minimal"),
        method="POST",
        body=[
            {
                "key": NOTIFY_STATE_KEY,
                "data": {
                    "ids": merged_ids,
                    "pending": pending if configured else [],
                    "last_sent": last_sent.isoformat() if last_sent else None,
                },
                "updated_at": now_iso,
            }
        ],
    )


def archive_key(*parts):
    return hashlib.sha1("|".join(str(part or "") for part in parts).encode()).hexdigest()


def to_int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def archive_events(snapshot):
    global LAST_ARCHIVE_PRUNE
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return
    if len(ARCHIVED_KEYS) > 100_000:
        ARCHIVED_KEYS.clear()
    now_iso = datetime.now(timezone.utc).isoformat()
    rows = []

    def add(source, occurred_at, key, ip=None, action=None, status=None, method=None, host=None, path=None, rule=None, user_agent=None, raw=None):
        if key in ARCHIVED_KEYS:
            return
        ARCHIVED_KEYS.add(key)
        rows.append(
            {
                "source": source,
                "occurred_at": occurred_at or now_iso,
                "dedupe_key": key,
                "ip": ip,
                "action": action,
                "status": status,
                "method": method,
                "host": host,
                "path": path,
                "rule": rule,
                "user_agent": user_agent,
                "raw": raw,
            }
        )

    for event in (snapshot.get("cloudflare") or {}).get("events") or []:
        key = archive_key(
            "cloudflare",
            event.get("datetime"),
            event.get("action"),
            event.get("ip"),
            event.get("method"),
            event.get("path"),
            event.get("rule"),
        )
        add(
            "cloudflare",
            event.get("datetime"),
            key,
            ip=event.get("ip"),
            action=event.get("action"),
            status=to_int(event.get("status")),
            method=event.get("method"),
            host=event.get("host"),
            path=event.get("path"),
            rule=event.get("rule") or event.get("source"),
            user_agent=event.get("user_agent"),
            raw=event,
        )
    for alert in (snapshot.get("crowdsec") or {}).get("alerts") or []:
        key = archive_key("crowdsec", alert.get("id"), alert.get("created_at"), alert.get("scenario"), alert.get("ip"))
        add(
            "crowdsec",
            alert.get("created_at"),
            key,
            ip=alert.get("ip"),
            action="alert",
            rule=alert.get("scenario"),
            raw=alert,
        )
    for entry in (snapshot.get("cove_logs") or {}).get("entries") or []:
        key = archive_key(
            "cove",
            entry.get("ts"),
            entry.get("client_ip"),
            entry.get("method"),
            entry.get("host"),
            entry.get("path"),
            entry.get("status"),
        )
        add(
            "cove",
            entry.get("ts"),
            key,
            ip=entry.get("client_ip"),
            action=str(entry.get("status") or ""),
            status=to_int(entry.get("status")),
            method=entry.get("method"),
            host=entry.get("host"),
            path=entry.get("path"),
            user_agent=entry.get("user_agent"),
            raw=entry,
        )
    if rows:
        for start in range(0, len(rows), 500):
            api(
                f"{SUPABASE_URL}/rest/v1/security_event_archive?on_conflict=dedupe_key",
                supabase_headers("resolution=ignore-duplicates,return=minimal"),
                method="POST",
                body=rows[start : start + 500],
            )
    now_mono = time.monotonic()
    if now_mono - LAST_ARCHIVE_PRUNE > 3600:
        LAST_ARCHIVE_PRUNE = now_mono
        cutoff = (datetime.now(timezone.utc) - timedelta(days=ARCHIVE_RETENTION_DAYS)).isoformat()
        query = urllib.parse.urlencode({"occurred_at": f"lt.{cutoff}"})
        try:
            api(
                f"{SUPABASE_URL}/rest/v1/security_event_archive?{query}",
                supabase_headers("return=minimal"),
                method="DELETE",
            )
        except Exception as exc:
            print(f"archive prune error: {exc}", flush=True)


def push_snapshot():
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return
    snapshot = build_snapshot()
    api(
        f"{SUPABASE_URL}/rest/v1/security_snapshots?on_conflict=key",
        supabase_headers("resolution=merge-duplicates,return=minimal"),
        method="POST",
        body=[{"key": "cove-security", "data": snapshot, "updated_at": snapshot["generated_at"]}],
    )
    try:
        push_history(snapshot)
    except Exception as exc:
        print(f"history error: {exc}", flush=True)
    try:
        archive_events(snapshot)
    except Exception as exc:
        print(f"archive error: {exc}", flush=True)
    try:
        notify_new_alerts(snapshot)
    except Exception as exc:
        print(f"notify error: {exc}", flush=True)
    cloudflare = snapshot["cloudflare"]
    print(
        f"security snapshot pushed: {len(cloudflare.get('events', []))} CF events, "
        f"{len(snapshot['crowdsec']['alerts'])} alerts, "
        f"{len(snapshot['cove_logs'].get('entries', []))} Cove requests, "
        f"{snapshot['edge'].get('total', len(snapshot['edge']['items']))} edge list IPs"
        + (f" (CF error: {cloudflare['error']})" if cloudflare.get("error") else ""),
        flush=True,
    )


def main():
    global LAST_SYNC_AT, LAST_SYNC_ERROR
    once = "--once" in sys.argv[1:]
    next_snapshot = 0.0
    failure_count = 0
    engine_wait_logged = False
    while True:
        cycle_errors = 0
        if not engine_available():
            if not engine_wait_logged:
                print("CrowdSec engine not ready; waiting for container/LAPI", flush=True)
                engine_wait_logged = True
            if once:
                return 1
            time.sleep(5)
            continue
        engine_wait_logged = False
        try:
            if not flush_outbox():
                cycle_errors += 1
        except Exception as exc:
            print(f"outbox error: {exc}", flush=True)
            cycle_errors += 1
        actions_processed = False
        try:
            refresh_allowlist()
        except Exception as exc:
            print(f"allowlist error: {exc}", flush=True)
            cycle_errors += 1
        try:
            actions_processed = process_actions()
        except Exception as exc:
            print(f"action error: {exc}", flush=True)
            cycle_errors += 1
        try:
            if process_controls():
                actions_processed = True
        except Exception as exc:
            print(f"control error: {exc}", flush=True)
            cycle_errors += 1
        try:
            sync_once()
            LAST_SYNC_ERROR = None
            LAST_SYNC_AT = datetime.now(timezone.utc).isoformat()
        except Exception as exc:
            LAST_SYNC_ERROR = str(exc)
            print(f"sync error: {exc}", flush=True)
            cycle_errors += 1
            if once:
                return 1
        if actions_processed:
            next_snapshot = 0.0
        if SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY and time.monotonic() >= next_snapshot:
            try:
                push_snapshot()
                next_snapshot = time.monotonic() + SNAPSHOT_INTERVAL
            except Exception as exc:
                print(f"snapshot error: {exc}", flush=True)
                next_snapshot = time.monotonic() + 15
                cycle_errors += 1
        if once:
            return 0 if cycle_errors == 0 else 1
        if cycle_errors:
            failure_count += 1
            delay = min(120, INTERVAL * (2 ** min(failure_count - 1, 2)))
        else:
            failure_count = 0
            delay = INTERVAL
        time.sleep(delay)


if __name__ == "__main__":
    raise SystemExit(main())
