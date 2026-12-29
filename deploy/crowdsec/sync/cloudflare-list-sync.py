#!/usr/bin/env python3
"""Sync active CrowdSec IP bans to a Cloudflare account IP list for edge WAF enforcement."""
import ipaddress
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

LAPI = os.environ.get("CROWDSEC_LAPI_URL", "http://127.0.0.1:8080").rstrip("/")
LAPI_KEY = os.environ["CROWDSEC_BOUNCER_KEY"]
CF_TOKEN = os.environ["CF_BOUNCER_TOKEN"]
ACCOUNT_ID = os.environ["CF_ACCOUNT_ID"]
LIST_ID = os.environ["CF_LIST_ID"]
INTERVAL = max(10, int(os.environ.get("SYNC_INTERVAL", "30")))
ORIGINS = {o.strip() for o in os.environ.get("SYNC_ORIGINS", "crowdsec,cscli").split(",") if o.strip()}
CF_BASE = "https://api.cloudflare.com/client/v4"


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
    items = {}
    for decision in decisions:
        if decision.get("scope") not in ("Ip", "Range") or decision.get("type") != "ban":
            continue
        if ORIGINS and decision.get("origin") not in ORIGINS:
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
        items[ip] = f"{decision.get('origin', '')}:{decision.get('scenario', '')}"[:200]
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
    wanted = desired_items()
    current = current_items()
    if set(wanted) == set(current):
        return
    push_items(wanted)
    print(f"synced {len(wanted)} ban(s) to Cloudflare list {LIST_ID} (was {len(current)})", flush=True)


def main():
    once = "--once" in sys.argv[1:]
    while True:
        try:
            sync_once()
        except Exception as exc:
            print(f"sync error: {exc}", flush=True)
            if once:
                return 1
        if once:
            return 0
        time.sleep(INTERVAL)


if __name__ == "__main__":
    raise SystemExit(main())
