export const CAPABILITIES = {
  email: 'email delivery',
  recovery: 'submission recovery',
  evidence: 'evidence updates',
};

/**
 * What in an operations snapshot deserves a look. A backlog alone is not listed:
 * waiting work is normal. An unreadable part is reported as unknown, never as fine.
 */
export function healthNotes({ api, workers, submissions, evidence, emailDelivery }) {
  const notes = [];
  if (api.database === 'down') notes.push('The API can’t reach the database.');
  if (api.redis === 'down') notes.push('The API can’t reach Redis.');
  if (!workers) notes.push('Worker status is unknown.');
  else if (workers.length === 0) notes.push('No worker has been seen recently.');
  else {
    const states = workers.map((w) => w.sandbox).filter(Boolean);
    if (!states.includes('ready')) notes.push('No worker reports a usable sandbox.');
    if (!workers.some((w) => w.roles.includes('jobs'))) {
      notes.push('No worker is doing background jobs: email, recovery and evidence are stopped.');
    }
    for (const [name, label] of Object.entries(CAPABILITIES)) {
      const reported = workers.map((w) => w.capabilities?.[name]).filter(Boolean);
      if (reported.length && reported.every((s) => s === 'disabled')) {
        notes.push(`Turned off: ${label}. Nothing is sent, and email jobs wait.`);
        continue;
      }
      // Worth a note only if no worker is managing it.
      if (reported.length && !reported.some((s) => s === 'ok' || s === 'starting')) {
        notes.push(`Not working: ${label}.`);
      }
    }
  }
  if (emailDelivery?.failed > 0) {
    notes.push(`Emails given up in the last ${emailDelivery.days} days: ${emailDelivery.failed}.`);
  }
  if (submissions?.internalErrors > 0) {
    notes.push(`Submissions that couldn’t be graded: ${submissions.internalErrors}.`);
  }
  if (submissions?.leaseExpired > 0) {
    notes.push(`Submissions with an expired lease: ${submissions.leaseExpired}.`);
  }
  if (evidence?.failing > 0) notes.push(`Evidence calculations failing: ${evidence.failing}.`);
  return notes;
}
