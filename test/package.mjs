// Installs the packed npm package in an empty folder and runs every kind of file through it.
// Run after npm run build: node test/package.mjs
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), dir = mkdtempSync(join(tmpdir(), 'toochonky-')), sh = (cmd, cwd = dir) => execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const said = sh('npm pack --ignore-scripts --json --pack-destination ' + JSON.stringify(dir), root), packed = JSON.parse(said.slice(said.search(/^\[$/m)))[0]; // the build may talk first
writeFileSync(join(dir, 'package.json'), '{"type":"module","private":true}');
sh(`npm install --no-audit --no-fund ./${packed.filename}`);
assert.deepEqual(sh('npm ls --all --parseable').trim().split('\n').length, 2, 'it brings nothing else along');
cpSync(join(root, 'test/files'), join(dir, 'in'), { recursive: true }); cpSync(join(root, 'docs/samples'), join(dir, 'in'), { recursive: true });

const run = (args) => { try { return JSON.parse(sh(`npx toochonky ${args} --json`)); } catch (e) { return JSON.parse(e.stdout); } };
const want = { 'turned.jpg': 9e4, 'ink.jpg': 9e4, 'cutout.png': 2e5, 'screen.png': 4e4, 'photo.webp': 2e4, 'photo.heic': 5e4, 'small.bmp': 2e4, 'move.gif': 2e5, 'jpeg2000.pdf': 9e4, 'signed-contract-scan.pdf': 2e5, 'old-port-office-refit.pptx': 8e5 };
for (const [name, max] of Object.entries(want)) { const [r] = run(`in/${name} ${max}b --out out`); assert.equal(r.status, 'done', `${name}: ${r.message ?? r.status}`); assert.ok(r.after <= max); console.log(`ok  ${name} ${r.before} to ${r.after}, ${r.looks}`); }
writeFileSync(join(dir, 'use.mjs'), "import { fit, explain, parseSize } from 'toochonky'; const w = await explain('in/old-port-office-refit.pptx'), r = await fit('in/photo.heic', '50kb'); if (!w.headline || !r.fits || r.name !== 'photo.jpg' || parseSize('2mb').max !== 2e6) throw new Error('library'); const b = await import('toochonky/browser').then(() => 'loaded', (e) => e.message); console.log('ok  as a library, browser part', b);");
console.log(sh('node use.mjs').trim());
console.log(`ok  ${packed.filename}, ${Math.round(packed.size / 1e5) / 10} MB, ${packed.entryCount} files, no dependencies`);
