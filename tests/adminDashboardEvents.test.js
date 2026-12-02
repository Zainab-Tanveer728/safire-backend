const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const mongoose = require('mongoose');
const {
  ADMIN_DASHBOARD_ROOM,
  startAdminDashboardChangeStream,
  getAdminDashboardStreamStatus,
  stopAdminDashboardChangeStream,
} = require('../src/socket/adminDashboardEvents');

test('database change events send an admin dashboard refresh signal without document contents', async () => {
  const originalDb = mongoose.connection.db;
  const originalWatch = mongoose.connection.watch;
  const changeStream = new EventEmitter();
  changeStream.close = async () => {};
  const emitted = [];
  mongoose.connection.db = {};
  mongoose.connection.watch = (pipeline, options) => {
    assert.ok(pipeline[0].$match['ns.coll'].$in.includes('jobs'));
    assert.equal(options.maxAwaitTimeMS, 1000);
    return changeStream;
  };
  const io = {
    to(room) {
      assert.equal(room, ADMIN_DASHBOARD_ROOM);
      return {
        emit(eventName, payload) {
          emitted.push({ eventName, payload });
        },
      };
    },
  };

  try {
    startAdminDashboardChangeStream(io);
    assert.equal(getAdminDashboardStreamStatus(), 'connected');
    changeStream.emit('change', { fullDocument: { private: 'must not be forwarded' } });
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].eventName, 'admin:dashboard:update');
    assert.ok(emitted[0].payload.changedAt instanceof Date);
    assert.equal(Object.hasOwn(emitted[0].payload, 'fullDocument'), false);
  } finally {
    await stopAdminDashboardChangeStream();
    mongoose.connection.db = originalDb;
    mongoose.connection.watch = originalWatch;
  }
});
