// Runs every test file. On Windows, neither the shell nor Node 20 understands test/*.test.js
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url), files = readdirSync(new URL('test/', root)).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`);
process.exitCode = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { cwd: fileURLToPath(root), stdio: 'inherit' }).status ?? 1;
