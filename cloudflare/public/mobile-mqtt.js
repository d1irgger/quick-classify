// Browser-side QQ Music app QR status channel.
//
// QQ Music does not expose the mobile QR result through HTTP polling: the
// creator side subscribes to an MQTT 5 topic on wss://mu.y.qq.com. Keeping
// that socket in the browser preserves the Worker's stateless design. The
// packet layout follows the public MQTT 5 specification and the login flow
// documented by the MIT-licensed qqmusic-api-enhanced@1.0.11 package.
//
// The qrcodeID and the one-time cookies-event token are login-session
// credentials. Callers must keep them in memory only and must not log them.

const MQTT_HOST = 'wss://mu.y.qq.com';
const KEEP_ALIVE_SECONDS = 45;
const MAX_REDIRECTS = 3;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeVarInt(value) {
  const bytes = [];
  let rest = value;
  do {
    let byte = rest % 128;
    rest = Math.floor(rest / 128);
    if (rest > 0) byte |= 0x80;
    bytes.push(byte);
  } while (rest > 0);
  return bytes;
}

function decodeVarInt(data, offset) {
  let multiplier = 1;
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    const byte = data[offset + i];
    if (byte === undefined) return undefined;
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) return { value, length: i + 1 };
    multiplier *= 128;
  }
  throw new Error('MQTT 变长整数格式错误');
}

function encodeString(value) {
  const bytes = encoder.encode(value);
  return [(bytes.length >> 8) & 0xff, bytes.length & 0xff, ...bytes];
}

function encodeUserProperties(properties) {
  const bytes = [];
  for (const [key, value] of Object.entries(properties || {})) {
    bytes.push(0x26, ...encodeString(key), ...encodeString(String(value)));
  }
  return bytes;
}

function frame(firstByte, body) {
  return Uint8Array.from([firstByte, ...encodeVarInt(body.length), ...body]);
}

function encodeConnect(qrcodeID) {
  const properties = [
    0x15, ...encodeString('pass'),
    ...encodeUserProperties({
      tmeAppID: 'qqmusic',
      business: 'management',
      hashTag: qrcodeID,
      clientTag: 'management.user',
      userID: qrcodeID,
    }),
  ];
  const clientId = `${Date.now()}${Math.floor(Math.random() * 9000 + 1000)}`;
  return frame(0x10, [
    ...encodeString('MQTT'),
    5,
    0x02,
    (KEEP_ALIVE_SECONDS >> 8) & 0xff,
    KEEP_ALIVE_SECONDS & 0xff,
    ...encodeVarInt(properties.length),
    ...properties,
    ...encodeString(clientId),
  ]);
}

function encodeSubscribe(qrcodeID) {
  const properties = encodeUserProperties({
    authorization: 'tmelogin',
    pubsub: 'unicast',
  });
  return frame(0x82, [
    0, 1,
    ...encodeVarInt(properties.length),
    ...properties,
    ...encodeString(`management.qrcode_login/${qrcodeID}`),
    0x00,
  ]);
}

function encodePuback(packetId) {
  return frame(0x40, [(packetId >> 8) & 0xff, packetId & 0xff]);
}

function readString(data, offset) {
  const length = ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0);
  const end = offset + 2 + length;
  if (end > data.length) throw new Error('MQTT 字符串越界');
  return { value: decoder.decode(data.subarray(offset + 2, end)), end };
}

function parseProperties(data, offset) {
  const header = decodeVarInt(data, offset);
  if (!header) throw new Error('MQTT 属性长度缺失');
  let cursor = offset + header.length;
  const end = cursor + header.value;
  if (end > data.length) throw new Error('MQTT 属性越界');
  const userProperties = {};
  let serverReference;
  while (cursor < end) {
    const id = data[cursor] ?? 0;
    cursor += 1;
    if (id === 0x26) {
      const key = readString(data, cursor);
      const value = readString(data, key.end);
      userProperties[key.value] = value.value;
      cursor = value.end;
    } else if (id === 0x1c) {
      const reference = readString(data, cursor);
      serverReference = reference.value;
      cursor = reference.end;
    } else if ([0x03, 0x08, 0x09, 0x12, 0x15, 0x16, 0x1a, 0x1f].includes(id)) {
      const length = ((data[cursor] ?? 0) << 8) | (data[cursor + 1] ?? 0);
      cursor += 2 + length;
    } else if ([0x01, 0x17, 0x19, 0x24, 0x25, 0x28, 0x29, 0x2a].includes(id)) {
      cursor += 1;
    } else if ([0x13, 0x21, 0x22, 0x23].includes(id)) {
      cursor += 2;
    } else if ([0x02, 0x11, 0x18, 0x27].includes(id)) {
      cursor += 4;
    } else if (id === 0x0b) {
      const value = decodeVarInt(data, cursor);
      if (!value) throw new Error('MQTT 属性变长整数缺失');
      cursor += value.length;
    } else {
      throw new Error('未知 MQTT 属性');
    }
    if (cursor > end) throw new Error('MQTT 属性越界');
  }
  return { userProperties, serverReference, end };
}

