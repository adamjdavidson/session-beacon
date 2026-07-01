import { writeFileSync } from 'node:fs';

export function oscTitle(title) {
  return `\x1b]2;${title}\x07`;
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
