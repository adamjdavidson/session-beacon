export const HEARTBEAT_TTL_S = 43200; // 12h
export const CLOSED_TTL_S = 1800;     // 30min

function unauthorized(request, env) {
  return request.headers.get('Authorization') !== `Bearer ${env.BEACON_TOKEN}`;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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
    const rec = await request.json();
    await env.SESSIONS.put(`session:${rec.slug}:${rec.id}`, JSON.stringify(rec), { expirationTtl: HEARTBEAT_TTL_S });
    return json({ ok: true }, 201);
  }

  if (method === 'GET' && url.pathname === '/list') {
    return json({ sessions: await readAll(env) });
  }

  return json({ error: 'not found' }, 404);
}