function decodeBody(first, body) {
  const type = first >> 4;
  if (type === 2) {
    return {
      type: 'connack',
      reasonCode: body[1] ?? 0,
      serverReference: body.length > 2 ? parseProperties(body, 2).serverReference : undefined,
    };
  }
  if (type === 9) {
    const properties = decodeVarInt(body, 2);
    const start = properties ? 2 + properties.length + properties.value : 2;
    return {
      type: 'suback',
      packetId: ((body[0] ?? 0) << 8) | (body[1] ?? 0),
      reasonCodes: [...body.subarray(start)],
    };
  }
  if (type === 3) {
    const qos = (first >> 1) & 0x03;
    const topic = readString(body, 0);
    let cursor = topic.end;
    let packetId;
    if (qos > 0) {
      packetId = ((body[cursor] ?? 0) << 8) | (body[cursor + 1] ?? 0);
      cursor += 2;
    }
    const properties = parseProperties(body, cursor);
    return {
      type: 'publish',
      topic: topic.value,
      qos,
      packetId,
      payload: body.slice(properties.end),
      userProperties: properties.userProperties,
    };
  }
  if (type === 13) return { type: 'pingresp' };
  if (type === 14) return { type: 'disconnect', reasonCode: body[0] };
  if (type === 4) return { type: 'puback' };
  return { type: 'other' };
}

export function decodeMobileMqttPackets(buffer) {
  const packets = [];
  let offset = 0;
  while (offset < buffer.length) {
    const first = buffer[offset] ?? 0;
    const length = decodeVarInt(buffer, offset + 1);
    if (!length) break;
    const bodyStart = offset + 1 + length.length;
    const bodyEnd = bodyStart + length.value;
    if (bodyEnd > buffer.length) break;
    packets.push(decodeBody(first, buffer.subarray(bodyStart, bodyEnd)));
    offset = bodyEnd;
  }
  return { packets, rest: buffer.slice(offset) };
}

