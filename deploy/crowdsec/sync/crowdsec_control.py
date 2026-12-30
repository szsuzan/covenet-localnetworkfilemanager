#!/usr/bin/env python3
"""Scoped CrowdSec engine controls for the portfolio CMS.

Every operation maps to fixed cscli/docker arguments (never a shell command),
so the CMS can administer the local CrowdSec engine without exposing arbitrary
remote command execution.
"""
import ipaddress
import json
import re
import shlex
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover - fallback if PyYAML is unavailable
    yaml = None

BASE_DIR = Path(__file__).resolve().parent.parent
ACQUIS_DIR = BASE_DIR / "acquis.d"
BACKUP_DIR = "/var/lib/crowdsec/data/cms-backups"

ITEM_TYPES = {"scenarios", "collections", "parsers", "postoverflows"}
DECISION_TYPES = {"ban", "captcha", "throttle"}
CONSOLE_OPTIONS = {"context", "custom", "manual", "tainted"}
CORE_CONFIG_FILES = {"config.yaml", "profiles.yaml", "simulation.yaml", "acquis.yaml"}
NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
ITEM_RE = re.compile(r"^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)?$")
SCENARIO_RE = re.compile(r"^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)?$")
VALUE_RE = re.compile(r"^[A-Za-z0-9_.:/-]{1,255}$")
DURATION_RE = re.compile(r"^\d+[smhd]$")
FILE_PATTERNS = (
    re.compile(r"^notifications/[A-Za-z0-9_.-]+\.ya?ml$"),
    re.compile(r"^scenarios/[A-Za-z0-9_.-]+\.ya?ml$"),
    re.compile(r"^acquis\.d/[A-Za-z0-9_.-]+\.ya?ml$"),
)


class EngineUnavailable(RuntimeError):
    """CrowdSec Docker container/LAPI is not ready yet."""


def run_cmd(cmd, timeout=30, input_data=None):
    proc = subprocess.run(cmd, input=input_data, capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or "").strip()[:500])
    return proc.stdout


def cscli(*args, timeout=30):
    return run_cmd(["docker", "exec", "crowdsec", "cscli", *args], timeout=timeout)


def _as_text(value, field, max_len=240, allow_empty=True):
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValueError(f"{field} must be a string")
    value = value.strip()
    if not allow_empty and not value:
        raise ValueError(f"{field} is required")
    if len(value) > max_len:
        raise ValueError(f"{field} is too long")
    if "\x00" in value:
        raise ValueError(f"{field} contains an invalid character")
    return value


def _match(value, pattern, field):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError(f"Invalid {field}")
    return value


def _int_param(params, field, default, minimum, maximum):
    raw = params.get(field, default)
    if isinstance(raw, bool):
        raise ValueError(f"Invalid {field}")
    try:
        number = int(raw)
    except (TypeError, ValueError):
        raise ValueError(f"Invalid {field}") from None
    if number < minimum or number > maximum:
        raise ValueError(f"{field} must be between {minimum} and {maximum}")
    return number


def _parse_json(output, default):
    text = (output or "").strip()
    if not text:
        return default
    try:
        return json.loads(text)
    except ValueError:
        for marker in ("[", "{"):
            index = text.find(marker)
            if index >= 0:
                try:
                    return json.loads(text[index:])
                except ValueError:
                    continue
        raise


def _validate_yaml(content):
    if yaml is None:
        return
    try:
        list(yaml.safe_load_all(content))
    except Exception as exc:
        raise ValueError(f"Invalid YAML: {str(exc)[:200]}") from None


def _container_path(rel):
    if rel in CORE_CONFIG_FILES:
        return f"/etc/crowdsec/{rel}"
    match = re.fullmatch(r"notifications/([A-Za-z0-9_.-]+\.ya?ml)", rel)
    if match:
        return f"/etc/crowdsec/notifications/{match.group(1)}"
    match = re.fullmatch(r"scenarios/([A-Za-z0-9_.-]+\.ya?ml)", rel)
    if match:
        return f"/etc/crowdsec/scenarios/{match.group(1)}"
    return None


