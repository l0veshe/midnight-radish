const fs = require('fs');
const os = require('os');
const path = require('path');

const ACCOUNTS_DIR = path.join(os.homedir(), '.gemini', 'accounts');
const MANIFEST_PATH = path.join(ACCOUNTS_DIR, 'manifest.json');
const SETTINGS_PATH = path.join(ACCOUNTS_DIR, 'gui_settings.json');
const QUOTA_CACHE_PATH = path.join(ACCOUNTS_DIR, 'quota_cache.json');

function ensureAccountsDir() {
  if (!fs.existsSync(ACCOUNTS_DIR)) {
    fs.mkdirSync(ACCOUNTS_DIR, { recursive: true });
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  ensureAccountsDir();
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function loadManifest() {
  return readJsonSafe(MANIFEST_PATH, {});
}

function saveManifest(manifest) {
  writeJsonSafe(MANIFEST_PATH, manifest || {});
}

function sanitizeFilename(name) {
  return String(name || 'account').replace(/[\\/:*?"<>|]/g, '_');
}

function getTokenPathForEmail(email, manifestEntry) {
  if (manifestEntry && manifestEntry.token_file) {
    return manifestEntry.token_file;
  }
  return path.join(ACCOUNTS_DIR, `${sanitizeFilename(email)}.token`);
}

function readAccountToken(email, manifestEntry) {
  const tokenPath = getTokenPathForEmail(email, manifestEntry);
  if (!fs.existsSync(tokenPath)) return null;
  const raw = fs.readFileSync(tokenPath, 'utf8').replace(/^\uFEFF/, '').trim();
  return raw || null;
}

function writeAccountToken(email, tokenStr) {
  ensureAccountsDir();
  const tokenPath = path.join(ACCOUNTS_DIR, `${sanitizeFilename(email)}.token`);
  const clean = String(tokenStr || '').replace(/^\uFEFF/, '').trim();
  fs.writeFileSync(tokenPath, clean, 'utf8');
  return tokenPath;
}

function saveAccountToPool(email, tokenStr) {
  const tokenPath = writeAccountToken(email, tokenStr);
  const manifest = loadManifest();
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const savedAt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  manifest[email] = {
    label: email,
    email,
    token_file: tokenPath,
    saved_at: savedAt,
  };
  saveManifest(manifest);
  return manifest[email];
}

function removeAccountFromPool(email) {
  const manifest = loadManifest();
  const entry = manifest[email];
  if (entry && entry.token_file && fs.existsSync(entry.token_file)) {
    try {
      fs.unlinkSync(entry.token_file);
    } catch {}
  }
  delete manifest[email];
  saveManifest(manifest);

  const cache = loadQuotaCache();
  if (cache.results && cache.results[email]) {
    delete cache.results[email];
    saveQuotaCache(cache);
  }
  return manifest;
}

function getDefaultProxyUrl() {
  const envProxy = process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.https_proxy;
  if (envProxy && /^https?:\/\//i.test(envProxy.trim())) {
    return envProxy.trim();
  }
  return 'http://127.0.0.1:7890';
}

function loadSettings() {
  const defaults = {
    autoSyncMinutes: 10,
    proxyEnabled: true,
    proxyUrl: getDefaultProxyUrl(),
  };
  const saved = readJsonSafe(SETTINGS_PATH, {});
  const autoSync = Number(saved.autoSyncMinutes);
  return {
    autoSyncMinutes: [0, 5, 10, 15, 30].includes(autoSync) ? autoSync : defaults.autoSyncMinutes,
    proxyEnabled: typeof saved.proxyEnabled === 'boolean' ? saved.proxyEnabled : defaults.proxyEnabled,
    proxyUrl: typeof saved.proxyUrl === 'string' && saved.proxyUrl.trim() ? saved.proxyUrl.trim() : defaults.proxyUrl,
  };
}

function saveSettings(patch) {
  const current = loadSettings();
  const next = {
    autoSyncMinutes: patch.autoSyncMinutes !== undefined ? Number(patch.autoSyncMinutes) : current.autoSyncMinutes,
    proxyEnabled: patch.proxyEnabled !== undefined ? Boolean(patch.proxyEnabled) : current.proxyEnabled,
    proxyUrl: patch.proxyUrl !== undefined ? String(patch.proxyUrl || '').trim() : current.proxyUrl,
  };
  writeJsonSafe(SETTINGS_PATH, next);
  return next;
}

function maskProxyUrl(proxyUrl) {
  const raw = String(proxyUrl || '').trim();
  if (!raw) {
    return { valid: false, host: '', port: '', hasAuth: false, displayLabel: '未配置', plainProxyServer: '' };
  }
  try {
    const normalized = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
    const u = new URL(normalized);
    const port = u.port || (u.protocol === 'https:' ? '443' : '80');
    const hostPort = `${u.hostname}:${port}`;
    const hasAuth = Boolean(u.username || u.password);
    return {
      valid: Boolean(u.hostname),
      host: u.hostname,
      port,
      hasAuth,
      displayLabel: hasAuth ? `${hostPort} (含认证)` : hostPort,
      plainProxyServer: `${u.protocol}//${hostPort}`,
    };
  } catch {
    return { valid: false, host: '', port: '', hasAuth: false, displayLabel: '格式无效', plainProxyServer: '' };
  }
}

function loadQuotaCache() {
  const raw = readJsonSafe(QUOTA_CACHE_PATH, { lastSyncAt: null, results: {} });
  return {
    lastSyncAt: raw.lastSyncAt || null,
    results: raw.results && typeof raw.results === 'object' ? raw.results : {},
  };
}

function saveQuotaCache(cache) {
  writeJsonSafe(QUOTA_CACHE_PATH, {
    lastSyncAt: cache.lastSyncAt || null,
    results: cache.results || {},
  });
}

module.exports = {
  ACCOUNTS_DIR,
  MANIFEST_PATH,
  SETTINGS_PATH,
  QUOTA_CACHE_PATH,
  ensureAccountsDir,
  loadManifest,
  saveManifest,
  readAccountToken,
  writeAccountToken,
  saveAccountToPool,
  removeAccountFromPool,
  loadSettings,
  saveSettings,
  maskProxyUrl,
  loadQuotaCache,
  saveQuotaCache,
};
