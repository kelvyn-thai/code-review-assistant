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

const pathOf = (f) => (typeof f === 'string' ? f : f.path);
const firstMatch = (paths, re) => paths.find((p) => re.test(p));

function rules(paths, diffText) {
  const tsx = paths.filter((p) => REACT_FILE.test(p));
  return [
    ['review-codes-code-quality', () => {
      const p = paths.find(isSource);
      if (p) return `${p} is a source file, so check it against repo standards.`;
    }],
    ['review-codes-frontend-engineering', () => {
      const p = firstMatch(paths, FRONTEND_FILE);
      if (p) return `${p} is frontend code, so review state ownership and architecture.`;
    }],
    ['review-codes-security', () => {
      const p = firstMatch(paths, SECURITY_PATH);
      if (p) return `${p} looks like auth, session, token, route handler, middleware or env code.`;
      if (/dangerouslySetInnerHTML/.test(diffText)) return 'The diff uses dangerouslySetInnerHTML.';
    }],
    ['review-codes-react-hook-single-responsibility', () => {
      const p = firstMatch(paths, HOOK_PATH);
      if (p) return `${p} is a custom hook, so check it keeps one responsibility.`;
    }],
    ['review-codes-you-might-not-need-an-effect', () =>
      /useEffect/.test(diffText) ? 'The diff touches useEffect, so check each Effect is really needed.' : undefined],
    ['review-codes-avoid-conflicting-tailwind-classes', () =>
      tsx.length && /^[+-].*className/m.test(diffText) ? `className changed in ${tsx[0]}, so check for conflicting Tailwind classes.` : undefined],
    ['review-codes-bff-redundant-validation', () => {
      const p = firstMatch(paths, BFF_PATH);
      if (p) return `${p} is a BFF route handler, so check it does not repeat backend validation.`;
    }],
    ['review-codes-hook-first', () => {
      const p = tsx.find((x) => /form|section/i.test(x)) ?? (/useFormContext|FormProvider|useForm\(/.test(diffText) ? tsx[0] : undefined);
      if (p) return `${p} is form or section UI, so check state access is hook-first.`;
    }],
    ['review-codes-api-contract-models', () => {
      const p = firstMatch(paths, API_MODEL_PATH);
      if (p) return `${p} defines API calls or models, so check the contract types.`;
    }],
    ['review-codes-structure-module-feature', () => {
      const p = firstMatch(paths, MODULE_PATH);
      if (p) return `${p} is inside a module or feature folder, so check the folder structure.`;
    }],
  ];
}

const nameOf = (s) => (typeof s === 'string' ? s : s.name);

export function selectSkills({ files = [], available = [], profile = 'frontend', excluded = [], extra = [], diffText = '' }) {
  if (!PROFILES[profile]) throw new Error(`Unknown profile: ${profile}`);
  const paths = files.map(pathOf);
  const text = [diffText, ...files.map((f) => f.diff ?? '')].join('\n');
  const installed = new Set(available.map(nameOf));
  const dropped = new Set(excluded);
  const candidates = [];
  const docsOnly = !paths.some(isSource);
  for (const [skill, why] of docsOnly ? [] : rules(paths, text)) {
    const reason = why();
    if (reason) candidates.push({ skill, reason });
  }
  for (const skill of extra) {
    if (!candidates.some((c) => c.skill === skill)) candidates.push({ skill, reason: 'Added by your extra skills setting.' });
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
