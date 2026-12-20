import { HttpError, normalizeCookie, verifyQQLogin } from './qq.js';
import { fetchQimei36 } from './qimei.js';

// QQ Music app QR login for a stateless Worker. The short-lived qrcodeID and
// the Android device/session identity used to create it round-trip through
// the same-origin browser; the confirmation itself is pushed to that browser
// over MQTT and only the one-time cookies-event token is sent here.

const ANDROID_UA = 'QQMusic 20090008(android 14)';
const MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const MAX_QR_IMAGE_BYTES = 512 * 1024;
const MAX_LOGIN_TEXT_BYTES = 1024 * 1024;
const OUTPUT_COOKIE_NAMES = [
  'uin', 'qqmusic_uin', 'musicid',
  'qm_keyst', 'qqmusic_key', 'musickey',
  'euin', 'encryptUin', 'refresh_token', 'refresh_key',
  'openid', 'access_token', 'tmeLoginType', 'loginType',
  'expired_at', 'keyExpiresIn', 'musickeyCreateTime', 'guid',
];
const PUSHED_COOKIE_NAMES = [
  'euin', 'encryptUin', 'refresh_token', 'refresh_key',
  'openid', 'access_token', 'tmeLoginType',
];

function randomHex(bytes) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function newDevice() {
  return {
    guid: randomHex(16),
    openUdid2: randomHex(16),
    aid: randomHex(8),
    qimei36: '',
    uid: '',
    sid: '',
  };
}

// The Android client sends every comm value as a string, with a stable
// device identity plus the anonymous session uid/sid from GetSession.
// CreateQRCode additionally overrides ct/cv to 23/0 (see createQrLogin).
function androidComm(device, overrides = {}) {
  return {
    ct: '11',
    cv: '20090008',
    v: '20090008',
    chid: '10003505',
    tmeAppID: 'qqmusic',
    traceid: `10002_${device.guid}_${Math.floor(Date.now() / 1000)}`,
    QIMEI36: device.qimei36 || '',
    OpenUDID: device.guid,
    udid: device.guid,
    ...(device.uid ? { uid: device.uid } : {}),
    OpenUDID2: device.openUdid2,
    ...(device.sid ? { sid: device.sid } : {}),
    aid: device.aid,
    os_ver: '14',
    phonetype: '24129PN74C',
    ...overrides,
  };
}

function validateDevice(body) {
  const raw = body?.device && typeof body.device === 'object' ? body.device : {};
  const device = {
    guid: typeof raw.guid === 'string' ? raw.guid.trim().toLowerCase() : '',
    openUdid2: typeof raw.openUdid2 === 'string' ? raw.openUdid2.trim().toLowerCase() : '',
    aid: typeof raw.aid === 'string' ? raw.aid.trim().toLowerCase() : '',
    qimei36: typeof raw.qimei36 === 'string' ? raw.qimei36.trim() : '',
    uid: typeof raw.uid === 'string' || typeof raw.uid === 'number' ? String(raw.uid).trim() : '',
    sid: typeof raw.sid === 'string' ? raw.sid.trim() : '',
  };
  if (!/^[0-9a-f]{32}$/.test(device.guid)
    || !/^[0-9a-f]{32}$/.test(device.openUdid2)
    || !/^[0-9a-f]{16}$/.test(device.aid)
    || !/^[A-Za-z0-9._~+/=-]{0,128}$/.test(device.qimei36)
    || !/^[A-Za-z0-9._~-]{1,128}$/.test(device.uid)
    || !/^[A-Za-z0-9._~+/=-]{1,256}$/.test(device.sid)) {
    throw new HttpError(400, 'INVALID_LOGIN_SESSION', '登录会话参数不正确，请刷新二维码。');
  }
  return device;
}

function validateMobileType(body) {
  if (body?.type !== 'mobile') {
    throw new HttpError(400, 'INVALID_LOGIN_TYPE', '登录方式不正确，只支持 QQ 音乐扫码。');
  }
}

function validateMobileSession(body) {
  const qrcodeID = typeof body?.qrcodeID === 'string' ? body.qrcodeID.trim() : '';
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(qrcodeID)) {
    throw new HttpError(400, 'INVALID_LOGIN_SESSION', '登录会话参数不正确，请刷新二维码。');
  }
  return { qrcodeID, device: validateDevice(body) };
}

