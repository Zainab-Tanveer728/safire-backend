# Admin health and Atlas integration checks

## Live health indicators

The admin system-health API checks MongoDB with a ping command and calls the authenticated `/api/behavior/health` endpoint on the AI service. That endpoint verifies its shared key and analyzer path using a zero-activity payload, then checks Groq's models list from the AI service environment. Neither check stores an assessment or performs a Groq inference request.

Health responses include component status, check time, and latency. They do not include API keys or raw upstream response bodies.

## Live dashboard events

Authenticated admin sockets receive dashboard refresh events from MongoDB change streams. The server watches platform collections and emits only a refresh signal, not changed document contents. The dashboard still performs a 30-second refresh if Socket.IO or MongoDB change streams are unavailable.

MongoDB change streams require a replica set or sharded cluster. MongoDB Atlas supports this; a standalone local MongoDB server may not.

## Safe Atlas workflow test

Set `MONGO_TEST_URI` to a dedicated Atlas test database whose name ends with `_test` or `-test`, plus the application's `JWT_SECRET`. If `MONGO_TEST_URI` is omitted, the test derives a separate database by appending `_test` to the database name in `MONGO_URI` (for example, `safire` becomes `safire_test`). It never connects its write workflow to the database named by `MONGO_URI`. Do not use a test database containing data you need to preserve. The test creates temporary admin, user, job, project, review, and safety-report records; exercises protected dashboard, profile, settings, job moderation, CSV export, and system-health endpoints; then removes its fixture records and restores any pre-existing global platform settings.

Run from the backend folder:

```powershell
npm run test:atlas
```

The test is skipped when neither Mongo URI or `JWT_SECRET` is configured. It fails before connecting if the selected database name does not use the required test suffix. The Atlas database user must have read/write access to the isolated test database.

For a no-write smoke test against the configured application database, use:

```powershell
npm run test:atlas:readonly
```

This requires `MONGO_URI`, `JWT_SECRET`, and an existing active admin account. It only reads dashboard, user-list, health, and CSV-report endpoints and confirms that MongoDB responds to a ping. It does not create or alter MongoDB documents.

The isolated unit checks for active dependency probes can be run with:

```powershell
npm run test:health
npm run test:dashboard-events
```
