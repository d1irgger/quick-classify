import { createServer as createHttpServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  HttpError,
  addSongToQQPlaylist,
  cleanText,
  fetchAccountPlaylists,
  fetchAudio,
  fetchOwnedPlaylists,
  fetchPlaylist,
  getPlayback,
  normalizeCookie,
  requireCookie,
} from './qq.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = resolve(ROOT, 'public');
const HOST = '127.0.0.1';
const DEFAULT_PORT = 3218;
const MAX_JSON_BYTES = 32768;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.qq.com https://*.qqmusic.qq.com; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, err) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: { code: err.code, message: err.message } });
    return;
  }
  console.error('[quick-classify] unexpected error', err?.name || 'Error');
  sendJson(res, 500, { error: { code: 'INTERNAL', message: '本地服务出现异常，请稍后重试。' } });
}

function assertLocalHost(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host)) {
    throw new HttpError(403, 'BAD_HOST', '本地服务只接受 127.0.0.1 或 localhost 访问。');
  }
}

function assertSameOrigin(req, { mutation = false } = {}) {
  assertLocalHost(req);
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite === 'cross-site') {
    throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
  }
  const origin = req.headers.origin;
  if (origin) {
    let originUrl;
    try { originUrl = new URL(origin); } catch { throw new HttpError(403, 'BAD_ORIGIN', '请求来源不正确。'); }
    const host = String(req.headers.host || '').toLowerCase();
    if (originUrl.protocol !== 'http:' || originUrl.host.toLowerCase() !== host) {
      throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
    }
    return;
  }
  if (mutation && fetchSite !== 'same-origin' && fetchSite !== 'same-site') {
    throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
  }
}

function cookieFromRequest(req) {
  const value = req.headers['x-qq-cookie'];
  return normalizeCookie(Array.isArray(value) ? value.join('; ') : value || '');
}

async function readJsonBody(req) {
  const contentType = String(req.headers['content-type'] || '');
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new HttpError(415, 'BAD_CONTENT_TYPE', '请求内容必须是 JSON。');
  }
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_JSON_BYTES) throw new HttpError(413, 'TOO_LARGE', '请求内容过大。');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) throw new HttpError(413, 'TOO_LARGE', '请求内容过大。');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  if (pathname === '/api/health' && method === 'GET') {
    assertSameOrigin(req);
    sendJson(res, 200, { ok: true, service: 'quick-classify-local', localOnly: true });
    return;
  }

  const cookie = cookieFromRequest(req);

  if (pathname === '/api/playlist' && method === 'GET') {
    assertSameOrigin(req);
    sendJson(res, 200, await fetchPlaylist(cookie, url.searchParams.get('url')));
    return;
  }

  if (pathname === '/api/account/playlists' && method === 'GET') {
    assertSameOrigin(req);
    requireCookie(cookie);
    sendJson(res, 200, await fetchAccountPlaylists(cookie));
    return;
  }

  if (pathname === '/api/classify/targets' && method === 'GET') {
    assertSameOrigin(req);
    requireCookie(cookie);
    sendJson(res, 200, { playlists: await fetchOwnedPlaylists(cookie) });
    return;
  }

  if (pathname === '/api/classify/assign' && method === 'POST') {
    assertSameOrigin(req, { mutation: true });
    requireCookie(cookie);
    const { target, track } = validateAssignBody(await readJsonBody(req));
    const result = await addSongToQQPlaylist(cookie, target, track.songId);
    sendJson(res, 200, { ok: true, changed: result.changed });
    return;
  }

  const playbackMatch = pathname.match(/^\/api\/playback\/([A-Za-z0-9_-]+)$/);
  if (playbackMatch && method === 'GET') {
    assertSameOrigin(req);
    const track = validateTrackInput(playbackMatch[1], url.searchParams.get('mediaMid'));
    const info = await getPlayback(cookie, track);
    sendJson(res, 200, { mid: info.mid, quality: info.quality, expiresAt: info.expiresAt });
    return;
  }

  const streamMatch = pathname.match(/^\/api\/stream\/([A-Za-z0-9_-]+)$/);
  if (streamMatch && (method === 'GET' || method === 'HEAD')) {
    assertSameOrigin(req);
    const track = validateTrackInput(streamMatch[1], url.searchParams.get('mediaMid'));
    if (method === 'HEAD') {
      await getPlayback(cookie, track);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }
    const rangeHeader = String(req.headers.range || '');
    const range = /^bytes=\d*-\d*$/.test(rangeHeader) ? rangeHeader : undefined;
    const upstream = await fetchAudio(cookie, track, range);
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
      const value = upstream.headers.get(name);
      if (value) headers[name] = value;
    }
    res.writeHead(upstream.status, headers);
    if (!upstream.body) {
      res.end();
      return;
    }
    const stream = Readable.fromWeb(upstream.body);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
    return;
  }

  throw new HttpError(404, 'NOT_FOUND', '接口不存在。');
}

async function serveStatic(req, res, url) {
  assertLocalHost(req);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。');
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, 'BAD_PATH', '路径不正确。');
  }
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/robots.txt') {
    const body = 'User-agent: *\nDisallow: /\n';
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  const relative = normalize(pathname).replace(/^([/\\])+/, '');
  const filePath = resolve(join(PUBLIC_DIR, relative));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${sep}`)) {
    throw new HttpError(403, 'BAD_PATH', '路径不正确。');
  }
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '文件不存在。');
  }
  if (!info.isFile()) throw new HttpError(404, 'NOT_FOUND', '文件不存在。');
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
}

export function createServer() {
  return createHttpServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${DEFAULT_PORT}`}`);
      if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else await serveStatic(req, res, url);
    } catch (err) {
      sendError(res, err);
    }
  });
}

function openBrowser(url) {
  const platform = process.platform;
  const command = platform === 'win32' ? 'cmd' : platform === 'darwin' ? 'open' : 'xdg-open';
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } catch {
    // The URL is printed below; opening a browser is best-effort.
  }
}

function configuredPort() {
  const raw = process.env.PORT;
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`PORT 不正确：${raw}。请使用 1–65535 的端口号。`);
    process.exitCode = 1;
    return null;
  }
  return port;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = configuredPort();
  if (port !== null) {
    const server = createServer();
    server.on('error', (err) => {
      if (err?.code === 'EADDRINUSE') {
        console.error(`端口 ${port} 已被占用。快听分类可能已经在运行，请打开 http://${HOST}:${port}；或换一个端口：PORT=3219 npm start`);
      } else {
        console.error(`本地服务启动失败：${err?.message || err}`);
      }
      process.exitCode = 1;
    });
    server.listen(port, HOST, () => {
      const url = `http://${HOST}:${port}`;
      console.log(`快听分类本地版已启动：${url}`);
      console.log('服务只监听本机地址；Cookie 只在请求期间临时转发，不保存。按 Ctrl+C 停止。');
      if (process.argv.includes('--open')) openBrowser(url);
    });
  }
}
