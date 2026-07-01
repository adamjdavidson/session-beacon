export function normalizeRemote(url) {
  let s = url.trim();
  s = s.replace(/^\w+:\/\//, '');        // strip protocol
  s = s.replace(/^[^@]+@/, '');           // strip user@
  // scp-style "host:path" -> "host/path", but keep "host:port/path" intact.
  s = s.replace(/^([^/:]+):(?!\d+(?:\/|$))/, '$1/');
  s = s.replace(/\/+$/, '');              // strip trailing slashes
  s = s.replace(/\.git$/, '');            // strip trailing .git
  s = s.replace(/\/+$/, '');              // strip any slashes left after .git strip
  return s;
}

function basename(p) {
  const parts = p.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1];
}

export function deriveProjectKey({ cwd, gitRemote }) {
  if (gitRemote && gitRemote.trim()) return normalizeRemote(gitRemote);
  return basename(cwd);
}

export function projectName(projectKey) {
  return basename(projectKey);
}

export function slug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
