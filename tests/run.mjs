// Betiği gerçek Chrome'da, GM_* taklitleriyle uçtan uca sınar; çıktıları ffprobe/ffmpeg ile doğrular.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { subInit, subSegment, ttml, ttmlBytes, vttc, vtte } from './pack-subs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const media = path.join(here, '.media'),
  out = path.join(here, '.out');
const mods = process.env.VY_MODULES || path.join(here, '../node_modules');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const only = process.argv[2];

// ── Sunucular: 8801 sayfa (aynı köken), 8802 CORS'suz ve Referer isteyen CDN ──
const MIME = {
  mp4: 'video/mp4',
  m3u8: 'application/vnd.apple.mpegurl',
  mpd: 'application/dash+xml',
  ts: 'video/mp2t',
  html: 'text/html',
  js: 'text/javascript',
  webm: 'video/webm',
};
let flaky = 0;
/** Süreli adresler: ikinci ve dördüncü parçadan sonra eski anahtar geçersiz olur */
const expiry = { token: 1, served: 0, denied: 0 };
const liveStart = {}; // her canlı test kendi saatiyle başlar
const hits = [];
const yeni = [];
const lives = {}; // /canli yayınları: gövde boyu ve kesilmeyi bekleyen bağlantılar
let recorded = null; // Chrome'un ürettiği video/webm;codecs=h264
function serve(req, res, cdn) {
  const u = new URL(req.url, 'http://x');
  if (cdn && !/localhost:8801/.test(req.headers.referer || '')) {
    res.writeHead(403);
    return res.end();
  }
  if (u.pathname.endsWith('.html')) {
    res.writeHead(200, {
      'content-type': 'text/html',
      ...(u.searchParams.has('tt') ? { 'content-security-policy': "require-trusted-types-for 'script'; style-src 'none'" } : {}),
    });
    return res.end(PAGES[u.pathname.slice(1)] || '<title>Boş</title>');
  }
  if (u.pathname === '/live.m3u8') {
    const from = (liveStart[u.search] ||= Date.now());
    const n = Math.min(5, 2 + Math.floor((Date.now() - from) / 1500));
    const first = Math.max(0, n - 3);
    let t = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${first}\n`;
    const bad = u.searchParams.has('bozuk'); // şifreli yayında üçüncü parça çözülemez
    if (bad) t += '#EXT-X-KEY:METHOD=AES-128,URI="/aes/k.key"\n';
    for (let i = first; i < n; i++) t += `#EXTINF:4,\n${bad ? (i === 2 ? '/bozuk.ts' : `/aes/s${i}.ts`) : `/ts/s${i}.ts`}\n`;
    res.writeHead(200, { 'content-type': MIME.m3u8 });
    return res.end(t);
  }
  if (u.pathname === '/bozuk.ts') {
    res.writeHead(200, { 'content-type': MIME.ts });
    return res.end(Buffer.alloc(1000, 7));
  }
  // Süre yıl ve ay alanlarıyla yazılmış (Azure Media Services biçimi)
  if (u.pathname === '/dash/uzun.mpd') {
    const mpd = fs.readFileSync(path.join(media, 'dash/m.mpd'), 'utf8').replace(/"PT(?=[\d.]+S")/g, '"P0Y0M0DT0H0M');
    res.writeHead(200, { 'content-type': MIME.mpd });
    return res.end(mpd);
  }
  // Boyutu bildirilmeyen, kendiliğinden bitmeyen yayın
  if (u.pathname === '/canli') {
    const body = u.searchParams.has('rec') ? recorded : fs.readFileSync(path.join(media, 'canli', u.searchParams.get('f')));
    res.writeHead(200, { 'content-type': u.searchParams.get('t') || 'video/webm;codecs=h264,opus' });
    const live = (lives[req.url] ||= { size: body.length, open: new Set() });
    live.open.add(res);
    const step = Math.ceil(body.length / 20);
    let i = 0;
    const timer = setInterval(() => {
      if (i < body.length) res.write(body.subarray(i, (i += step)));
      else if (u.searchParams.has('son')) res.end();
    }, 60);
    req.on('close', () => clearInterval(timer));
    res.on('close', () => {
      clearInterval(timer);
      live.open.delete(res);
    });
    return undefined;
  }
  if (u.pathname === '/yeni.user.js') {
    yeni.push({ range: req.headers.range, referer: req.headers.referer, cookie: req.headers.cookie });
    res.writeHead(200, { 'content-type': 'text/plain' });
    return res.end('// ==UserScript==\n// @name x\n// @version      9.10.0\n// ==/UserScript==\n');
  }
  if (u.pathname === '/sahte.mp4') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<h1>Oturum açın</h1>');
  }
  if (u.pathname === '/api.json') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{"v":"http:\\/\\/localhost:8801\\/direct.mp4?a=1\\u0026b=2"}');
  }
  if (Object.hasOwn(SUBS, u.pathname)) {
    const ext = u.pathname.split('.').pop();
    res.writeHead(200, {
      'content-type': MIME[ext] || { vtt: 'text/vtt', ttml: 'application/ttml+xml' }[ext] || 'application/octet-stream',
    });
    return res.end(SUBS[u.pathname]());
  }
  const mod = /^\/mod\/(.+)/.exec(u.pathname);
  const file = mod ? path.join(mods, mod[1]) : path.join(media, u.pathname);
  if (!fs.existsSync(file)) {
    res.writeHead(404);
    return res.end();
  }
  if (u.searchParams.has('exp')) {
    if (+u.searchParams.get('exp') !== expiry.token) {
      expiry.denied++;
      res.writeHead(403);
      return res.end();
    }
    if (++expiry.served % 2 === 0 && expiry.token < 3) expiry.token++;
  }
  if (u.searchParams.has('flaky') && ++flaky % 3 === 0) {
    res.writeHead(503);
    return res.end();
  }
  const body = fs.readFileSync(file),
    h = { 'content-type': MIME[file.split('.').pop()] || 'application/octet-stream' };
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  hits.push(req.url + (m ? m[0] : ''));
  if (m && !u.searchParams.has('norange')) {
    const a = +m[1],
      b = Math.min(body.length - 1, m[2] ? +m[2] : body.length - 1);
    res.writeHead(206, { ...h, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${body.length}`, 'content-length': b - a + 1 });
    return res.end(body.subarray(a, b + 1));
  }
  res.writeHead(200, { ...h, 'content-length': body.length });
  return res.end(body);
}
// Altyazılar: 2. ve 6. saniyedeki flaşlara denk gelir. HLS'te yayın saati 1,458667 sn (131280) ile başlar.
const vtt =
  (t, a, b, head = '') =>
  () =>
    `WEBVTT\n${head}\n${a} --> ${b}\n${t}\n`;
const tsMap = 'X-TIMESTAMP-MAP=MPEGTS:131280,LOCAL:00:00:00.000\n';
const mediaText = (f) => fs.readFileSync(path.join(media, f), 'utf8');
const subSet = (id, attrs, rep) => `<AdaptationSet id="${id}" ${attrs}>${rep}</AdaptationSet>`;
const segRep = (n, codec) =>
  `<Representation id="${n}" mimeType="application/mp4" codecs="${codec}" bandwidth="1"><SegmentTemplate timescale="1000" duration="4000" initialization="/alt/${n}-init.m4s" media="/alt/${n}-$Number$.m4s" startNumber="1" endNumber="2"/></Representation>`;
const SUBS = {
  '/alt/master.m3u8': () =>
    '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="en.m3u8"\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Türkçe",LANGUAGE="tr",URI="tr.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,SUBTITLES="s"\n/ts/v.m3u8\n',
  '/alt/kayip.m3u8': () => SUBS['/alt/ses.m3u8']().replace('URI="tr.m3u8"', 'URI="yok-boyle.m3u8"'),
  '/alt/ses.m3u8': () =>
    '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Original Audio",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="en",URI="/sep/a.m3u8?en"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Turkish",AUTOSELECT=YES,LANGUAGE="tr",URI="/sep/a.m3u8?tr"\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Türkçe",LANGUAGE="tr",URI="tr.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="a",SUBTITLES="s"\n/sep/v.m3u8\n',
  '/alt/dolu.m3u8': () =>
    SUBS['/alt/ses.m3u8']().replace(
      /#EXT-X-STREAM-INF[^]*/,
      [1080, 720, 480, 360]
        .map(
          (q) =>
            `#EXT-X-STREAM-INF:BANDWIDTH=${q}000,RESOLUTION=${Math.round((q * 16) / 9)}x${q},CODECS="avc1.64001e,mp4a.40.2",AUDIO="a",SUBTITLES="s"\n/sep/v.m3u8?${q}\n`,
        )
        .join(''),
    ),
  '/alt/tr.m3u8': () => '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\ntr0.vtt\n#EXTINF:4,\ntr1.vtt\n#EXTINF:4,\nyok.vtt\n#EXT-X-ENDLIST\n',
  '/alt/en.m3u8': () => '#EXTM3U\n#EXT-X-TARGETDURATION:20\n#EXTINF:20,\nen.vtt\n#EXT-X-ENDLIST\n',
  '/alt/en.vtt': vtt('Hello', '00:02.000', '00:03.000'),
  '/alt/tr0.vtt': vtt('Birinci', '00:02.000', '00:04.000', tsMap),
  '/alt/tr1.vtt': () => `${vtt('Birinci', '00:04.000', '00:04.500', tsMap)()}\n00:06.000 --> 00:07.000\nİkinci\n`,
  '/alt/m.mpd': () =>
    mediaText('dash/m.mpd')
      .replace(/(initialization|media)="/g, '$1="/dash/')
      .replace(
        '</Period>',
        subSet(5, 'lang="tr" contentType="text"', segRep('w', 'wvtt')) +
          subSet(6, 'lang="en" contentType="text"', segRep('t', 'stpp')) +
          subSet(
            7,
            'lang="de" mimeType="application/ttml+xml"',
            '<Representation id="d" bandwidth="1"><BaseURL>/alt/de.ttml</BaseURL></Representation>',
          ) +
          '</Period>',
      ),
  '/alt/w-init.m4s': () => subInit('wvtt', 'text'),
  '/alt/w-1.m4s': () => subSegment(0, [[2000, vtte()], [2000, vttc('Birinci')]]), // prettier-ignore
  '/alt/w-2.m4s': () => subSegment(4000, [[500, vttc('Birinci')], [1500, vtte()], [1000, vttc('İkinci')]]), // prettier-ignore
  '/alt/t-init.m4s': () => subInit('stpp', 'subt'),
  '/alt/t-1.m4s': () => subSegment(0, [[4000, ttmlBytes('<p begin="00:00:02.000" end="00:00:04.500">One<br/>two</p>')]]),
  '/alt/t-2.m4s': () => subSegment(4000, [[4000, ttmlBytes('<p begin="6s" dur="1s">Three</p>')]]),
  '/alt/de.ttml': () =>
    ttml(
      '<p begin="00:00:02:12" end="75f">Eins\n   <span>zwei</span></p><p begin="6s"><span begin="0s" end="1s">Drei</span></p>',
      'ttp:frameRate="25"',
    ),
  '/alt/film.tr.vtt': vtt('Dosya', '00:02.000', '00:03.000'),
  '/alt/oynatici.vtt': vtt('Ağdan', '00:02.000', '00:03.000'),
  '/alt/kareler.vtt': vtt('kare.jpg#xywh=0,0,10,10', '00:02.000', '00:03.000'),
  '/alt/a1x.vtt': vtt('Ben bunu bilmiyordum. Bu çok güzel bir şey ama sen neden bana söylemedin?', '00:02.000', '00:03.000'),
  '/alt/b2y.vtt': vtt('I do not know what you mean. This is the house that we have.', '00:02.000', '00:03.000'),
  '/alt/c3z.vtt': vtt('I do not know what you mean. This is the house that we have.', '00:02.000', '00:03.000'),
  '/alt/d4w.vtt': vtt('Xyzzy', '00:02.000', '00:03.000'),
  '/alt/e5q.vtt': vtt('a.jpg#xywh=0,0,1,1', '00:02.000', '00:03.000'),
  '/alt/kapali.srt': () => Buffer.from('1\n00:00:02,000 --> 00:00:03,000\n\xfe\xfd\xf0\n', 'latin1'),
};
const s1 = http.createServer((q, r) => serve(q, r, false)).listen(8801);
const s2 = http.createServer((q, r) => serve(q, r, true)).listen(8802);

const get = (u) =>
  `<!doctype html><meta charset=utf-8><title>Deneme: video/1</title><body><script>fetch('${u}').then(r=>r.text())</script>`;
const PAGES = {
  'direct.html':
    '<!doctype html><meta charset=utf-8><title>Deneme</title><video src="/direct.mp4?flaky" controls width=640 height=360></video>',
  'norange.html': '<!doctype html><meta charset=utf-8><title>Deneme</title><video src="/direct.mp4?norange" width=640 height=360></video>',
  'cdn.html':
    '<!doctype html><meta charset=utf-8><title>Deneme</title><video src="http://localhost:8802/direct.mp4" width=640 height=360></video>',
  'shadow.html':
    '<!doctype html><meta charset=utf-8><title>Deneme</title><div id=a></div><script>const r=a.attachShadow({mode:"closed"});r.innerHTML="<video src=/direct.mp4></video>"</script>',
  'json.html':
    '<!doctype html><meta charset=utf-8><title>Deneme</title><script>const x=new XMLHttpRequest();x.open("GET","/api.json");x.send()</script>',
  'frame.html':
    '<!doctype html><meta charset=utf-8><title>Üst sayfa</title><iframe src="http://127.0.0.1:8801/ts.html" width=400 height=300></iframe>',
  'cdnhls.html':
    '<!doctype html><meta charset=utf-8><title>Deneme</title><body><script>const v=document.createElement("source");v.src="http://localhost:8802/ts/master.m3u8";const w=document.createElement("video");w.append(v);document.body.append(w)</script>',
  'blob.html':
    '<!doctype html><meta charset=utf-8><title>Deneme</title><video id=v></video><script>fetch("/direct.mp4").then(r=>r.blob()).then(b=>v.src=URL.createObjectURL(new Blob([b],{type:"video/mp4"})))</script>',
  'hlsjs.html':
    '<!doctype html><meta charset=utf-8><title>Deneme</title><video id=v controls muted width=640 height=360></video><script src="/mod/hls.js/dist/hls.min.js"></script><script>const h=new Hls({maxBufferLength:6,maxMaxBufferLength:6,backBufferLength:2});h.loadSource("/ts/v.m3u8");h.attachMedia(v)</script>',
  'dashjs.html':
    '<!doctype html><meta charset=utf-8><title>Deneme</title><video id=v controls muted width=640 height=360></video><script src="/mod/dashjs/dist/modern/umd/dash.all.min.js"></script><script>dashjs.MediaPlayer().create().initialize(v,"/webm/m.mpd",true)</script>',
};
for (const n of ['ts/master', 'aes/v', 'sep/master', 'range/v', 'disc/v', 'hevc/v', 'png/v', 'aac/master'])
  PAGES[`${n.split('/')[0]}.html`] = get(`/${n}.m3u8`);
for (const n of ['dash/m', 'dasht/m', 'one/m', 'webm/m', 'av1/m', 'dash/drm'])
  PAGES[`${n.replace('/m', '').replace('/', '-')}.html`] = get(`/${n}.mpd`);
PAGES['kayit.html'] =
  '<!doctype html><meta charset=utf-8><title>Deneme</title><canvas id=c width=640 height=360 hidden></canvas><video id=v muted autoplay width=640 height=360></video><script>const x=c.getContext("2d");setInterval(()=>{x.fillStyle="#"+Math.random().toString(16).slice(2,8).padEnd(6,"0");x.fillRect(0,0,640,360)},40);v.srcObject=c.captureStream(25)</script>';
const hlsVid = (id, url) =>
  `<video id=${id} controls muted width=640 height=360 style="display:block;margin:40px"></video><script>{const h=new Hls({maxBufferLength:6,maxMaxBufferLength:6});h.loadSource("${url}");h.attachMedia(${id})}</script>`;
PAGES['coklu.html'] =
  `<!doctype html><meta charset=utf-8><title>Çoklu</title><script src="/mod/hls.js/dist/hls.min.js"></script>${hlsVid('v1', '/ts/master.m3u8')}`;
PAGES['akis.html'] =
  `<!doctype html><meta charset=utf-8><title>Akış</title><script src="/mod/hls.js/dist/hls.min.js"></script><div style="height:300px"></div>${hlsVid('v1', '/ts/v.m3u8')}${hlsVid('v2', '/ts/l.m3u8')}${hlsVid('v3', '/disc/v.m3u8')}<div id=kutu style="height:300px;overflow:auto"><video id=v4 src="/direct.mp4" width=640 height=360></video><div style="height:900px"></div></div><div style="height:1500px"></div>`;
PAGES['sahte.html'] = '<!doctype html><meta charset=utf-8><title>Deneme</title><video id=v1 src="/sahte.mp4" width=640 height=360></video>';
PAGES['bos.html'] = '<!doctype html><meta charset=utf-8><title>Boş</title><p>Video yok</p>';
PAGES['tembel.html'] =
  `<!doctype html><meta charset=utf-8><title>Tembel</title><script>fetch('/ts/master.m3u8?tembel').then(r=>r.text())</script>`;
// YouTube ana sayfası gibi: video yalnızca fare üstündeyken görünür, çıkınca kapanır.
PAGES['onizleme.html'] =
  `<!doctype html><meta charset=utf-8><title>Önizleme</title><canvas id=c width=640 height=360 hidden></canvas><div id=kart style="position:relative;width:640px;height:360px;margin:40px;background:#888"><div id=on style="position:absolute;inset:0;display:none"><video id=v1 muted autoplay width=640 height=360></video></div></div><script>const x=c.getContext("2d");setInterval(()=>x.fillRect(0,0,640,360),40);v1.srcObject=c.captureStream(25);window.cikis=0;kart.addEventListener("mouseenter",()=>{on.style.display="block"});on.addEventListener("mouseleave",()=>{cikis++;on.style.display="none"})</script>`;
// X gibi: üstte yapışkan başlık, videonun üstünde oynatıcı katmanı ve sayfayı kaplayan pencere.
PAGES['ortulu.html'] =
  `<!doctype html><meta charset=utf-8><title>Örtülü</title><body style="margin:0"><canvas id=c width=640 height=360 hidden></canvas><div id=bas style="position:sticky;top:0;height:60px;z-index:5;background:#fffc"><b>Sekme</b></div><div style="position:relative;width:640px;height:360px;margin:100px 40px 2000px"><video id=v1 muted autoplay width=640 height=360></video><div style="position:absolute;inset:0"></div></div><div id=pencere style="position:fixed;inset:0;z-index:9;display:none;background:#0006"><div style="margin:50px auto;width:400px;height:300px;background:#fff">Paylaş</div></div><script>const x=c.getContext("2d");setInterval(()=>x.fillRect(0,0,640,360),40);v1.srcObject=c.captureStream(25)</script>`;
// Tasarım önizlemesi gibi: 1080×1920 sayfa, 0,41 ölçekli çerçevede.
PAGES['kiosk.html'] =
  '<!doctype html><meta charset=utf-8><title>Kiosk</title><body style="margin:0"><canvas id=c width=640 height=360 hidden></canvas><video id=v1 muted autoplay style="display:block;margin-top:150px;width:1080px;height:900px;object-fit:cover"></video><script>const x=c.getContext("2d");setInterval(()=>x.fillRect(0,0,640,360),40);v1.srcObject=c.captureStream(25)</script>';
PAGES['olcek.html'] =
  `<!doctype html><meta charset=utf-8><title>Tasarım</title><body style="margin:0"><iframe src="/kiosk.html" style="border:0;width:1080px;height:1920px;transform:scale(.41);transform-origin:0 0;position:absolute;left:100px;top:20px"></iframe>`;
PAGES['eksik.html'] = get('/ts/eksik.m3u8');
PAGES['live.html'] = get('/live.m3u8');
PAGES['live-donan.html'] = get('/live.m3u8?donan');
PAGES['live-bozuk.html'] = get('/live.m3u8?bozuk');
PAGES['dash-uzun.html'] = get('/dash/uzun.mpd');
PAGES['live-gizli.html'] = get('/live.m3u8?gizli');

// ── Tarayıcı ──
const src = fs
  .readFileSync(path.join(here, '../src/video-yakalayici.user.js'), 'utf8')
  .replace(
    '/*@@TEST@@*/',
    'W.__vy={items,download,tasks,mseList,ui,settings,resolveItem,media,grabAll,releaseMemory,blobUrls,shadowRoots,extraMedia,IDLE};',
  );
const shim = `(()=>{const unsafeWindow=window;const GM_info=window.__store?.info;const GM_getValue=(k,d)=>k==='frameKey'?[...Array(32).keys()]:(window.__store?.[k]??d),GM_setValue=(k,v)=>{(window.__store??={})[k]=v},GM_registerMenuCommand=(t,f)=>{(window.__menu??=[]).push([t,f])},GM_setClipboard=(t)=>{window.__clip=t},GM_download=()=>{window.__gmdl=1};
const GM_xmlhttpRequest=(o)=>{let dead=false;if(o.responseType==='stream')(window.__streams??=[]).push(o.url);window.__gm({url:o.url,headers:o.headers}).then(r=>{if(dead)return;if(r.err)return o.onerror({});const b=Uint8Array.from(atob(r.b64),c=>c.charCodeAt(0)).buffer;const x={status:r.status,responseHeaders:r.headers,response:b,responseText:new TextDecoder().decode(b),readyState:4};if(o.responseType==='stream'){o.onloadstart({...x,response:new Blob([b]).stream()});return}o.onreadystatechange?.({...x,readyState:2});o.onload(x)});return{abort(){dead=true}}};
${src}\n})();`;
const launch = { channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] };
const browser = await chromium.launch(launch);
const until = async (ok, ms = 10000) => {
  for (const end = Date.now() + ms; !ok();) {
    if (Date.now() > end) throw new Error('süre doldu');
    await new Promise((r) => setTimeout(r, 100));
  }
};

