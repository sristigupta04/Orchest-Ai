import type { PrismaClient } from '@prisma/client';
import type { Logger } from '@orchestai/shared';
import os from 'node:os';

export interface HeartbeatStatus {
  status: 'idle' | 'busy';
  currentRunId: string | null;
  processedJobs: number;
  failedJobs: number;
}

export interface HeartbeatHandle {
  stop(): Promise<void>;
}

/** Periodically writes the worker heartbeat row so the API can report worker health. */
export function startHeartbeat(options: {
  prisma: PrismaClient;
  workerId: string;
  intervalMs: number;
  getStatus: () => HeartbeatStatus;
  logger: Logger;
}): HeartbeatHandle {
  const startedAt = new Date();
  let stopped = false;

  const beat = async (): Promise<void> => {
    if (stopped) return;
    const status = options.getStatus();
    try {
      await options.prisma.workerHeartbeat.upsert({
        where: { workerId: options.workerId },
        create: {
          workerId: options.workerId,
          hostname: os.hostname(),
          pid: process.pid,
          status: status.status,
          currentRunId: status.currentRunId,
          processedJobs: status.processedJobs,
          failedJobs: status.failedJobs,
          startedAt,
          lastSeenAt: new Date(),
        },
        update: {
          status: status.status,
          currentRunId: status.currentRunId,
          processedJobs: status.processedJobs,
          failedJobs: status.failedJobs,
          lastSeenAt: new Date(),
        },
      });
    } catch (error) {
      options.logger.warn('Worker heartbeat failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  void beat();
  const timer = setInterval(() => void beat(), options.intervalMs);

  return {
    async stop(): Promise<void> {
      stopped = true;
      clearInterval(timer);
      try {
        await options.prisma.workerHeartbeat.deleteMany({ where: { workerId: options.workerId } });
      } catch (error) {
        options.logger.warn('Could not remove worker heartbeat on shutdown', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}
