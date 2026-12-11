let currentState = null;

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatPct(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) return '--';
  const rounded = Math.round(Number(pct) * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded}%`;
}

function colorClassForPct(pct) {
  if (pct === null || pct === undefined) return 'gray';
  if (pct >= 50) return 'green';
  if (pct >= 20) return 'amber';
  return 'red';
}

function formatTimeHHMMSS(iso) {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function showToast(message, type = 'info') {
  const host = $('toast-host');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

function compactResetText(text) {
  const s = String(text || '').trim();
  if (!s || s === '额度可用') return '';
  if (s === '即将刷新') return '即将';
  let m = /^(\d+)\s*天\s*(\d+)\s*小时\s*后刷新$/.exec(s);
  if (m) return `${m[1]}天${m[2]}时`;
  m = /^(\d+)\s*小时\s*(\d+)\s*分钟\s*后刷新$/.exec(s);
  if (m) return `${m[1]}h${m[2]}m`;
  m = /^(\d+)\s*分钟\s*后刷新$/.exec(s);
  if (m) return `${m[1]}m`;
  return s;
}

function renderBucketRow(label, bucket) {
  const b = bucket || { pct: null, resetText: '无数据', hasData: false };
  const hasData = b.hasData && b.pct !== null && b.pct !== undefined;
  const cls = hasData ? colorClassForPct(b.pct) : 'gray';
  const pctStr = hasData ? formatPct(b.pct) : '--';
  const widthPct = hasData ? Math.max(0, Math.min(100, Number(b.pct))) : 0;
  const resetShort = hasData ? compactResetText(b.resetText) : (b.resetText || '无数据');

  return `
    <div class="quota-row" title="${escapeHtml(b.resetText || '')}">
      <span class="quota-label">${escapeHtml(label)}</span>
      <div class="progress-track">
        <div class="progress-fill fill-${cls}" style="width: ${widthPct}%;"></div>
      </div>
      <span class="quota-pct pct-${cls}">${pctStr}</span>
      ${resetShort ? `<span class="quota-reset">${escapeHtml(resetShort)}</span>` : ''}
    </div>
  `;
}

function renderAccountCard(acc) {
  const q = acc.quota;
  const isOk = q && q.ok;
  const tier = q && q.tier && q.tier !== '--' ? q.tier : 'Free';
  const statusLabel = acc.probing
    ? '拨测中...'
    : q
      ? q.status
      : '未拨测';

  let dotClass = 'dot-gray';
  let statusTagClass = 'tag-tier';
  if (acc.probing) {
    dotClass = 'dot-amber';
    statusTagClass = 'tag-warn';
  } else if (q) {
    if (q.status === '额度正常') { dotClass = 'dot-green'; statusTagClass = 'tag-ok'; }
    else if (q.status === '额度紧张') { dotClass = 'dot-amber'; statusTagClass = 'tag-warn'; }
    else { dotClass = 'dot-red'; statusTagClass = 'tag-err'; }
  }

  const switchBtn = acc.isActive
    ? `<button class="btn btn-secondary btn-sm" data-action="switch" data-email="${escapeHtml(acc.email)}">✓ 当前账号</button>`
    : `<button class="btn btn-primary btn-sm" data-action="switch" data-email="${escapeHtml(acc.email)}">⚡ 一键切换</button>`;

  const g5 = q ? q.gemini5h : null;
  const gw = q ? q.geminiWeekly : null;
  const c5 = q ? q.claude5h : null;
  const cw = q ? q.claudeWeekly : null;

  return `
    <div class="account-card ${acc.isActive ? 'is-active' : ''}">
      <div class="card-header">
        <div class="card-identity">
          <span class="dot ${dotClass}"></span>
          <span class="card-email">${escapeHtml(acc.email)}</span>
          <span class="tag tag-tier">套餐 ${escapeHtml(tier)}</span>
          <span class="tag ${statusTagClass}">${escapeHtml(statusLabel)}</span>
          ${acc.isActive ? '<span class="tag tag-active">使用中</span>' : ''}
          ${q && !isOk && q.error ? `<span class="quota-reset">${escapeHtml(q.error)}</span>` : ''}
        </div>
        <div class="card-actions">
          ${switchBtn}
          <button class="btn btn-dark btn-sm" data-action="probe" data-email="${escapeHtml(acc.email)}" ${acc.probing ? 'disabled' : ''}>${acc.probing ? '拨测中' : '拨测'}</button>
          <button class="btn btn-dark btn-sm" data-action="delete" data-email="${escapeHtml(acc.email)}">删除</button>
        </div>
      </div>

      <div class="pools-grid">
        <div class="pool-box">
          <div class="pool-header">GEMINI</div>
          ${renderBucketRow('5h', g5)}
          ${renderBucketRow('周限', gw)}
        </div>
        <div class="pool-box">
          <div class="pool-header">CLAUDE &amp; GPT</div>
          ${renderBucketRow('5h', c5)}
          ${renderBucketRow('周限', cw)}
        </div>
      </div>
    </div>
  `;
}

function renderState(state) {
  currentState = state;
  if (!state) return;

  // Header status pills
  const pillAccDot = $('pill-account-dot');
  const pillAccText = $('pill-account-text');
  if (state.activeStatus === 'saved') {
    pillAccDot.className = 'dot dot-green';
    pillAccText.textContent = state.activeEmail;
  } else if (state.activeStatus === 'unsaved') {
    pillAccDot.className = 'dot dot-amber';
    pillAccText.textContent = '已登录 (未保存)';
  } else {
    pillAccDot.className = 'dot dot-gray';
    pillAccText.textContent = '未登录';
  }

  const pillProcDot = $('pill-process-dot');
  const pillProcText = $('pill-process-text');
  if (state.processCount > 0) {
    pillProcDot.className = 'dot dot-green';
    pillProcText.textContent = `Antigravity 运行中 · ${state.processCount} 进程`;
  } else {
    pillProcDot.className = 'dot dot-gray';
    pillProcText.textContent = 'Antigravity 未运行';
  }

  // Toolbar
  $('select-autosync').value = String(state.settings.autoSyncMinutes);
  const probeAllBtn = $('btn-probe-all');
  probeAllBtn.disabled = Boolean(state.isProbingAll);
  probeAllBtn.textContent = state.isProbingAll ? '↻ 正在拨测...' : '↻ 立即全部拨测';

  // KPIs
  $('kpi-total').textContent = String(state.summary.totalCount);
  $('kpi-health').textContent = `正常 ${state.summary.okCount} · 异常 ${state.summary.errorCount}`;
  $('kpi-last-sync').textContent = `上次同步: ${formatTimeHHMMSS(state.summary.lastSyncAt)}`;

  if (state.summary.bestAccount) {
    $('kpi-best-pct').textContent = formatPct(state.summary.bestAccount.score);
    $('kpi-best-email').textContent = state.summary.bestAccount.email;
  } else {
    $('kpi-best-pct').textContent = '--';
    $('kpi-best-email').textContent = state.summary.totalCount > 0 ? '点击全部拨测' : '暂无账号';
  }

  if (state.activeStatus === 'saved') {
    $('kpi-active-pct').textContent = state.activeScore !== null ? formatPct(state.activeScore) : '--';
    $('kpi-active-email').textContent = state.activeEmail;
  } else if (state.activeStatus === 'unsaved') {
    $('kpi-active-pct').textContent = '--';
    $('kpi-active-email').textContent = '已登录 (未保存)';
  } else {
    $('kpi-active-pct').textContent = '--';
    $('kpi-active-email').textContent = '未登录';
  }

  // Account cards
  const container = $('accounts-container');
  if (state.accounts.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-title">暂无已保存账号</div>
        <div class="empty-desc">先在 Antigravity 中登录 Google 账号，然后点击左下角「保存当前账号」添加到账号池。</div>
      </div>
    `;
  } else {
    container.innerHTML = state.accounts.map(renderAccountCard).join('');
  }

  // Footer proxy controls
  $('chk-proxy-enabled').checked = Boolean(state.settings.proxyEnabled);
  const badge = $('proxy-badge');
  badge.textContent = state.settings.proxyDisplay || '未配置';
  badge.classList.toggle('disabled', !state.settings.proxyEnabled);

  updateCountdown();
}

