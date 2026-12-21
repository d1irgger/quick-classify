import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 3218;
const ADDRESS = `http://${HOST}:${PORT}`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const QQ_HEADERS = { 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' };
const PLAYLIST_TTL_MS = 10 * 60 * 1000;
const VKEY_TTL_MS = 5 * 60 * 1000;
const DATA_DIR = process.env.QMS_DATA_DIR ? path.resolve(process.env.QMS_DATA_DIR) : path.join(ROOT, 'data');
const CLASSIFY_STATE_FILE = path.join(DATA_DIR, 'quick-classify.json');
const MAX_CLASSIFY_TARGETS = 6;
const DEFAULT_CLASSIFY_HOTKEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'];
const MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

let cookie = '';
let cookieVersion = 0;
const playlistCache = new Map();
let tracksByMid = new Map();
const vkeyCache = new Map();
const pendingVkeys = new Map();

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' https://*.qq.com data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

function sendJson(res, status, data) {
  if (res.headersSent) return;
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
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: { code: err.code, message: err.message } });
    return;
  }
  console.error('[server] unexpected error:', err?.message || err);
  sendJson(res, 500, { error: { code: 'INTERNAL', message: '本机服务出现异常，请稍后重试。' } });
}

function normalizeCookie(raw) {
  if (typeof raw !== 'string') throw new HttpError(400, 'BAD_COOKIE', 'Cookie 格式不正确。');
  let value = raw.trim().replace(/^cookie:\s*/i, '').replace(/[\r\n]+/g, '; ').replace(/\s*;\s*/g, '; ').trim();
  if (!value) throw new HttpError(400, 'BAD_COOKIE', 'Cookie 不能为空。');
  if (value.length > 16384) throw new HttpError(400, 'BAD_COOKIE', 'Cookie 太长了，请确认只粘贴了 QQ 音乐请求的 Cookie。');
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new HttpError(400, 'BAD_COOKIE', 'Cookie 含有不可见控制字符，请重新复制。');
  return value;
}

function cookieUin() {
  const auth = cookieAuth();
  return auth.uin || '0';
}

function resetSessionCaches() {
  playlistCache.clear();
  vkeyCache.clear();
  pendingVkeys.clear();
}

/* ------------------------- QQ Music playlist classification ------------------------- */

function parseCookieMap() {
  const map = new Map();
  for (const part of cookie.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    map.set(part.slice(0, index).trim().toLowerCase(), part.slice(index + 1).trim().replace(/^"|"$/g, ''));
  }
  return map;
}

function webGtk(key) {
  let hash = 5381;
  for (const char of key) hash += (hash << 5) + char.charCodeAt(0);
  return hash & 0x7fffffff;
}

function cookieAuth() {
  const map = parseCookieMap();
  // QQ accounts use uin / qqmusic_uin / p_uin; WeChat web sessions identify the same music account with the 19-digit wxuin.
  const rawUin = map.get('uin') || map.get('qqmusic_uin') || map.get('p_uin') || map.get('wxuin') || '';
  const uinMatch = rawUin.replace(/^o/i, '').match(/\d+/);
  let key = map.get('qm_keyst') || map.get('qqmusic_key') || map.get('musickey') || map.get('music_key') || '';
  if (/%[0-9a-f]{2}/i.test(key)) {
    try {
      key = decodeURIComponent(key);
    } catch {}
  }
  const euin = cleanText(map.get('euin') || map.get('encryptuin') || map.get('encrypt_uin') || '', 200);
  return { uin: uinMatch ? uinMatch[0] : '', euin, key, gtk: key ? webGtk(key) : 5381 };
}

async function musicuAuthed(module, method, param) {
  if (!cookie) throw new HttpError(401, 'COOKIE_REQUIRED', '请先在页面右上角填入已登录的 QQ 音乐 Cookie。');
  const auth = cookieAuth();
  if (!auth.uin || !auth.key) {
    throw new HttpError(401, 'COOKIE_INCOMPLETE', 'Cookie 中缺少账号标识或登录密钥。需要 uin / qqmusic_uin / wxuin 之一，以及 qm_keyst / qqmusic_key 之一；请在已登录的 QQ 音乐网页重新复制完整 Cookie（QQ 或微信登录均可）。');
  }
  const payload = {
    comm: {
      ct: 24, cv: 4747474, platform: 'yqq.json', format: 'json',
      inCharset: 'utf-8', outCharset: 'utf-8', notice: 0, needNewCode: 1,
      uin: auth.uin, g_tk: auth.gtk, g_tk_new_20200303: auth.gtk,
    },
    req_0: { module, method, param },
  };
  const upstream = await qqFetch(MUSICU_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(payload),
    timeoutMs: 20000,
  });
  if (!upstream.ok) throw new HttpError(502, 'QQ_MUSICU_HTTP', `QQ 音乐接口返回异常（HTTP ${upstream.status}）。`);
  let body;
  try {
    body = await upstream.json();
  } catch {
    throw new HttpError(502, 'QQ_MUSICU_BAD_RESPONSE', 'QQ 音乐返回的数据无法解析，请稍后重试。');
  }
  return {
    topCode: Number(body?.code ?? -1),
    reqCode: Number(body?.req_0?.code ?? -1),
    data: body?.req_0?.data ?? null,
  };
}

function normalizeOwnedPlaylists(rawList, ownUin) {
  const result = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    if (item.uin !== undefined && String(item.uin) !== String(ownUin)) continue;
    const tid = cleanText(item.tid ?? item.disstid ?? '', 30);
    const dirId = Number(item.dirId ?? item.dirid ?? 0);
    const dirType = Number(item.dirType ?? item.dirtype ?? 0);
    const name = cleanText(item.dirName ?? item.dirname ?? item.name ?? '', 200);
    if (!/^\d+$/.test(tid) || !Number.isInteger(dirId) || dirId <= 0 || dirId >= 200 || dirType !== 0 || !name) continue;
    const countRaw = item.songNum ?? item.songnum ?? item.songCount ?? item.song_count ?? item.totalSongNum ?? item.total_song_num;
    const songCount = countRaw !== undefined && countRaw !== null && Number.isFinite(Number(countRaw)) ? Math.max(0, Number(countRaw)) : null;
    result.push({ tid, dirId, name, songCount });
  }
  return result.filter((item, index, list) => list.findIndex((other) => other.tid === item.tid) === index);
}

