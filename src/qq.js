export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const QQ_HEADERS = { 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' };
const MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const MAX_UPSTREAM_JSON_BYTES = 12 * 1024 * 1024;

export function cleanText(value, maxLength = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

export function normalizeCookie(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') throw new HttpError(400, 'BAD_COOKIE', 'Cookie 格式不正确。');
  const value = raw.trim().replace(/^cookie:\s*/i, '').replace(/[\r\n]+/g, '; ').replace(/\s*;\s*/g, '; ').trim();
  if (value.length > 16384) throw new HttpError(400, 'BAD_COOKIE', 'Cookie 太长了，请确认只粘贴了 QQ 音乐请求的 Cookie。');
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new HttpError(400, 'BAD_COOKIE', 'Cookie 含有不可见控制字符，请重新复制。');
  return value;
}

function parseCookieMap(cookie) {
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

export function cookieAuth(cookie) {
  const map = parseCookieMap(cookie);
  const rawUin = map.get('uin') || map.get('qqmusic_uin') || map.get('p_uin') || map.get('wxuin') || '';
  const uinMatch = rawUin.replace(/^o/i, '').match(/\d+/);
  let key = map.get('qm_keyst') || map.get('qqmusic_key') || map.get('musickey') || map.get('music_key') || '';
  if (/%[0-9a-f]{2}/i.test(key)) {
    try { key = decodeURIComponent(key); } catch {}
  }
  const euin = cleanText(map.get('euin') || map.get('encryptuin') || map.get('encrypt_uin') || '', 200);
  return { uin: uinMatch ? uinMatch[0] : '', euin, key, gtk: key ? webGtk(key) : 5381 };
}

export function requireCookie(cookie) {
  if (!cookie) throw new HttpError(401, 'COOKIE_REQUIRED', '请先填入 QQ 音乐 Cookie。');
  const auth = cookieAuth(cookie);
  if (!auth.uin || !auth.key) {
    throw new HttpError(401, 'COOKIE_INCOMPLETE', 'Cookie 中缺少账号标识或登录密钥。需要 uin / qqmusic_uin / wxuin 之一，以及 qm_keyst / qqmusic_key 之一；请在已登录的 QQ 音乐网页重新复制完整 Cookie（QQ 或微信登录均可）。');
  }
  return auth;
}

export function isAllowedQQUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'qq.com' || url.hostname.endsWith('.qq.com'));
  } catch {
    return false;
  }
}

export async function qqFetch(url, { cookie = '', timeoutMs = 20000, headers = {}, redirect = 'follow', ...options } = {}) {
  if (!isAllowedQQUrl(url)) throw new HttpError(502, 'QQ_URL_BLOCKED', 'QQ 音乐返回了不受信任的地址，已阻止访问。');
  const finalHeaders = { ...QQ_HEADERS, ...headers };
  if (cookie) finalHeaders.Cookie = cookie;
  try {
    return await fetch(url, {
      ...options,
      headers: finalHeaders,
      redirect,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      throw new HttpError(504, 'QQ_TIMEOUT', '连接 QQ 音乐超时，请稍后重试。');
    }
    throw new HttpError(502, 'QQ_UNREACHABLE', '无法连接 QQ 音乐，请稍后重试。');
  }
}

async function readUpstreamJson(response, code, message) {
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_UPSTREAM_JSON_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new HttpError(502, code, 'QQ 音乐返回的数据过大，已停止处理。');
  }
  try {
    return await response.json();
  } catch {
    throw new HttpError(502, code, message);
  }
}

