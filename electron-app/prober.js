const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const tls = require('tls');
const { URL } = require('url');

const PROBE_DEBUG_LOG_PATH = path.join(os.homedir(), '.gemini', 'accounts', 'probe_debug.log');
const MAX_DEBUG_LOG_BYTES = 200 * 1024;

// Aligned with CLIProxyAPI (utils/quota/constants.ts)
const ANTIGRAVITY_HUB_VERSION = '2.23.0';
const ANTIGRAVITY_HUB_PLATFORM = 'darwin/arm64';
const ANTIGRAVITY_USER_AGENT = `antigravity/hub/${ANTIGRAVITY_HUB_VERSION} ${ANTIGRAVITY_HUB_PLATFORM}`;
const ANTIGRAVITY_CODE_ASSIST_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const ANTIGRAVITY_QUOTA_URLS = [
  'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
  'https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:retrieveUserQuotaSummary',
  'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
];
const ANTIGRAVITY_MODELS_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels';

function appendProbeDebugLog(entry) {
  try {
    const dir = path.dirname(PROBE_DEBUG_LOG_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const line = `${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`;
    let overwrite = false;
    if (fs.existsSync(PROBE_DEBUG_LOG_PATH)) {
      const stat = fs.statSync(PROBE_DEBUG_LOG_PATH);
      if (stat.size > MAX_DEBUG_LOG_BYTES) {
        overwrite = true;
      }
    }
    if (overwrite) {
      fs.writeFileSync(PROBE_DEBUG_LOG_PATH, line, 'utf8');
    } else {
      fs.appendFileSync(PROBE_DEBUG_LOG_PATH, line, 'utf8');
    }
  } catch {}
}

const OAUTH_CLIENT_ID = Buffer.from([
  49, 48, 55, 49, 48, 48, 54, 48, 54, 48, 53, 57, 49, 45, 116, 109, 104, 115, 115,
  105, 110, 50, 104, 50, 49, 108, 99, 114, 101, 50, 51, 53, 118, 116, 111, 108, 111,
  106, 104, 52, 103, 52, 48, 51, 101, 112, 46, 97, 112, 112, 115, 46, 103, 111, 111,
  103, 108, 101, 117, 115, 101, 114, 99, 111, 110, 116, 101, 110, 116, 46, 99, 111, 109,
]).toString('utf8');

const OAUTH_CLIENT_SECRET = Buffer.from([
  71, 79, 67, 83, 80, 88, 45, 75, 53, 56, 70, 87, 82, 52, 56, 54, 76, 100, 76, 74,
  49, 109, 76, 66, 56, 115, 88, 67, 52, 122, 54, 113, 68, 65, 102,
]).toString('utf8');

function openProxyTunnel(targetHost, targetPort, proxyUrl, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let parsedProxy;
    try {
      const normalized = /^https?:\/\//i.test(proxyUrl) ? proxyUrl : `http://${proxyUrl}`;
      parsedProxy = new URL(normalized);
    } catch {
      return reject(new Error('代理地址格式无效'));
    }

    const proxyHost = parsedProxy.hostname;
    const proxyPort = parseInt(parsedProxy.port || (parsedProxy.protocol === 'https:' ? '443' : '80'), 10);
    const headers = {
      Host: `${targetHost}:${targetPort}`,
    };
    if (parsedProxy.username || parsedProxy.password) {
      const cred = `${decodeURIComponent(parsedProxy.username)}:${decodeURIComponent(parsedProxy.password)}`;
      headers['Proxy-Authorization'] = `Basic ${Buffer.from(cred, 'utf8').toString('base64')}`;
    }

    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      timeout: timeoutMs,
    });

    req.on('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`代理 CONNECT 失败 (HTTP ${res.statusCode})`));
      }
      if (head && head.length > 0) {
        socket.unshift(head);
      }
      resolve(socket);
    });

    req.on('timeout', () => {
      req.destroy(new Error('连接代理超时'));
    });
    req.on('error', reject);
    req.end();
  });
}