function updateCountdown() {
  const el = $('text-countdown');
  if (!currentState || !currentState.nextSyncAt || currentState.settings.autoSyncMinutes === 0) {
    el.textContent = '自动同步已关闭';
    return;
  }
  const diffSec = Math.max(0, Math.floor((currentState.nextSyncAt - Date.now()) / 1000));
  const mm = String(Math.floor(diffSec / 60)).padStart(2, '0');
  const ss = String(diffSec % 60).padStart(2, '0');
  el.textContent = `下次同步 ${mm}:${ss}`;
}

function openProxyModal() {
  if (!currentState) return;
  $('inp-proxy-host').value = currentState.settings.proxyHost || '127.0.0.1';
  $('inp-proxy-port').value = currentState.settings.proxyPort || '7890';
  $('inp-proxy-user').value = '';
  $('inp-proxy-pass').value = '';

  const hasAuth = Boolean(currentState.settings.proxyHasAuth);
  $('row-keep-auth').classList.toggle('hidden', !hasAuth);
  $('chk-keep-auth').checked = hasAuth;
  $('row-auth-inputs').classList.toggle('hidden', hasAuth);

  $('proxy-modal').classList.remove('hidden');
}

function closeProxyModal() {
  $('proxy-modal').classList.add('hidden');
}

