# Community content moderation

## What is checked

The backend checks user-authored chat, application/proposal cover letters, job text, reviews and replies, profile bio/headline, dispute reasons, and change-request text before persistence. Local rules run before Gemini. English and Roman Urdu term arrays are intentionally empty until Safire's reviewed lexicon is supplied; while empty, non-empty text is checked by the AI service. A Gemini timeout, unavailable service, or invalid verdict skips only the AI layer; local matches still enforce the policy.

Text over 20,000 characters is rejected with a friendly length error. Longer accepted text is checked in overlapping chunks by the AI service. Only a short excerpt is retained with a moderation record. AI reasons are capped at 200 characters and sanitized against the submitted text.

## Strike policy

Each active strike expires after 90 days by default. Strike 1 blocks the submission and sends a warning; strike 2 sends a final warning and queues admin review; strike 3 starts a seven-day moderation suspension. Only an expired moderation suspension with an end date is lifted automatically. Admin suspensions and removed accounts are not automatically reactivated. Further restrictions and account removal require an administrator. Admin users are exempt from strikes.

Users may appeal once per moderation record. Appeals are owner-bound and remain available to authenticated users during a suspension. An admin may uphold or overturn the decision; overturning removes that record's strike. Moderation actions and notices are written to the existing audit and notification systems.

## Environment variables

Set these in the appropriate service environment; do not commit secrets.

| Variable | Service | Purpose / default |
| --- | --- | --- |
| `AI_SERVICE_URL` | Backend | AI service base URL; defaults to `http://localhost:8001`. |
| `AI_API_KEY` | Backend | Secret sent to the AI service as the internal API key. |
| `AI_API_KEY_HEADER` | Backend | Optional header name; defaults to `X-API-Key`. |
| `CONTENT_MODERATION_AI_TIMEOUT_MS` | Backend | AI request timeout in milliseconds; defaults to `120000`. |
| `CONTENT_MODERATION_USER_RATE_LIMIT_PER_MINUTE` | Backend | Per-user moderation request limit; defaults to `60`. |
| `CONTENT_MODERATION_STRIKE_DECAY_DAYS` | Backend | Strike expiry window; defaults to `90`. |
| `CONTENT_MODERATION_SUSPENSION_DAYS` | Backend | Automatic strike-three suspension; defaults to `7`. |
| `AI_SERVICE_KEY` | AI service | Shared secret required by the internal moderation endpoint. Configure to match backend `AI_API_KEY`. |
| `GEMINI_API_KEY` | AI service | Gemini credential used for content classification. |
| `CONTENT_MODERATION_AI_RATE_LIMIT_PER_CALLER` | AI service | Per-caller AI endpoint limit per minute; defaults to `120`. |
| `CONTENT_MODERATION_AI_TOTAL_RATE_LIMIT_PER_MINUTE` | AI service | Generous global AI endpoint limit per minute; defaults to `1200`. |

## Backend endpoints

The moderation API is mounted under `/api/moderation`.

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/moderation/records/:recordId` | Authenticated owner | Read safe status fields for an owned moderation record. |
| `POST` | `/api/moderation/:recordId/appeal` | Authenticated owner, including suspended users | Submit the single appeal for an owned record. |
| `GET` | `/api/moderation/admin/summary` | Admin | Read moderation summary cards. |
| `GET` | `/api/moderation/admin/queue` | Admin | List filtered and paginated review items. |
| `GET` | `/api/moderation/admin/:recordId` | Admin | Read moderation record details. |
| `POST` | `/api/moderation/admin/:recordId/action` | Admin | Apply a review decision or account action. |
| `POST` | `/api/moderation/admin/users/:userId/reset-strikes` | Admin | Reset a user's active strikes. |

The normal content routes enforce moderation before saving; clients should handle a blocked result by retaining the form text and showing the category, strike count, guidelines link, and appeal option without repeating flagged wording.

## Tests and checks

From `safire-backend`:

```powershell
npm run test:moderation
npm run moderation:lexicon:validate
```

From `safire-ai`:

```powershell
python -m pytest tests/test_content_moderation.py
```

The Jest/Supertest tests mock database and AI dependencies. PyTest mocks outbound Gemini HTTP requests. Passing those tests does not verify MongoDB Atlas connectivity or live Gemini credentials.
