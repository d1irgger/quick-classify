import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import worker from '../src/worker.js';
import { isAllowedQQUrl } from '../src/qq.js';
import {
  buildAndroidIntentUrl,
  buildQqMusicConfirmUrl,
  buildQqMusicOpenUrl,
  normalizeQqMusicConfirmUrl,
} from '../public/login-links.js';
import { decodeMobileMqttPackets, parseMobileCookiesPayload } from '../public/mobile-mqtt.js';

const env = {
  ASSETS: {
    async fetch(request) {
      return new Response(`asset:${new URL(request.url).pathname}`, { status: 200 });
    },
  },
};

function request(path, init = {}) {
  return new Request(`https://quick.example.test${path}`, {
    ...init,
    headers: { Origin: 'https://quick.example.test', ...(init.headers || {}) },
  });
}

async function withFetchStub(handler, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const TEST_DEVICE = {
  guid: '0123456789abcdef0123456789abcdef',
  openUdid2: 'fedcba9876543210fedcba9876543210',
  aid: '0123456789abcdef',
  qimei36: 'test-qimei36-value',
  uid: '1234567890',
  sid: 'test-session-id',
};

function loginRequest(path, body, origin = 'https://quick.example.com') {
  return new Request(`https://quick.example.com${path}`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('health and robots are public, interface assets are served without login', async () => {
  const health = await worker.fetch(request('/api/health'), env);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: 'quick-classify-cloudflare', stateless: true });

  const robots = await worker.fetch(request('/robots.txt'), env);
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Disallow: \//);
  assert.match(robots.headers.get('x-robots-tag'), /noindex/);

  const asset = await worker.fetch(request('/'), env);
  assert.equal(await asset.text(), 'asset:/');
});

test('cross-origin API requests are rejected', async () => {
  const response = await worker.fetch(new Request('https://quick.example.test/api/playlist?url=123456', {
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
  }), env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'BAD_ORIGIN');
});

test('account APIs return a clear error without a browser-supplied QQ cookie', async () => {
  const targets = await worker.fetch(request('/api/classify/targets'), env);
  assert.equal(targets.status, 401);
  assert.equal((await targets.json()).error.code, 'COOKIE_REQUIRED');

  const assign = await worker.fetch(request('/api/classify/assign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target: { tid: '123', dirId: 1, name: 'A' }, track: { mid: 'abc', songId: 1, name: 'Song' } }),
  }), env);
  assert.equal(assign.status, 401);
  assert.equal((await assign.json()).error.code, 'COOKIE_REQUIRED');
});

test('assign validates content type and body size before upstream access', async () => {
  const cookie = 'uin=123456; qm_keyst=test-key';
  const wrongType = await worker.fetch(request('/api/classify/assign', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'X-QQ-Cookie': cookie },
    body: '{}',
  }), env);
  assert.equal(wrongType.status, 415);

  const tooLarge = await worker.fetch(request('/api/classify/assign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-QQ-Cookie': cookie },
    body: JSON.stringify({ padding: 'x'.repeat(40000) }),
  }), env);
  assert.equal(tooLarge.status, 413);
});

test('assign forwards the cookie only to QQ and verifies the success receipt', async () => {
  const cookie = 'uin=123456; qm_keyst=test-key';
  let upstreamCookie = '';
  let upstreamUrl = '';
  const response = await withFetchStub(async (url, init) => {
    upstreamUrl = String(url);
    upstreamCookie = init.headers.Cookie;
    return Response.json({
      code: 0,
      req_0: {
        code: 0,
        data: { retCode: 0, result: { dirId: 7, tid: '987654' } },
      },
    });
  }, () => worker.fetch(request('/api/classify/assign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-QQ-Cookie': cookie },
    body: JSON.stringify({
      target: { tid: '987654', dirId: 7, name: 'Target' },
      track: { mid: 'abc123', mediaMid: 'media123', songId: 42, name: 'Song', artists: 'Artist' },
    }),
  }), env));

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, changed: true });
  assert.equal(upstreamCookie, cookie);
  assert.equal(upstreamUrl, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
});