def _resolve_config_path(rel):
    rel = _as_text(rel, "path", max_len=180, allow_empty=False).replace("\\", "/")
    if rel.startswith("/") or ".." in rel.split("/"):
        raise ValueError("Invalid config path")
    if rel in CORE_CONFIG_FILES:
        return rel, None
    match = re.fullmatch(r"acquis\.d/([A-Za-z0-9_.-]+\.ya?ml)", rel)
    if match:
        return rel, ACQUIS_DIR / match.group(1)
    if rel.startswith(("notifications/", "scenarios/")):
        match = re.fullmatch(r"(notifications|scenarios)/([A-Za-z0-9_.-]+\.ya?ml)", rel)
        if match:
            return rel, None
    raise ValueError("Unsupported config file")


def read_config_file(rel):
    resolved, host_path = _resolve_config_path(rel)
    if host_path is not None:
        try:
            return host_path.read_text()
        except FileNotFoundError:
            return None
    container_path = _container_path(resolved)
    try:
        return run_cmd(["docker", "exec", "crowdsec", "cat", container_path], timeout=10)
    except RuntimeError:
        return None


def write_config_file(rel, content):
    resolved, host_path = _resolve_config_path(rel)
    if host_path is not None:
        host_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = host_path.with_name(host_path.name + ".tmp")
        tmp.write_text(content)
        tmp.replace(host_path)
        return
    container_path = _container_path(resolved)
    quoted = shlex.quote(container_path)
    proc = subprocess.run(
        ["docker", "exec", "-i", "crowdsec", "sh", "-c", f"cat > {quoted}"],
        input=content,
        capture_output=True,
        text=True,
        timeout=15,
    )
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or "").strip()[:500])


def delete_config_file(rel):
    resolved, host_path = _resolve_config_path(rel)
    if resolved in CORE_CONFIG_FILES:
        raise ValueError("Core config files cannot be deleted")
    if host_path is not None:
        host_path.unlink(missing_ok=True)
        return
    container_path = _container_path(resolved)
    run_cmd(["docker", "exec", "crowdsec", "rm", "-f", container_path])


def backup_config_file(rel, content):
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%f")
    safe = rel.replace("/", "__")
    name = f"{stamp}-{safe}"
    container_path = _container_path(rel)
    if container_path is None:
        # Host-only file: store backup inside the container data volume so the
        # backup survives and stays outside the mounted read-only acquisition dir.
        pass
    command = (
        f"mkdir -p {BACKUP_DIR} && cat > {shlex.quote(BACKUP_DIR + '/' + name)}"
    )
    proc = subprocess.run(
        ["docker", "exec", "-i", "crowdsec", "sh", "-c", command],
        input=content,
        capture_output=True,
        text=True,
        timeout=15,
    )
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or "").strip()[:500])
    return name


def reload_crowdsec():
    run_cmd(["docker", "exec", "crowdsec", "kill", "-HUP", "1"], timeout=15)
    time.sleep(2)
    if not verify_lapi():
        raise RuntimeError("CrowdSec reload failed; LAPI did not become reachable")


def verify_lapi():
    try:
        output = cscli("lapi", "status", timeout=10)
        return "successfully interact" in output
    except Exception:
        return False


def engine_available():
    try:
        running = run_cmd(
            ["docker", "inspect", "-f", "{{.State.Running}}", "crowdsec"], timeout=10
        ).strip()
        if running != "true":
            return False
    except Exception:
        return False
    return verify_lapi()


def restart_crowdsec():
    run_cmd(["docker", "restart", "crowdsec"], timeout=90)
    deadline = time.time() + 40
    while time.time() < deadline:
        if verify_lapi():
            return
        time.sleep(1)
    raise RuntimeError("CrowdSec restarted but LAPI did not become reachable")