async function open(page, locale = 'tr-TR', store = null, own = null) {
  const ctx = own || (await browser.newContext({ acceptDownloads: true, locale }));
  if (store)
    await ctx.addInitScript((x) => {
      window.__store = x;
    }, store);
  const p = await ctx.newPage();
  p.errs = [];
  p.on('pageerror', (e) => p.errs.push(e.message));
  p.on('console', (m) => {
    if (/\[Video Downloader\]/.test(m.text())) p.errs.push(m.text());
  });
  await ctx.exposeFunction('__gm', async ({ url, headers }) => {
    try {
      const r = await fetch(url, { headers });
      // Boyut yoklaması: Tampermonkey gibi, gövdeyi beklemeden başlıkları ver.
      const probing = headers.Range === 'bytes=0-0' && !r.headers.has('content-length');
      if (probing) await r.body.cancel();
      return {
        status: r.status,
        headers: [...r.headers].map((h) => h.join(': ')).join('\r\n'),
        b64: probing ? '' : Buffer.from(await r.arrayBuffer()).toString('base64'),
      };
    } catch {
      return { err: 1 };
    }
  });
  await ctx.addInitScript(shim);
  await p.goto(`http://localhost:8801/${page}`);
  return p;
}
const waitItem = async (p, type) => {
  await p.waitForFunction((t) => [...__vy.items.values()].some((i) => i.type === t), type, { timeout: 8000 });
  await p.evaluate(async (t) => {
    const i = [...__vy.items.values()].find((x) => x.type === t);
    if (i.type !== 'blob') await __vy.resolveItem(i);
  }, type);
};
async function grab(p, id, act) {
  const d = p.waitForEvent('download', { timeout: 60000 });
  d.catch(() => {});
  const run = act(p);
  const got = await Promise.race([
    d,
    run.then(async () => {
      await new Promise((r) => setTimeout(r, 1500));
      const t = await p.evaluate(() => __vy.tasks.map((x) => `${x.status}: ${x.note}`));
      throw new Error(`indirme oluşmadı → ${t}`);
    }),
  ]);
  const f = path.join(out, `${id}.${got.suggestedFilename().split('.').pop()}`);
  await got.saveAs(f);
  return { f, name: got.suggestedFilename() };
}
const dl = (type, opt) => (p) =>
  p.evaluate(
    ([t, o]) => {
      const i = [...__vy.items.values()].find((x) => x.type === t);
      if (o === 'audio') i.opt = i.opts.length - 1;
      else if (o) i.opt = o;
      return __vy.download(i, false);
    },
    [type, opt],
  );

const sh = (c, a) => spawnSync(c, a, { encoding: 'utf8', maxBuffer: 1e8 });
function verify(f, { dur = 20, frames = 500, w = 640, audio = true, video = true, sync = true } = {}) {
  const j = JSON.parse(sh('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-show_format', '-of', 'json', f]).stdout);
  const v = j.streams.find((s) => s.codec_type === 'video'),
    a = j.streams.find((s) => s.codec_type === 'audio'),
    bad = [];
  if (!!v !== video) bad.push(`görüntü izi: ${!!v}`);
  if (!!a !== audio) bad.push(`ses izi: ${!!a}`);
  if (Math.abs(j.format.duration - dur) > 0.35) bad.push(`süre ${j.format.duration}≠${dur}`);
  if (v && video && (v.width !== w || Math.abs(v.nb_read_packets - frames) > 1))
    bad.push(`${v.width}px ${v.nb_read_packets} kare≠${frames}`);
  const dec = sh('ffmpeg', ['-v', 'error', '-i', f, '-f', 'null', '-']).stderr.trim();
  if (dec) bad.push(`çözme hatası: ${dec.slice(0, 200)}`);
  let off = '';
  if (video && audio && sync) {
    const b = sh('ffmpeg', [
      '-hide_banner',
      '-i',
      f,
      '-vf',
      'scale=2:2,negate,blackdetect=d=0.04:pix_th=0.2',
      '-af',
      'silencedetect=n=-30dB:d=0.3',
      '-f',
      'null',
      '-',
    ]).stderr;
    const fl = [...b.matchAll(/black_start:([\d.]+)/g)].map((m) => +m[1]).filter((t) => t > 1),
      be = [...b.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1]).filter((t) => t > 1);
    const ds = fl.map((t) => Math.min(...be.map((x) => Math.abs(x - t))));
    const worst = Math.max(...ds);
    off = ` senkron ${Math.round(worst * 1000)}ms (${fl.length} flaş)`;
    if (!fl.length || worst > 0.045) bad.push(`senkron kaydı ${worst}s [${fl}] [${be}]`);
  }
  return {
    bad,
    info: `${v?.codec_name || '-'}+${a?.codec_name || '-'} ${(+j.format.duration).toFixed(2)}s ${v?.nb_read_packets || 0} kare${off}`,
  };
}

let fail = 0;
const queue = [];
const test = (id, fn) => {
  if (!only || id.includes(only)) queue.push([id, fn]);
};
async function runOne([id, fn]) {
  try {
    const info = await fn(id);
    console.log(`✓ ${id.padEnd(26)} ${info || ''}`);
  } catch (e) {
    fail++;
    console.log(`✗ ${id.padEnd(26)} ${e.message.split('\n')[0]}`);
  }
}
const media1 = (page, type, exp, opt) => async (id) => {
  const p = await open(page);
  try {
    await waitItem(p, type);
    const { f } = await grab(p, id, dl(type, opt));
    const r = verify(f, exp);
    if (r.bad.length) throw new Error(`${r.bad.join('; ')} | ${p.errs}`);
    const w = await p.evaluate(() => __vy.tasks[0]?.warn);
    return r.info + (w ? ` [uyarı: ${w}]` : '');
  } finally {
    await p.context().close();
  }
};
const assert = (c, m) => {
  if (!c) throw new Error(m);
};

test('mp4-parcali-503', media1('direct.html', 'direct'));
test('mp4-range-yok', media1('norange.html', 'direct'));
test('mp4-cdn-referer', media1('cdn.html', 'direct'));
test('mp4-shadow-dom', media1('shadow.html', 'direct'));
test('mp4-json-icinde', media1('json.html', 'direct'));
test('mp4-blob', media1('blob.html', 'blob'));
test('hls-ts-master', media1('ts.html', 'hls'));
test('hls-ts-dusuk-kalite', media1('ts.html', 'hls', { w: 320 }, 1));
test('hls-ts-yalniz-ses', media1('ts.html', 'hls', { video: false }, 'audio'));
test('hls-cdn-referer', media1('cdnhls.html', 'hls'));
test('hls-aes128', media1('aes.html', 'hls'));
test('hls-fmp4-ayri-ses', media1('sep.html', 'hls'));
test('hls-byterange', media1('range.html', 'hls'));
test('hls-sureksizlik', media1('disc.html', 'hls', { dur: 16, frames: 400 }));
test('hls-aac-ayri-ses', media1('aac.html', 'hls'));
test('hls-sahte-png', media1('png.html', 'hls'));
test('hls-hevc-ham', media1('hevc.html', 'hls', { sync: false }));
test('dash-sablon', media1('dash.html', 'dash'));
test('dash-zaman-cizelgesi', media1('dasht.html', 'dash'));
test('dash-uzun-sure-bicimi', media1('dash-uzun.html', 'dash'));
test('dash-tek-dosya', media1('one.html', 'dash'));
test('dash-trusted-types-csp', media1('dash.html?tt', 'dash'));
test('dash-webm-vp9-opus', media1('webm.html', 'dash'));
test('dash-webm-av1-opus', media1('av1.html', 'dash'));
test('dash-yalniz-ses', media1('dash.html', 'dash', { video: false }, 'audio'));
test('hls-canli', async (id) => {
  const p = await open('live.html');
  await waitItem(p, 'hls');
  const { f } = await grab(p, id, async (q) => {
    const r = dl('hls')(q);
    await q.waitForTimeout(6500);
    await q.evaluate(() => __vy.tasks[0].finishEarly());
    return r;
  });
  const r = verify(f);
  assert(!r.bad.length, r.bad.join('; '));
  return r.info;
});
test('hls-canli-bozuk-parca', async (id) => {
  const p = await open('live-bozuk.html');
  await waitItem(p, 'hls');
  const { f } = await grab(p, id, dl('hls'));
  const r = verify(f, { dur: 8, frames: 200 });
  assert(!r.bad.length, r.bad.join('; '));
  const t = await p.evaluate(() => ({ status: __vy.tasks[0].status, warn: __vy.tasks[0].warn, retry: !!__vy.tasks[0].retry }));
  assert(t.status === 'done' && /yarıda kesildi/.test(t.warn) && !t.retry, JSON.stringify(t));
  assert(await p.evaluate(() => __vy.ui.toasts.textContent.includes(__vy.tasks[0].warn)), 'uyarı bitince gösterilmedi');
  return r.info;
});
test('canli-duraklayinca-devam', async () => {
  const p = await open('live.html');
  await waitItem(p, 'hls');
  const acts = await p.evaluate(async () => {
    void __vy.download([...__vy.items.values()][0], false);
    await new Promise((r) => setTimeout(r, 1000));
    const t = __vy.tasks[0],
      names = () => [...__vy.ui.taskView(t).querySelectorAll('.act button')].map((b) => b.textContent);
    const run = names();
    t.pause('Ağ hatası. “Devam” ile yeniden dene.');
    const paused = names();
    [...__vy.ui.taskView(t).querySelectorAll('.act button')].find((b) => b.textContent === 'Devam')?.click();
    const res = { run, paused, status: t.status };
    t.cancel();
    return res;
  });
  assert(acts.run.join() === 'Bitir ve kaydet,İptal' && acts.paused.join() === 'Devam,Bitir ve kaydet,İptal', JSON.stringify(acts));
  assert(acts.status === 'run', acts.status);
  await p.context().close();
});
// Sonu gelmeyen doğrudan yayın: "Bitir ve kaydet" o ana kadar geleni dosyaya yazar.
const liveUrl = (q, host = 'localhost:8801') => `http://${host}/canli?${q}`;
const addLive = (p, url) =>
  p.evaluate((u) => {
    const x = document.createElement('video');
    x.id = 'v';
    x.muted = true;
    x.src = u;
    x.style.cssText = 'width:640px;height:360px';
    document.body.append(x);
  }, url);
// Sabit süre beklenmez: makine yavaşsa yayının sonu henüz gelmemiş olur.
const grabLive = (p, id) =>
  grab(p, id, async (q) => {
    const r = dl('direct')(q);
    const url = new URL(await q.evaluate(() => v.src));
    const live = lives[url.pathname + url.search];
    await q.waitForFunction((n) => __vy.tasks[0]?.bytes >= n, live.size, { timeout: 30000 });
    await q.waitForTimeout(500);
    if (url.searchParams.has('kop')) {
      for (const x of live.open) x.destroy();
      await q.waitForFunction(() => !__vy.tasks[0].active, null, { timeout: 10000 });
    }
    await q.evaluate(() => __vy.tasks[0].active && __vy.tasks[0].finishEarly());
    return r;
  });
