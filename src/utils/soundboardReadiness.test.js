import { SOUND_FAILED, SOUND_NO_FILE, SOUND_NO_OUTPUT, SOUND_READY, SOUND_UNTESTED, readinessForSlot } from './soundboardReadiness';

describe('soundboardReadiness', () => {
  test('no file wins; output; failed; ready; untested', () => {
    expect(readinessForSlot({ has: false }).state).toBe(SOUND_NO_FILE);
    expect(readinessForSlot({ has: true, outputReady: false }).state).toBe(SOUND_NO_OUTPUT);
    expect(readinessForSlot({ has: true, result: { status: 'failed', reason: 'SILENT', fix: 'output' } })).toMatchObject({ state: SOUND_FAILED, fix: 'output', reason: 'SILENT' });
    expect(readinessForSlot({ has: true, result: { status: 'sent' } }).state).toBe(SOUND_READY);
    expect(readinessForSlot({ has: true }).state).toBe(SOUND_UNTESTED);
  });
});
