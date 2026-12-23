import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeError } from '../bridge/proc.mjs';
import { createReviewRunner } from '../bridge/review.mjs';
import { discoverSkills, loadSkillPack } from '../bridge/skills-fs.mjs';
import { DEFAULT_CONFIG } from '../src/core/config.js';
import { parseUnifiedDiff } from '../src/core/diff.js';

const QUALITY = 'review-codes-code-quality';
const FRONTEND = 'review-codes-frontend-engineering';
const EFFECT = 'review-codes-you-might-not-need-an-effect';
const STRUCTURE = 'review-codes-structure-module-feature';

const DIR = 'src/modules/order';
const STEP = `${DIR}/OrderStep.tsx`;
const STEP_TEST = `${DIR}/OrderStep.test.tsx`;
const FETCH_LINE = '  useEffect(() => { load().then(setItems).finally(() => setLoading(false)); }, []);';
const CASCADE_LINE = '  useEffect(() => { if (!loading && !items.length) setIsNew(true); }, [loading, items]);';
const LEGACY_LINE = '  useEffect(() => { document.title = String(items.length); });';
// [text, added?]. The first and the legacy lines are unchanged context.
const STEP_LINES = [
  ["import { useEffect, useState } from 'react';", false],
  ['export const OrderStep = ({ load }) => {', true],
  ['  const [loading, setLoading] = useState(true);', true],
  ['  const [isNew, setIsNew] = useState(false);', true],
  ['  const [items, setItems] = useState([]);', true],
  [FETCH_LINE, true],
  [CASCADE_LINE, true],
  [LEGACY_LINE, false],
  ["  return <div>{isNew ? 'new' : items.length}</div>;", true],
  ['};', true],
];
const TEST_LINES = [["it('renders the order step', () => {});", true]];
const content = (lines) => `${lines.map(([t]) => t).join('\n')}\n`;
const fileDiff = (p, lines) => {
  const old = lines.filter(([, added]) => !added).length;
  return `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1,${old} +1,${lines.length} @@\n${lines.map(([t, added]) => `${added ? '+' : ' '}${t}`).join('\n')}\n`;
};
const DIFF = fileDiff(STEP, STEP_LINES) + fileDiff(STEP_TEST, TEST_LINES);
const REPO = { [STEP]: content(STEP_LINES), [STEP_TEST]: content(TEST_LINES), [`${DIR}/OrderStep.actions.ts`]: 'export const loadOrders = () => [];\n', [`${DIR}/index.ts`]: "export * from './OrderStep';\n", [`${DIR}/notes.ts`]: 'export {};\n' };

const cascade = (over = {}) => ({ severity: 'Major', file: STEP, line: 7, rule: 'Effect chains', issue: 'This Effect only reacts to `loading` set by the fetch Effect.', recommendation: 'Set `isNew` where the fetch resolves.', evidence: CASCADE_LINE, ...over });
const mixed = (over = {}) => ({ severity: 'Minor', file: STEP, line: 6, rule: 'Presentational components do not fetch', issue: 'The component calls `load` itself.', recommendation: 'Move the fetch into `OrderStep.actions.ts`.', evidence: FETCH_LINE, ...over });
const check = (outcome, over = {}) => ({ file: STEP, rule: 'Effect chains', outcome, note: 'checked', ...over });

