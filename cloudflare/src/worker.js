import {
  HttpError,
  addSongToQQPlaylist,
  cleanText,
  fetchAudio,
  fetchAccountPlaylists,
  fetchOwnedPlaylists,
  fetchPlaylist,
  getPlayback,
  normalizeCookie,
  requireCookie,
} from './qq.js';
import { checkQrLogin, createQrLogin } from './login.js';

const MAX_JSON_BYTES = 32768;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Cache-Control': 'no-store',
};

// Best-effort, per-isolate abuse brake only. It stores no QQ data and is not a
// substitute for a Cloudflare WAF / rate-limiting rule.
const rateBuckets = new Map();

function jsonResponse(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function errorResponse(err) {
  if (err instanceof HttpError) {
    return jsonResponse(err.status, { error: { code: err.code, message: err.message } });
  }
  console.error('[worker] unexpected error', err?.name || 'Error');
  return jsonResponse(500, { error: { code: 'INTERNAL', message: '线上服务出现异常，请稍后重试。' } });
}

function assertSameOrigin(request, { mutation = false } = {}) {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite === 'cross-site') {
    throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本站页面的请求。');
  }
  if (origin) {
    let originUrl;
    try { originUrl = new URL(origin); } catch { throw new HttpError(403, 'BAD_ORIGIN', '请求来源不正确。'); }
    if (originUrl.origin !== url.origin) throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本站页面的请求。');
    return;
  }
  if (mutation && fetchSite !== 'same-origin' && fetchSite !== 'same-site') {
    throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本站页面的请求。');
  }
}

function assertRateLimit(request, bucket, limit) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  let entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + 60_000 };
    rateBuckets.set(key, entry);
  }
  entry.count += 1;
  if (rateBuckets.size > 5000) {
    for (const [candidate, value] of rateBuckets) {
      if (value.resetAt <= now) rateBuckets.delete(candidate);
      if (rateBuckets.size <= 4000) break;
    }
  }
  if (entry.count > limit) throw new HttpError(429, 'RATE_LIMITED', '请求太频繁，请稍后再试。');
}

function cookieFromRequest(request) {
  return normalizeCookie(request.headers.get('X-QQ-Cookie') || '');
}

async function readJsonBody(request) {
  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new HttpError(415, 'BAD_CONTENT_TYPE', '请求内容必须是 JSON。');
  }
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_JSON_BYTES) throw new HttpError(413, 'TOO_LARGE', '请求内容过大。');
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON_BYTES) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, 'TOO_LARGE', '请求内容过大。');
    }
    chunks.push(value);
  }
  if (!size) return {};
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return parsed;
  } catch {
    throw new HttpError(400, 'BAD_JSON', '请求内容不是合法的 JSON。');
  }
}

function validateTrackInput(mid, mediaMidRaw) {
  const cleanMid = cleanText(mid, 64);
  const mediaMid = cleanText(mediaMidRaw || cleanMid, 64);
  if (!/^[A-Za-z0-9_-]+$/.test(cleanMid) || !/^[A-Za-z0-9_-]+$/.test(mediaMid)) {
    throw new HttpError(400, 'INVALID_TRACK', '歌曲标识不正确，请重新读取歌单。');
  }
  return { mid: cleanMid, mediaMid };
}

function validateAssignBody(body) {
  const targetInput = body?.target;
  const trackInput = body?.track;
  if (!targetInput || typeof targetInput !== 'object' || !trackInput || typeof trackInput !== 'object') {
    throw new HttpError(400, 'INVALID_ASSIGN', '分类请求格式不正确。');
  }
  const target = {
    tid: cleanText(targetInput.tid, 30),
    dirId: Number(targetInput.dirId),
    name: cleanText(targetInput.name, 200),
  };
  const track = {
    ...validateTrackInput(trackInput.mid, trackInput.mediaMid),
    songId: Number(trackInput.songId),
    name: cleanText(trackInput.name, 300),
    artists: cleanText(trackInput.artists, 300),
  };
  if (!/^\d+$/.test(target.tid) || !Number.isInteger(target.dirId) || target.dirId <= 0 || target.dirId >= 200 || !target.name) {
    throw new HttpError(400, 'INVALID_TARGET', '目标歌单不正确，请重新打开设置保存。');
  }
  if (!Number.isSafeInteger(track.songId) || track.songId <= 0 || !track.name) {
    throw new HttpError(422, 'SONG_ID_MISSING', 'QQ 音乐没有提供这首歌的数字歌曲 ID，无法写入歌单。');
  }
  return { target, track };
}

