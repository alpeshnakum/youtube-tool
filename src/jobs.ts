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
  // Aborted when the page cancels the job; pass it to every child process the job starts.
  signal: AbortSignal;
}

const jobs = new Map<string, Job>();
const controllers = new Map<string, AbortController>();

export function startJob(work: (control: JobControl) => Promise<JobResult>): Job {
  const job: Job = { id: randomUUID(), status: 'running', stage: 'Starting', progress: 0 };
  const abort = new AbortController();
  jobs.set(job.id, job);
  controllers.set(job.id, abort);

  const control: JobControl = {
    stage(name) {
      if (abort.signal.aborted) return;
      job.stage = name;
      job.progress = 0;
    },
    progress(fraction) {
      if (abort.signal.aborted) return;
      job.progress = Math.max(job.progress, Math.min(1, fraction));
    },
    signal: abort.signal,
  };

  work(control)
    .then((result) => {
      // Finished just as it was cancelled: nobody will fetch the file.
      if (abort.signal.aborted) {
        if (result.tempDir) void rm(result.tempDir, { recursive: true, force: true });
        return;
      }
      job.status = 'done';
      job.progress = 1;
      job.result = result;
    })
    .catch((error) => {
      if (abort.signal.aborted) return;
      job.status = 'error';
      job.error = error instanceof Error ? error.message : 'Job failed.';
    })
    .finally(() => {
      controllers.delete(job.id);
      setTimeout(() => discardJob(job.id), FINISHED_TTL_MS).unref();
    });

  return job;
}

// Stops a running job and every process it started; finished jobs keep their file.
export function cancelJob(id: string): boolean {
  const job = jobs.get(id);
  const abort = controllers.get(id);
  if (!job || !abort || job.status !== 'running') return false;
  job.status = 'error';
  job.error = 'Cancelled.';
  abort.abort();
  return true;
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
