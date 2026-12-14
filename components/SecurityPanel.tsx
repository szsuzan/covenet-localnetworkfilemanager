"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { SessionUser } from "./types";
import { LogoutIcon, StarIcon } from "./icons";
import PageShell from "./PageShell";

type Setup = { secret: string; otpauth: string; qr: string };

export default function SecurityPanel({ user }: { user: SessionUser }) {
  const router = useRouter();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pwError, setPwError] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const [setup, setSetup] = useState<Setup | null>(null);
  const [setupPassword, setSetupPassword] = useState("");
  const [code, setCode] = useState("");
  const [twoFactorError, setTwoFactorError] = useState("");
  const [twoFactorBusy, setTwoFactorBusy] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [disabling, setDisabling] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");

  async function changePassword(event: React.FormEvent) {
    event.preventDefault();
    setPwError("");
    setNotice("");
    if (next.length < 8) return setPwError("Use at least 8 characters");
    if (next !== confirm) return setPwError("New passwords do not match");
    setPwBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "password", current, next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPwError(data.error || "Could not change password");
        return;
      }
      setCurrent("");
      setNext("");
      setConfirm("");
      setNotice("Password changed. Other devices were signed out.");
      if (user.mustChangePassword) {
        router.replace("/files");
      }
      router.refresh();
    } catch {
      setPwError("Could not reach the server");
    } finally {
      setPwBusy(false);
    }
  }

  async function startTwoFactor() {
    setTwoFactorBusy(true);
    setTwoFactorError("");
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "2fa-setup", current: setupPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not start 2FA setup");
      setSetup(data);
      setSetupPassword("");
    } catch (error) {
      setTwoFactorError(error instanceof Error ? error.message : "Could not start 2FA");
    } finally {
      setTwoFactorBusy(false);
    }
  }

  async function enableTwoFactor(event: React.FormEvent) {
    event.preventDefault();
    setTwoFactorBusy(true);
    setTwoFactorError("");
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "2fa-enable", code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not enable 2FA");
      setSetup(null);
      setCode("");
      setRecoveryCodes(Array.isArray(data.recoveryCodes) ? data.recoveryCodes : []);
      setNotice("Two-factor authentication enabled.");
      router.refresh();
    } catch (error) {
      setTwoFactorError(error instanceof Error ? error.message : "Could not enable 2FA");
    } finally {
      setTwoFactorBusy(false);
    }
  }

  async function disableTwoFactor(event: React.FormEvent) {
    event.preventDefault();
    setDisabling(true);
    setTwoFactorError("");
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "2fa-disable",
          password: disablePassword,
          code: disableCode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not disable 2FA");
      setDisablePassword("");
      setDisableCode("");
      setRecoveryCodes([]);
      setNotice("Two-factor authentication disabled.");
      router.refresh();
    } catch (error) {
      setTwoFactorError(error instanceof Error ? error.message : "Could not disable 2FA");
    } finally {
      setDisabling(false);
    }
  }

  async function generateRecovery(event: React.FormEvent) {
    event.preventDefault();
    setRecoveryBusy(true);
    setRecoveryError("");
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "2fa-recovery",
          password: recoveryPassword,
          code: recoveryCode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create recovery codes");
      setRecoveryCodes(Array.isArray(data.recoveryCodes) ? data.recoveryCodes : []);
      setRecoveryPassword("");
      setRecoveryCode("");
      setNotice("New recovery codes created. Previous codes no longer work.");
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : "Could not create recovery codes");
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function copyRecovery() {
    try {
      await navigator.clipboard.writeText(recoveryCodes.join("\n"));
      setNotice("Recovery codes copied.");
    } catch {
      setRecoveryError("Could not copy — select the codes and copy them manually.");
    }
  }

  async function signOutAll() {
    await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "logout-all" }),
    });
    router.replace("/login");
    router.refresh();
  }

  return (
    <PageShell user={user} active="security">
      <div className="page-head">
        <h1>Account security</h1>
        <span className="pill">{user.username}</span>
      </div>

      <div className="narrow">
        {user.mustChangePassword ? (
          <div className="banner" style={{ borderColor: "rgba(255,180,84,.35)", background: "rgba(255,180,84,.08)", color: "var(--warn)" }}>
            You must change the default password before using the file manager.
          </div>
        ) : null}

        {notice ? (
          <div
            className="banner"
            style={{
              borderColor: "rgba(66,211,146,.3)",
              background: "rgba(66,211,146,.08)",
              color: "var(--ok)",
            }}
          >
            {notice}
          </div>
        ) : null}

        <div className="panel" style={{ marginBottom: 20 }}>
          <div className="panel-head">Change password</div>
          <form className="modal-body" onSubmit={changePassword}>
            <div className="field">
              <label>Current password</label>
              <input
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(event) => setCurrent(event.target.value)}
                required
              />
            </div>
            <div className="field">
              <label>New password</label>
              <input
                type="password"
                autoComplete="new-password"
                value={next}
                onChange={(event) => setNext(event.target.value)}
                required
              />
              <span className="form-hint">
                At least 8 characters, 3 of: lowercase, uppercase, numbers, symbols.
              </span>
            </div>
            <div className="field">
              <label>Confirm new password</label>
              <input
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                required
              />
            </div>
            {pwError ? <div className="form-error">{pwError}</div> : null}
            <div>
              <button className="btn primary" type="submit" disabled={pwBusy}>
                {pwBusy ? "Saving…" : "Change password"}
              </button>
            </div>
          </form>
        </div>

        {!user.mustChangePassword ? (
          <div className="panel" style={{ marginBottom: 20 }}>
            <div className="panel-head">Two-factor authentication</div>
            <div className="modal-body">
              {recoveryCodes.length > 0 ? (
                <div className="recovery-box">
                  <strong>Save these recovery codes now</strong>
                  <span className="muted" style={{ fontSize: 12 }}>
                    Each code works once if you lose your authenticator. They will not be shown again.
                  </span>
                  <pre className="recovery-codes">{recoveryCodes.join("\n")}</pre>
                  <button type="button" className="btn small" onClick={() => void copyRecovery()}>
                    Copy codes
                  </button>
                </div>
              ) : null}
              {user.totpEnabled ? (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="pill on">Enabled</span>
                    <span className="muted" style={{ fontSize: 13 }}>
                      An authenticator code is required at every sign-in.
                    </span>
                  </div>
                  <form onSubmit={disableTwoFactor} style={{ display: "grid", gap: 12, marginTop: 6 }}>
                    <div className="field">
                      <label>Password</label>
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={disablePassword}
                        onChange={(event) => setDisablePassword(event.target.value)}
                        required
                      />
                    </div>
                    <div className="field">
                      <label>Authenticator or recovery code</label>
                      <input
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        value={disableCode}
                        onChange={(event) => setDisableCode(event.target.value)}
                        placeholder="123456 or recovery code"
                        required
                      />
                    </div>
                    {twoFactorError ? <div className="form-error">{twoFactorError}</div> : null}
                    <div>
                      <button className="btn danger" type="submit" disabled={disabling}>
                        Disable 2FA
                      </button>
                    </div>
                  </form>

                  <div className="recovery-box" style={{ marginTop: 18 }}>
                    <strong>Recovery codes</strong>
                    <span className="muted" style={{ fontSize: 12 }}>
                      Create a fresh set if you have none or used them. Requires your password and a
                      current authenticator code.
                    </span>
                    <form onSubmit={(event) => void generateRecovery(event)} style={{ display: "grid", gap: 8 }}>
                      <div className="field">
                        <label>Password</label>
                        <input
                          type="password"
                          autoComplete="current-password"
                          value={recoveryPassword}
                          onChange={(event) => setRecoveryPassword(event.target.value)}
                          required
                        />
                      </div>
                      <div className="field">
                        <label>Authenticator code</label>
                        <input
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={recoveryCode}
                          onChange={(event) => setRecoveryCode(event.target.value)}
                          placeholder="123456"
                          required
                        />
                      </div>
                      {recoveryError ? <div className="form-error">{recoveryError}</div> : null}
                      <div>
                        <button className="btn" type="submit" disabled={recoveryBusy}>
                          {recoveryBusy ? "Creating…" : "Create new recovery codes"}
                        </button>
                      </div>
                    </form>
                  </div>
                </>
              ) : setup ? (
                <form onSubmit={enableTwoFactor} style={{ display: "grid", gap: 12 }}>
                  <div className="muted" style={{ fontSize: 13 }}>
                    Scan this with an authenticator app, or enter the secret manually.
                  </div>
                  <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center" }}>
                    <img
                      src={setup.qr}
                      alt="2FA QR code"
                      width={180}
                      height={180}
                      style={{ borderRadius: 10, background: "#fff", padding: 6 }}
                    />
                    <div style={{ display: "grid", gap: 6 }}>
                      <span className="form-hint">Secret</span>
                      <code
                        style={{
                          fontFamily: "ui-monospace, monospace",
                          fontSize: 13,
                          wordBreak: "break-all",
                          maxWidth: 260,
                        }}
                      >
                        {setup.secret}
                      </code>
                    </div>
                  </div>
                  <div className="field">
                    <label>Enter the 6-digit code</label>
                    <input
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      placeholder="123456"
                      required
                    />
                  </div>
                  {twoFactorError ? <div className="form-error">{twoFactorError}</div> : null}
                  <div style={{ display: "flex", gap: 8 }}>
                    <button className="btn primary" type="submit" disabled={twoFactorBusy || code.length < 6}>
                      Enable 2FA
                    </button>
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => {
                        setSetup(null);
                        setTwoFactorError("");
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="pill">Disabled</span>
                    <span className="muted" style={{ fontSize: 13 }}>
                      Add a second factor to protect your account.
                    </span>
                  </div>
                  {twoFactorError ? <div className="form-error">{twoFactorError}</div> : null}
                  <div className="field">
                    <label>Current password</label>
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={setupPassword}
                      onChange={(event) => setSetupPassword(event.target.value)}
                      required
                    />
                    <span className="form-hint">
                      Required to replace or start a second factor.
                    </span>
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <button
                      className="btn"
                      onClick={() => void startTwoFactor()}
                      disabled={twoFactorBusy || !setupPassword}
                    >
                      <StarIcon /> {twoFactorBusy ? "Preparing…" : "Enable 2FA"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        ) : null}

        <div className="panel">
          <div className="panel-head">Sessions</div>
          <div className="modal-body">
            <div className="muted" style={{ fontSize: 13 }}>
              Signing out everywhere also ends this browser session. You will need to sign in again.
            </div>
            <div>
              <button className="btn danger" onClick={() => void signOutAll()}>
                <LogoutIcon /> Sign out all devices
              </button>
            </div>
          </div>
        </div>
      </div>
    </PageShell>
  );
}
