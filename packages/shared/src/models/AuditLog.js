import mongoose from 'mongoose';
import { AUDIT_ACTIONS } from '../constants/index.js';

/**
 * Administrative and security audit trail. Entries about deleted accounts carry no
 * user ID or email (R5): only the action, the role and the time.
 */
const auditLogSchema = new mongoose.Schema({
  action: { type: String, required: true, enum: Object.values(AUDIT_ACTIONS) },
  role: { type: String },
  details: { type: mongoose.Schema.Types.Mixed },
  at: { type: Date, required: true, default: Date.now },
});

auditLogSchema.index({ action: 1, at: -1 });

export const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
