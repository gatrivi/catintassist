import React, { useEffect, useState } from "react";
import {
  getRuntimeDeepgramKey,
  setRuntimeDeepgramKey,
  rememberDeepgramKey,
  getDeepgramKeyInfo,
  hasBundledDeepgramKey,
  hasSavedDeepgramVault,
  clearSavedKey,
  isValidDeepgramApiKey,
} from "../utils/deepgramRuntimeKey";
import { testDeepgramKey } from "../utils/deepgramKeyTest";

// Legacy AES vault (kept only so an old encrypted key can still be unlocked /
// removed). New keys are saved plainly via rememberDeepgramKey — the key is
// already baked into the client bundle, so encryption added friction, not
// real secrecy.

const base64ToBuffer = (base64) =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

async function deriveKey(password, salt) {
  const encoder = new TextEncoder();
  const baseKey = await window.crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return window.crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
}

async function decryptToken(ciphertext64, salt64, iv64, password) {
  const ciphertext = base64ToBuffer(ciphertext64);
  const salt = base64ToBuffer(salt64);
  const iv = base64ToBuffer(iv64);
  const aesKey = await deriveKey(password, salt);
  const decryptedBuffer = await window.crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    aesKey,
    ciphertext,
  );
  return new TextDecoder().decode(decryptedBuffer);
}

const LG_KEYS = { cipher: "dg_cipher", salt: "dg_salt", iv: "dg_iv" };

const SOURCE_LABEL = {
  runtime: "this device",
  env: "build (Vercel)",
  legacy: "saved storage",
  none: "none",
};