async function verifyQQLogin() {
  const auth = cookieAuth();
  if (!cookie) throw new HttpError(401, 'COOKIE_REQUIRED', '请先填入已登录的 QQ 音乐 Cookie，再读取或写入账号里的歌单。');
  if (!auth.uin || !auth.key) {
    throw new HttpError(401, 'COOKIE_INCOMPLETE', 'Cookie 中缺少账号标识或登录密钥。需要 uin / qqmusic_uin / wxuin 之一，以及 qm_keyst / qqmusic_key 之一；请在已登录的 QQ 音乐网页重新复制完整 Cookie（QQ 或微信登录均可）。');
  }
  // GetPlaylistByUin can return another account's public lists even with a forged cookie, so require a protected endpoint first.
  const login = await musicuAuthed('music.UserInfo.userInfoServer', 'GetLoginUserInfo', {});
  if (login.topCode !== 0 || login.reqCode !== 0 || !login.data || typeof login.data !== 'object') {
    const code = login.reqCode !== 0 ? login.reqCode : login.topCode;
    throw new HttpError(401, 'QQ_LOGIN_INVALID', `QQ 音乐登录校验未通过（code=${code}）。请确认粘贴的是已登录账号的完整 Cookie（需包含 uin、qm_keyst 等字段），且没有过期。`);
  }
  return { ...auth, euin: auth.euin || findEncryptUin(login.data) };
}

async function fetchOwnedPlaylists() {
  const auth = await verifyQQLogin();
  const response = await musicuAuthed('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', { uin: auth.uin });
  if (response.topCode !== 0 || response.reqCode !== 0) {
    const code = response.reqCode !== 0 ? response.reqCode : response.topCode;
    throw new HttpError(401, 'QQ_AUTH_FAILED', `无法读取你的 QQ 音乐歌单（code=${code}）。请确认 Cookie 已登录且未过期后重试。`);
  }
  if (!Array.isArray(response.data?.v_playlist)) {
    throw new HttpError(502, 'PLAYLIST_LIST_INVALID', 'QQ 音乐返回的歌单列表格式异常，请稍后重试。');
  }
  return normalizeOwnedPlaylists(response.data.v_playlist, auth.uin);
}


function playlistField(item, names) {
  for (const name of names) {
    if (item?.[name] !== undefined && item?.[name] !== null && item?.[name] !== '') return item[name];
  }
  return undefined;
}

function playlistSummary(item) {
  if (!item || typeof item !== 'object' || item.invalid === true || Number(item.invalid) === 1) return null;
  const tid = cleanText(playlistField(item, ['tid', 'id', 'dissid', 'disstid']) ?? '', 30);
  const dirId = Number(playlistField(item, ['dirId', 'dirid']) ?? 0);
  const dirType = Number(playlistField(item, ['dirType', 'dirtype']) ?? 0);
  const name = cleanText(playlistField(item, ['dirName', 'dirname', 'title', 'dissname', 'name']) ?? '', 200);
  const countRaw = playlistField(item, ['songNum', 'songnum', 'songCount', 'song_count', 'song_cnt', 'totalSongNum', 'total_song_num']);
  const songCount = countRaw !== undefined && Number.isFinite(Number(countRaw)) ? Math.max(0, Number(countRaw)) : null;
  return { tid, dirId, dirType, name, songCount };
}

function normalizeAccountPlaylists(createdRaw, favoriteRaw, ownUin) {
  const result = [];
  const seen = new Set();
  const push = (item) => {
    if (!item?.value || seen.has(item.value)) return;
    seen.add(item.value);
    result.push(item);
  };

  for (const item of createdRaw) {
    if (!item || typeof item !== 'object') continue;
    if (item.uin !== undefined && String(item.uin) !== String(ownUin)) continue;
    const summary = playlistSummary(item);
    if (!summary || !Number.isInteger(summary.dirId) || summary.dirId <= 0) continue;
    if (summary.dirId === 201) {
      push({
        value: 'dir:201', tid: /^\d+$/.test(summary.tid) && summary.tid !== '0' ? summary.tid : '',
        dirId: 201, name: summary.name || '我喜欢', songCount: summary.songCount, source: 'liked',
      });
      continue;
    }
    if (!summary.name) continue;
    const hasTid = /^\d+$/.test(summary.tid) && summary.tid !== '0';
    const preferDirectory = summary.dirId >= 200 || summary.dirType !== 0;
    push({
      value: hasTid && !preferDirectory ? summary.tid : `dir:${summary.dirId}`,
      tid: hasTid ? summary.tid : '', dirId: summary.dirId,
      name: summary.name, songCount: summary.songCount, source: 'created',
    });
  }

  if (!result.some((item) => item.dirId === 201)) {
    result.unshift({ value: 'dir:201', tid: '', dirId: 201, name: '我喜欢', songCount: null, source: 'liked' });
  } else {
    result.sort((a, b) => Number(b.source === 'liked') - Number(a.source === 'liked'));
  }

  for (const item of favoriteRaw) {
    const summary = playlistSummary(item);
    if (!summary?.name || !/^\d+$/.test(summary.tid) || summary.tid === '0') continue;
    if (result.some((existing) => existing.tid && existing.tid === summary.tid)) continue;
    push({
      value: summary.tid, tid: summary.tid,
      dirId: Number.isInteger(summary.dirId) && summary.dirId > 0 ? summary.dirId : 0,
      name: summary.name, songCount: summary.songCount, source: 'favorite',
    });
  }
  return result;
}

function findEncryptUin(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 4) return '';
  for (const key of ['encryptUin', 'encrypt_uin', 'euin']) {
    const text = cleanText(value[key] ?? '', 200);
    if (text) return text;
  }
  for (const child of Object.values(value)) {
    const found = findEncryptUin(child, depth + 1);
    if (found) return found;
  }
  return '';
}

