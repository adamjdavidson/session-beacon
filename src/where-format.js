export function formatWhereTable(sessions) {
  if (!sessions.length) return 'No live sessions for that project.';
  return sessions.map((s) => {
    const closed = s.status === 'closed' ? ' [closed]' : '';
    return `${s.environment}\t${s.tab}\t${s.tool}\t${s.note || '(no note yet)'}\t${s.lastSeen}${closed}`;
  }).join('\n');
}
