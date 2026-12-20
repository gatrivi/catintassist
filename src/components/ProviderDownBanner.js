import React from 'react';
import { APP_VERSION_LABEL } from '../constants/version';

/**
 * v4.244.0 — honest provider-outage bar over the transcript.
 * Shown when the local gateway is UP but the upstream STT provider
 * (AssemblyAI/Groq) could not be reached. One-tap Retry + Switch provider;
 * never silently switches providers or bills another service.
 */

const LABELS = {
  deepgram: 'Deepgram',
  local: 'Local Whisper',
  groq: 'Groq',
  assemblyai: 'AssemblyAI',
};

export function ProviderDownBanner({ providerDown, onRetry, onSwitch }) {
  if (!providerDown) return null;
  const label = LABELS[providerDown.provider] || providerDown.provider || 'STT';
  const message = String(providerDown.message || `${label} unreachable upstream`);
  const prefix = message.toLowerCase().includes(label.toLowerCase()) ? '' : `${label}: `;

  const handleSwitch = () => {
    if (onSwitch) {
      onSwitch();
      return;
    }
    try {
      window.dispatchEvent(
        new CustomEvent('cat_show_settings', {
          detail: { section: 'deepgram', reason: 'provider_down', trigger: 'banner' },
        }),
      );
    } catch (_) {}
  };

  return (
    <div className="provider-down-banner" role="alert" data-provider={providerDown.provider || 'stt'}>
      <span className="provider-down-text">
        ⚠ {prefix}
        {message}
      </span>
      <button type="button" onClick={onRetry}>
        Retry
      </button>
      <button type="button" onClick={handleSwitch}>
        Switch provider
      </button>
      <span className="provider-down-ver">{APP_VERSION_LABEL}</span>
    </div>
  );
}

export default ProviderDownBanner;
