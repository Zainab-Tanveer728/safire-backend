const english = require('../src/data/contentModerationTerms.english');
const romanUrdu = require('../src/data/contentModerationTerms.romanUrdu');
const terms = require('../src/data/contentModerationTerms');

const CATEGORIES = ['profanity', 'harassment', 'hate', 'sexual', 'threat'];

function normalized(term) {
  return term.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

function validateList(list, label, errors, seen = new Map()) {
  if (!Array.isArray(list)) {
    errors.push(`${label} must be an array.`);
    return;
  }
  list.forEach((term, index) => {
    if (typeof term !== 'string' || !term.trim()) {
      errors.push(`${label}[${index}] must be a non-empty string.`);
      return;
    }
    const key = normalized(term);
    if (seen.has(key)) {
      errors.push(`${label}[${index}] duplicates ${seen.get(key)}.`);
    } else {
      seen.set(key, label);
    }
  });
}

function validateLanguageFile(file, label, errors, seen = new Map()) {
  const keys = Object.keys(file || {});
  for (const category of keys) {
    if (!CATEGORIES.includes(category)) errors.push(`${label} has unsupported category "${category}".`);
  }
  for (const category of CATEGORIES) {
    if (!Object.prototype.hasOwnProperty.call(file || {}, category)) {
      errors.push(`${label} is missing category "${category}".`);
    }
  }
  for (const category of CATEGORIES) {
    validateList(file?.[category], `${label}.${category}`, errors, seen);
  }
}

function validateLexicon({
  englishFile = english,
  romanUrduFile = romanUrdu,
  combinedTerms = terms,
} = {}) {
  const errors = [];
  const allLanguageTerms = new Map();
  validateLanguageFile(englishFile, 'English terms', errors, allLanguageTerms);
  validateLanguageFile(romanUrduFile, 'Roman Urdu terms', errors, allLanguageTerms);

  for (const category of Object.keys(combinedTerms || {})) {
    if (!CATEGORIES.includes(category) && !['allowlist', 'technicalAllowlist'].includes(category)) {
      errors.push(`Combined lexicon has unsupported category "${category}".`);
    }
  }
  for (const category of CATEGORIES) {
    const definition = combinedTerms?.[category];
    if (!definition || !['mild', 'severe'].includes(definition.severity)) {
      errors.push(`Combined lexicon has an invalid severity for "${category}".`);
      continue;
    }
    for (const language of ['english', 'romanUrdu']) {
      if (!Array.isArray(definition[language])) {
        errors.push(`Combined lexicon ${category}.${language} must be an array.`);
      }
    }
  }

  const sharedSeen = new Map();
  validateList(combinedTerms?.allowlist, 'allowlist', errors, sharedSeen);
  validateList(combinedTerms?.technicalAllowlist, 'technicalAllowlist', errors, sharedSeen);
  return errors;
}

if (require.main === module) {
  const errors = validateLexicon();
  if (errors.length) {
    console.error(`Lexicon validation failed:\n- ${errors.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log('Lexicon is valid. English and Roman Urdu term lists are ready.');
  }
}

module.exports = { validateLexicon };
