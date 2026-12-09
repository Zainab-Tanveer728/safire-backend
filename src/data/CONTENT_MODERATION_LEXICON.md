# Community moderation lexicon

The empty English and Roman Urdu arrays are in `contentModerationTerms.english.js` and `contentModerationTerms.romanUrdu.js`. Add only reviewed terms under the correct category: `profanity`, `harassment`, `hate`, `sexual`, or `threat`. Do not add Urdu-script terms.

The commented example in each file shows the array syntax without enabling a term. Keep each distinct Roman Urdu spelling variant as its own entry; do not generate or assume variants automatically.

`allowlist` contains exact normalized phrases that should never match local rules. Use it sparingly. `technicalAllowlist` contains terms that may overlap with a local term but are acceptable only in software change-request text. It does not skip the AI check and does not apply to chat or other content types.

When you provide the English starter list, review and place each supplied term into its agreed category in `contentModerationTerms.english.js`; preserve the existing empty arrays for categories with no approved terms. Do not copy Urdu-script terms or infer extra spellings. Then run the validator below and resolve every reported duplicate, blank entry, or unsupported category before restarting the backend.

To validate the files after editing:

```powershell
npm run moderation:lexicon:validate
```

The validator reports duplicate terms, empty or non-string entries, and unsupported categories. Restart the backend after any lexicon edit so its in-memory data is reloaded.
