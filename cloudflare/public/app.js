import {
  buildAndroidIntentUrl,
  buildQqMusicConfirmUrl,
} from './login-links.js';
import { connectMobileQrMqtt } from './mobile-mqtt.js';

const THIRTY_SECONDS = 30;
const CLIMAX_LENGTHS = [15, 20, 30];
const ANALYSIS_VERSION = 'energy-v1';
const STORE = {
  mode: 'qms.mode',
  climaxLength: 'qms.climaxLength',
  volume: 'qms.volume',
  lastVolume: 'qms.lastVolume',
  qqCookie: 'quick-classify.qqCookie.v1',
  classify: 'quick-classify.classify.v3',
  lastPlaylistTid: 'quick-classify.lastPlaylistTid.v1',
};

const $ = (id) => document.getElementById(id);
const audio = $('audio');
const entryView = $('entryView');
const playerView = $('playerView');
const playlistSelect = $('playlistSelect');
const refreshPlaylistsBtn = $('refreshPlaylistsBtn');
const loadForm = $('loadForm');
const loadBtn = $('loadBtn');
const loadBtnLabel = $('loadBtnLabel');
const entryHint = $('entryHint');
const playlistThumb = $('playlistThumb');
const playlistCover = $('playlistCover');
const playlistTitle = $('playlistTitle');
const playlistCreator = $('playlistCreator');
const playlistCount = $('playlistCount');
const trackList = $('trackList');
const queueSub = $('queueSub');
const trackPosition = $('trackPosition');
const trackName = $('trackName');
const trackArtists = $('trackArtists');
const trackAlbum = $('trackAlbum');
const albumArt = $('albumArt');
const albumCover = $('albumCover');
const clipBadge = $('clipBadge');
const modeSwitch = $('modeSwitch');
const segBtns = Array.from(modeSwitch.querySelectorAll('.seg-btn'));
const lengthWrap = $('lengthWrap');
const climaxLengthSelect = $('climaxLength');
const elapsedEl = $('elapsed');
const clipInfoEl = $('clipInfo');
const clipDurationEl = $('clipDuration');
const progressEl = $('progress');
const prevBtn = $('prevBtn');
const nextBtn = $('nextBtn');
const playBtn = $('playBtn');
const volumeBtn = $('volumeBtn');
const volumeSlider = $('volumeSlider');
const volumeValue = $('volumeValue');
const statusBar = $('statusBar');
const playerPanelEl = document.querySelector('.player-panel');
const workspaceEl = document.querySelector('.workspace');
const shortcutsEl = document.querySelector('.shortcuts');
const statusText = $('statusText');
const errorPanel = $('errorPanel');
const errorText = $('errorText');
const errorAccountBtn = $('errorAccountBtn');
const errorRetryBtn = $('errorRetryBtn');
const classifySettingsBtn = $('classifySettingsBtn');
const mobileClassifyBtn = $('mobileClassifyBtn');
const classifyPanel = $('classifyPanel');
const nowPlaying = $('nowPlaying');
const classifySettingsSlot = $('classifySettingsSlot');
const changePlaylistBtn = $('changePlaylistBtn');
const changePlaylistMenu = $('changePlaylistMenu');
const changePlaylistList = $('changePlaylistList');
const changePlaylistStatus = $('changePlaylistStatus');
const changePlaylistRefreshBtn = $('changePlaylistRefreshBtn');
const classifyPanelHead = document.querySelector('.classify-panel-head');
const controlsEl = document.querySelector('.controls');
const classifyList = $('classifyList');
const classifyShortcutHint = $('classifyShortcutHint');
const classifyFeedback = document.querySelector('.classify-feedback');
const classifyStatusText = $('classifyStatusText');
const classifyRetryBtn = $('classifyRetryBtn');
const classifyModal = $('classifyModal');
const classifyTitle = $('classifyTitle');
const classifyModalDesc = document.querySelector('#classifyModal .modal-desc');
const classifyForm = $('classifyForm');
const loadTargetsBtn = $('loadTargetsBtn');
const classifyCookieBtn = $('classifyCookieBtn');
const classifySelectors = $('classifySelectors');
const classifyModalNote = $('classifyModalNote');
const addClassifyRowBtn = $('addClassifyRowBtn');
const classifyCapacity = $('classifyCapacity');
const saveClassifyBtn = $('saveClassifyBtn');
const clearLocalDataBtn = $('clearLocalDataBtn');
const cookieModal = $('cookieModal');
const cookieForm = $('cookieForm');
const cookieInput = $('cookieInput');
const cookieNote = $('cookieNote');
const cookieSaveBtn = $('cookieSaveBtn');
const cookieClearBtn = $('cookieClearBtn');
const qrLoginImg = $('qrLoginImg');
const qrLoginPlaceholder = $('qrLoginPlaceholder');
const qrLoginStatus = $('qrLoginStatus');
const qrRefreshBtn = $('qrRefreshBtn');
const qrSaveLink = $('qrSaveLink');
const qrOpenAppLink = $('qrOpenAppLink');
const qrOpenFallbackLink = $('qrOpenFallbackLink');
const qrCopyConfirmBtn = $('qrCopyConfirmBtn');
const qrOpenStatus = $('qrOpenStatus');
const qrHelp = $('qrHelp');
const manualCookieDetails = $('manualCookieDetails');
const toastEl = $('toast');

class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

