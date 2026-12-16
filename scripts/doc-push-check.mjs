#!/usr/bin/env node
// docs-kit: documentation rule for pushed work. A pushed range that changes anything besides Markdown must also
// touch every file listed in docs/docs-kit.json → "required" (default: docs/STATE.md), in the same push.
// A commit whose message has the line «Docs: не требуется — <причина>» exempts only itself (cosmetics).
// Merge commits are skipped: they bring work that was checked on its own branch.
// Modes: --push <before> <sha> [ref] (CI push), --pr <base> <head> (CI pull request), --hook <remote> (pre-push, refs on stdin).
// An unknown range is reported, never replaced: a non-zero base that is missing here (force-push) or a first push of main.
// Read-only: no writes, network or commits. Exit 1 when the rule is broken or the range cannot be determined.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const EXEMPT = /^Docs: не требуется — \S/m;
const ZERO = /^0+$/;

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const HINT = 'Add the project documentation for this work, or for cosmetics put «Docs: не требуется — <причина>» into that commit\'s message.';

// The rule comes from docs/docs-kit.json of the commit being checked, not from the working tree.
// No file — default docs/STATE.md; an invalid file is an error, never a silent default.
function requiredAt(sha) {
 let text;
 try { text = git(['show', `${sha}:docs/docs-kit.json`]); } catch { return { required: ['docs/STATE.md'] }; }
 let config;
 try { config = JSON.parse(text); } catch { return { error: `docs/docs-kit.json in ${sha.slice(0, 7)} is not valid JSON` }; }
 // Same rules as install.mjs: an object, a non-empty list of paths, mode warn or enforce.
 const where = `docs/docs-kit.json in ${sha.slice(0, 7)}`;
 if (!config || typeof config !== 'object' || Array.isArray(config)) return { error: `${where} must be a JSON object` };
 if (!Array.isArray(config.required) || !config.required.length || !config.required.every((f) => typeof f === 'string' && f.trim() && !f.startsWith('-')))
  return { error: `${where}: "required" must be a non-empty list of paths` };
 if (!['warn', 'enforce'].includes(config.mode)) return { error: `${where}: "mode" must be warn or enforce` };
 return { required: config.required };
}

const valid = (ref) => {
 if (!ref || ZERO.test(ref)) return false;
 try { return Boolean(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim()); } catch { return false; }
};
const commits = (head, base) => git(['rev-list', '--no-merges', head, `^${base}`]).split('\n').filter(Boolean);
const filesOf = (sha) => git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--root', sha]).split('\0').filter(Boolean);

function check(head, base, label) {
 const rule = requiredAt(head);
 if (rule.error) return [`${label}: ${rule.error}`];
 const touched = new Set();
 const pending = [];
 for (const sha of commits(head, base)) {
  const files = filesOf(sha);
  files.forEach((file) => touched.add(file));
  if (files.every((file) => file.endsWith('.md'))) continue;
  if (EXEMPT.test(git(['log', '-1', '--format=%B', sha]))) continue;
  pending.push(sha.slice(0, 7));
 }
 if (!pending.length) return [];
 const missing = rule.required.filter((file) => !touched.has(file));
 if (!missing.length) return [];
 return [`${label}: commits ${pending.join(', ')} change code without documentation in the same push — missing: ${missing.join(', ')}.\n  ${HINT}`];
}

// Known old tip — the range starts there. Zero (a new branch) — where it left origin/main, except main itself.
// Anything else (a non-zero tip missing here after a force-push) is unknown.
function baseFor(head, remoteSha, ref, remote = 'origin') {
 if (valid(remoteSha)) return remoteSha;
 if (remoteSha && !ZERO.test(remoteSha)) return null;
 if (/(^|\/)main$/.test(ref || '')) return null;
 const main = `refs/remotes/${remote}/main`;
 if (valid(main)) return git(['merge-base', main, head]).trim();
 return null;
}

const [mode, a, b, ref] = process.argv.slice(2);
const errors = [];
if (mode === '--push' || mode === '--pr') {
 const head = b;
 const base = mode === '--pr' ? (valid(a) && valid(b) ? git(['merge-base', a, b]).trim() : null) : (valid(b) ? baseFor(b, a, ref) : null);
 if (!base) errors.push(`${mode} ${String(b).slice(0, 7)}: range is unknown (base ${a || 'none'}) — check the pushed commits by hand.`);
 else errors.push(...check(head, base, `${mode === '--pr' ? 'PR' : 'push'} ${head.slice(0, 7)}`));
} else if (mode === '--hook') {
 for (const line of readFileSync(0, 'utf8').split('\n').filter(Boolean)) {
  const [localRef, local, remoteRef, remoteSha] = line.split(' ');
  if (ZERO.test(local)) continue; // branch deletion
  const base = baseFor(local, remoteSha, remoteRef, a || 'origin');
  if (!base) errors.push(`${localRef}: range is unknown — check the pushed commits by hand.`);
  else errors.push(...check(local, base, localRef));
 }
} else {
 console.error('Usage: doc-push-check.mjs --push <before> <sha> [ref] | --pr <base> <head> | --hook <remote>');
 process.exit(2);
}

if (errors.length) {
 console.error(errors.join('\n'));
 process.exitCode = 1;
} else console.log('OK documentation of pushed work');
