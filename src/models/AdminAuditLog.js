// src/models/AdminAuditLog.js
const mongoose = require("mongoose");

const adminAuditLogSchema = new mongoose.Schema(
  {
    actorType:    { type: String, enum: ["admin", "system", "user"], default: "admin", required: true },
    actorId:      { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    adminId:      { type: mongoose.Schema.Types.ObjectId, ref: "User", required: function requireAdminActor() { return this.actorType === "admin"; } },
    action:       { type: String, required: true }, // "suspend", "unsuspend", "delete", "create"
    targetUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    targetEmail:  { type: String },
    reason:       { type: String },
    metadata:     { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: true }
);

module.exports = mongoose.model("AdminAuditLog", adminAuditLogSchema);