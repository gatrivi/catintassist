import React, { useCallback, useEffect, useRef, useState } from 'react';
import { APP_VERSION_LABEL } from '../constants/version';
import { hasConfiguredDeepgramKey } from '../utils/deepgramRuntimeKey';
import {
  isGatewayStt,
  readLocalSttUrl,
  readSttProvider,
  saveSttProvider,
} from '../utils/sttProvider';
import { probeGatewayHealth } from '../utils/gatewayHealth';

/**
 * v4.245.0 — pre-flight amber strip: the local STT gateway is not answering
 * /health, so CONNECT would fail 1006. Shown off-call and in-call, before any
 * socket is opened. Retry + explicit "Use Deepgram" (never auto-switches).
 * Hidden while ProviderDownBanner owns the screen (gateway up, upstream down).
 */
const POLL_MS = 15000;

export function GatewayDownStrip({ providerDown, probeImpl = probeGatewayHealth }) {
  const [down, setDown] = useState(null);
  const [checking, setChecking] = useState(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const check = useCallback(async () => {
    if (!isGatewayStt()) {
      setDown(null);
      return;
    }
    const provider = readSttProvider();
    const base = readLocalSttUrl();
    setChecking(true);
    const res = await probeImpl(base);
    if (!aliveRef.current) return;
    setChecking(false);
    if (!isGatewayStt() || readSttProvider() !== provider || readLocalSttUrl() !== base) return;
    setDown(res.ok ? null : { provider, base, error: res.error || `HTTP ${res.status}` });
  }, [probeImpl]);

  useEffect(() => {
    if (providerDown) {
      setDown(null);
      return undefined;
    }
    const tick = () => {
      check();
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    const onWake = () => {
      if (typeof document === 'undefined' || !document.hidden) tick();
    };
    const onProvider = () => tick();
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('catint_stt_provider_changed', onProvider);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('catint_stt_provider_changed', onProvider);
    };
  }, [check, providerDown]);

  if (!down || providerDown) return null;
  const canDeepgram = hasConfiguredDeepgramKey();
  const startCmd = `scripts\\local-whisper\\run.ps1 --provider ${down.provider}`;

  return (
    <div className="provider-down-banner gateway-down-strip" role="alert" data-provider={down.provider}>
      <span className="provider-down-text">
        ⚠ {down.provider} gateway offline at {down.base} — start {startCmd}
      </span>
      <button type="button" onClick={check} disabled={checking}>
        {checking ? 'Checking…' : 'Retry'}
      </button>
      <button
        type="button"
        disabled={!canDeepgram}
        title={
          canDeepgram
            ? 'Switch STT provider to Deepgram (explicit, never automatic)'
            : 'No Deepgram key saved — add one in Settings → Deepgram'
        }
        onClick={() => {
          saveSttProvider('deepgram');
          setDown(null);
        }}
      >
        Use Deepgram
      </button>
      <span className="provider-down-ver">{APP_VERSION_LABEL}</span>
    </div>
  );
}

export default GatewayDownStrip;
