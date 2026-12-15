const KEY = 'CATINT_CALLER_MONITOR';
const DEFAULT_VOLUME = 0.2;

export const DEFAULT_MONITOR_PROFILE = { enabled: true, volume: DEFAULT_VOLUME, sinkId: '' };

export function readCallerMonitorProfile() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_MONITOR_PROFILE };
    if (raw === '1') return { ...DEFAULT_MONITOR_PROFILE, enabled: true };
    if (raw === '0') return { ...DEFAULT_MONITOR_PROFILE, enabled: false };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_MONITOR_PROFILE };
    const volume = Number(parsed.volume);
    return {
      enabled: parsed.enabled !== false,
      volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : DEFAULT_VOLUME,
      sinkId: typeof parsed.sinkId === 'string' ? parsed.sinkId : '',
    };
  } catch {
    return { ...DEFAULT_MONITOR_PROFILE };
  }
}

export function readCallerMonitor() {
  return readCallerMonitorProfile().enabled;
}

export function writeCallerMonitor(on, patch = {}) {
  const prev = readCallerMonitorProfile();
  const next = {
    enabled: on === undefined ? prev.enabled : !!on,
    volume: patch.volume === undefined ? prev.volume : Math.min(1, Math.max(0, Number(patch.volume) || 0)),
    sinkId: patch.sinkId === undefined ? prev.sinkId : String(patch.sinkId || ''),
  };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch (_) {}
  return next;
}
