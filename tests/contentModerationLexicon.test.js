const english = require('../src/data/contentModerationTerms.english');
const romanUrdu = require('../src/data/contentModerationTerms.romanUrdu');
const terms = require('../src/data/contentModerationTerms');
const { validateLexicon } = require('../scripts/validate-content-moderation-terms');

const categories = ['profanity', 'harassment', 'hate', 'sexual', 'threat'];

function languageFile(overrides = {}) {
  return Object.fromEntries(categories.map((category) => [category, overrides[category] || []]));
}

test('keeps both reviewed language lists empty', () => {
  for (const category of categories) {
    expect(english[category]).toEqual([]);
    expect(romanUrdu[category]).toEqual([]);
  }
});

test('validates the checked-in lexicon', () => {
  expect(validateLexicon()).toEqual([]);
});

test('rejects duplicate and empty terms', () => {
  const errors = validateLexicon({
    englishFile: languageFile({ profanity: ['example', ' EXAMPLE ', ''] }),
    romanUrduFile: languageFile(),
    combinedTerms: terms,
  });
  expect(errors.some((error) => error.includes('duplicates'))).toBe(true);
  expect(errors.some((error) => error.includes('non-empty string'))).toBe(true);
});

test('rejects unsupported category names', () => {
  const englishWithWrongCategory = { ...languageFile(), slur: [] };
  const errors = validateLexicon({
    englishFile: englishWithWrongCategory,
    romanUrduFile: languageFile(),
    combinedTerms: terms,
  });
  expect(errors.some((error) => error.includes('unsupported category "slur"'))).toBe(true);
});
