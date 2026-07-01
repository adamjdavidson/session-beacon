export function detectEnvironment({ hostname, override }) {
  if (override && override.trim()) return override.trim();
  if (hostname.endsWith('.local')) return 'local';
  const short = hostname.split('.')[0];
  return `vm:${short}`;
}
