/**
 * v4.131.0 on-call greetings pill — what fires, hear-it opt-in, stop now.
 * All media/payment-adjacent APIs are mocked (same pattern as GreetingsPanel.test.js).
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ACTIONS } from './GreetingsPanel';
import { ON_CALL_SLOTS, OnCallSoundboardStrip, SB_COLLAPSED_KEY, galleryScanKeys, GALLERY_THUMB_KEYS } from './OnCallSoundboardStrip';
import { useAudioSettings } from '../contexts/AudioSettingsContext';
import { loadFile } from '../utils/storage';
import { readCallerMonitor } from '../utils/callerMonitor';
import { getWorkSlot, writeSlotOverride, SLOT_OVERRIDE_KEY } from '../utils/workTime';
import { GALLERY_PICKS_KEY, MAX_GALLERY, writeGalleryPicks } from '../utils/oncallGallery';

jest.mock('../contexts/AudioSettingsContext', () => ({ useAudioSettings: jest.fn() }));
jest.mock('../utils/storage');
jest.mock('../utils/audioRoute', () => ({
  bindAudioToSink: jest.fn().mockResolvedValue(true),
  primePlaybackElements: jest.fn(),
  rampVolume: jest.fn(),
}));
// v4.131.1: the slot is now computed in US Central by the shared helper, so
// tests pin the helper's answer instead of standing in for the machine clock.
jest.mock('../utils/workTime', () => {
  const actual = jest.requireActual('../utils/workTime');
  return { ...actual, getWorkSlot: jest.fn(actual.getWorkSlot) };
});

const realGetWorkSlot = jest.requireActual('../utils/workTime').getWorkSlot;
/** Pin the Central slot; restores the real clock rule afterwards. */
const withSlot = (slot) => {
  getWorkSlot.mockReturnValue(slot);
  return () => getWorkSlot.mockImplementation(realGetWorkSlot);
};

// CRA's jest config resets mocks before every test, which also drops the
// factory's default implementation — re-arm the real Central rule each time.
beforeEach(() => getWorkSlot.mockImplementation(realGetWorkSlot));

const CALL_OK_SINK = 'voicemeeter-in-1';
const clip = () => new Blob(['greeting'], { type: 'audio/webm' });

let settings;
let mediaPlay;
let mediaPause;

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  // jsdom has no object-URL support and no real media pipeline.
  URL.createObjectURL = jest.fn(() => 'blob:oncall-clip');
  URL.revokeObjectURL = jest.fn();
  mediaPlay = jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  mediaPause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  settings = {
    selectedSinkId: CALL_OK_SINK,
    selectedMicId: '',
    localVolume: 0.7,
    sinkVolume: 0.9,
    playClipToSink: jest.fn().mockResolvedValue({ ok: true }),
    stopClipToSink: jest.fn(),
  };
  useAudioSettings.mockReturnValue(settings);
});

afterEach(() => {
  jest.restoreAllMocks();
  delete window.__CAT_AUDIO_VOL;
});

/** Proves the caller route: health score + CALL OK for the slot family. */
const allowCallerFire = (clipKey) => {
  localStorage.setItem('catint_audio_health', JSON.stringify({ [clipKey]: 0.9 }));
  localStorage.setItem('catint_manual_call_ok_v1', JSON.stringify({
    [`greeting_en|${CALL_OK_SINK}|`]: { at: 1, clipKey, sinkId: CALL_OK_SINK, micId: '' },
  }));
};

const openers = () => screen.findAllByRole('button', { name: /Opener/ });
const expand = () => fireEvent.click(screen.getByRole('button', { name: /Greetings/ }));

/**
 * v4.171.0: the scan reads every greeting, not just the picked ones, so the
 * picker can mark recorded vs unrecorded before you add anything.
 */
const TOTAL_LOADS = galleryScanKeys().length + GALLERY_THUMB_KEYS().length;

/** Render and let the async clip scan settle inside act — otherwise its state
    updates land after the test and React logs act() noise. */
