import { Queue } from 'bullmq';
import { EMAIL_JOB_OPTIONS, QUEUES, emailJobSchema } from '@proofwork/shared/queues';

/**
 * Producer side of the email queue. Payloads are validated against the shared schema
 * before they leave the API, so a plaintext email address or token can never be
 * enqueued by mistake.
 */
export function createEmailQueue(connection) {
  const queue = new Queue(QUEUES.EMAIL, { connection });
  return {
    async enqueue(job) {
      await queue.add('send', emailJobSchema.parse(job), EMAIL_JOB_OPTIONS);
    },
    close: () => queue.close(),
  };
}