async function readLimitedText(response) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_LOGIN_TEXT_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new HttpError(502, 'LOGIN_BAD_RESPONSE', '登录服务返回的数据过大，已停止处理。');
  }
  const text = await response.text();
  if (text.length > MAX_LOGIN_TEXT_BYTES) {
    throw new HttpError(502, 'LOGIN_BAD_RESPONSE', '登录服务返回的数据过大，已停止处理。');
  }
  return text;
}

function setCookieLines(response) {
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
  const combined = response.headers.get('set-cookie');
  return combined ? [combined] : [];
}

function parseSetCookieLines(lines, target = new Map()) {
  for (const line of lines || []) {
    const pair = String(line).split(';')[0]?.trim() || '';
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!name) continue;
    if (!value) target.delete(name);
    else target.set(name, value);
  }
  return target;
}

async function callLoginCgi(module, method, param, { comm, cookie = '', rawMusicid = '' } = {}) {
  const headers = {
    'Content-Type': 'application/json;charset=UTF-8',
    'User-Agent': ANDROID_UA,
  };
  if (cookie) headers.Cookie = cookie;
  let response;
  try {
    response = await fetch(MUSICU_URL, {
      method: 'POST',
      headers,
      // qqmusic_uin is a 19-digit integer; JSON.stringify(Number) would lose
      // precision and a quoted string is rejected as an invalid token.
      body: JSON.stringify({ comm, req_0: { module, method, param } })
        .replace('"__MUSICID_RAW__"', /^\d{5,20}$/.test(rawMusicid) ? rawMusicid : '0'),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      throw new HttpError(504, 'LOGIN_TIMEOUT', '连接 QQ 音乐登录服务超时，请稍后重试。');
    }
    throw new HttpError(502, 'LOGIN_UNREACHABLE', '无法连接 QQ 音乐登录服务，请稍后重试。');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, status: 'failed', message: `QQ 音乐登录接口返回异常（HTTP ${response.status}），请稍后重试。` };
  }
  let body;
  try {
    body = JSON.parse(await readLimitedText(response));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    return { ok: false, status: 'failed', message: 'QQ 音乐返回的登录数据无法解析，请刷新二维码重试。' };
  }
  return { ok: true, body, setCookies: setCookieLines(response) };
}

export async function createQrLogin(body) {
  validateMobileType(body);
  const device = newDevice();
  device.qimei36 = await fetchQimei36(device);
  const sessionResult = await callLoginCgi(
    'music.getSession.session',
    'GetSession',
    { uid: '', vkey: 0, caller: 2 },
    { comm: androidComm(device) },
  );
  const session = sessionResult.ok ? sessionResult.body?.req_0?.data?.session : null;
  if (session && typeof session === 'object') {
    device.uid = String(session.uid ?? '').trim();
    device.sid = typeof session.sid === 'string' ? session.sid.trim() : '';
  }
  if (!device.uid || !device.sid) {
    throw new HttpError(502, 'LOGIN_QR_CREATE_FAILED', 'QQ 音乐登录会话创建失败，请稍后重试。');
  }
  const cgiResult = await callLoginCgi(
    'music.login.LoginServer',
    'CreateQRCode',
    { tmeAppID: 'qqmusic', ct: 11, cv: 20090008 },
    { comm: androidComm(device, { ct: '23', cv: '0' }) },
  );
  if (!cgiResult.ok) {
    throw new HttpError(502, 'LOGIN_QR_CREATE_FAILED', cgiResult.message || 'QQ 音乐登录二维码创建失败，请稍后重试。');
  }
  const req = cgiResult.body?.req_0;
  const data = req?.data && typeof req.data === 'object' ? req.data : {};
  const qrcodeID = typeof data.qrcodeID === 'string' ? data.qrcodeID.trim() : '';
  const rawQr = typeof data.qrcode === 'string' ? data.qrcode.trim() : '';
  const qrimg = rawQr.startsWith('data:image/')
    ? rawQr
    : /^[A-Za-z0-9+/=]+$/.test(rawQr)
      ? `data:image/png;base64,${rawQr}`
      : '';
  if (Number(cgiResult.body?.code) !== 0 || Number(req?.code) !== 0
    || !/^[A-Za-z0-9_-]{32,256}$/.test(qrcodeID)
    || !qrimg || qrimg.length > MAX_QR_IMAGE_BYTES * 1.4) {
    throw new HttpError(502, 'LOGIN_QR_CREATE_FAILED', 'QQ 音乐登录二维码创建失败，请稍后重试。');
  }
  const expiresIn = Number(data.expiresIn);
  return {
    ok: true,
    type: 'mobile',
    qrimg,
    qrcodeID,
    device,
    expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 300,
  };
}

