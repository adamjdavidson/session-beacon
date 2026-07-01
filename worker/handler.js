export const HEARTBEAT_TTL_S = 43200; // 12h
export const CLOSED_TTL_S = 1800;     // 30min

export function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function unauthorized(request, env) {
  if (!env.BEACON_TOKEN) return true; // no token configured -> deny everything
  return request.headers.get('Authorization') !== `Bearer ${env.BEACON_TOKEN}`;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function readJsonBody(request) {
  try {
    return { body: await request.json() };
  } catch {
    return { error: true };
  }
}

async function readAll(env) {
  const { keys } = await env.SESSIONS.list({ prefix: 'session:' });
  const out = [];
  for (const { name } of keys) {
    const v = await env.SESSIONS.get(name);
    if (v) out.push(JSON.parse(v));
  }
  return out;
}

export async function handleRequest(request, env) {
  if (unauthorized(request, env)) return json({ error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const method = request.method;

  if (method === 'POST' && url.pathname === '/session') {
    const { body: rec, error } = await readJsonBody(request);
    if (error) return json({ error: 'bad request' }, 400);
    await env.SESSIONS.put(`session:${rec.slug}:${rec.id}`, JSON.stringify(rec), { expirationTtl: HEARTBEAT_TTL_S });
    return json({ ok: true }, 201);
  }

  if (method === 'GET' && url.pathname === '/list') {
    return json({ sessions: await readAll(env) });
  }

  if (method === 'PATCH' && url.pathname === '/session') {
    const { body, error } = await readJsonBody(request);
    if (error) return json({ error: 'bad request' }, 400);
    const { slug, id, patch = {}, status } = body;
    const key = `session:${slug}:${id}`;
    const existing = await env.SESSIONS.get(key);
    if (!existing) return json({ error: 'not found' }, 404);
    const rec = { ...JSON.parse(existing), ...patch };
    if (status) rec.status = status;
    const ttl = rec.status === 'closed' ? CLOSED_TTL_S : HEARTBEAT_TTL_S;
    await env.SESSIONS.put(key, JSON.stringify(rec), { expirationTtl: ttl });
    return json({ ok: true });
  }

  if (method === 'GET' && url.pathname === '/where') {
    const project = url.searchParams.get('project') || '';
    const prefix = `session:${slugify(project)}:`;
    const { keys } = await env.SESSIONS.list({ prefix });
    const sessions = [];
    for (const { name } of keys) {
      const v = await env.SESSIONS.get(name);
      if (v) sessions.push(JSON.parse(v));
    }
    sessions.sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1));
    return json({ sessions });
  }

  return json({ error: 'not found' }, 404);
}