function decodeChunkedBody(bodyBuf) {
  const parts = [];
  let offset = 0;
  while (offset < bodyBuf.length) {
    const crlfIdx = bodyBuf.indexOf('\r\n', offset);
    if (crlfIdx === -1) break;
    const sizeLine = bodyBuf.slice(offset, crlfIdx).toString('ascii').split(';')[0].trim();
    const chunkSize = parseInt(sizeLine, 16);
    if (!Number.isFinite(chunkSize) || chunkSize === 0) break;
    const dataStart = crlfIdx + 2;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > bodyBuf.length) {
      parts.push(bodyBuf.slice(dataStart));
      break;
    }
    parts.push(bodyBuf.slice(dataStart, dataEnd));
    offset = dataEnd + 2;
  }
  return Buffer.concat(parts);
}

async function httpsRequest(targetUrl, { method = 'GET', headers = {}, body = null, timeoutMs = 15000 } = {}, proxyUrl = null) {
  const u = new URL(targetUrl);
  const targetHost = u.hostname;
  const targetPort = parseInt(u.port || '443', 10);
  const hostHeader = targetPort === 443 ? targetHost : `${targetHost}:${targetPort}`;

  const bodyBuf = body !== null && body !== undefined
    ? (Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'))
    : null;

  const mergedHeaders = {
    Host: hostHeader,
    Connection: 'close',
    'Accept-Encoding': 'identity',
  };
  for (const [k, v] of Object.entries(headers || {})) {
    const lk = k.toLowerCase();
    if (lk === 'host' || lk === 'connection' || lk === 'accept-encoding' || lk === 'content-length') continue;
    mergedHeaders[k] = v;
  }
  if (bodyBuf !== null) {
    mergedHeaders['Content-Length'] = String(bodyBuf.length);
  }

  let headText = `${method} ${u.pathname}${u.search} HTTP/1.1\r\n`;
  for (const [k, v] of Object.entries(mergedHeaders)) {
    headText += `${k}: ${v}\r\n`;
  }
  headText += '\r\n';
  const reqBuf = bodyBuf !== null
    ? Buffer.concat([Buffer.from(headText, 'utf8'), bodyBuf])
    : Buffer.from(headText, 'utf8');

  let tunnelSocket = null;
  if (proxyUrl) {
    tunnelSocket = await openProxyTunnel(targetHost, targetPort, proxyUrl, timeoutMs);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const tlsSocket = tunnelSocket
      ? tls.connect({ socket: tunnelSocket, servername: targetHost })
      : tls.connect({ host: targetHost, port: targetPort, servername: targetHost });

    const chunks = [];
    tlsSocket.setTimeout(timeoutMs, () => {
      tlsSocket.destroy(new Error('请求超时'));
    });

    tlsSocket.once('secureConnect', () => {
      tlsSocket.write(reqBuf);
    });

    tlsSocket.on('data', (chunk) => {
      chunks.push(chunk);
    });

    tlsSocket.on('end', () => {
      try {
        const raw = Buffer.concat(chunks);
        const sepIdx = raw.indexOf('\r\n\r\n');
        if (sepIdx === -1) {
          return finish(new Error('HTTP 响应格式无效'));
        }
        const rawHead = raw.slice(0, sepIdx).toString('latin1');
        let rawBody = raw.slice(sepIdx + 4);
        const lines = rawHead.split('\r\n');
        const statusMatch = /^HTTP\/\d\.\d\s+(\d+)/.exec(lines[0] || '');
        const statusCode = statusMatch ? parseInt(statusMatch[1], 10) : 0;

        const resHeaders = {};
        for (let i = 1; i < lines.length; i++) {
          const colonIdx = lines[i].indexOf(':');
          if (colonIdx > 0) {
            const key = lines[i].slice(0, colonIdx).trim().toLowerCase();
            const val = lines[i].slice(colonIdx + 1).trim();
            resHeaders[key] = resHeaders[key] ? `${resHeaders[key]}, ${val}` : val;
          }
        }

        if (String(resHeaders['transfer-encoding'] || '').toLowerCase().includes('chunked')) {
          rawBody = decodeChunkedBody(rawBody);
        }

        finish(null, {
          statusCode,
          headers: resHeaders,
          text: rawBody.toString('utf8'),
        });
      } catch (e) {
        finish(e);
      }
    });

    tlsSocket.on('error', (err) => {
      if (tunnelSocket && !tunnelSocket.destroyed) tunnelSocket.destroy();
      finish(err);
    });

    tlsSocket.on('close', (hadError) => {
      if (!settled && !hadError) {
        finish(new Error('连接提前关闭'));
      }
    });
  });
}

