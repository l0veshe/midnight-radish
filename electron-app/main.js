const path = require('path');
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, dialog } = require('electron');
const accounts = require('./accounts');
const wincred = require('./wincred');
const prober = require('./prober');

let mainWindow = null;
let tray = null;
let isQuitting = false;

let cachedProcessCount = 0;
let cachedCurrentToken = null;
let probingSet = new Set();
let isProbingAll = false;
let nextSyncAt = null;
let syncTimer = null;
let pollTimer = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createAppIcon() {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dx = x - 15.5;
      const dy = y - 15.5;
      const dist = Math.sqrt(dx * dx + dy * dy);
      // Rounded square mask
      const inBox = x >= 2 && x <= 29 && y >= 2 && y <= 29;
      const corner = (x < 7 || x > 24) && (y < 7 || y > 24) && Math.hypot(
        x < 7 ? 7 - x : x - 24,
        y < 7 ? 7 - y : y - 24
      ) > 5.5;
      if (!inBox || corner) {
        buf[idx] = 0; buf[idx + 1] = 0; buf[idx + 2] = 0; buf[idx + 3] = 0;
        continue;
      }
      // Sparkle star in center
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      const isStar = (ax < 1.6 && ay < 8.5) || (ay < 1.6 && ax < 8.5) || (dist < 4.2);
      if (isStar) {
        // Cyan/white sparkle (BGRA)
        buf[idx] = 250; buf[idx + 1] = 225; buf[idx + 2] = 140; buf[idx + 3] = 255;
      } else {
        // Deep blue rounded badge (BGRA)
        buf[idx] = 216; buf[idx + 1] = 95; buf[idx + 2] = 29; buf[idx + 3] = 255;
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function getRefreshTokenFromRaw(raw) {
  const parsed = prober.parseToken(raw);
  return parsed && parsed.data && parsed.data.token ? parsed.data.token.refresh_token || null : null;
}

function tokensMatch(rawA, rawB) {
  if (!rawA || !rawB) return false;
  const rfA = getRefreshTokenFromRaw(rawA);
  const rfB = getRefreshTokenFromRaw(rawB);
  if (rfA && rfB) return rfA === rfB;
  return rawA.trim() === rawB.trim();
}

function getActiveProxyUrl(settings) {
  if (settings && settings.proxyEnabled && settings.proxyUrl) {
    return settings.proxyUrl;
  }
  return null;
}

function buildState() {
  const manifest = accounts.loadManifest();
  const settings = accounts.loadSettings();
  const cache = accounts.loadQuotaCache();
  const maskedProxy = accounts.maskProxyUrl(settings.proxyUrl);

  let activeEmail = null;
  let activeStatus = cachedCurrentToken ? 'unsaved' : 'none';

  const accountList = [];
  let okCount = 0;
  let errorCount = 0;
  let bestAccount = null;

  for (const [email, entry] of Object.entries(manifest)) {
    const savedToken = accounts.readAccountToken(email, entry);
    const isActive = Boolean(cachedCurrentToken && savedToken && tokensMatch(cachedCurrentToken, savedToken));
    if (isActive) {
      activeEmail = email;
      activeStatus = 'saved';
    }

    const q = (cache.results && cache.results[email]) || null;
    if (q) {
      if (q.ok) {
        okCount++;
        if (!bestAccount || q.score > bestAccount.score) {
          bestAccount = { email, score: q.score };
        }
      } else {
        errorCount++;
      }
    }

    accountList.push({
      email,
      savedAt: entry.saved_at || '',
      isActive,
      probing: probingSet.has(email),
      quota: q,
    });
  }

  let activeScore = null;
  if (activeEmail && cache.results && cache.results[activeEmail] && cache.results[activeEmail].ok) {
    activeScore = cache.results[activeEmail].score;
  }

  return {
    accounts: accountList,
    activeEmail,
    activeStatus,
    activeScore,
    processCount: cachedProcessCount,
    summary: {
      totalCount: accountList.length,
      okCount,
      errorCount,
      lastSyncAt: cache.lastSyncAt,
      bestAccount,
    },
    settings: {
      autoSyncMinutes: settings.autoSyncMinutes,
      proxyEnabled: settings.proxyEnabled,
      proxyHost: maskedProxy.host,
      proxyPort: maskedProxy.port,
      proxyHasAuth: maskedProxy.hasAuth,
      proxyDisplay: maskedProxy.displayLabel,
      proxyValid: maskedProxy.valid,
    },
    isProbingAll,
    nextSyncAt,
  };
}

function sendToast(message, type = 'info') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('toast', { message, type });
  }
}

