const MR_PATH = /^\/(.+?)\/(?:-\/)?merge_requests\/(\d+)(?:\/(?:diffs|commits|pipelines))?\/?$/;
const HTTPS = 'https:';
const URL_CANDIDATE = /https?:\/\/[^\s<>|]+/g;
const TRAILING_PUNCTUATION = /[)\].,;:!?'"`*_~]+$/;

export function parseMrUrl(url) {
  if (typeof url !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const match = MR_PATH.exec(parsed.pathname);
  if (!match) return null;
  const [, projectPath, iidText] = match;
  if (projectPath.split('/').includes('-')) return null;
  const iid = Number(iidText);
  return {
    host: parsed.host,
    projectPath,
    iid,
    id: `${projectPath}!${iid}`,
    url: `${HTTPS}//${parsed.host}/${projectPath}/-/merge_requests/${iid}`,
  };
}

export function extractMrUrls(text, { host } = {}) {
  if (typeof text !== 'string') return [];
  const urls = [];
  const decoded = text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  for (const [candidate] of decoded.matchAll(URL_CANDIDATE)) {
    const mr = parseMrUrl(candidate.replace(TRAILING_PUNCTUATION, ''));
    if (!mr || (host && mr.host !== host)) continue;
    if (!urls.includes(mr.url)) urls.push(mr.url);
  }
  return urls;
}

export function dedupeMrs(mrs) {
  const seen = new Set();
  return mrs.filter((mr) => !seen.has(`${mr.host}|${mr.id}`) && seen.add(`${mr.host}|${mr.id}`));
}
