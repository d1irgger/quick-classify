// QQ Music same-device login confirmation link.
//
// The URL contains a short-lived login-session identifier. Keep it in
// memory only: callers must not log it, persist it, or send it to third
// parties.

const QQ_MUSIC_PACKAGE = 'com.tencent.qqmusic';

function parseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) return null;
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
}

function hasOnlyParams(url, allowed) {
  const keys = [...url.searchParams.keys()];
  return keys.length === allowed.length
    && allowed.every((key) => url.searchParams.getAll(key).length === 1);
}

export function buildQqMusicConfirmUrl(qrcodeID) {
  if (typeof qrcodeID !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(qrcodeID)) return '';
  return `https://y.qq.com/m/client/qr_code_login/authorize.html?qrcode_id=${encodeURIComponent(qrcodeID)}`;
}

export function normalizeQqMusicConfirmUrl(raw, expectedQrcodeID = '') {
  const url = parseUrl(raw);
  if (!url
    || url.protocol !== 'https:'
    || url.hostname !== 'y.qq.com'
    || url.pathname !== '/m/client/qr_code_login/authorize.html'
    || url.username
    || url.password
    || url.port
    || url.hash
    || !hasOnlyParams(url, ['qrcode_id'])) {
    return '';
  }
  const qrcodeID = url.searchParams.get('qrcode_id') || '';
  if (expectedQrcodeID && qrcodeID !== expectedQrcodeID) return '';
  return buildQqMusicConfirmUrl(qrcodeID);
}

export function buildQqMusicOpenUrl(rawConfirmUrl, expectedQrcodeID = '', sourceUrl = '') {
  const confirmUrl = normalizeQqMusicConfirmUrl(rawConfirmUrl, expectedQrcodeID);
  if (!confirmUrl) return '';
  const params = { url: confirmUrl, _from_outside: '1' };
  let url = `qqmusic://qq.com/ui/openUrl?p=${encodeURIComponent(JSON.stringify(params))}`;
  const source = parseUrl(sourceUrl);
  if (source && ['https:', 'http:'].includes(source.protocol) && !source.username && !source.password) {
    url += `&source=${encodeURIComponent(source.href)}`;
  }
  return url;
}

export function buildAndroidIntentUrl(rawConfirmUrl, expectedQrcodeID = '', sourceUrl = '') {
  const confirmUrl = normalizeQqMusicConfirmUrl(rawConfirmUrl, expectedQrcodeID);
  const openUrl = buildQqMusicOpenUrl(confirmUrl, expectedQrcodeID, sourceUrl);
  if (!confirmUrl || !openUrl) return '';
  const schemeUrl = new URL(openUrl);
  return `intent://${schemeUrl.host}${schemeUrl.pathname}${schemeUrl.search}`
    + '#Intent;action=android.intent.action.VIEW;scheme=qqmusic;'
    + `package=${QQ_MUSIC_PACKAGE};S.browser_fallback_url=${encodeURIComponent(confirmUrl)};end`;
}
