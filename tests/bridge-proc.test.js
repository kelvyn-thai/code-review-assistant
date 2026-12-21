import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runProcess } from '../bridge/proc.mjs';

const node = (code, opts) => runProcess(process.execPath, ['-e', code], opts);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('runProcess hygiene', () => {
  it('collects normal output', async () => {
    const r = await node('process.stdout.write("ok")');
    assert.equal(r.stdout, 'ok');
    assert.equal(r.code, 0);
  });

  it('fails with a fixed error when stdout grows past the cap and stops the child', async () => {
    const started = Date.now();
    await assert.rejects(
      node('const b="x".repeat(65536);setInterval(()=>process.stdout.write(b),1)', { maxBytes: 1_000_000, timeoutMs: 20_000 }),
      (e) => e.code === 'output_too_large' && e.message === 'The process produced too much output',
    );
    assert.ok(Date.now() - started < 10_000);
  });

  it('applies the cap to stderr as well', async () => {
    await assert.rejects(
      node('const b="y".repeat(65536);setInterval(()=>process.stderr.write(b),1)', { maxBytes: 1_000_000, timeoutMs: 20_000 }),
      (e) => e.code === 'output_too_large',
    );
  });

  it('kills grandchildren with the process group on timeout', async () => {
    const parent = [
      'const {spawn}=require("node:child_process");',
      'const g=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});',
      'process.stdout.write(String(g.pid));',
      'setInterval(()=>{},1000);',
    ].join('');
    const r = await node(parent, { timeoutMs: 800 });
    assert.equal(r.timedOut, true);
    const pid = Number(r.stdout);
    assert.ok(pid > 0);
    for (let i = 0; i < 40 && alive(pid); i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(alive(pid), false);
  });
});
