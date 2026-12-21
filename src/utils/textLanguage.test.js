import { guessEnEs, correctSourceLang } from './textLanguage';

const PAIR = { left: 'en', right: 'es' };

describe('guessEnEs (v4.175.0)', () => {
  test('English lines from the 2026-10-15 call read as English', () => {
    expect(guessEnEs("I'm going to enter today's appointment.")).toBe('en');
    expect(guessEnEs('We do have an office in Belvedere. On the 2nd Floor in the Midland State')).toBe('en');
    expect(guessEnEs('And you could go there and use the computer there')).toBe('en');
    expect(guessEnEs('You select add activity.')).toBe(null); // 1 hit only: keep label
  });

  test('Spanish reads as Spanish', () => {
    expect(guessEnEs('Te voy a enseñar cómo hacerlo.')).toBe('es');
    expect(guessEnEs('Bueno, la cita es el martes por la mañana')).toBe('es');
  });

  test('v4.246.0: short Spanish drafts are recognized without provider tags', () => {
    expect(guessEnEs('no sé tal vez será por')).toBe('es');
    expect(guessEnEs('No, no, solo fíjese que hace como 3 días que lo hice.')).toBe('es');
    expect(guessEnEs('I will call you tomorrow morning')).toBe('en');
  });

  test('short or mixed text is not overruled', () => {
    expect(guessEnEs('Okay.')).toBe(null);
    expect(guessEnEs('Mhmm.')).toBe(null);
    expect(guessEnEs('')).toBe(null);
  });
});

describe('correctSourceLang', () => {
  test('mislabelled ES bubble with English text translates from EN', () => {
    expect(correctSourceLang('In your Illinois JobLink account no later than 9AM tomorrow.', 'es', PAIR)).toBe('en');
  });
  test('mislabelled EN bubble with Spanish text goes to the right column', () => {
    expect(correctSourceLang('Buenos días, ¿cómo está usted?', 'en', PAIR)).toBe('es');
  });
  test('unsure keeps the label', () => {
    expect(correctSourceLang('Okay.', 'es', PAIR)).toBe('es');
  });
  test('non EN/ES pair is never touched', () => {
    expect(correctSourceLang('the you and is', 'pt', { left: 'pt', right: 'fr' })).toBe('pt');
  });
});
