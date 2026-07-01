import { writeFileSync } from 'node:fs';

export function oscTitle(title) {
  const safe = String(title).replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  return `\x1b]2;${safe}\x07`;
}

export function oscBackground(hex) {
  return `\x1b]11;${hex}\x07`;
}

export function writeTty(seq) {
  try {
    writeFileSync('/dev/tty', seq);
  } catch {
    // No controlling terminal (non-interactive) — silently skip.
  }
}