function readText(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function readAccountId(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() && value.trim() !== '0') return value.trim();
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  }
  return '';
}

// Login responses have appeared both flat and nested under data/credential
// style objects. Collect the first value for each known field breadth-first
// so a nested musickey is not mistaken for a failed exchange.
function collectLoginFields(payload) {
  const fields = {};
  const queue = [{ value: payload, depth: 0 }];
  const seen = new Set();
  while (queue.length) {
    const { value, depth } = queue.shift();
    if (!value || typeof value !== 'object' || depth > 4 || seen.has(value)) continue;
    seen.add(value);
    if (!Array.isArray(value)) {
      for (const [name, fieldValue] of Object.entries(value)) {
        if (!(name in fields) && (typeof fieldValue === 'string' || typeof fieldValue === 'number')) {
          fields[name] = fieldValue;
        }
      }
    }
    for (const child of Object.values(value)) {
      if (child && typeof child === 'object') queue.push({ value: child, depth: depth + 1 });
    }
  }
  return fields;
}

function mergeLoginCookies(cookieMap, payload, guid, knownMusicid = '') {
  const source = collectLoginFields(payload);
  const musickey = readText(source.musickey || source.qm_keyst || source.qqmusic_key);
  if (musickey) {
    cookieMap.set('qm_keyst', musickey);
    cookieMap.set('qqmusic_key', musickey);
    cookieMap.set('musickey', musickey);
  }
  const musicid = readAccountId(source.str_musicid, source.musicid, source.uin, knownMusicid);
  if (musicid) {
    cookieMap.set('uin', musicid);
    cookieMap.set('qqmusic_uin', musicid);
    cookieMap.set('musicid', musicid);
  }
  const encryptUin = readText(source.encryptUin ?? source.encrypt_uin ?? source.euin);
  if (encryptUin) {
    cookieMap.set('euin', encryptUin);
    cookieMap.set('encryptUin', encryptUin);
  }
  for (const name of ['refresh_token', 'refresh_key', 'openid', 'access_token']) {
    const value = readText(source[name]);
    if (value) cookieMap.set(name, value);
  }
  const loginType = readText(source.loginType ?? source.tmeLoginType) || '6';
  cookieMap.set('tmeLoginType', loginType);
  for (const name of ['expired_at', 'keyExpiresIn', 'musickeyCreateTime']) {
    const value = Number(source[name]);
    if (Number.isFinite(value) && value > 0) cookieMap.set(name, String(value));
  }
  cookieMap.set('guid', guid);

  const expiredAt = Number(source.expired_at);
  const keyExpiresIn = Number(source.keyExpiresIn);
  const expiresAt = Number.isFinite(expiredAt) && expiredAt > 0
    ? (expiredAt > 1e12 ? expiredAt : expiredAt * 1000)
    : Number.isFinite(keyExpiresIn) && keyExpiresIn > 0
      ? Date.now() + keyExpiresIn * 1000
      : undefined;
  return { expiresAt, code: Number(source.code) };
}

function loginFailureMessage(code) {
  let message;
  if ([104400, 104401, 1000].includes(code)) message = '登录授权已失效或已被使用，请刷新二维码重新确认。';
  else if (code === 104604) message = 'QQ 音乐登录请求过于频繁，请稍后再试。';
  else if (code === 20279) message = '该账号登录设备数量已达上限，请先在 QQ 音乐中退出不用的设备。';
  else if ([20277, 20278, 20450].includes(code)) message = '该账号当前被 QQ 音乐限制登录，请稍后再试或改用手动 Cookie。';
  else message = 'QQ 音乐没有返回可用的登录凭证，请刷新二维码重试。';
  return Number.isFinite(code) && code !== 0 ? `${message}（code=${code}）` : message;
}

function cookieFromMap(cookieMap) {
  return normalizeCookie(
    OUTPUT_COOKIE_NAMES
      .filter((name) => cookieMap.has(name))
      .map((name) => `${name}=${cookieMap.get(name)}`)
      .join('; '),
  );
}