for (const [id, q, exp, warn] of [
  ['h264-opus', 'f=h264-opus.mkv', {}],
  ['h264-aac', 'f=h264-aac.mkv&t=video/x-matroska', {}],
  ['hevc-opus', 'f=hevc-opus.mkv&t=video/x-matroska', { sync: false }],
  ['kopan', 'f=h264-opus.mkv&kop', {}, /yarıda kesildi/],
  ['vorbis-ham', 'f=vp8-vorbis.webm&t=video/webm', {}, /özgün biçimiyle/],
]) {
  test(`canli-${id}`, async (name) => {
    const p = await open('bos.html');
    await addLive(p, liveUrl(q));
    await waitItem(p, 'direct');
    const { f } = await grabLive(p, name);
    const r = verify(f, exp);
    const t = await p.evaluate(() => ({ warn: __vy.tasks[0].warn, status: __vy.tasks[0].status, live: __vy.tasks[0].live }));
    assert(!r.bad.length, r.bad.join('; '));
    assert(t.live && t.status === 'done' && (warn ? warn.test(t.warn) : !t.warn), JSON.stringify(t));
    assert(f.endsWith(id === 'vorbis-ham' ? '.webm' : '.mp4'), f);
    await p.context().close();
    return r.info;
  });
}
test('canli-baska-site-gm', async (id) => {
  const p = await open('bos.html');
  await addLive(p, liveUrl('f=h264-opus.mkv&son', 'localhost:8802'));
  await waitItem(p, 'direct');
  const { f } = await grabLive(p, id);
  const r = verify(f);
  assert(!r.bad.length, r.bad.join('; '));
  assert(await p.evaluate(() => window.__streams?.length), 'akış isteği yapılmadı');
  return r.info;
});
test('canli-mediarecorder-h264', async (id) => {
  const p = await open('kayit.html');
  const b64 = await p.evaluate(async () => {
    const r = new MediaRecorder(v.srcObject, { mimeType: 'video/webm;codecs=h264' }),
      ch = [];
    r.ondataavailable = (e) => ch.push(e.data);
    r.start(200);
    await new Promise((s) => setTimeout(s, 3000));
    await new Promise((s) => {
      r.onstop = s;
      r.stop();
    });
    const u = new Uint8Array(await new Blob(ch).arrayBuffer());
    let s = '';
    for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
    return btoa(s);
  });
  recorded = Buffer.from(b64, 'base64');
  const q = await open('bos.html');
  await addLive(q, liveUrl('rec&t=video/webm;codecs=h264'));
  await waitItem(q, 'direct');
  const { f } = await grabLive(q, id);
  const j = JSON.parse(sh('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', f]).stdout).streams[0];
  // Gerçek zamanlı kareler eşit aralıklı değildir; zamanlar kare hızına yuvarlanmasın.
  const err = sh('ffmpeg', [
    '-v',
    'error',
    '-i',
    f,
    '-fps_mode',
    'passthrough',
    '-enc_time_base',
    '1:90000',
    '-f',
    'null',
    '-',
  ]).stderr.trim();
  assert(
    !err && j.codec_name === 'h264' && j.width === 640 && +j.nb_read_packets > 40,
    `${JSON.stringify([j.width, j.nb_read_packets])} ${err}`,
  );
  return `${j.nb_read_packets} kare`;
});
test('canli-menu-metni', async () => {
  const p = await open('kayit.html');
  await p.evaluate(() => {
    v.srcObject = null;
    v.src = '/canli?f=vp8-vorbis.webm&t=video/webm';
  });
  await p.waitForFunction(() => v.readyState >= 2);
  const b = await hoverPin(p, 'v');
  await p.mouse.click(b.x + 48, b.y + 18);
  await p.waitForTimeout(900);
  const m = await menuRows(p);
  assert(/^Canlı yayını kaydet360p/.test(m.rows[0].t), m.rows.map((x) => x.t).join('|'));
  return m.rows[0].t;
});
// MP4'e çevrilemeyen oynatıcı akışı özgün biçimiyle kaydedilir.
test('mse-vorbis-ham', async (id) => {
  const p = await open('bos.html');
  await p.evaluate(async () => {
    const x = document.body.appendChild(document.createElement('video')),
      ms = new MediaSource();
    x.src = URL.createObjectURL(ms);
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    const sb = ms.addSourceBuffer('video/webm;codecs="vp8,vorbis"');
    const d = await (await fetch('/canli/vp8-vorbis.webm')).arrayBuffer();
    sb.appendBuffer(d);
    await new Promise((r) => sb.addEventListener('updateend', r, { once: true }));
  });
  const { f } = await grab(p, id, (q) => q.evaluate(() => __vy.download(__vy.mseList[0], false)));
  const r = verify(f);
  assert(!r.bad.length && f.endsWith('.webm'), `${f} ${r.bad.join('; ')}`);
  return r.info;
});
// Gizli sekme: Chrome sayfa zamanlayıcılarını dakikada bire indirir; liste yine zamanında yenilenmeli.
test('canli-arka-plan', async (id) => {
  const p = await open('live-gizli.html');
  await waitItem(p, 'hls');
  const { f } = await grab(p, id, async (q) => {
    await q.evaluate(() => {
      const st = window.setTimeout;
      window.setTimeout = (fn, ms, ...a) => st(fn, ms >= 1000 ? 60000 : ms, ...a);
    });
    const r = dl('hls')(q);
    await q.waitForTimeout(6500);
    await q.evaluate(() => __vy.tasks[0].finishEarly());
    return r;
  });
  const r = verify(f);
  assert(!r.bad.length, r.bad.join('; '));
  return r.info;
});
test('drm-reddi', async () => {
  const p = await open('dash-drm.html');
  await waitItem(p, 'dash');
  await dl('dash')(p);
  assert(await p.evaluate(() => __vy.tasks.length === 0 && [...__vy.items.values()][0].drm), 'DRM engellenmedi');
});
test('iframe-ust-panele', async () => {
  const p = await open('frame.html');
  await waitItem(p, 'hls');
  const i = await p.evaluate(() => {
    const x = [...__vy.items.values()].find((y) => y.type === 'hls');
    return { frame: x.frame, state: x.state, n: x.opts?.length };
  });
  assert(i.frame === '127.0.0.1' && i.state === 'ok', JSON.stringify(i));
  return JSON.stringify(i);
});
for (const [id, page] of [
  ['mse-hlsjs-tumu', 'hlsjs.html'],
  ['mse-dashjs-webm-tumu', 'dashjs.html'],
]) {
  test(id, async () => {
    const p = await open(page);
    await p.waitForFunction(() => __vy.mseList.some((c) => c.bytes && c.video()?.duration > 0), null, { timeout: 10000 });
    const { f } = await grab(p, id, (q) => q.evaluate(() => __vy.grabAll(__vy.mseList.find((c) => c.bytes))));
    const r = verify(f);
    assert(!r.bad.length, `${r.bad.join('; ')} | ${p.errs}`);
    return `${r.info} ${await p.evaluate(() => __vy.tasks[0].warn)}`;
  });
}
test('kalici-404-kismi-kayit', async (id) => {
  const p = await open('eksik.html');
  await waitItem(p, 'hls');
  const { f } = await grab(p, id, async (q) => {
    const r = dl('hls')(q);
    await q.waitForFunction(() => __vy.tasks[0]?.status === 'pause', null, { timeout: 20000 });
    assert(/404/.test(await q.evaluate(() => __vy.tasks[0].note)), 'hata notu yok');
    await q.evaluate(() => __vy.tasks[0].finishEarly());
    return r;
  });
  const r = verify(f, { dur: 12, frames: 300 });
  assert(!r.bad.length, r.bad.join('; '));
  return r.info;
});
test('diske-dogrudan-yazma', async (id) => {
  const p = await open('ts.html');
  await waitItem(p, 'hls');
  // Kayıt penceresi otomatik sürülemez; aynı dosya API'sini kullanan OPFS tutamacı verilir.
  const b64 = await p.evaluate(async () => {
    const h = await (await navigator.storage.getDirectory()).getFileHandle('x.mp4', { create: true });
    window.showSaveFilePicker = async () => h;
    await __vy.download(
      [...__vy.items.values()].find((i) => i.type === 'hls'),
      true,
    );
    const b = new Uint8Array(await (await h.getFile()).arrayBuffer());
    let s = '';
    for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
    return btoa(s);
  });
  const f = path.join(out, `${id}.mp4`);
  fs.writeFileSync(f, Buffer.from(b64, 'base64'));
  const r = verify(f);
  assert(!r.bad.length, r.bad.join('; '));
  return r.info;
});
test('gercek-zamanli-kayit', async (id) => {
  const p = await open('kayit.html');
  await p.waitForTimeout(1500);
  const { f } = await grab(p, id, async (q) => {
    const r = q.evaluate(() => {
      const b = [...document.querySelectorAll('video')][0];
      return __vy.download({ type: 'record', el: b });
    });
    await q.waitForTimeout(3000);
    await q.evaluate(() => __vy.tasks[0].finishEarly());
    return r;
  });
  const n = +sh('ffprobe', [
    '-v',
    'error',
    '-count_packets',
    '-select_streams',
    'v',
    '-show_entries',
    'stream=nb_read_packets',
    '-of',
    'csv=p=0',
    f,
  ]).stdout.trim();
  assert(n > 40, `yalnızca ${n} kare`);
  return `${n} kare`;
});
// ── Videonun üstündeki düğme ──
const pinBox = (p, id) =>
  p.evaluate((i) => {
    const v = document.getElementById(i),
      b = __vy.ui.pins.get(v);
    if (!b || b.hidden) return null;
    const r = b.getBoundingClientRect(),
      q = v.getBoundingClientRect();
    return { x: r.left, y: r.top, mid: r.left + r.width / 2 - q.left - q.width / 2, top: r.top - q.top, text: b.textContent };
  }, id);
const hoverPin = async (p, id) => {
  await p.evaluate((i) => document.getElementById(i).scrollIntoView({ block: 'center' }), id);
  await p.waitForTimeout(150);
  const r = await p.locator(`#${id}`).boundingBox();
  await p.mouse.move(r.x + 200, r.y + 100);
  await p.mouse.move(r.x + 210, r.y + 130);
  await p.waitForTimeout(300);
  return pinBox(p, id);
};
test('dugme-kaydirmada-sabit', async () => {
  const p = await open('akis.html');
  await p.setViewportSize({ width: 900, height: 700 });
  const a = await hoverPin(p, 'v1');
  assert(a && Math.abs(a.mid) < 1 && a.top === 10 && a.text === '', JSON.stringify(a));
  await p.evaluate(() => scrollBy(0, 90));
  await p.waitForTimeout(100);
  const b = await pinBox(p, 'v1');
  assert(Math.abs(b.mid) < 1 && b.top === 10 && Math.abs(a.y - b.y - 90) < 1, JSON.stringify([a, b]));
  await hoverPin(p, 'v4');
  await p.evaluate(() => {
    kutu.scrollTop = 120;
  });
  await p.waitForTimeout(100);
  const c = await pinBox(p, 'v4'),
    k = await p.evaluate(() => kutu.getBoundingClientRect().top);
  assert(Math.abs(c.y - k - 10) < 1, `iç kaydırma ${JSON.stringify(c)} ${k}`);
  await p.evaluate(() => {
    kutu.scrollTop = 600;
  });
  await p.waitForTimeout(100);
  assert((await pinBox(p, 'v4')) === null, 'görünmeyen videoda düğme kaldı');
});
test('drm-dugme-gizli', async () => {
  const p = await open('akis.html');
  await p.setViewportSize({ width: 900, height: 700 });
  assert(await hoverPin(p, 'v4'), 'DRM öncesi düğme yok');
  await p.evaluate(() => v4.dispatchEvent(new Event('encrypted')));
  await p.waitForTimeout(400);
  assert((await pinBox(p, 'v4')) === null, 'şifreli videoda düğme kaldı');
  assert((await hoverPin(p, 'v4')) === null, 'üzerine gelince düğme yeniden çıktı');
  assert(await hoverPin(p, 'v1'), 'DRM’siz videonun düğmesi de gizlendi');
  // Aynı öğeye yeni video yüklenince düğme geri gelir.
  await p.evaluate(() => v4.load());
  await p.waitForTimeout(500);
  assert(await hoverPin(p, 'v4'), 'yeni videoda düğme geri gelmedi');
  // Manifestten anlaşılan DRM
  await p.evaluate(() => {
    __vy.items.get(v4.currentSrc.split('#')[0]).drm = true;
  });
  await p.waitForTimeout(100);
  assert((await pinBox(p, 'v4')) === null, 'manifesti DRM’li videoda düğme kaldı');
  // Gölge kökteki oynatıcı
  await p.evaluate(() => {
    const d = document.body.appendChild(document.createElement('div'));
    window.golge = d.attachShadow({ mode: 'open' }).appendChild(document.createElement('video'));
    window.golge.dispatchEvent(new Event('encrypted'));
    __vy.ui.hoverEl = window.golge;
    window.golge.style.cssText = 'display:block;width:400px;height:300px';
    d.scrollIntoView();
    __vy.ui.track();
  });
  await p.waitForTimeout(200);
  assert(await p.evaluate(() => !__vy.ui.pins.has(window.golge)), 'gölge kökteki DRM’li videoda düğme çıktı');
});
// v1 ve v2 aynı sürede: eşleşme belirsiz, oynatıcı akışından doğru video gelmeli. v3 süresiyle ayrılır, v4 doğrudan dosya.
for (const [id, exp] of [
  ['v1', {}],
  ['v2', { w: 320 }],
  ['v3', { dur: 16, frames: 400 }],
  ['v4', {}],
]) {
  test(`tek-tik-${id}`, async (name) => {
    const p = await open('akis.html');
    await p.setViewportSize({ width: 900, height: 700 });
    await p.waitForFunction(() => __vy.mseList.filter((c) => c.bytes && c.video()?.readyState >= 2).length === 3);
    const b = await hoverPin(p, id);
    const { f } = await grab(p, name, async (q) => {
      await q.mouse.click(b.x + 20, b.y + 20);
      await q.waitForFunction(() => __vy.tasks.length);
      assert(!(await q.evaluate(() => __vy.ui.menuFor)), 'menü açıldı');
      await q.waitForFunction(() => !__vy.tasks[0].active, null, { timeout: 50000 });
    });
    const r = verify(f, exp);
    assert(!r.bad.length, r.bad.join('; '));
    return r.info;
  });
}
const shot = (p, n) => p.screenshot({ path: path.join(out, `ui-${n}.png`) });
const menuRows = (p) =>
  p.evaluate(() => {
    const b = __vy.ui.pins.get(__vy.ui.menuFor);
    if (!b || b.menu.hidden) return null;
    const r = b.menu.getBoundingClientRect();
    return {
      rect: [r.left, r.top, r.right, r.bottom],
      w: r.width,
      h: r.height,
      rows: [...b.menu.querySelectorAll('button,label,.n')].map((x) => {
        const q = x.getBoundingClientRect();
        return { t: x.textContent, x: q.x + 20, y: q.y + q.height / 2 };
      }),
    };
  });
