export function detectEnvironment({ hostname, override }) {
  if (override && override.trim()) return override.trim();
  return 'local';
}
