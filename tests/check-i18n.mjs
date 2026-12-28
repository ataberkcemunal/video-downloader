// Every user-facing Turkish string must be the first argument of L(tr, en).
import fs from 'node:fs';
import { parseAst } from 'rollup/parseAst';

const file = process.argv[2] || new URL('../src/video-yakalayici.user.js', import.meta.url);
const bad = [];
const check = (text) => {
  if (/[çğıöşüÇĞİÖŞÜ]/.test(text) && text !== '[Video Yakalayıcı]') bad.push(text);
};
function walk(n) {
  if (Array.isArray(n)) return n.forEach(walk);
  if (!n || typeof n.type !== 'string') return undefined;
  if (n.type === 'VariableDeclarator' && n.id.name === 'WORDS') return undefined; // dil tanıma sözcükleri arayüz metni değildir
  if (n.type === 'Literal' && typeof n.value === 'string') check(n.value);
  if (n.type === 'TemplateElement') check(n.value.raw);
  if (n.type === 'CallExpression' && n.callee.name === 'L') {
    walk(n.arguments[0].expressions); // çeviri metninin içine gömülü ifadeler de denetlenir
    return walk(n.arguments.slice(1));
  }
  return Object.values(n).forEach(walk);
}
walk(parseAst(fs.readFileSync(file, 'utf8')));
if (bad.length) throw new Error(`Untranslated strings:\n${bad.join('\n')}`);