test('stream forwards Range and returns upstream content headers', async () => {
  const cookie = 'uin=123456; qm_keyst=test-key';
  const calls = [];
  const response = await withFetchStub(async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    if (String(url).includes('musicu.fcg')) {
      return Response.json({
        req_0: {
          data: {
            sip: ['https://isure.stream.qqmusic.qq.com/'],
            midurlinfo: [{ filename: 'M500media123.mp3', purl: 'M500media123.mp3?vkey=test' }],
          },
        },
      });
    }
    return new Response('audio-bytes', {
      status: 206,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': '11',
        'Content-Range': 'bytes 0-10/100',
      },
    });
  }, () => worker.fetch(request('/api/stream/abc123?mediaMid=media123', {
    headers: { 'X-QQ-Cookie': cookie, Range: 'bytes=0-10' },
  }), env));

  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-10/100');
  assert.equal(await response.text(), 'audio-bytes');
  assert.equal(calls[1].headers.Range, 'bytes=0-10');
  assert.equal(calls[1].headers.Cookie, cookie);
});

test('stream blocks redirects outside QQ domains', async () => {
  const cookie = 'uin=123456; qm_keyst=test-key';
  const response = await withFetchStub(async (url) => {
    if (String(url).includes('musicu.fcg')) {
      return Response.json({
        req_0: {
          data: {
            sip: ['https://isure.stream.qqmusic.qq.com/'],
            midurlinfo: [{ filename: 'M500media123.mp3', purl: 'M500media123.mp3?vkey=test' }],
          },
        },
      });
    }
    return new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/latest/meta-data/' } });
  }, () => worker.fetch(request('/api/stream/abc123?mediaMid=media123', {
    headers: { 'X-QQ-Cookie': cookie },
  }), env));

  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, 'STREAM_REDIRECT_BLOCKED');
});

test('QQ URL allowlist rejects non-HTTPS and lookalike hosts', () => {
  assert.equal(isAllowedQQUrl('https://u.y.qq.com/cgi-bin/musicu.fcg'), true);
  assert.equal(isAllowedQQUrl('https://isure.stream.qqmusic.qq.com/a.mp3'), true);
  assert.equal(isAllowedQQUrl('http://u.y.qq.com/'), false);
  assert.equal(isAllowedQQUrl('https://qq.com.evil.example/'), false);
  assert.equal(isAllowedQQUrl('https://evilqq.com/'), false);
});

test('frontend keeps cookie and classify state in localStorage only', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /quick-classify\.qqCookie\.v1/);
  assert.match(app, /quick-classify\.classify\.v3/);
  assert.match(app, /X-QQ-Cookie/);
  assert.match(app, /INTERRUPTED/);
  assert.doesNotMatch(app, /\/api\/(cookie|shutdown|classify\/state|classify\/config|classify\/retry)/);
  assert.doesNotMatch(app, /ACCESS_PASSWORD|APP_KV|localStorage\.setItem\(STORE\.qqCookie/);
});

test('login CGI failure returns no cookie', async () => {
  const qrcodeID = 'F'.repeat(91);
  const response = await withFetchStub(async (url, init) => {
    const payload = JSON.parse(init.body);
    if (payload.req_0.method === 'Login') {
      return Response.json({ code: 0, req_0: { code: 104400, data: { code: 104400 } } });
    }
    assert.equal(payload.req_0.module, 'music.UserInfo.userInfoServer');
    return Response.json({ code: 0, req_0: { code: 1000, data: {} } });
  }, () => worker.fetch(loginRequest('/api/login/qr/check', {
    type: 'mobile', qrcodeID, device: TEST_DEVICE, event: 'cookies',
    musicid: '123456789', token: 'temporary-token',
  }), env));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'failed');
  assert.equal('cookie' in body, false);
  assert.match(body.message, /失效|重新确认/);
  assert.match(body.message, /code=104400/);
});