export default function DeepgramKeyVault({ embedded = false }) {
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null); // { tone: ok|err|warn, msg }
  const [keyInfo, setKeyInfo] = useState(getDeepgramKeyInfo);
  const [hasVault, setHasVault] = useState(hasSavedDeepgramVault);
  const [unlocked, setUnlocked] = useState(!!getRuntimeDeepgramKey());
  const [unlockPassword, setUnlockPassword] = useState("");
  const [unlockError, setUnlockError] = useState("");

  useEffect(() => {
    const sync = () => {
      setKeyInfo(getDeepgramKeyInfo());
      setHasVault(hasSavedDeepgramVault());
      setUnlocked(!!getRuntimeDeepgramKey());
    };
    sync();
    window.addEventListener("cat_deepgram_runtime_key_changed", sync);
    return () =>
      window.removeEventListener("cat_deepgram_runtime_key_changed", sync);
  }, []);

  const bundled = hasBundledDeepgramKey();
  const canSave = isValidDeepgramApiKey(apiKey);
  const overrideActive = keyInfo.source === "runtime" || keyInfo.source === "legacy";
  const hasAnySaved = overrideActive || hasVault;

  const handleSave = async (e) => {
    e.preventDefault();
    const k = apiKey.trim();
    if (!isValidDeepgramApiKey(k)) {
      setResult({ tone: "err", msg: "That does not look like a Deepgram key (letters/numbers/_/- only)." });
      return;
    }
    setSaving(true);
    setResult({ tone: "warn", msg: "Testing key with Deepgram…" });
    const test = await testDeepgramKey(k);
    if (test.ok === false) {
      setSaving(false);
      setResult({ tone: "err", msg: `❌ ${test.message}` });
      return;
    }
    // Accepted, or could not verify (offline) — save either way with a note.
    rememberDeepgramKey(k);
    setApiKey("");
    setSaving(false);
    setResult({
      tone: test.ok ? "ok" : "warn",
      msg: test.ok
        ? "✅ Key tested and saved. Press CONNECT."
        : `⚠️ Saved (not verified: ${test.message})`,
    });
  };

  const handleRemove = () => {
    clearSavedKey();
    setResult({ tone: "warn", msg: "Removed saved key. Now using the build key." });
  };

  const handleUseBuild = () => {
    clearSavedKey();
    setResult({ tone: "ok", msg: "Using the build (Vercel) key." });
  };

  const handleUnlock = async (e) => {
    e.preventDefault();
    setUnlockError("");
    try {
      const cipher = localStorage.getItem(LG_KEYS.cipher) || "";
      const salt = localStorage.getItem(LG_KEYS.salt) || "";
      const iv = localStorage.getItem(LG_KEYS.iv) || "";
      const rawKey = await decryptToken(cipher, salt, iv, unlockPassword);
      if (!isValidDeepgramApiKey(rawKey)) {
        setUnlockError("That saved key looks invalid — remove it and paste a new one.");
        return;
      }
      setRuntimeDeepgramKey(rawKey);
      setUnlockPassword("");
      setResult({ tone: "ok", msg: "Old saved key unlocked." });
    } catch (_) {
      setUnlockError("Wrong password, or the saved key is damaged.");
    }
  };

  const toneColor = (tone) =>
    tone === "ok" ? "#86efac" : tone === "err" ? "#fca5a5" : "#fcd34d";

  const inner = (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div
          style={{
            width: 10,
            height: 10,
            borderRadius: 999,
            background: keyInfo.key ? "#22c55e" : "#f59e0b",
            boxShadow: keyInfo.key
              ? "0 0 10px rgba(34,197,94,0.6)"
              : "0 0 10px rgba(245,158,11,0.6)",
          }}
        />
        <h3 style={{ margin: 0, fontSize: 14 }}>Deepgram API key</h3>
      </div>

      <p style={{ marginTop: 8, fontSize: 12, color: "rgba(255,255,255,0.75)" }}>
        Paste a key, then it tests itself. Pasting a new key always replaces the old one.
      </p>

      {/* Active key status */}
      <p style={{ marginTop: 6, fontSize: 11, color: "#93c5fd" }}>
        Active: <strong>{SOURCE_LABEL[keyInfo.source] || keyInfo.source}</strong>
        {keyInfo.key ? ` ${keyInfo.masked}` : ""}
        {" · "}Build key: {bundled ? "present" : "not in this bundle"}
      </p>

      {overrideActive && bundled && (
        <div
          style={{
            marginTop: 8,
            padding: "8px 10px",
            borderRadius: 8,
            background: "rgba(245,158,11,0.12)",
            border: "1px solid rgba(245,158,11,0.4)",
            fontSize: 11,
            color: "#fcd34d",
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <span>⚠️ A device key is overriding the build key.</span>
          <button type="button" onClick={handleUseBuild} style={btnGhost}>
            Use build key
          </button>
        </div>
      )}

      {/* Always-visible save form */}
      <form
        onSubmit={handleSave}
        style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}
      >
        <label style={{ fontSize: 12, color: "rgba(255,255,255,0.85)" }}>
          Paste new key
        </label>
        <input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="dg_…"
          autoComplete="off"
          style={inputStyle}
        />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="submit"
            disabled={saving || !canSave}
            style={{ ...btnPrimary, opacity: saving || !canSave ? 0.5 : 1 }}
          >
            {saving ? "Testing…" : "Save & test"}
          </button>
          {hasAnySaved && (
            <button type="button" onClick={handleRemove} style={btnDanger}>
              Remove saved key
            </button>
          )}
        </div>
      </form>

      {result && (
        <p style={{ marginTop: 8, fontSize: 12, color: toneColor(result.tone) }}>
          {result.msg}
        </p>
      )}

      {/* Legacy encrypted vault: unlock or remove. */}
      {hasVault && !unlocked && (
        <form
          onSubmit={handleUnlock}
          style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}
        >
          <p style={{ margin: 0, fontSize: 11, color: "rgba(255,255,255,0.6)" }}>
            An old password-protected key is stored. It is not used unless you unlock it —
            or just paste a new key above and ignore it.
          </p>
          <input
            type="password"
            value={unlockPassword}
            onChange={(e) => setUnlockPassword(e.target.value)}
            placeholder="Old master password"
            autoComplete="off"
            style={inputStyle}
          />
          <button type="submit" disabled={!unlockPassword} style={{ ...btnGhost, opacity: unlockPassword ? 1 : 0.5 }}>
            Unlock old key
          </button>
          {unlockError && (
            <p style={{ margin: 0, fontSize: 11, color: "#fca5a5" }}>{unlockError}</p>
          )}
        </form>
      )}
    </>
  );

  if (embedded) return inner;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.45)",
        zIndex: 999999,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        style={{
          width: "min(520px, 96vw)",
          background: "#0b1220",
          border: "1px solid rgba(255,255,255,0.08)",
          borderRadius: 12,
          padding: 16,
          color: "#fff",
          fontFamily: "monospace",
          boxShadow: "0 20px 60px rgba(0,0,0,0.5)",
        }}
      >
        {inner}
      </div>
    </div>
  );
}

const inputStyle = {
  padding: 10,
  background: "#111827",
  color: "#fff",
  border: "1px solid rgba(255,255,255,0.12)",
  borderRadius: 8,
};
const btnPrimary = {
  padding: "10px 14px",
  background: "#16a34a",
  color: "#fff",
  border: "none",
  cursor: "pointer",
  borderRadius: 8,
  fontWeight: 800,
};
const btnDanger = {
  padding: "10px 14px",
  background: "transparent",
  color: "#fca5a5",
  border: "1px solid rgba(252,165,165,0.4)",
  cursor: "pointer",
  borderRadius: 8,
  fontWeight: 600,
};
const btnGhost = {
  padding: "6px 10px",
  background: "rgba(255,255,255,0.08)",
  color: "#fff",
  border: "1px solid rgba(255,255,255,0.18)",
  cursor: "pointer",
  borderRadius: 8,
  fontWeight: 600,
  fontSize: 11,
};
