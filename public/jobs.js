// Starts a server job and polls it until it finishes; onUpdate gets { stage, progress } while it runs.
export async function runJob(url, onUpdate, init) {
  const response = await fetch(url, init);
  let state = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(state.error || 'Request failed.');

  while (state.status === 'running') {
    onUpdate(state);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const poll = await fetch(`/api/jobs/${state.id}`, { signal: init?.signal });
    state = await poll.json().catch(() => ({}));
    if (!poll.ok) throw new Error(state.error || 'Request failed.');
  }
  if (state.status === 'error') throw new Error(state.error);
  return state;
}

// The file is fetched as a normal download so the browser streams it to disk.
export function saveJobFile(job) {
  const link = document.createElement('a');
  link.href = `/api/jobs/${job.id}/file`;
  link.download = job.filename;
  link.click();
}
