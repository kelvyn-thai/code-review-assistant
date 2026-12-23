import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROFILES, selectSkills } from '../src/core/skills.js';

const ALL = [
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
  'review-codes-comments',
  'review-codes-feature-qa',
  'review-codes-casl-authorization',
];

const names = (r) => r.selected.map((s) => s.skill);
const run = (paths, extra = {}) =>
  selectSkills({ files: paths.map((path) => ({ path })), available: ALL, profile: 'frontend', ...extra });

test('PROFILES exposes the frontend profile', () => {
  assert.ok(PROFILES.frontend);
});

test('code-quality runs for any changed source file, frontend-engineering only for frontend files', () => {
  assert.deepEqual(names(run(['src/a.tsx'])), ['review-codes-code-quality', 'review-codes-frontend-engineering']);
  assert.deepEqual(names(run(['scripts/build.py'])), ['review-codes-code-quality']);
  assert.deepEqual(names(run(['server/main.go', 'Makefile'])), ['review-codes-code-quality']);
});

test('frontend-engineering triggers on frontend extensions and on json under frontend paths', () => {
  const id = 'review-codes-frontend-engineering';
  for (const p of ['a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.mjs', 'a.cjs', 'a.css', 'a.scss', 'a.less', 'a.vue', 'a.svelte', 'a.html', 'src/data/x.json', 'app/x.json', 'pages/x.json', 'src/components/x.json', 'src/hooks/x.json']) {
    assert.ok(names(run([p])).includes(id), p);
  }
  for (const p of ['config/x.json', 'tsconfig.json', 'server/x.py']) assert.ok(!names(run([p])).includes(id), p);
});

test('a docs-only change selects nothing and says why', () => {
  for (const paths of [['README.md'], ['docs/a.mdx', 'notes.txt', 'img/logo.PNG', 'a.svg', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'Cargo.lock']]) {
    const r = run(paths, { diffText: '+useEffect' });
    assert.deepEqual(r.selected, []);
    assert.deepEqual(r.skipped, [{ skill: 'all review skills', reason: 'no source files changed' }]);
  }
});

test('one source file among docs restores the source rules', () => {
  assert.deepEqual(names(run(['README.md', 'src/a.ts'])), ['review-codes-code-quality', 'review-codes-frontend-engineering']);
});

test('a docs-only change still honors extra skills', () => {
  assert.deepEqual(names(run(['README.md'], { extra: ['review-codes-comments'] })), ['review-codes-comments']);
});

test('every selected item has a human reason', () => {
  const r = run(['src/auth/session.ts', 'src/hooks/useThing.ts'], { diffText: '+useEffect(() => {})' });
  for (const s of r.selected) assert.ok(s.reason && s.reason.length > 10, s.skill);
});

test('security triggers', () => {
  for (const p of ['src/auth/login.ts', 'src/lib/session.ts', 'src/utils/tokenStore.ts', 'app/api/users/route.ts', 'src/middleware.ts', '.env.local', 'pages/api/x.ts']) {
    assert.ok(names(run([p])).includes('review-codes-security'), p);
  }
  assert.ok(names(run(['src/a.tsx'], { diffText: '+<div dangerouslySetInnerHTML={{__html: x}} />' })).includes('review-codes-security'));
  assert.ok(!names(run(['src/a.tsx'])).includes('review-codes-security'));
});

test('hook skill triggers on hooks path or use* file names', () => {
  const id = 'review-codes-react-hook-single-responsibility';
  assert.ok(names(run(['src/hooks/data.ts'])).includes(id));
  assert.ok(names(run(['src/feature/useCart.tsx'])).includes(id));
  assert.ok(!names(run(['src/feature/user.ts'])).includes(id));
});

test('effect skill triggers on useEffect in diff text', () => {
  const id = 'review-codes-you-might-not-need-an-effect';
  assert.ok(names(run(['src/a.tsx'], { diffText: '+  useEffect(() => {' })).includes(id));
  assert.ok(!names(run(['src/a.tsx'], { diffText: '+  const a = 1' })).includes(id));
});

test('tailwind skill triggers on className change in tsx/jsx only', () => {
  const id = 'review-codes-avoid-conflicting-tailwind-classes';
  assert.ok(names(run(['src/a.tsx'], { diffText: '+<div className="p-2 p-4" />' })).includes(id));
  assert.ok(!names(run(['src/a.ts'], { diffText: '+const className = 1' })).includes(id));
  assert.ok(!names(run(['src/a.tsx'], { diffText: '+const a = 1' })).includes(id));
});

test('bff validation skill triggers on route handlers and pages/api', () => {
  const id = 'review-codes-bff-redundant-validation';
  assert.ok(names(run(['app/api/orders/route.ts'])).includes(id));
  assert.ok(names(run(['pages/api/orders.ts'])).includes(id));
  assert.ok(!names(run(['src/orders.ts'])).includes(id));
});

