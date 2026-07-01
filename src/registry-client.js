export function createRegistryClient({ baseUrl, token, queuePath, fetchImpl, fs }) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  function enqueue(method, path, body) {
    try {
      fs.appendFileSync(queuePath, JSON.stringify({ method, path, body }) + '\n');
    } catch {
      // best-effort queueing; never let a disk error propagate to the caller
    }
  }

  async function send(method, path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let res;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(body), signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res || !res.ok) {
      const err = new Error(`bad status ${res && res.status}`);
      err.status = res ? res.status : 0;
      throw err;
    }
    return res;
  }

  async function postSession(record) {
    try { await send('POST', '/session', record); }
    catch { enqueue('POST', '/session', record); }
  }

  async function patchSession(body) {
    try { await send('PATCH', '/session', body); }
    catch { enqueue('PATCH', '/session', body); }
  }

  async function getWhere(project) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetchImpl(`${baseUrl}/where?project=${encodeURIComponent(project)}`, { headers, signal: controller.signal });
      if (!res || !res.ok) throw new Error('bad status');
      return await res.json();
    } catch {
      return { sessions: [] };
    } finally {
      clearTimeout(timer);
    }
  }

  async function flushQueue() {
    try {
      if (!fs.existsSync(queuePath)) return;
      const lines = fs.readFileSync(queuePath, 'utf8').split('\n').filter(Boolean);
      const remaining = [];
      for (const line of lines) {
        let parsed;
        try { parsed = JSON.parse(line); }
        catch { continue; } // drop corrupt/partial lines
        try {
          await send(parsed.method, parsed.path, parsed.body);
        } catch (e) {
          const s = e && e.status;
          const permanent = s >= 400 && s < 500 && s !== 429;
          if (!permanent) remaining.push(line);
        }
      }
      fs.writeFileSync(queuePath, remaining.length ? remaining.join('\n') + '\n' : '');
    } catch {
      // Queue I/O (permissions, disk full) must never break a session — the
      // visual layer works regardless, and the queue retries next run.
    }
  }

  return { postSession, patchSession, getWhere, flushQueue };
}