function broadcastState() {
  const state = buildState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state-updated', state);
  }
  updateTrayMenu(state);
  return state;
}

function updateTrayMenu(state) {
  if (!tray) return;
  const accountItems = state.accounts.map((acc) => {
    const tier = acc.quota && acc.quota.tier && acc.quota.tier !== '--' ? acc.quota.tier : '';
    const pct = acc.quota && acc.quota.ok ? `${acc.quota.score}%` : '--';
    const badge = [tier, pct].filter(Boolean).join(' · ');
    return {
      label: `${acc.isActive ? '✓ ' : '  '}${acc.email} (${badge})`,
      click: () => handleSwitchAccount(acc.email),
    };
  });

  const template = [
    {
      label: '显示主窗口',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: 'separator' },
    ...(accountItems.length > 0 ? accountItems : [{ label: '暂无已保存账号', enabled: false }]),
    { type: 'separator' },
    { label: '⚡ 一键切最高额度', click: () => handleSwitchBest() },
    { label: '↻ 立即全部拨测', click: () => probeAllAccounts() },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

async function refreshLiveStatus() {
  const [token, count] = await Promise.all([
    wincred.readCurrentToken().catch(() => null),
    wincred.getAntigravityProcessCount().catch(() => 0),
  ]);
  const changed = token !== cachedCurrentToken || count !== cachedProcessCount;
  cachedCurrentToken = token;
  cachedProcessCount = count;
  return changed;
}

function resetAutoSyncSchedule() {
  const settings = accounts.loadSettings();
  if (settings.autoSyncMinutes > 0) {
    nextSyncAt = Date.now() + settings.autoSyncMinutes * 60 * 1000;
  } else {
    nextSyncAt = null;
  }
}

async function probeSingleAccount(email, { silent = false } = {}) {
  const manifest = accounts.loadManifest();
  const entry = manifest[email];
  if (!entry) return null;
  const rawToken = accounts.readAccountToken(email, entry);
  if (!rawToken) return null;

  const settings = accounts.loadSettings();
  const proxyUrl = getActiveProxyUrl(settings);

  probingSet.add(email);
  broadcastState();

  try {
    const res = await prober.probeAccount(email, rawToken, proxyUrl);
    if (res.refreshedRawToken) {
      accounts.writeAccountToken(email, res.refreshedRawToken);
    }
    const { refreshedRawToken, ...cacheEntry } = res;
    const cache = accounts.loadQuotaCache();
    cache.results[email] = { ...cacheEntry, probedAt: new Date().toISOString() };
    cache.lastSyncAt = new Date().toISOString();
    accounts.saveQuotaCache(cache);
    if (!silent) {
      sendToast(res.ok ? `${email} 拨测完成` : `${email} 拨测异常: ${res.error}`, res.ok ? 'success' : 'error');
    }
    return cacheEntry;
  } finally {
    probingSet.delete(email);
    broadcastState();
  }
}

async function probeAllAccounts() {
  if (isProbingAll) return buildState();
  const manifest = accounts.loadManifest();
  const emails = Object.keys(manifest);
  resetAutoSyncSchedule();

  if (emails.length === 0) {
    return broadcastState();
  }

  isProbingAll = true;
  for (const e of emails) probingSet.add(e);
  broadcastState();

  const settings = accounts.loadSettings();
  const proxyUrl = getActiveProxyUrl(settings);

  try {
    const results = await Promise.all(
      emails.map(async (email) => {
        const rawToken = accounts.readAccountToken(email, manifest[email]);
        if (!rawToken) {
          return [email, {
            ok: false,
            email,
            tier: '--',
            status: '拨测异常',
            score: -1,
            error: 'Token 文件缺失',
            gemini5h: { pct: null, resetText: '无数据', hasData: false },
            geminiWeekly: { pct: null, resetText: '无数据', hasData: false },
            claude5h: { pct: null, resetText: '无数据', hasData: false },
            claudeWeekly: { pct: null, resetText: '无数据', hasData: false },
          }];
        }
        const res = await prober.probeAccount(email, rawToken, proxyUrl);
        if (res.refreshedRawToken) {
          accounts.writeAccountToken(email, res.refreshedRawToken);
        }
        const { refreshedRawToken, ...cacheEntry } = res;
        return [email, { ...cacheEntry, probedAt: new Date().toISOString() }];
      })
    );

    const cache = accounts.loadQuotaCache();
    for (const [email, entry] of results) {
      cache.results[email] = entry;
    }
    cache.lastSyncAt = new Date().toISOString();
    accounts.saveQuotaCache(cache);
  } finally {
    isProbingAll = false;
    probingSet.clear();
    await refreshLiveStatus();
    broadcastState();
  }
  return buildState();
}

async function handleSwitchAccount(email) {
  const manifest = accounts.loadManifest();
  const entry = manifest[email];
  if (!entry) {
    sendToast(`未找到账号 ${email}`, 'error');
    return buildState();
  }
  const token = accounts.readAccountToken(email, entry);
  if (!token) {
    sendToast(`${email} 的 Token 文件缺失`, 'error');
    return buildState();
  }

  try {
    sendToast(`正在切换至 ${email}...`, 'info');
    await wincred.killAllAntigravityProcesses();
    await wincred.writeCurrentToken(token);
    cachedCurrentToken = token;
    const settings = accounts.loadSettings();
    wincred.launchAntigravity(settings);
    await new Promise((r) => setTimeout(r, 800));
    await refreshLiveStatus();
    sendToast(`已切换至 ${email}`, 'success');
  } catch (err) {
    sendToast(`切换失败: ${err.message}`, 'error');
  }
  return broadcastState();
}

async function handleSwitchBest() {
  const state = buildState();
  const best = state.summary.bestAccount;
  if (!best) {
    sendToast('暂无可用额度数据，请先执行一次拨测', 'error');
    return state;
  }
  if (state.activeEmail === best.email) {
    sendToast(`当前已是最高额度账号 (${best.email})`, 'info');
    return state;
  }
  return handleSwitchAccount(best.email);
}

async function handleSaveCurrent() {
  try {
    const current = await wincred.readCurrentToken();
    if (!current) {
      sendToast('Windows 凭据管理器中未检测到当前登录账号', 'error');
      return buildState();
    }
    cachedCurrentToken = current;
    const settings = accounts.loadSettings();
    const proxyUrl = getActiveProxyUrl(settings);
    const email = await prober.extractEmail(current, proxyUrl);
    if (!email) {
      sendToast('无法解析当前账号邮箱，请检查代理连接或重新登录', 'error');
      return buildState();
    }
    accounts.saveAccountToPool(email, current);
    sendToast(`已保存账号 ${email}`, 'success');
    await probeSingleAccount(email, { silent: true });
    await refreshLiveStatus();
  } catch (err) {
    sendToast(`保存失败: ${err.message}`, 'error');
  }
  return broadcastState();
}

async function handleLogoutAndAdd() {
  try {
    const current = await wincred.readCurrentToken();
    if (current) {
      const manifest = accounts.loadManifest();
      const alreadySaved = Object.entries(manifest).some(([e, entry]) => {
        const tok = accounts.readAccountToken(e, entry);
        return tok && tokensMatch(current, tok);
      });
      if (!alreadySaved) {
        const res = await dialog.showMessageBox(mainWindow, {
          type: 'question',
          buttons: ['先保存并登出', '直接登出', '取消'],
          defaultId: 0,
          cancelId: 2,
          title: '添加新账号',
          message: '检测到当前已登录账号尚未保存到账号池，是否在登出前先保存？',
        });
        if (res.response === 2) return buildState();
        if (res.response === 0) {
          await handleSaveCurrent();
        }
      }
    }
    await wincred.killAllAntigravityProcesses();
    await wincred.deleteCurrentToken();
    cachedCurrentToken = null;
    const settings = accounts.loadSettings();
    wincred.launchAntigravity(settings);
    await new Promise((r) => setTimeout(r, 800));
    await refreshLiveStatus();
    sendToast('已退出登录并重启 Antigravity，请在新窗口登录账号后点击“保存当前账号”', 'info');
  } catch (err) {
    sendToast(`登出重登失败: ${err.message}`, 'error');
  }
  return broadcastState();
}

async function handleDeleteAccount(email) {
  const res = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['确认删除', '取消'],
    defaultId: 1,
    cancelId: 1,
    title: '删除账号',
    message: `确定从账号池中删除 ${email} 吗？`,
  });
  if (res.response !== 0) return buildState();
  accounts.removeAccountFromPool(email);
  sendToast(`已删除 ${email}`, 'info');
  return broadcastState();
}

