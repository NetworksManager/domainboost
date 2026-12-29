// Runs the server (restarted on changes) and Vite side by side. `node scripts/dev.mjs demo` uses made-up coins and a made-up registry.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const bin = (name) => join('node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name);
const demo = process.argv.includes('demo');
const run = (cmd, args) => spawn(bin(cmd), args, { stdio: 'inherit', shell: process.platform === 'win32' });
const children = [run('tsx', ['watch', '--clear-screen=false', 'server/index.ts', ...(demo ? ['--demo'] : [])]), run('vite', [])];
let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  process.exitCode = code;
};
for (const c of children) c.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
