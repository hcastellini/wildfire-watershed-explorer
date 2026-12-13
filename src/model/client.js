// Promise wrapper around the model Web Worker.
export function startWorker() {
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  let seq = 0;
  const pending = new Map();
  w.onmessage = (e) => {
    const { id, result, error, progress } = e.data;
    const p = pending.get(id);
    if (!p) return;
    if (progress !== undefined) { if (p.onProgress) p.onProgress(progress); return; }
    pending.delete(id);
    if (error) p.reject(new Error(error)); else p.resolve(result);
  };
  w.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || 'worker error'));
    pending.clear();
  };
  return (msg, onProgress) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject, onProgress });
    w.postMessage({ id, msg });
  });
}
