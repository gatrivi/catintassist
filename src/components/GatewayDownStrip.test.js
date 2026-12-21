import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { GatewayDownStrip } from './GatewayDownStrip';
import { readSttProvider, saveSttProvider } from '../utils/sttProvider';
import { APP_VERSION } from '../constants/version';

jest.mock('../utils/deepgramRuntimeKey', () => ({
  hasConfiguredDeepgramKey: jest.fn(() => true),
}));

const { hasConfiguredDeepgramKey } = require('../utils/deepgramRuntimeKey');

describe('GatewayDownStrip (v4.245.0)', () => {
  beforeEach(() => {
    localStorage.clear();
    hasConfiguredDeepgramKey.mockReturnValue(true);
  });

  test('renders null while gateway is healthy', async () => {
    const probeImpl = jest.fn().mockResolvedValue({ ok: true });
    const { container } = render(<GatewayDownStrip providerDown={null} probeImpl={probeImpl} />);
    await waitFor(() => expect(probeImpl).toHaveBeenCalled());
    expect(container.querySelector('.gateway-down-strip')).toBeNull();
  });

  test('shows amber strip when gateway is down + Retry re-probes', async () => {
    const probeImpl = jest.fn().mockResolvedValue({ ok: false, error: 'timeout' });
    render(<GatewayDownStrip providerDown={null} probeImpl={probeImpl} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/assemblyai gateway offline/i);
    expect(alert).toHaveTextContent(/run\.ps1 --provider assemblyai/);
    expect(alert).toHaveTextContent(new RegExp(APP_VERSION.replace(/\./g, '\\.')));

    const before = probeImpl.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    await waitFor(() => expect(probeImpl.mock.calls.length).toBeGreaterThan(before));
  });

  test('Use Deepgram explicitly switches provider (never automatic)', async () => {
    const probeImpl = jest.fn().mockResolvedValue({ ok: false, error: 'timeout' });
    render(<GatewayDownStrip providerDown={null} probeImpl={probeImpl} />);
    await screen.findByRole('alert');
    expect(readSttProvider()).toBe('assemblyai');

    fireEvent.click(screen.getByRole('button', { name: /Use Deepgram/i }));
    expect(readSttProvider()).toBe('deepgram');
  });

  test('Use Deepgram disabled when no Deepgram key is saved', async () => {
    hasConfiguredDeepgramKey.mockReturnValue(false);
    const probeImpl = jest.fn().mockResolvedValue({ ok: false, error: 'timeout' });
    render(<GatewayDownStrip providerDown={null} probeImpl={probeImpl} />);
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: /Use Deepgram/i })).toBeDisabled();
  });

  test('hidden while ProviderDownBanner owns the outage', async () => {
    const probeImpl = jest.fn().mockResolvedValue({ ok: false, error: 'timeout' });
    const { container } = render(
      <GatewayDownStrip providerDown={{ provider: 'assemblyai', message: 'upstream down' }} probeImpl={probeImpl} />,
    );
    expect(container.querySelector('.gateway-down-strip')).toBeNull();
    expect(probeImpl).not.toHaveBeenCalled();
  });

  test('never shows for Deepgram provider', async () => {
    saveSttProvider('deepgram');
    const probeImpl = jest.fn().mockResolvedValue({ ok: false, error: 'timeout' });
    const { container } = render(<GatewayDownStrip providerDown={null} probeImpl={probeImpl} />);
    await waitFor(() => expect(container.querySelector('.gateway-down-strip')).toBeNull());
    expect(probeImpl).not.toHaveBeenCalled();
  });
});