async function fetchAccountPlaylists() {
  const auth = await verifyQQLogin();
  const createdResponse = await musicuAuthed('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', {
    uin: auth.uin, offset: 0, size: 200,
  });
  if (createdResponse.topCode !== 0 || createdResponse.reqCode !== 0) {
    const code = createdResponse.reqCode !== 0 ? createdResponse.reqCode : createdResponse.topCode;
    throw new HttpError(401, 'QQ_AUTH_FAILED', `无法读取你的 QQ 音乐歌单（code=${code}）。请确认 Cookie 已登录且未过期后重试。`);
  }
  if (!Array.isArray(createdResponse.data?.v_playlist)) {
    throw new HttpError(502, 'PLAYLIST_LIST_INVALID', 'QQ 音乐返回的歌单列表格式异常，请稍后重试。');
  }

  let favoriteRaw = [];
  let favoritesAvailable = Boolean(auth.euin);
  if (auth.euin) {
    try {
      const pageSize = 100;
      for (let offset = 0; offset < 500; offset += pageSize) {
        const response = await musicuAuthed('music.musicasset.PlaylistFavRead', 'CgiGetPlaylistFavInfo', {
          uin: auth.euin, offset, size: pageSize,
        });
        if (response.topCode !== 0 || response.reqCode !== 0 || !Array.isArray(response.data?.v_list)) {
          throw new Error('favorite playlists unavailable');
        }
        favoriteRaw.push(...response.data.v_list);
        if (!Number(response.data.hasmore) || response.data.v_list.length < pageSize) break;
      }
    } catch {
      favoriteRaw = [];
      favoritesAvailable = false;
    }
  }

  return {
    playlists: normalizeAccountPlaylists(createdResponse.data.v_playlist, favoriteRaw, auth.uin),
    favoritesAvailable,
  };
}

function hotkeyLabel(code) {
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  return '';
}

function normalizeHotkey(raw) {
  if (typeof raw !== 'string') return '';
  let code = raw.trim();
  if (/^Numpad[0-9]$/.test(code)) code = `Digit${code.slice(-1)}`;
  if (!/^(Digit[0-9]|Key[A-Z])$/.test(code) || code === 'KeyM') return '';
  return code;
}

function makeTargetId() {
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeStoredTarget(value, id, rawHotkey) {
  if (!value || typeof value !== 'object') return null;
  const tid = cleanText(value.tid, 30);
  const dirId = Number(value.dirId);
  const name = cleanText(value.name, 200);
  const hotkey = normalizeHotkey(rawHotkey);
  if (!id || !hotkey || !/^\d+$/.test(tid) || !Number.isInteger(dirId) || dirId <= 0 || dirId >= 200 || !name) return null;
  const rawCount = value.songCount;
  return {
    id, tid, dirId, name, hotkey,
    songCount: rawCount !== null && rawCount !== undefined && Number.isFinite(Number(rawCount)) ? Math.max(0, Number(rawCount)) : null,
  };
}

function emptyClassifyState() {
  return { version: 3, targets: [], assignments: [] };
}

function loadClassifyState() {
  const state = emptyClassifyState();
  try {
    if (!fs.existsSync(CLASSIFY_STATE_FILE)) return state;
    const raw = JSON.parse(fs.readFileSync(CLASSIFY_STATE_FILE, 'utf8'));
    const legacyTargets = raw?.targets && !Array.isArray(raw.targets) && typeof raw.targets === 'object' ? raw.targets : null;
    const legacyIdByKey = new Map();
    if (legacyTargets) {
      // v2 stored fixed slots {1,2,3}; migrate them to the flexible target list with defaults Digit1..Digit3.
      for (let index = 0; index < 3; index += 1) {
        const key = String(index + 1);
        const id = `t${key}`;
        const hotkey = DEFAULT_CLASSIFY_HOTKEYS[index];
        const target = normalizeStoredTarget(legacyTargets[key], id, hotkey);
        legacyIdByKey.set(key, id);
        if (target) state.targets.push(target);
      }
    } else if (Array.isArray(raw?.targets)) {
      const usedIds = new Set();
      const usedHotkeys = new Set();
      for (const value of raw.targets) {
        if (state.targets.length >= MAX_CLASSIFY_TARGETS) break;
        let id = typeof value?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value.id) && !usedIds.has(value.id) ? value.id : makeTargetId();
        while (usedIds.has(id)) id = makeTargetId();
        let hotkey = normalizeHotkey(value?.hotkey);
        if (!hotkey || usedHotkeys.has(hotkey)) hotkey = DEFAULT_CLASSIFY_HOTKEYS.find((candidate) => !usedHotkeys.has(candidate)) || '';
        const target = normalizeStoredTarget(value, id, hotkey);
        if (!target || usedHotkeys.has(target.hotkey)) continue;
        usedIds.add(id);
        usedHotkeys.add(target.hotkey);
        state.targets.push(target);
      }
    }
    for (const entry of Array.isArray(raw?.assignments) ? raw.assignments : []) {
      if (!entry || typeof entry !== 'object') continue;
      const targetId = legacyTargets ? legacyIdByKey.get(String(entry.key ?? '')) || '' : cleanText(entry.targetId, 80);
      const item = {
        id: cleanText(entry.id, 80),
        targetId,
        mid: cleanText(entry.mid, 64),
        songId: Number(entry.songId),
        name: cleanText(entry.name, 300),
        artists: cleanText(entry.artists, 300),
        target: normalizeStoredTarget(entry.target, targetId, 'Digit1'),
        status: ['pending', 'success', 'failed'].includes(entry.status) ? entry.status : 'failed',
        error: entry.error ? cleanText(entry.error, 500) : null,
        errorCode: entry.errorCode ? cleanText(entry.errorCode, 80) : null,
        changed: typeof entry.changed === 'boolean' ? entry.changed : null,
        attempts: Math.max(1, Number(entry.attempts) || 1),
        createdAt: Number(entry.createdAt) || Date.now(),
        updatedAt: Number(entry.updatedAt) || Date.now(),
      };
      if (!item.id || !item.targetId || !item.mid || !Number.isSafeInteger(item.songId) || item.songId <= 0 || !item.target) continue;
      if (item.status === 'pending') {
        item.status = 'failed';
        item.errorCode = 'INTERRUPTED';
        item.error = '本机服务上次关闭时写入尚未完成，结果未知。请先在 QQ 音乐核对，再决定是否重试。';
        item.updatedAt = Date.now();
      }
      state.assignments.push(item);
    }
  } catch (err) {
    console.error('[classify] could not load saved state:', err.message);
  }
  return state;
}