function loadSetting(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function saveSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function removeSetting(key) {
  try {
    localStorage.removeItem(key);
  } catch {}
}

function getQQCookie() {
  return loadSetting(STORE.qqCookie, '').trim();
}

function qqApiHeaders(extra = {}) {
  const headers = { ...extra };
  const cookie = getQQCookie();
  if (cookie) headers['X-QQ-Cookie'] = cookie;
  return headers;
}

function clearAudioBlobCache() {
  for (const entry of state.audioBlobCache.values()) {
    if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
  }
  state.audioBlobCache.clear();
  state.objectUrl = null;
}

const savedMode = loadSetting(STORE.mode, 'thirty');
const savedLength = Number(loadSetting(STORE.climaxLength, '20'));
const savedVolume = Number(loadSetting(STORE.volume, '80'));
const savedLastVolume = Number(loadSetting(STORE.lastVolume, '80'));
const initialVolume = Number.isFinite(savedVolume) ? Math.max(0, Math.min(100, Math.round(savedVolume))) : 80;

const state = {
  playlist: null,
  index: 0,
  mode: savedMode === 'climax' ? 'climax' : 'thirty',
  climaxLength: CLIMAX_LENGTHS.includes(savedLength) ? savedLength : 20,
  volume: initialVolume,
  lastVolume: Number.isFinite(savedLastVolume) && savedLastVolume > 0 ? Math.max(1, Math.min(100, Math.round(savedLastVolume))) : 80,
  status: 'empty',
  error: null,
  clip: null,
  view: 'entry',
  hasCookie: Boolean(loadSetting(STORE.qqCookie, '')),
  cookieVersion: 0,
  audioBlobCache: new Map(),
  busyLoad: false,
  lastLoadFailed: false,
  lastPlaylistInput: '',
  accountPlaylists: { items: [], loading: false, loaded: false, error: '', authError: false, generation: 0, abortController: null, favoritesAvailable: true },
  playToken: 0,
  playAbort: null,
  rafId: 0,
  objectUrl: null,
  audioContext: null,
  activeRow: null,
  rowButtons: [],
  rowTagEls: new Map(),
  classify: {
    loaded: false,
    configured: false,
    targets: [],
    assignments: [],
    pending: 0,
    notified: new Map(),
    submitError: '',
    options: [],
    drafts: [],
    capturingIndex: -1,
    modalLoading: false,
    tileSignature: '',
    fitFrame: 0,
  },
  loadingText: '',
  analysisText: '',
  toastTimer: 0,
  previousFocus: null,
  loginQr: {
    session: null,
    generation: 0,
    abortController: null,
    saved: false,
    active: false,
    confirmUrl: '',
    confirmState: 'idle',
    openedApp: false,
    mobileSocket: null,
    mobileReconnectTimer: 0,
    mobileExpiryTimer: 0,
    mobileExchanging: false,
    mobileTerminal: false,
  },
};

/* ------------------------------ general helpers ------------------------------ */

function formatTime(value, { round = false } = {}) {
  const raw = Number(value);
  const safe = Number.isFinite(raw) && raw > 0 ? raw : 0;
  const whole = round ? Math.round(safe) : Math.floor(safe + 1e-6);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function currentTrack() {
  return state.playlist?.songs?.[state.index] || null;
}

function abortError() {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function showToast(message) {
  window.clearTimeout(state.toastTimer);
  toastEl.hidden = true;
  void toastEl.offsetWidth;
  toastEl.textContent = message;
  toastEl.hidden = false;
  state.toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 3200);
}

async function toAppError(res) {
  let info = null;
  try {
    info = await res.json();
  } catch {}
  const detail = info?.error;
  return new AppError(detail?.code || `HTTP_${res.status}`, detail?.message || `请求失败（HTTP ${res.status}）。`);
}

/* ------------------------------ views and controls ------------------------------ */

function showEntryView() {
  state.view = 'entry';
  playerView.hidden = true;
  entryView.hidden = false;
}

function showPlayerView() {
  state.view = 'player';
  entryView.hidden = true;
  playerView.hidden = false;
  schedulePlayerFit();
  scheduleClassifyFit();
}

function setEntryHint(text, kind = '') {
  entryHint.textContent = text;
  if (kind) entryHint.dataset.kind = kind;
  else delete entryHint.dataset.kind;
}

function setEntryLoading(loading) {
  loadBtn.classList.toggle('loading', loading);
  renderAccountPlaylistPicker();
}

function accountPlaylistLabel(item) {
  const source = item.source === 'favorite' ? '收藏 · ' : '';
  const count = Number.isFinite(Number(item.songCount)) && item.songCount !== null ? `（${Number(item.songCount)} 首）` : '';
  return `${source}${item.name}${count}`;
}

function renderChangePlaylistMenu() {
  const picker = state.accountPlaylists;
  changePlaylistList.replaceChildren();
  for (const item of picker.items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'change-playlist-item';
    btn.setAttribute('role', 'option');
    const current = item.value === state.lastPlaylistInput;
    btn.classList.toggle('current', current);
    btn.setAttribute('aria-selected', String(current));
    const name = document.createElement('span');
    name.textContent = `${item.source === 'favorite' ? '收藏 · ' : ''}${item.name}`;
    const meta = document.createElement('small');
    meta.textContent = current ? '当前' : Number.isFinite(Number(item.songCount)) && item.songCount !== null ? `${Number(item.songCount)} 首` : '';
    btn.append(name, meta);
    btn.addEventListener('click', () => {
      setChangePlaylistOpen(false);
      if (!current) void loadPlaylist(item.value, { stayInPlayer: true });
    });
    changePlaylistList.append(btn);
  }
  changePlaylistStatus.textContent = !state.hasCookie
    ? '请先扫码登录'
    : picker.loading
      ? '正在读取账号歌单…'
      : picker.error
        ? picker.error
        : picker.loaded && !picker.items.length
          ? '没有可读取的歌单'
          : picker.items.length && !picker.favoritesAvailable
            ? '收藏歌单暂时没读到，可点刷新重试'
            : '';
  changePlaylistRefreshBtn.disabled = picker.loading || state.busyLoad;
  changePlaylistRefreshBtn.textContent = picker.loading ? '刷新中…' : '刷新';
}

function setChangePlaylistOpen(open) {
  changePlaylistMenu.hidden = !open;
  changePlaylistBtn.setAttribute('aria-expanded', String(Boolean(open)));
  if (open) renderChangePlaylistMenu();
}

function renderAccountPlaylistPicker() {
  const picker = state.accountPlaylists;
  const selected = playlistSelect.value || loadSetting(STORE.lastPlaylistTid, '');
  playlistSelect.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  if (!state.hasCookie) placeholder.textContent = '请先扫码登录';
  else if (picker.loading) placeholder.textContent = '正在读取账号歌单…';
  else if (picker.error) placeholder.textContent = '歌单列表读取失败';
  else if (picker.loaded && !picker.items.length) placeholder.textContent = '没有可读取的歌单';
  else placeholder.textContent = '请选择歌单';
  playlistSelect.append(placeholder);
  for (const item of picker.items) {
    const option = document.createElement('option');
    option.value = item.value;
    option.textContent = accountPlaylistLabel(item);
    playlistSelect.append(option);
  }
  if (selected && picker.items.some((item) => item.value === selected)) playlistSelect.value = selected;
  else if (picker.items.length === 1) playlistSelect.value = picker.items[0].value;

  playlistSelect.disabled = !state.hasCookie || picker.loading || state.busyLoad || !picker.items.length;
  refreshPlaylistsBtn.disabled = picker.loading || state.busyLoad;
  refreshPlaylistsBtn.textContent = picker.loading ? '刷新中…' : '刷新列表';
  loadBtn.disabled = state.busyLoad || picker.loading;
  loadBtnLabel.textContent = state.busyLoad
    ? '读取中…'
    : !state.hasCookie
      ? '扫码登录'
      : picker.authError
        ? '重新扫码登录'
        : picker.error
          ? '重新读取列表'
        : picker.loaded && !picker.items.length
          ? '刷新歌单列表'
          : '读取歌单';
  renderChangePlaylistMenu();
}

function resetAccountPlaylistPicker({ clearSelection = false } = {}) {
  const picker = state.accountPlaylists;
  picker.generation += 1;
  if (picker.abortController) picker.abortController.abort();
  picker.abortController = null;
  picker.items = [];
  picker.loading = false;
  picker.loaded = false;
  picker.error = '';
  picker.authError = false;
  picker.favoritesAvailable = true;
  if (clearSelection) removeSetting(STORE.lastPlaylistTid);
  renderAccountPlaylistPicker();
  if (!state.hasCookie) setEntryHint('扫码登录后，这里会自动显示你的自建歌单、「我喜欢」和收藏歌单。', '');
}

async function refreshAccountPlaylists({ preferredValue = '' } = {}) {
  const picker = state.accountPlaylists;
  if (!state.hasCookie || !getQQCookie()) {
    resetAccountPlaylistPicker();
    return [];
  }
  const generation = ++picker.generation;
  const cookieVersion = state.cookieVersion;
  const cookie = getQQCookie();
  if (picker.abortController) picker.abortController.abort();
  const controller = new AbortController();
  picker.abortController = controller;
  picker.loading = true;
  picker.error = '';
  picker.authError = false;
  renderAccountPlaylistPicker();
  setEntryHint('正在读取你的账号歌单…', 'loading');
  try {
    let res;
    try {
      res = await fetch('/api/account/playlists', { headers: qqApiHeaders(), signal: controller.signal });
    } catch (err) {
      if (err?.name === 'AbortError') return [];
      throw new AppError('ONLINE_SERVICE', '连接线上服务失败，请检查网络后点“刷新列表”重试。');
    }
    if (!res.ok) throw await toAppError(res);
    const data = await res.json();
    if (generation !== picker.generation || cookieVersion !== state.cookieVersion || cookie !== getQQCookie()) return [];
    picker.items = Array.isArray(data?.playlists)
      ? data.playlists.filter((item) => item && typeof item.value === 'string' && item.value && typeof item.name === 'string' && item.name)
      : [];
    picker.favoritesAvailable = data?.favoritesAvailable !== false;
    picker.loaded = true;
    picker.loading = false;
    picker.abortController = null;
    const preferred = preferredValue || state.lastPlaylistInput || loadSetting(STORE.lastPlaylistTid, '');
    if (preferred && picker.items.some((item) => item.value === preferred)) {
      playlistSelect.value = preferred;
      saveSetting(STORE.lastPlaylistTid, preferred);
    }
    renderAccountPlaylistPicker();
    if (!picker.items.length) {
      setEntryHint('账号里没有可读取的歌单。请先在 QQ 音乐创建歌单或收藏歌曲，再点“刷新列表”。', 'error');
    } else if (!picker.favoritesAvailable) {
      setEntryHint(`已读取 ${picker.items.length} 个歌单；收藏歌单暂时没读到，可稍后刷新列表。`, 'success');
    } else {
      setEntryHint(`已读取 ${picker.items.length} 个账号歌单，选择后点“读取歌单”开始预览。`, 'success');
    }
    return picker.items;
  } catch (err) {
    if (generation !== picker.generation || cookieVersion !== state.cookieVersion || cookie !== getQQCookie()) return [];
    picker.items = [];
    picker.loaded = false;
    picker.loading = false;
    picker.abortController = null;
    picker.error = err?.message || '读取账号歌单失败，请稍后重试。';
    picker.authError = ['COOKIE_REQUIRED', 'COOKIE_INCOMPLETE', 'QQ_LOGIN_INVALID', 'QQ_AUTH_FAILED'].includes(err?.code);
    renderAccountPlaylistPicker();
    setEntryHint(picker.authError
      ? `${picker.error} 请点下方“重新扫码登录”，或点“刷新列表”重试。`
      : `${picker.error} 可点“刷新列表”重试。`, 'error');
    return [];
  }
}

function updateAccountUI() {
  classifyCookieBtn.textContent = state.hasCookie ? '重新扫码登录 / 清除 Cookie' : '打开扫码登录';
  renderAccountPlaylistPicker();
  updateClassifyUI();
}

const MAX_CLASSIFY_TARGETS = 6;
const HOTKEY_ORDER = [...'1234567890'].map((char) => `Digit${char}`).concat([...'QWERTYUIOPASDFGHJKLZXCVBN'].map((char) => `Key${char}`));

function normalizeHotkeyCode(code) {
  if (typeof code !== 'string') return '';
  if (/^Numpad[0-9]$/.test(code)) return `Digit${code.slice(-1)}`;
  if (/^(Digit[0-9]|Key[A-Z])$/.test(code)) return code;
  return '';
}

function hotkeyLabel(code) {
  const normalized = normalizeHotkeyCode(code);
  if (/^Digit[0-9]$/.test(normalized)) return normalized.slice(5);
  if (/^Key[A-Z]$/.test(normalized)) return normalized.slice(3);
  return '';
}

function nextAvailableHotkey(usedCodes) {
  return HOTKEY_ORDER.find((code) => !usedCodes.has(code)) || '';
}

function classifyTarget(targetId) {
  return state.classify.targets.find((target) => target.id === String(targetId)) || null;
}

function makeLocalId(prefix) {
  const random = window.crypto?.randomUUID ? window.crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

function normalizeLocalTarget(value) {
  if (!value || typeof value !== 'object') return null;
  const id = typeof value.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value.id) ? value.id : makeLocalId('t');
  const tid = String(value.tid || '').trim();
  const dirId = Number(value.dirId);
  const name = String(value.name || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const hotkey = normalizeHotkeyCode(value.hotkey);
  if (!/^\d+$/.test(tid) || !Number.isInteger(dirId) || dirId <= 0 || dirId >= 200 || !name || !hotkey || hotkey === 'KeyM') return null;
  return {
    id, tid, dirId, name, hotkey,
    songCount: value.songCount === null || value.songCount === undefined || !Number.isFinite(Number(value.songCount)) ? null : Math.max(0, Number(value.songCount)),
    assignedCount: 0, pendingCount: 0, failedCount: 0, hotkeyLabel: hotkeyLabel(hotkey),
  };
}

function normalizeLocalAssignment(value) {
  if (!value || typeof value !== 'object') return null;
  const target = normalizeLocalTarget({ ...value.target, id: value.targetId, hotkey: 'Digit1' });
  const item = {
    id: String(value.id || '').slice(0, 80),
    targetId: String(value.targetId || '').slice(0, 80),
    mid: String(value.mid || '').slice(0, 64),
    mediaMid: String(value.mediaMid || value.mid || '').slice(0, 64),
    songId: Number(value.songId),
    name: String(value.name || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    artists: String(value.artists || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    target: target ? { tid: target.tid, dirId: target.dirId, name: target.name } : null,
    status: ['pending', 'success', 'failed'].includes(value.status) ? value.status : 'failed',
    error: value.error ? String(value.error).slice(0, 500) : null,
    errorCode: value.errorCode ? String(value.errorCode).slice(0, 80) : null,
    changed: typeof value.changed === 'boolean' ? value.changed : null,
    attempts: Math.max(1, Number(value.attempts) || 1),
    createdAt: Number(value.createdAt) || Date.now(),
    updatedAt: Number(value.updatedAt) || Date.now(),
  };
  if (!item.id || !item.targetId || !item.mid || !Number.isSafeInteger(item.songId) || item.songId <= 0 || !item.target) return null;
  return item;
}

function refreshLocalClassifyCounts() {
  state.classify.configured = state.classify.targets.length > 0;
  state.classify.pending = state.classify.assignments.filter((entry) => entry.status === 'pending').length;
  for (const target of state.classify.targets) {
    const relevant = state.classify.assignments.filter((entry) => entry.targetId === target.id && entry.target.tid === target.tid);
    target.assignedCount = new Set(relevant.filter((entry) => entry.status === 'success').map((entry) => entry.mid)).size;
    target.pendingCount = relevant.filter((entry) => entry.status === 'pending').length;
    target.failedCount = relevant.filter((entry) => entry.status === 'failed').length;
    target.hotkeyLabel = hotkeyLabel(target.hotkey);
  }
}

function persistLocalClassifyState() {
  // Keep enough history for de-duplication and counts without letting
  // localStorage grow forever. Failed/pending records are never pruned here.
  if (state.classify.assignments.length > 3000) {
    const keep = [];
    let successKept = 0;
    for (const entry of [...state.classify.assignments].reverse()) {
      if (entry.status === 'success') {
        successKept += 1;
        if (successKept > 2000) continue;
      }
      keep.push(entry);
    }
    state.classify.assignments = keep.reverse();
  }
  refreshLocalClassifyCounts();
  saveSetting(STORE.classify, JSON.stringify({
    version: 3,
    targets: state.classify.targets.map(({ id, tid, dirId, name, songCount, hotkey }) => ({ id, tid, dirId, name, songCount, hotkey })),
    assignments: state.classify.assignments,
  }));
}

function loadLocalClassifyState() {
  let parsed = null;
  try { parsed = JSON.parse(loadSetting(STORE.classify, '') || 'null'); } catch {}
  const targets = [];
  const usedHotkeys = new Set();
  const usedTids = new Set();
  for (const value of Array.isArray(parsed?.targets) ? parsed.targets : []) {
    if (targets.length >= MAX_CLASSIFY_TARGETS) break;
    const target = normalizeLocalTarget(value);
    if (!target || usedHotkeys.has(target.hotkey) || usedTids.has(target.tid)) continue;
    usedHotkeys.add(target.hotkey);
    usedTids.add(target.tid);
    targets.push(target);
  }
  const assignments = (Array.isArray(parsed?.assignments) ? parsed.assignments : [])
    .map(normalizeLocalAssignment)
    .filter(Boolean);
  let interrupted = false;
  for (const entry of assignments) {
    if (entry.status === 'pending') {
      entry.status = 'failed';
      entry.errorCode = 'INTERRUPTED';
      entry.error = '页面刷新或关闭时写入尚未完成，结果未知。请先在 QQ 音乐核对，再决定是否重试。';
      entry.updatedAt = Date.now();
      interrupted = true;
    }
  }
  state.classify.loaded = true;
  state.classify.targets = targets;
  state.classify.assignments = assignments;
  state.classify.tileSignature = '';
  refreshLocalClassifyCounts();
  if (interrupted) persistLocalClassifyState();
}

let classifyWriteChain = Promise.resolve();

async function processClassifyWrite(entry) {
  try {
    if (!getQQCookie()) throw new AppError('COOKIE_REQUIRED', '当前浏览器没有 QQ Cookie，请重新填入后重试。');
    let res;
    try {
      res = await fetch('/api/classify/assign', {
        method: 'POST',
        headers: qqApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          target: entry.target,
          track: { mid: entry.mid, mediaMid: entry.mediaMid, songId: entry.songId, name: entry.name, artists: entry.artists },
        }),
      });
    } catch {
      throw new AppError('ONLINE_SERVICE', '连接线上服务失败，请检查网络后重试。');
    }
    if (!res.ok) throw await toAppError(res);
    const data = await res.json();
    entry.status = 'success';
    entry.changed = typeof data.changed === 'boolean' ? data.changed : null;
    entry.error = null;
    entry.errorCode = null;
    showToast(`已加入「${entry.target.name}」 · ${entry.name}`);
  } catch (err) {
    entry.status = 'failed';
    entry.errorCode = err?.code || 'WRITE_FAILED';
    entry.error = err?.message || '写入歌单失败。';
    showToast(`归类到「${entry.target.name}」失败，可在快捷分类卡片点「重试」`);
  }
  entry.updatedAt = Date.now();
  persistLocalClassifyState();
  updateRowTags();
  updateClassifyUI();
}

function enqueueClassifyWrite(entry) {
  classifyWriteChain = classifyWriteChain.then(() => processClassifyWrite(entry)).catch(() => {});
  return classifyWriteChain;
}

function scheduleClassifyFit() {
  if (state.classify.fitFrame) return;
  state.classify.fitFrame = window.requestAnimationFrame(() => {
    state.classify.fitFrame = 0;
    fitClassifyTiles();
  });
}

function fitClassifyTiles() {
  const tiles = Array.from(classifyList.querySelectorAll('.classify-tile'));
  if (!tiles.length) {
    classifyList.style.removeProperty('--classify-tile-size');
    classifyList.style.removeProperty('--classify-tile-width');
    workspaceEl.style.removeProperty('--classify-col-width');
    return;
  }
  const count = tiles.length;
  const gap = count <= 3 ? 12 : count === 4 ? 10 : count === 5 ? 8 : 6;
  const stacked = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 1023px)').matches;
  const mobileDock = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 820px)').matches;
  if (mobileDock) {
    classifyList.style.setProperty('--classify-gap', '8px');
    classifyList.style.removeProperty('--classify-tile-size');
    classifyList.style.removeProperty('--classify-tile-width');
    workspaceEl.style.removeProperty('--classify-col-width');
    return;
  }
  classifyList.style.setProperty('--classify-gap', `${gap}px`);
  const cs = getComputedStyle(classifyList);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  let height;
  let width;
  if (stacked) {
    // Stacked cards have no fixed height: taller rounded cards span the available inner width.
    const stackedHeights = { 1: 176, 2: 168, 3: 160, 4: 148, 5: 136, 6: 124 };
    height = stackedHeights[count] || 124;
    width = classifyList.clientWidth > 0 ? Math.floor(classifyList.clientWidth - padX) : height;
    width = Math.max(width, height);
    workspaceEl.style.removeProperty('--classify-col-width');
  } else {
    // The shared desktop card height determines each row height; rows then widen to fill the outer card's content box.
    const caps = { 1: 168, 2: 160, 3: 152, 4: 144, 5: 130, 6: 116 };
    height = caps[count] || 116;
    const listHeight = classifyList.clientHeight;
    const listWidth = classifyList.clientWidth;
    if (listHeight <= 0 || listWidth <= 0) return;
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const availH = listHeight - padY;
    const availW = listWidth - padX;
    if (availH > 0) height = Math.min(height, Math.floor((availH - gap * (count - 1)) / count));
    if (availW > 0) height = Math.min(height, Math.floor(availW));
    height = Math.max(44, height);
    // Keep enough room for header controls, then use that whole outer width for the rounded playlist cards.
    const panelWidth = Math.min(232, Math.max(178, Math.ceil(height) + 64));
    workspaceEl.style.setProperty('--classify-col-width', `${panelWidth}px`);
    width = Math.max(height, panelWidth - padX - 2);
  }
  height = Math.max(44, height);
  width = Math.max(height, width);
  classifyList.style.setProperty('--classify-tile-size', `${height}px`);
  classifyList.style.setProperty('--classify-tile-width', `${width}px`);
}

function updateClassifyShortcutHint() {
  const labels = state.classify.targets.map((target) => target.hotkeyLabel || hotkeyLabel(target.hotkey)).filter(Boolean);
  const nodes = labels.slice(0, MAX_CLASSIFY_TARGETS).map((label) => {
    const key = document.createElement('kbd');
    key.textContent = label;
    return key;
  });
  nodes.push(document.createTextNode(labels.length ? ' 归类并下一首' : '设置目标歌单与快捷键后即可归类'));
  classifyShortcutHint.replaceChildren(...nodes);
}

function setMobileClassifyOpen(open) {
  playerView.classList.toggle('classify-open', Boolean(open));
  mobileClassifyBtn.setAttribute('aria-expanded', String(Boolean(open)));
}

function renderClassifyTiles() {
  const targets = state.classify.targets;
  const signature = JSON.stringify([state.hasCookie, targets.map((target) => [target.id, target.name, target.hotkey, target.assignedCount, target.pendingCount])]);
  if (signature === state.classify.tileSignature) return;
  state.classify.tileSignature = signature;
  updateClassifyShortcutHint();
  classifyList.dataset.count = String(targets.length);
  if (!targets.length) {
    classifyList.replaceChildren();
    classifyList.style.removeProperty('--classify-tile-size');
    workspaceEl.style.removeProperty('--classify-col-width');
    return;
  }
  const fragment = document.createDocumentFragment();
  targets.forEach((target, index) => {
    const label = target.hotkeyLabel || hotkeyLabel(target.hotkey);
    const count = Number(target.assignedCount) || 0;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `classify-tile slot-${(index % 6) + 1}`;
    button.dataset.targetId = target.id;
    button.dataset.hotkey = target.hotkey;
    if (!state.hasCookie) button.classList.add('needs-auth');
    if (target.pendingCount > 0) button.classList.add('is-pending');
    button.title = `按 ${label}：把当前歌曲加入「${target.name}」并自动切下一首\n已确认加入 ${count} 首${target.pendingCount ? `，正在写入 ${target.pendingCount} 首` : ''}`;
    button.setAttribute('aria-label', `快捷键 ${label}：加入「${target.name}」，已确认加入 ${count} 首，点击可分类当前歌曲`);
    const glyph = document.createElement('span');
    glyph.className = 'classify-tile-glyph';
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = Array.from(target.name.trim())[0] || '♪';
    const key = document.createElement('kbd');
    key.className = 'classify-tile-key';
    key.textContent = label;
    key.title = `加入快捷键 ${label}`;
    const caption = document.createElement('span');
    caption.className = 'classify-tile-caption';
    const name = document.createElement('span');
    name.className = 'classify-tile-name';
    name.textContent = target.name;
    const countEl = document.createElement('span');
    countEl.className = 'classify-tile-count';
    countEl.append(document.createTextNode('已加 '), Object.assign(document.createElement('strong'), { textContent: String(count) }), document.createTextNode(' 首'));
    caption.append(name, countEl);
    button.append(glyph, key, caption);
    button.addEventListener('click', () => { setMobileClassifyOpen(false); void classifyCurrent(target.id); });
    fragment.append(button);
  });
  classifyList.replaceChildren(fragment);
  scheduleClassifyFit();
}

function updateRowTags() {
  const tagsByMid = new Map();
  for (const entry of state.classify.assignments) {
    if (entry.status !== 'success') continue;
    const target = classifyTarget(entry.targetId);
    if (!target) continue;
    const index = state.classify.targets.findIndex((item) => item.id === target.id);
    if (!tagsByMid.has(entry.mid)) tagsByMid.set(entry.mid, new Map());
    tagsByMid.get(entry.mid).set(target.id, {
      order: index,
      label: target.hotkeyLabel || hotkeyLabel(target.hotkey),
      color: (index % 6) + 1,
      name: target.name,
    });
  }
  for (const [mid, containers] of state.rowTagEls) {
    const tags = [...(tagsByMid.get(mid)?.values() || [])].sort((a, b) => a.order - b.order);
    for (const container of containers) {
      container.replaceChildren();
      for (const tagInfo of tags) {
        const tag = document.createElement('span');
        tag.className = `row-tag slot-${tagInfo.color}`;
        tag.textContent = tagInfo.label;
        tag.title = `已加入「${tagInfo.name}」`;
        container.append(tag);
      }
    }
  }
}

function updateClassifyUI() {
  renderClassifyTiles();
  let text = '';
  let tone = '';
  let failedLatest = null;
  const relevant = state.classify.assignments;
  const pending = Number(state.classify.pending) || 0;
  if (pending > 0) {
    const task = [...relevant].reverse().find((entry) => entry.status === 'pending');
    tone = 'pending';
    text = `正在写入「${task?.target?.name || 'QQ 音乐歌单'}」…（${pending} 首待完成）`;
  } else {
    const failures = relevant.filter((entry) => entry.status === 'failed');
    if (failures.length) {
      failedLatest = failures[failures.length - 1];
      tone = 'error';
      text = `写入「${failedLatest.target.name}」失败：${failedLatest.error || '未知错误'}`;
    } else if (state.classify.submitError) {
      tone = 'error';
      text = `写入失败：${state.classify.submitError}`;
    } else if (!state.hasCookie) {
      text = state.classify.configured ? '当前浏览器还没有登录，扫码登录后预览与归类才能写入 QQ 音乐' : '扫码登录并设置目标歌单，预览时点按目标即可归类';
      tone = state.classify.configured ? 'pending' : '';
    } else if (!state.classify.configured) {
      text = '还没有目标歌单，请点分类区「设置」添加歌单并自定义快捷键';
    } else {
      const success = [...relevant].reverse().find((entry) => entry.status === 'success');
      if (success) {
        tone = 'success';
        text = `已加入「${success.target.name}」 · ${success.name}`;
      } else {
        const labels = state.classify.targets.map((target) => target.hotkeyLabel || hotkeyLabel(target.hotkey)).join(' / ');
        text = `按 ${labels} 分类并切到下一首`;
      }
    }
  }
  classifyFeedback.dataset.state = tone;
  classifyStatusText.textContent = text;
  classifyStatusText.title = text;
  classifyRetryBtn.hidden = !failedLatest;
  if (failedLatest) classifyRetryBtn.dataset.id = failedLatest.id;
  else delete classifyRetryBtn.dataset.id;
}


function applyClassifyState() {
  refreshLocalClassifyCounts();
  updateRowTags();
  updateClassifyUI();
}

function refreshClassifyState() {
  applyClassifyState();
}

function advanceAfterClassification() {
  const songs = state.playlist?.songs || [];
  if (state.index >= songs.length - 1) return false;
  state.index += 1;
  updateTrackUI('smooth');
  void playCurrent();
  return true;
}

async function classifyCurrent(targetId) {
  if (state.view !== 'player' || !state.playlist) return;
  const target = classifyTarget(targetId);
  if (!target?.tid) {
    showToast('请先添加并保存目标歌单与快捷键');
    void openClassifyModal();
    return;
  }
  if (!state.hasCookie) {
    showToast('写入 QQ 音乐前请先扫码登录');
    openCookieModal();
    return;
  }
  const track = currentTrack();
  if (!track) return;
  if (!track.songId) {
    showToast('QQ 音乐没有提供这首歌的数字歌曲 ID，无法写入歌单');
    return;
  }
  const label = target.hotkeyLabel || hotkeyLabel(target.hotkey);
  state.classify.submitError = '';
  const previous = [...state.classify.assignments].reverse().find((entry) => entry.targetId === target.id && entry.mid === track.mid && entry.target.tid === target.tid);
  if (previous && (previous.status === 'pending' || previous.status === 'success')) {
    showToast(previous.status === 'success' ? `「${track.name}」已经在「${target.name}」中了` : `「${track.name}」正在写入「${target.name}」…`);
    advanceAfterClassification();
    return;
  }
  let entry;
  if (previous?.status === 'failed') {
    entry = previous;
    entry.status = 'pending';
    entry.error = null;
    entry.errorCode = null;
    entry.attempts += 1;
    entry.updatedAt = Date.now();
    entry.mediaMid = track.mediaMid || track.mid;
    entry.songId = track.songId;
    entry.name = track.name;
    entry.artists = track.artists;
    entry.target = { tid: target.tid, dirId: target.dirId, name: target.name };
  } else {
    entry = {
      id: makeLocalId('a'), targetId: target.id, mid: track.mid, mediaMid: track.mediaMid || track.mid,
      songId: track.songId, name: track.name, artists: track.artists,
      target: { tid: target.tid, dirId: target.dirId, name: target.name },
      status: 'pending', error: null, errorCode: null, changed: null,
      attempts: 1, createdAt: Date.now(), updatedAt: Date.now(),
    };
    state.classify.assignments.push(entry);
  }
  persistLocalClassifyState();
  updateRowTags();
  updateClassifyUI();
  const advanced = advanceAfterClassification();
  showToast(`快捷键 ${label} → 归类到「${target.name}」${advanced ? ' · 已切到下一首' : ' · 正在提交'}`);
  void enqueueClassifyWrite(entry);
}

async function retryClassifyTask() {
  const id = classifyRetryBtn.dataset.id;
  if (!id) return;
  if (!state.hasCookie) {
    showToast('请先重新扫码登录 QQ 音乐');
    openCookieModal();
    return;
  }
  const entry = state.classify.assignments.find((item) => item.id === id);
  if (!entry) return;
  const target = classifyTarget(entry.targetId);
  if (!target || target.tid !== entry.target.tid) {
    showToast('目标歌单已经更换或移除，请重新按快捷键分类当前歌曲');
    return;
  }
  if (entry.status === 'pending' || entry.status === 'success') return;
  state.classify.submitError = '';
  entry.status = 'pending';
  entry.error = null;
  entry.errorCode = null;
  entry.attempts += 1;
  entry.updatedAt = Date.now();
  persistLocalClassifyState();
  updateClassifyUI();
  showToast('已重新提交，正在写入 QQ 音乐歌单…');
  void enqueueClassifyWrite(entry);
}

function setClassifyNote(text, ok = false) {
  classifyModalNote.textContent = text;
  classifyModalNote.classList.toggle('ok', Boolean(ok));
}

function updateSaveClassifyState() {
  const drafts = Array.isArray(state.classify.drafts) ? state.classify.drafts : [];
  const hasOptions = state.classify.options.length > 0;
  const hotkeys = drafts.map((draft) => normalizeHotkeyCode(draft.hotkey));
  const tids = drafts.map((draft) => draft.tid);
  const complete = drafts.length >= 1 && drafts.length <= MAX_CLASSIFY_TARGETS && hasOptions
    && drafts.every((draft, index) => Boolean(draft.tid) && hotkeys[index] && hotkeys[index] !== 'KeyM')
    && new Set(hotkeys).size === drafts.length && new Set(tids).size === drafts.length;
  saveClassifyBtn.disabled = state.classify.modalLoading || !complete;
  addClassifyRowBtn.disabled = state.classify.modalLoading || !hasOptions || drafts.length >= MAX_CLASSIFY_TARGETS;
  addClassifyRowBtn.querySelector('span').textContent = drafts.length >= MAX_CLASSIFY_TARGETS ? '已达 6 个上限' : '增加一个歌单';
  classifyCapacity.textContent = drafts.length ? `${drafts.length} / ${MAX_CLASSIFY_TARGETS} 个歌单` : '';
}

function updateClassifySettingsCopy() {
  const mobile = window.matchMedia('(max-width: 820px)').matches;
  classifyTitle.textContent = mobile ? '分类歌单' : '目标歌单与快捷键';
  classifyModalDesc.textContent = mobile
    ? '选择最多 6 个分类歌单。播放时点“分类”，再点列表里的歌单，当前歌曲就会写入那里并自动下一首。'
    : '选择最多 6 个分类歌单，并为每个歌单设置快捷键。点快捷键按钮后按一个字母或数字即可修改；M 已用于切换播放模式，不能占用。';
  saveClassifyBtn.textContent = mobile ? '保存分类歌单' : '保存歌单与快捷键';
  classifySettingsBtn.title = mobile ? '设置分类歌单' : '设置目标歌单与快捷键';
  classifySettingsBtn.setAttribute('aria-label', classifySettingsBtn.title);
}

function renderClassifyEditor() {
  updateClassifySettingsCopy();
  const drafts = state.classify.drafts;
  const options = state.classify.options;
  const hasOptions = options.length > 0;
  const fragment = document.createDocumentFragment();
  drafts.forEach((draft, index) => {
    const color = (index % 6) + 1;
    const row = document.createElement('div');
    row.className = 'classify-edit-row';
    row.dataset.index = String(index);
    const badge = document.createElement('span');
    badge.className = `classify-num slot-${color}`;
    badge.textContent = String(index + 1);
    badge.title = `第 ${index + 1} 个目标`;
    const select = document.createElement('select');
    select.className = 'classify-playlist-select';
    select.dataset.index = String(index);
    select.disabled = !hasOptions || state.classify.modalLoading;
    select.setAttribute('aria-label', `第 ${index + 1} 个目标的 QQ 音乐歌单`);
    select.append(new Option(hasOptions ? '选择目标歌单…' : '请先扫码登录并读取歌单', ''));
    if (hasOptions) {
      for (const playlist of options) {
        const suffix = playlist.songCount !== null && playlist.songCount !== undefined ? ` · ${playlist.songCount} 首` : '';
        select.append(new Option(`${playlist.name}${suffix}`, playlist.tid));
      }
      if (draft.tid && options.some((item) => item.tid === draft.tid)) select.value = draft.tid;
      else draft.tid = '';
    } else if (draft.tid) {
      const existing = draft.id ? classifyTarget(draft.id) : null;
      if (existing) {
        select.append(new Option(existing.name, existing.tid));
        select.value = existing.tid;
      }
    }
    select.addEventListener('change', () => {
      draft.tid = select.value;
      state.classify.capturingIndex = -1;
      const chosen = drafts.map((item) => item.tid).filter(Boolean);
      if (new Set(chosen).size !== chosen.length) setClassifyNote('同一个 QQ 音乐歌单只能绑定一次，请为这一行换一个歌单。');
      else if (draft.tid) setClassifyNote(`第 ${index + 1} 个目标已选择「${draft.name || options.find((item) => item.tid === draft.tid)?.name || ''}」，保存后生效。`, true);
      updateSaveClassifyState();
    });
    const capture = document.createElement('button');
    capture.type = 'button';
    capture.className = 'hotkey-capture-btn';
    capture.dataset.index = String(index);
    capture.disabled = !hasOptions || state.classify.modalLoading;
    const capturing = state.classify.capturingIndex === index;
    capture.classList.toggle('capturing', capturing);
    const captureText = document.createElement('span');
    captureText.className = 'hotkey-capture-text';
    captureText.textContent = capturing ? '请按键…' : '快捷键';
    const key = document.createElement('kbd');
    key.textContent = capturing ? '…' : draft.hotkey ? hotkeyLabel(draft.hotkey) : '?';
    capture.append(captureText, key);
    capture.title = capturing ? '请按一个字母或数字；Esc 取消' : `点击后按一个字母或数字修改加入快捷键（当前 ${hotkeyLabel(draft.hotkey) || '未设置'}）`;
    capture.setAttribute('aria-label', capturing ? `正在修改第 ${index + 1} 个歌单的快捷键，请按键` : `第 ${index + 1} 个歌单的加入快捷键是 ${hotkeyLabel(draft.hotkey) || '未设置'}，点击修改`);
    capture.addEventListener('click', () => {
      if (state.classify.modalLoading || !state.classify.options.length) return;
      const coarsePointer = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      if (coarsePointer) {
        const entered = window.prompt(`输入第 ${index + 1} 个歌单的快捷键（单个字母或数字，M 除外）`, hotkeyLabel(draft.hotkey));
        if (entered === null) return;
        const value = entered.trim().toUpperCase();
        const code = /^[0-9]$/.test(value) ? `Digit${value}` : /^[A-Z]$/.test(value) ? `Key${value}` : '';
        if (!code) {
          setClassifyNote('请输入单个字母或数字作为加入快捷键。');
          return;
        }
        if (code === 'KeyM') {
          setClassifyNote('M 已用于切换播放模式，请换一个键。');
          return;
        }
        const duplicate = drafts.findIndex((item, itemIndex) => itemIndex !== index && normalizeHotkeyCode(item.hotkey) === code);
        if (duplicate >= 0) {
          setClassifyNote(`快捷键 ${hotkeyLabel(code)} 已用于第 ${duplicate + 1} 个歌单，请换一个。`);
          return;
        }
        draft.hotkey = code;
        state.classify.capturingIndex = -1;
        renderClassifyEditor();
        setClassifyNote(`已将第 ${index + 1} 个歌单的快捷键设为 ${hotkeyLabel(code)}，保存后生效。`, true);
        return;
      }
      state.classify.capturingIndex = index;
      renderClassifyEditor();
      setClassifyNote(`正在修改第 ${index + 1} 个歌单的快捷键：请按一个字母或数字，Esc 取消。`, true);
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'classify-remove-btn';
    remove.dataset.index = String(index);
    remove.disabled = drafts.length <= 1 || state.classify.modalLoading;
    remove.textContent = '×';
    remove.title = drafts.length <= 1 ? '至少保留一个目标歌单' : '移除此目标歌单';
    remove.setAttribute('aria-label', `移除第 ${index + 1} 个目标歌单`);
    remove.addEventListener('click', () => {
      if (state.classify.modalLoading || state.classify.drafts.length <= 1) return;
      state.classify.drafts.splice(index, 1);
      state.classify.capturingIndex = -1;
      renderClassifyEditor();
      setClassifyNote(`已移除一个目标，保存后生效。当前 ${state.classify.drafts.length} / ${MAX_CLASSIFY_TARGETS} 个歌单。`, true);
    });
    row.append(badge, select, capture, remove);
    fragment.append(row);
  });
  classifySelectors.replaceChildren(fragment);
  updateSaveClassifyState();
  if (state.classify.capturingIndex >= 0) {
    const activeCapture = classifySelectors.querySelector(`.hotkey-capture-btn[data-index="${state.classify.capturingIndex}"]`);
    window.requestAnimationFrame(() => activeCapture?.focus());
  }
}

function handleHotkeyCapture(event) {
  const index = state.classify.capturingIndex;
  if (index < 0 || classifyModal.hidden) return false;
  event.preventDefault();
  if (event.key === 'Escape') {
    state.classify.capturingIndex = -1;
    renderClassifyEditor();
    setClassifyNote('已取消修改快捷键。', true);
    return true;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) {
    setClassifyNote('不支持组合键，请直接按单个字母或数字。');
    return true;
  }
  const code = normalizeHotkeyCode(event.code);
  if (!code) {
    setClassifyNote('请按单个字母或数字作为加入快捷键。');
    return true;
  }
  if (code === 'KeyM') {
    setClassifyNote('M 已用于切换播放模式，请换一个键。');
    return true;
  }
  const duplicate = state.classify.drafts.findIndex((draft, draftIndex) => draftIndex !== index && normalizeHotkeyCode(draft.hotkey) === code);
  if (duplicate >= 0) {
    setClassifyNote(`快捷键 ${hotkeyLabel(code)} 已用于第 ${duplicate + 1} 个歌单，请换一个。`);
    return true;
  }
  const draft = state.classify.drafts[index];
  if (!draft) {
    state.classify.capturingIndex = -1;
    return true;
  }
  draft.hotkey = code;
  state.classify.capturingIndex = -1;
  renderClassifyEditor();
  setClassifyNote(`已将第 ${index + 1} 个歌单的加入快捷键设为 ${hotkeyLabel(code)}，保存后生效。`, true);
  window.requestAnimationFrame(() => classifySelectors.querySelector(`.hotkey-capture-btn[data-index="${index}"]`)?.focus());
  return true;
}

function addOneClassifyTarget() {
  if (state.classify.modalLoading) return;
  if (!state.classify.options.length) {
    setClassifyNote('请先填入 Cookie 并读取你的 QQ 音乐歌单。');
    return;
  }
  if (state.classify.drafts.length >= MAX_CLASSIFY_TARGETS) {
    setClassifyNote(`最多可以添加 ${MAX_CLASSIFY_TARGETS} 个目标歌单。`);
    return;
  }
  const hotkey = nextAvailableHotkey(new Set(state.classify.drafts.map((draft) => normalizeHotkeyCode(draft.hotkey)).filter(Boolean)));
  if (!hotkey) {
    setClassifyNote('没有可自动分配的快捷键了，请先修改已有快捷键。');
    return;
  }
  state.classify.drafts.push({ id: null, tid: '', hotkey });
  state.classify.capturingIndex = -1;
  renderClassifyEditor();
  setClassifyNote(`已增加第 ${state.classify.drafts.length} 个歌单，默认快捷键 ${hotkeyLabel(hotkey)}。请选择目标歌单并保存。`, true);
  const selects = classifySelectors.querySelectorAll('select');
  window.requestAnimationFrame(() => selects[selects.length - 1]?.focus());
}

async function loadClassifyTargets() {
  if (state.classify.modalLoading) return;
  if (!state.hasCookie) {
    setClassifyNote('请先扫码登录 QQ 音乐，再读取你的歌单。');
    renderClassifyEditor();
    return;
  }
  state.classify.modalLoading = true;
  loadTargetsBtn.disabled = true;
  loadTargetsBtn.textContent = '正在读取…';
  updateSaveClassifyState();
  setClassifyNote('正在读取你账号里自己创建的普通歌单…', true);
  try {
    let res;
    try {
      res = await fetch('/api/classify/targets', { headers: qqApiHeaders() });
    } catch {
      throw new AppError('ONLINE_SERVICE', '连接线上服务失败，请检查网络后重试。');
    }
    if (!res.ok) throw await toAppError(res);
    const data = await res.json();
    state.classify.options = Array.isArray(data.playlists) ? data.playlists : [];
    for (const draft of state.classify.drafts) {
      if (!state.classify.options.some((item) => item.tid === draft.tid)) draft.tid = '';
    }
    if (!state.classify.options.length) {
      setClassifyNote('没有找到你本人创建的普通歌单。请先在 QQ 音乐里创建空歌单，再点「重新读取我的歌单」。');
    } else {
      const selectedCount = state.classify.drafts.filter((draft) => draft.tid).length;
      setClassifyNote(`已读取 ${state.classify.options.length} 个自建歌单，当前已选 ${selectedCount} 个目标。可以点「增加一个歌单」，或点击「快捷键」修改按键。`, true);
    }
  } catch (err) {
    state.classify.options = [];
    setClassifyNote(err?.message || '读取歌单列表失败，请稍后重试。');
  } finally {
    state.classify.modalLoading = false;
    loadTargetsBtn.disabled = false;
    loadTargetsBtn.textContent = '重新读取我的歌单';
    renderClassifyEditor();
  }
}

async function openClassifyModal() {
  if (!cookieModal.hidden) closeCookieModal();
  state.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  state.classify.capturingIndex = -1;
  state.classify.options = [];
  state.classify.modalLoading = false;
  state.classify.drafts = state.classify.targets.length
    ? state.classify.targets.map((target) => ({ id: target.id, tid: target.tid, hotkey: normalizeHotkeyCode(target.hotkey) || 'Digit1' }))
    : [{ id: null, tid: '', hotkey: 'Digit1' }];
  setClassifyNote('');
  classifyModal.hidden = false;
  document.body.classList.add('modal-open');
  loadTargetsBtn.textContent = '读取我的歌单';
  if (!state.hasCookie) {
    loadTargetsBtn.disabled = true;
    renderClassifyEditor();
    setClassifyNote('请先扫码登录 QQ 音乐。登录 Cookie 用于读取你的自建歌单并执行写入。');
    window.requestAnimationFrame(() => classifyCookieBtn.focus());
    return;
  }
  loadTargetsBtn.disabled = false;
  renderClassifyEditor();
  window.requestAnimationFrame(() => loadTargetsBtn.focus());
  await loadClassifyTargets();
}

function closeClassifyModal() {
  if (classifyModal.hidden) return;
  state.classify.capturingIndex = -1;
  classifyModal.hidden = true;
  if (cookieModal.hidden) document.body.classList.remove('modal-open');
  setClassifyNote('');
  if (state.previousFocus && document.contains(state.previousFocus)) state.previousFocus.focus();
}

async function saveClassifyTargets(event) {
  event.preventDefault();
  if (state.classify.modalLoading) return;
  const drafts = state.classify.drafts;
  if (!state.classify.options.length) {
    setClassifyNote('请先扫码登录并读取歌单，再选择目标。');
    return;
  }
  if (!drafts.length || drafts.length > MAX_CLASSIFY_TARGETS) {
    setClassifyNote(`请保留至少 1 个、最多 ${MAX_CLASSIFY_TARGETS} 个目标歌单。`);
    return;
  }
  if (drafts.some((draft) => !draft.tid)) {
    setClassifyNote('还有目标行没有选择 QQ 音乐歌单，请选择后再保存。');
    return;
  }
  const hotkeys = drafts.map((draft) => normalizeHotkeyCode(draft.hotkey));
  if (hotkeys.some((code) => !code || code === 'KeyM')) {
    setClassifyNote('每个歌单都需要一个字母或数字快捷键，M 留给播放模式，请点击快捷键重新设置。');
    return;
  }
  if (new Set(hotkeys).size !== drafts.length) {
    setClassifyNote('多个歌单使用了相同的加入快捷键，请确保每个快捷键唯一。');
    return;
  }
  if (new Set(drafts.map((draft) => draft.tid)).size !== drafts.length) {
    setClassifyNote('同一个 QQ 音乐歌单只能绑定一次，请为重复行换一个歌单。');
    return;
  }
  if (state.classify.pending > 0) {
    setClassifyNote('还有歌曲正在写入，请等待完成后再修改目标歌单或快捷键。');
    return;
  }
  state.classify.capturingIndex = -1;
  state.classify.modalLoading = true;
  saveClassifyBtn.disabled = true;
  saveClassifyBtn.textContent = '保存中…';
  try {
    const usedIds = new Set();
    const saved = drafts.map((draft, index) => {
      const playlist = state.classify.options.find((item) => item.tid === draft.tid);
      if (!playlist) throw new AppError('TARGET_INVALID', '选择的歌单不在你本人创建的普通歌单中，请重新读取歌单列表。');
      let id = draft.id && classifyTarget(draft.id) && !usedIds.has(draft.id) ? draft.id : makeLocalId('t');
      while (usedIds.has(id)) id = makeLocalId('t');
      usedIds.add(id);
      return normalizeLocalTarget({
        id, tid: playlist.tid, dirId: playlist.dirId, name: playlist.name,
        songCount: playlist.songCount, hotkey: hotkeys[index],
      });
    });
    state.classify.targets = saved;
    state.classify.tileSignature = '';
    persistLocalClassifyState();
    state.classify.modalLoading = false;
    applyClassifyState();
    closeClassifyModal();
    showToast(`已保存 ${saved.length} 个归类目标到当前浏览器：预览时按快捷键即可实时归类`);
  } catch (err) {
    setClassifyNote(err?.message || '保存失败，请稍后重试。');
    classifyForm.classList.remove('shake');
    void classifyForm.offsetWidth;
    classifyForm.classList.add('shake');
  } finally {
    state.classify.modalLoading = false;
    saveClassifyBtn.textContent = '保存歌单与快捷键';
    if (!classifyModal.hidden) renderClassifyEditor();
    else updateSaveClassifyState();
  }
}

function updateVolumeUI() {

  const volume = state.volume;
  volumeSlider.value = String(volume);
  volumeSlider.style.setProperty('--vol', `${volume}%`);
  volumeSlider.setAttribute('aria-valuetext', `${volume}%`);
  volumeValue.textContent = `${volume}%`;
  volumeBtn.dataset.muted = String(volume === 0);
  volumeBtn.setAttribute('aria-pressed', String(volume === 0));
  volumeBtn.setAttribute('aria-label', volume === 0 ? '取消静音' : '静音');
  volumeBtn.title = volume === 0 ? '恢复音量' : '静音';
}

function setVolume(value) {
  const volume = Math.max(0, Math.min(100, Math.round(Number(value))));
  if (!Number.isFinite(volume)) return;
  state.volume = volume;
  if (volume > 0) state.lastVolume = volume;
  audio.volume = volume / 100;
  updateVolumeUI();
  saveSetting(STORE.volume, String(volume));
  if (volume > 0) saveSetting(STORE.lastVolume, String(volume));
}

function toggleMute() {
  if (state.volume > 0) {
    setVolume(0);
    return;
  }
  const restore = state.lastVolume > 0 ? state.lastVolume : 80;
  setVolume(restore);
}

function updateModeUI() {
  for (const btn of segBtns) {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  lengthWrap.hidden = state.mode !== 'climax';
  climaxLengthSelect.value = String(state.climaxLength);
  clipBadge.textContent = state.mode === 'climax' ? '高潮' : '30 秒';
}

function renderIdleTimeline() {
  const track = currentTrack();
  const busy = state.status === 'loading' || state.status === 'analyzing';
  const thirtyTotal = Math.min(THIRTY_SECONDS, Math.max(0.1, track?.duration || THIRTY_SECONDS));
  let total;
  if (state.mode === 'thirty') {
    total = thirtyTotal;
    clipInfoEl.textContent = `原曲 0:00–${formatTime(total, { round: true })}`;
  } else {
    total = Math.min(state.climaxLength, Math.max(0.1, track?.duration || state.climaxLength));
    clipInfoEl.textContent = busy ? '正在定位高潮…' : '原曲位置：等待分析';
  }
  elapsedEl.textContent = formatTime(0);
  clipDurationEl.textContent = formatTime(total, { round: true });
  progressEl.max = String(total);
  progressEl.value = '0';
  progressEl.style.setProperty('--pct', '0%');
}

function renderClipTimeline(clip, elapsed = 0) {
  const total = Math.max(0.1, clip.end - clip.start);
  clipInfoEl.textContent = `原曲 ${formatTime(clip.start, { round: true })}–${formatTime(clip.end, { round: true })}`;
  clipDurationEl.textContent = formatTime(total, { round: true });
  progressEl.max = String(total);
  updateProgress(elapsed, total);
}

function updateProgress(elapsed, total) {
  const safe = Math.max(0, Math.min(total, elapsed));
  elapsedEl.textContent = formatTime(safe);
  progressEl.value = safe.toFixed(2);
  progressEl.setAttribute('aria-valuetext', `${formatTime(safe)} / ${formatTime(total, { round: true })}`);
  const pct = total > 0 ? Math.max(0, Math.min(100, (safe / total) * 100)) : 0;
  progressEl.style.setProperty('--pct', `${pct.toFixed(2)}%`);
}

function updateTransportUI() {
  const status = state.status;
  playBtn.dataset.state = status;
  const busy = status === 'loading' || status === 'analyzing';
  playBtn.setAttribute('aria-label', status === 'playing' ? '暂停' : busy ? '取消加载' : status === 'paused' ? '继续播放' : '播放');
  playBtn.title = status === 'playing' ? '暂停（空格）' : busy ? '取消加载' : '播放（空格）';
  const count = state.playlist?.songs?.length || 0;
  prevBtn.disabled = !state.playlist || state.index <= 0;
  nextBtn.disabled = !state.playlist || state.index >= count - 1;
  progressEl.disabled = !(state.clip && (status === 'playing' || status === 'paused'));

  statusBar.classList.toggle('busy', busy);
  statusBar.hidden = status === 'error';
  shortcutsEl.hidden = status === 'error';
  const messages = {
    empty: '准备就绪',
    ready: '准备就绪 · 按空格开始快速预览',
    loading: state.loadingText || '正在缓冲预览音频…',
    analyzing: state.analysisText || '正在分析整首歌曲，定位高潮片段…',
    playing: '正在预览 · 可按快捷键实时归类，播完自动下一首',
    paused: '已暂停 · 按空格继续预览',
    ended: '歌单已经预览完 · 点击任意歌曲可以重播',
    error: '',
  };
  statusText.textContent = messages[status] ?? '';

  const showError = status === 'error' && Boolean(state.error);
  errorPanel.hidden = !showError;
  if (showError) {
    errorText.textContent = state.error.message;
    errorAccountBtn.textContent = state.hasCookie ? '更新账号连接' : '连接账号';
  }
  playerPanelEl.classList.toggle('has-error', showError);
  schedulePlayerFit();
}

const FIT_CLASSES = ['fit-tight', 'fit-tighter', 'fit-mini'];
let fitRaf = 0;

function playerContentOverflows() {
  const style = getComputedStyle(playerPanelEl);
  const limit = playerPanelEl.getBoundingClientRect().bottom - parseFloat(style.borderBottomWidth || '0');
  for (const child of playerPanelEl.children) {
    if (child.hidden) continue;
    const childStyle = getComputedStyle(child);
    if (childStyle.display === 'none' || childStyle.position === 'absolute' || childStyle.position === 'fixed') continue;
    if (child.getBoundingClientRect().bottom > limit + 0.5) return true;
  }
  return false;
}

function fitPlayerPanel() {
  playerPanelEl.classList.remove(...FIT_CLASSES);
  playerPanelEl.scrollTop = 0;
  if (state.view !== 'player' || playerPanelEl.clientHeight <= 0) return;
  for (const cls of FIT_CLASSES) {
    if (!playerContentOverflows()) break;
    playerPanelEl.classList.add(cls);
  }
  playerPanelEl.scrollTop = 0;
}

function schedulePlayerFit() {
  if (fitRaf) return;
  fitRaf = window.requestAnimationFrame(() => {
    fitRaf = 0;
    fitPlayerPanel();
  });
}

/* ------------------------------ playlist and queue ------------------------------ */

function setPlaylistCover(data) {
  if (!data.cover) {
    playlistThumb.classList.add('no-cover');
    playlistCover.hidden = true;
    playlistCover.removeAttribute('src');
    return;
  }
  playlistThumb.classList.add('no-cover');
  playlistCover.hidden = false;
  playlistCover.onload = () => playlistThumb.classList.remove('no-cover');
  playlistCover.onerror = () => playlistThumb.classList.add('no-cover');
  playlistCover.src = data.cover;
  if (playlistCover.complete && playlistCover.naturalWidth > 0) playlistThumb.classList.remove('no-cover');
}

function renderPlaylist() {
  const data = state.playlist;
  playlistTitle.textContent = data.title;
  playlistCreator.textContent = data.creator || 'QQ 音乐用户';
  playlistCount.textContent = `${data.songCount} 首`;
  setPlaylistCover(data);

  trackList.replaceChildren();
  state.rowButtons = [];
  state.rowTagEls = new Map();
  state.activeRow = null;
  const fragment = document.createDocumentFragment();
  data.songs.forEach((song, index) => {
    const item = document.createElement('li');
    item.className = 'track-item';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'track-row';
    btn.dataset.index = String(index);
    const idx = document.createElement('span');
    idx.className = 'row-index';
    idx.textContent = String(index + 1).padStart(2, '0');
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('span');
    name.className = 'row-name';
    name.textContent = song.name;
    const artist = document.createElement('span');
    artist.className = 'row-artist';
    artist.textContent = song.artists || '未知歌手';
    main.append(name, artist);
    const duration = document.createElement('span');
    duration.className = 'row-duration';
    duration.textContent = song.duration > 0 ? formatTime(song.duration, { round: true }) : '--:--';
    const tags = document.createElement('span');
    tags.className = 'row-tags';
    const end = document.createElement('span');
    end.className = 'row-end';
    end.append(tags, duration);
    btn.append(idx, main, end);
    item.append(btn);
    fragment.append(item);
    state.rowButtons.push(btn);
    if (!state.rowTagEls.has(song.mid)) state.rowTagEls.set(song.mid, []);
    state.rowTagEls.get(song.mid).push(tags);
  });
  trackList.append(fragment);
  updateRowTags();
}

function setAlbumCover(track) {
  if (!track.albumMid) {
    albumArt.classList.add('no-cover');
    albumCover.hidden = true;
    albumCover.dataset.mid = '';
    delete albumCover.dataset.url;
    albumCover.removeAttribute('src');
    return;
  }
  const url = `https://y.qq.com/music/photo_new/T002R300x300M000${encodeURIComponent(track.albumMid)}.jpg?max_age=2592000`;
  if (albumCover.dataset.url === url && albumCover.complete && albumCover.naturalWidth > 0) {
    albumArt.classList.remove('no-cover');
    return;
  }
  albumArt.classList.add('no-cover');
  albumCover.hidden = false;
  albumCover.dataset.mid = track.mid;
  albumCover.dataset.url = url;
  albumCover.src = url;
  if (albumCover.complete && albumCover.naturalWidth > 0) albumArt.classList.remove('no-cover');
}

function scrollActiveIntoView(behavior = 'smooth') {
  const row = state.rowButtons[state.index];
  if (!row || state.view !== 'player') return;
  const viewHeight = trackList.clientHeight;
  if (viewHeight <= 0) return;
  const viewTop = trackList.scrollTop;
  const listRect = trackList.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const rowTop = rowRect.top - listRect.top + viewTop;
  const rowBottom = rowTop + rowRect.height;
  const pad = 10;
  let target = null;
  if (rowTop < viewTop + pad) target = Math.max(0, rowTop - pad);
  else if (rowBottom > viewTop + viewHeight - pad) target = Math.min(trackList.scrollHeight - viewHeight, rowBottom - viewHeight + pad);
  if (target !== null) trackList.scrollTo({ top: target, behavior });
}

function updateTrackUI(scrollBehavior = 'smooth') {
  const track = currentTrack();
  if (!track) return;
  trackPosition.textContent = `第 ${state.index + 1} 首 / 共 ${state.playlist.songCount} 首`;
  trackName.textContent = track.name;
  trackArtists.textContent = track.artists || '未知歌手';
  trackAlbum.textContent = track.album ? `专辑 · ${track.album}` : '';
  queueSub.textContent = `共 ${state.playlist.songCount} 首 · 当前第 ${state.index + 1} 首`;
  setAlbumCover(track);

  if (state.activeRow) {
    state.activeRow.classList.remove('active');
    state.activeRow.removeAttribute('aria-current');
  }
  const row = state.rowButtons[state.index];
  if (row) {
    row.classList.add('active');
    row.setAttribute('aria-current', 'true');
    state.activeRow = row;
  }
  renderIdleTimeline();
  updateTransportUI();
  scrollActiveIntoView(scrollBehavior);
}

/* ------------------------------ playback lifecycle ------------------------------ */

function cancelRaf() {
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
}

function startRaf() {
  cancelRaf();
  const loop = () => {
    state.rafId = 0;
    if (state.status !== 'playing') return;
    handleTick();
    if (state.status === 'playing') state.rafId = requestAnimationFrame(loop);
  };
  state.rafId = requestAnimationFrame(loop);
}

function revokeObjectUrl() {
  // Blob URLs are owned by audioBlobCache and revoked on cache eviction or
  // credential change; invalidating one playback attempt must not break reuse.
  state.objectUrl = null;
}

function invalidatePlayback() {
  state.playToken += 1;
  if (state.playAbort) {
    state.playAbort.abort();
    state.playAbort = null;
  }
  cancelRaf();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  revokeObjectUrl();
  state.clip = null;
}

function beginAttempt() {
  invalidatePlayback();
  const controller = new AbortController();
  state.playAbort = controller;
  state.status = 'loading';
  state.error = null;
  state.clip = null;
  state.loadingText = '正在获取播放地址…';
  state.analysisText = '正在分析整首歌曲，定位高潮片段…';
  return { token: state.playToken, signal: controller.signal };
}

function isCurrent(token, signal) {
  return token === state.playToken && !signal.aborted;
}

function handleTick() {
  if (state.status !== 'playing' || !state.clip) return;
  const total = Math.max(0.1, state.clip.end - state.clip.start);
  const now = Number.isFinite(audio.currentTime) ? audio.currentTime : state.clip.start;
  const elapsed = Math.max(0, Math.min(total, now - state.clip.start));
  if (audio.ended || now >= state.clip.end - 0.03 || elapsed >= total - 0.03) {
    finishClip();
    return;
  }
  updateProgress(elapsed, total);
}

function finishClip() {
  if (state.status !== 'playing') return;
  cancelRaf();
  const songs = state.playlist?.songs || [];
  if (state.index < songs.length - 1) {
    state.index += 1;
    updateTrackUI('smooth');
    void playCurrent();
    return;
  }
  if (state.clip) updateProgress(state.clip.end - state.clip.start, state.clip.end - state.clip.start);
  audio.pause();
  state.status = 'ended';
  updateTransportUI();
}

function waitForMetadata(signal) {
  return new Promise((resolve, reject) => {
    if (audio.readyState >= 1) {
      resolve();
      return;
    }
    const cleanup = () => {
      audio.removeEventListener('loadedmetadata', onMeta);
      audio.removeEventListener('error', onErr);
      signal.removeEventListener('abort', onAbort);
    };
    const onMeta = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new AppError('AUDIO_ERROR', '这首歌的音频加载失败，请点击重试或换一首。'));
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    audio.addEventListener('loadedmetadata', onMeta);
    audio.addEventListener('error', onErr);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}


async function requestPlayback(track, signal) {
  let res;
  try {
    res = await fetch(`/api/playback/${encodeURIComponent(track.mid)}?mediaMid=${encodeURIComponent(track.mediaMid || track.mid)}`, {
      signal,
      headers: qqApiHeaders(),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AppError('ONLINE_SERVICE', '连接线上服务失败，请检查网络后重试。');
  }
  if (!res.ok) throw await toAppError(res);
  return res.json();
}

async function fetchAudioBlob(track, signal) {
  const key = `${state.cookieVersion}:${track.mid}:${track.mediaMid || track.mid}`;
  const cached = state.audioBlobCache.get(key);
  if (cached) {
    state.audioBlobCache.delete(key);
    state.audioBlobCache.set(key, cached);
    return cached;
  }
  let res;
  try {
    res = await fetch(`/api/stream/${encodeURIComponent(track.mid)}?mediaMid=${encodeURIComponent(track.mediaMid || track.mid)}`, {
      signal,
      headers: qqApiHeaders(),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AppError('ONLINE_SERVICE', '下载预览音频失败，与线上服务的连接中断，请重试。');
  }
  if (!res.ok) throw await toAppError(res);
  const blob = await res.blob();
  if (signal.aborted) throw abortError();
  const entry = { blob, objectUrl: URL.createObjectURL(blob) };
  state.audioBlobCache.set(key, entry);
  while (state.audioBlobCache.size > 3) {
    const oldestKey = state.audioBlobCache.keys().next().value;
    const oldest = state.audioBlobCache.get(oldestKey);
    state.audioBlobCache.delete(oldestKey);
    if (oldest?.objectUrl && oldest.objectUrl !== entry.objectUrl) URL.revokeObjectURL(oldest.objectUrl);
  }
  return entry;
}

function getAudioContext() {
  if (!state.audioContext) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new AppError('NO_AUDIO', '当前浏览器不支持音频分析，请改用新版 Edge 或 Chrome，或切到 30 秒模式。');
    state.audioContext = new Ctx();
  }
  return state.audioContext;
}

function nextPaint() {
  return new Promise((resolve) => window.setTimeout(resolve, 20));
}

function handlePlaybackError(err) {
  cancelRaf();
  if (err?.name === 'NotAllowedError') {
    state.status = 'paused';
    state.error = null;
    updateTransportUI();
    showToast('浏览器阻止了自动播放，请点击播放键继续');
    return;
  }
  let appErr = err instanceof AppError ? err : null;
  if (!appErr) {
    if (err?.name === 'NotSupportedError') {
      appErr = new AppError('AUDIO_UNSUPPORTED', '浏览器无法播放这首歌的音频，试试 30 秒模式或换一首。');
    } else {
      const raw = typeof err?.message === 'string' ? err.message : '';
      const friendly = raw && !/failed to fetch|load failed|networkerror/i.test(raw) ? raw : '播放失败，请稍后重试。';
      appErr = new AppError('PLAY_FAILED', friendly);
    }
  }
  state.status = 'error';
  state.error = { code: appErr.code, message: appErr.message };
  state.clip = null;
  renderIdleTimeline();
  updateTransportUI();
  if (getComputedStyle(playerView).overflowY === 'auto') {
    window.requestAnimationFrame(() => {
      fitPlayerPanel();
      errorPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  } else {
    schedulePlayerFit();
  }
}

async function playCurrent() {
  if (!state.playlist) return;
  const track = currentTrack();
  if (!track) return;
  const { token, signal } = beginAttempt();
  renderIdleTimeline();
  updateTransportUI();

  try {
    let clip;
    let srcUrl = '';
    if (state.mode === 'thirty') {
      const end = Math.min(THIRTY_SECONDS, Math.max(0.1, track.duration || THIRTY_SECONDS));
      clip = { mode: 'thirty', start: 0, end };
      state.loadingText = '正在下载预览音频…';
      updateTransportUI();
      const audioEntry = await fetchAudioBlob(track, signal);
      if (!isCurrent(token, signal)) return;
      srcUrl = audioEntry.objectUrl;
      state.objectUrl = srcUrl;
    } else {
      const length = state.climaxLength;
      const cached = readAnalysis(track, length);
      let result = cached;
      if (cached) {
        const audioEntry = await fetchAudioBlob(track, signal);
        if (!isCurrent(token, signal)) return;
        srcUrl = audioEntry.objectUrl;
        state.objectUrl = srcUrl;
      } else {
        state.status = 'analyzing';
        state.analysisText = '正在下载完整音频，准备分析高潮…';
        updateTransportUI();
        const audioEntry = await fetchAudioBlob(track, signal);
        const blob = audioEntry.blob;
        if (!isCurrent(token, signal)) return;

        state.analysisText = '正在解码音频…';
        updateTransportUI();
        await nextPaint();
        if (!isCurrent(token, signal)) return;

        let buffer;
        try {
          const ctx = getAudioContext();
          const arrayBuffer = await blob.arrayBuffer();
          buffer = await ctx.decodeAudioData(arrayBuffer);
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          throw new AppError('DECODE_FAILED', '这首歌的音频无法在浏览器中解码，暂时不能自动定位高潮。可以切到 30 秒模式或换一首。');
        }
        if (!isCurrent(token, signal)) return;

        state.analysisText = '正在听完整首歌，定位最像高潮的段落…';
        updateTransportUI();
        await nextPaint();
        if (!isCurrent(token, signal)) return;

        result = analyzeAudioBuffer(buffer, length);
        if (!isCurrent(token, signal)) return;
        writeAnalysis(track, length, result);
        state.objectUrl = audioEntry.objectUrl;
        srcUrl = audioEntry.objectUrl;
      }
      const duration = Math.max(0, Number(track.duration) || result.duration || length);
      const maxStart = Math.max(0, duration - length);
      const start = Math.max(0, Math.min(result.start, maxStart));
      clip = { mode: 'climax', start, end: Math.min(duration, start + length) };
    }

    if (!isCurrent(token, signal)) return;
    state.clip = clip;
    state.error = null;
    state.status = 'loading';
    state.loadingText = '正在缓冲音频…';
    renderClipTimeline(clip, 0);
    updateTransportUI();

    audio.src = srcUrl;
    audio.load();
    if (clip.start > 0) {
      await waitForMetadata(signal);
      if (!isCurrent(token, signal)) return;
      audio.currentTime = clip.start;
    }
    await audio.play();
    if (!isCurrent(token, signal)) return;
    state.status = 'playing';
    state.error = null;
    updateTransportUI();
    startRaf();
  } catch (err) {
    if (!isCurrent(token, signal) || err?.name === 'AbortError') return;
    handlePlaybackError(err);
  }
}

async function togglePlay() {
  if (state.view !== 'player' || !state.playlist) return;
  const status = state.status;
  if (status === 'playing') {
    audio.pause();
    state.status = 'paused';
    cancelRaf();
    updateTransportUI();
    return;
  }
  if (status === 'loading' || status === 'analyzing') {
    invalidatePlayback();
    state.status = 'ready';
    state.error = null;
    updateTransportUI();
    renderIdleTimeline();
    return;
  }
  if (status === 'paused' && state.clip && audio.src) {
    const token = state.playToken;
    try {
      await audio.play();
      if (token !== state.playToken) return;
      state.status = 'playing';
      state.error = null;
      updateTransportUI();
      startRaf();
    } catch (err) {
      if (token !== state.playToken) return;
      handlePlaybackError(err);
    }
    return;
  }
  await playCurrent();
}

function selectTrack(index) {
  if (!state.playlist) return;
  if (!Number.isInteger(index) || index < 0 || index >= state.playlist.songs.length) return;
  state.index = index;
  state.error = null;
  updateTrackUI('smooth');
  void playCurrent();
}

function goNext() {
  if (!state.playlist || state.index >= state.playlist.songs.length - 1) return;
  selectTrack(state.index + 1);
}

function goPrev() {
  if (!state.playlist || state.index <= 0) return;
  selectTrack(state.index - 1);
}

function setMode(mode) {
  if (!['thirty', 'climax'].includes(mode) || state.mode === mode) return;
  state.mode = mode;
  saveSetting(STORE.mode, mode);
  updateModeUI();
  if (state.view === 'player' && state.playlist && !['ready', 'empty'].includes(state.status)) {
    void playCurrent();
  } else {
    renderIdleTimeline();
    updateTransportUI();
  }
}

function onClimaxLengthChange() {
  const value = Number(climaxLengthSelect.value);
  if (!CLIMAX_LENGTHS.includes(value) || value === state.climaxLength) return;
  state.climaxLength = value;
  saveSetting(STORE.climaxLength, String(value));
  if (state.view === 'player' && state.playlist && !['ready', 'empty'].includes(state.status)) {
    void playCurrent();
  } else {
    renderIdleTimeline();
    updateTransportUI();
  }
}

/* ------------------------------ climax analysis ------------------------------ */

function analysisKey(track, length) {
  return `qms.analysis.${ANALYSIS_VERSION}.${track.mid}.${length}`;
}

function readAnalysis(track, length) {
  try {
    const raw = localStorage.getItem(analysisKey(track, length));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || data.version !== ANALYSIS_VERSION) return null;
    if (!Number.isFinite(data.start) || data.start < 0) return null;
    if (!Number.isFinite(data.duration) || data.duration <= 0.5) return null;
    const maxStart = Math.max(0, data.duration - length);
    if (data.start > maxStart + 0.25) return null;
    return { start: Math.min(data.start, maxStart), duration: data.duration, score: data.score };
  } catch {
    return null;
  }
}

function writeAnalysis(track, length, result) {
  try {
    localStorage.setItem(analysisKey(track, length), JSON.stringify({
      version: ANALYSIS_VERSION,
      start: result.start,
      duration: result.duration,
      score: result.score,
    }));
  } catch {}
}

function percentile(values, ratio) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * ratio))] || 0;
}

// Rough chorus finder: a sustained window that is both loud and bright (dense with
// cymbals / vocals / instruments). The result is an estimate, not a published chorus mark.
function analyzeAudioBuffer(buffer, windowSeconds) {
  const duration = buffer.duration;
  const length = Math.min(windowSeconds, duration);
  if (!(duration > 0.5)) return { start: 0, end: duration, score: 0, duration };

  const hopSeconds = 0.1;
  const sampleRate = buffer.sampleRate;
  const frameSize = Math.max(1, Math.round(sampleRate * hopSeconds));
  const frameCount = Math.floor(buffer.length / frameSize);
  if (duration <= length + 1.5 || frameCount < 6) {
    return { start: 0, end: duration, score: 0, duration };
  }

  const channels = Math.min(2, buffer.numberOfChannels);
  const channelData = [];
  for (let c = 0; c < channels; c += 1) channelData.push(buffer.getChannelData(c));
  const power = new Float32Array(frameCount);
  const brightness = new Float32Array(frameCount);

  for (let frame = 0; frame < frameCount; frame += 1) {
    const start = frame * frameSize;
    const end = start + frameSize;
    let energy = 0;
    let high = 0;
    let previous = 0;
    for (let i = start; i < end; i += 1) {
      let sample = 0;
      for (let c = 0; c < channels; c += 1) sample += channelData[c][i];
      sample /= channels;
      energy += sample * sample;
      if (i > start) {
        const diff = sample - previous;
        high += diff * diff;
      }
      previous = sample;
    }
    power[frame] = energy / frameSize;
    brightness[frame] = high / frameSize;
  }

  const powerRef = Math.max(percentile(power, 0.94), 1e-9);
  const brightRef = Math.max(percentile(brightness, 0.94), 1e-9);
  const rawScore = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const energyScore = Math.min(1.8, power[i] / powerRef);
    const brightScore = Math.min(1.8, brightness[i] / brightRef);
    rawScore[i] = energyScore * 0.8 + brightScore * 0.2;
  }

  const smoothFrames = Math.max(1, Math.round(0.5 / hopSeconds));
  const score = new Float32Array(frameCount);
  let running = 0;
  for (let i = 0; i < frameCount; i += 1) {
    running += rawScore[i];
    if (i >= smoothFrames) running -= rawScore[i - smoothFrames];
    score[i] = running / Math.min(i + 1, smoothFrames);
  }

  const windowFrames = Math.min(frameCount, Math.max(1, Math.round(length / hopSeconds)));
  const prefix = new Float64Array(frameCount + 1);
  for (let i = 0; i < frameCount; i += 1) prefix[i + 1] = prefix[i] + score[i];
  let bestStartFrame = 0;
  let bestScore = -Infinity;
  for (let start = 0; start + windowFrames <= frameCount; start += 1) {
    const avg = (prefix[start + windowFrames] - prefix[start]) / windowFrames;
    if (avg > bestScore + 1e-9) {
      bestScore = avg;
      bestStartFrame = start;
    }
  }

  const maxStart = Math.max(0, duration - length);
  let start = Math.min(bestStartFrame * hopSeconds, maxStart);
  start = Math.round(start * 10) / 10;
  start = Math.max(0, Math.min(start, maxStart));
  const end = Math.min(duration, start + length);
  return { start, end, score: Number.isFinite(bestScore) ? bestScore : 0, duration };
}

/* ------------------------------ playlist loading ------------------------------ */

async function loadPlaylist(raw, { stayInPlayer = false } = {}) {
  if (state.busyLoad) return;
  const value = String(raw ?? playlistSelect.value).trim();
  if (!value) {
    showEntryView();
    if (!state.hasCookie) openCookieModal();
    else {
      setEntryHint('请先从下拉框选择一个账号歌单。', 'error');
      playlistSelect.focus();
    }
    return;
  }

  if (!stayInPlayer) showEntryView();
  invalidatePlayback();
  if (!stayInPlayer) state.playlist = null;
  state.index = 0;
  state.status = 'empty';
  state.error = null;
  state.clip = null;
  state.lastLoadFailed = false;
  state.busyLoad = true;
  setEntryLoading(true);
  setEntryHint('正在读取歌单，马上开始 30 秒快速预览…', 'loading');
  if (stayInPlayer) showToast('正在读取歌单…');

  try {
    let res;
    try {
      res = await fetch(`/api/playlist?url=${encodeURIComponent(value)}`, { headers: qqApiHeaders() });
    } catch {
      throw new AppError('ONLINE_SERVICE', '连接线上服务失败，请检查网络后重试。');
    }
    if (!res.ok) throw await toAppError(res);
    const data = await res.json();
    if (!data || !Array.isArray(data.songs) || !data.songs.length) {
      throw new AppError('BAD_PLAYLIST', '歌单数据不完整，请稍后重试。');
    }
    state.playlist = data;
    state.index = 0;
    state.status = 'ready';
    state.error = null;
    state.clip = null;
    state.lastPlaylistInput = value;
    saveSetting(STORE.lastPlaylistTid, value);
    state.lastLoadFailed = false;
    setEntryHint('', '');
    renderPlaylist();
    updateModeUI();
    updateTrackUI('auto');
    renderIdleTimeline();
    showPlayerView();
    updateTransportUI();
    scrollActiveIntoView('auto');
  } catch (err) {
    state.lastLoadFailed = true;
    state.status = stayInPlayer && state.playlist ? 'ready' : 'empty';
    if (stayInPlayer && state.playlist) {
      updateTransportUI();
      showToast(err?.message || '读取歌单失败，请稍后重试。');
    } else {
      showEntryView();
      setEntryHint(err?.message || '读取歌单失败，请稍后重试。', 'error');
    }
  } finally {
    state.busyLoad = false;
    setEntryLoading(false);
  }
}

/* ------------------------------ account / cookie modal ------------------------------ */


function refreshSession() {
  state.hasCookie = Boolean(getQQCookie());
  updateAccountUI();
}

function setQrLoginStatus(message, stateName = '') {
  qrLoginStatus.textContent = message;
  qrLoginStatus.dataset.state = stateName;
}

function renderQrConfirmLink(message = '') {
  const login = state.loginQr;
  const ready = login.confirmState === 'ready' && Boolean(login.confirmUrl);

  qrCopyConfirmBtn.disabled = !ready;
  qrCopyConfirmBtn.textContent = login.confirmState === 'loading'
    ? '正在准备 QQ 音乐确认链接…'
    : login.confirmState === 'unavailable'
      ? 'QQ 音乐确认链接暂不可用'
      : '复制 QQ 音乐确认链接';
  qrOpenFallbackLink.textContent = '确认页链接';

  if (ready) {
    const intentUrl = buildAndroidIntentUrl(
      login.confirmUrl,
      login.session?.qrcodeID || '',
      window.location.href,
    );
    if (intentUrl) {
      qrOpenAppLink.href = intentUrl;
      qrOpenFallbackLink.href = login.confirmUrl;
      qrOpenAppLink.removeAttribute('aria-disabled');
      qrOpenFallbackLink.removeAttribute('aria-disabled');
      qrOpenAppLink.textContent = '打开 QQ 音乐确认登录';
    } else {
      login.confirmUrl = '';
      login.confirmState = 'unavailable';
      renderQrConfirmLink('同机打开 QQ 音乐的链接校验失败，请用另一台设备扫码，或刷新二维码重试。');
      return;
    }
  } else {
    qrOpenAppLink.removeAttribute('href');
    qrOpenFallbackLink.removeAttribute('href');
    qrOpenAppLink.setAttribute('aria-disabled', 'true');
    qrOpenFallbackLink.setAttribute('aria-disabled', 'true');
    qrOpenAppLink.textContent = login.confirmState === 'loading'
      ? '正在准备打开 QQ 音乐…'
      : login.confirmState === 'unavailable'
        ? '同机打开 QQ 音乐暂不可用'
        : '打开 QQ 音乐确认登录';
  }
  if (message) qrOpenStatus.textContent = message;
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy selection-based copy below.
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.readOnly = true;
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.inset = '0 auto auto 0';
  textarea.style.width = '1px';
  textarea.style.height = '1px';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

function currentQrConfirmSnapshot() {
  const login = state.loginQr;
  if (cookieModal.hidden || !login.active || login.confirmState !== 'ready' || !login.confirmUrl) return null;
  return { generation: login.generation, confirmUrl: login.confirmUrl };
}

function isCurrentQrConfirmSnapshot(snapshot) {
  const login = state.loginQr;
  return Boolean(snapshot)
    && snapshot.generation === login.generation
    && snapshot.confirmUrl === login.confirmUrl
    && login.active
    && login.confirmState === 'ready'
    && !cookieModal.hidden;
}

async function copyQrConfirmLink() {
  const snapshot = currentQrConfirmSnapshot();
  if (!snapshot) {
    qrOpenStatus.textContent = state.loginQr.confirmState === 'loading'
      ? '正在准备 QQ 音乐确认链接，请稍等。'
      : 'QQ 音乐确认链接暂不可用，请刷新二维码，或用另一台设备扫码。';
    return;
  }
  const copied = await copyTextToClipboard(snapshot.confirmUrl);
  if (!isCurrentQrConfirmSnapshot(snapshot)) {
    qrOpenStatus.textContent = '二维码已刷新，刚才复制的旧确认链接已失效，请重新复制当前链接。';
    return;
  }
  if (!copied) {
    qrOpenStatus.textContent = '复制失败。请点上方按钮打开 QQ 音乐，或保存二维码图片后在 QQ 音乐里从相册扫码。';
    return;
  }
  state.loginQr.openedApp = true;
  qrOpenStatus.textContent = '已复制 QQ 音乐确认页链接。若上方按钮拉不起 QQ 音乐，可保存二维码图片后在 QQ 音乐扫一扫里从相册选择；确认链接不要发给别人。确认后切回本页，页面会自动保存。';
  setQrLoginStatus('等待在 QQ 音乐里确认，确认后切回本页…', 'waiting');
  showToast('已复制 QQ 音乐确认页链接');
}

function clearQrConfirmLink(message = '') {
  const login = state.loginQr;
  login.confirmUrl = '';
  login.confirmState = 'idle';
  login.openedApp = false;
  renderQrConfirmLink(message);
}

function setQrConfirmUnavailable(message) {
  const login = state.loginQr;
  login.confirmUrl = '';
  login.confirmState = 'unavailable';
  renderQrConfirmLink(message);
}

function setQrConfirmReady(confirmUrl, generation) {
  const login = state.loginQr;
  if (generation !== login.generation || !login.active || cookieModal.hidden) return false;
  login.confirmUrl = confirmUrl;
  login.confirmState = confirmUrl ? 'ready' : 'unavailable';
  renderQrConfirmLink(confirmUrl
    ? '同一台手机点上方按钮打开 QQ 音乐，在确认页点确认后切回本页；若拉不起来，可保存二维码图片后在 QQ 音乐扫一扫里从相册选择。'
    : 'QQ 音乐确认链接不可用，请用另一台设备扫码，或刷新二维码重试。');
  return Boolean(confirmUrl);
}

function closeMobileQrMqtt() {
  const login = state.loginQr;
  if (login.mobileReconnectTimer) window.clearTimeout(login.mobileReconnectTimer);
  if (login.mobileExpiryTimer) window.clearTimeout(login.mobileExpiryTimer);
  login.mobileReconnectTimer = 0;
  login.mobileExpiryTimer = 0;
  login.mobileSocket?.close();
  login.mobileSocket = null;
}

async function exchangeMobileQrLogin(event, generation) {
  const login = state.loginQr;
  if (generation !== login.generation || !login.active || login.mobileExchanging || login.saved) return;
  login.mobileExchanging = true;
  login.mobileTerminal = true;
  closeMobileQrMqtt();
  setQrLoginStatus('已在 QQ 音乐确认，正在保存登录…', 'scanned');
  const controller = new AbortController();
  login.abortController = controller;
  try {
    const result = await qrLoginRequest('/api/login/qr/check', {
      ...login.session,
      event: 'cookies',
      musicid: event.musicid,
      token: event.token,
      pushed: event.pushed || {},
    }, controller.signal);
    if (generation !== login.generation || !login.active) return;
    if (result?.status === 'success') {
      setQrLoginStatus('登录成功，正在保存…', 'success');
      finishQrLogin(result.cookie, generation);
      return;
    }
    setQrLoginStatus(result?.message || 'QQ 音乐登录换票失败，请刷新二维码重试。', 'error');
    invalidateQrSession('这次 QQ 音乐确认已失效，请刷新二维码后重新确认。');
  } catch (err) {
    if (generation !== login.generation || err?.name === 'AbortError') return;
    setQrLoginStatus(err?.message || 'QQ 音乐登录换票失败，请刷新二维码重试。', 'error');
    invalidateQrSession('这次 QQ 音乐确认已失效，请刷新二维码后重新确认。');
  } finally {
    if (login.abortController === controller) login.abortController = null;
    login.mobileExchanging = false;
  }
}

function handleMobileQrEvent(event, generation) {
  const login = state.loginQr;
  if (generation !== login.generation || !login.active || cookieModal.hidden) return;
  if (event.type === 'scanned') {
    setQrLoginStatus('已打开 QQ 音乐确认页，请点确认登录，确认后切回本页。', 'scanned');
    return;
  }
  if (event.type === 'cookies') {
    void exchangeMobileQrLogin(event, generation);
    return;
  }
  login.mobileTerminal = true;
  if (event.type === 'timeout') {
    setQrLoginStatus('二维码已过期，请刷新后重新确认。', 'warning');
    invalidateQrSession('二维码已过期，旧确认链接已失效，请刷新二维码。');
  } else if (event.type === 'canceled') {
    setQrLoginStatus('已在 QQ 音乐中取消登录。', 'warning');
    invalidateQrSession('这次登录已取消，旧确认链接已失效，请刷新二维码。');
  } else {
    setQrLoginStatus(event.message || 'QQ 音乐确认失败，请刷新二维码重试。', 'error');
    invalidateQrSession('这次 QQ 音乐确认已失效，请刷新二维码后重试。');
  }
}

function scheduleMobileQrReconnect(generation) {
  const login = state.loginQr;
  if (login.mobileReconnectTimer || login.mobileTerminal || login.mobileExchanging) return;
  login.mobileReconnectTimer = window.setTimeout(() => {
    login.mobileReconnectTimer = 0;
    if (generation !== login.generation || !login.active || cookieModal.hidden) return;
    connectMobileQrMqttForGeneration(generation);
  }, 1800);
}

function connectMobileQrMqttForGeneration(generation) {
  const login = state.loginQr;
  if (generation !== login.generation || !login.active
    || !login.session?.qrcodeID || cookieModal.hidden || login.mobileTerminal || login.mobileExchanging) return;
  login.mobileSocket?.close();
  login.mobileSocket = connectMobileQrMqtt(login.session.qrcodeID, {
    onEvent: (event) => handleMobileQrEvent(event, generation),
    onState: (socketState) => {
      if (generation !== login.generation || !login.active || cookieModal.hidden
        || login.mobileTerminal || login.mobileExchanging) return;
      if (socketState === 'subscribed') {
        if (!login.openedApp) {
          setQrLoginStatus('等待打开 QQ 音乐确认，或用另一台设备扫码…', 'waiting');
        }
      } else if (socketState === 'error' || socketState === 'closed') {
        setQrLoginStatus('QQ 音乐确认通道正在重连；确认后请切回本页等待保存。', 'waiting');
        scheduleMobileQrReconnect(generation);
      }
    },
  });
}

function stopQrLogin() {
  const login = state.loginQr;
  login.generation += 1;
  login.active = false;
  if (login.abortController) login.abortController.abort();
  login.abortController = null;
  login.mobileExchanging = false;
  login.mobileTerminal = false;
  closeMobileQrMqtt();
  clearQrConfirmLink();
}

function updateQrLoginPanel() {
  qrLoginImg.alt = 'QQ 音乐 App 登录二维码';
  qrSaveLink.download = 'qqmusic-login-qr.png';
  qrSaveLink.hidden = false;
  qrHelp.textContent = '同一台手机：点“打开 QQ 音乐确认登录”，在 QQ 音乐确认页点确认后切回本页，页面会自动保存。若按钮拉不起来，可保存二维码图片后在 QQ 音乐扫一扫里从相册选择。另一台设备：用 QQ 音乐直接扫上方二维码。';
  renderQrConfirmLink();
}

async function qrLoginRequest(path, payload, signal) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw await toAppError(res);
  return res.json();
}

function resumeMobileQrLogin() {
  const login = state.loginQr;
  if (document.hidden || cookieModal.hidden || !login.active || !login.session) return;
  if (login.mobileTerminal || login.mobileExchanging) return;
  const socket = login.mobileSocket;
  if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
    if (login.mobileReconnectTimer) window.clearTimeout(login.mobileReconnectTimer);
    login.mobileReconnectTimer = 0;
    setQrLoginStatus('已切回本页，正在重新连接 QQ 音乐确认通道…', 'waiting');
    connectMobileQrMqttForGeneration(login.generation);
  }
}

function invalidateQrSession(message) {
  const login = state.loginQr;
  login.active = false;
  login.mobileTerminal = true;
  closeMobileQrMqtt();
  qrRefreshBtn.disabled = false;
  clearQrConfirmLink(message);
}

function finishQrLogin(cookie, generation) {
  const login = state.loginQr;
  if (generation !== login.generation || login.saved) return false;
  const value = typeof cookie === 'string' ? cookie.trim() : '';
  if (!/(?:^|;\s*)(?:qm_keyst|qqmusic_key|musickey)=[^;]+/.test(value)
    || !/(?:^|;\s*)(?:uin|qqmusic_uin|musicid|wxuin)=[^;]+/.test(value)) {
    setQrLoginStatus('登录结果不完整，Cookie 没有保存。请刷新二维码重试。', 'error');
    invalidateQrSession('这次登录链接已失效，请刷新二维码后重新确认。');
    return false;
  }
  saveSetting(STORE.qqCookie, value);
  if (getQQCookie() !== value) {
    setQrLoginStatus('浏览器拒绝保存登录 Cookie，请检查隐私设置或可用空间。', 'error');
    invalidateQrSession('这次登录链接已失效，请刷新二维码后重新确认。');
    return false;
  }
  login.saved = true;
  stopQrLogin();
  state.hasCookie = true;
  state.cookieVersion += 1;
  clearAudioBlobCache();
  updateAccountUI();
  closeCookieModal();
  showToast('扫码登录成功，Cookie 只保存在当前浏览器');
  afterCredentialsChanged();
  return true;
}

async function startQrLogin() {
  stopQrLogin();
  const login = state.loginQr;
  const generation = login.generation;
  login.session = null;
  login.saved = false;
  login.active = true;
  login.mobileExchanging = false;
  login.mobileTerminal = false;
  login.confirmState = 'loading';
  updateQrLoginPanel();
  renderQrConfirmLink('正在生成 QQ 音乐确认链接…');
  qrLoginImg.hidden = true;
  qrLoginImg.removeAttribute('src');
  qrLoginPlaceholder.hidden = false;
  qrLoginPlaceholder.textContent = '正在生成二维码…';
  qrRefreshBtn.disabled = true;
  qrSaveLink.removeAttribute('href');
  qrSaveLink.setAttribute('aria-disabled', 'true');
  setQrLoginStatus('正在生成二维码…', 'waiting');
  const controller = new AbortController();
  login.abortController = controller;
  try {
    const result = await qrLoginRequest('/api/login/qr/create', { type: 'mobile' }, controller.signal);
    if (generation !== login.generation || cookieModal.hidden) return;
    if (result?.type !== 'mobile' || typeof result.qrimg !== 'string' || !result.qrimg.startsWith('data:image/')) {
      throw new AppError('LOGIN_QR_CREATE_FAILED', '二维码生成失败，请刷新重试。');
    }
    login.session = { type: 'mobile', qrcodeID: result.qrcodeID, device: result.device };
    qrLoginImg.src = result.qrimg;
    qrLoginImg.hidden = false;
    qrLoginPlaceholder.hidden = true;
    qrSaveLink.href = result.qrimg;
    qrSaveLink.removeAttribute('aria-disabled');
    qrRefreshBtn.disabled = false;
    setQrLoginStatus('正在连接 QQ 音乐确认通道…', 'waiting');
    const confirmUrl = buildQqMusicConfirmUrl(result.qrcodeID);
    if (confirmUrl) setQrConfirmReady(confirmUrl, generation);
    else setQrConfirmUnavailable('QQ 音乐确认链接生成失败，请刷新二维码，或用另一台设备扫码。');
    connectMobileQrMqttForGeneration(generation);
    const expiresIn = Number(result.expiresIn);
    const ttlMs = Number.isFinite(expiresIn) && expiresIn > 0
      ? Math.min(expiresIn, 600) * 1000
      : 300_000;
    login.mobileExpiryTimer = window.setTimeout(() => {
      if (generation !== login.generation || !login.active || cookieModal.hidden) return;
      setQrLoginStatus('二维码已过期，请刷新后重新确认。', 'warning');
      invalidateQrSession('二维码已过期，旧确认链接已失效，请刷新二维码。');
    }, ttlMs);
  } catch (err) {
    if (generation !== login.generation || err?.name === 'AbortError') return;
    qrLoginPlaceholder.textContent = '二维码生成失败';
    setQrLoginStatus(err?.message || '二维码生成失败，请刷新重试。', 'error');
    invalidateQrSession('二维码生成失败，没有可用的确认链接，请刷新二维码。');
  } finally {
    if (login.abortController === controller) login.abortController = null;
  }
}

function openCookieModal() {
  state.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  cookieInput.value = '';
  cookieNote.textContent = '';
  cookieNote.classList.remove('ok');
  cookieClearBtn.hidden = !state.hasCookie;
  cookieClearBtn.disabled = false;
  manualCookieDetails.open = false;
  cookieSaveBtn.hidden = true;
  cookieInput.placeholder = state.hasCookie ? '已保存在当前浏览器。粘贴新的 Cookie 可替换' : 'uin=...; qqmusic_key=...; ...';
  cookieModal.hidden = false;
  document.body.classList.add('modal-open');
  void startQrLogin();
  window.requestAnimationFrame(() => qrRefreshBtn.focus());
}

function closeCookieModal() {
  if (cookieModal.hidden) return;
  stopQrLogin();
  state.loginQr.session = null;
  qrLoginImg.hidden = true;
  qrLoginImg.removeAttribute('src');
  qrSaveLink.removeAttribute('href');
  qrSaveLink.setAttribute('aria-disabled', 'true');
  cookieModal.hidden = true;
  document.body.classList.remove('modal-open');
  cookieInput.value = '';
  cookieNote.textContent = '';
  cookieNote.classList.remove('ok');
  if (state.previousFocus && document.contains(state.previousFocus)) {
    state.previousFocus.focus();
  }
}

function shakeModal() {
  cookieForm.classList.remove('shake');
  void cookieForm.offsetWidth;
  cookieForm.classList.add('shake');
}

async function saveCookie(event) {
  event.preventDefault();
  const value = cookieInput.value.trim().replace(/^cookie:\s*/i, '');
  if (!value) {
    cookieNote.textContent = state.hasCookie ? '当前浏览器已有 Cookie。粘贴新的值可以替换它。' : '请先粘贴 Cookie 值，或使用上方扫码登录。';
    cookieNote.classList.remove('ok');
    shakeModal();
    cookieInput.focus();
    return;
  }
  if (value.length > 16384 || /[\u0000-\u001f\u007f]/.test(value)) {
    cookieNote.textContent = 'Cookie 格式不正确或太长，请重新复制完整 Cookie。';
    cookieNote.classList.remove('ok');
    shakeModal();
    return;
  }
  stopQrLogin();
  saveSetting(STORE.qqCookie, value);
  if (getQQCookie() !== value) {
    cookieNote.textContent = '浏览器拒绝保存 Cookie，请检查隐私设置或可用空间。';
    cookieNote.classList.remove('ok');
    shakeModal();
    return;
  }
  state.hasCookie = true;
  state.cookieVersion += 1;
  clearAudioBlobCache();
  updateAccountUI();
  closeCookieModal();
  showToast('账号已连接，Cookie 只保存在当前浏览器');
  afterCredentialsChanged();
}

async function clearCookie() {
  stopQrLogin();
  removeSetting(STORE.qqCookie);
  state.hasCookie = false;
  state.cookieVersion += 1;
  clearAudioBlobCache();
  resetAccountPlaylistPicker();
  updateAccountUI();
  if (state.status === 'error' && state.error?.code === 'NO_STREAM') {
    state.error = { code: 'LOGIN_REQUIRED', message: 'QQ 音乐没有向匿名会话提供这首歌的音频。它可能需要登录，请点下方“扫码登录”后重试。' };
    updateTransportUI();
  }
  closeCookieModal();
  showToast('已清除当前浏览器保存的 QQ Cookie');
}

function afterCredentialsChanged() {
  void refreshAccountPlaylists();
  if (state.view === 'player' && state.status === 'error') {
    void playCurrent();
  }
}

async function clearLocalData() {
  if (!window.confirm('清除当前浏览器保存的 QQ Cookie、分类目标和分类记录？此操作不会删除 QQ 音乐歌单里的歌曲。')) return;
  invalidatePlayback();
  removeSetting(STORE.qqCookie);
  removeSetting(STORE.classify);
  state.hasCookie = false;
  state.cookieVersion += 1;
  clearAudioBlobCache();
  state.classify.targets = [];
  state.classify.assignments = [];
  state.classify.options = [];
  state.classify.drafts = [];
  state.classify.tileSignature = '';
  persistLocalClassifyState();
  removeSetting(STORE.classify);
  state.lastPlaylistInput = '';
  resetAccountPlaylistPicker({ clearSelection: true });
  updateAccountUI();
  applyClassifyState();
  closeClassifyModal();
  showEntryView();
  showToast('已清除当前浏览器保存的 Cookie 与分类数据');
}

/* ------------------------------ event wiring ------------------------------ */

function bindEvents() {
  loadForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!state.hasCookie) {
      openCookieModal();
      return;
    }
    if (state.accountPlaylists.authError) {
      openCookieModal();
      return;
    }
    if (state.accountPlaylists.error || (state.accountPlaylists.loaded && !state.accountPlaylists.items.length)) {
      void refreshAccountPlaylists();
      return;
    }
    void loadPlaylist(playlistSelect.value);
  });
  playlistSelect.addEventListener('change', () => {
    if (playlistSelect.value) saveSetting(STORE.lastPlaylistTid, playlistSelect.value);
  });
  refreshPlaylistsBtn.addEventListener('click', () => {
    if (!state.hasCookie) openCookieModal();
    else void refreshAccountPlaylists();
  });
  changePlaylistBtn.addEventListener('click', () => {
    const open = changePlaylistMenu.hidden;
    setChangePlaylistOpen(open);
    if (open && state.hasCookie && (!state.accountPlaylists.loaded || state.accountPlaylists.error)) {
      void refreshAccountPlaylists({ preferredValue: state.lastPlaylistInput });
    }
  });
  changePlaylistRefreshBtn.addEventListener('click', () => {
    if (!state.hasCookie) openCookieModal();
    else void refreshAccountPlaylists({ preferredValue: state.lastPlaylistInput });
  });
  document.addEventListener('click', (event) => {
    if (changePlaylistMenu.hidden) return;
    if (changePlaylistMenu.contains(event.target) || changePlaylistBtn.contains(event.target)) return;
    setChangePlaylistOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setChangePlaylistOpen(false);
  });

  trackList.addEventListener('click', (event) => {
    const btn = event.target.closest?.('button.track-row');
    if (!btn) return;
    selectTrack(Number(btn.dataset.index));
  });

  segBtns.forEach((btn) => btn.addEventListener('click', () => setMode(btn.dataset.mode)));
  climaxLengthSelect.addEventListener('change', onClimaxLengthChange);
  prevBtn.addEventListener('click', goPrev);
  nextBtn.addEventListener('click', goNext);
  playBtn.addEventListener('click', () => void togglePlay());
  errorAccountBtn.addEventListener('click', openCookieModal);
  errorRetryBtn.addEventListener('click', () => void playCurrent());
  clearLocalDataBtn.addEventListener('click', () => void clearLocalData());
  classifySettingsBtn.addEventListener('click', () => { setMobileClassifyOpen(false); void openClassifyModal(); });
  const mobilePlayerQuery = window.matchMedia('(max-width: 820px)');
  const placeMobilePlayerButtons = () => {
    if (mobilePlayerQuery.matches) {
      nowPlaying.append(mobileClassifyBtn);
      classifySettingsSlot.append(classifySettingsBtn);
    } else {
      controlsEl.append(mobileClassifyBtn);
      classifyPanelHead.append(classifySettingsBtn);
      setMobileClassifyOpen(false);
    }
  };
  placeMobilePlayerButtons();
  mobilePlayerQuery.addEventListener?.('change', placeMobilePlayerButtons);

  let touchStart = null;
  nowPlaying.addEventListener('pointerdown', (event) => {
    if (!mobilePlayerQuery.matches || mobileClassifyBtn.contains(event.target)) return;
    touchStart = { x: event.clientX, y: event.clientY, time: Date.now(), id: event.pointerId };
  });
  nowPlaying.addEventListener('pointerup', (event) => {
    if (!touchStart || event.pointerId !== touchStart.id) return;
    const dx = event.clientX - touchStart.x;
    const dy = event.clientY - touchStart.y;
    const elapsed = Date.now() - touchStart.time;
    touchStart = null;
    if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) goNext(); else goPrev();
    } else if (Math.abs(dx) < 12 && Math.abs(dy) < 12 && elapsed < 600) {
      void togglePlay();
    }
  });
  nowPlaying.addEventListener('pointercancel', () => { touchStart = null; });
  nowPlaying.addEventListener('keydown', (event) => {
    if (!mobilePlayerQuery.matches || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    void togglePlay();
  });

  mobileClassifyBtn.addEventListener('click', () => {
    setMobileClassifyOpen(!playerView.classList.contains('classify-open'));
  });
  document.addEventListener('click', (event) => {
    if (!playerView.classList.contains('classify-open')) return;
    if (classifyPanel.contains(event.target) || mobileClassifyBtn.contains(event.target)) return;
    setMobileClassifyOpen(false);
  });
  classifyRetryBtn.addEventListener('click', () => void retryClassifyTask());
  loadTargetsBtn.addEventListener('click', () => void loadClassifyTargets());
  classifyCookieBtn.addEventListener('click', () => {
    closeClassifyModal();
    openCookieModal();
  });
  addClassifyRowBtn.addEventListener('click', addOneClassifyTarget);
  classifyForm.addEventListener('submit', saveClassifyTargets);
  document.querySelectorAll('[data-classify-close]').forEach((el) => el.addEventListener('click', closeClassifyModal));
  volumeBtn.addEventListener('click', toggleMute);
  volumeSlider.addEventListener('input', () => setVolume(volumeSlider.value));

  progressEl.addEventListener('input', () => {
    if (!state.clip || !['playing', 'paused'].includes(state.status)) return;
    const total = Math.max(0.1, state.clip.end - state.clip.start);
    const offset = Math.max(0, Math.min(total, Number(progressEl.value) || 0));
    try {
      audio.currentTime = state.clip.start + offset;
    } catch {}
    updateProgress(offset, total);
  });

  audio.addEventListener('timeupdate', handleTick);
  audio.addEventListener('ended', handleTick);
  audio.addEventListener('error', () => {
    if (['playing', 'paused'].includes(state.status) && audio.error) {
      handlePlaybackError(new AppError('AUDIO_ERROR', '音频播放中断，请点击重试或换一首。'));
    }
  });
  albumCover.addEventListener('load', () => {
    const current = currentTrack();
    if (current && albumCover.dataset.mid === current.mid && albumCover.naturalWidth > 0) {
      albumArt.classList.remove('no-cover');
    }
  });
  albumCover.addEventListener('error', () => {
    albumArt.classList.add('no-cover');
  });

  if ('ResizeObserver' in window) {
    const playerObserver = new ResizeObserver(schedulePlayerFit);
    playerObserver.observe(playerPanelEl);
    playerObserver.observe(classifyList);
  }
  window.addEventListener('resize', () => {
    schedulePlayerFit();
    scheduleClassifyFit();
  });

  qrRefreshBtn.addEventListener('click', () => void startQrLogin());
  for (const link of [qrOpenAppLink, qrOpenFallbackLink]) {
    link.addEventListener('click', (event) => {
      const login = state.loginQr;
      if (link.getAttribute('aria-disabled') === 'true' || !link.href || login.confirmState !== 'ready') {
        event.preventDefault();
        qrOpenStatus.textContent = login.confirmState === 'loading'
          ? '正在准备 QQ 音乐确认链接，请稍等。'
          : '同机打开 QQ 音乐暂不可用，请用另一台设备扫码，或保存二维码图片后在 QQ 音乐里从相册扫码，也可以刷新二维码重试。';
        return;
      }
      login.openedApp = true;
      qrOpenStatus.textContent = '正在打开 QQ 音乐；在 QQ 音乐里确认后切回本页，页面会自动保存登录。';
      setQrLoginStatus('等待在 QQ 音乐里确认，确认后切回本页…', 'waiting');
    });
  }
  qrCopyConfirmBtn.addEventListener('click', () => void copyQrConfirmLink());
  qrSaveLink.addEventListener('click', (event) => {
    if (qrSaveLink.getAttribute('aria-disabled') === 'true' || !qrSaveLink.href.startsWith('data:image/')) {
      event.preventDefault();
    }
  });
  manualCookieDetails.addEventListener('toggle', () => {
    cookieSaveBtn.hidden = !manualCookieDetails.open;
    if (manualCookieDetails.open) {
      stopQrLogin();
      state.loginQr.session = null;
      setQrLoginStatus('已暂停 QQ 音乐确认，旧确认链接已失效；如需扫码，请点“刷新二维码”。', 'warning');
      window.requestAnimationFrame(() => cookieInput.focus());
    }
  });
  document.addEventListener('visibilitychange', resumeMobileQrLogin);
  window.addEventListener('focus', resumeMobileQrLogin);
  window.addEventListener('pageshow', resumeMobileQrLogin);
  cookieInput.addEventListener('input', () => {
    if (cookieNote.textContent) cookieNote.textContent = '';
  });
  cookieForm.addEventListener('submit', saveCookie);
  cookieClearBtn.addEventListener('click', () => void clearCookie());
  document.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeCookieModal));

  document.addEventListener('keydown', (event) => {
    if (!classifyModal.hidden) {
      if (handleHotkeyCapture(event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeClassifyModal();
      } else if (event.key === 'Tab') {
        const focusables = Array.from(classifyForm.querySelectorAll('button, select, input, [tabindex]:not([tabindex="-1"])')).filter((el) => !el.hidden && !el.disabled);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
      return;
    }
    if (!cookieModal.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeCookieModal();
      } else if (event.key === 'Tab') {
        const focusables = Array.from(cookieForm.querySelectorAll('button, input, a[href], summary, [tabindex]:not([tabindex="-1"])')).filter((el) => !el.hidden && !el.disabled);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)) return;
    if (state.view !== 'player' || !state.playlist) return;
    const hotkeyCode = normalizeHotkeyCode(event.code);
    if (hotkeyCode && hotkeyCode !== 'KeyM') {
      const hotkeyTarget = state.classify.targets.find((item) => normalizeHotkeyCode(item.hotkey) === hotkeyCode);
      if (hotkeyTarget) {
        event.preventDefault();
        void classifyCurrent(hotkeyTarget.id);
        return;
      }
    }
    if (event.code === 'Space') {
      event.preventDefault();
      void togglePlay();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      goNext();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goPrev();
    } else if (event.code === 'KeyM') {
      event.preventDefault();
      setMode(state.mode === 'thirty' ? 'climax' : 'thirty');
    }
  });
}


async function init() {
  try {
    localStorage.removeItem('qms.lastPlaylist');
  } catch {}
  loadLocalClassifyState();
  audio.volume = state.volume / 100;
  updateVolumeUI();
  updateModeUI();
  bindEvents();
  refreshSession();
  applyClassifyState();
  renderAccountPlaylistPicker();
  if (state.hasCookie) void refreshAccountPlaylists();
}

void init();
