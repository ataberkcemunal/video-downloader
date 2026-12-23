// Every user-facing Turkish string must be the first argument of L(tr, en).
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../src/video-yakalayici.user.js', import.meta.url), 'utf8');
const bad = [];
src.split('\n').forEach((line, i) => {
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
  const code = line.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/ .*$/, '');
  for (const m of code.matchAll(/'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g)) {
    if (/[çğıöşüÇĞİÖŞÜ]/.test(m[0]) && !/L\($/.test(code.slice(0, m.index)) && !m[0].includes('L(') && m[0] !== "'[Video Yakalayıcı]'") bad.push(`${i + 1}: ${m[0]}`);
  }
});
if (bad.length) throw new Error(`Untranslated strings:\n${bad.join('\n')}`);