let classifyState = loadClassifyState();

function persistClassifyState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const temporary = `${CLASSIFY_STATE_FILE}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(classifyState, null, 2), 'utf8');
    fs.renameSync(temporary, CLASSIFY_STATE_FILE);
  } catch (err) {
    console.error('[classify] could not save state:', err.message);
  }
}

function findClassifyTarget(id) {
  return classifyState.targets.find((target) => target.id === id) || null;
}

function publicAssignment(entry) {
  return {
    id: entry.id, targetId: entry.targetId, mid: entry.mid, name: entry.name, artists: entry.artists,
    target: { tid: entry.target.tid, dirId: entry.target.dirId, name: entry.target.name },
    status: entry.status, error: entry.error, errorCode: entry.errorCode,
    changed: entry.changed, attempts: entry.attempts, createdAt: entry.createdAt, updatedAt: entry.updatedAt,
  };
}

function publicClassifyState() {
  const targets = classifyState.targets.map((target) => {
    const relevant = classifyState.assignments.filter((entry) => entry.targetId === target.id && entry.target?.tid === target.tid);
    const success = relevant.filter((entry) => entry.status === 'success');
    return {
      id: target.id,
      tid: target.tid,
      name: target.name,
      songCount: target.songCount ?? null,
      hotkey: target.hotkey,
      hotkeyLabel: hotkeyLabel(target.hotkey),
      assignedCount: new Set(success.map((entry) => entry.mid)).size,
      pendingCount: relevant.filter((entry) => entry.status === 'pending').length,
      failedCount: relevant.filter((entry) => entry.status === 'failed').length,
    };
  });
  const relevant = classifyState.assignments.filter((entry) => {
    const target = findClassifyTarget(entry.targetId);
    return Boolean(target && target.tid === entry.target?.tid);
  });
  const failed = relevant.filter((entry) => entry.status !== 'success');
  const recentSuccess = relevant.filter((entry) => entry.status === 'success').slice(-100);
  const visible = [...failed, ...recentSuccess].sort((a, b) => a.updatedAt - b.updatedAt);
  return {
    configured: targets.length > 0,
    pending: relevant.filter((entry) => entry.status === 'pending').length,
    targets,
    assignments: visible.map(publicAssignment),
  };
}

async function configureClassifyTargets(inputTargets) {
  if (!Array.isArray(inputTargets) || inputTargets.length < 1 || inputTargets.length > MAX_CLASSIFY_TARGETS) {
    throw new HttpError(400, 'INVALID_TARGETS', `请保留至少 1 个、最多 ${MAX_CLASSIFY_TARGETS} 个目标歌单。`);
  }
  const drafts = [];
  const tids = new Set();
  const hotkeys = new Set();
  const reservedIds = new Set();
  for (const item of inputTargets) {
    if (!item || typeof item !== 'object') throw new HttpError(400, 'INVALID_TARGETS', '目标歌单设置格式不正确。');
    const tid = typeof item.tid === 'string' ? item.tid.trim() : '';
    if (!/^\d+$/.test(tid)) throw new HttpError(400, 'INVALID_TARGETS', '请为每个目标行选择一个 QQ 音乐歌单。');
    const hotkey = normalizeHotkey(item.hotkey);
    if (!hotkey) throw new HttpError(400, 'HOTKEY_INVALID', '加入快捷键只能是单个字母或数字；M 已用于切换播放模式，不能占用。');
    if (hotkeys.has(hotkey)) throw new HttpError(400, 'DUPLICATE_HOTKEYS', `快捷键 ${hotkeyLabel(hotkey)} 被分配给了多个歌单，请确保每个快捷键唯一。`);
    if (tids.has(tid)) throw new HttpError(400, 'DUPLICATE_TARGETS', '同一个 QQ 音乐歌单只能绑定一个加入快捷键。');
    tids.add(tid);
    hotkeys.add(hotkey);
    let id = '';
    if (typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(item.id) && findClassifyTarget(item.id) && !reservedIds.has(item.id)) {
      id = item.id;
      reservedIds.add(id);
    }
    drafts.push({ id, tid, hotkey });
  }
  if (classifyState.assignments.some((entry) => entry.status === 'pending')) {
    throw new HttpError(409, 'WRITE_IN_PROGRESS', '还有歌曲正在写入，请等待完成后再修改目标歌单或快捷键。');
  }
  const playlists = await fetchOwnedPlaylists();
  const saved = [];
  const usedIds = new Set();
  for (const draft of drafts) {
    const playlist = playlists.find((item) => item.tid === draft.tid);
    if (!playlist) throw new HttpError(400, 'TARGET_INVALID', '选择的歌单不在你本人创建的普通歌单中，请重新读取歌单列表。');
    let id = draft.id;
    while (!id || usedIds.has(id)) id = makeTargetId();
    usedIds.add(id);
    saved.push({ id, tid: playlist.tid, dirId: playlist.dirId, name: playlist.name, songCount: playlist.songCount, hotkey: draft.hotkey });
  }
  classifyState.targets = saved;
  persistClassifyState();
  return publicClassifyState();
}

async function addSongToQQPlaylist(target, songId) {
  const response = await musicuAuthed('music.musicasset.PlaylistDetailWrite', 'AddSonglist', {
    dirId: target.dirId,
    v_songInfo: [{ songId, songType: 0 }],
  });
  if (response.topCode !== 0 || response.reqCode !== 0) {
    const code = response.reqCode !== 0 ? response.reqCode : response.topCode;
    if (code === 1000 || code === 80030) {
      throw new HttpError(401, 'QQ_AUTH_FAILED', `加入歌单失败：QQ 音乐拒绝了写入（code=${code}）。请更新你的登录 Cookie 后重试。`);
    }
    throw new HttpError(502, 'QQ_WRITE_FAILED', `加入歌单失败（QQ 音乐 code=${code}）。`);
  }
  const data = response.data;
  if (!data || typeof data !== 'object') throw new HttpError(502, 'WRITE_UNCONFIRMED', 'QQ 音乐没有返回明确的写入结果，请核对歌单。');
  if (Number(data.retCode) !== 0) {
    const sub = data.subCode ?? data.subcode;
    throw new HttpError(502, 'WRITE_REJECTED', `QQ 音乐拒绝写入（retCode=${data.retCode ?? '?'}${sub !== undefined ? `, subCode=${sub}` : ''}），请稍后重试或换一首歌确认。`);
  }
  const result = data.result;
  if (!result || typeof result !== 'object') throw new HttpError(502, 'WRITE_UNCONFIRMED', 'QQ 音乐没有返回写入回执，请先在歌单中核对后再重试。');
  const returnedDir = Number(result.dirId);
  const returnedTid = String(result.tid ?? '');
  const changed = returnedDir === target.dirId && returnedTid === target.tid;
  if (!changed && !(returnedDir === 0 && (returnedTid === '0' || returnedTid === ''))) {
    throw new HttpError(502, 'WRITE_UNCONFIRMED', `QQ 音乐返回的写入回执与目标歌单不一致（dirId=${returnedDir || '?'}, tid=${returnedTid || '?'}），请核对歌单。`);
  }
  return { changed };
}

async function processClassifyWrite(id) {
  const entry = classifyState.assignments.find((item) => item.id === id);
  if (!entry || entry.status !== 'pending') return;
  try {
    if (!cookie) throw new HttpError(401, 'COOKIE_REQUIRED', '本机内存中没有 Cookie，请重新填入已登录的 QQ 音乐 Cookie 后重试。');
    const result = await addSongToQQPlaylist(entry.target, entry.songId);
    entry.status = 'success';
    entry.changed = result.changed;
    entry.error = null;
    entry.errorCode = null;
    console.log(`[classify] added songId=${entry.songId} to playlist=${entry.target.tid} changed=${result.changed}`);
  } catch (err) {
    const error = err instanceof HttpError ? err : new HttpError(502, 'WRITE_FAILED', err?.message || '写入歌单失败。');
    entry.status = 'failed';
    entry.errorCode = error.code;
    entry.error = error.message;
    console.warn(`[classify] write failed songId=${entry.songId} playlist=${entry.target.tid} code=${error.code}`);
  }
  entry.updatedAt = Date.now();
  persistClassifyState();
}

function enqueueClassifyWrite(id) {
  classifyWriteChain = classifyWriteChain.then(() => processClassifyWrite(id)).catch((err) => {
    console.error('[classify] write queue error:', err?.message || err);
  });
}

let classifyWriteChain = Promise.resolve();

async function assignSongToClass(targetId, mid) {
  if (!cookie) throw new HttpError(401, 'COOKIE_REQUIRED', '请先在右上角填入已登录的 QQ 音乐 Cookie。');
  const target = findClassifyTarget(String(targetId || ''));
  if (!target?.tid || !target?.dirId) throw new HttpError(409, 'CLASSIFY_NOT_CONFIGURED', '这个目标歌单已不存在，请重新打开「设置」保存目标歌单与快捷键。');
  const track = tracksByMid.get(String(mid || ''));
  if (!track) throw new HttpError(404, 'UNKNOWN_TRACK', '当前歌曲不在已加载的歌单中，请重新读取歌单。');
  if (!track.songId) throw new HttpError(422, 'SONG_ID_MISSING', 'QQ 音乐没有提供这首歌的数字歌曲 ID，无法写入歌单。');
  const previous = classifyState.assignments.filter((entry) => entry.targetId === target.id && entry.mid === track.mid && entry.target?.tid === target.tid).at(-1);
  if (previous && (previous.status === 'pending' || previous.status === 'success')) {
    return { accepted: false, deduplicated: true, assignment: publicAssignment(previous) };
  }
  let entry;
  if (previous && previous.status === 'failed') {
    previous.status = 'pending';
    previous.error = null;
    previous.errorCode = null;
    previous.updatedAt = Date.now();
    previous.attempts = (previous.attempts || 1) + 1;
    entry = previous;
  } else {
    entry = {
      id: `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      targetId: target.id, mid: track.mid, songId: track.songId, name: track.name, artists: track.artists,
      target: { tid: target.tid, dirId: target.dirId, name: target.name },
      status: 'pending', error: null, errorCode: null, changed: null,
      attempts: 1, createdAt: Date.now(), updatedAt: Date.now(),
    };
    classifyState.assignments.push(entry);
  }
  persistClassifyState();
  enqueueClassifyWrite(entry.id);
  return { accepted: true, deduplicated: false, assignment: publicAssignment(entry) };
}