const clickRow = async (p, re, page = p) => {
  const m = await menuRows(p),
    row = m.rows.find((x) => re.test(x.t));
  assert(row, `${re} yok: ${m.rows.map((x) => x.t)}`);
  await page.mouse.click(row.x, row.y);
  await page.waitForTimeout(150);
};
test('mini-menu-kalite', async (id) => {
  const p = await open('coklu.html');
  await p.setViewportSize({ width: 900, height: 620 });
  await p.waitForFunction(() => v1.readyState >= 2);
  const b = await hoverPin(p, 'v1');
  await shot(p, '1-dugme');
  await p.mouse.click(b.x + 48, b.y + 18);
  await p.waitForTimeout(600);
  const m = await menuRows(p);
  await shot(p, '2-menu');
  assert(m.w <= 215 && m.h < 260 && m.rect[0] >= 0 && m.rect[3] <= 620, `menü boyutu ${m.w}x${m.h}`);
  assert(/^360p/.test(m.rows[0].t) && /^180p/.test(m.rows[1].t), m.rows.map((x) => x.t).join('|'));
  await clickRow(p, /^Diğer/);
  await clickRow(p, /yt-dlp/);
  assert(/^yt-dlp --referer 'http/.test(await p.evaluate(() => window.__clip)), 'komut kopyalanmadı');
  await clickRow(p, /^Ayarlar/);
  await shot(p, '3-ayarlar');
  await clickRow(p, /Geri/);
  await clickRow(p, /Geri/);
  const { f } = await grab(p, id, async (q) => {
    await clickRow(q, /^180p/);
    assert((await menuRows(q)) === null, 'menü kapanmadı');
    await q.waitForFunction(() => __vy.tasks.length && !__vy.tasks[0].active);
  });
  const r = verify(f, { w: 320 });
  assert(!r.bad.length, r.bad.join('; '));
  assert(!p.errs.length, p.errs.join());
  return r.info;
});
// Tek seçenek olduğunda da çözünürlük yazar; yalnızca ses satırında yazmaz.
for (const [id, page, vid, want] of [
  ['tek-dosya', 'akis.html', 'v4', /^Özgün dosya360p · MP4/],
  ['tek-akis', 'akis.html', 'v3', /^Özgün kalite360p$/],
  ['belirsiz-akis', 'akis.html', 'v2', /^Şu anki kalite180p0:20 · ~[\d.]+ KB$/],
  ['blob', 'blob.html', 'v', /^Özgün dosya360p · /],
  ['kayit', 'kayit.html', 'v', /^Kaydı başlat360p · gerçek zamanlı$/],
]) {
  test(`cozunurluk-${id}`, async () => {
    const p = await open(page);
    await p.setViewportSize({ width: 900, height: 700 });
    await p.waitForFunction((i) => document.getElementById(i).readyState >= 2, vid);
    const b = await hoverPin(p, vid);
    await p.mouse.click(b.x + 48, b.y + 18);
    await p.waitForTimeout(900);
    const m = await menuRows(p);
    assert(want.test(m.rows[0].t), m.rows.map((x) => x.t).join('|'));
    assert(!m.rows.some((x) => /^Yalnızca ses.*\dp/.test(x.t)), 'ses satırında çözünürlük var');
    assert(!p.errs.length, p.errs.join());
    await p.context().close();
    return m.rows[0].t;
  });
}
test('yakalanan-boyut-sure', async () => {
  const p = await open('hlsjs.html');
  await p.setViewportSize({ width: 900, height: 700 });
  await p.evaluate(() => Object.defineProperty(v, 'duration', { get: () => Infinity }));
  await p.waitForFunction(() => v.readyState >= 2 && __vy.mseList[0]?.seconds() >= 1);
  const b = await hoverPin(p, 'v');
  await p.mouse.click(b.x + 48, b.y + 18);
  await p.waitForTimeout(900);
  const first = await menuRows(p);
  await shot(p, 'yakalanan');
  assert(
    /^Canlı yayını kaydet360p$/.test(first.rows[0].t) && /^Yakalanan kısmı indir360p0:\d\d · [\d.]+ KB$/.test(first.rows[1].t),
    first.rows.map((x) => x.t).join('|'),
  );
  assert(first.w <= 215, `menü genişliği ${first.w}`);
  // Yakalama sürdükçe metin güncellenir, satır yeniden kurulmaz.
  const same = await p.evaluate(async () => {
    const row = () => __vy.ui.pins.get(v).menu.querySelectorAll('button')[1],
      a = row(),
      t = a.textContent;
    __vy.mseList[0].bytes += 5e6;
    await new Promise((r) => setTimeout(r, 700));
    return a === row() && t !== a.textContent && / MB$/.test(a.textContent);
  });
  assert(same, 'boyut güncellenmedi ya da satır yeniden kuruldu');
  // Sınır dolunca saklanmayan veri süreye eklenmez.
  const [before, after] = await p.evaluate(async () => {
    const c = __vy.mseList[0];
    c.full = true;
    await new Promise((r) => setTimeout(r, 300));
    const s = c.seconds();
    v.currentTime = 12;
    await new Promise((r) => setTimeout(r, 1500));
    return [s, c.seconds()];
  });
  assert(before === after, `sınır dolunca süre arttı: ${before} → ${after}`);
  assert(!p.errs.length, p.errs.join());
  return first.rows[1].t;
});
// Yalnızca oynatıcıdan okunabilen canlı yayın: tek tıkla başlar, veri dosyaya aktıkça bellekten düşer.
for (const [id, page, manual] of [
  ['biten', 'hlsjs.html', false],
  ['elle', 'hlsjs.html', true],
  ['webm', 'dashjs.html', false],
]) {
  test(`oynatici-kaydi-${id}`, async (name) => {
    const p = await open(page);
    await p.setViewportSize({ width: 900, height: 700 });
    await p.evaluate(() => Object.defineProperty(v, 'duration', { get: () => Infinity }));
    await p.waitForFunction(() => v.readyState >= 2 && __vy.mseList.some((c) => c.bytes));
    const b = await hoverPin(p, 'v');
    const memory = () =>
      p.evaluate(() => {
        const c = __vy.mseList.find((x) => x.buffers.length);
        return { left: c.bytes, saved: __vy.tasks[0].bytes, warn: __vy.tasks[0].warn };
      });
    const freed = (m) => m.left < m.saved / 4 && !m.warn;
    let left = null;
    const { f } = await grab(p, name, async (q) => {
      await q.mouse.click(b.x + 20, b.y + 18);
      await q.waitForFunction(() => __vy.tasks[0]?.live);
      await q.evaluate(() => {
        v.playbackRate = 4;
        v.play();
      });
      if (manual) {
        await q.waitForFunction(() => v.currentTime > 7);
        // Kayıt bitince oynatıcı veri almayı sürdürür; bellek bu yüzden kayıt sürerken ölçülür.
        for (const end = Date.now() + 5000; !freed((left = await memory())) && Date.now() < end;) await q.waitForTimeout(50);
        await q.mouse.click(b.x + 20, b.y + 18); // ikinci tık bitirir
      }
      await q.waitForFunction(() => !__vy.tasks[0].active, null, { timeout: 30000 });
    });
    left ||= await memory();
    assert(freed(left), JSON.stringify(left));
    if (manual) {
      const d = +sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).stdout;
      assert(d > 7 && d <= 20.1, `süre ${d}`);
      const err = sh('ffmpeg', ['-v', 'error', '-i', f, '-f', 'null', '-']).stderr.trim();
      assert(!err, err);
      return `${d} s`;
    }
    const r = verify(f);
    assert(!r.bad.length, `${r.bad.join('; ')} | ${p.errs}`);
    return `${r.info} ${JSON.stringify(left)}`;
  });
}
// Canlı kayıt sürerken sayfa kapanır ya da yenilenirse o ana kadarki bölüm iner.
for (const [id, page, start, act] of [
  ['oynatici-yenileme', 'hlsjs.html', 'pin', 'reload'],
  ['oynatici-kapatma', 'hlsjs.html', 'pin', 'close'],
  ['hls', 'live.html', 'hls', 'close'],
  ['dogrudan', 'bos.html', 'direct', 'close'],
  ['gercek-zamanli', 'kayit.html', 'pin', 'reload'],
  ['vazgecme', 'hlsjs.html', 'pin', 'stay'],
]) {
  test(`kapanista-${id}`, async (name) => {
    const dir = path.join(out, `${name}-inen`);
    fs.mkdirSync(dir, { recursive: true });
    const own =
      act !== 'stay' &&
      (await chromium.launchPersistentContext(path.join(out, `${name}-profil`), {
        ...launch,
        acceptDownloads: true,
        locale: 'tr-TR',
        downloadsPath: dir,
      }));
    if (own) await own.newPage(); // son sekme kapanınca tarayıcı kapanmasın
    const p = await open(page, 'tr-TR', null, own);
    p.on('dialog', (d) => (act === 'stay' ? d.dismiss() : d.accept()));
    await p.setViewportSize({ width: 900, height: 700 });
    if (start === 'direct') await addLive(p, liveUrl('f=h264-opus.mkv'));
    if (page === 'hlsjs.html') await p.evaluate(() => Object.defineProperty(v, 'duration', { get: () => Infinity }));
    if (start === 'pin') {
      await p.waitForFunction(() => v.readyState >= 2);
      await p.waitForTimeout(600);
      const b = await hoverPin(p, 'v');
      await p.mouse.click(b.x + 20, b.y + 18);
    } else {
      await waitItem(p, start);
      await p.mouse.click(5, 5);
      p.evaluate((t) => {
        __vy.download(
          [...__vy.items.values()].find((x) => x.type === t),
          false,
        );
      }, start);
    }
    await p.waitForFunction(() => __vy.tasks[0]?.live);
    await p.waitForTimeout(3000);
    const f = path.join(out, `${name}.${start === 'pin' && page === 'kayit.html' ? 'bin' : 'mp4'}`);
    if (act === 'stay') {
      const wait = p.waitForEvent('download', { timeout: 15000 });
      p.reload().catch(() => {});
      await (await wait).saveAs(f);
    } else {
      // Kapanan sayfanın indirme olayı Playwright'a her zaman ulaşmaz; diske inen dosyaya bakılır.
      if (act === 'close') await p.close({ runBeforeUnload: true });
      else p.reload().catch(() => {});
      const files = () => fs.readdirSync(dir).filter((x) => fs.statSync(path.join(dir, x), { throwIfNoEntry: false })?.size > 1000);
      await until(() => files().length);
      await new Promise((r) => setTimeout(r, 500));
      fs.copyFileSync(path.join(dir, files()[0]), f);
    }
    const n = +sh('ffprobe', [
      '-v',
      'error',
      '-count_packets',
      '-select_streams',
      'v',
      '-show_entries',
      'stream=nb_read_packets',
      '-of',
      'csv=p=0',
      f,
    ]).stdout.split(/\s/)[0];
    const err = sh('ffmpeg', ['-v', 'error', '-i', f, '-fps_mode', 'passthrough', '-enc_time_base', '1:90000', '-f', 'null', '-'])
      // Chrome WebM parçasını blok ortasında bölebilir; aniden kapanan kayıtta yalnızca o son blok yarım kalır.
      .stderr.replace(/^\[matroska,webm @ \w+\] File ended prematurely at pos\. .*$/m, '')
      .trim();
    assert(!err && n > 40, `${n} kare ${err}`);
    if (act === 'stay') {
      await p.waitForTimeout(900);
      const s = await p.evaluate(() => [__vy.tasks[0].status, __vy.ui.wrap.textContent.includes('kayıt sürüyor')]);
      assert(s[0] === 'run' && s[1], JSON.stringify(s));
      const { f: f2 } = await grab(p, `${name}-devam`, async (q) => {
        await q.evaluate(() => {
          v.playbackRate = 4;
          v.play();
        });
        await q.waitForFunction(() => !__vy.tasks[0].active, null, { timeout: 30000 });
      });
      const r = verify(f2);
      assert(!r.bad.length, r.bad.join('; '));
    }
    await p.context().close();
    return `${n} kare`;
  });
}
// Yayın kesilince (ör. herkese açık yayın bitince) kayıt kendiliğinden bitip iner.
for (const [id, page, type] of [
  ['oynatici', 'hlsjs.html', 'pin'],
  ['dogrudan', 'bos.html', 'direct'],
  ['hls', 'live-donan.html', 'hls'],
  ['kayit', 'kayit.html', 'pin'],
]) {
  test(`yayin-kesilince-${id}`, async (name) => {
    const p = await open(page);
    await p.setViewportSize({ width: 900, height: 700 });
    await p.evaluate(() => Object.assign(__vy.IDLE, { shown: 4000, hidden: 4000, paused: 4000 }));
    if (type === 'direct') await addLive(p, liveUrl('f=h264-opus.mkv'));
    if (page === 'hlsjs.html') await p.evaluate(() => Object.defineProperty(v, 'duration', { get: () => Infinity }));
    const { f } = await grab(p, name, async (q) => {
      if (type === 'pin') {
        await q.waitForFunction(() => v.readyState >= 2);
        await q.waitForTimeout(600);
        const b = await hoverPin(q, 'v');
        assert(await q.evaluate(() => /rec/.test(__vy.ui.pins.get(v).className)), 'kayıt simgesi yok');
        await shot(q, `canli-dugme-${id}`);
        await q.mouse.click(b.x + 20, b.y + 18);
      } else {
        await waitItem(q, type);
        q.evaluate((t) => {
          __vy.download(
            [...__vy.items.values()].find((x) => x.type === t),
            false,
          );
        }, type);
      }
      await q.waitForFunction(() => __vy.tasks[0]?.live);
      if (page === 'kayit.html') setTimeout(() => q.evaluate(() => (v.srcObject = null)).catch(() => {}), 2500);
      await q.waitForTimeout(700);
      await shot(q, `canli-kayit-${id}`);
      await q.waitForFunction(() => !__vy.tasks[0].active, null, { timeout: 30000 });
    });
    const s = await p.evaluate(() => [__vy.tasks[0].status, __vy.tasks[0].cut, __vy.ui.wrap.textContent.includes('Yayın kesildi')]);
    assert(s[0] === 'done' && s[1] && s[2], JSON.stringify(s));
    const n = +sh('ffprobe', [
      '-v',
      'error',
      '-count_packets',
      '-select_streams',
      'v',
      '-show_entries',
      'stream=nb_read_packets',
      '-of',
      'csv=p=0',
      f,
    ]).stdout.split(/\s/)[0];
    assert(n > 40, `${n} kare`);
    await p.context().close();
    return `${n} kare`;
  });
}
// Simge ve ok iki ayrı bölümdür: yalnızca farenin olduğu bölüm koyulaşır, hiçbiri açılıp solmaz.
test('dugme-uzerine-gelince', async (id) => {
  const p = await open('kayit.html');
  await p.setViewportSize({ width: 900, height: 700 });
  await p.addStyleTag({ content: 'video{filter:brightness(0) invert(.6)}' });
  await p.waitForFunction(() => v.readyState >= 2);
  const b = await hoverPin(p, 'v');
  const clip = { x: b.x - 10, y: b.y - 10, width: 84, height: 56 };
  const light = async (n) => {
    const f = path.join(out, `ui-${id}-${n}.png`);
    await p.screenshot({ path: f, clip });
    // Simgenin solundaki ve okun altındaki boş zeminin ortalaması
    return ['4:10:14:22', '10:4:55:38'].map(
      (c) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=${c},scale=1:1,format=gray`, '-f', 'rawvideo', '-']).stdout[0],
    );
  };
  await p.waitForTimeout(300);
  const idle = await light('once');
  const seen = [idle];
  for (const [n, x] of [
    ['simge', 20],
    ['ok', 50],
  ]) {
    await p.mouse.move(b.x + x, b.y + 18);
    await p.waitForTimeout(400);
    seen.push(await light(n));
  }
  const [, go, more] = seen,
    note = `simge/ok zemini ${seen.map((x) => x.join('/')).join(' → ')}`;
  assert(go[0] < idle[0] - 15 && Math.abs(go[1] - idle[1]) < 4, note);
  assert(more[1] < idle[1] - 15 && Math.abs(more[0] - idle[0]) < 4, note);
  return note;
});
// Süren işte düğme yalnızca fare videodayken görünür; duraklatma, hata ve çerçevede kalır.
test('surerken-gizlenme', async () => {
  const p = await open('kayit.html');
  await p.setViewportSize({ width: 900, height: 700 });
  await p.waitForFunction(() => v.readyState >= 2);
  const shown = (want, why) =>
    p
      .waitForFunction((w) => !!__vy.ui.pins.get(v)?.isConnected === w, want, { timeout: 2500 })
      .catch(() => {
        throw new Error(why);
      });
  const away = () => p.mouse.move(880, 690);
  let b = await hoverPin(p, 'v');
  await p.mouse.click(b.x + 20, b.y + 18);
  await p.waitForFunction(() => __vy.tasks[0]?.live && __vy.tasks[0].status === 'run');
  await away();
  await shown(false, 'kayıt sürerken gizlenmedi');
  await p.waitForFunction(() => !__vy.ui.dock.hidden, null, { timeout: 1000 });
  for (const st of ['pause', 'err']) {
    await p.evaluate((s) => {
      __vy.tasks[0].status = s;
      __vy.tasks[0].endedAt = Date.now();
      __vy.ui.render();
    }, st);
    await shown(true, `${st} durumunda görünmüyor`);
    await p.evaluate(() => {
      __vy.tasks[0].status = 'run';
      __vy.ui.render();
    });
    await shown(false, `${st} sonrası gizlenmedi`);
  }
  await p.waitForTimeout(1000);
  b = await hoverPin(p, 'v');
  await shown(true, 'fare dönünce çıkmadı');
  await p.mouse.move(b.x + 20, b.y + 18);
  await p.waitForTimeout(3300);
  await shown(true, 'fare düğmedeyken kayboldu');
  await p.mouse.move(b.x + 20, -20); // sekme çubuğuna çıkış
  await shown(false, 'fare pencereden çıkınca gizlenmedi');
  b = await hoverPin(p, 'v');
  await p.mouse.click(b.x + 20, b.y + 18);
  await p.waitForFunction(() => __vy.tasks[0].status === 'done', null, { timeout: 10000 });

  const q = await open('bos.html');
  await q.evaluate(() => {
    const f = document.createElement('iframe');
    f.src = 'http://127.0.0.1:8801/kayit.html';
    f.width = '700';
    f.height = '450';
    f.allow = 'autoplay';
    document.body.append(f);
  });
  const frame = () => q.frames().find((x) => x.url().includes('127.0.0.1'));
  await until(frame);
  const f = frame();
  await f.waitForFunction(() => window.v?.readyState >= 2);
  await f.evaluate(() => {
    __vy.ui.init();
    __vy.ui.pinClick(v);
  });
  await f.waitForFunction(() => __vy.tasks[0]?.status === 'run' && !__vy.ui.waiting.size);
  await q.waitForTimeout(700);
  assert(await f.evaluate(() => !__vy.ui.hoverEl && !!__vy.ui.pins.get(v)?.isConnected), 'çerçevede düğme kayboldu');
});
// Fare videodan çıkınca düğme 3 saniyelik süreyi beklemeden kaybolur.
test('cikinca-hemen-gizlenir', async () => {
  const p = await open('bos.html');
  await p.setViewportSize({ width: 900, height: 700 });
  await p.evaluate(() => {
    const f = document.createElement('iframe');
    f.src = 'http://127.0.0.1:8801/kayit.html';
    f.width = '700';
    f.height = '450';
    document.body.append(f);
  });
  const frame = () => p.frames().find((x) => x.url().includes('127.0.0.1'));
  await until(frame);
  const f = frame();
  await f.waitForFunction(() => window.v?.readyState >= 2);
  const box = await (await f.$('#v')).boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const gone = (t, why) =>
    t
      .waitForFunction(() => !__vy.ui.hoverEl && !__vy.ui.pins.size, null, { timeout: 1000 })
      .catch(() => {
        throw new Error(why);
      });
  await p.mouse.move(x, y);
  await p.waitForTimeout(150);
  await p.mouse.move(x + 5, y);
  await f.waitForFunction(() => __vy.ui.pins.get(v)?.isConnected);
  await p.mouse.move(880, 690); // çerçeveden üst sayfaya
  await gone(f, 'çerçeveden çıkınca gizlenmedi');

  const q = await open('kayit.html');
  await q.setViewportSize({ width: 900, height: 700 });
  await q.waitForFunction(() => v.readyState >= 2);
  await hoverPin(q, 'v');
  const r = await (await q.$('#v')).boundingBox();
  await q.waitForTimeout(200);
  await q.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await q.mouse.move(880, 690); // aynı 120 ms içinde
  await gone(q, 'hızlı çıkışta gizlenmedi');
});
test('kose-etiketi', async () => {
  const p = await open('coklu.html');
  await p.setViewportSize({ width: 900, height: 620 });
  await p.waitForFunction(() => v1.readyState >= 2);
  await hoverPin(p, 'v1');
  await waitItem(p, 'hls');
  // Parçalar bekletilir; yoksa kısa örnek, etiketler denetlenirken inip bitebilir.
  await p.route(/\.(ts|m4s|mp4|aac)(\?|$)/, () => {});
  await p.evaluate(() => {
    __vy.download(
      [...__vy.items.values()].find((x) => x.type === 'hls'),
      false,
      v1,
    );
    __vy.tasks[0].pause();
  });
  const seen = await p.evaluate(async () => {
    const t = __vy.tasks[0],
      out = [];
    const show = (x) => {
      Object.assign(t, x);
      __vy.ui.render();
      const r = __vy.ui.dock.lastChild.getBoundingClientRect();
      out.push([__vy.ui.dockGo.textContent, __vy.ui.dock.className, innerWidth - r.right, r.width]);
    };
    show({});
    show({ status: 'run', done: 45, total: 100 });
    show({ total: 0, bytes: 5 * 2 ** 20 });
    show({ live: true, started: Date.now() - 754000, bytes: 480 * 2 ** 20 });
    return out;
  });
  await shot(p, 'etiket-kayit');
  assert(
    JSON.stringify(seen.map((x) => x[0])) === JSON.stringify(['Duraklatıldı', '%45', '5.0 MB', '12:34 · 480 MB']),
    JSON.stringify(seen),
  );
  assert(/rec on/.test(seen[3][1]) && seen.every((x) => Math.abs(x[2] - 14) < 1 && x[3] < 180), JSON.stringify(seen));
  await p.evaluate(() => {
    Object.assign(__vy.tasks[0], { live: false, done: 45, total: 100 });
    __vy.ui.render();
  });
  await shot(p, 'etiket-indirme');
  await p.evaluate(() => __vy.ui.dockGo.click());
  assert(await p.evaluate(() => !__vy.ui.dockMenu.hidden && /İptal/.test(__vy.ui.dockMenu.textContent)), 'ayrıntılar açılmadı');
  await shot(p, 'etiket-acik');
});
// Dil seçimi: her görünümdeki tüm metin, başlık ve etiketler toplanır.
const TR_WORDS = /[çğıöşüÇĞİÖŞÜ]|\b(Devam|Kaydet|Kapat|Geri|Ses|Duraklat|kopyala|sn)\b|%\d/;
for (const [locale, want, other] of [
  ['en-US', /Audio only[\s\S]*Ask where to save[\s\S]*More/, TR_WORDS],
  ['de-DE', /Audio only/, TR_WORDS],
  ['tr-TR', /Yalnızca ses[\s\S]*Kayıt yerini sor[\s\S]*Diğer/, /Audio|Ask|More|Settings|Copy/],
]) {
  test(`dil-${locale}`, async () => {
    const p = await open('coklu.html', locale);
    await p.setViewportSize({ width: 900, height: 620 });
    await p.waitForFunction(() => v1.readyState >= 2);
    const seenText = [];
    const collect = async () => {
      await p.waitForTimeout(250);
      seenText.push(
        await p.evaluate(() =>
          [...__vy.ui.wrap.querySelectorAll('*')]
            .flatMap((e) => [e.title, e.ariaLabel, ...[...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data)])
            .filter((x) => x && x !== document.title && !x.includes('[360p]'))
            .join('\n'),
        ),
      );
    };
    const b = await hoverPin(p, 'v1');
    await p.mouse.click(b.x + 48, b.y + 18);
    await p.waitForTimeout(600);
    await collect();
    assert(want.test(seenText[0]), `beklenen metin yok: ${seenText[0]}`);
    for (let i = 0; i < 2; i++) {
      const m = await menuRows(p);
      const last = m.rows.filter((x) => /›$/.test(x.t)).pop();
      await p.mouse.click(last.x, last.y);
      await collect();
    }
    await p.evaluate(() => {
      __vy.download(
        [...__vy.items.values()].find((x) => x.type === 'hls'),
        false,
        v1,
      );
      __vy.tasks[0].pause();
    });
    await collect();
    await p.evaluate(() => {
      __vy.tasks[0].cancel();
      __vy.ui.openPanel();
    });
    await collect();
    const bad = seenText
      .join('\n')
      .split('\n')
      .filter((x) => other.test(x));
    assert(!bad.length, `yanlış dilde: ${[...new Set(bad)].join(' | ')}`);
    assert(!p.errs.length, p.errs.join());
  });
}
test('mini-menu-indirirken', async () => {
  const p = await open('coklu.html?tt');
  await p.setViewportSize({ width: 900, height: 620 });
  await p.waitForFunction(() => v1.readyState >= 2);
  assert(await p.evaluate(() => __vy.ui.dock?.hidden ?? true), 'boştayken köşe düğmesi göründü');
  await waitItem(p, 'hls');
  await p.evaluate(() => {
    __vy.download(
      [...__vy.items.values()].find((x) => x.type === 'hls'),
      false,
      v1,
    );
    __vy.tasks[0].pause();
  });
  await p.waitForTimeout(700);
  const b = await hoverPin(p, 'v1');
  await p.mouse.click(b.x + 18, b.y + 18);
  await p.waitForTimeout(500);
  await shot(p, '4-indirirken');
  assert(!(await p.evaluate(() => __vy.ui.dock.hidden)), 'köşe düğmesi görünmedi');
  await clickRow(p, /^İptal/);
  await p.waitForTimeout(400);
  assert(await p.evaluate(() => __vy.tasks[0].status === 'cancel' && __vy.ui.dock.hidden), 'iptal sonrası köşe düğmesi kaldı');
  assert(!p.errs.length, p.errs.join());
});
test('panel-diger-baglantilar', async () => {
  const p = await open('json.html');
  await p.waitForFunction(() => __vy.items.size);
  await p.evaluate(() => __vy.ui.openPanel());
  await p.waitForTimeout(300);
  assert(/direct\.mp4/.test(await p.evaluate(() => __vy.ui.dockMenu.textContent)), 'bağlantı listelenmedi');
  await p.mouse.click(20, 20);
  await p.waitForTimeout(200);
  assert(await p.evaluate(() => !__vy.ui.dock.hidden), 'panel dışarı tıklayınca kapandı');
  await p.evaluate(() => __vy.ui.top.lastChild.click());
  await p.waitForTimeout(200);
  assert(await p.evaluate(() => __vy.ui.dock.hidden), '✕ kapatmadı');
});
const cardOf = (p, id) =>
  p.evaluate((i) => {
    const v = document.getElementById(i),
      c = __vy.ui.cards.get(v);
    c.scrollIntoView({ block: 'nearest' });
    const q = (e) => {
      const r = e.getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    };
    return { th: q(c.thumb), go: q(c.go), more: q(c.more), meta: c.querySelector('.meta').textContent, len: c.thumb.textContent };
  }, id);
test('panel-hangi-video', async (id) => {
  const p = await open('akis.html');
  await p.setViewportSize({ width: 1100, height: 760 });
  await p.waitForFunction(() => __vy.mseList.filter((c) => c.bytes && c.video()?.readyState >= 2).length === 3);
  // v2 ve v4 beyaz flaş karesinde, diğerleri siyah karede durur; her resim kendi videosunu göstermeli.
  await p.evaluate(() => {
    [v1, v2, v3, v4].forEach((v, i) => {
      v.pause();
      v.currentTime = i % 2 ? 2.1 : 0.6;
    });
    v3.scrollIntoView({ block: 'center' });
  });
  await p.waitForTimeout(700);
  await p.evaluate(() => __vy.ui.openPanel());
  await p.waitForTimeout(500);
  const size = await p.evaluate(() => {
    const r = __vy.ui.dockMenu.getBoundingClientRect();
    return [r.width, r.height, r.bottom <= innerHeight];
  });
  assert(size[0] <= 320 && size[1] <= 422 && size[2], `panel ${size}`);
  const pics = await p.evaluate(() =>
    [v1, v2, v3, v4].map((v) => {
      const b = __vy.ui.cards.get(v).thumb.pic,
        d = b.getContext('2d').getImageData(0, 0, b.width, b.height).data;
      return d[4 * (b.width * 5 + 5)] > 128 ? 'beyaz' : 'siyah';
    }),
  );
  const real = await p.evaluate(() =>
    [v1, v2, v3, v4].map((v) => {
      const c = document.createElement('canvas');
      c.width = c.height = 9;
      const x = c.getContext('2d');
      x.drawImage(v, 0, 0, 9, 9);
      return `${x.getImageData(1, 1, 1, 1).data[0]}@${v.currentTime.toFixed(2)}`;
    }),
  );
  assert(pics.join() === 'siyah,beyaz,siyah,beyaz', `küçük resimler yanlış: ${pics} | gerçek: ${real}`);
  let c = await cardOf(p, 'v3');
  assert(c.len === '0:16' && /360p/.test(c.meta), JSON.stringify(c));
  await p.mouse.move(...c.th);
  await p.waitForTimeout(250);
  await shot(p, '5-panel');
  const mark = () =>
    p.evaluate(() => {
      const m = __vy.ui.mark;
      if (m.hidden) return null;
      const r = m.getBoundingClientRect();
      return (
        [v1, v2, v3, v4].findIndex((v) => {
          const q = v.getBoundingClientRect();
          return Math.abs(q.top - r.top) < 1 && Math.abs(q.height - r.height) < 1;
        }) + 1
      );
    });
  assert((await mark()) === 3, `çerçeve ${await mark()}`);
  c = await cardOf(p, 'v1');
  await p.mouse.click(...c.th);
  await p.waitForTimeout(900);
  assert(
    (await mark()) === 1 &&
      (await p.evaluate(() => {
        const r = v1.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight;
      })),
    'resme tıklayınca videoya gitmedi',
  );
  c = await cardOf(p, 'v2');
  await p.mouse.click(...c.more);
  await p.waitForTimeout(400);
  await shot(p, '6-panel-secenek');
  assert(await p.evaluate(() => /Şu anki kalite/.test(__vy.ui.cards.get(v2).sub.textContent)), 'seçenekler açılmadı');
  c = await cardOf(p, 'v3');
  const { f } = await grab(p, id, async (q) => {
    await q.mouse.click(...c.go);
    await q.waitForFunction(() => __vy.tasks.length && !__vy.tasks[0].active);
  });
  const r = verify(f, { dur: 16, frames: 400 });
  assert(!r.bad.length, r.bad.join('; '));
  assert(await p.evaluate(() => __vy.ui.dockOpen === 'panel'), 'indirince panel kapandı');
  assert(!p.errs.length, p.errs.join());
  return r.info;
});
test('panel-iframe-cerceve', async () => {
  const p = await open('frame.html');
  await waitItem(p, 'hls');
  await p.evaluate(() => __vy.ui.openPanel());
  await p.waitForTimeout(400);
  const b = await p.evaluate(() => {
    const e = [...__vy.ui.restEl.querySelectorAll('button')].find((x) => /127\.0\.0\.1/.test(x.textContent)),
      r = e.getBoundingClientRect();
    return [r.x + 20, r.y + 8];
  });
  await p.mouse.move(...b);
  await p.waitForTimeout(200);
  assert(await p.evaluate(() => __vy.ui.markEl?.localName === 'iframe' && !__vy.ui.mark.hidden), 'iframe çerçevelenmedi');
});
test('duraklat-devam-iptal', async (id) => {
  const p = await open('ts.html');
  await waitItem(p, 'hls');
  const { f } = await grab(p, id, async (q) => {
    const r = dl('hls')(q);
    await q.evaluate(() => __vy.tasks[0].pause());
    await q.waitForTimeout(700);
    assert(await q.evaluate(() => __vy.tasks[0].status === 'pause'), 'duraklamadı');
    await q.evaluate(() => __vy.tasks[0].resume());
    return r;
  });
  assert(!verify(f).bad.length, 'dosya bozuk');
  const s = await p.evaluate(async () => {
    const i = [...__vy.items.values()][0];
    const r = __vy.download(i);
    await new Promise((x) => setTimeout(x, 0));
    __vy.tasks[0].cancel();
    await r;
    return __vy.tasks[0].status;
  });
  assert(s === 'cancel', s);
});

test('dugme-onizlemede-tiklanir', async () => {
  const p = await open('onizleme.html');
  await p.mouse.move(200, 200);
  await p.mouse.move(210, 210);
  await p.waitForTimeout(400);
  const b = await pinBox(p, 'v1');
  assert(b, 'düğme çıkmadı');
  await p.mouse.move(b.x + 48, b.y + 18);
  await p.waitForTimeout(400);
  assert(await p.evaluate(() => cikis === 0 && on.style.display === 'block'), 'önizleme kapandı');
  await p.mouse.click(b.x + 48, b.y + 18);
  assert(await p.evaluate(() => __vy.ui.menuFor === v1), 'menü açılmadı');
  await p.waitForTimeout(100);
  const m = await p.evaluate(() => {
    const r = __vy.ui.pins.get(v1).menu.getBoundingClientRect(),
      q = v1.getBoundingClientRect();
    return r.left + r.width / 2 - q.left - q.width / 2;
  });
  assert(Math.abs(m) < 1, `menü ortada değil: ${m}`);
  await p.mouse.move(210, 210);
  await p.waitForTimeout(200);
  assert(await p.evaluate(() => cikis === 0), 'videoya dönünce çıkış iletildi');
  await p.mouse.move(b.x + 48, b.y + 18);
  await p.mouse.move(800, 600);
  await p.waitForTimeout(200);
  assert(await p.evaluate(() => cikis === 1 && on.style.display === 'none'), 'uzaklaşınca önizleme kapanmadı');
});
test('dugme-ortulunce', async () => {
  const p = await open('ortulu.html');
  await p.setViewportSize({ width: 900, height: 700 });
  const at = async (y) => {
    await p.evaluate((n) => scrollTo(0, n), y);
    await p.mouse.move(200, 75);
    await p.waitForTimeout(150);
    await p.mouse.move(210, 80);
    await p.waitForTimeout(300);
    return pinBox(p, 'v1');
  };
  await p.mouse.move(200, 300);
  await p.mouse.move(210, 310);
  await p.waitForTimeout(300);
  const a = await pinBox(p, 'v1');
  assert(a?.top === 10, `açıkta: ${JSON.stringify(a)}`);
  const b = await at(250);
  assert(b && Math.abs(b.y - 70) < 1, `başlığın altına inmedi: ${JSON.stringify(b)}`);
  const c = await at(430);
  assert(c === null, `yer yokken göründü: ${JSON.stringify(c)}`);
  assert(await at(250), 'geri gelmedi');
  await p.evaluate(() => {
    pencere.style.display = 'block';
  });
  await p.waitForTimeout(100);
  assert((await pinBox(p, 'v1')) === null, 'pencerenin üstünde kaldı');
  await p.waitForTimeout(150);
  await p.mouse.move(300, 200);
  await p.waitForTimeout(200);
  assert(await p.evaluate(() => __vy.ui.hoverEl === null), 'pencere altındaki video seçildi');
});
test('dugme-kucuk-cerceve', async () => {
  const p = await open('olcek.html'),
    k = 0.41;
  await p.setViewportSize({ width: 900, height: 850 });
  const f = p.frames().find((x) => /kiosk/.test(x.url()));
  await f.waitForFunction(() => window.__vy);
  for (const [x, y] of [
    [200, 200],
    [260, 240],
    [320, 300],
  ]) {
    await p.mouse.move(x, y);
    await p.waitForTimeout(150);
  }
  await p.waitForTimeout(200);
  const box = (sel) =>
    f.evaluate((s) => {
      const b = __vy.ui.pins.get(v1);
      if (!b || b.hidden) return null;
      const r = (s ? b.querySelector(s) : b).getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    }, sel);
  const b = await box();
  assert(b && Math.abs(b.h * k - 36) < 3 && Math.abs(b.x + b.w / 2 - 540) < 2, `düğme: ${JSON.stringify(b)}`);
  const m = await box('.more');
  await p.mouse.click(100 + (m.x + m.w / 2) * k, 20 + (m.y + m.h / 2) * k);
  await p.waitForTimeout(200);
  const g = await box('.menu');
  assert(Math.abs(g.w * k - 212) < 12 && Math.abs(g.x + g.w / 2 - 540) < 2 && g.y > b.y + b.h, `menü: ${JSON.stringify(g)}`);
  await p.screenshot({ path: path.join(out, 'kiosk.png') });
  return `${Math.round(b.h * k)}px`;
});

// ── Güvenlik, bellek, dayanıklılık ve erişilebilirlik ──
test('html-video-sanilmaz', async () => {
  const p = await open('sahte.html');
  await waitItem(p, 'direct');
  await p.evaluate(() => __vy.download([...__vy.items.values()][0]));
  const t = await p.evaluate(() => ({ st: __vy.tasks[0].status, note: __vy.tasks[0].note }));
  assert(t.st === 'err' && /video dosyası değil/.test(t.note), JSON.stringify(t));
});
test('yeniden-dene', async (id) => {
  const p = await open('sahte.html');
  await waitItem(p, 'direct');
  await p.evaluate(() => {
    __vy.ui.init();
    __vy.download([...__vy.items.values()][0]);
  });
  await p.waitForFunction(() => __vy.tasks[0]?.status === 'err');
  await p.route('**/sahte.mp4', (r) => r.continue({ url: 'http://localhost:8801/direct.mp4' }));
  const { f } = await grab(p, id, (q) =>
    q.evaluate(() => {
      __vy.ui.dockOpen = 'tasks';
      __vy.ui.render();
      [...__vy.ui.dockMenu.querySelectorAll('button')].find((b) => b.textContent === 'Yeniden dene').click();
    }),
  );
  const r = verify(f);
  assert(!r.bad.length, r.bad.join('; '));
  assert(await p.evaluate(() => __vy.tasks.length === 1), 'hatalı satır listede kaldı');
  return r.info;
});
test('cerceve-mesaji-muhurlu', async () => {
  const p = await open('bos.html');
  await p.evaluate(() => {
    window.__msg = [];
    addEventListener('message', (e) => __msg.push(e.data));
    const f = document.createElement('iframe');
    f.src = 'http://127.0.0.1:8801/ts.html';
    document.body.append(f);
    for (const m of [
      { __videoDownloader: 1, type: 'direct', url: 'http://banka.example/x.mp4' },
      { __videoDownloader: 1, json: '{"type":"direct","url":"http://banka.example/x.mp4"}' },
      { __videoDownloader: 1, iv: new Uint8Array(12), data: new ArrayBuffer(64) },
    ])
      postMessage(m, '*');
  });
  await waitItem(p, 'hls');
  const r = await p.evaluate(() => ({
    open: __msg.some((m) => m.iv && m.data && Object.keys(m).join() === '__videoDownloader,iv,data'),
    leak: __msg.some((m) => JSON.stringify(m).includes('master.m3u8')),
    fake: [...__vy.items.values()].some((i) => i.url.includes('banka')),
  }));
  assert(r.open && !r.leak && !r.fake, JSON.stringify(r));
});
test('etkilesimsiz-istek-yok', async () => {
  const p = await open('tembel.html');
  await p.waitForFunction(() => __vy.items.size > 0);
  await p.waitForTimeout(700);
  const r = await p.evaluate(() => ({
    req: performance.getEntriesByType('resource').filter((e) => /\.m3u8/.test(e.name)).length,
    dom: document.documentElement.children.length,
  }));
  assert(r.req === 1 && r.dom === 2, JSON.stringify(r));
});
test('bellek-birakma', async () => {
  const p = await open('blob.html');
  await waitItem(p, 'blob');
  const blob = await p.evaluate(async () => {
    const u = v.src;
    URL.revokeObjectURL(u);
    __vy.releaseMemory([v]);
    const kept = __vy.items.has(u);
    v.remove();
    __vy.releaseMemory([]);
    return [kept, __vy.items.has(u), __vy.blobUrls.size];
  });
  assert(blob.join() === 'true,false,0', `blob ${blob}`);
  const q = await open('hlsjs.html');
  await q.waitForFunction(() => __vy.mseList[0]?.bytes > 0);
  const mse = await q.evaluate(async () => {
    const el = [v];
    __vy.releaseMemory(el, Date.now() + 1e6);
    const kept = __vy.mseList.length;
    h.destroy();
    await new Promise((r) => setTimeout(r, 300));
    __vy.releaseMemory(el);
    const grace = __vy.mseList.length;
    __vy.releaseMemory(el, Date.now() + 61000);
    return [kept, grace, __vy.mseList.length];
  });
  assert(mse.join() === '1,1,0', `mse ${mse}`);
});
test('bozuk-mpd-kilitlemez', async () => {
  const p = await open('bos.html');
  const r = await p.evaluate(async () => {
    const mk = (s) =>
      `<MPD mediaPresentationDuration="PT10S"><Period><AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1"><SegmentTemplate media="$Number$.m4s" timescale="1"><SegmentTimeline>${s}</SegmentTimeline></SegmentTemplate></Representation></AdaptationSet></Period></MPD>`;
    const t = performance.now(),
      out = [];
    for (const s of ['<S t="0" d="0" r="-1"/>', '<S t="0" d="1" r="2000000000"/>']) {
      const it = { type: 'dash', url: 'http://localhost:8801/x.mpd', text: mk(s), state: 'new' };
      await __vy.resolveItem(it);
      out.push(it.state);
    }
    return { out, ms: performance.now() - t };
  });
  assert(r.out.join() === 'err,err' && r.ms < 1000, JSON.stringify(r));
});
test('iframede-kapatilan-acilir', async () => {
  const p = await open('bos.html', 'tr-TR', { settings: { disabled: ['127.0.0.1'] } });
  await p.evaluate(() => {
    const f = document.createElement('iframe');
    f.src = 'http://127.0.0.1:8801/bos.html';
    document.body.append(f);
  });
  const frame = () => p.frames().find((x) => x.url().includes('127.0.0.1'));
  await until(frame);
  const f = frame();
  await f.waitForLoadState('load');
  await p.waitForTimeout(300);
  const m = await f.evaluate(() => ({ menu: (window.__menu || []).map((x) => x[0]), fetch: window.fetch.toString().includes('native') }));
  assert(m.menu.length === 1 && /127\.0\.0\.1 için etkinleştir/.test(m.menu[0]), JSON.stringify(m));
});
test('klavye-ve-ekran-okuyucu', async () => {
  const p = await open('coklu.html');
  await p.waitForFunction(() => v1.readyState >= 2);
  await p.evaluate(() => __vy.ui.openPanel());
  await p.waitForTimeout(300);
  const at = () =>
    p.evaluate(() => {
      const e = __vy.ui.wrap.getRootNode().activeElement;
      return e && `${e.className}|${e.textContent}`;
    });
  const panel = await p.evaluate(() => [
    __vy.ui.dockMenu.getAttribute('role'),
    __vy.ui.dockMenu.getAttribute('aria-label'),
    __vy.ui.toasts.getAttribute('role'),
  ]);
  assert(panel.join() === 'dialog,Video Downloader,status', panel.join());
  assert(/^go/.test(await at()), `odak panelde değil: ${await at()}`);
  const bad = await p.evaluate(
    () =>
      [...__vy.ui.wrap.querySelectorAll('button,select,input')].filter(
        (e) => !(e.getAttribute('aria-label') || e.textContent.trim() || e.closest('label')),
      ).length,
  );
  assert(bad === 0, `${bad} adsız denetim`);
  await p.keyboard.press('Tab');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(700);
  assert(await p.evaluate(() => __vy.ui.cards.get(v1).more.getAttribute('aria-expanded') === 'true'), 'aria-expanded');
  await p.evaluate(() => [...__vy.ui.cards.get(v1).sub.querySelectorAll('button')].find((b) => b.textContent.startsWith('Diğer')).focus());
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  assert(/Geri/.test(await at()), `görünüm değişince odak kayboldu: ${await at()}`);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  assert(await p.evaluate(() => __vy.ui.dockMenu.hidden), 'Escape kapatmadı');
});
test('arayuz-durumlari', async (id) => {
  const p = await open('norange.html');
  await p.waitForFunction(() => document.querySelector('video').readyState >= 2);
  await p.evaluate(() => {
    document.documentElement.dir = 'rtl';
    window.v = document.querySelector('video');
    __vy.ui.openPanel();
  });
  await p.waitForTimeout(300);
  // Panel kartları köşe etiketinin renk ve boyutunu almamalı.
  const card = await p.evaluate(() => {
    const c = __vy.ui.cards.get(v),
      s = c.go.firstChild;
    return [getComputedStyle(s).color, s.getBoundingClientRect().width, c.getAttribute('role'), c.getAttribute('aria-label')];
  });
  assert(card.join('|') === 'rgb(244, 246, 248)|20|group|Deneme', JSON.stringify(card));
  const root = await p.evaluate(() => [__vy.ui.wrap.lang, getComputedStyle(__vy.ui.wrap).direction]);
  assert(root.join() === 'tr,ltr', root.join());
  await p.screenshot({ path: path.join(out, `${id}.png`) });

  // Menüdeki ana seçeneğin adı kesilmemeli.
  const cut = await p.evaluate(async () => {
    __vy.ui.dockOpen = null;
    __vy.ui.toggleMenu(v);
    await new Promise((r) => setTimeout(r, 400));
    return [...__vy.ui.pins.get(v).menu.querySelectorAll('button b')]
      .filter((b) => b.scrollWidth > b.clientWidth)
      .map((b) => b.textContent);
  });
  assert(!cut.length, `kesilen: ${cut}`);

  // Duraklayan canlı kayıtta tıklama kaydı bitirir; ipucu bunu söylemeli.
  await p.route(/\.mp4/, () => {});
  const held = await p.evaluate(async () => {
    __vy.ui.pinClick(v);
    while (!__vy.tasks[0]) await new Promise((r) => setTimeout(r, 50));
    const t = __vy.tasks[0];
    Object.assign(t, { status: 'pause', live: true });
    __vy.ui.waiting.clear();
    __vy.ui.render();
    await new Promise((r) => setTimeout(r, 200));
    const live = __vy.ui.pins.get(v).go.title;
    const pin = __vy.ui.pins.get(v);
    Object.assign(t, { status: 'run', live: false, waitNote: 'x' });
    __vy.ui.paintGo(pin, v, 'pin');
    window.__hold = pin.go.title;
    Object.assign(t, { status: 'pause', waitNote: '', total: 10, done: 4 });
    __vy.ui.closeMenus();
    __vy.ui.dockGo.click();
    const bar = __vy.ui.dockMenu.querySelector('[role=progressbar]');
    return [live, __vy.ui.dockGo.getAttribute('aria-expanded'), bar?.getAttribute('aria-valuenow')];
  });
  assert(/^Bağlantı bekleniyor/.test(await p.evaluate(() => window.__hold)), await p.evaluate(() => window.__hold));
  assert(/bitirip kaydetmek/.test(held[0]) && held[1] === 'true' && held[2] === '40', JSON.stringify(held));
  await p.evaluate(() => __vy.ui.dockMenu.querySelector('button').focus());
  await p.keyboard.press('Escape');
  const back = await p.evaluate(() => __vy.ui.root.activeElement === __vy.ui.dockGo && __vy.ui.dockGo.getAttribute('aria-expanded'));
  assert(back === 'false', `odak köşe düğmesine dönmedi: ${back}`);
});
test('yeni-surum-bildirimi', async (id) => {
  const info = { script: { version: '9.9.0', downloadURL: 'http://localhost:8801/yeni.user.js' } };
  const p = await open('coklu.html', 'tr-TR', { info });
  await p.waitForFunction(() => v1.readyState >= 2 && __store.update?.latest === '9.10.0');
  assert(yeni.length === 1 && yeni[0].range === 'bytes=0-4095' && !yeni[0].referer, `istek: ${JSON.stringify(yeni)}`);
  assert(await p.evaluate(() => !__vy.ui.ready), 'videoya gelmeden arayüz kuruldu');
  await hoverPin(p, 'v1');
  const n = await p.evaluate(() => {
    const e = __vy.ui.notice,
      r = e?.getBoundingClientRect();
    return e && { t: e.textContent, x: r.x, w: r.width, W: innerWidth };
  });
  assert(n && /Yeni sürüm var: 9\.10\.0.*Güncelle.*Sonra/.test(n.t) && n.x >= 0 && n.x + n.w <= n.W, JSON.stringify(n));
  await p.screenshot({ path: path.join(out, `${id}.png`) });
  const tab = p.context().waitForEvent('page');
  await p.evaluate(() => {
    const r = __vy.ui.notice.querySelector('.primary').getBoundingClientRect();
    window.__xy = [r.x + 5, r.y + 5];
  });
  await p.mouse.click(...(await p.evaluate(() => window.__xy)));
  assert(
    (await tab).url().endsWith('/yeni.user.js') || (await (await tab).waitForURL('**/yeni.user.js'), true),
    'kurulum sayfası açılmadı',
  );
  assert(
    await p.evaluate(() => {
      __vy.ui.render();
      return !__vy.ui.notice;
    }),
    'bildirim ikinci kez çıktı',
  );
  await p.evaluate(() => __vy.ui.openPanel());
  assert(await p.evaluate(() => /Güncelle9\.10\.0/.test(__vy.ui.dockMenu.textContent)), 'panelde güncelleme satırı yok');
  const q = await open('bos.html', 'tr-TR', { info, settings: { notify: false } });
  await q.waitForTimeout(400);
  assert(await q.evaluate(() => !__store.update), 'kapalıyken denetledi');
});
test('dokununca-dugme', async () => {
  const p = await open('coklu.html');
  await p.waitForFunction(() => v1.readyState >= 2);
  await p.evaluate(() => {
    const r = v1.getBoundingClientRect();
    v1.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, clientX: r.x + 50, clientY: r.y + 50 }));
  });
  await p.waitForTimeout(300);
  assert(await p.evaluate(() => __vy.ui.pins.has(v1)), 'dokununca düğme çıkmadı');
});
// ── İpucu: tıklayınca ne inecek ──
const tipIs = (p, want) =>
  p
    .waitForFunction((w) => __vy.ui.pins.get(v1)?.go.title === w, want, { timeout: 8000 })
    .catch(async () => {
      throw new Error(`ipucu: ${await p.evaluate(() => __vy.ui.pins.get(v1)?.go.title)} ≠ ${want}`);
    });
