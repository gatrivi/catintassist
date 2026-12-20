import {
  getDeepgramKeySource,
  hasBundledDeepgramKey,
  hasConfiguredDeepgramKey,
  isRememberExpired,
} from './deepgramRuntimeKey';
export const getDeepgramBlockReason = () => {
  if (hasConfiguredDeepgramKey()) return null;
  try {
    if (localStorage.getItem('dg_cipher')) return 'vault_locked';
  } catch (_) {}
  if (isRememberExpired()) return 'remember_expired';
  if (!hasBundledDeepgramKey()) return 'bundled_missing';
  return 'no_key';
};

const PROMPTS = {
  no_key: {
    title: 'Deepgram key needed',
    body: 'Live transcription uses Deepgram. Paste your API key below (free tier at console.deepgram.com).',
    onConnect:
      'Connect could not start — no Deepgram key on this browser. Paste a key below, or ask your host to set REACT_APP_DEEPGRAM_API_KEY on Vercel and redeploy.',
  },
  bundled_missing: {
    title: 'Build key missing',
    body:
      'This install expects REACT_APP_DEEPGRAM_API_KEY at deploy time (Vercel → Environment Variables → Production → redeploy). Until then, paste your own key below.',
    onConnect:
      'Connect could not start — the production build has no bundled Deepgram key.',
  },
  vault_locked: {
    title: 'Old saved key detected',
    body: 'A password-protected Deepgram key is stored on this device and is not being used. In the key panel below, paste a new key or press "Remove saved key".',
    onConnect:
      'Transcription is blocked: no usable Deepgram key. Open the key panel below — paste a new key or remove the old saved one.',
  },
  remember_expired: {
    title: 'Session expired',
    body: 'Your remembered unlock expired. Paste your key again or enter your vault password.',
    onConnect:
      'You pressed Connect — your remembered Deepgram unlock expired.',
  },
  // v4.244.0: gateway is up, upstream STT provider is unreachable.
  provider_down: {
    title: 'STT provider unreachable',
    body:
      'Pick another STT source below (Deepgram, Groq, Local Whisper) or retry the current one. Your local gateway is fine — the upstream provider is not answering.',
    onConnect:
      'The upstream STT provider did not answer. Switch source below, then CONNECT again.',
  },
};

/** Banner copy for Settings → Deepgram when opened programmatically. */
export const getDeepgramSettingsPrompt = (reason, trigger = 'general') => {
  const block = reason || getDeepgramBlockReason();
  if (!block) {
    const source = getDeepgramKeySource();
    if (source === 'env' && hasBundledDeepgramKey()) {
      return {
        title: 'Key already configured',
        body: 'This build includes a Deepgram build key (REACT_APP_DEEPGRAM_API_KEY on Vercel). You should not need to paste one — try Connect again or check your network.',
        tone: 'info',
      };
    }
    return null;
  }
  const base = PROMPTS[block] || PROMPTS.no_key;
  const extra = trigger === 'connect' ? base.onConnect : null;
  return {
    title: base.title,
    body: [extra, base.body].filter(Boolean).join(' '),
    tone: 'warn',
  };
};

/**
 * Critical-call recovery: no usable key means STT cannot work. Take the
 * operator directly to the saved-key Unlock form instead of leaving a vague
 * failure after audio capture. Do not remove this without an equally direct,
 * tested recovery path.
 */
export const notifyDeepgramKeyNeeded = (trigger = 'connect') => {
  try {
    const reason = getDeepgramBlockReason() || 'no_key';
    window.dispatchEvent(
      new CustomEvent('cat_deepgram_key_needed', {
        detail: { reason, trigger },
      }),
    );
    window.dispatchEvent(
      new CustomEvent('cat_show_settings', {
        detail: { section: 'deepgram', reason, trigger },
      }),
    );
  } catch (_) {}
};

export const dispatchOpenDeepgramSettings = (trigger = 'general', reason = null) => {
  try {
    window.dispatchEvent(
      new CustomEvent('cat_show_settings', {
        detail: { section: 'deepgram', reason: reason || getDeepgramBlockReason(), trigger },
      }),
    );
  } catch (_) {}
};