function retryClassifyAssignment(id) {
  if (!cookie) throw new HttpError(401, 'COOKIE_REQUIRED', '请先在右上角填入已登录的 QQ 音乐 Cookie。');
  const entry = classifyState.assignments.find((item) => item.id === id);
  if (!entry) throw new HttpError(404, 'ASSIGNMENT_NOT_FOUND', '找不到这条分类记录。');
  const target = findClassifyTarget(entry.targetId);
  if (!target || target.tid !== entry.target?.tid) throw new HttpError(409, 'TARGET_CHANGED', '目标歌单已经更换或移除，请重新按快捷键分类当前歌曲。');
  if (entry.status === 'pending') return { accepted: false, deduplicated: true, assignment: publicAssignment(entry) };
  if (entry.status === 'success') return { accepted: false, deduplicated: true, assignment: publicAssignment(entry) };
  entry.status = 'pending';
  entry.error = null;
  entry.errorCode = null;
  entry.updatedAt = Date.now();
  entry.attempts = (entry.attempts || 1) + 1;
  persistClassifyState();
  enqueueClassifyWrite(entry.id);
  return { accepted: true, deduplicated: false, assignment: publicAssignment(entry) };
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw new HttpError(413, 'TOO_LARGE', '请求内容过大。');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return parsed;
  } catch {
    throw new HttpError(400, 'BAD_JSON', '请求内容不是合法的 JSON。');
  }
}

async function qqFetch(url, options = {}) {
  const headers = { ...QQ_HEADERS, ...(options.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || 20000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, headers, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      throw new HttpError(504, 'QQ_TIMEOUT', '连接 QQ 音乐超时，请检查网络后重试。');
    }
    throw new HttpError(502, 'QQ_UNREACHABLE', '无法连接 QQ 音乐，请检查网络后重试。');
  } finally {
    clearTimeout(timer);
  }
}

