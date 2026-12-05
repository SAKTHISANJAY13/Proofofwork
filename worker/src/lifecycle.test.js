import { describe, it, expect, vi, afterEach } from 'vitest';
import pino from 'pino';
import { createShutdown } from './lifecycle.js';
import { createQueueConsumers } from './queues/index.js';

const logger = pino({ level: 'silent' });

afterEach(() => vi.useRealTimers());

describe('createShutdown', () => {
  it('runs tasks in order and exits 0', async () => {
    const calls = [];
    const exit = vi.fn();
    const shutdown = createShutdown({
      logger,
      exit,
      tasks: [() => calls.push('a'), async () => calls.push('b')],
    });
    await shutdown('SIGTERM');
    expect(calls).toEqual(['a', 'b']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('exits with the given code after a clean stop, so a crash is not taken for success', async () => {
    const exit = vi.fn();
    await createShutdown({ logger, exit, tasks: [] })('unhandledRejection', 1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('runs only once when signalled repeatedly', async () => {
    const task = vi.fn();
    const exit = vi.fn();
    const shutdown = createShutdown({ logger, exit, tasks: [task] });
    await Promise.all([shutdown('SIGINT'), shutdown('SIGINT'), shutdown('SIGTERM')]);
    expect(task).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('exits 1 when a task fails', async () => {
    const exit = vi.fn();
    const shutdown = createShutdown({
      logger,
      exit,
      tasks: [
        () => {
          throw new Error('boom');
        },
      ],
    });
    await shutdown('SIGTERM');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('forces exit 1 when a task hangs past the timeout', async () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const shutdown = createShutdown({
      logger,
      exit,
      timeoutMs: 1000,
      tasks: [() => new Promise(() => {})], // never resolves
    });
    void shutdown('SIGTERM');
    await vi.advanceTimersByTimeAsync(1000);
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe('createQueueConsumers', () => {
  it('the execution role without an evaluator starts and stops cleanly', async () => {
    const consumers = createQueueConsumers({ roles: ['execution'], env: {}, logger });
    await consumers.start();
    await expect(consumers.stop()).resolves.toBeUndefined();
  });
});