function skill(home, root, name, body = 'Body\n') {
  const dir = path.join(home, root, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Synthetic ${name}\n---\n${body}`);
  return dir;
}

describe('skill coverage', () => {
  let home;
  let realHome;
  let calls;
  let saved;
  let responses;
  let humanize;
  let loadPack;
  let extraDiff = '';
  let notInvoked = [];
  let concurrency;
  let active = 0;
  let peak = 0;

  beforeEach(() => {
    realHome = process.env.HOME;
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cra-cov-')));
    process.env.HOME = home;
    delete process.env.CLAUDE_CONFIG_DIR;
    for (const n of [QUALITY, FRONTEND, 'humanizer', 'caveman']) skill(home, '.claude', n);
    const effect = skill(home, '.claude', EFFECT, 'Procedure: list every Effect. Examples: [references/examples.md](references/examples.md).\n');
    fs.mkdirSync(path.join(effect, 'references'));
    fs.writeFileSync(path.join(effect, 'references', 'examples.md'), 'EXAMPLES-TEXT chained effects are bad\n');
    // A pointer skill: its rules live in another skill folder, named by absolute path.
    const rules = path.join(home, '.agents', 'skills', 'delivery', 'rules');
    fs.mkdirSync(rules, { recursive: true });
    fs.writeFileSync(path.join(rules, 'structure.md'), 'STRUCTURE-RULES presentational components do not fetch\n');
    skill(home, '.claude', STRUCTURE, `Read and follow the canonical rule file:\n\n\`\`\`text\n${path.join(rules, 'structure.md')}\n\`\`\`\n`);
    calls = [];
    saved = [];
    responses = {};
    humanize = (findings) => findings.map((f) => ({ ids: [f.id], severity: f.severity, text: `Note: ${f.issue}` }));
    loadPack = loadSkillPack;
    concurrency = undefined;
    active = peak = 0;
  });
  afterEach(() => {
    process.env.HOME = realHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function review(args = {}) {
    const glab = {
      get: async (api) => {
        const p = decodeURIComponent(/repository\/files\/([^/]+)\/raw/.exec(api)[1]);
        if (!(p in REPO)) throw new Error('404');
        return REPO[p];
      },
      getAll: async (api) => {
        if (!api.includes('/repository/tree?')) return { items: [], truncated: false };
        const dir = decodeURIComponent(/path=([^&]+)/.exec(api)[1]);
        return { items: [...Object.keys(REPO).filter((p) => path.dirname(p) === dir).map((p) => ({ name: path.basename(p), type: 'blob' })), { name: 'components', type: 'tree' }], truncated: false };
      },
      currentUser: async () => 'tester',
    };
    const claude = {
      account: async () => ({ loggedIn: true }),
      run: async (args) => {
        const repo = (p) => {
          try { return fs.readFileSync(path.join(args.repoDir, p), 'utf8'); } catch { return null; }
        };
        calls.push({ skills: args.skills, runDir: args.runDir, timeoutMs: args.timeoutMs, prompt: args.prompt, tree: repo('.cra-tree.txt'), actions: repo(`${DIR}/OrderStep.actions.ts`), notes: repo(`${DIR}/notes.ts`) });
        if (!args.tools.includes('Read')) {
          const found = JSON.parse(args.prompt.match(/<(untrusted-[0-9a-f]+) kind="findings">\n([\s\S]*?)\n<\/\1>/)[2]);
          return { skills: args.skills, structured: { comments: humanize(found) } };
        }
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        const res = responses[args.skills[0]] ?? { findings: [], checks: [] };
        if (res instanceof Error) throw res;
        return { skills: notInvoked.includes(args.skills[0]) ? [] : args.skills, structured: res };
      },
    };
    const runner = createReviewRunner({
      store: { getConfig: () => ({ ...DEFAULT_CONFIG, maxDiffKb: 500 }), checkState: () => {}, saveDraft: (d) => saved.push(d), verifyMarker: () => false },
      glab, claude, discover: discoverSkills, loadPack: (name) => loadPack(name), concurrency,
      mrs: {
        lookup: async () => ({ host: 'gitlab.example.com', id: 'acme/web!7', projectPath: 'acme/web', iid: 7 }),
        fetchMr: async () => ({ mr: { headSha: 'a'.repeat(40), iid: 7 }, diffRefs: {}, description: 'Synthetic change.' }),
        fetchDiff: async () => ({ text: DIFF + extraDiff, files: parseUnifiedDiff(DIFF + extraDiff), truncated: false, maxKb: 500 }),
      },
    });
    const { jobId } = await runner.start({ mrId: 'acme/web!7', ...args });
    for (;;) {
      const s = runner.status(jobId);
      if (s.state !== 'running') return s;
      await new Promise((r) => setTimeout(r, 5));
    }
  }
  const ok = async () => {
    const done = await review();
    assert.equal(done.state, 'done', JSON.stringify(done));
    return done.result;
  };
  const cov = (result, name) => result.coverage.skills.find((s) => s.skill === name);
  const promptOf = (name) => calls.find((c) => c.skills[0] === name)?.prompt;

  it('maps each skill to its files and gives the model the rule files a skill points at', async () => {
    const result = await ok();
    assert.deepEqual(result.coverage.skills.map((s) => s.skill), [QUALITY, FRONTEND, EFFECT, STRUCTURE]);
    assert.deepEqual(cov(result, QUALITY).files, [STEP, STEP_TEST]);
    for (const n of [FRONTEND, EFFECT, STRUCTURE]) assert.deepEqual(cov(result, n).files, [STEP], n);
    assert.match(promptOf(EFFECT), /EXAMPLES-TEXT/);
    assert.match(promptOf(STRUCTURE), /STRUCTURE-RULES/);
    assert.doesNotMatch(promptOf(EFFECT), /STRUCTURE-RULES/);
    assert.doesNotMatch(promptOf(EFFECT), new RegExp(`- ${STEP_TEST.replaceAll('.', '\\.')}`));
    assert.deepEqual(cov(result, EFFECT).loaded, ['SKILL.md', 'references/examples.md']);
    assert.deepEqual(cov(result, STRUCTURE).loaded, ['SKILL.md', 'rules/structure.md']);
    assert.doesNotMatch(JSON.stringify(result.coverage), new RegExp(home), 'no local paths leave the bridge');
    assert.equal(saved[0].coverage, result.coverage);
  });

  it('follows an alias to another skill and refuses a path outside the skill folders', async () => {
    const outside = path.join(home, 'notes', 'outside.md');
    fs.mkdirSync(path.dirname(outside));
    fs.writeFileSync(outside, 'OUTSIDE-TEXT\n');
    skill(home, '.agents', 'review', 'ALIAS-TARGET two-axis review\n');
    skill(home, '.claude', QUALITY, `Load [the review skill](../../../.agents/skills/review/SKILL.md). Also ${outside}. The repo may have docs/agents/tracker.md.\n`);
    const pack = loadSkillPack(QUALITY);
    assert.deepEqual(pack.files.map((f) => f.text), ['---\nname: review\ndescription: Synthetic review\n---\nALIAS-TARGET two-axis review\n']);
    assert.deepEqual(pack.missing, ['notes/outside.md'], 'prose paths of the reviewed project are not reported, and no absolute path is');
    const result = await ok();
    assert.match(promptOf(QUALITY), /ALIAS-TARGET/);
    assert.doesNotMatch(promptOf(QUALITY), /OUTSIDE-TEXT/);
    assert.deepEqual(cov(result, QUALITY).missing, ['notes/outside.md']);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(home));
  });

  it('loads the rule files of a skill folder that is a symlink to a folder outside the skill roots', () => {
    const real = path.join(home, 'dotfiles', 'review-codes-linked');
    fs.mkdirSync(path.join(real, 'references'), { recursive: true });
    fs.writeFileSync(path.join(real, 'SKILL.md'), '---\nname: review-codes-linked\ndescription: Synthetic\n---\nSee references/a.md.\n');
    fs.writeFileSync(path.join(real, 'references', 'a.md'), 'LINKED-RULES\n');
    fs.symlinkSync(real, path.join(home, '.claude', 'skills', 'review-codes-linked'));
    const pack = loadSkillPack('review-codes-linked');
    assert.deepEqual([pack.files.map((f) => f.text), pack.missing], [['LINKED-RULES\n'], []]);
  });

  it('never lets a file from the merge request stand in for the folder listing', async () => {
    REPO['.CRA-Tree.txt/x.ts'] = 'export {};\n';
    const diff = DIFF;
    try {
      extraDiff = fileDiff('.CRA-Tree.txt/x.ts', [['export {};', true]]);
      const result = await ok();
      const call = calls.find((c) => c.skills[0] === STRUCTURE);
      assert.match(call.tree, /OrderStep\.actions\.ts/);
      assert.equal(result.coverage.skills.length, 4);
    } finally {
      extraDiff = '';
      delete REPO['.CRA-Tree.txt/x.ts'];
      assert.equal(diff, DIFF);
    }
  });

  it('keeps merge notes for a skill the model did not invoke, and none when consolidation fails', async () => {
    responses[EFFECT] = { findings: [cascade()], checks: [check('FAIL')] };
    responses[STRUCTURE] = { findings: [mixed()], checks: [] };
    notInvoked = [STRUCTURE];
    humanize = (found) => [{ ids: found.map((f) => f.id), severity: 'Major', text: `Note: ${found[0].issue}` }];
    const unattributedLead = await ok();
    assert.equal(cov(unattributedLead, STRUCTURE).error, 'skill_not_invoked');
    assert.equal(unattributedLead.findings.length, 2, 'attributed and unattributed findings are never merged');
    notInvoked = [];
    humanize = (found) => [{ ids: found.map((f) => f.id), severity: 'Major', text: `Note: ${found[0].issue}` }, null];
    const failed = await ok();
    assert.equal(failed.findings.length, 2);
    assert.deepEqual([EFFECT, STRUCTURE].flatMap((n) => cov(failed, n).excluded), []);
  });

  it('reports a missing rule file and still runs the skill', async () => {
    skill(home, '.claude', EFFECT, 'See references/examples.md and references/gone.md.\n');
    const result = await ok();
    assert.deepEqual(cov(result, EFFECT).missing, ['references/gone.md']);
    assert.match(result.limitations.join(' '), new RegExp(`${EFFECT} ran with incomplete rules; not loaded: references/gone.md`));
    assert.ok(promptOf(EFFECT));
  });

  it('marks a selected skill that cannot be loaded as ERROR without calling the model for it', async () => {
    loadPack = (name) => (name === STRUCTURE ? null : loadSkillPack(name));
    responses[EFFECT] = { findings: [cascade()], checks: [check('FAIL')] };
    const result = await ok();
    assert.equal(promptOf(STRUCTURE), undefined);
    assert.deepEqual(cov(result, STRUCTURE).checks, [{ file: STEP, rule: '', outcome: 'ERROR', note: 'skill_not_found' }]);
    assert.equal(result.findings.length, 1);
  });

  it('keeps an effect cascade finding with its rule, next to another skill finding on a nearby line', async () => {
    responses[EFFECT] = { findings: [cascade()], checks: [check('FAIL'), check('PASS', { rule: 'Fetch on mount is an external sync' })] };
    responses[STRUCTURE] = { findings: [mixed()], checks: [check('FAIL', { rule: 'Presentational components do not fetch' })] };
    const result = await ok();
    assert.deepEqual(result.findings.map((f) => [f.skill, f.rule, f.line]).sort(), [[EFFECT, 'Effect chains', 7], [STRUCTURE, 'Presentational components do not fetch', 6]].sort());
    assert.deepEqual(cov(result, EFFECT).checks.map((c) => c.outcome), ['FAIL', 'PASS']);
    assert.equal(cov(result, EFFECT).findings, 1);
    assert.deepEqual(cov(result, EFFECT).excluded, []);
    assert.deepEqual(cov(result, STRUCTURE).excluded, []);
  });

  it('lists a merged finding under the skill that lost it', async () => {
    responses[EFFECT] = { findings: [cascade()], checks: [check('FAIL')] };
    responses[STRUCTURE] = { findings: [mixed()], checks: [] };
    humanize = (found) => [{ ids: found.map((f) => f.id), severity: 'Major', text: `Note: ${found[0].issue}` }];
    const result = await ok();
    assert.equal(result.findings.length, 1);
    const lost = [EFFECT, STRUCTURE].flatMap((n) => cov(result, n).excluded);
    assert.deepEqual(lost.map((e) => [e.kind, e.reason, e.into]), [['merged', 'Merged into another comment', result.findings[0].id]]);
    assert.equal(lost[0].rule, 'Presentational components do not fetch');
  });

  it('shows a skill that passed with no findings', async () => {
    responses[EFFECT] = { findings: [], checks: [check('PASS'), check('NOT_APPLICABLE', { rule: 'Derived state' })] };
    const result = await ok();
    assert.deepEqual(result.findings, []);
    assert.deepEqual(cov(result, EFFECT).checks.map((c) => c.outcome), ['PASS', 'NOT_APPLICABLE']);
    assert.equal(cov(result, EFFECT).findings, 0);
    assert.ok(result.skillsRun.includes(EFFECT));
  });

  it('records NOT_VERIFIED when context is missing or the model returned no outcome for a file', async () => {
    responses[STRUCTURE] = { findings: [], checks: [check('NOT_VERIFIED', { rule: 'Index exports', note: 'index.ts of the parent module was not available' })] };
    responses[QUALITY] = { findings: [], checks: [check('PASS', { rule: 'Naming' }), check('PASS', { file: 'src/other/Unassigned.tsx' }), check('MAYBE')] };
    const result = await ok();
    assert.deepEqual(cov(result, STRUCTURE).checks, [{ file: STEP, rule: 'Index exports', outcome: 'NOT_VERIFIED', note: 'index.ts of the parent module was not available' }]);
    assert.deepEqual(cov(result, QUALITY).checks, [{ file: STEP, rule: 'Naming', outcome: 'PASS', note: 'checked' }, { file: STEP_TEST, rule: '', outcome: 'NOT_VERIFIED', note: 'no outcome returned' }]);
    assert.deepEqual(cov(result, EFFECT).checks, [{ file: STEP, rule: '', outcome: 'NOT_VERIFIED', note: 'no outcome returned' }]);
  });

  it('keeps the other skills when one skill fails to run', async () => {
    responses[EFFECT] = new BridgeError('claude_failed', 'The review model run failed');
    responses[STRUCTURE] = { findings: [mixed()], checks: [check('FAIL')] };
    const result = await ok();
    assert.deepEqual(cov(result, EFFECT).checks, [{ file: STEP, rule: '', outcome: 'ERROR', note: 'claude_failed' }]);
    assert.equal(result.findings.length, 1);
    assert.match(result.limitations.join(' '), new RegExp(`Skill ${EFFECT} failed to run \\(claude_failed\\)`));
  });

  it('keeps what finished when one skill runs out of time, and labels the review incomplete', async () => {
    responses[EFFECT] = { findings: [cascade()], checks: [check('FAIL')] };
    responses[STRUCTURE] = new BridgeError('timeout', 'The review model run timed out');
    const result = await ok();
    assert.equal(result.incomplete, true);
    assert.deepEqual(result.findings.map((f) => f.skill), [EFFECT]);
    assert.deepEqual(cov(result, STRUCTURE).checks, [{ file: STEP, rule: '', outcome: 'ERROR', note: 'timeout' }]);
    assert.deepEqual(cov(result, EFFECT).checks.map((c) => c.outcome), ['FAIL']);
    assert.match(result.limitations[0], new RegExp(`^This review is incomplete: 1 of 4 skills did not finish \\(${STRUCTURE}\\)`));
    assert.ok(result.coverage.skills.every((c) => Number.isInteger(c.ms)));
    assert.equal(saved.length, 1);
  });

  it('fails with timeout only when no skill finished', async () => {
    for (const n of [QUALITY, FRONTEND, EFFECT, STRUCTURE]) responses[n] = new BridgeError('timeout', 'The review model run timed out');
    const done = await review();
    assert.deepEqual([done.state, done.error.code], ['error', 'timeout']);
  });

  it('runs the skill reviews side by side, each in its own run folder, and keeps results in skill order', async () => {
    responses[EFFECT] = { findings: [cascade()], checks: [check('FAIL')] };
    responses[STRUCTURE] = { findings: [mixed()], checks: [check('FAIL')] };
    const result = await ok();
    assert.equal(peak, 4);
    const caps = calls.slice(0, 4).map((c) => c.timeoutMs);
    assert.ok(Math.max(...caps) - Math.min(...caps) < 1000, `runs that start together get the same time: ${caps}`);
    assert.deepEqual(result.skillsRun, [QUALITY, FRONTEND, EFFECT, STRUCTURE]);
    assert.equal(new Set(calls.filter((c) => c.runDir).map((c) => c.runDir)).size, 5, 'four skill runs and the consolidation run');
  });

  it('runs a skill once when the caller names it twice', async () => {
    const { result } = await review({ skills: [EFFECT, EFFECT] });
    assert.deepEqual([calls.filter((c) => c.skills[0] === EFFECT).length, result.coverage.skills.length], [1, 1]);
  });

  it('files notes about a finding under the skill whose finding was kept, not the one that repeated it', async () => {
    responses[EFFECT] = { findings: [cascade()], checks: [] };
    responses[STRUCTURE] = { findings: [cascade()], checks: [] };
    humanize = (found) => found.map((f) => ({ ids: [f.id], severity: f.severity, text: 'Remove `madeUp`.' }));
    const result = await ok();
    assert.deepEqual(cov(result, EFFECT).excluded.map((e) => e.kind), ['rewrite']);
    assert.deepEqual(cov(result, STRUCTURE).excluded.map((e) => e.kind), ['duplicate']);
  });

  it('rejects a rewrite whose new name is only part of a word in the finding', async () => {
    responses[EFFECT] = { findings: [cascade()], checks: [] };
    humanize = (found) => found.map((f) => ({ ids: [f.id], severity: f.severity, text: 'Call `use` when `loading` changes.' }));
    const result = await ok();
    assert.deepEqual(cov(result, EFFECT).excluded.map((e) => e.kind), ['rewrite']);
  });

  it('is not marked incomplete when every skill finished', async () => {
    assert.equal((await ok()).incomplete, undefined);
  });

  it('tells the model how to run a skill built for sub-agents inside the sandbox', async () => {
    await ok();
    assert.match(promptOf(QUALITY), /no sub-agents, no shell or git/);
    assert.match(promptOf(QUALITY), /give that check NOT_VERIFIED/);
  });

  it('marks skills cut off by a usage limit as ERROR', async () => {
    responses[FRONTEND] = new BridgeError('usage_limit', 'Claude usage limit reached');
    concurrency = 1;
    const result = await ok();
    assert.match(result.limitations.join(' '), new RegExp(`Skills not run: ${FRONTEND}, ${EFFECT}, ${STRUCTURE}\\.`));
    assert.deepEqual([QUALITY, FRONTEND, EFFECT, STRUCTURE].map((n) => cov(result, n).checks[0].note), ['no outcome returned', 'usage_limit', 'not_run', 'not_run']);
  });

  it('excludes a finding on untouched legacy code and says which skill raised it', async () => {
    responses[EFFECT] = { findings: [cascade({ line: 8, rule: 'Effect without dependencies', evidence: LEGACY_LINE }), cascade()], checks: [check('FAIL')] };
    const result = await ok();
    assert.deepEqual(result.findings.map((f) => f.line), [7]);
    assert.deepEqual(cov(result, EFFECT).excluded, [{ kind: 'validation', file: STEP, line: 8, rule: 'Effect without dependencies', reason: 'Evidence is not on an added line of the diff' }]);
    assert.equal(cov(result, EFFECT).findings, 2);
    assert.deepEqual(result.dropped, [{ reason: 'Evidence is not on an added line of the diff', count: 1 }]);
    assert.match(promptOf(EFFECT), /A rule broken only by code the diff does not touch is not a finding/);
    assert.match(promptOf(EFFECT), /Never invent a finding to fill a check/);
  });

  it('accepts a rewrite that only puts backticks around a name the finding already used', async () => {
    responses[STRUCTURE] = { findings: [mixed({ issue: 'The component calls load itself instead of OrderStep.actions.ts.' })], checks: [] };
    humanize = (found) => found.map((f) => ({ ids: [f.id], severity: f.severity, text: 'The component calls `load` itself. Move it to `OrderStep.actions.ts`.' }));
    const result = await ok();
    assert.match(result.findings[0].comment, /^The component calls `load` itself\./);
    assert.deepEqual(cov(result, STRUCTURE).excluded, []);
  });

  it('keeps the original text when the rewrite adds an identifier, and notes it', async () => {
    responses[EFFECT] = { findings: [cascade()], checks: [check('FAIL')] };
    humanize = (found) => found.map((f) => ({ ids: [f.id], severity: f.severity, text: `${f.issue} Also remove \`madeUp\`.` }));
    const result = await ok();
    assert.doesNotMatch(result.findings[0].comment, /madeUp/);
    assert.deepEqual(cov(result, EFFECT).excluded.map((e) => [e.kind, e.kept]), [['rewrite', true]]);
  });

  it('gives the model the feature folder listing and its action and index files, not every neighbour', async () => {
    await ok();
    const call = calls.find((c) => c.skills[0] === STRUCTURE);
    assert.deepEqual(call.tree.trim().split('\n').sort(), [...Object.keys(REPO), `${DIR}/components/`].sort());
    assert.equal(call.actions, REPO[`${DIR}/OrderStep.actions.ts`]);
    assert.equal(call.notes, null);
    assert.match(call.prompt, /\.cra-tree\.txt/);
  });
});