function parsePlaylistId(raw) {
  const text = String(raw || '').trim();
  if (/^\d{5,}$/.test(text)) return text;
  const match = text.match(/[?&](?:disstid|id)=(\d+)/i) || text.match(/\/playlist\/(\d+)/i);
  if (match) return match[1];
  throw new HttpError(400, 'INVALID_PLAYLIST', '歌单选择不正确，请刷新歌单列表后重新选择。');
}

function cleanText(value, maxLength = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function parseTrack(item) {
  if (!item || typeof item !== 'object') return null;
  const mid = cleanText(item.mid || item.songmid, 64);
  const name = cleanText(item.name || item.songname || item.title, 300);
  if (!mid || !name) return null;
  const mediaMid = cleanText(item.file?.media_mid || item.media_mid || item.strMediaMid || mid, 64);
  const artists = Array.isArray(item.singer)
    ? item.singer.map((s) => cleanText(s?.name, 120)).filter(Boolean).join(' / ')
    : cleanText(item.singer, 300);
  const albumMidRaw = cleanText(item.album?.mid, 64);
  const tryStartMs = Math.max(0, Number(item.file?.try_begin) || 0);
  const tryEndMs = Math.max(0, Number(item.file?.try_end) || 0);
  const numericId = Number(item.id);
  return {
    mid,
    songId: Number.isSafeInteger(numericId) && numericId > 0 ? numericId : 0,
    mediaMid,
    name,
    artists,
    album: cleanText(item.album?.name || item.albumname, 300),
    albumMid: /^[A-Za-z0-9]+$/.test(albumMidRaw) ? albumMidRaw : '',
    duration: Math.max(0, Number(item.interval) || 0),
    payPlay: Number.isFinite(Number(item.pay?.pay_play)) ? Number(item.pay.pay_play) : null,
    tryStartMs: tryStartMs < tryEndMs ? tryStartMs : 0,
    tryEndMs: tryStartMs < tryEndMs ? tryEndMs : 0,
  };
}

function normalizeCover(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && (url.hostname === 'qq.com' || url.hostname.endsWith('.qq.com'))) return url.href;
  } catch {}
  return '';
}

async function fetchPlaylist(id) {
  const params = new URLSearchParams({
    type: '1', json: '1', utf8: '1', onlysong: '0', new_format: '1',
    disstid: id, format: 'json', inCharset: 'utf8', outCharset: 'utf-8',
    platform: 'yqq.json', needNewCode: '0',
  });
  const upstream = await qqFetch(`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?${params}`, { timeoutMs: 30000 });
  if (!upstream.ok) throw new HttpError(502, 'PLAYLIST_UPSTREAM', `QQ 音乐歌单接口返回异常（HTTP ${upstream.status}）。`);
  let data;
  try {
    data = await upstream.json();
  } catch {
    throw new HttpError(502, 'PLAYLIST_BAD_RESPONSE', 'QQ 音乐返回的歌单数据无法解析，请稍后重试。');
  }
  const cd = Array.isArray(data?.cdlist) ? data.cdlist[0] : null;
  if (!cd || !Array.isArray(cd.songlist) || !cd.songlist.length) {
    throw new HttpError(404, 'PLAYLIST_UNAVAILABLE', cookie
      ? '没有读到这个歌单。请刷新歌单列表后重新选择，或更新你的 QQ 音乐 Cookie 后重试。'
      : '没有读到这个歌单，请先填入 Cookie 后从账号歌单中选择。');
  }
  const songs = cd.songlist.map(parseTrack).filter(Boolean);
  if (!songs.length) throw new HttpError(404, 'PLAYLIST_EMPTY', '这个歌单里没有可播放的歌曲。');
  return {
    id,
    title: cleanText(cd.dissname || cd.title, 200) || `歌单 ${id}`,
    creator: cleanText(cd.nickname || cd.nick, 120),
    cover: normalizeCover(cd.logo),
    songCount: songs.length,
    songs,
  };
}


async function fetchDirectoryPlaylist(dirId) {
  const auth = await verifyQQLogin();
  const pageSize = 1000;
  const rawSongs = [];
  let info = null;
  let total = 0;
  for (let begin = 0; begin < 10000; begin += pageSize) {
    const param = {
      disstid: 0,
      dirid: dirId,
      tag: true,
      song_begin: begin,
      song_num: pageSize,
      userinfo: true,
      orderlist: true,
    };
    if (auth.euin) param.enc_host_uin = auth.euin;
    const response = await musicuAuthed('music.srfDissInfo.DissInfo', 'CgiGetDiss', param);
    if (response.topCode !== 0 || response.reqCode !== 0 || !response.data || typeof response.data !== 'object') {
      const code = response.reqCode !== 0 ? response.reqCode : response.topCode;
      throw new HttpError(502, 'PLAYLIST_UNAVAILABLE', `没有读到这个歌单（QQ 音乐 code=${code}）。请刷新歌单列表，或更新 Cookie 后重试。`);
    }
    info = response.data.dirinfo || info;
    total = Math.max(total, Number(response.data.total_song_num) || 0);
    const page = Array.isArray(response.data.songlist) ? response.data.songlist : [];
    rawSongs.push(...page);
    if (!page.length || !Number(response.data.hasmore) || (total > 0 && rawSongs.length >= total)) break;
  }
  const songs = rawSongs.map(parseTrack).filter(Boolean);
  if (!songs.length) throw new HttpError(404, 'PLAYLIST_EMPTY', '这个歌单里没有可播放的歌曲。');
  const summary = playlistSummary(info || {});
  return {
    id: `dir:${dirId}`,
    title: summary?.name || (dirId === 201 ? '我喜欢' : `歌单 ${dirId}`),
    creator: cleanText(info?.creator?.nick || info?.nickname || info?.nick, 120),
    cover: normalizeCover(playlistField(info || {}, ['picurl', 'picUrl', 'logo', 'cover'])),
    songCount: songs.length,
    songs,
  };
}

