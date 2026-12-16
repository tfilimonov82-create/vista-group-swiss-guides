// Fixture tests for doc-push-check.mjs (docs-kit): node --test scripts/doc-push-check.test.mjs
// Fixtures carry their own docs/docs-kit.json requiring HISTORY + STATE.
// Each case builds a throwaway repository with a bare origin in the OS temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'doc-push-check.mjs');

function repo() {
 const dir = mkdtempSync(path.join(tmpdir(), 'doc-push-'));
 const origin = path.join(dir, 'origin.git');
 const work = path.join(dir, 'work');
 const git = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim();
 execFileSync('git', ['init', '-q', '--bare', origin]);
 execFileSync('git', ['init', '-q', '-b', 'main', work]);
 git('config', 'user.email', 'test@example.com');
 git('config', 'user.name', 'test');
 git('remote', 'add', 'origin', origin);
 const commit = (files, message) => {
  for (const [file, text] of Object.entries(files)) {
   mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
   writeFileSync(path.join(work, file), text);
  }
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
 };
 const run = (args, input) => spawnSync(process.execPath, [script, ...args], { cwd: work, encoding: 'utf8', input });
 const base = commit({ 'docs/STATE.md': 's0', 'docs/HISTORY.md': 'h0', 'site/a.js': '0',
  'docs/docs-kit.json': JSON.stringify({ required: ['docs/HISTORY.md', 'docs/STATE.md'], mode: 'warn' }) }, 'base');
 git('push', '-q', 'origin', 'main');
 return { dir, git, commit, run, base, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('code without documentation fails and names both files', () => {
 const r = repo();
 const head = r.commit({ 'site/a.js': '1' }, 'change code');
 const out = r.run(['--push', r.base, head]);
 assert.equal(out.status, 1);
 assert.match(out.stderr, /docs\/HISTORY\.md, docs\/STATE\.md/);
 r.cleanup();
});

test('code and a separate docs commit in the same push pass', () => {
 const r = repo();
 r.commit({ 'site/a.js': '1' }, 'change code');
 const head = r.commit({ 'docs/STATE.md': 's1', 'docs/HISTORY.md': 'h1' }, 'docs: record');
 assert.equal(r.run(['--push', r.base, head]).status, 0);
 r.cleanup();
});

test('HISTORY alone is not enough', () => {
 const r = repo();
 r.commit({ 'site/a.js': '1' }, 'change code');
 const head = r.commit({ 'docs/HISTORY.md': 'h1' }, 'docs: history only');
 const out = r.run(['--push', r.base, head]);
 assert.equal(out.status, 1);
 assert.match(out.stderr, /missing: docs\/STATE\.md/);
 r.cleanup();
});

test('a later docs-only push does not excuse an earlier undocumented push', () => {
 const r = repo();
 const first = r.commit({ 'site/a.js': '1' }, 'change code');
 assert.equal(r.run(['--push', r.base, first]).status, 1);
 const second = r.commit({ 'docs/STATE.md': 's1', 'docs/HISTORY.md': 'h1' }, 'docs: late');
 assert.equal(r.run(['--push', first, second]).status, 0); // the docs push itself is fine, the first one stays red
 r.cleanup();
});

test('the exemption line covers only its own commit', () => {
 const r = repo();
 const cosmetic = r.commit({ 'site/a.js': '1' }, 'tidy css\n\nDocs: не требуется — косметика');
 assert.equal(r.run(['--push', r.base, cosmetic]).status, 0);
 const head = r.commit({ 'site/b.js': '1' }, 'real change');
 const out = r.run(['--push', r.base, head]);
 assert.equal(out.status, 1);
 assert.doesNotMatch(out.stderr, new RegExp(cosmetic.slice(0, 7)));
 r.cleanup();
});

test('documentation-only pushes pass', () => {
 const r = repo();
 const head = r.commit({ 'docs/PLAN.md': 'p' }, 'docs: plan');
 assert.equal(r.run(['--push', r.base, head]).status, 0);
 r.cleanup();
});

test('a new branch is checked from where it left origin/main', () => {
 const r = repo();
 r.git('checkout', '-q', '-b', 'feature');
 r.commit({ 'site/a.js': '1' }, 'change code');
 const head = r.commit({ 'docs/STATE.md': 's1', 'docs/HISTORY.md': 'h1' }, 'docs');
 r.git('fetch', '-q', 'origin');
 assert.equal(r.run(['--push', '0000000000000000000000000000000000000000', head]).status, 0);
 r.cleanup();
});

test('a merge commit is skipped, the merged work is still checked', () => {
 const r = repo();
 r.git('checkout', '-q', '-b', 'feature');
 r.commit({ 'site/a.js': '1' }, 'change code');
 r.git('checkout', '-q', 'main');
 r.commit({ 'docs/PLAN.md': 'p' }, 'docs: plan');
 r.git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
 const head = r.git('rev-parse', 'HEAD');
 const out = r.run(['--push', r.base, head]);
 assert.equal(out.status, 1);
 const listed = /commits ([0-9a-f, ]+) change/.exec(out.stderr)[1];
 assert.doesNotMatch(listed, new RegExp(head.slice(0, 7)));
 r.cleanup();
});

test('a pull request range is checked from the merge base', () => {
 const r = repo();
 r.git('checkout', '-q', '-b', 'feature');
 const head = r.commit({ 'site/a.js': '1' }, 'change code');
 assert.equal(r.run(['--pr', r.base, head]).status, 1);
 r.cleanup();
});

test('an unknown base is reported, not passed', () => {
 const r = repo();
 const head = r.commit({ 'site/a.js': '1' }, 'change code');
 r.git('remote', 'remove', 'origin');
 const out = r.run(['--push', '0000000000000000000000000000000000000000', head]);
 assert.equal(out.status, 1);
 assert.match(out.stderr, /range is unknown/);
 r.cleanup();
});

test('a force-push with the old tip missing here is unknown, not OK', () => {
 const r = repo();
 const head = r.commit({ 'site/a.js': '1' }, 'change code');
 r.git('push', '-q', 'origin', 'main');
 r.git('fetch', '-q', 'origin');
 const out = r.run(['--push', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', head, 'refs/heads/main']);
 assert.equal(out.status, 1);
 assert.match(out.stderr, /range is unknown/);
 r.cleanup();
});

test('a first push of main is unknown, not OK', () => {
 const r = repo();
 const head = r.commit({ 'site/a.js': '1' }, 'change code');
 r.git('push', '-q', 'origin', 'main');
 r.git('fetch', '-q', 'origin');
 const out = r.run(['--push', '0000000000000000000000000000000000000000', head, 'refs/heads/main']);
 assert.equal(out.status, 1);
 assert.match(out.stderr, /range is unknown/);
 r.cleanup();
});

test('pre-push hook mode reads refs from stdin', () => {
 const r = repo();
 const head = r.commit({ 'site/a.js': '1' }, 'change code');
 const refs = `refs/heads/main ${head} refs/heads/main ${r.base}\n`;
 assert.equal(r.run(['--hook', 'origin'], refs).status, 1);
 r.commit({ 'docs/STATE.md': 's1', 'docs/HISTORY.md': 'h1' }, 'docs');
 const head2 = r.git('rev-parse', 'HEAD');
 assert.equal(r.run(['--hook', 'origin'], `refs/heads/main ${head2} refs/heads/main ${r.base}\n`).status, 0);
 r.cleanup();
});

test('without a config the default requirement is docs/STATE.md', () => {
 const r = repo();
 r.git('rm', '-q', 'docs/docs-kit.json');
 r.git('commit', '-q', '-m', 'drop config');
 const start = r.git('rev-parse', 'HEAD');
 r.commit({ 'site/a.js': '1' }, 'change code');
 const head = r.commit({ 'docs/STATE.md': 's1' }, 'docs: state');
 assert.equal(r.run(['--push', start, head]).status, 0);
 r.cleanup();
});

test('the rule comes from the pushed commit, not from an uncommitted local config', () => {
 const r = repo();
 r.commit({ 'site/a.js': '1' }, 'change code');
 const head = r.commit({ 'docs/STATE.md': 's1' }, 'docs: state only');
 writeFileSync(path.join(r.dir, 'work', 'docs', 'docs-kit.json'), JSON.stringify({ required: ['docs/STATE.md'], mode: 'warn' }));
 const out = r.run(['--hook', 'origin'], `refs/heads/main ${head} refs/heads/main ${r.base}\n`);
 assert.equal(out.status, 1);
 assert.match(out.stderr, /missing: docs\/HISTORY\.md/);
 r.cleanup();
});

test('an invalid config is an error, not a silent default', () => {
 const r = repo();
 r.commit({ 'docs/docs-kit.json': JSON.stringify({ required: 'docs/STATE.md', mode: 'warn' }) }, 'bad config');
 const head = r.commit({ 'site/a.js': '1', 'docs/STATE.md': 's1', 'docs/HISTORY.md': 'h1' }, 'change with docs');
 const out = r.run(['--push', r.base, head]);
 assert.equal(out.status, 1);
 assert.match(out.stderr, /"required" must be a non-empty list/);
 r.cleanup();
});

test('a config without a valid mode is an error, as in the installer', () => {
 for (const bad of [{ required: ['docs/STATE.md'] }, { required: ['docs/STATE.md'], mode: 'broken' }]) {
  const r = repo();
  r.commit({ 'docs/docs-kit.json': JSON.stringify(bad) }, 'bad mode');
  const head = r.commit({ 'site/a.js': '1', 'docs/STATE.md': 's1', 'docs/HISTORY.md': 'h1' }, 'change with docs');
  const out = r.run(['--push', r.base, head]);
  assert.equal(out.status, 1);
  assert.match(out.stderr, /"mode" must be warn or enforce/);
  r.cleanup();
 }
});
