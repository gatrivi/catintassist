import {
  gatewayHealthUrl,
  probeGatewayHealth,
  checkSavedGateway,
} from './gatewayHealth';
import { saveSttProvider } from './sttProvider';

describe('gatewayHealth (v4.245.0)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('derives /health URL from ws and wss listen URLs', () => {
    expect(gatewayHealthUrl('ws://127.0.0.1:59211/v1/listen?language=multi')).toBe(
      'http://127.0.0.1:59211/health',
    );
    expect(gatewayHealthUrl('wss://example.test/v1/listen')).toBe('https://example.test/health');
    expect(gatewayHealthUrl('not a url')).toBeNull();
  });

  test('ok on 200 from our gateway', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, service: 'catint-stt-gateway' }),
    });
    const res = await probeGatewayHealth('ws://127.0.0.1:59211/v1/listen', { fetchImpl });
    expect(res.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:59211/health',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  test('down on network error or non-200', async () => {
    const errFetch = jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED'));
    const a = await probeGatewayHealth('ws://127.0.0.1:59211/v1/listen', { fetchImpl: errFetch });
    expect(a.ok).toBe(false);
    expect(a.error).toMatch(/ECONNREFUSED/);

    const badFetch = jest.fn().mockResolvedValue({ ok: false, status: 404 });
    const b = await probeGatewayHealth('ws://127.0.0.1:59211/v1/listen', { fetchImpl: badFetch });
    expect(b.ok).toBe(false);
    expect(b.status).toBe(404);
  });

  test('wrong service on port counts as down', async () => {
    const fetchImpl = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ service: 'something-else' }),
    });
    const res = await probeGatewayHealth('ws://127.0.0.1:59211/v1/listen', { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/wrong service/);
  });

  test('checkSavedGateway skips probe for deepgram', async () => {
    saveSttProvider('deepgram');
    const probeImpl = jest.fn();
    const res = await checkSavedGateway({ probeImpl });
    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(true);
    expect(probeImpl).not.toHaveBeenCalled();
  });

  test('checkSavedGateway probes default assemblyai gateway', async () => {
    const probeImpl = jest.fn().mockResolvedValue({ ok: false, error: 'timeout' });
    const res = await checkSavedGateway({ probeImpl });
    expect(res.ok).toBe(false);
    expect(res.provider).toBe('assemblyai');
    expect(res.base).toContain('127.0.0.1:59211');
    expect(probeImpl).toHaveBeenCalledTimes(1);
  });
});
