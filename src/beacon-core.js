import { deriveProjectKey, projectName, slug } from './identity.js';
import { colorForProject, ENDED_RED } from './color.js';
import { detectEnvironment } from './environment.js';
import { oscTitle, oscBackground } from './osc.js';
import { isTrivialPrompt } from './tagger.js';

export function truncate(s) {
  return (s || '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

export async function runBeacon({ cmd, tool, text, deps }) {
  const { hook, gitRemote, hostname, envOverride, now, client, writeTty } = deps;
  const projectKey = deriveProjectKey({ cwd: hook.cwd, gitRemote });
  const name = projectName(projectKey);
  const projSlug = slug(name);
  const color = colorForProject(projectKey);
  const id = hook.session_id;

  if (cmd === 'start') {
    const record = {
      id, projectKey, projectName: name, slug: projSlug, color, tool,
      environment: detectEnvironment({ hostname, override: envOverride }),
      host: hostname, tab: hook.tab || '', note: '', firstPrompt: '',
      startedAt: now, lastSeen: now, status: 'active',
    };
    writeTty(oscBackground(color) + oscTitle(name));
    await client.flushQueue();
    await client.postSession(record);
    return;
  }

  if (cmd === 'prompt') {
    writeTty(oscTitle(`${name} · "${truncate(text)}"`));
    await client.patchSession({ slug: projSlug, id, patch: { lastSeen: now } });
    return;
  }

  if (cmd === 'tag') {
    if (isTrivialPrompt(text)) return;
    const label = deps.tagger ? await deps.tagger(text) : null;
    const note = label || truncate(text);
    if (label) writeTty(oscTitle(`${name} · ${label}`));
    await client.patchSession({ slug: projSlug, id, patch: { note, lastSeen: now } });
    return;
  }

  if (cmd === 'beat') {
    await client.patchSession({ slug: projSlug, id, patch: { lastSeen: now } });
    return;
  }

  if (cmd === 'end') {
    writeTty(oscBackground(ENDED_RED));
    await client.patchSession({ slug: projSlug, id, patch: { lastSeen: now }, status: 'closed' });
    return;
  }
}