async function musicuAuthed(cookie, module, method, param) {
  const auth = requireCookie(cookie);
  const payload = {
    comm: {
      ct: 24, cv: 4747474, platform: 'yqq.json', format: 'json',
      inCharset: 'utf-8', outCharset: 'utf-8', notice: 0, needNewCode: 1,
      uin: auth.uin, g_tk: auth.gtk, g_tk_new_20200303: auth.gtk,
    },
    req_0: { module, method, param },
  };
  const upstream = await qqFetch(MUSICU_URL, {
    cookie,
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(payload),
    timeoutMs: 20000,
  });
  if (!upstream.ok) throw new HttpError(502, 'QQ_MUSICU_HTTP', `QQ 音乐接口返回异常（HTTP ${upstream.status}）。`);
  const body = await readUpstreamJson(upstream, 'QQ_MUSICU_BAD_RESPONSE', 'QQ 音乐返回的数据无法解析，请稍后重试。');
  return {
    topCode: Number(body?.code ?? -1),
    reqCode: Number(body?.req_0?.code ?? -1),
    data: body?.req_0?.data ?? null,
  };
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

function normalizeOwnedPlaylists(rawList, ownUin) {
  const result = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    if (item.uin !== undefined && String(item.uin) !== String(ownUin)) continue;
    const summary = playlistSummary(item);
    if (!summary || !/^\d+$/.test(summary.tid) || summary.tid === '0'
      || !Number.isInteger(summary.dirId) || summary.dirId <= 0 || summary.dirId >= 200
      || summary.dirType !== 0 || !summary.name) continue;
    result.push({ tid: summary.tid, dirId: summary.dirId, name: summary.name, songCount: summary.songCount });
  }
  return result.filter((item, index, list) => list.findIndex((other) => other.tid === item.tid) === index);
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
    // Source playlists are read-only here. Directory playlists can be read by
    // dirId even when QQ does not expose a usable tid; writable classify
    // targets remain filtered separately by normalizeOwnedPlaylists().
    if (!summary.name) continue;
    const hasTid = /^\d+$/.test(summary.tid) && summary.tid !== '0';
    const preferDirectory = summary.dirId >= 200 || summary.dirType !== 0;
    push({
      value: hasTid && !preferDirectory ? summary.tid : `dir:${summary.dirId}`,
      tid: hasTid ? summary.tid : '', dirId: summary.dirId,
      name: summary.name, songCount: summary.songCount, source: 'created',
    });
  }

  // QQ always has a liked directory. Keep it selectable even if an upstream
  // created-list variant omits dirId=201; detail loading uses dirId directly.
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

export async function verifyQQLogin(cookie) {
  const auth = requireCookie(cookie);
  const login = await musicuAuthed(cookie, 'music.UserInfo.userInfoServer', 'GetLoginUserInfo', {});
  if (login.topCode !== 0 || login.reqCode !== 0 || !login.data || typeof login.data !== 'object') {
    const code = login.reqCode !== 0 ? login.reqCode : login.topCode;
    throw new HttpError(401, 'QQ_LOGIN_INVALID', `QQ 音乐登录校验未通过（code=${code}）。登录可能已失效，请更新 Cookie。`);
  }
  return { ...auth, euin: auth.euin || findEncryptUin(login.data) };
}

async function fetchCreatedPlaylistRaw(cookie, auth) {
  const response = await musicuAuthed(cookie, 'music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', {
    uin: auth.uin, offset: 0, size: 200,
  });
  if (response.topCode !== 0 || response.reqCode !== 0) {
    const code = response.reqCode !== 0 ? response.reqCode : response.topCode;
    throw new HttpError(401, 'QQ_AUTH_FAILED', `无法读取你的 QQ 音乐歌单（code=${code}）。登录可能已失效，请更新 Cookie 后重试。`);
  }
  if (!Array.isArray(response.data?.v_playlist)) {
    throw new HttpError(502, 'PLAYLIST_LIST_INVALID', 'QQ 音乐返回的歌单列表格式异常，请稍后重试。');
  }
  return response.data.v_playlist;
}

export async function fetchOwnedPlaylists(cookie) {
  const auth = await verifyQQLogin(cookie);
  return normalizeOwnedPlaylists(await fetchCreatedPlaylistRaw(cookie, auth), auth.uin);
}

