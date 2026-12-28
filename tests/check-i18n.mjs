// Every user-facing Turkish string must be the first argument of L(tr, en).
import fs from 'node:fs';

const src = fs
  .readFileSync(new URL('../src/video-yakalayici.user.js', import.meta.url), 'utf8')
  .replace(/const WORDS = [^]*?\.map\(/, '') // dil tanıma sözcükleri arayüz metni değildir
  .replace(/^\s*(\/\/|\/?\*).*$/gm, '')
  .replace(/\/\*.*?\*\//g, '')
  .replace(/\s\/\/ .*$/gm, '');
const bad = [];
for (const m of src.matchAll(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g)) {
  const translated = /\bL\(\s*$/.test(src.slice(Math.max(0, m.index - 200), m.index)) || m[0].includes('L(');
  if (/[çğıöşüÇĞİÖŞÜ]/.test(m[0]) && !translated && m[0] !== "'[Video Yakalayıcı]'") bad.push(m[0]);
}
if (bad.length) throw new Error(`Untranslated strings:\n${bad.join('\n')}`);
