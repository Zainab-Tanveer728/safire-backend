const english = require('./contentModerationTerms.english');
const romanUrdu = require('./contentModerationTerms.romanUrdu');

// Example only: allowlist: ['Scunthorpe is a place']
// Example only: technicalAllowlist: ['fork']
module.exports = {
  profanity: { severity: 'mild', english: english.profanity, romanUrdu: romanUrdu.profanity },
  harassment: { severity: 'severe', english: english.harassment, romanUrdu: romanUrdu.harassment },
  hate: { severity: 'severe', english: english.hate, romanUrdu: romanUrdu.hate },
  sexual: { severity: 'severe', english: english.sexual, romanUrdu: romanUrdu.sexual },
  threat: { severity: 'severe', english: english.threat, romanUrdu: romanUrdu.threat },
  allowlist: [],
  technicalAllowlist: [],
};