test('path-trigger skills: hook-first, api-contract-models, structure-module-feature', () => {
  assert.ok(names(run(['src/features/order/OrderForm.tsx'], { diffText: '+const f = useFormContext()' })).includes('review-codes-hook-first'));
  assert.ok(names(run(['src/services/order.api.ts'])).includes('review-codes-api-contract-models'));
  assert.ok(names(run(['src/types/order.ts'])).includes('review-codes-api-contract-models'));
  assert.ok(names(run(['src/features/order/index.ts'])).includes('review-codes-structure-module-feature'));
});

test('comments, feature-qa and casl are never auto-selected', () => {
  const r = run(['src/auth/session.ts', 'app/api/x/route.ts', 'src/hooks/useA.ts'], { diffText: '+// comment\n+useEffect\n+className' });
  for (const n of ['review-codes-comments', 'review-codes-feature-qa', 'review-codes-casl-authorization']) {
    assert.ok(!names(r).includes(n), n);
  }
});

test('extra adds those skills with a reason', () => {
  const r = run(['src/a.ts'], { extra: ['review-codes-comments'] });
  const c = r.selected.find((s) => s.skill === 'review-codes-comments');
  assert.ok(c && /extra|requested|configured/i.test(c.reason));
});

test('skills not installed go to skipped', () => {
  const r = selectSkills({
    files: [{ path: 'src/auth/a.ts' }],
    available: ['review-codes-code-quality'],
    profile: 'frontend',
    extra: ['review-codes-comments'],
  });
  assert.deepEqual(names(r), ['review-codes-code-quality']);
  const skipped = Object.fromEntries(r.skipped.map((s) => [s.skill, s.reason]));
  assert.equal(skipped['review-codes-frontend-engineering'], 'not installed');
  assert.equal(skipped['review-codes-security'], 'not installed');
  assert.equal(skipped['review-codes-comments'], 'not installed');
});

test('excluded removes skills entirely, including extra', () => {
  const r = run(['src/auth/a.ts'], { excluded: ['review-codes-security', 'review-codes-comments'], extra: ['review-codes-comments'] });
  assert.ok(!names(r).includes('review-codes-security'));
  assert.ok(!names(r).includes('review-codes-comments'));
  assert.ok(!r.skipped.some((s) => s.skill === 'review-codes-security'));
});

test('accepts string paths and a diff text on files', () => {
  const r = selectSkills({ files: ['src/auth/a.ts'], available: ALL, profile: 'frontend' });
  assert.ok(names(r).includes('review-codes-security'));
});

test('unknown profile throws', () => {
  assert.throws(() => selectSkills({ files: [], available: ALL, profile: 'backend' }), /profile/i);
});

test('no duplicates when extra repeats an auto skill', () => {
  const r = run(['src/a.ts'], { extra: ['review-codes-code-quality'] });
  assert.equal(names(r).filter((n) => n === 'review-codes-code-quality').length, 1);
});

test('each selected skill lists the changed files it applies to', () => {
  const diffText = [
    'diff --git a/src/modules/order/Step.tsx b/src/modules/order/Step.tsx', '+  useEffect(() => {}, []);',
    'diff --git a/src/modules/order/Step.test.tsx b/src/modules/order/Step.test.tsx', "+it('renders', () => {});",
    'diff --git a/README.md b/README.md', '+docs',
  ].join('\n');
  const r = run(['src/modules/order/Step.tsx', 'src/modules/order/Step.test.tsx', 'README.md'], { diffText });
  const files = Object.fromEntries(r.selected.map((s) => [s.skill, s.files]));
  assert.deepEqual(files['review-codes-code-quality'], ['src/modules/order/Step.tsx', 'src/modules/order/Step.test.tsx']);
  for (const skill of ['review-codes-frontend-engineering', 'review-codes-you-might-not-need-an-effect', 'review-codes-structure-module-feature']) {
    assert.deepEqual(files[skill], ['src/modules/order/Step.tsx'], skill);
  }
  for (const s of r.selected) assert.ok(s.reason === 'The diff touches useEffect, so check each Effect is really needed.' || s.reason.includes(s.files[0]), s.reason);
});

test('a skill whose rule matches only another file is not assigned to this one', () => {
  const diffText = ['diff --git a/src/a.tsx b/src/a.tsx', '+const x = 1;', 'diff --git a/src/b.tsx b/src/b.tsx', '+useEffect(() => {});'].join('\n');
  const effect = run(['src/a.tsx', 'src/b.tsx'], { diffText }).selected.find((s) => s.skill === 'review-codes-you-might-not-need-an-effect');
  assert.deepEqual(effect.files, ['src/b.tsx']);
});

test('a change to test files only gets the general quality review', () => {
  assert.deepEqual(names(run(['src/modules/order/Step.test.tsx'], { diffText: '+useEffect' })), ['review-codes-code-quality']);
});

test('a file is not given the diff of another file whose path merely contains its own', () => {
  const diffText = ['diff --git a/src/Form.ts b/src/Form.ts', '+const x = 1;', 'diff --git a/src/Form.tsx b/src/Form.tsx', '+useEffect(() => {});'].join('\n');
  const effect = run(['src/Form.ts', 'src/Form.tsx'], { diffText }).selected.find((s) => s.skill === 'review-codes-you-might-not-need-an-effect');
  assert.deepEqual(effect.files, ['src/Form.tsx']);
});
