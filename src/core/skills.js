export const PROFILES = {
  frontend: {
    label: 'Frontend (React / Next.js)',
    skills: [
      'review-codes-code-quality',
      'review-codes-frontend-engineering',
      'review-codes-security',
      'review-codes-react-hook-single-responsibility',
      'review-codes-you-might-not-need-an-effect',
      'review-codes-avoid-conflicting-tailwind-classes',
      'review-codes-bff-redundant-validation',
      'review-codes-hook-first',
      'review-codes-api-contract-models',
      'review-codes-structure-module-feature',
    ],
  },
};

const SECURITY_PATH = /auth(?!or)|session|token|jwt|oauth|login|middleware|(^|\/)\.env|(^|\/)app\/api\/|(^|\/)pages\/api\/|(^|\/)route\.[jt]sx?$/i;
const HOOK_PATH = /(^|\/)hooks\/|(^|\/)use[A-Z][^/]*\.[jt]sx?$/;
const BFF_PATH = /(^|\/)app\/api\/.*route\.[jt]sx?$|(^|\/)pages\/api\//;
const REACT_FILE = /\.[jt]sx$/;
const API_MODEL_PATH = /(^|\/)(services|api|models|types|dto|schemas)\/|\.(api|dto|model|schema)\.[jt]s$/;
const MODULE_PATH = /(^|\/)(modules|features)\//;

const NON_SOURCE = /\.(md|mdx|txt|png|jpe?g|gif|svg|webp|ico|lock)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml)$/i;
const FRONTEND_FILE = /\.([cm]?[jt]sx?|css|scss|less|vue|svelte|html)$|(^|\/)(src|app|pages|components|hooks)\/.*\.json$/;

const isSource = (p) => !NON_SOURCE.test(p);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\//;

const pathOf = (f) => (typeof f === 'string' ? f : f.path);

// Each rule returns the changed files it applies to and a reason naming the first one.
function rules(paths, diffOf) {
  // Test files get the general quality review only; the specialised rules are about production code.
  const code = paths.filter((p) => !TEST_FILE.test(p));
  const tsx = code.filter((p) => REACT_FILE.test(p));
  const by = (re) => code.filter((p) => re.test(p));
  const inDiff = (list, re) => list.filter((p) => re.test(diffOf(p)));
  return [
    ['review-codes-code-quality', paths.filter(isSource), (p) => `${p} is a source file, so check it against repo standards.`],
    ['review-codes-frontend-engineering', by(FRONTEND_FILE), (p) => `${p} is frontend code, so review state ownership and architecture.`],
    ['review-codes-security', [...new Set([...by(SECURITY_PATH), ...inDiff(code, /dangerouslySetInnerHTML/)])],
      (p) => (SECURITY_PATH.test(p) ? `${p} looks like auth, session, token, route handler, middleware or env code.` : 'The diff uses dangerouslySetInnerHTML.')],
    ['review-codes-react-hook-single-responsibility', by(HOOK_PATH), (p) => `${p} is a custom hook, so check it keeps one responsibility.`],
    ['review-codes-you-might-not-need-an-effect', inDiff(code, /useEffect/), () => 'The diff touches useEffect, so check each Effect is really needed.'],
    ['review-codes-avoid-conflicting-tailwind-classes', inDiff(tsx, /^[+-].*className/m), (p) => `className changed in ${p}, so check for conflicting Tailwind classes.`],
    ['review-codes-bff-redundant-validation', by(BFF_PATH), (p) => `${p} is a BFF route handler, so check it does not repeat backend validation.`],
    ['review-codes-hook-first', [...new Set([...tsx.filter((x) => /form|section/i.test(x)), ...inDiff(tsx, /useFormContext|FormProvider|useForm\(/)])],
      (p) => `${p} is form or section UI, so check state access is hook-first.`],
    ['review-codes-api-contract-models', by(API_MODEL_PATH), (p) => `${p} defines API calls or models, so check the contract types.`],
    ['review-codes-structure-module-feature', by(MODULE_PATH), (p) => `${p} is inside a module or feature folder, so check the folder structure.`],
  ];
}

const nameOf = (s) => (typeof s === 'string' ? s : s.name);

export function selectSkills({ files = [], available = [], profile = 'frontend', excluded = [], extra = [], diffText = '' }) {
  if (!PROFILES[profile]) throw new Error(`Unknown profile: ${profile}`);
  const paths = files.map(pathOf);
  const text = [diffText, ...files.map((f) => f.diff ?? '')].join('\n');
  // A file's own part of the diff. Without per-file headers the whole diff counts for every file.
  const chunks = text.split(/^(?=diff --git )/m);
  const headed = chunks.some((c) => c.startsWith('diff --git '));
  const own = (c, p) => {
    const head = c.slice(0, c.indexOf('\n'));
    return head.endsWith(` b/${p}`) || head.includes(` a/${p} `);
  };
  const diffOf = (p) => (headed ? chunks.filter((c) => c.startsWith('diff --git ') && own(c, p)).join('\n') : text);
  const installed = new Set(available.map(nameOf));
  const dropped = new Set(excluded);
  const candidates = [];
  const docsOnly = !paths.some(isSource);
  for (const [skill, matched, why] of docsOnly ? [] : rules(paths, diffOf)) {
    if (matched.length) candidates.push({ skill, reason: why(matched[0]), files: matched });
  }
  for (const skill of extra) {
    if (!candidates.some((c) => c.skill === skill)) candidates.push({ skill, reason: 'Added by your extra skills setting.', files: paths.filter(isSource) });
  }
  const selected = [];
  const skipped = docsOnly ? [{ skill: 'all review skills', reason: 'no source files changed' }] : [];
  for (const c of candidates) {
    if (dropped.has(c.skill)) continue;
    if (installed.has(c.skill)) selected.push(c);
    else skipped.push({ skill: c.skill, reason: 'not installed' });
  }
  return { selected, skipped };
}