test('QR login only accepts QQ Music and validates session and same origin', async () => {
  for (const type of ['qq', 'wx', 'other']) {
    const badType = await worker.fetch(loginRequest('/api/login/qr/create', { type }), env);
    assert.equal(badType.status, 400);
  }

  const badSession = await worker.fetch(loginRequest('/api/login/qr/check', {
    type: 'mobile', qrcodeID: '../evil', device: TEST_DEVICE,
  }), env);
  assert.equal(badSession.status, 400);
  assert.equal((await badSession.json()).error.code, 'INVALID_LOGIN_SESSION');

  const badGuid = await worker.fetch(loginRequest('/api/login/qr/check', {
    type: 'mobile', qrcodeID: 'A'.repeat(91), device: { ...TEST_DEVICE, guid: 'not-a-guid' },
  }), env);
  assert.equal(badGuid.status, 400);

  const crossOrigin = await worker.fetch(new Request('https://quick.example.test/api/login/qr/create', {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'mobile' }),
  }), env);
  assert.equal(crossOrigin.status, 403);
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

  const account = await withFetchStub(handler, () => worker.fetch(request('/api/account/playlists', {
    headers: { 'X-QQ-Cookie': cookie },
  }), env));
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

  const targets = await withFetchStub(handler, () => worker.fetch(request('/api/classify/targets', {
    headers: { 'X-QQ-Cookie': cookie },
  }), env));
  assert.equal(targets.status, 200);
  assert.deepEqual((await targets.json()).playlists.map((item) => item.tid), ['111111', '222222']);
  assert.ok(modules.includes('music.musicasset.PlaylistFavRead/CgiGetPlaylistFavInfo'));
});

test('liked playlist loads by dirId through CgiGetDiss', async () => {
  const cookie = 'uin=123456; euin=encrypted-test; qm_keyst=test-key';
  const response = await withFetchStub(async (url, init) => {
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
  }, () => worker.fetch(request('/api/playlist?url=dir%3A201', {
    headers: { 'X-QQ-Cookie': cookie },
  }), env));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.id, 'dir:201');
  assert.equal(body.title, '我喜欢');
  assert.equal(body.songs[0].mid, 'songmid12345');
});

test('QQ Music mobile QR create uses Android device session and returns qrcodeID', async () => {
  const qrcodeID = 'A'.repeat(91);
  let createDevice = null;
  const response = await withFetchStub(async (url, init) => {
    if (String(url).includes('api.tencentmusic.com')) {
      return Response.json({ data: JSON.stringify({ data: { q16: 'test-q16', q36: 'test-qimei36' } }) });
    }
    assert.equal(String(url), 'https://u.y.qq.com/cgi-bin/musicu.fcg');
    assert.equal(init.headers['User-Agent'], 'QQMusic 20090008(android 14)');
    const payload = JSON.parse(init.body);
    if (payload.req_0.method === 'GetSession') {
      assert.equal(payload.req_0.module, 'music.getSession.session');
      assert.deepEqual(payload.req_0.param, { uid: '', vkey: 0, caller: 2 });
      assert.equal(payload.comm.ct, '11');
      assert.equal(payload.comm.QIMEI36, 'test-qimei36');
      assert.match(payload.comm.OpenUDID, /^[0-9a-f]{32}$/);
      assert.equal(payload.comm.udid, payload.comm.OpenUDID);
      return Response.json({
        code: 0,
        req_0: { code: 0, data: { session: { uid: 'test-uid', sid: 'test-sid' } } },
      });
    }
    assert.equal(payload.req_0.module, 'music.login.LoginServer');
    assert.equal(payload.req_0.method, 'CreateQRCode');
    assert.deepEqual(payload.req_0.param, { tmeAppID: 'qqmusic', ct: 11, cv: 20090008 });
    assert.equal(payload.comm.ct, '23');
    assert.equal(payload.comm.cv, '0');
    assert.equal(payload.comm.v, '20090008');
    assert.equal(payload.comm.uid, 'test-uid');
    assert.equal(payload.comm.sid, 'test-sid');
    assert.equal(payload.comm.QIMEI36, 'test-qimei36');
    assert.equal('guid' in payload.comm, false);
    assert.equal('platform' in payload.comm, false);
    createDevice = {
      guid: payload.comm.OpenUDID,
      openUdid2: payload.comm.OpenUDID2,
      aid: payload.comm.aid,
    };
    return Response.json({
      code: 0,
      req_0: {
        code: 0,
        data: {
          qrcode: 'data:image/png;base64,iVBORw0KGgo=',
          qrcodeID,
          expiresIn: 300,
        },
      },
    });
  }, () => worker.fetch(loginRequest('/api/login/qr/create', { type: 'mobile' }), env));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.type, 'mobile');
  assert.equal(body.qrcodeID, qrcodeID);
  assert.equal(body.expiresIn, 300);
  assert.equal(body.device.guid, createDevice.guid);
  assert.equal(body.device.openUdid2, createDevice.openUdid2);
  assert.equal(body.device.aid, createDevice.aid);
  assert.equal(body.device.qimei36, 'test-qimei36');
  assert.equal(body.device.uid, 'test-uid');
  assert.equal(body.device.sid, 'test-sid');
  assert.match(body.qrimg, /^data:image\/png;base64,/);
});

