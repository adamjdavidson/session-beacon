const TRIVIAL = new Set(['yes', 'no', 'ok', 'okay', 'continue', 'go', 'y', 'n', 'sure', 'thanks']);

export function isTrivialPrompt(text) {
  const t = (text || '').trim().toLowerCase();
  if (t.length <= 3) return true;
  return TRIVIAL.has(t);
}

export function cleanLabel(raw) {
  let s = (raw || '').trim().split('\n')[0].trim();
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();
  s = s.replace(/\.+$/, '').trim();
  s = s.replace(/\s+/g, ' ');
  s = s.split(' ').slice(0, 6).join(' ');
  if (s.length > 48) s = s.slice(0, 48).trim();
  return s;
}

const SYSTEM = 'Summarize the user\'s coding task as a short label of 3-6 words, action-first ' +
  '(e.g. "Editing knowledge-based architecture", "Building an agent monitoring system"). ' +
  'Output ONLY the label — no quotes, no punctuation, no preamble.';

export async function generateTag({ prompt, endpoint, token, model, fetchImpl, timeoutMs = 8000 }) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          model,
          max_tokens: 32,
          temperature: 0.2,
          messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }],
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res || !res.ok) return null;
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const label = cleanLabel(content || '');
    return label || null;
  } catch {
    return null;
  }
}
