// Best-effort QIMEI36 acquisition for the QQ Music Android login comm.
// The device identity is generated per QR session and round-trips through
// the same-origin browser; nothing is stored server-side.

const QIMEI_URL = 'https://api.tencentmusic.com/tme/trpc/proxy';
const APP_KEY = '0AND0HD6FE4HY80F';
const EXTRA = `{"appKey":"${APP_KEY}"}`;
const SECRET = 'ZdJqM15EeO2zWc08';
const SIGN_KEY = 'qimei_qq_androidpzAuCmaFAaFaHrdakPjLIEqKrGnSOOvH';
const RSA_N = 'xCMYMKLrX8KCcXBkHnnYD-xRvamiLktKs30fIFpK5E2SjNolh59mo0KQUWYzEqEn-viiRr2q9jkYQX6Q18lbWQiqai0PhS5KZ3ApSlSKwcL-jx8lL7gm9KyGq5oA585H0AKlbnxLUeuImsxgymrbyfcugfTTGx3XRkgFJkUwqx0';
const DEVICE_TOKEN_KEY = new TextEncoder().encode('lvcwmSYVr2Axv1gn');
const DEVICE_TOKEN_IV = new TextEncoder().encode('Zs0ntDqG2jyhKN0c');

function md5(input) {
  const bytes = new TextEncoder().encode(input);
  const bitLength = bytes.length * 8;
  const paddedLength = (((bytes.length + 9 + 63) >> 6) << 6);
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, bitLength >>> 0, true);
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000), true);
  const shifts = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const constants = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);
  let a0 = 0x67452301; let b0 = 0xefcdab89; let c0 = 0x98badcfe; let d0 = 0x10325476;
  const words = new Uint32Array(16);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) words[i] = view.getUint32(offset + i * 4, true);
    let a = a0; let b = b0; let c = c0; let d = d0;
    for (let i = 0; i < 64; i += 1) {
      let f; let g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const sum = (a + f + constants[i] + words[g]) >>> 0;
      const rotated = ((sum << shifts[i]) | (sum >>> (32 - shifts[i]))) >>> 0;
      a = d; d = c; c = b; b = (b + rotated) >>> 0;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  return [a0, b0, c0, d0].map((word) => [0, 8, 16, 24]
    .map((shift) => ((word >>> shift) & 0xff).toString(16).padStart(2, '0')).join('')).join('');
}

function base64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function randomHex(length) {
  return [...crypto.getRandomValues(new Uint8Array(Math.ceil(length / 2)))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, length);
}

function randomDigits(length, firstNonZero = false) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((byte, index) => {
    const digit = byte % 10;
    return String(index === 0 && firstNonZero && digit === 0 ? 1 : digit);
  }).join('');
}

function randomImei() {
  const digits = [...randomDigits(14, true)].map(Number);
  let sum = 0;
  digits.forEach((digit, index) => {
    let value = digit;
    if (index % 2 === 1) value *= 2;
    if (value > 9) value -= 9;
    sum += value;
  });
  return `${digits.join('')}${(10 - (sum % 10)) % 10}`;
}

async function aesCbcEncrypt(keyBytes, ivBytes, plaintext) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['encrypt']);
  return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: ivBytes }, key, plaintext));
}

function rsaPkcs1Encrypt(plaintext) {
  const modulusBytes = Uint8Array.from(atob(RSA_N.replace(/-/g, '+').replace(/_/g, '/')
    .padEnd(Math.ceil(RSA_N.length / 4) * 4, '=')), (char) => char.charCodeAt(0));
  const keyLength = modulusBytes.length;
  const padding = new Uint8Array(keyLength - plaintext.length - 3);
  for (let i = 0; i < padding.length; i += 1) {
    let byte = 0;
    while (!byte) byte = crypto.getRandomValues(new Uint8Array(1))[0];
    padding[i] = byte;
  }
  const encoded = new Uint8Array(keyLength);
  encoded[1] = 2;
  encoded.set(padding, 2);
  encoded[2 + padding.length] = 0;
  encoded.set(plaintext, 3 + padding.length);
  const toBigInt = (bytes) => bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
  let base = toBigInt(encoded);
  const modulus = toBigInt(modulusBytes);
  let exponent = 65537n;
  let result = 1n;
  while (exponent > 0n) {
    if (exponent & 1n) result = (result * base) % modulus;
    base = (base * base) % modulus;
    exponent >>= 1n;
  }
  const output = new Uint8Array(keyLength);
  for (let i = keyLength - 1; i >= 0; i -= 1) {
    output[i] = Number(result & 0xffn);
    result >>= 8n;
  }
  return output;
}

