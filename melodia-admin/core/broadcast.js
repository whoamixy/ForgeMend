// Rate-limited, cancellable, resumable sender. Each recipient is claimed before sending, so a crash never double-sends.
export async function runBroadcast({ store, jobId, send, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), perSecond = 25 }) {
  const job = await store.get('broadcasts', jobId);
  if (!job || !['queued', 'sending'].includes(job.status)) return job;
  await store.patch('broadcasts', jobId, { status: 'sending' });
  for (const userId of job.recipients) {
    if ((await store.get('broadcasts', jobId)).status === 'cancelled') break;
    const id = `${jobId}:${userId}`;
    if (!(await store.insertIfAbsent('deliveries', id, { id, state: 'claimed' }))) continue;
    let state = 'failed';
    for (let attempt = 0; attempt < 5; attempt++) {
      try { await send(userId, job); state = 'sent'; break; }
      catch (e) {
        if (e.retryAfter) { await sleep(e.retryAfter * 1000); continue; }
        if (e.blocked) state = 'blocked';
        break;
      }
    }
    await store.patch('deliveries', id, { state });
    await store.increment('broadcasts', jobId, state);
    await sleep(1000 / perSecond);
  }
  const now = await store.get('broadcasts', jobId);
  if (now.status !== 'cancelled') await store.patch('broadcasts', jobId, { status: 'done' });
  return store.get('broadcasts', jobId);
}
