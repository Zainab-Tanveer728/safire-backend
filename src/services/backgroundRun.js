// src/services/backgroundRun.js
// Small helper for "Run Analysis" / "Recalculate All": loops over many users in the background,
// so the admin's request returns at once. The state can be read to show progress.
const User = require('../models/User');

const fresh = () => ({ running: false, total: 0, done: 0, failed: 0, startedAt: null, finishedAt: null, lastError: null });

function createRunner() {
  const run = fresh();

  // filter: which users, worker(user): what to do for each one, opts.limit: at most this many (newest first)
  function start(filter, worker, opts = {}) {
    if (run.running) return { ...run, alreadyRunning: true };
    Object.assign(run, fresh(), { running: true, startedAt: new Date() });

    (async () => {
      try {
        const count = await User.countDocuments(filter);
        run.total = opts.limit ? Math.min(count, opts.limit) : count;
        let query = User.find(filter).sort({ createdAt: -1 });
        if (opts.limit) query = query.limit(opts.limit);
        let streak = 0;
        for await (const user of query.cursor()) {
          try { await worker(user); run.done += 1; streak = 0; }
          catch (err) {
            run.failed += 1; run.lastError = err.message;
            if (++streak >= 5) break;          // the AI service is probably down: stop instead of failing for everyone
          }
        }
      } catch (err) {
        run.lastError = err.message;
      } finally {
        run.running = false; run.finishedAt = new Date();
      }
    })();

    return { ...run };
  }

  return { start, state: () => ({ ...run }) };
}

module.exports = { createRunner };