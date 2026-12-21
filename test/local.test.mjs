import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createServer } from '../src/server.mjs';
import { isAllowedQQUrl } from '../src/qq.js';

const originalFetch = globalThis.fetch;

async function withServer(upstreamHandler, fn) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith(base)) return originalFetch(url, init);
    if (!upstreamHandler) throw new Error(`unexpected upstream fetch: ${url}`);
    return upstreamHandler(url, init);
  };
  try {
    return await fn(base);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise((resolve) => server.close(resolve));
  }
}

function localFetch(base, path, init = {}) {
  return originalFetch(`${base}${path}`, {
    ...init,
    headers: { Origin: base, ...(init.headers || {}) },
  });
}

test('health, robots and interface assets are served locally', async () => {
  await withServer(null, async (base) => {
    const health = await localFetch(base, '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, service: 'quick-classify-local', localOnly: true });

    const robots = await localFetch(base, '/robots.txt');
    assert.equal(robots.status, 200);
    assert.match(await robots.text(), /Disallow: \//);
    assert.match(robots.headers.get('x-robots-tag'), /noindex/);

    const asset = await localFetch(base, '/');
    assert.equal(asset.status, 200);
    assert.match(await asset.text(), /快听分类/);
  });
});

test('cross-origin and non-local Host API requests are rejected', async () => {
  await withServer(null, async (base) => {
    const crossOrigin = await originalFetch(`${base}/api/playlist?url=123456`, {
      headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).error.code, 'BAD_ORIGIN');
  });
});

test('account APIs return a clear error without a browser-supplied QQ cookie', async () => {
  await withServer(null, async (base) => {
    const targets = await localFetch(base, '/api/classify/targets');
    assert.equal(targets.status, 401);
    assert.equal((await targets.json()).error.code, 'COOKIE_REQUIRED');

    const assign = await localFetch(base, '/api/classify/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
      body: JSON.stringify({ target: { tid: '123', dirId: 1, name: 'A' }, track: { mid: 'abc', songId: 1, name: 'Song' } }),
    });
    assert.equal(assign.status, 401);
    assert.equal((await assign.json()).error.code, 'COOKIE_REQUIRED');
  });
});

test('assign validates content type and body size before upstream access', async () => {
  const cookie = 'uin=123456; qm_keyst=test-key';
  await withServer(async () => { throw new Error('upstream should not be called'); }, async (base) => {
    const wrongType = await localFetch(base, '/api/classify/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-QQ-Cookie': cookie },
      body: '{}',
    });
    assert.equal(wrongType.status, 415);

    const tooLarge = await localFetch(base, '/api/classify/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QQ-Cookie': cookie },
      body: JSON.stringify({ padding: 'x'.repeat(40000) }),
    });
    assert.equal(tooLarge.status, 413);
  });
});

test('assign forwards the cookie only to QQ and verifies the success receipt', async () => {
  const cookie = 'uin=123456; qm_keyst=test-key';
  let upstreamCookie = '';
  let upstreamUrl = '';
  await withServer(async (url, init) => {
    upstreamUrl = String(url);
    upstreamCookie = init.headers.Cookie;
    return Response.json({
      code: 0,
      req_0: { code: 0, data: { retCode: 0, result: { dirId: 7, tid: '987654' } } },
    });
  }, async (base) => {
    const response = await localFetch(base, '/api/classify/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QQ-Cookie': cookie },
      body: JSON.stringify({
        target: { tid: '987654', dirId: 7, name: 'Target' },
        track: { mid: 'abc123', mediaMid: 'media123', songId: 42, name: 'Song', artists: 'Artist' },
      }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, changed: true });
  });
  assert.equal(upstreamCookie, cookie);
  assert.equal(upstreamUrl, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
});

test('stream forwards Range and returns upstream content headers', async () => {
  const cookie = 'uin=123456; qm_keyst=test-key';
  const calls = [];
  await withServer(async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    if (String(url).includes('musicu.fcg')) {
      return Response.json({
        req_0: { data: {
          sip: ['https://isure.stream.qqmusic.qq.com/'],
          midurlinfo: [{ filename: 'M500media123.mp3', purl: 'M500media123.mp3?vkey=test' }],
        } },
      });
    }
    return new Response('audio-bytes', {
      status: 206,
      headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '11', 'Content-Range': 'bytes 0-10/100' },
    });
  }, async (base) => {
    const response = await localFetch(base, '/api/stream/abc123?mediaMid=media123', {
      headers: { 'X-QQ-Cookie': cookie, Range: 'bytes=0-10' },
    });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes 0-10/100');
    assert.equal(await response.text(), 'audio-bytes');
  });
  assert.equal(calls[1].headers.Range, 'bytes=0-10');
  assert.equal(calls[1].headers.Cookie, cookie);
});

test('stream blocks redirects outside QQ domains', async () => {
  const cookie = 'uin=123456; qm_keyst=test-key';
  await withServer(async (url) => {
    if (String(url).includes('musicu.fcg')) {
      return Response.json({
        req_0: { data: {
          sip: ['https://isure.stream.qqmusic.qq.com/'],
          midurlinfo: [{ filename: 'M500media123.mp3', purl: 'M500media123.mp3?vkey=test' }],
        } },
      });
    }
    return new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/latest/meta-data/' } });
  }, async (base) => {
    const response = await localFetch(base, '/api/stream/abc123?mediaMid=media123', {
      headers: { 'X-QQ-Cookie': cookie },
    });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, 'STREAM_REDIRECT_BLOCKED');
  });
});