def engine_snapshot():
    errors = []

    def safe(fn, default):
        try:
            return fn()
        except Exception as exc:
            errors.append(str(exc))
            return default

    def list_items(kind, key):
        data = _parse_json(cscli(kind, "list", "-o", "json", timeout=20), {})
        rows = data.get(key) if isinstance(data, dict) else data
        if not isinstance(rows, list):
            return []
        return [
            {
                "name": row.get("name"),
                "version": row.get("local_version") or row.get("version") or "",
                "status": row.get("status") or "",
                "path": row.get("local_path") or "",
                "description": row.get("description") or "",
            }
            for row in rows
            if isinstance(row, dict)
        ]

    version = ""
    try:
        for line in cscli("version", timeout=15).splitlines():
            if line.lower().startswith("version:"):
                version = line.split(":", 1)[1].strip()
                break
    except Exception as exc:
        errors.append(str(exc))

    lapi_status = safe(lambda: cscli("lapi", "status", timeout=10).strip(), "")
    lapi_ok = "successfully interact" in lapi_status
    lapi_summary = "Connected" if lapi_ok else (lapi_status.splitlines()[-1] if lapi_status else "Unreachable")

    console = safe(lambda: _parse_json(cscli("console", "status", "-o", "json", timeout=15), {}), {})
    capi_lines = []
    try:
        for line in cscli("capi", "status", timeout=15).splitlines():
            stripped = line.strip()
            if not stripped:
                continue
            if stripped.startswith(("Loaded credentials", "Trying to authenticate")):
                continue
            capi_lines.append(stripped)
    except Exception as exc:
        errors.append(str(exc))
    capi_ok = any("successfully interact" in line for line in capi_lines)
    capi_subscription = next(
        (line.split(":", 1)[1].strip() for line in capi_lines if line.startswith("Subscription type:")),
        "",
    )

    simulation_yaml = safe(lambda: read_config_file("simulation.yaml") or "", "")
    simulation_status = safe(lambda: cscli("simulation", "status", timeout=10).strip(), "")

    bouncers_raw = safe(lambda: _parse_json(cscli("bouncers", "list", "-o", "json", timeout=15), []), [])
    bouncers = [
        {
            "name": row.get("name"),
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
            "last_pull": row.get("last_pull"),
            "ip_address": row.get("ip_address"),
            "type": row.get("type"),
            "version": row.get("version"),
            "auth_type": row.get("auth_type"),
            "revoked": bool(row.get("revoked")),
            "auto_created": bool(row.get("auto_created")),
        }
        for row in (bouncers_raw if isinstance(bouncers_raw, list) else [])
        if isinstance(row, dict)
    ]

    machines_raw = safe(lambda: _parse_json(cscli("machines", "list", "-o", "json", timeout=15), []), [])
    machines = [
        {
            "machineId": row.get("machineId"),
            "ipAddress": row.get("ipAddress"),
            "version": row.get("version"),
            "isValidated": bool(row.get("isValidated")),
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
            "last_heartbeat": row.get("last_heartbeat"),
            "last_push": row.get("last_push"),
            "auth_type": row.get("auth_type"),
            "os": row.get("os"),
            "features": row.get("features") or [],
            "datasources": row.get("datasources") or {},
        }
        for row in (machines_raw if isinstance(machines_raw, list) else [])
        if isinstance(row, dict)
    ]

    allowlists_raw = safe(lambda: _parse_json(cscli("allowlists", "list", "-o", "json", timeout=15), []), [])
    allowlists = []
    for row in (allowlists_raw if isinstance(allowlists_raw, list) else []):
        if not isinstance(row, dict):
            continue
        items = []
        for item in (row.get("items") or [])[:1000]:
            if isinstance(item, dict):
                items.append(
                    {
                        "value": item.get("value"),
                        "description": item.get("description") or "",
                        "created_at": item.get("created_at"),
                        "expiration": item.get("expiration"),
                    }
                )
        allowlists.append(
            {
                "name": row.get("name"),
                "description": row.get("description") or "",
                "created_at": row.get("created_at"),
                "updated_at": row.get("updated_at"),
                "items": items,
            }
        )

    notifications_raw = safe(
        lambda: _parse_json(cscli("notifications", "list", "-o", "json", timeout=15), {}), {}
    )
    notifications = []
    if isinstance(notifications_raw, dict):
        for name, value in notifications_raw.items():
            if not isinstance(value, dict):
                continue
            plugin = value.get("plugin_config") or {}
            notifications.append(
                {
                    "name": name,
                    "type": plugin.get("Type") or "",
                    "associated_profiles": value.get("associated_profiles") or [],
                }
            )

    try:
        metrics = cscli("metrics", "--no-unit", timeout=20)[:16000]
    except Exception as exc:
        errors.append(str(exc))
        metrics = ""

    config_files = []
    fixed = ["config.yaml", "profiles.yaml", "simulation.yaml", "acquis.yaml"]
    for rel in fixed:
        content = safe(lambda r=rel: read_config_file(r), None)
        if content is not None:
            config_files.append({"path": rel, "content": content, "size": len(content.encode())})

    def add_dynamic_files(rel_prefix, find_dir, host_dir=None):
        names = []
        if host_dir is not None:
            try:
                names = sorted(
                    path.name
                    for path in host_dir.iterdir()
                    if path.is_file() and path.suffix in (".yaml", ".yml")
                )
            except Exception:
                names = []
        else:
            try:
                output = run_cmd(
                    [
                        "docker",
                        "exec",
                        "crowdsec",
                        "find",
                        find_dir,
                        "-maxdepth",
                        "1",
                        "-type",
                        "f",
                    ],
                    timeout=10,
                )
                names = sorted(
                    Path(line.strip()).name
                    for line in output.splitlines()
                    if line.strip().endswith((".yaml", ".yml"))
                )
            except Exception:
                names = []
        for name in names:
            rel = f"{rel_prefix}/{name}"
            content = safe(lambda r=rel: read_config_file(r), None)
            if content is not None:
                config_files.append({"path": rel, "content": content, "size": len(content.encode())})

    add_dynamic_files("acquis.d", "/etc/crowdsec/acquis.d", ACQUIS_DIR)
    add_dynamic_files("notifications", "/etc/crowdsec/notifications")
    add_dynamic_files("scenarios", "/etc/crowdsec/scenarios")

    return {
        "version": version,
        "lapi_ok": lapi_ok,
        "lapi_status": lapi_summary,
        "console": console if isinstance(console, dict) else {},
        "capi": {
            "ok": capi_ok,
            "subscription": capi_subscription,
            "lines": capi_lines[:12],
        },
        "simulation": {
            "status": simulation_status,
            "yaml": simulation_yaml,
        },
        "scenarios": list_items("scenarios", "scenarios"),
        "collections": list_items("collections", "collections"),
        "parsers": list_items("parsers", "parsers"),
        "postoverflows": list_items("postoverflows", "postoverflows"),
        "bouncers": bouncers,
        "machines": machines,
        "allowlists": allowlists,
        "notifications": notifications,
        "metrics": metrics,
        "config_files": config_files,
        "error": "; ".join(errors)[:500] if errors else None,
    }