function parseToken(raw) {
  if (!raw) return null;
  const clean = String(raw).replace(/^\uFEFF/, '').trim();
  try {
    if (clean.startsWith('go-keyring-base64:')) {
      const b64 = clean.slice('go-keyring-base64:'.length);
      const data = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
      return { format: 'base64', data };
    }
    if (clean.startsWith('{')) {
      const data = JSON.parse(clean);
      return { format: 'raw', data };
    }
  } catch {}
  return null;
}

function serializeToken(parsed, tokenUpdate) {
  if (!parsed || !parsed.data) return null;
  const update = typeof tokenUpdate === 'string'
    ? { accessToken: tokenUpdate }
    : (tokenUpdate || {});
  if (!update.accessToken) return null;

  const cloned = JSON.parse(JSON.stringify(parsed.data));
  if (!cloned.token) cloned.token = {};
  cloned.token.access_token = update.accessToken;
  if (typeof update.expiresIn === 'number' && Number.isFinite(update.expiresIn) && update.expiresIn > 0) {
    cloned.token.expiry = new Date(Date.now() + update.expiresIn * 1000).toISOString();
  }
  if (update.refreshToken) {
    cloned.token.refresh_token = update.refreshToken;
  }
  if (update.tokenType) {
    cloned.token.token_type = update.tokenType;
  }

  const jsonStr = JSON.stringify(cloned);
  if (parsed.format === 'base64') {
    return `go-keyring-base64:${Buffer.from(jsonStr, 'utf8').toString('base64')}`;
  }
  return jsonStr;
}

async function refreshAccessToken(refreshToken, proxyUrl) {
  if (!refreshToken) return null;
  const params = new URLSearchParams({
    client_id: OAUTH_CLIENT_ID,
    client_secret: OAUTH_CLIENT_SECRET,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  }).toString();

  const res = await httpsRequest(
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
      timeoutMs: 10000,
    },
    proxyUrl
  );
  if (res.statusCode < 200 || res.statusCode >= 300) {
    let detail = '';
    try {
      const errJson = JSON.parse(res.text || '{}');
      detail = [errJson.error, errJson.error_description].filter(Boolean).join(' - ');
    } catch {}
    let msg = `Token 续期失败 (HTTP ${res.statusCode}${detail ? `: ${detail}` : ''})`;
    if (detail.toLowerCase().includes('invalid_grant')) {
      msg += '，请重新登录后点击「保存当前账号」';
    }
    const err = new Error(msg);
    err.isTokenRefreshError = true;
    err.statusCode = res.statusCode;
    throw err;
  }
  const json = JSON.parse(res.text);
  if (!json.access_token) return null;
  return {
    accessToken: json.access_token,
    expiresIn: typeof json.expires_in === 'number' ? json.expires_in : null,
    refreshToken: json.refresh_token || null,
    tokenType: json.token_type || null,
  };
}

