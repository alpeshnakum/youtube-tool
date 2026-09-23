import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';

const FINISHED_TTL_MS = 30 * 60_000;

export interface JobResult {
  file: string;
  filename: string;
  // Removed when the job expires; unset for files that live in the media cache.
  tempDir?: string;
}

export interface Job {
  id: string;
  status: 'running' | 'done' | 'error';
  stage: string;
  progress: number;
  error?: string;
  result?: JobResult;
}

export interface JobControl {
  stage(name: string): void;
  progress(fraction: number): void;
}

const jobs = new Map<string, Job>();

export function startJob(work: (control: JobControl) => Promise<JobResult>): Job {
  const job: Job = { id: randomUUID(), status: 'running', stage: 'Starting', progress: 0 };
  jobs.set(job.id, job);

  const control: JobControl = {
    stage(name) {
      job.stage = name;
      job.progress = 0;
    },
    progress(fraction) {
      job.progress = Math.max(job.progress, Math.min(1, fraction));
    },
  };

  work(control)
    .then((result) => {
      job.status = 'done';
      job.progress = 1;
      job.result = result;
    })
    .catch((error) => {
      job.status = 'error';
      job.error = error instanceof Error ? error.message : 'Job failed.';
    })
    .finally(() => {
      setTimeout(() => discardJob(job.id), FINISHED_TTL_MS).unref();
    });

  return job;
}

export function getJob(id: string): Job | undefined {
  return jobs.get(id);
}

export function publicJob(job: Job) {
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    error: job.error,
    filename: job.result?.filename,
  };
}

export function discardJob(id: string): void {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  if (job.result?.tempDir) void rm(job.result.tempDir, { recursive: true, force: true });
}
