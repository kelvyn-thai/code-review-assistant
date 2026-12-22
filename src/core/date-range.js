const PRESET_DAYS = { today: 1, '3d': 3, '7d': 7 };
const DATE_FORMAT = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseLocalDate(text, label) {
  const match = DATE_FORMAT.exec(text ?? '');
  if (!match) throw new Error(`Custom range ${label} must be YYYY-MM-DD, got ${JSON.stringify(text)}`);
  const [y, m, d] = match.slice(1).map(Number);
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    throw new Error(`Custom range ${label} is not a valid date: ${text}`);
  }
  return date;
}

const seconds = (date) => date.getTime() / 1000;

export function resolveRange(preset, now, custom) {
  if (preset === 'custom') {
    if (!custom) throw new Error('A custom range needs {from, to} dates');
    const from = parseLocalDate(custom.from, 'from');
    const to = parseLocalDate(custom.to, 'to');
    if (to < from) throw new Error('Custom range end must not be before its start');
    to.setDate(to.getDate() + 1);
    return { oldest: seconds(from), latest: seconds(to) - 1 };
  }
  const days = preset === 'yesterday' ? 2 : PRESET_DAYS[preset];
  if (!days) throw new Error(`Unknown range preset: ${preset}`);
  const current = new Date(now);
  if (Number.isNaN(current.getTime())) throw new Error('now must be a Date or a timestamp');
  const start = new Date(current.getFullYear(), current.getMonth(), current.getDate() - (days - 1));
  if (preset === 'yesterday') {
    const today = new Date(current.getFullYear(), current.getMonth(), current.getDate());
    return { oldest: seconds(start), latest: seconds(today) - 1 };
  }
  return { oldest: seconds(start), latest: Math.floor(seconds(current)) };
}
