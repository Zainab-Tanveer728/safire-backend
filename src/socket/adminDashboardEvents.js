const mongoose = require('mongoose');

const ADMIN_DASHBOARD_ROOM = 'admin:dashboard';
const WATCHED_COLLECTIONS = [
  'users',
  'jobs',
  'projects',
  'proposals',
  'disputes',
  'behavioranalyses',
  'freelancersafetyreports',
  'adminauditlogs',
  'platformsettings',
  'platformannouncements',
];

let stream;
let retryTimer;
let streamStatus = 'not_started';
let opening = false;

function emitDashboardChange(io) {
  io.to(ADMIN_DASHBOARD_ROOM).emit('admin:dashboard:update', { changedAt: new Date() });
}

function scheduleRetry(io) {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    openStream(io).catch((error) => {
      console.error('[Admin dashboard change stream]', error.message);
      scheduleRetry(io);
    });
  }, 5000);
  retryTimer.unref?.();
}

async function openStream(io) {
  if (opening || streamStatus === 'connected') return;
  opening = true;
  streamStatus = 'connecting';
  let candidate;
  try {
    if (!mongoose.connection.db) throw new Error('MongoDB is not connected.');
    candidate = mongoose.connection.watch(
      [{ $match: { 'ns.coll': { $in: WATCHED_COLLECTIONS } } }],
      { maxAwaitTimeMS: 1000 },
    );
    stream = candidate;
    streamStatus = 'connected';
    candidate.on('change', () => emitDashboardChange(io));
    candidate.on('error', (error) => {
      if (stream !== candidate) return;
      streamStatus = 'unavailable';
      stream = null;
      console.error('[Admin dashboard change stream]', error.message);
      candidate.close().catch(() => {});
      scheduleRetry(io);
    });
    candidate.on('close', () => {
      if (stream !== candidate) return;
      streamStatus = 'unavailable';
      stream = null;
      scheduleRetry(io);
    });
  } catch (error) {
    if (candidate) await candidate.close().catch(() => {});
    streamStatus = 'unavailable';
    console.error('[Admin dashboard change stream]', error.message);
    scheduleRetry(io);
  } finally {
    opening = false;
  }
}

function startAdminDashboardChangeStream(io) {
  openStream(io);
}

function getAdminDashboardStreamStatus() {
  return streamStatus;
}

async function stopAdminDashboardChangeStream() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const currentStream = stream;
  stream = null;
  streamStatus = 'not_started';
  if (currentStream) await currentStream.close().catch(() => {});
}

module.exports = {
  ADMIN_DASHBOARD_ROOM,
  startAdminDashboardChangeStream,
  getAdminDashboardStreamStatus,
  stopAdminDashboardChangeStream,
};