function beaconId() {
  const month = `${new Date().toISOString().slice(0, 7)}-01`;
  const rand1 = randomDigits(6, true);
  const rand2 = randomDigits(9, true);
  let value = '';
  for (let i = 1; i <= 40; i += 1) {
    if ([1, 2, 13, 14, 17, 18, 21, 22, 25, 26, 29, 30, 33, 34, 37, 38].includes(i)) {
      value += `k${i}:${month}${rand1}.${rand2}`;
    } else if (i === 3) value += 'k3:0000000000000000';
    else if (i === 4) value += `k4:${randomHex(16).replace(/0/g, '1')}`;
    else value += `k${i}:${Number(randomDigits(4))}`;
    value += ';';
  }
  return value;
}

export async function fetchQimei36(device) {
  try {
    const oz = base64(await aesCbcEncrypt(DEVICE_TOKEN_KEY, DEVICE_TOKEN_IV, new TextEncoder().encode(device.aid)));
    const oo = base64(await aesCbcEncrypt(DEVICE_TOKEN_KEY, DEVICE_TOKEN_IV, new TextEncoder().encode('24129PN74C')));
    const uptime = new Date(Date.now() - Number(randomDigits(5)) % 14400 * 1000)
      .toISOString().slice(0, 19).replace('T', ' ');
    const reserved = {
      harmony: '0', clone: '0', containe: '', oz, oo, kelong: '0',
      ip: '192.168.1.20', uptimes: uptime, multiUser: '0', bod: 'sun',
      brd: 'Xiaomi', dv: 'dada', firstLevel: '35', manufact: 'Xiaomi',
      name: 'dada', host: '', kernel: '', pre: '0', av: '20.9.0.8', ch: '',
    };
    const payload = {
      androidId: device.aid,
      platformId: 1,
      appKey: APP_KEY,
      appVersion: '20.9.0.8',
      beaconIdSrc: beaconId(),
      brand: 'Xiaomi',
      channelId: '10003505',
      cid: '',
      imei: randomImei(),
      imsi: '',
      mac: '',
      model: '24129PN74C',
      networkType: 'wifi',
      oaid: '',
      osVersion: 'Android 14,level 34',
      qimei: '',
      qimei36: '',
      sdkVersion: '1.2.13.6',
      targetSdkVersion: '30',
      audit: '',
      userId: '{}',
      packageId: 'com.tencent.qqmusic',
      deviceType: 'Phone',
      sdkName: '',
      reserved: JSON.stringify(reserved),
    };
    const cryptKey = randomHex(16);
    const nonce = randomHex(16);
    const timestamp = Math.floor(Date.now() / 1000);
    const key = base64(rsaPkcs1Encrypt(new TextEncoder().encode(cryptKey)));
    const params = base64(await aesCbcEncrypt(
      new TextEncoder().encode(cryptKey),
      new TextEncoder().encode(cryptKey),
      new TextEncoder().encode(JSON.stringify(payload)),
    ));
    const response = await fetch(QIMEI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        method: 'GetQimei',
        service: 'trpc.tme_datasvr.qimeiproxy.QimeiProxy',
        appid: 'qimei_qq_android',
        sign: md5(`${SIGN_KEY}${timestamp}`),
        'user-agent': 'QQMusic',
        timestamp: String(timestamp),
      },
      body: JSON.stringify({
        app: 0,
        os: 1,
        qimeiParams: {
          key,
          params,
          time: String(timestamp),
          nonce,
          sign: md5(`${key}${params}${timestamp * 1000}${nonce}${SECRET}${EXTRA}`),
          extra: EXTRA,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return '';
    const outer = await response.json();
    const inner = JSON.parse(outer?.data || '{}');
    const q36 = inner?.data?.q36;
    return typeof q36 === 'string' && q36.length <= 128 ? q36 : '';
  } catch {
    return '';
  }
}
