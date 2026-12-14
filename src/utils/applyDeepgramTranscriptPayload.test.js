import { multiLangOf } from './applyDeepgramTranscriptPayload';

describe('multiLangOf fallback (v4.240.0)', () => {
  test('uses text evidence when provider omits word languages', () => {
    const es = { channel: { alternatives: [{ transcript: 'Buenos días, ¿cómo está usted?', words: [] }] } };
    expect(multiLangOf(es, 'en')).toBe('es');
    const en = { channel: { alternatives: [{ transcript: 'Thank you for your help today', words: [] }] } };
    expect(multiLangOf(en, 'es')).toBe('en');
  });

  test('keeps provider language and original fallback when no text evidence', () => {
    const provided = { channel: { detected_language: 'es', alternatives: [{ transcript: '555 123 4567', words: [] }] } };
    expect(multiLangOf(provided, 'en')).toBe('es');
    expect(multiLangOf({ channel: { alternatives: [{ transcript: '...', words: [] }] } }, 'en')).toBe('en');
  });
});