const pointGo = async (p) => {
  await p.setViewportSize({ width: 900, height: 700 });
  await p.waitForFunction(() => v1.readyState >= 2);
  const b = await hoverPin(p, 'v1');
  await p.mouse.move(b.x + 20, b.y + 18);
  return b;
};
/** Gerçek boyut, ipucundaki kestirime yakın mı? */
const nearTip = (tip, f) => {
  const [, n, u] = /([\d.]+) (KB|MB)/.exec(tip),
    ratio = fs.statSync(f).size / (n * { KB: 2 ** 10, MB: 2 ** 20 }[u]);
  assert(ratio > 0.6 && ratio < 1.3, `boyut tutmuyor: ${ratio.toFixed(2)}`);
  return `${tip} (gerçek/kestirim ${ratio.toFixed(2)})`;
};
for (const [id, page, subLang, want, name] of [
  ['hls', 'alt-hls.html', '', /^360p · ~1\.9 MB$/, 'Film [360p].mp4'],
  ['hls-altyazi', 'alt-hls.html', 'tr', /^360p · ~1\.9 MB · Türkçe altyazı$/, 'Film [360p].mp4'],
  ['hls-tumu', 'alt-hls.html', 'all', /^360p · ~1\.9 MB · 2 altyazı$/, 'Film [360p].mp4'],
  ['hls-dil-yok', 'alt-hls.html', 'fr', /^360p · ~1\.9 MB$/, 'Film [360p].mp4'],
  ['dash', 'alt-dash.html', 'de', /^360p · ~[\d.]+ [KM]B · Almanca altyazı$/, 'Film [360p].mp4'],
  ['dosya-adsiz', 'alt-adsiz.html', 'tr', /^360p · [\d.]+ [KM]B · Türkçe altyazı$/, 'Film.mp4'],
]) {
  test(`ipucu-${id}`, async (key) => {
    const p = await open(page, 'tr-TR', { settings: { subLang } });
    const b = await pointGo(p);
    await p
      .waitForFunction(([s, f]) => new RegExp(s, f).test(__vy.ui.pins.get(v1)?.go.title), [want.source, want.flags], { timeout: 8000 })
      .catch(() => {});
    const [tip, aria] = await p.evaluate(() => [__vy.ui.pins.get(v1).go.title, __vy.ui.pins.get(v1).go.ariaLabel]);
    assert(want.test(tip) && aria === `Videoyu indir: ${tip}`, `${tip} | ${aria}`);
    // Tıklayınca gerçekten o inmeli.
    const separate = page === 'alt-adsiz.html';
    const got = await grabMany(p, key, separate ? 2 : 1, (q) => q.mouse.click(b.x + 20, b.y + 18));
    assert(got[name], Object.keys(got).join());
    const r = verify(got[name]);
    assert(!r.bad.length, r.bad.join('; '));
    const langs = separate
      ? Object.keys(got)
          .filter((n) => n.endsWith('.srt'))
          .map((n) => n.split('.').at(-2))
      : innerSubs(got[name]).map((x) => x.split(':')[1]);
    assert(langs.sort().join() === ({ tr: separate ? 'tr' : 'tur', all: 'eng,tur', de: 'deu' }[subLang] || ''), `altyazılar: ${langs}`);
    assert(!p.errs.length, p.errs.join());
    await p.context().close();
    // Bu HLS listesi 800 kbps bildirir, deneme videosu ise çok daha küçüktür; orada bildirilen hız sınanır.
    return page === 'alt-hls.html' ? tip : nearTip(tip, got[name]);
  });
}
test('ipucu-boyut-bilinmiyor', async () => {
  // Tek kaliteli HLS bit hızını bildirmez; çözünürlük oynayan görüntüden okunur.
  const p = await open('kalite-tek.html');
  await pointGo(p);
  await tipIs(p, '360p');
  const q = await open('kalite-tek.html', 'en-US', { settings: { subLang: 'tr' } });
  await pointGo(q);
  await tipIs(q, '360p');
});
test('ipucu-secimle-degisir', async () => {
  const p = await open('alt-hls.html');
  await openMenu(p);
  await choose(p, 'Altyazı', 'İngilizce');
  const tip = () => p.evaluate(() => __vy.ui.pins.get(v1).go.title);
  assert(/ · İngilizce altyazı$/.test(await tip()), await tip());
  await choose(p, 'Altyazı', 'Yok');
  assert(/^360p · ~[\d.]+ [KM]B$/.test(await tip()), await tip());
});
test('ipucu-oynatici-akisi', async () => {
  // Yayın listesi okunamazsa tıklama oynatıcı akışını indirir; ipucu da onu anlatır.
  const p = await open('kalite-tek.html');
  await p.waitForFunction(() => __vy.mseList.some((c) => c.seconds() >= 1));
  await p.evaluate(() => {
    for (const i of __vy.items.values()) Object.assign(i, { state: 'loading', opts: undefined });
  });
  await pointGo(p);
  await tipIs(p, 'Videoyu indir');
  await p.evaluate(() => {
    for (const i of __vy.items.values()) i.state = 'err';
  });
  await p.waitForFunction(() => /^360p · ~[\d.]+ [KM]B$/.test(__vy.ui.pins.get(v1).go.title), null, { timeout: 5000 });
});
// ── Altyazı ──
const hlsPage = (url) =>
  `<!doctype html><meta charset=utf-8><title>Film</title><script src="/mod/hls.js/dist/hls.min.js"></script>${hlsVid('v1', url)}`;