def execute_control(operation, params):
    if not isinstance(params, dict):
        raise ValueError("params must be an object")
    if operation != "restart" and not engine_available():
        raise EngineUnavailable("CrowdSec engine is starting or unavailable; try again shortly")

    if operation == "decision_add":
        scope = str(params.get("scope") or "ip").lower()
        if scope not in ("ip", "range", "username"):
            raise ValueError("Invalid decision scope")
        value = _as_text(params.get("value") or params.get("ip"), "value", max_len=255, allow_empty=False)
        if scope == "ip":
            try:
                ipaddress.ip_address(value)
            except ValueError:
                raise ValueError("Invalid IP address") from None
            selectors = [f"--ip={value}"]
        elif scope == "range":
            try:
                ipaddress.ip_network(value, strict=False)
            except ValueError:
                raise ValueError("Invalid IP range") from None
            selectors = [f"--range={value}"]
        else:
            if not re.fullmatch(r"[A-Za-z0-9_.@-]{1,128}", value):
                raise ValueError("Invalid username")
            selectors = ["--scope=username", f"--value={value}"]
        dtype = str(params.get("type") or "ban").lower()
        if dtype not in DECISION_TYPES:
            raise ValueError("Decision type must be ban, captcha or throttle")
        duration = _int_param(params, "duration_seconds", 86400, 60, 30 * 86400)
        reason = _as_text(params.get("reason"), "reason", max_len=240)
        cmd = ["decisions", "add", *selectors, f"--duration={duration}s", f"--type={dtype}"]
        if reason:
            cmd.append(f"--reason={reason}")
        if params.get("bypass_allowlist"):
            cmd.append("--bypass-allowlist")
        out = cscli(*cmd, timeout=30)
        return f"Added {dtype} decision for {scope} {value} ({duration}s)", out

    if operation == "decision_delete":
        args = ["decisions", "delete"]
        if params.get("all") is True:
            args.append("--all")
        else:
            if params.get("id") not in (None, ""):
                decision_id = str(params.get("id")).strip()
                if not re.fullmatch(r"[0-9]{1,20}", decision_id):
                    raise ValueError("Invalid decision id")
                args.append(f"--id={decision_id}")
            if params.get("ip"):
                value = _as_text(params.get("ip"), "ip", max_len=64, allow_empty=False)
                try:
                    ipaddress.ip_address(value)
                except ValueError:
                    raise ValueError("Invalid IP address") from None
                args.append(f"--ip={value}")
            if params.get("range"):
                value = _as_text(params.get("range"), "range", max_len=64, allow_empty=False)
                try:
                    ipaddress.ip_network(value, strict=False)
                except ValueError:
                    raise ValueError("Invalid IP range") from None
                args.append(f"--range={value}")
            if params.get("type"):
                dtype = str(params.get("type")).lower()
                if dtype not in DECISION_TYPES:
                    raise ValueError("Invalid decision type")
                args.append(f"--type={dtype}")
            if params.get("scenario"):
                args.append("--scenario=" + _match(params.get("scenario"), ITEM_RE, "scenario"))
            if params.get("origin"):
                args.append("--origin=" + _match(params.get("origin"), NAME_RE, "origin"))
            if len(args) == 2:
                raise ValueError("Provide a decision selector or all=true")
        out = cscli(*args, timeout=30)
        return "Deleted decisions", out

    if operation == "alert_delete":
        args = ["alerts", "delete"]
        if params.get("all") is True:
            args.append("--all")
        else:
            if params.get("id") not in (None, ""):
                alert_id = str(params.get("id")).strip()
                if not re.fullmatch(r"[0-9]{1,20}", alert_id):
                    raise ValueError("Invalid alert id")
                args.append(f"--id={alert_id}")
            if params.get("ip"):
                value = _as_text(params.get("ip"), "ip", max_len=64, allow_empty=False)
                try:
                    ipaddress.ip_address(value)
                except ValueError:
                    raise ValueError("Invalid IP address") from None
                args.append(f"--ip={value}")
            if params.get("range"):
                value = _as_text(params.get("range"), "range", max_len=64, allow_empty=False)
                try:
                    ipaddress.ip_network(value, strict=False)
                except ValueError:
                    raise ValueError("Invalid IP range") from None
                args.append(f"--range={value}")
            if params.get("scenario"):
                args.append("--scenario=" + _match(params.get("scenario"), ITEM_RE, "scenario"))
            if len(args) == 2:
                raise ValueError("Provide an alert selector or all=true")
        out = cscli(*args, timeout=30)
        return "Deleted alerts", out

    if operation == "alert_flush":
        max_items = _int_param(params, "max_items", 5000, 1, 1_000_000)
        max_age = str(params.get("max_age") or "168h").strip()
        if not DURATION_RE.fullmatch(max_age):
            raise ValueError("max_age must look like 30m, 24h or 7d")
        out = cscli("alerts", "flush", f"--max-items={max_items}", f"--max-age={max_age}", timeout=40)
        return f"Flushed alerts (keep {max_items}, max age {max_age})", out

    if operation == "hub_update":
        out = cscli("hub", "update", timeout=90)
        return "Hub index updated", out

    if operation == "hub_upgrade":
        out = cscli("hub", "upgrade", timeout=120)
        reload_crowdsec()
        return "Hub items upgraded and CrowdSec reloaded", out

    if operation in ("item_install", "item_remove", "item_upgrade"):
        item_type = str(params.get("type") or "").lower()
        if item_type not in ITEM_TYPES:
            raise ValueError("Invalid item type")
        raw_names = params.get("names")
        if isinstance(raw_names, str):
            raw_names = [part.strip() for part in raw_names.replace(",", "\n").splitlines() if part.strip()]
        if not isinstance(raw_names, list) or not (1 <= len(raw_names) <= 20):
            raise ValueError("Provide 1 to 20 item names")
        names = []
        for name in raw_names:
            if not isinstance(name, str) or not ITEM_RE.fullmatch(name):
                raise ValueError(f"Invalid item name: {name}")
            if name not in names:
                names.append(name)
        action = operation.split("_", 1)[1]
        out = cscli(item_type, action, *names, timeout=90)
        reload_crowdsec()
        return f"{action.capitalize()} {len(names)} {item_type} and reloaded CrowdSec", out

    if operation == "simulation_set":
        enabled = bool(params.get("enabled"))
        action = "enable" if enabled else "disable"
        if params.get("global") is True:
            out = cscli("simulation", action, "-g", timeout=20)
            target = "global simulation"
        elif params.get("scenario"):
            scenario = _match(params.get("scenario"), SCENARIO_RE, "scenario")
            out = cscli("simulation", action, scenario, timeout=20)
            target = f"simulation for {scenario}"
        else:
            raise ValueError("Provide global=true or a scenario")
        reload_crowdsec()
        return f"{action.capitalize()}d {target}", out

    if operation == "allowlist_create":
        name = _match(params.get("name"), NAME_RE, "allowlist name")
        description = _as_text(params.get("description"), "description", max_len=240)
        args = ["allowlists", "create", name]
        if description:
            args.append(f"--description={description}")
        out = cscli(*args, timeout=20)
        return f"Created allowlist {name}", out

    if operation == "allowlist_delete":
        name = _match(params.get("name"), NAME_RE, "allowlist name")
        out = cscli("allowlists", "delete", name, timeout=20)
        return f"Deleted allowlist {name}", out

    if operation == "allowlist_add":
        name = _match(params.get("name"), NAME_RE, "allowlist name")
        value = _as_text(params.get("value"), "value", max_len=255, allow_empty=False)
        if not VALUE_RE.fullmatch(value) or value.startswith("-"):
            raise ValueError("Invalid allowlist value")
        expiration = _int_param(params, "expiration_seconds", 0, 0, 365 * 86400)
        comment = _as_text(params.get("comment"), "comment", max_len=240)
        args = ["allowlists", "add", name, value]
        if expiration > 0:
            args.append(f"--expiration={expiration}s")
        if comment:
            args.append(f"--comment={comment}")
        out = cscli(*args, timeout=20)
        return f"Added {value} to allowlist {name}", out

    if operation == "allowlist_remove":
        name = _match(params.get("name"), NAME_RE, "allowlist name")
        value = _as_text(params.get("value"), "value", max_len=255, allow_empty=False)
        if not VALUE_RE.fullmatch(value) or value.startswith("-"):
            raise ValueError("Invalid allowlist value")
        out = cscli("allowlists", "remove", name, value, timeout=20)
        return f"Removed {value} from allowlist {name}", out

    if operation == "bouncer_add":
        name = _match(params.get("name"), NAME_RE, "bouncer name")
        out = cscli("bouncers", "add", name, timeout=20)
        return f"Added bouncer {name}", out

    if operation == "bouncer_delete":
        name = _match(params.get("name"), NAME_RE, "bouncer name")
        out = cscli("bouncers", "delete", name, "--ignore-missing", timeout=20)
        return f"Deleted bouncer {name}", out

    if operation == "machine_delete":
        name = _match(params.get("name"), NAME_RE, "machine name")
        container_host = run_cmd(["docker", "exec", "crowdsec", "hostname"], timeout=10).strip()
        if name in {"localhost", container_host}:
            raise ValueError("Refusing to delete the local CrowdSec machine")
        out = cscli("machines", "delete", name, "--ignore-missing", timeout=20)
        return f"Deleted machine {name}", out

    if operation == "console_enroll":
        key = _as_text(params.get("key"), "enrollment key", max_len=160, allow_empty=False)
        if not re.fullmatch(r"[A-Za-z0-9_.-]{8,160}", key):
            raise ValueError("Invalid enrollment key")
        args = ["console", "enroll"]
        if params.get("overwrite") is True:
            args.append("--overwrite")
        if params.get("name"):
            args.append("--name=" + _match(params.get("name"), NAME_RE, "console name"))
        args.append(key)
        out = cscli(*args, timeout=30)
        return "Console enrollment requested", out

    if operation == "console_option":
        option = str(params.get("option") or "").lower()
        if option not in CONSOLE_OPTIONS:
            raise ValueError("Invalid console option")
        action = "enable" if params.get("enabled") is True else "disable"
        out = cscli("console", action, option, timeout=20)
        return f"Console option {option} {action}d", out

    if operation == "capi_register":
        out = cscli("capi", "register", timeout=40)
        return "CAPI registered", out

    if operation == "notification_test":
        plugin = _match(params.get("plugin"), NAME_RE, "notification plugin")
        out = cscli("notifications", "test", plugin, timeout=30)
        return f"Test notification sent to {plugin}", out

    if operation == "reload":
        reload_crowdsec()
        return "CrowdSec reloaded", "SIGHUP sent; LAPI is reachable"

    if operation == "restart":
        restart_crowdsec()
        return "CrowdSec restarted", "Container restarted; LAPI is reachable"

    if operation == "config_save":
        rel, _ = _resolve_config_path(params.get("path"))
        content = params.get("content")
        if not isinstance(content, str):
            raise ValueError("content must be text")
        if len(content.encode()) > 200_000:
            raise ValueError("Config file is too large (200 KB max)")
        _validate_yaml(content)
        old_content = read_config_file(rel)
        backup = backup_config_file(rel, old_content) if old_content is not None else None
        write_config_file(rel, content)
        try:
            reload_crowdsec()
        except Exception:
            if old_content is None:
                delete_config_file(rel)
            else:
                write_config_file(rel, old_content)
            try:
                reload_crowdsec()
            except Exception:
                pass
            raise
        return f"Saved {rel}", f"backup: {backup or 'none (new file)'}"

    if operation == "config_delete":
        rel, _ = _resolve_config_path(params.get("path"))
        if rel in CORE_CONFIG_FILES:
            raise ValueError("Core config files cannot be deleted")
        old_content = read_config_file(rel)
        if old_content is None:
            raise ValueError("Config file does not exist")
        backup = backup_config_file(rel, old_content)
        delete_config_file(rel)
        try:
            reload_crowdsec()
        except Exception:
            write_config_file(rel, old_content)
            try:
                reload_crowdsec()
            except Exception:
                pass
            raise
        return f"Deleted {rel}", f"backup: {backup}"

    raise ValueError(f"Unsupported operation: {operation}")