async function handleKillProcesses() {
  try {
    await wincred.killAllAntigravityProcesses();
    await refreshLiveStatus();
    sendToast('已终止所有 Antigravity 相关进程', 'success');
  } catch (err) {
    sendToast(`终止进程失败: ${err.message}`, 'error');
  }
  return broadcastState();
}

function createWindow() {
  const icon = createAppIcon();
  mainWindow = new BrowserWindow({
    width: 780,
    height: 560,
    minWidth: 680,
    minHeight: 460,
    frame: false,
    backgroundColor: '#0B1120',
    icon,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  tray = new Tray(icon);
  tray.setToolTip('午夜蘑菇 - Antigravity 账号切换 & 额度监控');
  tray.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isVisible()) {
        mainWindow.focus();
      } else {
        mainWindow.show();
      }
    }
  });
}

function registerIpcHandlers() {
  ipcMain.handle('get-state', async () => {
    await refreshLiveStatus();
    return broadcastState();
  });
  ipcMain.handle('probe-all', () => probeAllAccounts());
  ipcMain.handle('probe-one', (_e, email) => probeSingleAccount(email));
  ipcMain.handle('switch-account', (_e, email) => handleSwitchAccount(email));
  ipcMain.handle('switch-best', () => handleSwitchBest());
  ipcMain.handle('save-current', () => handleSaveCurrent());
  ipcMain.handle('logout-and-add', () => handleLogoutAndAdd());
  ipcMain.handle('delete-account', (_e, email) => handleDeleteAccount(email));
  ipcMain.handle('kill-processes', () => handleKillProcesses());
  ipcMain.handle('update-settings', (_e, patch) => {
    const p = { ...(patch || {}) };
    if (p.proxyHost !== undefined || p.proxyPort !== undefined) {
      const current = accounts.loadSettings();
      let oldUser = '';
      let oldPass = '';
      try {
        if (current.proxyUrl) {
          const u = new URL(/^https?:\/\//i.test(current.proxyUrl) ? current.proxyUrl : `http://${current.proxyUrl}`);
          oldUser = u.username ? decodeURIComponent(u.username) : '';
          oldPass = u.password ? decodeURIComponent(u.password) : '';
        }
      } catch {}
      const host = String(p.proxyHost || '').trim();
      const port = String(p.proxyPort || '').trim();
      if (!host || !port) {
        p.proxyUrl = '';
      } else {
        const useUser = p.keepExistingAuth ? oldUser : String(p.proxyUser || '').trim();
        const usePass = p.keepExistingAuth ? oldPass : String(p.proxyPass || '').trim();
        if (useUser) {
          p.proxyUrl = `http://${encodeURIComponent(useUser)}:${encodeURIComponent(usePass)}@${host}:${port}`;
        } else {
          p.proxyUrl = `http://${host}:${port}`;
        }
      }
      delete p.proxyHost;
      delete p.proxyPort;
      delete p.proxyUser;
      delete p.proxyPass;
      delete p.keepExistingAuth;
    }
    accounts.saveSettings(p);
    if (p.autoSyncMinutes !== undefined) {
      resetAutoSyncSchedule();
    }
    sendToast('设置已保存', 'success');
    return broadcastState();
  });
  ipcMain.handle('window-minimize', () => { if (mainWindow) mainWindow.minimize(); });
  ipcMain.handle('window-maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('window-close', () => { if (mainWindow) mainWindow.hide(); });
  ipcMain.handle('app-quit', () => {
    isQuitting = true;
    app.quit();
  });
}

app.whenReady().then(async () => {
  accounts.ensureAccountsDir();
  registerIpcHandlers();
  createWindow();
  resetAutoSyncSchedule();
  await refreshLiveStatus();
  broadcastState();

  // Trigger initial background probe
  probeAllAccounts();

  // Poll processes & active credential every 5s
  pollTimer = setInterval(async () => {
    const changed = await refreshLiveStatus();
    if (changed) broadcastState();
  }, 5000);

  // Auto sync check every 1s
  syncTimer = setInterval(() => {
    if (nextSyncAt && Date.now() >= nextSyncAt && !isProbingAll) {
      probeAllAccounts();
    }
  }, 1000);
});

app.on('before-quit', () => {
  isQuitting = true;
  if (pollTimer) clearInterval(pollTimer);
  if (syncTimer) clearInterval(syncTimer);
});