PAGES['alt-hls.html'] = hlsPage('/alt/master.m3u8');
PAGES['kalite-tek.html'] = hlsPage('/ts/v.m3u8');
PAGES['alt-dash.html'] =
  '<!doctype html><meta charset=utf-8><title>Film</title><video id=v1 controls muted width=640 height=360></video><script src="/mod/dashjs/dist/modern/umd/dash.all.min.js"></script><script>dashjs.MediaPlayer().create().initialize(v1,"/alt/m.mpd",true)</script>';
PAGES['alt-dosya.html'] =
  '<!doctype html><meta charset=utf-8><title>Film</title><video id=v1 src="/direct.mp4" controls muted width=640 height=360><track kind=subtitles srclang=tr label="Türkçe" src="/alt/film.tr.vtt"><track kind=metadata src="/alt/kareler.vtt"></video><script>const ayar={tracks:[{file:"\\/alt\\/kapali.srt",label:"Kapalı",srclang:"tr"}]};fetch("/alt/oynatici.vtt").then(r=>r.text());const x=new XMLHttpRequest();x.open("GET","/alt/kareler.vtt");x.responseType="arraybuffer";x.send()</script>';
PAGES['alt-iki.html'] = PAGES['alt-dosya.html'] + '<video id=v2 src="/direct.mp4?2" width=300 height=200></video>';
PAGES['alt-bozuk.html'] =
  '<!doctype html><meta charset=utf-8><title>Film</title><video id=v1 src="/direct.mp4" controls muted width=640 height=360><track kind=subtitles srclang=tr src="/alt/yok-boyle.vtt"></video>';