async function handleApi(request, env, url) {
  const { pathname } = url;
  const method = request.method;

  if (pathname === '/api/health' && method === 'GET') {
    assertSameOrigin(request);
    return jsonResponse(200, { ok: true, service: 'quick-classify-cloudflare', stateless: true });
  }

  if (pathname === '/api/login/qr/create' && method === 'POST') {
    assertSameOrigin(request, { mutation: true });
    assertRateLimit(request, 'login-create', 12);
    return jsonResponse(200, await createQrLogin(await readJsonBody(request)));
  }

  if (pathname === '/api/login/qr/check' && method === 'POST') {
    assertSameOrigin(request, { mutation: true });
    assertRateLimit(request, 'login-check', 90);
    return jsonResponse(200, await checkQrLogin(await readJsonBody(request)));
  }


  assertRateLimit(request, pathname.startsWith('/api/stream/') ? 'stream' : 'api', pathname.startsWith('/api/stream/') ? 180 : 240);
  const cookie = cookieFromRequest(request);

  if (pathname === '/api/playlist' && method === 'GET') {
    assertSameOrigin(request);
    const data = await fetchPlaylist(cookie, url.searchParams.get('url'));
    return jsonResponse(200, data);
  }

  if (pathname === '/api/account/playlists' && method === 'GET') {
    assertSameOrigin(request);
    requireCookie(cookie);
    return jsonResponse(200, await fetchAccountPlaylists(cookie));
  }

  if (pathname === '/api/classify/targets' && method === 'GET') {
    assertSameOrigin(request);
    requireCookie(cookie);
    const playlists = await fetchOwnedPlaylists(cookie);
    return jsonResponse(200, { playlists });
  }

  if (pathname === '/api/classify/assign' && method === 'POST') {
    assertSameOrigin(request, { mutation: true });
    assertRateLimit(request, 'assign', 90);
    requireCookie(cookie);
    const { target, track } = validateAssignBody(await readJsonBody(request));
    const result = await addSongToQQPlaylist(cookie, target, track.songId);
    return jsonResponse(200, { ok: true, changed: result.changed });
  }

  const playbackMatch = pathname.match(/^\/api\/playback\/([A-Za-z0-9_-]+)$/);
  if (playbackMatch && method === 'GET') {
    assertSameOrigin(request);
    const track = validateTrackInput(playbackMatch[1], url.searchParams.get('mediaMid'));
    const info = await getPlayback(cookie, track);
    return jsonResponse(200, { mid: info.mid, quality: info.quality, expiresAt: info.expiresAt });
  }

  const streamMatch = pathname.match(/^\/api\/stream\/([A-Za-z0-9_-]+)$/);
  if (streamMatch && (method === 'GET' || method === 'HEAD')) {
    assertSameOrigin(request);
    const track = validateTrackInput(streamMatch[1], url.searchParams.get('mediaMid'));
    if (method === 'HEAD') {
      await getPlayback(cookie, track);
      return new Response(null, {
        status: 200,
        headers: { ...SECURITY_HEADERS, 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes' },
      });
    }
    const rangeHeader = request.headers.get('Range') || '';
    const range = /^bytes=\d*-\d*$/.test(rangeHeader) ? rangeHeader : undefined;
    const upstream = await fetchAudio(cookie, track, range);
    const headers = new Headers(SECURITY_HEADERS);
    headers.set('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg');
    headers.set('Accept-Ranges', 'bytes');
    for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  throw new HttpError(404, 'NOT_FOUND', '接口不存在。');
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname === '/robots.txt' && (request.method === 'GET' || request.method === 'HEAD')) {
        return new Response('User-agent: *\nDisallow: /\n', {
          status: 200,
          headers: {
            ...SECURITY_HEADERS,
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=86400',
          },
        });
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env, url);
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。');
      }
      return await env.ASSETS.fetch(request);
    } catch (err) {
      return errorResponse(err);
    }
  },
};
