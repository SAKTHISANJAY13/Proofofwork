import { Queue } from 'bullmq';
import {
  EMAIL_JOB_OPTIONS,
  QUEUES,
  createRecoveringQueue,
  emailJobSchema,
} from '@proofwork/shared/queues';

/**
 * Producer side of the email queue. Payloads are validated against the shared schema
 * before they leave the API, so a plaintext email address or token can never be
 * enqueued by mistake.
 *
 * Nothing here retries or replays a job: recovery only replaces a queue whose set-up
 * failed, so it can't add a second copy of an email.
 */
export function createEmailQueue(connection) {
  const producer = createRecoveringQueue(() => new Queue(QUEUES.EMAIL, { connection }));
  // Set up now, not on the first email: once set up, adding a job while Redis is away
  // fails at once, whereas a queue still being set up would keep the request waiting.
  producer.get();
  return {
    async enqueue(job) {
      await producer.get().add('send', emailJobSchema.parse(job), EMAIL_JOB_OPTIONS);
    },
    close: () => producer.close(),
  };
}