PAGES['alt-kayip.html'] = PAGES['alt-hls.html'].replace(/\/alt\/[\w-]+\.m3u8/, '/alt/kayip.m3u8');
PAGES['ses.html'] =
  '<!doctype html><meta charset=utf-8><title>Film</title><script src="/mod/hls.js/dist/hls.min.js"></script><video id=v1 controls muted width=640 height=360 style="display:block;margin:40px"></video><script>const h=new Hls({maxBufferLength:6,maxMaxBufferLength:6,...(location.search==="?calan"?{audioPreference:{lang:"tr"}}:{})});h.loadSource("/alt/ses.m3u8");h.attachMedia(v1)</script>';
PAGES['dolu.html'] = PAGES['ses.html'].replace('/alt/ses.m3u8', '/alt/dolu.m3u8');
const srtOf = (f) =>
  [...fs.readFileSync(f, 'utf8').matchAll(/00:00:0(\S+) --> 00:00:0(\S+)\n([^]*?)\n(?=\n|$)/g)]
    .map((m) => `${m[1]}>${m[2]} ${m[3].replace(/\n/g, '/')}`)
    .join('|');
const options = (p, label) =>
  p.evaluate((l) => {
    const s = [...__vy.ui.pins.get(v1).menu.querySelectorAll('select')].find((x) => x.ariaLabel === l);
    return s ? [...s.options].map((o) => o.text) : [];
  }, label);
const choose = async (p, label, text) => {
  await p.evaluate(
    ([l, t]) => {
      const s = [...__vy.ui.pins.get(v1).menu.querySelectorAll('select')].find((x) => x.ariaLabel === l);
      s.value = [...s.options].find((o) => o.text === t).value;
      s.dispatchEvent(new Event('change'));
    },
    [label, text],
  );
  await p.waitForTimeout(400);
};
const openMenu = async (p) => {
  await p.setViewportSize({ width: 900, height: 700 });
  await p.waitForFunction(() => v1.readyState >= 2);
  await p.waitForTimeout(400);
  const b = await hoverPin(p, 'v1');
  await p.mouse.click(b.x + 48, b.y + 18);
  await p.waitForTimeout(900);
};
for (const [id, page, rows, pick, name, want] of [
  ['hls-parcali', 'alt-hls.html', 'Türkçe,İngilizce', 'Türkçe', 'Film [360p].tr.srt', '2,000>4,500 Birinci|6,000>7,000 İkinci'],
  ['hls-tek', 'alt-hls.html', 'Türkçe,İngilizce', 'İngilizce', 'Film [360p].en.srt', '2,000>3,000 Hello'],
  ['dash-wvtt', 'alt-dash.html', 'Türkçe,İngilizce,Almanca', 'Türkçe', 'Film [360p].tr.srt', '2,000>4,500 Birinci|6,000>7,000 İkinci'],
  ['dash-stpp', 'alt-dash.html', 'Türkçe,İngilizce,Almanca', 'İngilizce', 'Film [360p].en.srt', '2,000>4,500 One/two|6,000>7,000 Three'],
  ['dash-ttml', 'alt-dash.html', 'Türkçe,İngilizce,Almanca', 'Almanca', 'Film [360p].de.srt', '2,480>3,000 Eins zwei|6,000>7,000 Drei'],
  ['track', 'alt-dosya.html', 'Türkçe,Kapalı,Altyazı · oynatici.vtt', 'Türkçe', 'Film.tr.Türkçe.srt', '2,000>3,000 Dosya'],
  ['ayar-win1254', 'alt-dosya.html', 'Türkçe,Kapalı,Altyazı · oynatici.vtt', 'Kapalı', 'Film.tr.Kapalı.srt', '2,000>3,000 şığ'],
  ['agdan', 'alt-dosya.html', 'Türkçe,Kapalı,Altyazı · oynatici.vtt', 'Altyazı · oynatici.vtt', 'Film.Altyazı.srt', '2,000>3,000 Ağdan'],
]) {
  test(`altyazi-${id}`, async (key) => {
    const p = await open(page);
    await openMenu(p);
    assert((await options(p, 'Altyazı')).join() === `Yok,${rows},Tümü`, `seçenekler: ${await options(p, 'Altyazı')}`);
    assert(!(await menuRows(p)).rows.some((x) => /Yalnızca altyazı/.test(x.t)), 'seçim yokken satır var');
    await choose(p, 'Altyazı', pick);
    await shot(p, key);
    const r = await grab(p, key, async (q) => {
      await clickRow(q, /^Yalnızca altyazı/);
      await q.waitForFunction(() => __vy.tasks.length && !__vy.tasks[0].active);
    });
    assert(srtOf(r.f) === want, `${srtOf(r.f)} ≠ ${want}`);
    assert(r.name === name, `ad: ${r.name}`);
    assert(!p.errs.length, p.errs.join());
    await p.context().close();
    return r.name;
  });
}
// Site ne ad ne dil veriyor: dil metinden bulunur, kopya ve küçük resim listesi elenir.
PAGES['alt-adsiz.html'] =
  '<!doctype html><meta charset=utf-8><title>Film</title><video id=v1 src="/direct.mp4" controls muted width=640 height=360></video><script>const ayar={subs:["/alt/d4w.vtt","/alt/b2y.vtt","/alt/c3z.vtt","/alt/e5q.vtt","/alt/a1x.vtt"]}</script>';
