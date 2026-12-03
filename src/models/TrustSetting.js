// src/models/TrustSetting.js
// Module 4 (FE-4): the admin's alert configuration (M30 "Alert Configuration"). One document only.
const mongoose = require('mongoose');
const { Schema } = mongoose;

const schema = new Schema({
  key:              { type: String, default: 'default', unique: true },
  warningThreshold: { type: Number, default: 65, min: 0, max: 100 },   // below this: warn the user
  suspendThreshold: { type: Number, default: 32, min: 0, max: 100 },   // below this: auto-suspend
  // Safety switch: even below the suspend threshold, accounts are only really suspended when this is true.
  autoSuspend:      { type: Boolean, default: false },
  updatedBy:        { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

schema.statics.getSettings = function () {
  return this.findOneAndUpdate({ key: 'default' }, { $setOnInsert: { key: 'default' } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
};

module.exports = mongoose.model('TrustSetting', schema);