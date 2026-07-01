export function createRegistryClient({ baseUrl, token, queuePath, fetchImpl, fs }) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  function enqueue(method, path, body) {
    fs.appendFileSync(queuePath, JSON.stringify({ method, path, body }) + '\n');
  }

  async function send(method, path, body) {
    const res = await fetchImpl(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(body) });
    if (!res || !res.ok) throw new Error(`bad status ${res && res.status}`);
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
    try {
      const res = await fetchImpl(`${baseUrl}/where?project=${encodeURIComponent(project)}`, { headers });
      if (!res || !res.ok) throw new Error('bad status');
      return await res.json();
    } catch {
      return { sessions: [] };
    }
  }

  async function flushQueue() {
    if (!fs.existsSync(queuePath)) return;
    const lines = fs.readFileSync(queuePath, 'utf8').split('\n').filter(Boolean);
    const remaining = [];
    for (const line of lines) {
      const { method, path, body } = JSON.parse(line);
      try { await send(method, path, body); }
      catch { remaining.push(line); }
    }
    fs.writeFileSync(queuePath, remaining.length ? remaining.join('\n') + '\n' : '');
  }

  return { postSession, patchSession, getWhere, flushQueue };
}
