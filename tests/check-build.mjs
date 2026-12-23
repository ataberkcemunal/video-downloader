// The published bundle must match the modules in src/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vy-build-'));
try {
  const out = path.join(dir, 'bundle.js');
  execFileSync('npm', ['run', '-s', 'build'], { env: { ...process.env, OUT: out }, stdio: 'inherit' });
  if (fs.readFileSync(out, 'utf8') !== fs.readFileSync('src/video-yakalayici.user.js', 'utf8'))
    throw new Error('src/video-yakalayici.user.js is out of date. Run `npm run build`.');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
