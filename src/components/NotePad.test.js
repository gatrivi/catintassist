import React from 'react';
import { render, screen, act } from '@testing-library/react';
import { fireEvent } from '@testing-library/react';
import { NotePad } from './NotePad';

jest.mock('../contexts/SessionContext', () => ({ safeSet: jest.fn() }));
jest.mock('../hooks/useTTS', () => ({
  useTTS: () => ({ playTTS: jest.fn(), stopTTS: jest.fn(), isPlaying: false }),
}));
jest.mock('./ConfirmDialog', () => ({ ConfirmDialog: () => null }));

const settle = async (ms = 90) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

describe('NotePad auto-focus + expand (v4.235.2)', () => {
  test('mount focuses session notes; returning to the app window refocuses it when nothing else is active', async () => {
    render(<NotePad />);
    await settle();
    const ta = document.getElementById('quick-notes-textarea');
    expect(document.activeElement).toBe(ta);
    ta.blur();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await settle();
    expect(document.activeElement).toBe(ta);
  });

  test('never steals focus from another field you are typing in', async () => {
    render(<NotePad />);
    await settle();
    const other = document.createElement('input');
    document.body.appendChild(other);
    other.focus();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await settle();
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  test('expand toggle renders + calls back; hides/shows restore label', () => {
    const onToggle = jest.fn();
    const { rerender } = render(<NotePad expanded={false} onToggleExpand={onToggle} />);
    fireEvent.click(screen.getByLabelText('Expand session notes'));
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(<NotePad expanded onToggleExpand={onToggle} />);
    expect(screen.getByLabelText('Restore sound greetings')).toBeInTheDocument();
  });
});
