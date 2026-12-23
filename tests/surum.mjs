// Otomatik güncelleme yalnızca @version artınca çalışır; başlık ile package.json aynı olmalı.
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../src/video-yakalayici.user.js', import.meta.url), 'utf8');
const meta = (k) => new RegExp(`^// @${k}\\s+(\\S+)`, 'm').exec(src)?.[1];
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
if (meta('version') !== pkg) throw new Error(`Sürüm uyuşmuyor: betik ${meta('version')}, package.json ${pkg}`);
if (!meta('updateURL')?.endsWith('/src/video-yakalayici.user.js') || meta('updateURL') !== meta('downloadURL')) throw new Error('Güncelleme adresleri eksik veya farklı');