test('QQ Music mobile cookies event exchanges the one-time token and verifies', async () => {
  const qrcodeID = 'B'.repeat(91);
  const response = await withFetchStub(async (url, init) => {
    assert.equal(String(url), 'https://u.y.qq.com/cgi-bin/musicu.fcg');
    const payload = JSON.parse(init.body);
    if (payload.req_0.method === 'Login') {
      assert.deepEqual(payload.req_0.param, {
        musicid: 123456789,
        qrCodeID: qrcodeID,
        token: 'temporary-token',
      });
      assert.equal(payload.comm.ct, '11');
      assert.equal(payload.comm.cv, '20090008');
      assert.equal(payload.comm.tmeLoginType, '6');
      assert.equal(payload.comm.OpenUDID, TEST_DEVICE.guid);
      assert.equal(payload.comm.udid, TEST_DEVICE.guid);
      assert.equal(payload.comm.OpenUDID2, TEST_DEVICE.openUdid2);
      assert.equal(payload.comm.aid, TEST_DEVICE.aid);
      assert.equal(payload.comm.QIMEI36, TEST_DEVICE.qimei36);
      assert.equal(payload.comm.uid, TEST_DEVICE.uid);
      assert.equal(payload.comm.sid, TEST_DEVICE.sid);
      assert.equal('qq' in payload.comm, false);
      assert.equal('authst' in payload.comm, false);
      assert.equal('guid' in payload.comm, false);
      assert.equal(init.headers.Cookie, undefined);
      assert.equal(init.headers['User-Agent'], 'QQMusic 20090008(android 14)');
      return Response.json({
        code: 0,
        req_0: {
          code: 0,
          data: {
            code: 0,
            credential: {
              musickey: 'Q_M_test-musickey',
              loginType: 6,
              keyExpiresIn: 3600,
            },
          },
        },
      });
    }
    assert.equal(payload.req_0.module, 'music.UserInfo.userInfoServer');
    assert.match(init.headers.Cookie, /qm_keyst=Q_M_test-musickey/);
    assert.match(init.headers.Cookie, /euin=encrypted-mobile/);
    return Response.json({ code: 0, req_0: { code: 0, data: { uin: '123456789' } } });
  }, () => worker.fetch(loginRequest('/api/login/qr/check', {
    type: 'mobile',
    qrcodeID,
    device: TEST_DEVICE,
    event: 'cookies',
    musicid: '123456789',
    token: 'temporary-token',
    pushed: { euin: 'encrypted-mobile', ignored: 'nope' },
  }), env));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'success');
  assert.match(body.cookie, /uin=123456789/);
  assert.match(body.cookie, /qm_keyst=Q_M_test-musickey/);
  assert.match(body.cookie, /euin=encrypted-mobile/);
  assert.match(body.cookie, /tmeLoginType=6/);
  assert.doesNotMatch(body.cookie, /temporary-token|ignored=/);
});

test('QQ Music pushed key is saved only after verification if exchange returns no credential', async () => {
  const qrcodeID = 'E'.repeat(91);
  const response = await withFetchStub(async (url, init) => {
    const payload = JSON.parse(init.body);
    if (payload.req_0.method === 'Login') {
      return Response.json({ code: 0, req_0: { code: 12345, data: { code: 12345 } } });
    }
    assert.equal(payload.req_0.module, 'music.UserInfo.userInfoServer');
    assert.match(init.headers.Cookie, /qm_keyst=pushed-usable-key/);
    return Response.json({ code: 0, req_0: { code: 0, data: { uin: '123456789' } } });
  }, () => worker.fetch(loginRequest('/api/login/qr/check', {
    type: 'mobile', qrcodeID, device: TEST_DEVICE, event: 'cookies',
    musicid: '123456789', token: 'pushed-usable-key',
    pushed: { euin: 'encrypted-mobile' },
  }), env));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'success');
  assert.match(body.cookie, /uin=123456789/);
  assert.match(body.cookie, /qm_keyst=pushed-usable-key/);
  assert.match(body.cookie, /euin=encrypted-mobile/);
});