test('altyazi-adsiz-dil', async (id) => {
  const p = await open('alt-adsiz.html');
  await openMenu(p);
  await p.waitForTimeout(600);
  const got = await options(p, 'Altyazı');
  assert(got.join() === 'Yok,Türkçe,İngilizce,Altyazı · d4w.vtt,Tümü', got.join());
  await choose(p, 'Altyazı', 'Türkçe');
  const r = await grab(p, id, (q) => clickRow(q, /^Yalnızca altyazı/));
  assert(/\.tr\.srt$/.test(r.name), r.name);
  assert(!p.errs.length, p.errs.join());
});
/** Eylemden sonra inen dosyaların hepsi: ad → yol */
async function grabMany(p, id, n, act) {
  const got = [];
  p.on('download', (d) => got.push(d));
  await act(p);
  await until(() => got.length >= n, 30000);
  await p.waitForTimeout(700);
  const res = {};
  for (const [i, d] of got.entries()) {
    const name = d.suggestedFilename(),
      f = path.join(out, `${id}-${i}.${name.split('.').pop()}`);
    await d.saveAs(f);
    res[name] = f;
  }
  return res;
}
test('altyazi-videoyla', async (id) => {
  const p = await open('alt-hls.html', 'tr-TR', { settings: { subsInside: false } });
  await openMenu(p);
  await choose(p, 'Altyazı', 'Türkçe');
  const got = await grabMany(p, id, 2, (q) => clickRow(q, /^360p/));
  assert(Object.keys(got).sort().join() === 'Film [360p].mp4,Film [360p].tr.srt', Object.keys(got).join());
  const r = verify(got['Film [360p].mp4']);
  assert(!r.bad.length, r.bad.join('; '));
  assert(srtOf(got['Film [360p].tr.srt']).startsWith('2,000>4,500 Birinci'), srtOf(got['Film [360p].tr.srt']));
  assert(!p.errs.length, p.errs.join());
  return r.info;
});
// Önceki videoda seçilen dil hatırlanır; menü açılmadan, tek tıkla da iner.
for (const [id, page, lang, want] of [
  ['hls', 'alt-hls.html', 'tr', 'Film [360p].mp4,Film [360p].tr.srt'],
  ['tumu', 'alt-hls.html', 'all', 'Film [360p].en.srt,Film [360p].mp4,Film [360p].tr.srt'],
  ['dosya', 'alt-adsiz.html', 'en', 'Film.en.srt,Film.mp4'],
  ['dil-yok', 'alt-hls.html', 'fr', 'Film [360p].mp4'],
]) {
  test(`altyazi-tek-tik-${id}`, async (key) => {
    const p = await open(page, 'tr-TR', { settings: { subLang: lang, subsInside: false } });
    await p.setViewportSize({ width: 900, height: 700 });
    await p.waitForFunction(() => v1.readyState >= 2);
    const b = await hoverPin(p, 'v1');
    const got = await grabMany(p, key, want.split(',').length, (q) => q.mouse.click(b.x + 20, b.y + 18));
    assert(Object.keys(got).sort().join() === want, Object.keys(got).sort().join());
    assert(!p.errs.length, p.errs.join());
    await p.context().close();
  });
}
/** Dosyanın içindeki altyazı izleri: dil ve SRT'ye çevrilmiş satırlar */
const innerSubs = (f) => {
  const probe = [
    '-v',
    'error',
    '-select_streams',
    's',
    '-show_entries',
    'stream=codec_name,width,height:stream_tags=language',
    '-of',
    'json',
    f,
  ];
  return JSON.parse(sh('ffprobe', probe).stdout).streams.map((x, i) => {
    assert(x.width === 640 && x.height === 72, `altyazı alanı ${x.width}x${x.height}`);
    const srt = `${f}.${i}.srt`;
    sh('ffmpeg', ['-v', 'error', '-y', '-i', f, '-map', `0:s:${i}`, srt]);
    return `${x.codec_name}:${x.tags?.language}:${srtOf(srt)}`;
  });
};
for (const [id, page, pick, langs] of [
  ['hls', 'alt-hls.html', 'Türkçe', 'tur'],
  ['tumu', 'alt-hls.html', 'Tümü', 'tur,eng'],
  ['dash', 'alt-dash.html', 'Türkçe', 'tur'],
]) {
  test(`altyazi-gomulu-${id}`, async (key) => {
    const p = await open(page, 'tr-TR', { settings: { embedSubs: false } });
    await openMenu(p);
    assert(!(await menuRows(p)).rows.some((x) => /Videoya göm/.test(x.t)), 'altyazı seçilmeden göm satırı var');
    await choose(p, 'Altyazı', pick);
    assert(
      (await menuRows(p)).rows.some((x) => /Videoya göm/.test(x.t)),
      'göm satırı yok',
    );
    await shot(p, key);
    const got = await grabMany(p, key, 1, (q) => clickRow(q, /^360p/));
    assert(Object.keys(got).join() === 'Film [360p].mp4', Object.keys(got).join());
    const f = got['Film [360p].mp4'],
      r = verify(f),
      subs = innerSubs(f);
    assert(!r.bad.length, r.bad.join('; '));
    assert(
      subs
        .map((x) => x.split(':')[1])
        .sort()
        .join() === langs.split(',').sort().join(),
      subs.join(' | '),
    );
    assert(
      subs.every((x) => /^mov_text:\w+:2,000>\S+ \S/.test(x)),
      subs.join(' | '),
    );
    assert(!p.errs.length, p.errs.join());
    await p.context().close();
    return subs.join(' | ').slice(0, 90);
  });
}
test('altyazi-gomulemezse-video-iner', async (id) => {
  const p = await open('alt-kayip.html', 'tr-TR', { settings: { subLang: 'tr' } });
  await openMenu(p);
  const got = await grabMany(p, id, 1, async (q) => {
    await clickRow(q, /^360p/);
    await q.waitForFunction(() => /Altyazı indirilemedi: Türkçe/.test(__vy.ui.toasts.textContent), null, { timeout: 20000 });
  });
  assert(Object.keys(got).join() === 'Film [360p].mp4', Object.keys(got).join());
  const r = verify(Object.values(got)[0]);
  assert(!r.bad.length && !innerSubs(Object.values(got)[0]).length, r.bad.join('; '));
});
// Sunucu 12 sn boyunca 503 verir: eskiden "!" ile dururdu.
// Adreslerin süresi indirme ortasında iki kez dolar; liste yeniden okunup kaldığı yerden sürülür.
test('suresi-dolan-adres-yenilenir', async (id) => {
  const p = await open('ts.html');
  await waitItem(p, 'hls');
  const { f } = await grab(p, id, async (q) => {
    await q.route(/\.m3u8/, async (x) => {
      const res = await x.fetch();
      await x.fulfill({ response: res, body: (await res.text()).replace(/^([^#\s]\S*\.ts)$/gm, `$1?exp=${expiry.token}`) });
    });
    await dl('hls')(q);
  });
  assert(expiry.token === 3 && expiry.denied > 1, JSON.stringify(expiry));
  const r = verify(f);
  assert(!r.bad.length, r.bad.join('; '));
  return `${r.info} · ${expiry.denied} ret`;
});
test('kesinti-kendiliginden-surer', async (id) => {
  const p = await open('ts.html');
  await waitItem(p, 'hls');
  const { f } = await grab(p, id, async (q) => {
    const until = Date.now() + 12000;
    await q.route(/\.ts(\?|$)/, (x) => (Date.now() < until ? x.fulfill({ status: 503, body: '' }) : x.continue()));
    await q.evaluate(() => {
      window.__seen = new Set();
      setInterval(() => __vy.tasks[0] && window.__seen.add(`${__vy.tasks[0].status}:${/yeniden deneniyor/.test(__vy.tasks[0].note)}`), 50);
    });
    await dl('hls')(q);
  });
  const states = await p.evaluate(() => [...window.__seen].join());
  assert(/run:true/.test(states) && !/pause|err/.test(states), states);
  const r = verify(f);
  assert(!r.bad.length, r.bad.join('; '));
  return r.info;
});
test('altyazi-hatasi-videoyu-durdurmaz', async (id) => {
  const p = await open('alt-bozuk.html');
  await openMenu(p);
  await choose(p, 'Altyazı', 'Türkçe');
  const got = await grabMany(p, id, 1, async (q) => {
    await clickRow(q, /^Özgün dosya/);
    await q.waitForFunction(() => /Altyazı indirilemedi: Türkçe/.test(__vy.ui.toasts.textContent), null, { timeout: 20000 });
  });
  assert(Object.keys(got).join() === 'Film.mp4', Object.keys(got).join());
});
// "Kayıt yerini sor" açıkken klasör bir kez sorulur; var olan dosyanın üstüne yazılmaz.
test('altyazi-klasore', async () => {
  const p = await open('alt-hls.html', 'tr-TR', { settings: { askWhere: true, subLang: 'tr', subsInside: false } });
  await p.evaluate(async () => {
    const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('x', { create: true });
    await d.getFileHandle('Film [360p].tr.srt', { create: true });
    window.__asked = 0;
    window.showDirectoryPicker = async () => (window.__asked++, d);
    window.__names = async () => {
      const r = [];
      for await (const [n, h] of d.entries()) r.push(`${n}:${(await h.getFile()).size > 0}`);
      return r.sort().join('|');
    };
  });
  await openMenu(p);
  await clickRow(p, /^360p/);
  await p.waitForFunction(() => __vy.tasks.length === 2 && __vy.tasks.every((t) => t.status === 'done'), null, { timeout: 30000 });
  const [names, asked] = await p.evaluate(async () => [await window.__names(), window.__asked]);
  assert(names === 'Film [360p].mp4:true|Film [360p].tr (1).srt:true|Film [360p].tr.srt:false' && asked === 1, `${asked} ${names}`);
  assert(!p.errs.length, p.errs.join());
});
// Ses: hatırlanan dil, yoksa oynatıcıda çalan, o da bilinmiyorsa sitenin varsayılanı.
for (const [id, page, store, want] of [
  ['calan', 'ses.html?calan', {}, 'tr'],
  ['varsayilan', 'ses.html?', {}, 'en'],
  ['hatirlanan', 'ses.html?', { audioLang: 'tr' }, 'tr'],
]) {
  test(`ses-secimi-${id}`, async (key) => {
    const p = await open(page, 'tr-TR', { settings: store });
    await openMenu(p);
    const sel = await p.evaluate(() => {
      const s = [...__vy.ui.pins.get(v1).menu.querySelectorAll('select')].find((x) => x.ariaLabel === 'Ses');
      return [s.selectedOptions[0].text, [...s.options].map((o) => o.text).join()];
    });
    await shot(p, key);
    assert(sel[0] === (want === 'tr' ? 'Türkçe' : 'Özgün ses · İngilizce') && sel[1] === 'Özgün ses · İngilizce,Türkçe', sel.join('|'));
    const { f } = await grab(p, key, async (q) => {
      const urls = [];
      q.on('request', (r) => urls.push(r.url()));
      await clickRow(q, /^360p/);
      await q.waitForFunction(() => __vy.tasks.length && !__vy.tasks[0].active);
      const asked = urls.filter((u) => /a\.m3u8/.test(u)).pop();
      assert(asked?.endsWith(`?${want}`), `${asked} ≠ ${want}`);
    });
    const r = verify(f);
    assert(!r.bad.length, r.bad.join('; '));
    await p.context().close();
    return sel[0];
  });
}
test('secim-hatirlanir', async () => {
  const p = await open('ses.html?');
  await openMenu(p);
  await choose(p, 'Ses', 'Türkçe');
  await choose(p, 'Altyazı', 'Türkçe');
  assert(await p.evaluate(() => __store.settings.audioLang === 'tr' && __store.settings.subLang === 'tr'), 'dil saklanmadı');
  await choose(p, 'Altyazı', 'Yok');
  assert(await p.evaluate(() => __store.settings.subLang === ''), '"Yok" saklanmadı');
});
test('altyazi-iki-video', async () => {
  const p = await open('alt-iki.html');
  await openMenu(p);
  assert((await options(p, 'Altyazı')).join() === 'Yok,Türkçe', 'kesin olan altyazı seçilemiyor');
  await clickRow(p, /^Diğer/);
  const t = (await menuRows(p)).rows.map((r) => r.t);
  assert(t.some((x) => /başka videoya ait/.test(x)) && t.includes('KapalıSRT'), t.join('|'));
});
test('altyazi-yoksa-satir-yok', async () => {
  const p = await open('coklu.html');
  await openMenu(p);
  const t = (await menuRows(p)).rows.map((r) => r.t);
  assert(t.length > 2 && !t.some((x) => /Altyaz/.test(x)), t.join('|'));
});
test('menu-son-satir-kesilmez', async () => {
  const p = await open('dolu.html');
  await p.setViewportSize({ width: 900, height: 620 });
  await openMenu(p);
  await choose(p, 'Altyazı', 'Türkçe');
  await shot(p, 'dolu-menu');
  const t = (await menuRows(p)).rows.map((r) => r.t);
  assert(
    ['1080p', '720p', '480p', '360p', 'Yalnızca altyazı', 'Videoya göm'].every((x) => t.some((y) => y.startsWith(x))),
    t.join('|'),
  );
  const m = await p.evaluate(() => {
    const { menu } = __vy.ui.pins.get(v1),
      last = [...menu.querySelectorAll('button')].pop();
    return {
      text: last.textContent,
      over: last.getBoundingClientRect().bottom - menu.getBoundingClientRect().bottom,
      bottom: menu.getBoundingClientRect().bottom,
      full: menu.scrollHeight,
      seen: menu.clientHeight,
    };
  });
  assert(/^Diğer/.test(m.text) && m.over <= 0 && m.full <= m.seen && m.bottom <= 620, JSON.stringify(m));
  // Kısa pencerede menü ekrandan taşmaz, kaydırılır.
  await p.setViewportSize({ width: 900, height: 400 });
  await p.waitForTimeout(400);
  const k = await menuRows(p);
  assert(k.rect[1] >= 0 && k.rect[3] <= 400, `kısa pencerede taştı: ${k.rect}`);
  return `${m.full}px`;
});
test('menu-boslugu-kapatmaz', async () => {
  const p = await open('coklu.html');
  await openMenu(p);
  const m = await menuRows(p);
  await p.mouse.click((m.rect[0] + m.rect[2]) / 2, m.rect[1] + 3);
  await p.waitForTimeout(400);
  assert(await menuRows(p), 'menünün içine tıklayınca kapandı');
});
// Oynatıcı tıklamayı kendine saklasa da, tıklama çerçevenin dışına ya da içine gelse de menü kapanır.
PAGES['yutan.html'] = PAGES['coklu.html'].replace(
  '<script',
  "<script>for (const n of ['pointerdown', 'mousedown', 'click']) addEventListener(n, (e) => { if (e.clientY > 300) e.stopImmediatePropagation(); }, true)</script><script",
);
PAGES['cerceveli.html'] =
  '<!doctype html><meta charset=utf-8><title>Üst</title><body style="margin:0"><iframe id=f src="http://127.0.0.1:8801/coklu.html" style="display:block;border:0;width:760px;height:460px"></iframe><p>Yazı</p>';
PAGES['yaninda.html'] =
  PAGES['coklu.html'] + '<iframe src="/bos.html" style="position:absolute;left:720px;top:40px;width:150px;height:200px"></iframe>';
for (const [id, page, x, y] of [
  ['bos-alan', 'coklu.html', 800, 550],
  ['video', 'coklu.html', 100, 330],
  ['yutan-oynatici', 'yutan.html', 100, 330],
  ['cerceveden-disari', 'cerceveli.html', 600, 560],
  ['cercevenin-icine', 'yaninda.html', 790, 150],
]) {
  test(`menu-disari-tik-${id}`, async () => {
    const p = await open(page);
    await p.setViewportSize({ width: 900, height: 620 });
    const f = page === 'cerceveli.html' ? p.frames()[1] : p.mainFrame();
    await f.waitForFunction(() => v1.readyState >= 2);
    await p.mouse.move(250, 200);
    await p.mouse.move(260, 230);
    await p.waitForTimeout(400);
    const b = await f.evaluate(() => {
      const r = __vy.ui.pins.get(v1).more.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await p.mouse.click(b.x, b.y);
    await p.waitForTimeout(400);
    assert(await f.evaluate(() => __vy.ui.menuFor === v1), 'menü açılmadı');
    await p.mouse.click(x, y);
    await p.waitForTimeout(400);
    assert(await f.evaluate(() => !__vy.ui.menuFor), 'menü açık kaldı');
    await p.context().close();
  });
}

// ── Dosya adı ──
// Kısayollarını olay sayfaya inerken yakalayan oynatıcı, farklı kökenden bir çerçevede.
PAGES['tuscu.html'] = PAGES['alt-hls.html'].replace(
  '<script',
  "<script>window.tus=[];for (const n of ['keydown', 'keyup', 'keypress']) addEventListener(n, (e) => { tus.push(e.key); e.preventDefault(); }, true)</script><script",
);
PAGES['adli.html'] =
  '<!doctype html><meta charset=utf-8><title>Üst</title><body style="margin:0"><iframe src="http://127.0.0.1:8801/tuscu.html" style="display:block;border:0;width:800px;height:600px"></iframe>';
const nameBox = (f) =>
  f.evaluate(() => {
    const x = __vy.ui.pins.get(v1)?.menu.querySelector('.fn');
    if (!x) return null;
    const r = x.getBoundingClientRect();
    return { value: x.value, x: r.x + r.width / 2, y: r.y + r.height / 2, focused: __vy.ui.root.activeElement === x };
  });
/** Ad kutusuna tıklayıp içindekinin yerine yazar. */
const typeName = async (p, f, text) => {
  const b = await nameBox(f);
  await p.mouse.click(b.x, b.y);
  await p.keyboard.press('ControlOrMeta+A');
  await p.keyboard.press('Backspace');
  await p.keyboard.type(text, { delay: 5 });
};
const openMenuIn = async (p, f) => {
  await f.waitForFunction(() => v1.readyState >= 2);
  await p.mouse.move(300, 200);
  await p.mouse.move(310, 230);
  await p.waitForTimeout(400);
  const b = await f.evaluate(() => {
    const r = __vy.ui.pins.get(v1).more.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await p.mouse.click(b.x, b.y);
  await f.waitForFunction(() => __vy.ui.pins.get(v1)?.menu.querySelector('.fn'));
};
test('ad-degistir-cercevede', async (id) => {
  const p = await open('adli.html', 'tr-TR', { settings: { subLang: 'tr', subsInside: false } });
  await p.setViewportSize({ width: 900, height: 700 });
  const f = p.frames()[1];
  await openMenuIn(p, f);
  assert((await nameBox(f)).value === 'Film', `varsayılan ad: ${JSON.stringify(await nameBox(f))}`);
  await typeName(p, f, 'Tatil: mf k 1.mp4');
  await shot(p, 'ad');
  assert((await nameBox(f)).value === 'Tatil: mf k 1.mp4', `yazılan: ${(await nameBox(f)).value}`);
  // Enter adı bitirir, ikinci Enter üstteki kaliteyi indirir.
  await p.keyboard.press('Enter');
  const keys = await f.evaluate(() => window.tus.join());
  assert(!keys, `tuşlar sayfaya ulaştı: ${keys}`);
  assert(
    await f.evaluate(() => /^360p/.test(__vy.ui.root.activeElement?.textContent) && !__vy.tasks.length),
    'odak indirme satırında değil',
  );
  const got = await grabMany(p, id, 2, () => clickRow(f, /^360p/, p));
  assert(Object.keys(got).sort().join('|') === 'Tatil mf k 1.mp4|Tatil mf k 1.tr.srt', Object.keys(got).join('|'));
  const r = verify(got['Tatil mf k 1.mp4']);
  assert(!r.bad.length, r.bad.join('; '));
  assert(!p.errs.length, p.errs.join());
  return Object.keys(got).join(', ');
});
test('ad-kutusu', async (id) => {
  const p = await open('alt-hls.html');
  await openMenu(p);
  // Menü açılınca kutu odağı almaz; ad yazılırken menü yeniden kurulursa yazı ve imleç korunur.
  assert(!(await nameBox(p)).focused, 'kutu kendiliğinden odaklandı');
  await typeName(p, p, 'Yarım');
  await p.keyboard.press('ArrowLeft');
  await p.evaluate(() => {
    __vy.ui.pins.get(v1).menu._sig = '';
    __vy.ui.render();
  });
  await p.waitForTimeout(400);
  await p.keyboard.type('X');
  let b = await nameBox(p);
  assert(b.value === 'YarıXm' && b.focused, JSON.stringify(b));
  // Yazılan ad menü kapanınca unutulmaz ve doğrudan düğme de onu kullanır.
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  assert(!(await menuRows(p)), 'Escape menüyü kapatmadı');
  const pin = await hoverPin(p, 'v1');
  const r = await grab(p, id, async (q) => {
    await q.mouse.click(pin.x + 18, pin.y + 18);
    await q.waitForFunction(() => __vy.tasks[0]?.status === 'done', null, { timeout: 30000 });
  });
  assert(r.name === 'YarıXm.mp4', `ad: ${r.name}`);
  // Boş ad varsayılana döner.
  await p.waitForTimeout(4200);
  await openMenu(p);
  await typeName(p, p, ' ');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(400);
  b = await nameBox(p);
  assert(b.value === 'Film', `boş ad: ${b.value}`);
  // Aynı öğeye başka video yüklenince eski ad ona geçmez.
  await typeName(p, p, 'Birinci');
  await p.keyboard.press('Enter');
  await p.evaluate(() => {
    v1.src = '/direct.mp4';
  });
  await p.waitForFunction(() => __vy.ui.pins.get(v1)?.menu.querySelector('.fn')?.value === 'Film', null, { timeout: 8000 });
  assert(!p.errs.length, p.errs.join());
});

// Testler birbirinden bağımsızdır; dördü aynı anda koşar.
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (queue.length) await runOne(queue.shift());
  }),
);
await browser.close();
s1.close();
s2.close();
console.log(fail ? `\n${fail} test başarısız` : '\nTüm testler geçti');
process.exit(fail ? 1 : 0);