async function loadPlaylist(raw) {
  const value = String(raw || '').trim();
  const dirMatch = value.match(/^dir:(\d{1,6})$/);
  const key = `${cookieVersion}:${dirMatch ? `dir:${Number(dirMatch[1])}` : parsePlaylistId(value)}`;
  const cached = playlistCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    const next = new Map();
    for (const song of cached.data.songs) next.set(song.mid, song);
    tracksByMid = next;
    return cached.data;
  }
  const data = dirMatch ? await fetchDirectoryPlaylist(Number(dirMatch[1])) : await fetchPlaylist(parsePlaylistId(value));
  playlistCache.set(key, { data, expiresAt: Date.now() + PLAYLIST_TTL_MS });
  const next = new Map();
  for (const song of data.songs) next.set(song.mid, song);
  tracksByMid = next;
  return data;
}

async function requestVkey(track, filenames) {
  const uin = cookieUin();
  const payload = {
    comm: { uin, format: 'json', ct: 24, cv: 0 },
    req_0: {
      module: 'vkey.GetVkeyServer',
      method: 'CgiGetVkey',
      param: {
        guid: '10000',
        songmid: filenames.map(() => track.mid),
        songtype: filenames.map(() => 0),
        uin,
        loginflag: 1,
        platform: '20',
        filename: filenames,
      },
    },
  };
  const upstream = await qqFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(payload),
    timeoutMs: 20000,
  });
  if (!upstream.ok) throw new HttpError(502, 'VKEY_UPSTREAM', `QQ 音乐播放授权接口返回异常（HTTP ${upstream.status}）。`);
  let data;
  try {
    data = await upstream.json();
  } catch {
    throw new HttpError(502, 'VKEY_BAD_RESPONSE', 'QQ 音乐返回的播放授权无法解析，请稍后重试。');
  }
  return data?.req_0?.data || null;
}

function pickStream(data, filenames) {
  if (!data) return null;
  const sips = Array.isArray(data.sip) ? data.sip.filter((s) => typeof s === 'string' && /^https?:\/\//.test(s)) : [];
  const base = sips.find((s) => s.startsWith('https://')) || sips[0] || 'https://isure.stream.qqmusic.qq.com/';
  const infos = Array.isArray(data.midurlinfo) ? data.midurlinfo : [];
  for (const filename of filenames) {
    const info = infos.find((i) => i && i.filename === filename && typeof i.purl === 'string' && i.purl.length > 0);
    if (info) return { url: base + info.purl, filename };
  }
  const free = infos.find((i) => i && typeof i.purl === 'string' && i.purl.length > 0);
  if (free) return { url: base + free.purl, filename: free.filename || '' };
  return null;
}

async function getPlayback(track, forceRefresh = false) {
  const key = `${cookieVersion}:${track.mid}`;
  const cached = vkeyCache.get(key);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached;
  if (pendingVkeys.has(key)) return pendingVkeys.get(key);
  const version = cookieVersion;
  const work = (async () => {
    const preferred = [`M500${track.mediaMid}.mp3`, `C400${track.mediaMid}.m4a`];
    const data = await requestVkey(track, preferred);
    const picked = pickStream(data, preferred);
    if (picked) return cachePlayback(key, picked);
    const fallbackFiles = [`M500${track.mid}.mp3`, `C400${track.mediaMid}.m4a`];
    const fallbackData = await requestVkey(track, fallbackFiles);
    const fallbackPicked = pickStream(fallbackData, fallbackFiles);
    if (fallbackPicked) return cachePlayback(key, fallbackPicked);
    throw noStreamError(data, version);
  })();
  pendingVkeys.set(key, work);
  try {
    return await work;
  } finally {
    pendingVkeys.delete(key);
  }
}

function cachePlayback(key, picked) {
  const info = {
    url: picked.url,
    filename: picked.filename,
    quality: picked.filename.startsWith('M500') ? 'MP3 128kbps' : picked.filename.startsWith('C400') ? 'AAC 96kbps' : '标准音质',
    expiresAt: Date.now() + VKEY_TTL_MS,
  };
  vkeyCache.set(key, info);
  return info;
}

function noStreamError(data, version) {
  const info = Array.isArray(data?.midurlinfo) ? data.midurlinfo[0] : null;
  const detail = info ? `result=${info.result ?? ''} tips=${info.tips || ''}`.trim() : '';
  console.warn('[vkey] no playable URL', detail);
  if (!cookie || version !== cookieVersion) {
    return new HttpError(403, 'LOGIN_REQUIRED', 'QQ 音乐没有向匿名会话提供这首歌的音频。它可能需要登录，请点右上角“填入 Cookie”填入你的 QQ 音乐 Cookie 后重试。');
  }
  return new HttpError(403, 'NO_STREAM', 'QQ 音乐没有返回这首歌的播放地址，可能超出当前会员权益或存在版权限制。可以换一首，或确认 Cookie 未过期。');
}

async function proxyStream(req, res, track) {
  const range = typeof req.headers.range === 'string' && /^bytes=\d*-\d*$/.test(req.headers.range) ? req.headers.range : undefined;
  let upstream;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const info = await getPlayback(track, attempt > 0);
    const headers = {};
    if (range) headers.Range = range;
    try {
      upstream = await qqFetch(info.url, { headers, timeoutMs: 25000 });
    } catch (err) {
      throw err;
    }
    if ((upstream.status === 403 || upstream.status === 410) && attempt === 0) {
      vkeyCache.delete(`${cookieVersion}:${track.mid}`);
      await upstream.body?.cancel().catch(() => {});
      continue;
    }
    break;
  }
  if (!upstream || ![200, 206].includes(upstream.status) || !upstream.body) {
    const status = upstream?.status || 502;
    await upstream?.body?.cancel().catch(() => {});
    throw new HttpError(502, 'STREAM_UPSTREAM', `QQ 音乐音频服务器返回异常（HTTP ${status}），请稍后重试。`);
  }
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
    'Cache-Control': 'no-store',
    'Accept-Ranges': 'bytes',
  };
  for (const name of ['content-length', 'content-range']) {
    const value = upstream.headers.get(name);
    if (value) headers[name.replace(/(^|-)\w/g, (m) => m.toUpperCase())] = value;
  }
  res.writeHead(upstream.status, headers);
  const stream = Readable.fromWeb(upstream.body);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