async function postGoogleApiWithRefresh(url, bodyObj, tokenState, proxyUrl) {
  const bodyStr = JSON.stringify(bodyObj || {});
  const callOnce = async (at) => httpsRequest(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${at}`,
        'Content-Type': 'application/json',
        'User-Agent': ANTIGRAVITY_USER_AGENT,
      },
      body: bodyStr,
      timeoutMs: 10000,
    },
    proxyUrl
  );

  let res = await callOnce(tokenState.accessToken);
  if (res.statusCode >= 200 && res.statusCode < 300) {
    tokenState.accessTokenVerified = true;
  }
  const needRefresh = res.statusCode === 401
    || (res.statusCode === 403 && !tokenState.accessTokenVerified);
  if (needRefresh && tokenState.refreshToken && !tokenState.didRefresh) {
    const refreshed = await refreshAccessToken(tokenState.refreshToken, proxyUrl);
    if (refreshed && refreshed.accessToken) {
      tokenState.accessToken = refreshed.accessToken;
      tokenState.expiresIn = refreshed.expiresIn;
      tokenState.newRefreshToken = refreshed.refreshToken;
      tokenState.tokenType = refreshed.tokenType;
      tokenState.didRefresh = true;
      res = await callOnce(refreshed.accessToken);
      if (res.statusCode >= 200 && res.statusCode < 300) {
        tokenState.accessTokenVerified = true;
      }
    }
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const err = new Error(`HTTP ${res.statusCode}`);
    err.statusCode = res.statusCode;
    err.body = res.text;
    throw err;
  }
  return {
    data: JSON.parse(res.text),
    headers: res.headers || {},
  };
}

async function extractEmail(tokenStr, proxyUrl) {
  const parsed = parseToken(tokenStr);
  if (!parsed || !parsed.data || !parsed.data.token) return null;
  const tokenState = {
    accessToken: parsed.data.token.access_token,
    refreshToken: parsed.data.token.refresh_token,
    didRefresh: false,
  };
  if (!tokenState.accessToken) return null;

  const callUserInfo = async (at) => httpsRequest(
    'https://www.googleapis.com/oauth2/v3/userinfo',
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${at}` },
      timeoutMs: 6000,
    },
    proxyUrl
  );

  try {
    let res = await callUserInfo(tokenState.accessToken);
    if (res.statusCode === 401 && tokenState.refreshToken) {
      const refreshed = await refreshAccessToken(tokenState.refreshToken, proxyUrl);
      if (refreshed && refreshed.accessToken) {
        tokenState.accessToken = refreshed.accessToken;
        res = await callUserInfo(refreshed.accessToken);
      }
    }
    if (res.statusCode >= 200 && res.statusCode < 300) {
      const data = JSON.parse(res.text);
      return data.email || null;
    }
  } catch {}
  return null;
}

function resolveServerTimeOffsetMs(headers) {
  if (!headers) return null;
  const rawDate = headers.date || headers.Date;
  if (!rawDate) return null;
  const serverMs = Date.parse(Array.isArray(rawDate) ? rawDate[0] : rawDate);
  if (!Number.isFinite(serverMs)) return null;
  return serverMs - Date.now();
}

function formatResetCountdown(resetTimeIso, pct, serverTimeOffsetMs = 0) {
  if (resetTimeIso) {
    const ts = Date.parse(resetTimeIso);
    if (Number.isFinite(ts)) {
      const nowMs = Date.now() + (Number.isFinite(serverTimeOffsetMs) ? serverTimeOffsetMs : 0);
      const diffMs = ts - nowMs;
      if (diffMs <= 0) return '即将刷新';
      const totalMins = Math.floor(diffMs / 60000);
      const days = Math.floor(totalMins / (60 * 24));
      const hours = Math.floor((totalMins % (60 * 24)) / 60);
      const mins = totalMins % 60;
      if (days >= 1) return `${days} 天 ${hours} 小时 后刷新`;
      if (hours >= 1) return `${hours} 小时 ${mins} 分钟 后刷新`;
      return `${Math.max(1, mins)} 分钟 后刷新`;
    }
  }
  if (pct >= 99.9) return '额度可用';
  const used = Math.round((100 - pct) * 10) / 10;
  return `已用 ${used}%`;
}

function resolveTierDisplay(loadResp) {
  if (!loadResp || typeof loadResp !== 'object') return '--';
  const paidTier = loadResp.paidTier || loadResp.paid_tier;
  const currentTier = loadResp.currentTier || loadResp.current_tier;
  const effectiveTier = (paidTier && (paidTier.id || paidTier.name)) ? paidTier : currentTier;
  if (!effectiveTier) return 'Free';

  const tierId = String(effectiveTier.id || '').trim().toLowerCase();
  const tierName = String(effectiveTier.name || '').trim();
  const planMap = {
    'free-tier': 'Free',
    'g1-pro-tier': 'Pro',
    'g1-ultra-tier': 'Ultra',
    'g1-ultra-lite-tier': 'Ultra Lite',
  };
  if (tierId && planMap[tierId]) return planMap[tierId];

  const combined = `${tierId} ${tierName.toLowerCase()}`;
  if (combined.includes('ultra-lite') || combined.includes('ultra lite')) return 'Ultra Lite';
  if (combined.includes('ultra')) return 'Ultra';
  if (combined.includes('pro')) return 'Pro';
  if (combined.includes('free') || combined.includes('legacy')) return 'Free';
  return tierName || effectiveTier.id || 'Free';
}