// Event bindings
$('btn-min').addEventListener('click', () => window.api.windowMinimize());
$('btn-max').addEventListener('click', () => window.api.windowMaximize());
$('btn-close').addEventListener('click', () => window.api.windowClose());
$('btn-quit').addEventListener('click', () => window.api.appQuit());

$('select-autosync').addEventListener('change', (e) => {
  window.api.updateSettings({ autoSyncMinutes: Number(e.target.value) });
});

$('btn-switch-best').addEventListener('click', () => window.api.switchBest());
$('btn-probe-all').addEventListener('click', () => window.api.probeAll());
$('btn-save-current').addEventListener('click', () => window.api.saveCurrent());
$('btn-logout-add').addEventListener('click', () => window.api.logoutAndAdd());
$('btn-kill-all').addEventListener('click', () => window.api.killProcesses());

$('chk-proxy-enabled').addEventListener('change', (e) => {
  window.api.updateSettings({ proxyEnabled: e.target.checked });
});

$('btn-config-proxy').addEventListener('click', openProxyModal);
$('btn-modal-close').addEventListener('click', closeProxyModal);
$('btn-modal-cancel').addEventListener('click', closeProxyModal);

$('chk-keep-auth').addEventListener('change', (e) => {
  $('row-auth-inputs').classList.toggle('hidden', e.target.checked);
});

$('btn-modal-save').addEventListener('click', async () => {
  const host = $('inp-proxy-host').value.trim();
  const port = $('inp-proxy-port').value.trim();
  const keepExistingAuth = !$('row-keep-auth').classList.contains('hidden') && $('chk-keep-auth').checked;
  const user = $('inp-proxy-user').value.trim();
  const pass = $('inp-proxy-pass').value;
  await window.api.updateSettings({
    proxyHost: host,
    proxyPort: port,
    proxyUser: user,
    proxyPass: pass,
    keepExistingAuth,
  });
  closeProxyModal();
});

$('accounts-container').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.getAttribute('data-action');
  const email = btn.getAttribute('data-email');
  if (!email) return;
  if (action === 'switch') window.api.switchAccount(email);
  else if (action === 'probe') window.api.probeOne(email);
  else if (action === 'delete') window.api.deleteAccount(email);
});

window.api.onStateUpdate(renderState);
window.api.onToast((payload) => {
  if (payload && payload.message) {
    showToast(payload.message, payload.type || 'info');
  }
});

setInterval(updateCountdown, 1000);
window.api.getState().then(renderState);
