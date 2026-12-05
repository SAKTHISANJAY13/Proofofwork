import { describe, expect, it } from 'vitest';
import { healthNotes } from './health.js';

const jobs = (capabilities) => ({ roles: ['jobs'], sandbox: null, capabilities });
const notes = (workers, over = {}) =>
  healthNotes({ api: { database: 'up', redis: 'up' }, workers, ...over });
const sandbox = { roles: ['execution'], sandbox: 'ready' };
const fine = { email: 'ok', recovery: 'ok', evidence: 'starting' };

describe('what the operations page calls out', () => {
  it('is quiet while every capability has a working worker', () => {
    expect(notes([sandbox, jobs(fine), jobs({ email: 'stopped' })])).toEqual([]);
  });

  it('says so when no worker does background jobs', () => {
    expect(notes([sandbox])).toEqual([
      'No worker is doing background jobs: email, recovery and evidence are stopped.',
    ]);
  });

  it('names what isn’t working although its worker still beats', () => {
    expect(
      notes([sandbox, jobs({ email: 'failing', recovery: 'ok', evidence: 'failing' })]),
    ).toEqual(['Not working: email delivery.', 'Not working: evidence updates.']);
  });

  it('says email is turned off, apart from what is broken', () => {
    expect(notes([sandbox, jobs({ ...fine, email: 'disabled' })])).toEqual([
      'Turned off: email delivery. Nothing is sent, and email jobs wait.',
    ]);
    expect(notes([sandbox, jobs(fine), jobs({ email: 'disabled' })])).toEqual([]);
    expect(notes([sandbox, jobs({ email: 'failing' }), jobs({ email: 'disabled' })])).toEqual([
      'Not working: email delivery.',
    ]);
  });

  it('reports emails given up, and tolerates workers that report no capabilities', () => {
    const emailDelivery = { days: 7, failed: 2 };
    expect(notes([sandbox, jobs(undefined)], { emailDelivery })).toEqual([
      'Emails given up in the last 7 days: 2.',
    ]);
  });
});
