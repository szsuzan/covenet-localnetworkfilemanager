# Prompt: Cove security and reliability challenge review

Copy this into the agent working on the Cove repository.

---

You are auditing **CoveNet**, an internal file and media manager deployed at
`https://cove.sujan-shrestha.info.np`. This is an authorized internal review.
Find any security, privacy, reliability, or operational challenges. Do not
destroy data, do not run denial-of-service tests, and do not access files that
are not test files.

## Context

- Next.js app, self-hosted on `127.0.0.1:3100`.
- Public traffic arrives through a Cloudflare Tunnel; DNS is proxied by
  Cloudflare. UFW blocks direct public origin access.
- Cloudflare zone-level protection applies: SSL/TLS strict, TLS 1.2+, security
  level, Browser Integrity Check, Bot Fight Mode, managed WAF rules, custom WAF
  rules (scrapers/AI/scanner paths) and rate limits for login/contact.
- The portfolio visitor tracker was removed in commit `28a1793`. CSP
  `connect-src` is now `'self'` only.
- The app has its own admin login, private file storage, uploads, trash, and
  public `/s/<token>` share links.

## Review areas

1. **Tracker removal**
   - Confirm no `PortfolioTracker`, `cove_visit_session`, `cove_visit_paths`,
     or calls to `sujan-shrestha.info.np/api/visit` remain.
   - Confirm the CSP no longer allows the portfolio origin.
   - Confirm the login and file pages make no outbound analytics requests.

2. **Network and origin exposure**
   - Cove runs as **systemd user units**. Use
     `systemctl --user status cloudflared-cove.service fileshare.service cove-caddy.service`.
     Do not use system-level `systemctl status` for these.
   - Confirm DNS is proxied (`server: cloudflare`, `cf-ray`).
   - Confirm `cloudflared` tunnel config points only to `127.0.0.1:3100` and
     that no other public ingress exists.
   - Confirm UFW blocks public inbound ports.
   - Test whether the origin IP can be reached directly, if it can be
     determined without scanning.
   - Check TLS mode, HSTS, HTTP→HTTPS redirect, and certificate validity.

3. **Authentication and sessions**
   - Login brute-force protection and rate limiting.
   - Cookie flags: `HttpOnly`, `Secure`, `SameSite`, `Path`, expiry.
   - Session fixation, rotation after login, logout invalidation.
   - Password storage/hash, admin username enumeration.
   - CSRF protection on login, upload, delete, share-link creation, settings.
   - Session idle/absolute timeout and concurrent-session behaviour.
   - Note honestly that there is no second factor unless one exists.

4. **File access and sharing**
   - Path traversal (`../`, encoded traversal, null bytes, Unicode variants).
   - Symlink escape from the storage root.
   - Unauthenticated access to `/files`, `/api/files`, downloads and trash.
   - IDOR: changing file/folder IDs between accounts.
   - Share token entropy, expiry, revocation, scope, and whether a token leaks
     filenames or directory structure.
   - Upload limits, MIME/extension checks, double extensions, zip bombs,
     filename handling, and storage permissions.
   - Range requests, content-disposition, and cache headers on private files.
   - Trash/restore/delete authorization.

5. **Headers and browser protections**
   - CSP (no unnecessary remote sources), `X-Frame-Options`,
     `X-Content-Type-Options`, `Referrer-Policy`, HSTS, COOP/CORP.
   - `Cache-Control: no-store` on private pages, files and share-token pages.
   - `X-Robots-Tag: noindex` on private/share content.
   - No directory listing or verbose error pages.

6. **Cloudflare interaction**
   - Confirm Bot Fight Mode does not break legitimate browser uploads/downloads.
   - If Cove has API or CLI clients, check whether Bot Fight Mode challenges
     them; recommend a safe skip rule or an alternate API path if needed.
   - Confirm WAF/rate rules do not block legitimate large uploads or downloads.

7. **Operations**
   - Secrets in logs, systemd unit env, shell history, or error responses.
   - Backup coverage for the storage root and database/config.
   - Disk exhaustion and upload quota behaviour.
   - Dependency audit (`npm audit`) and outdated packages.
   - Restart/rollback procedure and service health checks.

## Testing rules

- Use only test files/tokens you create.
- Do not brute force beyond the configured limit.
- Do not run DoS, fuzzing at high volume, or destructive cleanup.
- Prefer local requests to `127.0.0.1:3100` for auth/session tests and the
  public hostname for proxy/header tests.
- Stop and report if a test could modify existing user files.

## Output

Produce a ranked list:

1. **Severity** (critical/high/medium/low)
2. **Finding** — what is wrong
3. **Evidence** — request/response, code path, or command output
4. **Impact** — what an attacker or outage could do
5. **Fix** — the smallest safe change
6. **Retest** — exact check after the fix

End with a short list of checks that passed, so the result is useful rather
than only a list of problems.