test('QQ URL allowlist rejects non-HTTPS and lookalike hosts', () => {
  assert.equal(isAllowedQQUrl('https://u.y.qq.com/cgi-bin/musicu.fcg'), true);
  assert.equal(isAllowedQQUrl('https://isure.stream.qqmusic.qq.com/a.mp3'), true);
  assert.equal(isAllowedQQUrl('http://u.y.qq.com/'), false);
  assert.equal(isAllowedQQUrl('https://qq.com.evil.example/'), false);
  assert.equal(isAllowedQQUrl('https://evilqq.com/'), false);
});

test('frontend keeps cookie and classify state in localStorage and has no QR login shell', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(app, /quick-classify\.qqCookie\.v1/);
  assert.match(app, /quick-classify\.classify\.v3/);
  assert.match(app, /X-QQ-Cookie/);
  assert.match(app, /INTERRUPTED/);
  assert.doesNotMatch(app, /\/api\/(cookie|shutdown|classify\/state|classify\/config|classify\/retry|login\/qr)/);
  assert.doesNotMatch(app, /login-links|mobile-mqtt|qrLogin|扫码登录/);
  assert.doesNotMatch(html, /github\.com\/d1irgger|qr-login|manualCookieDetails|扫码登录/);
  assert.match(html, /手动粘贴 Cookie/);
  assert.match(html, /id="cookieSaveBtn"[^>]*>保存 Cookie/);
});

test('account playlists include liked, created and favorite playlists while classify targets stay writable-only', async () => {
  const cookie = 'uin=123456; euin=encrypted-test; qm_keyst=test-key';
  const modules = [];
  const handler = async (url, init) => {
    const payload = JSON.parse(init.body);
    const { module, method, param } = payload.req_0;
    modules.push(`${module}/${method}`);
    if (method === 'GetLoginUserInfo') {
      return Response.json({ code: 0, req_0: { code: 0, data: { uin: '123456' } } });
    }
    if (method === 'GetPlaylistByUin') {
      assert.equal(param.uin, '123456');
      return Response.json({ code: 0, req_0: { code: 0, data: { v_playlist: [
        { tid: 0, dirId: 201, dirType: 1, dirName: '我喜欢', songNum: 88, uin: '123456' },
        { tid: '111111', dirId: 1, dirType: 0, dirName: '自建一', songNum: 12, uin: '123456' },
        { tid: '222222', dirId: 2, dirType: 0, title: '自建二', songnum: 3, uin: '123456' },
        { tid: '333333', dirId: 202, dirType: 1, dirName: '系统目录', songNum: 5, uin: '123456' },
      ] } } });
    }
    if (method === 'CgiGetPlaylistFavInfo') {
      assert.equal(param.uin, 'encrypted-test');
      return Response.json({ code: 0, req_0: { code: 0, data: { hasmore: 0, v_list: [
        { tid: '444444', dirId: 0, title: '收藏歌单', songnum: 20 },
        { tid: '111111', dirId: 0, title: '重复自建', songnum: 12 },
      ] } } });
    }
    throw new Error(`unexpected module ${module}/${method}`);
  };

  await withServer(handler, async (base) => {
    const account = await localFetch(base, '/api/account/playlists', { headers: { 'X-QQ-Cookie': cookie } });
    assert.equal(account.status, 200);
    const accountBody = await account.json();
    assert.equal(accountBody.favoritesAvailable, true);
    assert.deepEqual(accountBody.playlists.map((item) => [item.value, item.name, item.source]), [
      ['dir:201', '我喜欢', 'liked'],
      ['111111', '自建一', 'created'],
      ['222222', '自建二', 'created'],
      ['dir:202', '系统目录', 'created'],
      ['444444', '收藏歌单', 'favorite'],
    ]);
    assert.equal(accountBody.playlists[0].songCount, 88);

    const targets = await localFetch(base, '/api/classify/targets', { headers: { 'X-QQ-Cookie': cookie } });
    assert.equal(targets.status, 200);
    assert.deepEqual((await targets.json()).playlists.map((item) => item.tid), ['111111', '222222']);
  });
  assert.ok(modules.includes('music.musicasset.PlaylistFavRead/CgiGetPlaylistFavInfo'));
});

test('liked playlist loads by dirId through CgiGetDiss', async () => {
  const cookie = 'uin=123456; euin=encrypted-test; qm_keyst=test-key';
  await withServer(async (url, init) => {
    const payload = JSON.parse(init.body);
    const { module, method, param } = payload.req_0;
    if (method === 'GetLoginUserInfo') {
      return Response.json({ code: 0, req_0: { code: 0, data: { uin: '123456' } } });
    }
    assert.equal(module, 'music.srfDissInfo.DissInfo');
    assert.equal(method, 'CgiGetDiss');
    assert.equal(param.disstid, 0);
    assert.equal(param.dirid, 201);
    assert.equal(param.enc_host_uin, 'encrypted-test');
    return Response.json({ code: 0, req_0: { code: 0, data: {
      dirinfo: { dirid: 201, title: '我喜欢', picurl: 'https://y.qq.com/cover.jpg', creator: { nick: '测试用户' } },
      total_song_num: 1,
      hasmore: 0,
      songlist: [{ id: 42, mid: 'songmid12345', name: 'Song', singer: [{ name: 'Artist' }], album: { name: 'Album', mid: 'albummid1234' }, interval: 180, file: { media_mid: 'mediamid1234' } }],
    } } });
  }, async (base) => {
    const response = await localFetch(base, '/api/playlist?url=dir%3A201', { headers: { 'X-QQ-Cookie': cookie } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, 'dir:201');
    assert.equal(body.title, '我喜欢');
    assert.equal(body.songs[0].mid, 'songmid12345');
  });
});