async function serveStatic(req, res, pathname) {
  const entry = STATIC_FILES[pathname];
  if (!entry) return false;
  const [filename, contentType] = entry;
  let data;
  try {
    data = await fs.promises.readFile(path.join(PUBLIC_DIR, filename));
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '页面资源不存在。');
  }
  const headers = { ...SECURITY_HEADERS, 'Content-Type': contentType, 'Content-Length': data.length, 'Cache-Control': 'no-cache' };
  if (filename === 'index.html') headers['Content-Security-Policy'] = PAGE_CSP;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : data);
  return true;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  return origin === `http://${req.headers.host}`;
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, service: 'qq-music-sampler', hasCookie: Boolean(cookie) });
    return;
  }
  if (pathname === '/api/shutdown' && req.method === 'POST') {
    if (!sameOrigin(req)) throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
    cookie = '';
    cookieVersion += 1;
    resetSessionCaches();
    res.once('finish', () => setTimeout(() => process.exit(0), 120));
    sendJson(res, 200, { ok: true });
    return;
  }
  if (pathname === '/api/classify/state' && req.method === 'GET') {
    sendJson(res, 200, publicClassifyState());
    return;
  }
  if (pathname === '/api/account/playlists' && req.method === 'GET') {
    const data = await fetchAccountPlaylists();
    sendJson(res, 200, data);
    return;
  }
  if (pathname === '/api/classify/targets' && req.method === 'GET') {
    const playlists = await fetchOwnedPlaylists();
    sendJson(res, 200, { playlists });
    return;
  }
  if (pathname === '/api/classify/config' && req.method === 'POST') {
    if (!sameOrigin(req)) throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
    const body = await readJsonBody(req);
    const state = await configureClassifyTargets(body.targets);
    sendJson(res, 200, { ok: true, state });
    return;
  }
  if (pathname === '/api/classify/assign' && req.method === 'POST') {
    if (!sameOrigin(req)) throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
    const body = await readJsonBody(req);
    const targetId = typeof body.targetId === 'string' ? body.targetId : '';
    if (!targetId) throw new HttpError(400, 'INVALID_TARGET', '请指定要写入的目标歌单。');
    const result = await assignSongToClass(targetId, body.mid);
    sendJson(res, result.accepted ? 202 : 200, result);
    return;
  }
  if (pathname === '/api/classify/retry' && req.method === 'POST') {
    if (!sameOrigin(req)) throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
    const body = await readJsonBody(req);
    const result = retryClassifyAssignment(String(body.id ?? ''));
    sendJson(res, result.accepted ? 202 : 200, result);
    return;
  }
  if (pathname === '/api/cookie') {
    if (!sameOrigin(req)) throw new HttpError(403, 'BAD_ORIGIN', '只接受来自本机页面的请求。');
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      cookie = normalizeCookie(body.cookie);
      cookieVersion += 1;
      resetSessionCaches();
      sendJson(res, 200, { hasCookie: true });
      return;
    }
    if (req.method === 'DELETE') {
      cookie = '';
      cookieVersion += 1;
      resetSessionCaches();
      sendJson(res, 200, { hasCookie: false });
      return;
    }
    throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。');
  }
  if (pathname === '/api/playlist' && req.method === 'GET') {
    const data = await loadPlaylist(url.searchParams.get('url'));
    sendJson(res, 200, data);
    return;
  }
  const playbackMatch = pathname.match(/^\/api\/playback\/([A-Za-z0-9]+)$/);
  if (playbackMatch && req.method === 'GET') {
    const track = tracksByMid.get(playbackMatch[1]);
    if (!track) throw new HttpError(404, 'UNKNOWN_TRACK', '这首歌不在当前歌单中，请重新载入歌单。');
    const info = await getPlayback(track);
    sendJson(res, 200, { mid: track.mid, quality: info.quality, expiresAt: info.expiresAt });
    return;
  }
  const streamMatch = pathname.match(/^\/api\/stream\/([A-Za-z0-9]+)$/);
  if (streamMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const track = tracksByMid.get(streamMatch[1]);
    if (!track) throw new HttpError(404, 'UNKNOWN_TRACK', '这首歌不在当前歌单中，请重新载入歌单。');
    if (req.method === 'HEAD') {
      await getPlayback(track);
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    await proxyStream(req, res, track);
    return;
  }
  throw new HttpError(404, 'NOT_FOUND', '接口不存在。');
}

const server = http.createServer(async (req, res) => {
  try {
    const host = (req.headers.host || '').toLowerCase();
    if (host !== `${HOST}:${PORT}` && host !== `localhost:${PORT}`) {
      throw new HttpError(403, 'BAD_HOST', '请通过 http://127.0.0.1:' + PORT + ' 访问。');
    }
    const url = new URL(req.url, `http://${host}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方式。');
    if (!(await serveStatic(req, res, url.pathname))) throw new HttpError(404, 'NOT_FOUND', '页面不存在。');
  } catch (err) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    sendError(res, err);
  }
});

function openInBrowser(url) {
  if (process.env.QMS_NO_BROWSER === '1') return;
  if (process.platform === 'win32') {
    // Let the Windows shell hand the URL to the default browser without creating a console window.
    const opener = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore', windowsHide: true });
    opener.on('error', () => {
      try {
        spawn('cmd.exe', ['/d', '/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } catch {}
    });
    opener.unref();
    return;
  }
  if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
}

async function isOurServiceRunning() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const res = await fetch(`${ADDRESS}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const data = await res.json();
        if (data?.service === 'qq-music-sampler') return true;
      }
    } catch {}
    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    if (await isOurServiceRunning()) {
      console.log(`快听分类已经在运行：${ADDRESS}`);
      if (process.argv.includes('--open')) openInBrowser(ADDRESS);
      process.exit(0);
    }
    console.error(`端口 ${PORT} 已被其他程序占用。可以关闭占用它的程序，或用环境变量 PORT 指定其他端口后重启（例如先执行 set PORT=3219）。`);
  } else {
    console.error('[server] failed to start:', err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`快听分类已启动：${ADDRESS}（30 秒快速预览 · 快捷键实时归类）`);
  if (process.argv.includes('--open')) openInBrowser(ADDRESS);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
