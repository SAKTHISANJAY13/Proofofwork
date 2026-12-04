import mongoose from 'mongoose';
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES } from '../constants/index.js';

/**
 * Administrative and security audit trail. Entries never contain an email address.
 * Entries about deleted accounts carry no user ID (R5): ACCOUNT_DELETED records only
 * the action, the role and the time, and account deletion clears actorId/subjectId
 * wherever they point at the deleted person.
 */
const auditLogSchema = new mongoose.Schema({
  action: { type: String, required: true, enum: Object.values(AUDIT_ACTIONS) },
  role: { type: String }, // the actor's platform role
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // who did it
  targetType: { type: String, enum: Object.values(AUDIT_TARGET_TYPES) },
  targetId: { type: mongoose.Schema.Types.ObjectId }, // what it was done to
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // the person affected
  details: { type: mongoose.Schema.Types.Mixed },
  at: { type: Date, required: true, default: Date.now },
});

auditLogSchema.index({ action: 1, at: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, at: -1 });
auditLogSchema.index({ actorId: 1, at: -1 });
// The admin audit view: everything, newest first; and what was done to a person.
auditLogSchema.index({ at: -1, _id: -1 });
auditLogSchema.index({ subjectId: 1, at: -1 });

export const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
