export const PALETTE = [
  '#1abc9c', '#2ecc71', '#3498db', '#9b59b6', '#f1c40f', '#e67e22', '#16a085',
  '#27ae60', '#2980b9', '#8e44ad', '#f39c12', '#d35400', '#7f8c8d', '#2c3e50',
];

export const ENDED_RED = '#c0392b';

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function colorForProject(projectKey) {
  return PALETTE[fnv1a(projectKey) % PALETTE.length];
}