function normalizeQuotaFraction(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.endsWith('%')) {
      const parsed = Number(trimmed.slice(0, -1));
      return Number.isFinite(parsed) ? parsed / 100 : null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const BUCKET_WINDOW_ORDER = new Map([
  ['5h', 0],
  ['five-hour', 0],
  ['five_hour', 0],
  ['weekly', 1],
  ['week', 1],
]);

function compareQuotaBuckets(a, b) {
  const ordA = BUCKET_WINDOW_ORDER.get((a.window || '').toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
  const ordB = BUCKET_WINDOW_ORDER.get((b.window || '').toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
  if (ordA !== ordB) return ordA - ordB;
  return String(a.label || '').localeCompare(String(b.label || ''));
}

function buildAntigravityQuotaGroups(payload) {
  const groups = payload && Array.isArray(payload.groups) ? payload.groups : [];
  const result = [];

  for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
    const group = groups[groupIndex];
    if (!group || typeof group !== 'object') continue;
    const label = String(group.displayName ?? group.display_name ?? '').trim() || `Quota Group ${groupIndex + 1}`;
    const groupId = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `quota-group-${groupIndex + 1}`;
    const rawBuckets = Array.isArray(group.buckets) ? group.buckets : [];
    const parsedBuckets = [];

    for (let bucketIndex = 0; bucketIndex < rawBuckets.length; bucketIndex++) {
      const bucket = rawBuckets[bucketIndex];
      if (!bucket || typeof bucket !== 'object') continue;

      let remainingFraction = normalizeQuotaFraction(bucket.remainingFraction ?? bucket.remaining_fraction);
      if (remainingFraction === null) {
        const usedFraction = normalizeQuotaFraction(bucket.usedFraction ?? bucket.used_fraction);
        if (usedFraction !== null) {
          remainingFraction = Math.max(0, Math.min(1, 1 - usedFraction));
        } else if (bucket.resetTime ?? bucket.reset_time) {
          remainingFraction = 0;
        } else {
          continue;
        }
      }

      const winRaw = bucket.window ? String(bucket.window).trim() : '';
      const rawId = String(bucket.bucketId ?? bucket.bucket_id ?? '').trim() || `${groupId}-${winRaw || 'bucket'}-${bucketIndex + 1}`;
      const bLabel = String(bucket.displayName ?? bucket.display_name ?? bucket.description ?? '').trim() || winRaw || rawId;
      const resetTime = String(bucket.resetTime ?? bucket.reset_time ?? '').trim() || null;

      parsedBuckets.push({
        id: rawId,
        label: bLabel,
        window: winRaw,
        remainingFraction,
        resetTime,
        description: bucket.description ? String(bucket.description).trim() : '',
      });
    }

    if (parsedBuckets.length > 0) {
      parsedBuckets.sort(compareQuotaBuckets);
      result.push({
        id: groupId,
        label,
        description: group.description ? String(group.description).trim() : '',
        buckets: parsedBuckets,
      });
    }
  }

  return result;
}

function mergeQuotaGroups(collectedGroups, groups) {
  for (const group of groups) {
    const existing = collectedGroups.get(group.id);
    if (!existing) {
      collectedGroups.set(group.id, {
        ...group,
        buckets: [...group.buckets],
      });
      continue;
    }
    const existingIds = new Set(existing.buckets.map((b) => b.id));
    for (const b of group.buckets) {
      if (!existingIds.has(b.id)) {
        existing.buckets.push(b);
      }
    }
    existing.buckets.sort(compareQuotaBuckets);
  }
}

function buildBucket(bucket, serverTimeOffsetMs = 0) {
  if (!bucket || bucket.rem === null || bucket.rem === undefined) {
    return { pct: null, resetTime: null, resetText: '无数据', hasData: false };
  }
  const pct = Math.round(Math.max(0, Math.min(1, bucket.rem)) * 1000) / 10;
  return {
    pct,
    resetTime: bucket.reset || null,
    resetText: formatResetCountdown(bucket.reset, pct, serverTimeOffsetMs),
    hasData: true,
  };
}

function extractPoolsFromGroups(groups) {
  const g5 = { rem: null, reset: null };
  const gw = { rem: null, reset: null };
  const c5 = { rem: null, reset: null };
  const cw = { rem: null, reset: null };

  for (const grp of groups || []) {
    const gText = `${grp.label || ''} ${grp.description || ''}`.toLowerCase();
    const grpClaude = gText.includes('claude') || gText.includes('gpt') || gText.includes('anthropic');
    const grpGemini = gText.includes('gemini') || gText.includes('flash') || gText.includes('pro')
      || gText.includes('neon') || gText.includes('carbon') || gText.includes('argon')
      || gText.includes('hydrogen') || gText.includes('orchestrator');

    for (const b of grp.buckets || []) {
      const idLower = String(b.id || '').toLowerCase();
      const bText = `${idLower} ${b.label || ''} ${b.description || ''}`.toLowerCase();
      const winLower = String(b.window || '').toLowerCase();

      const isClaude = idLower.startsWith('3p-') || grpClaude || bText.includes('claude') || bText.includes('gpt');
      const isGemini = !isClaude && (
        idLower.startsWith('gemini-') || grpGemini || bText.includes('gemini') || bText.includes('flash')
        || bText.includes('pro') || bText.includes('neon') || bText.includes('carbon')
        || bText.includes('argon') || bText.includes('hydrogen') || bText.includes('orchestrator')
      );
      if (!isClaude && !isGemini) continue;

      const is5h = ['5h', 'five-hour', 'five_hour'].includes(winLower)
        || idLower.endsWith('-5h')
        || bText.includes('5h')
        || bText.includes('five hour')
        || bText.includes('5-hour');
      const isWk = ['weekly', 'week'].includes(winLower)
        || idLower.endsWith('-weekly')
        || bText.includes('weekly')
        || bText.includes('week')
        || bText.includes('7d');

      const rem = b.remainingFraction;
      const rst = b.resetTime || null;

      if (isGemini) {
        if (is5h && (g5.rem === null || rem < g5.rem)) { g5.rem = rem; g5.reset = rst; }
        else if (isWk && (gw.rem === null || rem < gw.rem)) { gw.rem = rem; gw.reset = rst; }
      } else if (isClaude) {
        if (is5h && (c5.rem === null || rem < c5.rem)) { c5.rem = rem; c5.reset = rst; }
        else if (isWk && (cw.rem === null || rem < cw.rem)) { cw.rem = rem; cw.reset = rst; }
      }
    }
  }

  return { gotSummary: (groups || []).length > 0, g5, gw, c5, cw };
}

function parseQuotaSummary(sumResp) {
  const groups = buildAntigravityQuotaGroups(sumResp);
  return extractPoolsFromGroups(groups);
}

function parseAvailableModels(modelsResp, serverTimeOffsetMs = 0) {
  const models = (modelsResp && modelsResp.models) || {};
  const mGem5h = { rem: null, reset: null };
  const mGemWk = { rem: null, reset: null };
  const mCla5h = { rem: null, reset: null };
  const mClaWk = { rem: null, reset: null };
  const nowMs = Date.now() + (Number.isFinite(serverTimeOffsetMs) ? serverTimeOffsetMs : 0);

  const put = (bucket, rem, rst) => {
    if (bucket.rem === null || rem < bucket.rem) {
      bucket.rem = rem;
      bucket.reset = rst;
    }
  };

  for (const [mId, mInfo] of Object.entries(models)) {
    if (!mInfo || mInfo.isInternal || !mInfo.quotaInfo) continue;
    let rem = normalizeQuotaFraction(mInfo.quotaInfo.remainingFraction);
    if (rem === null) {
      if (mInfo.quotaInfo.resetTime) rem = 0;
      else continue;
    }
    const rst = mInfo.quotaInfo.resetTime || null;
    const lower = mId.toLowerCase();
    if ((lower.includes('preview') || lower.includes('tab_')) && rem >= 0.999 && !rst) continue;

    const rstMs = rst ? Date.parse(rst) : NaN;
    // A reset more than 6 hours away belongs to the weekly window, not the 5-hour window.
    const isWeekly = Number.isFinite(rstMs) && (rstMs - nowMs) > 6 * 3600 * 1000;

    if (lower.includes('claude') || lower.includes('gpt')) {
      put(isWeekly ? mClaWk : mCla5h, rem, rst);
    } else if (
      lower.includes('gemini') || lower.includes('flash') || lower.includes('pro')
      || lower.includes('neon') || lower.includes('carbon') || lower.includes('argon')
      || lower.includes('hydrogen')
    ) {
      put(isWeekly ? mGemWk : mGem5h, rem, rst);
    }
  }

  const gemAll = [mGem5h, mGemWk].filter((b) => b.rem !== null).sort((a, b) => a.rem - b.rem)[0] || { rem: null, reset: null };
  const claAll = [mCla5h, mClaWk].filter((b) => b.rem !== null).sort((a, b) => a.rem - b.rem)[0] || { rem: null, reset: null };

  return {
    mGem5h,
    mGemWk,
    mCla5h,
    mClaWk,
    mGemMin: gemAll.rem,
    mGemRst: gemAll.reset,
    mClaMin: claAll.rem,
    mClaRst: claAll.reset,
  };
}

async function probeAccount(knownEmail, rawToken, proxyUrl = null) {
  const parsed = parseToken(rawToken);
  if (!parsed || !parsed.data || !parsed.data.token) {
    return {
      ok: false,
      email: knownEmail || '',
      tier: '--',
      status: '拨测异常',
      score: -1,
      error: '凭据格式无效',
      refreshedRawToken: null,
      gemini5h: buildBucket(null),
      geminiWeekly: buildBucket(null),
      claude5h: buildBucket(null),
      claudeWeekly: buildBucket(null),
    };
  }

  const tokenState = {
    accessToken: parsed.data.token.access_token,
    refreshToken: parsed.data.token.refresh_token,
    expiresIn: null,
    newRefreshToken: null,
    tokenType: null,
    didRefresh: false,
  };

  let email = knownEmail || '';
  let tier = '--';
  let projectId = null;
  let loadError = null;
  const summaryErrors = [];
  let serverTimeOffsetMs = 0;
  const collectedGroups = new Map();

  try {
    try {
      const { data: loadResp } = await postGoogleApiWithRefresh(
        ANTIGRAVITY_CODE_ASSIST_URL,
        { metadata: { ideType: 'ANTIGRAVITY' } },
        tokenState,
        proxyUrl
      );
      tier = resolveTierDisplay(loadResp);
      if (loadResp && loadResp.cloudaicompanionProject) {
        projectId = String(loadResp.cloudaicompanionProject);
      }
    } catch (e) {
      if (e && e.isTokenRefreshError) throw e;
      loadError = e ? e.message : 'loadCodeAssist failed';
    }

    if (!email) {
      try {
        const res = await httpsRequest(
          'https://www.googleapis.com/oauth2/v3/userinfo',
          { method: 'GET', headers: { Authorization: `Bearer ${tokenState.accessToken}` }, timeoutMs: 5000 },
          proxyUrl
        );
        if (res.statusCode >= 200 && res.statusCode < 300) {
          email = JSON.parse(res.text).email || '';
        }
      } catch {}
    }

    const payload = projectId ? { project: projectId } : {};

    // CLIProxyAPI multi-endpoint merge sequence:
    // daily -> sandbox -> prod, merging buckets until a gemini-* pool is available.
    for (const url of ANTIGRAVITY_QUOTA_URLS) {
      try {
        const { data: sumResp, headers } = await postGoogleApiWithRefresh(
          url,
          payload,
          tokenState,
          proxyUrl
        );
        const groups = buildAntigravityQuotaGroups(sumResp);
        if (groups.length === 0) {
          summaryErrors.push({ url, error: 'empty groups' });
          continue;
        }
        if (collectedGroups.size === 0) {
          const offset = resolveServerTimeOffsetMs(headers);
          if (offset !== null) serverTimeOffsetMs = offset;
        }
        mergeQuotaGroups(collectedGroups, groups);

        const hasGemini = Array.from(collectedGroups.values()).some((g) =>
          g.buckets.some((b) => String(b.id || '').toLowerCase().startsWith('gemini-'))
        );
        if (hasGemini) break;
      } catch (e) {
        if (e && e.isTokenRefreshError) throw e;
        summaryErrors.push({
          url,
          statusCode: e && e.statusCode ? e.statusCode : null,
          message: e ? e.message : 'retrieveUserQuotaSummary failed',
          body: e && e.body ? String(e.body).slice(0, 500) : null,
        });
      }
    }

    const mergedGroups = Array.from(collectedGroups.values());
    let { gotSummary, g5, gw, c5, cw } = extractPoolsFromGroups(mergedGroups);

    // Last-resort fallback only if all retrieveUserQuotaSummary endpoints returned nothing
    if (!gotSummary || (g5.rem === null && gw.rem === null && c5.rem === null && cw.rem === null)) {
      const { data: modelsResp, headers: modelsHeaders } = await postGoogleApiWithRefresh(
        ANTIGRAVITY_MODELS_URL,
        payload,
        tokenState,
        proxyUrl
      );
      if (serverTimeOffsetMs === 0) {
        const offset = resolveServerTimeOffsetMs(modelsHeaders);
        if (offset !== null) serverTimeOffsetMs = offset;
      }
      const { mGem5h, mGemWk, mCla5h, mClaWk } = parseAvailableModels(modelsResp, serverTimeOffsetMs);
      if (g5.rem === null && mGem5h.rem !== null) { g5.rem = mGem5h.rem; g5.reset = mGem5h.reset; }
      if (gw.rem === null && mGemWk.rem !== null) { gw.rem = mGemWk.rem; gw.reset = mGemWk.reset; }
      if (c5.rem === null && mCla5h.rem !== null) { c5.rem = mCla5h.rem; c5.reset = mCla5h.reset; }
      if (cw.rem === null && mClaWk.rem !== null) { cw.rem = mClaWk.rem; cw.reset = mClaWk.reset; }
    }

    appendProbeDebugLog({
      email,
      tier,
      projectId,
      loadError,
      summaryErrors,
      gotSummary,
      serverTimeOffsetMs,
      buckets: { g5, gw, c5, cw },
    });

    const rG5 = buildBucket(g5, serverTimeOffsetMs);
    const rGw = buildBucket(gw, serverTimeOffsetMs);
    const rC5 = buildBucket(c5, serverTimeOffsetMs);
    const rCw = buildBucket(cw, serverTimeOffsetMs);

    const refreshedRawToken = tokenState.didRefresh
      ? serializeToken(parsed, {
          accessToken: tokenState.accessToken,
          expiresIn: tokenState.expiresIn,
          refreshToken: tokenState.newRefreshToken,
          tokenType: tokenState.tokenType,
        })
      : null;

    const pcts = [rG5.pct, rGw.pct, rC5.pct, rCw.pct].filter((v) => v !== null);
    if (pcts.length === 0) {
      return {
        ok: false,
        email,
        tier,
        status: '拨测异常',
        score: -1,
        error: '未返回配额信息',
        refreshedRawToken,
        gemini5h: rG5,
        geminiWeekly: rGw,
        claude5h: rC5,
        claudeWeekly: rCw,
      };
    }

    const minPct = Math.min(...pcts);
    const status = minPct <= 0 ? '额度耗尽' : minPct < 20 ? '额度紧张' : '额度正常';

    return {
      ok: true,
      email,
      tier,
      status,
      score: minPct,
      error: '',
      refreshedRawToken,
      gemini5h: rG5,
      geminiWeekly: rGw,
      claude5h: rC5,
      claudeWeekly: rCw,
    };
  } catch (err) {
    appendProbeDebugLog({
      email,
      tier,
      projectId,
      loadError,
      summaryErrors,
      probeError: err ? err.message : '拨测失败',
    });
    return {
      ok: false,
      email: knownEmail || '',
      tier: '--',
      status: '拨测异常',
      score: -1,
      error: err.message || '拨测失败',
      refreshedRawToken: null,
      gemini5h: buildBucket(null),
      geminiWeekly: buildBucket(null),
      claude5h: buildBucket(null),
      claudeWeekly: buildBucket(null),
    };
  }
}

module.exports = {
  parseToken,
  serializeToken,
  refreshAccessToken,
  extractEmail,
  probeAccount,
  buildAntigravityQuotaGroups,
  parseQuotaSummary,
  parseAvailableModels,
  buildBucket,
  formatResetCountdown,
};
