import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { ProviderDownBanner } from './ProviderDownBanner';

describe('ProviderDownBanner (v4.244.0)', () => {
  test('renders null when provider is fine', () => {
    const { container } = render(<ProviderDownBanner providerDown={null} onRetry={jest.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  test('shows real upstream error + Retry + Switch provider (no auto switch)', () => {
    const onRetry = jest.fn();
    render(
      <ProviderDownBanner
        providerDown={{
          provider: 'assemblyai',
          message: 'AssemblyAI unreachable (upstream): [Errno 11001] getaddrinfo failed',
        }}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/getaddrinfo failed/);
    expect(screen.getByRole('alert')).toHaveTextContent(/AssemblyAI/);

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    const events = [];
    const listener = (e) => events.push(e.detail);
    window.addEventListener('cat_show_settings', listener);
    fireEvent.click(screen.getByRole('button', { name: /Switch provider/i }));
    window.removeEventListener('cat_show_settings', listener);
    expect(events).toEqual([{ section: 'deepgram', reason: 'provider_down', trigger: 'banner' }]);
  });

  test('prefixes provider label when message does not name it', () => {
    render(
      <ProviderDownBanner
        providerDown={{ provider: 'groq', message: 'HTTP 503 service unavailable' }}
        onRetry={jest.fn()}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/Groq: HTTP 503/);
  });
});
