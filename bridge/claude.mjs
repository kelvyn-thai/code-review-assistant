import { realpathSync } from 'node:fs';
import { BridgeError, runProcess } from './proc.mjs';

function parseStream(stdout) {
  const events = stdout.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const skills = [];
  for (const ev of events) {
    if (ev.type !== 'assistant') continue;
    for (const c of ev.message?.content || []) if (c.type === 'tool_use' && c.name === 'Skill' && c.input?.skill) skills.push(c.input.skill);
  }
  return { skills, result: events.findLast((e) => e.type === 'result') };
}

export function createClaude({ bin = process.env.CRA_CLAUDE_BIN || 'claude' } = {}) {
  async function available() {
    const r = await runProcess(bin, ['--version'], { timeoutMs: 15_000 });
    return r.code === 0;
  }

  async function run({ prompt, schema, tools, dir, budgetUsd, timeoutMs }) {
    const root = realpathSync(dir);
    const allowed = tools.map((t) => (['Read', 'Grep', 'Glob'].includes(t) ? `${t}(/${root}/**)` : t));
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--tools', tools.join(','), '--allowedTools', ...allowed,
      '--setting-sources', 'project', '--max-budget-usd', String(budgetUsd), '--json-schema', JSON.stringify(schema)];
    const r = await runProcess(bin, args, { input: prompt, cwd: root, timeoutMs });
    if (r.timedOut) throw new BridgeError('timeout', 'The review model run timed out');
    if (r.missing) throw new BridgeError('claude_missing', 'claude could not be started');
    const { skills, result } = parseStream(r.stdout);
    if (result?.subtype === 'error_max_budget_usd') throw new BridgeError('budget_exceeded', 'The review budget was exceeded');
    if (r.code !== 0 || !result || result.is_error || !result.structured_output) throw new BridgeError('claude_failed', 'The review model run failed');
    return { skills, structured: result.structured_output };
  }

  return { available, run };
}