export async function fetchAccountPlaylists(cookie) {
  const auth = await verifyQQLogin(cookie);
  const createdRaw = await fetchCreatedPlaylistRaw(cookie, auth);
  let favoriteRaw = [];
  let favoritesAvailable = Boolean(auth.euin);
  if (auth.euin) {
    try {
      const pageSize = 100;
      for (let offset = 0; offset < 500; offset += pageSize) {
        const response = await musicuAuthed(cookie, 'music.musicasset.PlaylistFavRead', 'CgiGetPlaylistFavInfo', {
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
    playlists: normalizeAccountPlaylists(createdRaw, favoriteRaw, auth.uin),
    favoritesAvailable,
  };
}

export async function addSongToQQPlaylist(cookie, target, songId) {
  const response = await musicuAuthed(cookie, 'music.musicasset.PlaylistDetailWrite', 'AddSonglist', {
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

export function parsePlaylistId(raw) {
  const text = String(raw || '').trim();
  if (/^\d{5,}$/.test(text)) return text;
  const match = text.match(/[?&](?:disstid|id)=(\d+)/i) || text.match(/\/playlist\/(\d+)/i);
  if (match) return match[1];
  throw new HttpError(400, 'INVALID_PLAYLIST', '歌单选择不正确，请刷新歌单列表后重新选择。');
}

function parseTrack(item) {
  if (!item || typeof item !== 'object') return null;
  const mid = cleanText(item.mid || item.songmid, 64);
  const name = cleanText(item.name || item.songname || item.title, 300);
  if (!/^[A-Za-z0-9_-]+$/.test(mid) || !name) return null;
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
    mediaMid: /^[A-Za-z0-9_-]+$/.test(mediaMid) ? mediaMid : mid,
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
  return isAllowedQQUrl(raw) ? new URL(raw).href : '';
}

async function fetchDirectoryPlaylist(cookie, dirId) {
  const auth = await verifyQQLogin(cookie);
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
    const response = await musicuAuthed(cookie, 'music.srfDissInfo.DissInfo', 'CgiGetDiss', param);
    if (response.topCode !== 0 || response.reqCode !== 0 || !response.data || typeof response.data !== 'object') {
      const code = response.reqCode !== 0 ? response.reqCode : response.topCode;
      throw new HttpError(502, 'PLAYLIST_UNAVAILABLE', `没有读到这个歌单（QQ 音乐 code=${code}）。请刷新歌单列表，或更新 Cookie 后重试。`);
    }
    info = response.data.dirinfo || info;
    total = Math.max(total, Number(response.data.total_song_num) || 0);
    const page = Array.isArray(response.data.songlist) ? response.data.songlist : [];
    rawSongs.push(...page);
    if (!page.length || !Number(response.data.hasmore) || rawSongs.length >= total && total > 0) break;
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

export async function fetchPlaylist(cookie, rawId) {
  const raw = String(rawId || '').trim();
  const dirMatch = raw.match(/^dir:(\d{1,6})$/);
  if (dirMatch) return fetchDirectoryPlaylist(cookie, Number(dirMatch[1]));
  const id = parsePlaylistId(raw);
  const params = new URLSearchParams({
    type: '1', json: '1', utf8: '1', onlysong: '0', new_format: '1',
    disstid: id, format: 'json', inCharset: 'utf8', outCharset: 'utf-8',
    platform: 'yqq.json', needNewCode: '0',
  });
  const upstream = await qqFetch(`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?${params}`, {
    cookie,
    timeoutMs: 30000,
  });
  if (!upstream.ok) throw new HttpError(502, 'PLAYLIST_UPSTREAM', `QQ 音乐歌单接口返回异常（HTTP ${upstream.status}）。`);
  const data = await readUpstreamJson(upstream, 'PLAYLIST_BAD_RESPONSE', 'QQ 音乐返回的歌单数据无法解析，请稍后重试。');
  const cd = Array.isArray(data?.cdlist) ? data.cdlist[0] : null;
  if (!cd || !Array.isArray(cd.songlist) || !cd.songlist.length) {
    throw new HttpError(404, 'PLAYLIST_UNAVAILABLE', cookie
      ? '没有读到这个歌单。请刷新歌单列表后重新选择，或更新 Cookie 后重试。'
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

async function requestVkey(cookie, track, filenames) {
  const auth = cookie ? cookieAuth(cookie) : { uin: '0' };
  const uin = auth.uin || '0';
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
  const upstream = await qqFetch(MUSICU_URL, {
    cookie,
    method: 'POST',
    headers: { 'Content-Type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(payload),
    timeoutMs: 20000,
  });
  if (!upstream.ok) throw new HttpError(502, 'VKEY_UPSTREAM', `QQ 音乐播放授权接口返回异常（HTTP ${upstream.status}）。`);
  const data = await readUpstreamJson(upstream, 'VKEY_BAD_RESPONSE', 'QQ 音乐返回的播放授权无法解析，请稍后重试。');
  return data?.req_0?.data || null;
}

function pickStream(data, filenames) {
  if (!data) return null;
  const sips = Array.isArray(data.sip) ? data.sip.filter((s) => typeof s === 'string') : [];
  const bases = [...sips.filter((s) => s.startsWith('https://')), ...sips, 'https://isure.stream.qqmusic.qq.com/'];
  const infos = Array.isArray(data.midurlinfo) ? data.midurlinfo : [];
  const candidates = [];
  for (const filename of filenames) {
    const info = infos.find((i) => i && i.filename === filename && typeof i.purl === 'string' && i.purl.length > 0);
    if (info) candidates.push(info);
  }
  const free = infos.find((i) => i && typeof i.purl === 'string' && i.purl.length > 0);
  if (free && !candidates.includes(free)) candidates.push(free);
  for (const info of candidates) {
    for (const base of bases) {
      try {
        const url = new URL(info.purl, base.endsWith('/') ? base : `${base}/`).href;
        if (isAllowedQQUrl(url)) return { url, filename: info.filename || '' };
      } catch {}
    }
  }
  return null;
}

function noStreamError(cookie) {
  if (!cookie) {
    return new HttpError(403, 'LOGIN_REQUIRED', 'QQ 音乐没有向匿名会话提供这首歌的音频。它可能需要登录，请填入或更新 Cookie 后重试。');
  }
  return new HttpError(403, 'NO_STREAM', 'QQ 音乐没有返回这首歌的播放地址，可能超出当前会员权益或存在版权限制。可以换一首，或确认 Cookie 未过期。');
}

export async function getPlayback(cookie, track) {
  const preferred = [`M500${track.mediaMid}.mp3`, `C400${track.mediaMid}.m4a`];
  const data = await requestVkey(cookie, track, preferred);
  const picked = pickStream(data, preferred);
  if (picked) return playbackInfo(track, picked);
  const fallbackFiles = [`M500${track.mid}.mp3`, `C400${track.mediaMid}.m4a`];
  const fallbackData = await requestVkey(cookie, track, fallbackFiles);
  const fallbackPicked = pickStream(fallbackData, fallbackFiles);
  if (fallbackPicked) return playbackInfo(track, fallbackPicked);
  throw noStreamError(cookie);
}

function playbackInfo(track, picked) {
  return {
    mid: track.mid,
    url: picked.url,
    filename: picked.filename,
    quality: picked.filename.startsWith('M500') ? 'MP3 128kbps' : picked.filename.startsWith('C400') ? 'AAC 96kbps' : '标准音质',
    expiresAt: Date.now() + 5 * 60 * 1000,
  };
}

export async function fetchAudio(cookie, track, range) {
  let upstream = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const info = await getPlayback(cookie, track);
    const headers = {};
    if (range) headers.Range = range;
    upstream = await qqFetch(info.url, { cookie, headers, timeoutMs: 25000, redirect: 'manual' });
    if ([301, 302, 303, 307, 308].includes(upstream.status)) {
      const location = upstream.headers.get('location') || '';
      await upstream.body?.cancel().catch(() => {});
      if (!isAllowedQQUrl(location)) {
        throw new HttpError(502, 'STREAM_REDIRECT_BLOCKED', 'QQ 音乐音频服务器返回了不受信任的跳转，已阻止访问。');
      }
      upstream = await qqFetch(location, { cookie, headers, timeoutMs: 25000, redirect: 'manual' });
    }
    if ((upstream.status === 403 || upstream.status === 410) && attempt === 0) {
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
  return upstream;
}
