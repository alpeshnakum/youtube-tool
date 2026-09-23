const running = new Set();

const cancelOnServer = (id) => fetch(`/api/jobs/${id}`, { method: 'DELETE', keepalive: true }).catch(() => {});

// Leaving the page abandons every job it started; nobody would fetch their files.
window.addEventListener('pagehide', () => {
  for (const id of running) cancelOnServer(id);
});

// Starts a server job and polls it until it finishes; onUpdate gets { stage, progress } while it runs.
// Aborting init.signal cancels the job on the server too, which stops its downloads and renders.
export async function runJob(url, onUpdate, init) {
  const signal = init?.signal;
  const response = await fetch(url, { ...init, signal: undefined });
  let state = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(state.error || 'Request failed.');

  const id = state.id;
  const cancel = () => cancelOnServer(id);
  running.add(id);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (signal?.aborted) cancel();
    while (state.status === 'running') {
      signal?.throwIfAborted();
      onUpdate(state);
      await new Promise((resolve) => setTimeout(resolve, 700));
      const poll = await fetch(`/api/jobs/${id}`, { signal });
      state = await poll.json().catch(() => ({}));
      if (!poll.ok) throw new Error(state.error || 'Request failed.');
    }
  } finally {
    running.delete(id);
    signal?.removeEventListener('abort', cancel);
  }
  if (state.status === 'error') throw new Error(state.error);
  return state;
}

export const isAbort = (error) => error?.name === 'AbortError';

// The file is fetched as a normal download so the browser streams it to disk.
export function saveJobFile(job) {
  const link = document.createElement('a');
  link.href = `/api/jobs/${job.id}/file`;
  link.download = job.filename;
  link.click();
}