function readText(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

const PUSHED_COOKIE_NAMES = [
  'euin', 'encryptUin', 'refresh_token', 'refresh_key',
  'openid', 'access_token', 'tmeLoginType',
];

export function parseMobileCookiesPayload(payload) {
  let parsed;
  try {
    parsed = JSON.parse(decoder.decode(payload));
  } catch {
    return null;
  }
  const cookies = parsed?.cookies && typeof parsed.cookies === 'object' ? parsed.cookies : {};
  const candidateFields = [
    ['cookies.uin', cookies.uin?.value],
    ['cookies.qqmusic_uin', cookies.qqmusic_uin?.value],
    ['cookies.musicid', cookies.musicid?.value],
    ['cookies.str_musicid', cookies.str_musicid?.value],
    ['uin', parsed?.uin],
    ['musicid', parsed?.musicid],
    ['str_musicid', parsed?.str_musicid],
  ];
  const seen = new Set();
  const musicidCandidates = [];
  for (const [field, raw] of candidateFields) {
    const value = readText(raw);
    if (!/^\d{5,20}$/.test(value) || seen.has(value)) continue;
    seen.add(value);
    musicidCandidates.push({ field, value, length: value.length });
  }
  // qqmusic_uin can be a 19-digit encrypted id; the Login CGI expects the
  // plain account id when the payload carries one.
  const musicid = (musicidCandidates.find((item) => item.length <= 12) || musicidCandidates[0])?.value || '';
  const token = readText(cookies.qqmusic_key?.value ?? cookies.qm_keyst?.value ?? parsed?.musickey);
  if (!musicid || !token) return null;
  const pushed = {};
  for (const name of PUSHED_COOKIE_NAMES) {
    const value = readText(cookies[name]?.value);
    if (value && value.length <= 1024 && !/[;\s]/.test(value)) pushed[name] = value;
  }
  return { musicid, token, pushed, musicidCandidates, cookieFields: Object.keys(cookies).slice(0, 40), topFields: Object.keys(parsed || {}).slice(0, 40) };
}

export function connectMobileQrMqtt(qrcodeID, { onEvent, onState } = {}) {
  let socket = null;
  let pingTimer = 0;
  let closed = false;
  let redirects = 0;
  let subscribed = false;

  const emitState = (state, detail = {}) => {
    try { onState?.(state, detail); } catch {}
  };
  const emitEvent = (event) => {
    try { onEvent?.(event); } catch {}
  };

  function clearPing() {
    if (pingTimer) window.clearInterval(pingTimer);
    pingTimer = 0;
  }

  function connect(path) {
    if (closed) return;
    subscribed = false;
    emitState('connecting');
    let current;
    try {
      current = new WebSocket(`${MQTT_HOST}${path}`, ['mqtt']);
    } catch {
      emitState('error', { stage: 'connect' });
      return;
    }
    socket = current;
    current.binaryType = 'arraybuffer';
    let buffer = new Uint8Array(0);

    current.onopen = () => {
      if (closed || socket !== current) return;
      try {
        current.send(encodeConnect(qrcodeID));
      } catch {
        emitState('error', { stage: 'connect-send' });
      }
    };

    current.onmessage = (event) => {
      if (closed || socket !== current) return;
      const chunk = new Uint8Array(event.data);
      const merged = new Uint8Array(buffer.length + chunk.length);
      merged.set(buffer);
      merged.set(chunk, buffer.length);
      let decoded;
      try {
        decoded = decodeMobileMqttPackets(merged);
      } catch {
        emitState('error', { stage: 'decode' });
        try { current.close(); } catch {}
        return;
      }
      buffer = decoded.rest;
      for (const packet of decoded.packets) {
        if (packet.type === 'connack') {
          if (packet.reasonCode === 0) {
            try {
              current.send(encodeSubscribe(qrcodeID));
            } catch {
              emitState('error', { stage: 'subscribe-send' });
              continue;
            }
            clearPing();
            pingTimer = window.setInterval(() => {
              try { current.send(Uint8Array.from([0xc0, 0x00])); } catch {}
            }, (KEEP_ALIVE_SECONDS / 2) * 1000);
          } else if ([156, 157].includes(packet.reasonCode)
            && /^[A-Za-z0-9_-]{1,256}$/.test(packet.serverReference || '')) {
            if (redirects >= MAX_REDIRECTS) {
              emitState('error', { stage: 'redirect' });
              try { current.close(); } catch {}
              return;
            }
            redirects += 1;
            clearPing();
            current.onclose = null;
            current.onerror = null;
            try { current.close(); } catch {}
            connect(`/ws/handshake/${packet.serverReference}`);
            return;
          } else {
            emitState('error', { stage: 'connack', reasonCode: packet.reasonCode });
            try { current.close(); } catch {}
            return;
          }
        } else if (packet.type === 'suback') {
          if (packet.reasonCodes.some((code) => code >= 0x80)) {
            emitState('error', { stage: 'suback', reasonCode: packet.reasonCodes[0] });
            try { current.close(); } catch {}
            return;
          }
          subscribed = true;
          emitState('subscribed');
        } else if (packet.type === 'publish') {
          if (packet.qos === 1 && packet.packetId !== undefined) {
            try { current.send(encodePuback(packet.packetId)); } catch {}
          }
          const type = packet.userProperties.type;
          if (type === 'cookies') {
            const result = parseMobileCookiesPayload(packet.payload);
            emitEvent(result
              ? { type: 'cookies', ...result }
              : { type: 'failed', message: 'QQ 音乐确认消息缺少账号信息，请刷新二维码重试。' });
          } else if (['scanned', 'timeout', 'canceled'].includes(type)) {
            emitEvent({ type });
          }
        } else if (packet.type === 'disconnect') {
          emitState('error', { stage: 'disconnect', reasonCode: packet.reasonCode });
        }
      }
    };

    current.onerror = () => {
      if (!closed && socket === current) emitState('error', { stage: 'socket' });
    };
    current.onclose = () => {
      if (socket === current) {
        clearPing();
        subscribed = false;
      }
      if (!closed && socket === current) emitState('closed');
    };
  }

  connect('/ws/handshake');

  return {
    get subscribed() { return subscribed; },
    get open() { return Boolean(socket && socket.readyState === WebSocket.OPEN); },
    get readyState() { return socket ? socket.readyState : WebSocket.CLOSED; },
    close() {
      if (closed) return;
      closed = true;
      clearPing();
      const current = socket;
      socket = null;
      subscribed = false;
      if (!current) return;
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;
      try {
        if (current.readyState === WebSocket.OPEN) current.send(Uint8Array.from([0xe0, 0x00]));
      } catch {}
      try { current.close(); } catch {}
    },
  };
}
