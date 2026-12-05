import mongoose from 'mongoose';
import { EMAIL_TEMPLATES } from '../queues/index.js';

/**
 * How email delivery went, counted per UTC day and template by the worker. No
 * recipient, user, token or message: it holds no personal data. `accepted` means the
 * transport took the message, never that it reached an inbox.
 */
const count = { type: Number, default: 0, min: 0 };
const emailStatSchema = new mongoose.Schema(
  {
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    template: { type: String, required: true, enum: Object.values(EMAIL_TEMPLATES) },
    accepted: count,
    /** An attempt failed and another will follow. */
    retried: count,
    /** Given up: nothing more will be tried. */
    failed: count,
    /** Deliberately not sent: stale, cancelled, expired or over the cap. */
    dropped: count,
  },
  { versionKey: false },
);

emailStatSchema.index({ day: 1, template: 1 }, { unique: true });

export const EmailStat = mongoose.models.EmailStat || mongoose.model('EmailStat', emailStatSchema);
