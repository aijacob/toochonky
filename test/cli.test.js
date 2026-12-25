import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { at } from './tools.js';

const CLI = at('../bin/toochonky.js'), folder = () => mkdtempSync(join(tmpdir(), 'toochonky test ')); // the space is on purpose
const run = (args, cwd) => new Promise((ok) => execFile(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, NO_COLOR: '1' } }, (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
const put = (dir, ...names) => names.forEach((n) => copyFileSync(at(`files/${n}`), join(dir, n)));

test('looking changes nothing, shrinking saves next to the original', async () => {
  const dir = folder(); put(dir, 'turned.jpg');
  const before = readFileSync(join(dir, 'turned.jpg')), look = await run(['turned.jpg'], dir);
  assert.equal(look.code, 0); assert.match(look.out, /JPG picture/); assert.match(look.out, /add the limit/); assert.deepEqual(readdirSync(dir), ['turned.jpg']);
  const r = await run(['turned.jpg', '60kb'], dir);
  assert.equal(r.code, 0, r.err); assert.match(r.out, /fits 60 KB/); assert.ok(statSync(join(dir, 'turned-small.jpg')).size <= 6e4);
  await run(['turned.jpg', '50kb'], dir);
  assert.ok(existsSync(join(dir, 'turned-small-2.jpg')), 'an earlier result is never overwritten');
  assert.deepEqual(readFileSync(join(dir, 'turned.jpg')), before);
});

test('exit codes and JSON', async () => {
  const dir = folder(); put(dir, 'turned.jpg', 'password.pdf', 'words.pdf'); writeFileSync(join(dir, 'empty.pdf'), '');
  assert.equal((await run(['words.pdf', '200b'], dir)).code, 1, 'could not get small enough');
  assert.equal((await run(['password.pdf', '900b'], dir)).code, 2, 'could not be opened');
  assert.equal((await run(['empty.pdf', '1kb'], dir)).code, 2);
  assert.equal((await run(['missing.pdf', '1mb'], dir)).code, 2);
  assert.match((await run(['turned.jpg', '--max', 'huge'], dir)).err, /not a size/);
  const r = await run(['turned.jpg', 'password.pdf', '60kb', '--json', '--password', 'sesame'], dir), j = JSON.parse(r.out);
  assert.equal(r.code, 0); assert.equal(j[0].status, 'done'); assert.ok(j[0].after <= 6e4); assert.equal(j[1].status, 'already');
});

test('folders, patterns and one total for everything', async () => {
  const dir = folder(); mkdirSync(join(dir, 'pictures')); put(join(dir, 'pictures'), 'turned.jpg', 'cutout.png', 'screen.png');
  const r = await run(['pictures', '400kb', '--together', '--out', 'done'], dir);
  assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /together they fit 400 KB/);
  const p = await run([join('pictures', '*.jpg'), '50kb', '--out', 'more'], dir);
  assert.equal(p.code, 0); assert.deepEqual(readdirSync(join(dir, 'more')), ['turned.jpg']);
});

test('names with control characters cannot write to the terminal', { skip: process.platform === 'win32' }, async () => {
  const dir = folder(); copyFileSync(at('files/words.pdf'), join(dir, 'a\u001b[31mb.pdf'));
  const r = await run(['.'], dir);
  assert.ok(!r.out.includes('\u001b')); assert.match(r.out, /a \[31mb\.pdf/);
});

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
test('video and sound land under the limit', { skip: !ffmpeg && 'ffmpeg is not installed' }, async () => {
  const dir = folder(), make = (...a) => assert.equal(spawnSync('ffmpeg', ['-loglevel', 'error', ...a], { cwd: dir }).status, 0);
  make('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-b:v', '8M', '-c:a', 'aac', 'clip.mov');
  make('-f', 'lavfi', '-i', 'sine=frequency=300:duration=20', 'talk.wav');
  const r = await run(['clip.mov', 'talk.wav', '300kb', '--json'], dir), j = JSON.parse(r.out);
  assert.equal(r.code, 0, r.err);
  for (const f of j) { assert.equal(f.status, 'done'); assert.ok(f.after <= 3e5 && f.after > 6e4, `${f.file} ${f.after}`); }
  assert.deepEqual(j.map((f) => f.type), ['mp4', 'mp3']);
});