const renderStrip = async (props = {}) => {
  const view = render(<OnCallSoundboardStrip {...props} />);
  await waitFor(() => expect(loadFile).toHaveBeenCalledTimes(TOTAL_LOADS));
  await act(async () => { await Promise.resolve(); });
  return view;
};

describe('collapsed pill names the live time-of-day slot', () => {
  test.each([['morning', 'Morning'], ['afternoon', 'Afternoon'], ['evening', 'Evening']])(
    'in the %s slot the pill reads Greetings · %s',
    async (slot, label) => {
      const restore = withSlot(slot);
      try {
        await renderStrip();
        expect(screen.getByRole('button', { name: new RegExp(`Greetings · ${label}`) })).toBeInTheDocument();
      } finally {
        restore();
      }
    }
  );

  test('a greeting with no recording at all is called out while collapsed', async () => {
    loadFile.mockImplementation(async () => null);
    const restore = withSlot('morning');
    try {
      await renderStrip();
      expect(await screen.findByText('EN ✗')).toBeInTheDocument();
      expect(screen.getByText('ES ✗')).toBeInTheDocument();
    } finally {
      restore();
    }
  });
});

describe('Hear control is reachable while collapsed (quiet ON by default)', () => {
  test('starts ON at 20%, persists volume/output, no duplicate Monitor checkbox', async () => {
    settings.outputDevices = [{ deviceId: 'headphones', label: 'Headphones' }];
    await renderStrip();
    const hear = screen.getByRole('button', { name: /Hear/ });

    expect(hear).toHaveAttribute('aria-pressed', 'true');
    expect(hear.textContent).toContain('20%');
    expect(readCallerMonitor()).toBe(true);
    expect(localStorage.getItem('CATINT_CALLER_MONITOR')).toBeNull();

    expand();
    fireEvent.change(screen.getByLabelText('Monitor volume'), { target: { value: '0.4' } });
    fireEvent.change(screen.getByLabelText('Monitor output'), { target: { value: 'headphones' } });
    expect(readCallerMonitor()).toBe(true);
    expect(JSON.parse(localStorage.getItem('CATINT_CALLER_MONITOR'))).toMatchObject({ enabled: true, volume: 0.4, sinkId: 'headphones' });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  test('warns and does not monitor when monitor output equals caller output', async () => {
    settings.selectedSinkId = 'cable-in-1';
    settings.outputDevices = [{ deviceId: 'cable-in-1', label: 'Caller output' }];
    loadFile.mockImplementation(async (key) => (key === 'intake' ? clip() : null));
    const view = await renderStrip();
    expand();
    fireEvent.change(screen.getByLabelText('Monitor output'), { target: { value: 'cable-in-1' } });
    expect(screen.getByText(/Same as caller output/)).toBeInTheDocument();

    const tile = [...view.container.querySelectorAll('.on-call-sb-tile')].find((t) => !t.classList.contains('on-call-sb-pick-btn') && !t.classList.contains('is-missing'));
    await act(async () => { fireEvent.click(tile); });
    expect(settings.playClipToSink).toHaveBeenCalled();
  });
});

describe('manual slot picker (v4.131.1 — the pick beats the clock)', () => {
  const pick = (short) => screen.getByRole('button', { name: short });
  const pill = (label) => screen.getByRole('button', { name: new RegExp(`Greetings · ${label}`) });
  const auto = () => screen.getByRole('button', { name: 'A' });

  test('a saved pick survives a reload (slot state seeds from getWorkSlot)', async () => {
    // No slot mock here: getWorkSlot reads the real override, which is the
    // point — the stored pick must beat whatever today's clock says.
    writeSlotOverride('evening');
    await renderStrip();
    expect(pill('Evening')).toBeInTheDocument();
    expect(pick('Eve')).toHaveAttribute('aria-pressed', 'true');
    expect(auto()).toHaveAttribute('aria-pressed', 'false');
  });

  test('the A button carries the old clock readout and the buttons share one group', async () => {
    const restore = withSlot('morning');
    try {
      await renderStrip();
      expect(auto().getAttribute('title')).toMatch(
        /Automatic - follows the work clock \(\w+ now, .+ America\/Chicago\)/
      );
      // The standalone `.on-call-sb-clock` span is gone — its info lives in A.
      expect(document.querySelector('.on-call-sb-clock')).toBeNull();
      const group = document.querySelector('[data-guide="on-call-slot-pick"]');
      expect(group).not.toBeNull();
      ['AM', 'PM', 'Eve', 'A'].forEach((short) => {
        expect(pick(short)).toHaveClass('on-call-sb-pick');
      });
      expect(pick('AM').getAttribute('title')).toBe('Play the Morning recording');
      expect(pick('PM').getAttribute('title')).toBe('Play the Afternoon recording');
      expect(pick('Eve').getAttribute('title')).toBe('Play the Evening recording');
    } finally {
      restore();
    }
  });

  test('clicking PM switches the pill and the EN tile to the afternoon clip', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_en_afternoon' ? blob : null));
    allowCallerFire('greeting_en_afternoon');

    const restore = withSlot('morning');
    try {
      await renderStrip();
      expect(pill('Morning')).toBeInTheDocument();

      fireEvent.click(pick('PM'));

      // Same click: pill label, button state and the persisted pick all move.
      expect(pill('Afternoon')).toBeInTheDocument();
      expect(pick('PM')).toHaveAttribute('aria-pressed', 'true');
      expect(pick('AM')).toHaveAttribute('aria-pressed', 'false');
      expect(localStorage.getItem(SLOT_OVERRIDE_KEY)).toBe('afternoon');

      // The slot change re-scans the clips — settle that inside act() first.
      await waitFor(() => expect(loadFile).toHaveBeenCalledTimes(TOTAL_LOADS * 2));
      await act(async () => { await Promise.resolve(); });

      expand();
      fireEvent.click((await openers())[0]);

      await waitFor(() => expect(settings.playClipToSink).toHaveBeenCalledWith(
        blob,
        settings.sinkVolume,
        expect.objectContaining({ clipKey: 'greeting_en_afternoon' }),
      ));
    } finally {
      restore();
    }
  });

  test('clicking A clears the pick and returns to the clock slot', async () => {
    writeSlotOverride('evening');
    const restore = withSlot('morning');
    try {
      await renderStrip();
      expect(pill('Morning')).toBeInTheDocument(); // mocked clock wins on mount

      fireEvent.click(pick('Eve'));
      expect(pill('Evening')).toBeInTheDocument();
      expect(localStorage.getItem(SLOT_OVERRIDE_KEY)).toBe('evening');

      fireEvent.click(auto());

      expect(localStorage.getItem(SLOT_OVERRIDE_KEY)).toBeNull();
      expect(pill('Morning')).toBeInTheDocument(); // back on the mocked auto slot
      expect(auto()).toHaveAttribute('aria-pressed', 'true');
      expect(pick('Eve')).toHaveAttribute('aria-pressed', 'false');

      // both picks re-scanned the clips — drain those state updates
      await waitFor(() => expect(loadFile).toHaveBeenCalledTimes(TOTAL_LOADS * 3));
      await act(async () => { await Promise.resolve(); });
    } finally {
      restore();
    }
  });
});

describe('fallback recording', () => {
  test('evening with only a Morning clip cues the fallback and fires the morning key', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_en_morning' ? blob : null));
    allowCallerFire('greeting_en_morning');

    const restore = withSlot('evening');
    try {
      await renderStrip();

      const cue = await screen.findByText(/using Morning/);
      expect(cue).toHaveAttribute('title', expect.stringContaining('No Evening recording'));

      expand();
      fireEvent.click((await openers())[0]);

      await waitFor(() => expect(settings.playClipToSink).toHaveBeenCalledWith(
        blob,
        settings.sinkVolume,
        expect.objectContaining({ clipKey: 'greeting_en_morning' }),
      ));
    } finally {
      restore();
    }
  });
});

