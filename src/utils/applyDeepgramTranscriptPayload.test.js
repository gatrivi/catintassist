import { applyDeepgramTranscriptPayload, definiteLangOf, multiLangOf } from './applyDeepgramTranscriptPayload';
import { createCaptionEngineState } from './captionEngine';
import { createReplayCtxRefs } from './fixtureReplay';

const payloadFor = (text, { turnOrder = null, final = false, start = 1, lang = null, words = [] } = {}) => ({
  type: 'Results',
  is_final: final,
  speech_final: final,
  start,
  duration: 2,
  provider_turn_order: turnOrder,
  channel: {
    ...(lang ? { detected_language: lang } : {}),
    alternatives: [{
      transcript: text,
      confidence: 0.9,
      words,
      ...(lang ? { languages: [lang] } : {}),
    }],
  },
});

const applyEvent = (payload, engineState = createCaptionEngineState(), rows = null) =>
  applyDeepgramTranscriptPayload({
    engineState,
    rows,
    payload,
    lane: 'multi',
    ctxMeta: {
      pair: { left: 'en', right: 'es' },
      langMode: 'auto',
      protectionsOn: false,
      now: Date.now(),
      channelKey: 'multi',
      ...createReplayCtxRefs(),
    },
  });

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

  test('definiteLangOf returns null when there is no evidence (sticky fallback)', () => {
    expect(definiteLangOf({ channel: { alternatives: [{ transcript: '...', words: [] }] } })).toBe(null);
    expect(definiteLangOf({ channel: { detected_language: 'es', alternatives: [{ transcript: '555', words: [] }] } })).toBe('es');
  });
});

describe('v4.243.1 AssemblyAI same-turn merge', () => {
  test('contained final is dropped; prefix is never lost', () => {
    const long = 'All ready for today? So we will go in the artery here, take the catheter up into the neck, and take some pictures there to determine what we should do next.';
    const first = applyEvent(payloadFor(long, { turnOrder: 7 }));
    expect(first.nextRows).toHaveLength(1);
    expect(first.nextRows[0].providerTurnOrder).toBe(7);

    const second = applyEvent(
      payloadFor('plan is we will go in through the artery here, take the catheter up into the neck, and take some pictures there to determine what we should do next.', { turnOrder: 7, final: true, start: 1.5 }),
      first.nextEngineState,
      first.nextRows,
    );
    expect(second.debug.turnMerged || second.debug.turnDuplicateDropped).toBe(true);
    expect(second.nextRows).toHaveLength(1);
    expect(second.nextRows[0].text).toContain('All ready for today?');
    expect(second.nextRows[0].isFinal).toBe(true);
  });

  test('identical resend keeps the original text and never duplicates', () => {
    const first = applyEvent(payloadFor('Exact same sentence here.', { turnOrder: 7, final: true }));
    const second = applyEvent(payloadFor('Exact same sentence here.', { turnOrder: 7, final: true, start: 1.5 }), first.nextEngineState, first.nextRows);
    expect(second.debug.turnDuplicateDropped).toBe(true);
    expect(second.nextRows).toHaveLength(1);
    expect(second.nextRows[0].text).toBe('Exact same sentence here.');
  });

  test('a different turn_order still opens a new bubble', () => {
    const first = applyEvent(payloadFor('First sentence here.', { turnOrder: 7, final: true }));
    const second = applyEvent(payloadFor('A new different sentence.', { turnOrder: 8, final: true }), first.nextEngineState, first.nextRows);
    expect(second.debug.turnRewrite).toBeUndefined();
    expect(second.nextRows).toHaveLength(2);
  });

  test('v4.246.0: a definite ES final corrects an EN-fallback draft (direction fix)', () => {
    const draft = applyEvent(payloadFor('no se', { turnOrder: 9 }));
    expect(draft.nextRows[0].lang).toBe('en');

    const fin = applyEvent(
      payloadFor('no sé tal vez será por', { turnOrder: 9, final: true, start: 1.5, lang: 'es' }),
      draft.nextEngineState,
      draft.nextRows,
    );
    const row = fin.nextRows[0];
    expect(row.lang).toBe('es');
    expect(row.isFinal).toBe(true);
    expect(row.esFinalized).toBe('no sé tal vez será por');
    expect(row.enFinalized).toBe('');
    expect(row.enInterim).toBe('');
  });

  test('v4.246.0: a shorter contained final seals the bubble without shrinking text', () => {
    const draft = applyEvent(payloadFor('Hola cómo está usted', { turnOrder: 11, lang: 'es' }));
    const fin = applyEvent(
      payloadFor('Hola cómo está', { turnOrder: 11, final: true, start: 1.5, lang: 'es' }),
      draft.nextEngineState,
      draft.nextRows,
    );
    const row = fin.nextRows[0];
    expect(row.isFinal).toBe(true);
    expect(row.text).toBe('Hola cómo está usted');
    expect(row.lang).toBe('es');
  });

  test('v4.246.0: a neutral digit chunk stays in the bubble lane even when tagged EN', () => {
    const draft = applyEvent(payloadFor('555', { turnOrder: 12, lang: 'es' }));
    expect(draft.nextRows[0].lang).toBe('es');
    const more = applyEvent(
      payloadFor('555 123 4567', { turnOrder: 12, final: true, start: 1.5, lang: 'en' }),
      draft.nextEngineState,
      draft.nextRows,
    );
    const row = more.nextRows[0];
    expect(row.lang).toBe('es');
    expect(row.esFinalized).toBe('555 123 4567');
    expect(row.enFinalized).toBe('');
  });
});
