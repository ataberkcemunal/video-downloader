import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateHost, sameSite, siteOf } from '../../src/core/site.js';
import { getText, request, STALL } from '../../src/core/net.js';
import { readText, safeName } from '../../src/core/util.js';
import { PATIENCE, pool, Task, tasks } from '../../src/core/tasks.js';
import { matchUrls } from '../../src/items.js';
import { extOfMime } from '../../src/core/sinks.js';
import { saveSetting, setDisabled, settings } from '../../src/settings.js';
import { shellQuote } from '../../src/ui/dom.js';
import { isNewer } from '../../src/update.js';

test('cookies are shared only inside one registrable domain', () => {
  assert.equal(siteOf('cdn.video.example.com'), 'example.com');
  assert.ok(sameSite('www.site.com.tr', 'cdn.site.com.tr'));
  for (const [a, b] of [
    ['evil.com.tr', 'bank.com.tr'],
    ['evil.co.uk', 'bank.co.uk'],
    ['a.github.io', 'b.github.io'],
    ['10.0.1.1', '192.168.1.1'],
    ['evil.com', 'bank.com'],
    ['evil.com.', 'bank.com.'],
  ])
    assert.ok(!sameSite(a, b), `${a} / ${b}`);
});
test('private network hosts are recognised', () => {
  for (const h of [
    'localhost',
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '[::1]',
    '[fd00::1]',
    'nas.local',
    'router',
    'localhost.',
    'nas.local.',
  ])
    assert.ok(isPrivateHost(h), h);
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', '[2606:4700::1]']) assert.ok(!isPrivateHost(h), h);
});
test('file names are valid on every platform and fit the byte limit', () => {
  assert.equal(safeName('a/b:c?"d"'), 'a b c d');
  assert.equal(safeName('CON'), '_CON');
  assert.equal(safeName('...'), 'video');
  assert.equal(safeName(''), 'video');
  assert.ok(Buffer.byteLength(safeName('視'.repeat(300))) <= 200);
  assert.ok(Buffer.byteLength(safeName('😀'.repeat(300))) <= 200);
});
test('extensions come from the MIME type', () => {
  assert.equal(extOfMime('video/webm; codecs="vp9"'), 'webm');
  assert.equal(extOfMime('video/quicktime'), 'mov');
  assert.equal(extOfMime('audio/x-m4a'), 'm4a');
  assert.equal(extOfMime('audio/mp3'), 'mp3');
  assert.equal(extOfMime('application/octet-stream'), '');
});
test('readText stops an endless response at the limit', async () => {
  let cancelled = false;
  const endless = new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(1000)), cancel: () => void (cancelled = true) });
  assert.equal(await readText(new Response(endless), 10000), null);
  assert.ok(cancelled);
  assert.equal(await readText(new Response('çok kısa'), 10000), 'çok kısa');
});
test('versions are compared numerically', () => {
  assert.ok(isNewer('1.10.0', '1.9.9'));
  assert.ok(isNewer('2', '1.9'));
  assert.ok(!isNewer('1.5.0', '1.5'));
  assert.ok(!isNewer('1.4.3', '1.5.0'));
  assert.ok(!isNewer('', '1.0'));
});
test('settings survive corrupt storage and writes from another tab', () => {
  GM_setValue('settings', { threads: 999, mseLimitMB: 'x', askWhere: 1, disabled: ['a.com'] });
  saveSetting({ askWhere: true });
  assert.deepEqual(GM_getValue('settings'), {
    threads: 16,
    askWhere: true,
    audioLang: '',
    subLang: '',
    subsInside: true,
    mse: true,
    mseLimitMB: 1024,
    notify: true,
    disabled: ['a.com'],
  });
  setDisabled('b.com', true);
  assert.deepEqual(settings.disabled, ['a.com', 'b.com']);
  setDisabled('a.com', false);
  assert.deepEqual(GM_getValue('settings').disabled, ['b.com']);
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
test('pool keeps order and stops starting work after a failure', async () => {
  saveSetting({ threads: 2 });
  const out = [];
  await pool(
    new Task('ok'),
    [3, 1, 2],
    (n) => wait(n * 5).then(() => n),
    async (_, v) => void out.push(v),
  );
  assert.deepEqual(out, [3, 1, 2]);
  let started = 0;
  const work = async (n) => {
    started++;
    await wait(1);
    if (n === 2) throw new Error('boom');
  };
  await assert.rejects(
    pool(
      new Task('bad'),
      Array.from({ length: 100 }, (_, i) => i),
      work,
      async () => {},
    ),
    /boom/,
  );
  const at = started;
  await wait(40);
  assert.equal(started, at);
  assert.ok(started < 20);
});
test('cancel interrupts the retry delay', async () => {
  const task = new Task('c');
  const old = globalThis.GM_xmlhttpRequest;
  globalThis.GM_xmlhttpRequest = (o) => {
    setTimeout(() => o.onload({ status: 503 }), 0);
    return { abort() {} };
  };
  const run = task.get('http://cdn.example/x.ts'); // http on an https page goes straight to GM
  await wait(30);
  const t = Date.now();
  task.cancel();
  await assert.rejects(run);
  assert.ok(Date.now() - t < 200);
  assert.equal(task.status, 'cancel');
  globalThis.GM_xmlhttpRequest = old;
  tasks.length = 0;
});
test('finishing early keeps what was downloaded when the next segment fails', async () => {
  const task = new Task('f'),
    out = [];
  await pool(
    task,
    [1, 2],
    async (n) => {
      if (n === 2) {
        await task.stopP;
        throw new Error('stopped');
      }
      return n;
    },
    async (_, v) => {
      out.push(v);
      await wait(5); // let the next segment start
      task.finishEarly(); // the user stops while this segment is still being written
      await wait(20);
    },
  );
  assert.deepEqual(out, [1]);
  tasks.length = 0;
});

/** Answers GM requests from a table: address → { to, body }; `to` is where the server redirects. */
async function withServer(table, run) {
  const old = globalThis.GM_xmlhttpRequest,
    sent = [];
  globalThis.GM_xmlhttpRequest = (o) => {
    const { to = o.url, body = 'x' } = table[o.url] || {};
    sent.push([o.url, o.anonymous]);
    const r = { status: 200, finalUrl: to, readyState: 4, responseHeaders: '', response: new TextEncoder().encode(body).buffer };
    setTimeout(() => {
      o.onreadystatechange({ ...r, readyState: 2, response: null });
      o.onload(r);
    }, 0);
    return { abort() {} };
  };
  try {
    return { text: await run().then((r) => new TextDecoder().decode(r.data)), sent };
  } catch (error) {
    return { error, sent };
  } finally {
    globalThis.GM_xmlhttpRequest = old;
  }
}
const viaGM = (url) => () => request(url, { prefer: 'gm' });
test('a redirect to another site is fetched again without cookies', async () => {
  const own = 'http://cdn.page.example/v.mp4',
    other = 'http://bank.test/private';
  const { text, sent } = await withServer({ [own]: { to: other, body: 'with cookies' }, [other]: { body: 'public' } }, viaGM(own));
  assert.equal(text, 'public');
  assert.deepEqual(sent, [
    [own, false],
    [other, true],
  ]);
});
test('a redirect to a private address is refused', async () => {
  const url = 'http://cdn.other.test/v.mp4';
  const { error } = await withServer({ [url]: { to: 'http://192.168.1.1/' } }, viaGM(url));
  assert.ok(error);
});
test('redirects inside a site and between public hosts still work', async () => {
  for (const [url, to] of [
    ['http://cdn.page.example/v.mp4', 'http://edge.page.example/v.mp4'],
    ['http://a.test/v.mp4', 'http://b.test/v.mp4'],
  ]) {
    const { text, sent } = await withServer({ [url]: { to, body: 'ok' } }, viaGM(url));
    assert.equal(text, 'ok');
    assert.equal(sent.length, 1);
  }
});
test('copied commands cannot be broken out of', () => {
  const evil = "https://x.test/a'&calc&'?b=$(id)`id`&c=1";
  assert.equal(shellQuote("a'b", false), "'a'\\''b'");
  const win = shellQuote(evil, true);
  assert.match(win, /^"[^"$`]*"$/);
  assert.ok(win.includes('&c=1'));
});

/** Runs `run` against a server whose nth answer is `answer(n)`; waits are shortened. */
async function withAnswers(answer, run) {
  const old = globalThis.GM_xmlhttpRequest,
    was = { ...PATIENCE };
  let n = 0;
  PATIENCE.quick = 2;
  globalThis.GM_xmlhttpRequest = (o) => {
    const r = { responseHeaders: '', response: new Uint8Array([7]).buffer, ...answer(++n) };
    setTimeout(() => (r.status ? o.onload(r) : o.onerror(r)), 0);
    return { abort() {} };
  };
  try {
    await run(() => n);
  } finally {
    globalThis.GM_xmlhttpRequest = old;
    Object.assign(PATIENCE, was);
    tasks.length = 0;
  }
}
const SEG = 'http://cdn.example/x.ts';
test('a passing error is retried without pausing; the note is cleared afterwards', async () => {
  await withAnswers(
    (n) => ({ status: n < 8 ? [0, 500, 502][n % 3] : 200 }),
    async (count) => {
      const t = new Task('r'),
        seen = new Set();
      const paused = t.pause.bind(t);
      t.pause = (x) => (seen.add('pause'), paused(x));
      assert.deepEqual([...(await t.get(SEG))], [7]);
      assert.equal(count(), 8);
      assert.deepEqual([[...seen], t.status, t.note], [[], 'run', '']);
    },
  );
});
test('a missing file still pauses, and an endless outage pauses in the end', async () => {
  for (const status of [404, 500]) {
    await withAnswers(
      () => ({ status }),
      async (count) => {
        PATIENCE.passing = 30;
        const t = new Task('p');
        const run = t.get(SEG);
        while (t.status === 'run') await wait(5);
        assert.equal(t.status, 'pause');
        assert.equal(t.byError, status === 500);
        if (status === 404) assert.equal(count(), 5);
        t.cancel();
        await assert.rejects(run);
      },
    );
  }
});
test('rate limits: Retry-After is honoured and parallel requests are halved once', async () => {
  saveSetting({ threads: 6 });
  await withAnswers(
    (n) => (n <= 3 ? { status: 429, responseHeaders: 'Retry-After: 0.2\r\n' } : { status: 200 }),
    async () => {
      const t = new Task('l'),
        at = Date.now();
      await Promise.all([1, 2, 3].map(() => t.get(SEG)));
      assert.ok(Date.now() - at >= 190, `${Date.now() - at} ms`);
      assert.equal(t.slots, 3);
    },
  );
});
test('playlists are retried on passing errors only', async () => {
  await withAnswers(
    (n) => ({ status: n === 1 ? 503 : 200 }),
    async (count) => {
      await getText(SEG, { waits: [1, 1] });
      assert.equal(count(), 2);
    },
  );
  await withAnswers(
    () => ({ status: 404 }),
    async (count) => {
      await assert.rejects(getText(SEG, { waits: [1, 1] }));
      assert.equal(count(), 1);
    },
  );
});

test('a request that stops sending data is cut and retried', async () => {
  const old = globalThis.GM_xmlhttpRequest;
  let n = 0,
    aborted = 0;
  STALL.ms = 30;
  globalThis.GM_xmlhttpRequest = (o) => {
    if (++n > 1) setTimeout(() => o.onload({ status: 200, responseHeaders: '', response: new Uint8Array([7]).buffer }), 0);
    return { abort: () => aborted++ };
  };
  try {
    const t = new Task('s');
    assert.deepEqual([...(await t.get(SEG))], [7]);
    assert.deepEqual([n, aborted, t.status], [2, 1, 'run']);
  } finally {
    STALL.ms = 30000;
    globalThis.GM_xmlhttpRequest = old;
    tasks.length = 0;
  }
});
test('expired addresses: parallel requests share one renewal', async () => {
  const old = globalThis.GM_xmlhttpRequest;
  let renewals = 0;
  globalThis.GM_xmlhttpRequest = (o) => {
    const ok = /t=2/.test(o.url);
    setTimeout(() => o.onload({ status: ok ? 200 : 403, responseHeaders: '', response: new Uint8Array([7]).buffer }), 0);
    return { abort() {} };
  };
  PATIENCE.quick = 2;
  try {
    const t = new Task('e'),
      urls = [1, 2, 3].map((i) => `http://cdn.example/${i}.ts?t=`);
    t.renew = async () => {
      renewals++;
      await wait(5);
      return new Map(urls.map((u) => [`${u}1`, `${u}2`]));
    };
    for (const d of await Promise.all(urls.map((u) => t.get(`${u}1`)))) assert.deepEqual([...d], [7]);
    assert.equal(renewals, 1);
  } finally {
    PATIENCE.quick = 400;
    globalThis.GM_xmlhttpRequest = old;
    tasks.length = 0;
  }
});
test('renewed lists are used only when they describe the same segments', () => {
  const list = (t, durs) => [
    { key: 'v', segs: durs.map((dur, i) => ({ dur, url: `https://c/${i}?t=${t}`, key: { url: `https://k?t=${t}` } })) },
  ];
  assert.equal(matchUrls(list(1, [4, 4]), list(2, [4, 4])).get('https://c/1?t=1'), 'https://c/1?t=2');
  assert.equal(matchUrls(list(1, [4, 4]), list(2, [4, 4])).get('https://k?t=1'), 'https://k?t=2');
  assert.equal(matchUrls(list(1, [4, 4]), list(2, [4, 3])), null);
  assert.equal(matchUrls(list(1, [4, 4]), list(2, [4])), null);
});