async function finishLogin(cgiResult, guid, knownMusicid, extraCookies = {}) {
  if (!cgiResult.ok) return cgiResult;
  const cookieMap = parseSetCookieLines(cgiResult.setCookies);
  for (const name of PUSHED_COOKIE_NAMES) {
    const value = readText(extraCookies?.[name]);
    if (value && value.length <= 1024 && !/[;\s]/.test(value) && !cookieMap.has(name)) {
      cookieMap.set(name, value);
    }
  }
  const req = cgiResult.body?.req_0;
  const merged = mergeLoginCookies(cookieMap, cgiResult.body, guid, knownMusicid);
  const musickey = cookieMap.get('qm_keyst') || cookieMap.get('qqmusic_key') || cookieMap.get('musickey') || '';
  const uin = readAccountId(cookieMap.get('uin'), cookieMap.get('qqmusic_uin'), cookieMap.get('musicid'), knownMusicid);
  if (!musickey || !uin) {
    const rawCode = [merged.code, Number(req?.code), Number(cgiResult.body?.code)]
      .find((code) => Number.isFinite(code) && code !== 0);
    return { ok: false, status: 'failed', message: loginFailureMessage(rawCode) };
  }
  if (!cookieMap.has('uin')) cookieMap.set('uin', uin);
  if (!cookieMap.has('qqmusic_uin')) cookieMap.set('qqmusic_uin', uin);
  if (!cookieMap.has('musicid')) cookieMap.set('musicid', uin);
  if (!cookieMap.has('qm_keyst')) cookieMap.set('qm_keyst', musickey);
  if (!cookieMap.has('qqmusic_key')) cookieMap.set('qqmusic_key', musickey);
  if (!cookieMap.has('musickey')) cookieMap.set('musickey', musickey);
  const cookie = cookieFromMap(cookieMap);
  try {
    await verifyQQLogin(cookie);
  } catch {
    return {
      ok: false,
      status: 'failed',
      message: '已在 QQ 音乐确认，但登录校验未通过，凭证没有保存。请刷新二维码重试，或改用手动 Cookie。',
    };
  }
  return { ok: true, status: 'success', message: '登录成功，Cookie 已保存到当前浏览器。', cookie, expiresAt: merged.expiresAt };
}

async function tryPushedCookie(musicid, token, guid, pushed) {
  const cookieMap = new Map([
    ['uin', musicid],
    ['qqmusic_uin', musicid],
    ['musicid', musicid],
    ['qm_keyst', token],
    ['qqmusic_key', token],
    ['musickey', token],
    ['tmeLoginType', '6'],
    ['guid', guid],
  ]);
  for (const name of PUSHED_COOKIE_NAMES) {
    const value = readText(pushed?.[name]);
    if (value && value.length <= 1024 && !/[;\s]/.test(value) && !cookieMap.has(name)) {
      cookieMap.set(name, value);
    }
  }
  const cookie = cookieFromMap(cookieMap);
  try {
    await verifyQQLogin(cookie);
  } catch {
    return null;
  }
  return { ok: true, status: 'success', message: '登录成功，Cookie 已保存到当前浏览器。', cookie };
}

export async function checkQrLogin(body) {
  validateMobileType(body);
  const { qrcodeID, device } = validateMobileSession(body);
  if (body?.event !== 'cookies') {
    return { status: 'waiting', message: '等待在 QQ 音乐里确认，或用另一台设备扫码…' };
  }
  const musicid = readAccountId(body?.musicid);
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  if (!/^\d{5,20}$/.test(musicid) || !/^[A-Za-z0-9._~%+/=-]{8,1024}$/.test(token)) {
    throw new HttpError(400, 'INVALID_LOGIN_SESSION', 'QQ 音乐确认消息不完整，请刷新二维码重试。');
  }
  const pushed = body?.pushed && typeof body.pushed === 'object' ? body.pushed : {};
  const cgiResult = await callLoginCgi(
    'music.login.LoginServer',
    'Login',
    {
      musicid: '__MUSICID_RAW__',
      qrCodeID: qrcodeID,
      token,
    },
    {
      // Exchange with the same device/session identity that created the QR
      // code. The pushed token goes only in param.token: putting it in
      // comm.qq/authst or a Cookie header makes Login reject it (10006).
      comm: androidComm(device, { tmeLoginType: '6' }),
      rawMusicid: musicid,
    },
  );
  const finished = await finishLogin(cgiResult, device.guid, musicid, pushed);
  if (finished.ok) return finished;
  // The MQTT cookies payload sometimes already carries a usable key. Only
  // save it after the same login verification used for exchanged cookies.
  const direct = await tryPushedCookie(musicid, token, device.guid, pushed);
  return direct || { status: finished.status, message: finished.message };
}