describe('Stop while collapsed', () => {
  test('a playing clip exposes Stop in the pill and clicking it kills playback', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_en_morning' ? blob : null));

    const restore = withSlot('morning');
    try {
      await renderStrip({ micTestMode: true });

      expand();
      fireEvent.click((await openers())[0]);
      await waitFor(() => expect(mediaPlay).toHaveBeenCalled());
      // LIVE status lives in the toggle button, so it is on screen either state.
      expect(screen.getByRole('status')).toBeInTheDocument();

      // back to the pill: Stop must still be there
      expand();
      const stop = screen.getByRole('button', { name: /Stop/ });
      settings.stopClipToSink.mockClear();
      mediaPause.mockClear();

      fireEvent.click(stop);

      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
      expect(settings.stopClipToSink).toHaveBeenCalled();
      expect(mediaPause).toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});

/* v4.171.0 — the gallery is yours: pick what sits on the strip. */
describe('gallery picker (v4.171.0)', () => {
  /** The ⚙ tile only exists in the expanded row — expand only if needed. */
  const openGallery = () => {
    if (!screen.queryByRole('button', { name: '⚙' })) expand();
  };
  const openPicker = () => {
    openGallery();
    fireEvent.click(screen.getByRole('button', { name: '⚙' }));
  };
  const chip = (name) => screen.getByRole('button', { name: new RegExp(name) });
  const tileNamed = (name) => screen.getByText(name);

  test('a greeting the old hardcoded seven could never show can be added', async () => {
    // hold_policy exists in ACTIONS but was unreachable from the strip.
    expect(ON_CALL_SLOTS.some((s) => s.actionId === 'hold_policy')).toBe(false);
    loadFile.mockImplementation(async (key) => (key === 'hold_policy' ? clip() : null));

    const restore = withSlot('morning');
    try {
      await renderStrip();
      openGallery();
      expect(screen.queryByText('Hold Policy')).not.toBeInTheDocument();

      openPicker();
      // The picker is the whole point: more to choose from than the old seven.
      expect(ACTIONS.length).toBeGreaterThan(ON_CALL_SLOTS.length);
      fireEvent.click(chip('Hold Policy'));
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));

      expect(tileNamed('Hold Policy')).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('a recorded greeting is marked as such in the picker, an unrecorded one is not', async () => {
    loadFile.mockImplementation(async (key) => (key === 'voicemail' ? clip() : null));
    const restore = withSlot('morning');
    try {
      await renderStrip();
      openPicker();

      expect(chip('Voicemail')).not.toHaveClass('is-unrecorded');
      expect(chip('Operator')).toHaveClass('is-unrecorded');
    } finally {
      restore();
    }
  });

  test('the pick is persisted and comes back after a reload', async () => {
    loadFile.mockImplementation(async () => null);
    const restore = withSlot('morning');
    try {
      const first = await renderStrip();
      openPicker();
      fireEvent.click(chip('Voicemail'));
      expect(JSON.parse(localStorage.getItem(GALLERY_PICKS_KEY))).toContain('voicemail');

      first.unmount();
      loadFile.mockClear(); // the reload gets its own scan
      await renderStrip();
      openGallery();
      expect(tileNamed('Voicemail')).toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('dropping a greeting takes its tile off the strip', async () => {
    loadFile.mockImplementation(async () => null);
    const restore = withSlot('morning');
    try {
      writeGalleryPicks(['greeting_en', 'voicemail']);
      await renderStrip();
      openGallery();
      expect(tileNamed('Voicemail')).toBeInTheDocument();

      openPicker();
      fireEvent.click(chip('Voicemail'));
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));

      expect(screen.queryByText('Voicemail')).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('the row is capped at 8 and the ninth tap explains itself', async () => {
    loadFile.mockImplementation(async () => null);
    const restore = withSlot('morning');
    try {
      writeGalleryPicks(ACTIONS.slice(0, MAX_GALLERY).map((a) => a.id));
      await renderStrip();
      openPicker();

      expect(screen.getByText(`${MAX_GALLERY}/${MAX_GALLERY} on the strip`)).toBeInTheDocument();
      fireEvent.click(chip('Operator'));

      expect(await screen.findByText(new RegExp(`Max ${MAX_GALLERY} greetings`))).toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem(GALLERY_PICKS_KEY))).toHaveLength(MAX_GALLERY);
    } finally {
      restore();
    }
  });
});

describe('nothing on the strip is ever a dead button (v4.171.0)', () => {
  test('a tile with no recording says which slot is empty instead of doing nothing', async () => {
    loadFile.mockImplementation(async () => null);
    const restore = withSlot('afternoon');
    try {
      await renderStrip();
      expand();

      const tile = (await openers())[0];
      // aria-disabled, not disabled: the tap still reaches the explanation.
      expect(tile).toHaveAttribute('aria-disabled', 'true');
      expect(tile).not.toBeDisabled();

      fireEvent.click(tile);
      expect(await screen.findByText(/No Opener – Client recording for the Afternoon slot/)).toBeInTheDocument();
      expect(settings.playClipToSink).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  test('ES greeting recorded without CALL OK or health score fires directly without untested warnings', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_es_morning' ? blob : null));

    const restore = withSlot('morning');
    try {
      await renderStrip();
      expand();
      fireEvent.click((await openers())[1]);

      await waitFor(() => expect(settings.playClipToSink).toHaveBeenCalledWith(
        blob,
        settings.sinkVolume,
        expect.objectContaining({ clipKey: 'greeting_es_morning' }),
      ));
      expect(screen.queryByText(/is not verified for this route/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/Untested clip/i)).not.toBeInTheDocument();
    } finally {
      restore();
    }
  });

  test('no caller output named in the chip, never a silent no-op', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_en_morning' ? blob : null));
    // CALL OK is fine for THIS route — the missing sink is the only problem, so
    // the proof has to be fingerprinted against the empty sink too.
    localStorage.setItem('catint_audio_health', JSON.stringify({ greeting_en_morning: 0.9 }));
    localStorage.setItem('catint_manual_call_ok_v1', JSON.stringify({
      'greeting_en||': { at: 1, clipKey: 'greeting_en_morning', sinkId: '', micId: '' },
    }));
    settings.selectedSinkId = '';

    const restore = withSlot('morning');
    try {
      await renderStrip();
      expand();
      fireEvent.click((await openers())[0]);

      expect(await screen.findByText(/no caller output picked/)).toBeInTheDocument();
      expect(settings.playClipToSink).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  test('a clip recorded anywhere re-scans the strip that fires it', async () => {
    const blob = clip();
    loadFile.mockImplementation(async () => null);
    const restore = withSlot('morning');
    try {
      await renderStrip();
      const before = loadFile.mock.calls.length;

      // Storage fires this on every save/delete; a fresh greeting must show up
      // without a reload, mid-call included.
      loadFile.mockImplementation(async (key) => (key === 'greeting_en_morning' ? blob : null));
      act(() => { window.dispatchEvent(new Event('catint_soundboard_changed')); });
      await waitFor(() => expect(loadFile.mock.calls.length).toBeGreaterThan(before));
      await act(async () => { await Promise.resolve(); });

      expand();
      expect((await openers())[0]).not.toHaveAttribute('aria-disabled', 'true');
    } finally {
      restore();
    }
  });
});

describe('v4.189.0 opener readiness chips', () => {
  test('partial EN + partial ES are shown at a glance without CALL OK lockouts', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (
      ['greeting_en_morning', 'greeting_en_afternoon', 'greeting_es_morning'].includes(key) ? blob : null
    ));
    await renderStrip();
    expect(await screen.findByText('EN 2/3')).toHaveClass('is-partial');
    expect(screen.getByText('ES 1/3')).toHaveClass('is-partial');
    expect(screen.queryByText('ES 🔒')).not.toBeInTheDocument();
  });

  test('off-call tap opens the editor on the first missing slot', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_es_morning' ? blob : null));
    const onOpenGreetingEditor = jest.fn();
    await renderStrip({ onOpenGreetingEditor });
    fireEvent.click(await screen.findByText('ES 1/3'));
    expect(onOpenGreetingEditor).toHaveBeenCalledWith('greeting_es_afternoon');
  });

  test('mid-call tap explains instead of navigating', async () => {
    loadFile.mockImplementation(async () => null);
    await renderStrip({ onOpenGreetingEditor: null });
    fireEvent.click(await screen.findByText('EN ✗'));
    expect(screen.getByText(/EN opener: nothing recorded.*fix off-call/)).toBeInTheDocument();
  });
});

describe('v4.190.0 a greeting press is never silent', () => {
  const fireEnOpener = async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_en_morning' ? blob : null));
    allowCallerFire('greeting_en_morning');
    getWorkSlot.mockReturnValue('morning');
    await renderStrip();
    expand();
    fireEvent.click((await openers())[0]);
  };

  test('sound measured on the output → SENT ✓', async () => {
    settings.playClipToSink.mockImplementation(async (b, v, opts) => {
      opts.onLevel(0.1);
      return { ok: true };
    });
    await fireEnOpener();
    expect(await screen.findByText(/SENT ✓/)).toHaveClass('is-sent');
  });

  test('meter stays flat past 1.5 s → red SILENT, stays up', async () => {
    let now = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    settings.playClipToSink.mockImplementation(async (b, v, opts) => {
      opts.onLevel(0);
      now = 2000;
      opts.onLevel(0);
      return { ok: true };
    });
    await fireEnOpener();
    expect(await screen.findByText(/NOT SENT · SILENT/)).toHaveClass('is-failed');
  });

  test('playback throws → red reason in plain words, not console-only', async () => {
    const err = new Error('play() failed');
    err.name = 'NotAllowedError';
    settings.playClipToSink.mockRejectedValue(err);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await fireEnOpener();
    const chip = await screen.findByText(/NOT SENT · browser blocked audio/);
    fireEvent.click(chip);
    expect(screen.queryByText(/NOT SENT/)).not.toBeInTheDocument();
  });
});

describe('v4.228.0 collapsed 1-tap quick fire, hotkeys, and remembered expand', () => {
  test('collapsed pill fires EN opener in 1 click without expanding', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_en_morning' ? blob : null));
    getWorkSlot.mockReturnValue('morning');
    await renderStrip();

    const quickEn = screen.getByRole('button', { name: /▶ EN/ });
    expect(quickEn).toHaveAttribute('title', expect.stringContaining('Alt+1'));
    fireEvent.click(quickEn);

    await waitFor(() => expect(settings.playClipToSink).toHaveBeenCalledWith(
      blob,
      settings.sinkVolume,
      expect.objectContaining({ clipKey: 'greeting_en_morning' }),
    ));
  });

  test('Alt+1..8 fires strip slot and Escape stops playback', async () => {
    const blob = clip();
    loadFile.mockImplementation(async (key) => (key === 'greeting_es_morning' ? blob : null));
    getWorkSlot.mockReturnValue('morning');
    await renderStrip({ micTestMode: true });

    fireEvent.keyDown(window, { key: '2', altKey: true });
    await waitFor(() => expect(mediaPlay).toHaveBeenCalled());
    expect(screen.getByRole('status')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(mediaPause).toHaveBeenCalled();
  });

  test('expanded/collapsed preference persists across mounts', async () => {
    loadFile.mockImplementation(async () => null);
    const first = await renderStrip();
    expect(screen.queryByRole('button', { name: '⚙' })).not.toBeInTheDocument();

    expand();
    expect(localStorage.getItem(SB_COLLAPSED_KEY)).toBe('0');
    expect(screen.getByRole('button', { name: '⚙' })).toBeInTheDocument();

    first.unmount();
    loadFile.mockClear();
    await renderStrip();
    expect(screen.getByRole('button', { name: '⚙' })).toBeInTheDocument();
  });
});

describe('v4.238.0 readiness, problems filter, fixes, output test', () => {
  test('NO FILE slots are marked; Problems only hides ready/untested; Record opens Editor', async () => {
    const onOpenGreetingEditor = jest.fn();
    const recorded = clip();
    loadFile.mockImplementation(async (key) => (key === 'intake' ? recorded : null));
    const view = await renderStrip({ onOpenGreetingEditor });
    expand();

    expect(view.container.querySelectorAll('.on-call-sb-readiness.is-no-file').length).toBeGreaterThan(0);
    const problemCount = Number(screen.getByRole('button', { name: /Problems \d+/ }).textContent.replace(/\D+/g, '')) || 0;
    expect(problemCount).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Problems \d+/ }));
    expect(view.container.querySelectorAll('.on-call-sb-readiness.is-untested').length).toBe(0);
    expect(view.container.querySelectorAll('.on-call-sb-readiness.is-no-file').length).toBeGreaterThan(0);
    // v4.242.0: status dot never replaces the greeting name.
    const named = [...view.container.querySelectorAll('.on-call-sb-tile')].find((t) => t.classList.contains('is-missing'));
    expect(named.querySelector('.on-call-sb-tile-label')?.textContent?.trim().length).toBeGreaterThan(0);

    const noFileTile = view.container.querySelector('.on-call-sb-tile.is-missing');
    fireEvent.click(noFileTile);
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(onOpenGreetingEditor).toHaveBeenCalled();
  });

  test('NO OUTPUT shows output picker + fix; selecting output enables retry', async () => {
    const recorded = clip();
    const changeSinkId = jest.fn();
    loadFile.mockImplementation(async (key) => (key === 'greeting_en_morning' ? recorded : null));
    getWorkSlot.mockReturnValue('morning');
    settings.selectedSinkId = '';
    settings.outputDevices = [{ deviceId: 'cable-in-1', label: 'VB out (CABLE Input)' }];
    settings.changeSinkId = changeSinkId;
    const view = await renderStrip();
    expand();

    const enTile = [...view.container.querySelectorAll('.on-call-sb-tile')].find((t) =>
      !t.classList.contains('on-call-sb-pick-btn') && !t.classList.contains('is-missing'));
    fireEvent.click(enTile);
    expect(screen.getAllByText(/NOT SENT.*no caller output picked.*pick VB out/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Pick caller output')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Pick caller output'), { target: { value: 'cable-in-1' } });
    expect(changeSinkId).toHaveBeenCalledWith('cable-in-1');
  });

  test('Test output reports HEARD honestly', async () => {
    global.fetch = jest.fn().mockResolvedValue({ blob: async () => new Blob(['tone'], { type: 'audio/wav' }) });
    settings.playClipToSink.mockImplementation(async (_b, _v, opts) => { opts.onLevel(0.1); return { ok: true }; });
    await renderStrip();
    expand();
    fireEvent.click(screen.getByRole('button', { name: 'Test output' }));
    expect(await screen.findByText('HEARD ✓')).toBeInTheDocument();
  });

  test('Test output SILENT + UNMEASURED are never fake green', async () => {
    global.fetch = jest.fn().mockResolvedValue({ blob: async () => new Blob(['tone'], { type: 'audio/wav' }) });
    await renderStrip();
    expand();

    settings.playClipToSink.mockImplementation(async (_b, _v, opts) => { opts.onLevel(0); return { ok: true }; });
    fireEvent.click(screen.getByRole('button', { name: 'Test output' }));
    expect(await screen.findByText('SILENT ✗')).toBeInTheDocument();

    settings.playClipToSink.mockImplementation(async () => ({ ok: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Test output' }));
    expect(await screen.findByText('UNMEASURED')).toBeInTheDocument();
    expect(screen.queryByText('HEARD ✓')).not.toBeInTheDocument();
  });
});