test('QQ Music same-device link uses ui/openUrl intent for com.tencent.qqmusic', () => {
  const qrcodeID = 'C'.repeat(91);
  const confirm = buildQqMusicConfirmUrl(qrcodeID);
  assert.equal(confirm, `https://y.qq.com/m/client/qr_code_login/authorize.html?qrcode_id=${qrcodeID}`);
  assert.equal(normalizeQqMusicConfirmUrl(confirm, qrcodeID), confirm);
  assert.equal(normalizeQqMusicConfirmUrl(confirm, 'D'.repeat(91)), '');
  assert.equal(normalizeQqMusicConfirmUrl(`https://y.qq.com.evil.example/m/client/qr_code_login/authorize.html?qrcode_id=${qrcodeID}`), '');

  const openUrl = buildQqMusicOpenUrl(confirm, qrcodeID, 'https://quick.example.test/');
  const parsedOpen = new URL(openUrl);
  assert.equal(parsedOpen.protocol, 'qqmusic:');
  assert.equal(parsedOpen.hostname, 'qq.com');
  assert.equal(parsedOpen.pathname, '/ui/openUrl');
  assert.deepEqual(JSON.parse(parsedOpen.searchParams.get('p')), {
    url: confirm,
    _from_outside: '1',
  });
  assert.equal(parsedOpen.searchParams.get('source'), 'https://quick.example.test/');

  const intent = buildAndroidIntentUrl(confirm, qrcodeID, 'https://quick.example.test/');
  assert.match(intent, /^intent:\/\/qq\.com\/ui\/openUrl\?p=/);
  assert.match(intent, /scheme=qqmusic;/);
  assert.match(intent, /package=com\.tencent\.qqmusic;/);
  assert.ok(intent.includes(`S.browser_fallback_url=${encodeURIComponent(confirm)}`));
});

test('mobile MQTT decoder and cookies payload parser keep only needed fields', () => {
  const payload = new TextEncoder().encode(JSON.stringify({
    cookies: {
      qqmusic_uin: { value: '123456789' },
      qqmusic_key: { value: 'temporary-token' },
      euin: { value: 'encrypted-mobile' },
      unrelated: { value: 'drop-me' },
    },
  }));
  assert.deepEqual(parseMobileCookiesPayload(payload), {
    musicid: '123456789',
    token: 'temporary-token',
    pushed: { euin: 'encrypted-mobile' },
    musicidCandidates: [{ field: 'cookies.qqmusic_uin', value: '123456789', length: 9 }],
    cookieFields: ['qqmusic_uin', 'qqmusic_key', 'euin', 'unrelated'],
    topFields: ['cookies'],
  });
  const encryptedFirst = new TextEncoder().encode(JSON.stringify({
    cookies: {
      qqmusic_uin: { value: '1234567890123456789' },
      uin: { value: '987654321' },
      qqmusic_key: { value: 'temporary-token' },
    },
  }));
  assert.equal(parseMobileCookiesPayload(encryptedFirst).musicid, '987654321');

  const topic = new TextEncoder().encode('management.qrcode_login/test');
  const typeKey = new TextEncoder().encode('type');
  const typeValue = new TextEncoder().encode('scanned');
  const properties = [
    0x26,
    0, typeKey.length, ...typeKey,
    0, typeValue.length, ...typeValue,
  ];
  const body = [
    0, topic.length, ...topic,
    properties.length, ...properties,
    ...new TextEncoder().encode('{}'),
  ];
  const packet = Uint8Array.from([0x30, body.length, ...body]);
  const decoded = decodeMobileMqttPackets(packet);
  assert.equal(decoded.packets.length, 1);
  assert.equal(decoded.packets[0].type, 'publish');
  assert.equal(decoded.packets[0].userProperties.type, 'scanned');
  assert.equal(decoded.rest.length, 0);
});
