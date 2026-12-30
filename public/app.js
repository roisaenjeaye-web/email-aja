const state = {
  presets: [],
  recipients: [],
  columns: [],
  foundCompanies: [],
  senderPool: [],
  loadedProfileId: null,
  smtpProfiles: [],
  templates: [],
  currentLogs: [],
  page: 'home',
  dbConnected: false,
  isVercel: false,
  googleEnabled: false,
  googleCallbackUrl: '',
  registrationEnabled: true,
  needsBootstrapAdmin: false,
  maxFileBytes: 15 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
  attachmentError: false,
  resumeJob: null,
  user: null,
  authMode: 'login',
  clientCancel: false,
  pollTimer: null,
  pollInFlight: false
};

// Google Fonts dimuat non-blocking (sebelumnya <link> di <head> memblokir render).
(function loadWebFonts() {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&display=swap';
  document.head.appendChild(link);
})();

const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input?.url || '';
  if (url.startsWith('/api/')) {
    const pin = sessionStorage.getItem('app_pin') || '';
    if (pin) {
      const headers = new Headers(init.headers || {});
      headers.set('x-app-pin', pin);
      init = { ...init, headers };
    }
  }
  const res = await nativeFetch(input, init);
  // Session expired / user logged out elsewhere: bring the auth gate back
  if (res.status === 401) {
    try {
      const data = await res.clone().json();
      if (data.requiresAuth && state.user) {
        state.user = null;
        renderAuthUI();
        setFeedback('authFeedback', 'Sesi kamu berakhir. Silakan login kembali.', true);
      }
    } catch (_) { }
  }
  return res;
};

const el = (id) => document.getElementById(id);

function setFeedback(id, message, isError = false) {
  const node = el(id);
  node.textContent = message || '';
  node.className = 'feedback ' + (message ? (isError ? 'err' : 'ok') : '');
}

// ==================== Multi-Page Router & Sidebar Toolbar ====================

const PAGES = {
  home: 'Home',
  search: 'Search — AI Riset & Cari Target',
  database: 'Database TiDB',
  smtp: 'Pengirim & Pool Rotasi',
  recipients: 'Daftar Target',
  composer: 'Tulis Email',
  send: 'Kirim & Monitor',
  history: 'Riwayat Pengiriman',
  admin: 'Panel Admin'
};

// Kompatibilitas dengan hash lama (#sec-ai, #sec-smtp, dst)
const PAGE_ALIASES = {
  'sec-ai': 'search',
  'sec-finder': 'search',
  'sec-tidb': 'database',
  'sec-smtp': 'smtp',
  'sec-recipients': 'recipients',
  'sec-composer': 'composer',
  'sec-send': 'send',
  'sec-history': 'history',
  'sec-admin': 'admin'
};

function resolvePage(raw) {
  const key = String(raw || '')
    .replace(/^#\/?/, '')
    .trim()
    .toLowerCase();
  if (!key || key === 'top') return 'home';
  if (Object.prototype.hasOwnProperty.call(PAGES, key)) return key;
  if (Object.prototype.hasOwnProperty.call(PAGE_ALIASES, key)) return PAGE_ALIASES[key];
  return 'home';
}

function closeMobileSidebar() {
  const sidebar = el('sidebar');
  const overlay = el('sidebarOverlay');
  if (sidebar) sidebar.classList.remove('open');
  if (overlay) overlay.classList.remove('open');
}

function navigateTo(page, { silent = false, keepScroll = false } = {}) {
  let target = resolvePage(page);
  // Halaman admin hanya untuk admin (user biasa dialihkan ke Home)
  if (target === 'admin' && state.user && state.user.role !== 'admin') target = 'home';
  state.page = target;

  document.querySelectorAll('.page').forEach((p) => {
    p.classList.toggle('active', p.dataset.page === target);
  });
  document.querySelectorAll('.sb-link, .ea-mobile-dock a[data-page]').forEach((a) => {
    a.classList.toggle('active', a.dataset.page === target);
  });

  const title = PAGES[target] || 'Home';
  if (el('pageTitle')) el('pageTitle').textContent = title;
  document.title = `${title} — Email Aja`;

  closeMobileSidebar();
  if (!keepScroll) {
    try {
      window.scrollTo({ top: 0, behavior: 'instant' });
    } catch (_) {
      window.scrollTo(0, 0);
    }
  }

  const nextHash = `#/${target}`;
  if (!silent && window.location.hash !== nextHash) {
    window.location.hash = nextHash;
  }

  // Lazy-load heavy tables only when user actually visits those pages
  if (target === 'history' && state.dbConnected && (!state.historyLoaded || state.user)) {
    state.historyLoaded = true;
    refreshTiDbHistory();
  } else if (target === 'admin' && state.user?.role === 'admin') {
    loadAdminOverview();
  } else if (target === 'send') {
    updateSendReadiness();
  }
}

function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  try {
    localStorage.setItem('emailaja_sidebar_collapsed_v1', collapsed ? '1' : '0');
  } catch (_) { }
}

function initSidebar() {
  let saved = false;
  try {
    saved = localStorage.getItem('emailaja_sidebar_collapsed_v1') === '1';
  } catch (_) { }
  setSidebarCollapsed(saved);

  const toggleBtn = el('btnSidebarToggle');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
    });
  }

  const hamburger = el('btnHamburger');
  const sidebar = el('sidebar');
  const overlay = el('sidebarOverlay');
  if (hamburger && sidebar) {
    hamburger.addEventListener('click', () => {
      const isOpen = sidebar.classList.toggle('open');
      if (overlay) overlay.classList.toggle('open', isOpen);
    });
  }
  if (overlay) overlay.addEventListener('click', closeMobileSidebar);

  document.querySelectorAll('.sb-link').forEach((link) => {
    link.addEventListener('click', () => {
      if (window.matchMedia('(max-width: 900px)').matches) closeMobileSidebar();
    });
  });

  window.addEventListener('hashchange', () => {
    navigateTo(window.location.hash, { silent: true });
  });
}

const FREE_MAIL_DOMAINS_UI = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.id', 'ymail.com',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'proton.me'
]);

function inferCompanyClient(email) {
  const parts = String(email || '').trim().toLowerCase().split('@');
  if (parts.length !== 2) return '';
  const dom = parts[1];
  if (!dom || FREE_MAIL_DOMAINS_UI.has(dom)) return 'Perusahaan Bapak/Ibu';
  const base = (dom.split('.')[0] || '').replace(/[-_]+/g, ' ').trim();
  if (!base) return 'Perusahaan Bapak/Ibu';
  return base.length <= 3 ? base.toUpperCase() : base.split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function inferNameClient(email) {
  const parts = String(email || '').trim().split('@');
  if (parts.length !== 2) return 'Bapak/Ibu';
  const local = parts[0].replace(/\+.*$/, '');
  if (/^(hr|hrd|rekrut|rekrutmen|recruit|recruitment|talent|career|careers|karir|karier|jobs|job|hiring|people|magang|intern)/i.test(local)) {
    return 'Tim HRD / Rekrutmen';
  }
  if (/^(sponsor|sponsorship|marketing|brand|promo|pr|comms|media|event|csr)/i.test(local)) {
    return 'Tim Marketing / Sponsorship';
  }
  if (/^(partner|partners|partnership|partnerships|bd|business|collab|kerjasama|kemitraan|sales|growth)/i.test(local)) {
    return 'Tim Partnership';
  }
  if (/^(info|hello|halo|contact|kontak|admin|support|cs|office|mail|sekretariat)/i.test(local)) {
    return 'Bapak/Ibu';
  }
  const tokens = local.replace(/[0-9]+/g, '').split(/[._-]+/).filter((t) => t.length >= 2);
  if (tokens.length >= 1 && tokens.length <= 3) {
    return tokens.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  }
  return 'Bapak/Ibu';
}

function renderTemplateClient(tpl, vars = {}) {
  const norm = {};
  for (const [k, v] of Object.entries(vars)) {
    norm[String(k).trim().toLowerCase()] = v == null ? '' : String(v);
  }
  if (norm.email) {
    if (!String(norm.nama || '').trim()) norm.nama = inferNameClient(norm.email);
    if (!String(norm.perusahaan || '').trim()) norm.perusahaan = inferCompanyClient(norm.email);
  }
  return String(tpl || '').replace(/\{\{\s*([^}|]+?)(?:\|([^}]*))?\s*\}\}/g, (_, rawKey, fallback) => {
    const key = rawKey.trim().toLowerCase();
    const val = Object.prototype.hasOwnProperty.call(norm, key) ? norm[key] : '';
    if (val) return val;
    if (fallback !== undefined) return fallback.trim();
    if (norm.email && key === 'posisi') return 'yang tersedia';
    return '';
  });
}

function getSmtpConfig() {
  const passVal = el('smtpPass').value;
  return {
    profileId: !passVal && state.loadedProfileId ? state.loadedProfileId : undefined,
    host: el('smtpHost').value.trim(),
    port: Number(el('smtpPort').value) || 587,
    secure: el('smtpSecure').checked,
    user: el('smtpUser').value.trim(),
    pass: passVal
  };
}

let previewTimer = null;
function schedulePreview() {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 70);
}

let estimateTimer = null;
function scheduleEstimate() {
  if (estimateTimer) clearTimeout(estimateTimer);
  estimateTimer = setTimeout(updateEstimate, 60);
}

function updatePreview() {
  const sample = state.recipients[0] || {
    email: 'hrd@contoh.com',
    nama: 'Ibu Sinta',
    perusahaan: 'PT Teknologi Maju',
    posisi: 'Software Engineering Intern'
  };
  el('previewSubject').textContent = renderTemplateClient(el('emailSubject').value, sample);
  el('previewBody').textContent = renderTemplateClient(el('emailBody').value, sample);
  updateEstimate();
}

function updateEstimate() {
  const badge = el('estimateBadge');
  if (!badge) return;
  const count = state.recipients.length;
  const delay = Number(el('delaySeconds').value) || 0;
  const jitter = Number(el('jitterSeconds').value) || 0;
  let nextText;
  if (!count) {
    nextText = 'Estimasi waktu: -';
  } else {
    const avgSec = (count - 1) * (delay + jitter / 2);
    const mins = Math.floor(avgSec / 60);
    const secs = Math.round(avgSec % 60);
    nextText = `Estimasi waktu: ~${mins}m ${secs}d (${count} email)`;
  }
  if (badge.textContent !== nextText) {
    badge.textContent = nextText;
  }
}

function updateSendReadiness() {
  const badge = el('sendReadinessBadge');
  if (!badge) return;
  const targetCount = state.recipients.length;
  const fileCount = (el('attachments')?.files || []).length;
  const poolCount = state.senderPool.length;
  const senderText = poolCount > 0 ? `${poolCount} akun rotasi` : (el('smtpUser')?.value.trim() ? '1 akun' : 'belum diisi');
  const nextText = `Target: ${targetCount} | Pengirim: ${senderText} | Lampiran: ${fileCount}`;
  if (badge.textContent !== nextText) {
    badge.textContent = nextText;
  }
}

function renderRecipientsTable() {
  el('recipientCountBadge').textContent = `${state.recipients.length} target`;
  if (el('homeStatTargets')) el('homeStatTargets').textContent = String(state.recipients.length);
  updateSendReadiness();
  const wrap = el('recipientPreviewWrap');
  if (!state.recipients.length) {
    wrap.classList.add('hidden');
    updatePreview();
    return;
  }

  wrap.classList.remove('hidden');
  const cols = state.columns.length ? state.columns : Object.keys(state.recipients[0]);

  el('recipientTableHead').innerHTML = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
  el('recipientTableBody').innerHTML = state.recipients
    .slice(0, 50)
    .map((r) => `<tr>${cols.map((c) => `<td>${escapeHtml(r[c] || '')}</td>`).join('')}</tr>`)
    .join('');

  updatePreview();
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function loadPresets() {
  const res = await fetch('/api/presets');
  const data = await res.json();
  state.presets = data.presets || [];

  const select = el('presetSelect');
  select.innerHTML = state.presets
    .map((p) => `<option value="${p.id}">${p.label} — [${p.tier}]</option>`)
    .join('');

  select.addEventListener('change', () => applyPreset(select.value));
  applyPreset(select.value);

  if (data.defaults?.user) el('smtpUser').value = data.defaults.user;
}

function applyPreset(presetId) {
  const preset = state.presets.find((p) => p.id === presetId);
  if (!preset) return;
  if (preset.host) el('smtpHost').value = preset.host;
  el('smtpPort').value = preset.port || 587;
  el('smtpSecure').checked = Boolean(preset.secure);
  el('presetHint').textContent = preset.hint || '';
}

async function verifySmtpConnection() {
  setFeedback('smtpFeedback', 'Menguji koneksi SMTP...');
  try {
    const res = await fetch('/api/verify-smtp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(getSmtpConfig())
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Gagal verifikasi');
    setFeedback('smtpFeedback', data.message, false);
  } catch (err) {
    setFeedback('smtpFeedback', err.message, true);
  }
}

async function parseRecipientsFromText(overrideText = null) {
  const text = (overrideText !== null ? String(overrideText) : el('recipientsText').value).trim();
  if (!text) {
    state.recipients = [];
    renderRecipientsTable();
    setFeedback('recipientsFeedback', '');
    return 0;
  }
  const res = await fetch('/api/parse-csv', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text })
  });
  const data = await res.json();
  if (data.ok) {
    state.recipients = data.recipients;
    state.columns = data.columns;
    renderRecipientsTable();
    const dupNote = data.duplicatesRemoved > 0 ? ` (${data.duplicatesRemoved} duplikat dibuang)` : '';
    if (data.duplicatesRemoved > 0) {
      el('recipientCountBadge').textContent = `${data.recipients.length} target${dupNote}`;
    }
    setFeedback(
      'recipientsFeedback',
      data.recipients.length
        ? `${data.recipients.length} target valid siap dikirim${dupNote}!`
        : 'Tidak ada alamat email yang valid ditemukan di teks tersebut.',
      data.recipients.length === 0
    );
    return data.recipients.length;
  }
  return 0;
}

async function handleCsvUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/parse-csv', { method: 'POST', body: form });
  const data = await res.json();
  if (data.ok) {
    state.recipients = data.recipients;
    state.columns = data.columns;
    renderRecipientsTable();
    if (data.duplicatesRemoved > 0) {
      el('recipientCountBadge').textContent = `${data.recipients.length} target (${data.duplicatesRemoved} duplikat dibuang)`;
    }
  } else {
    alert(data.error || 'Gagal membaca file CSV');
  }
}

function downloadSampleCsv() {
  const csv = [
    'email,nama,perusahaan,posisi',
    'hrd@perusahaan-a.com,Ibu Sinta,PT Teknologi Nusantara,Backend Intern',
    'career@startup-b.id,Tim Rekrutmen,Startup Inovasi,Frontend Intern',
    'magang@korporasi-c.co.id,Pak Budi,Korporasi C,Data Analyst Intern'
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'contoh-target-magang.csv';
  a.click();
  URL.revokeObjectURL(url);
}

function buildFormDataWithAttachments() {
  const form = new FormData();
  const files = el('attachments').files;
  for (const file of files) {
    form.append('attachments', file);
  }
  form.append('smtpConfig', JSON.stringify(getSmtpConfig()));
  form.append('fromName', el('fromName').value.trim());
  form.append('fromEmail', el('fromEmail').value.trim());
  form.append('replyTo', el('replyTo').value.trim());
  form.append('subject', el('emailSubject').value);
  form.append('body', el('emailBody').value);
  form.append('isHtml', String(el('isHtml').checked));
  return form;
}

async function sendTestEmail() {
  const testEmail = el('testEmail').value.trim();
  if (!testEmail) {
    setFeedback('sendFeedback', 'Masukkan alamat email tujuan tes terlebih dahulu.', true);
    return;
  }
  if (!validateAttachments()) return;
  setFeedback('sendFeedback', 'Mengirim email tes...');
  try {
    const form = buildFormDataWithAttachments();
    form.append('testEmail', testEmail);
    form.append('sampleRecipient', JSON.stringify(state.recipients[0] || {
      email: testEmail,
      nama: 'Budi (Test)',
      perusahaan: 'PT Contoh Indonesia',
      posisi: 'Software Intern'
    }));

    const res = await fetch('/api/send-test', { method: 'POST', body: form });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Gagal kirim tes');
    setFeedback('sendFeedback', data.message, false);
  } catch (err) {
    setFeedback('sendFeedback', err.message, true);
  }
}

async function startBulkJob() {
  // Auto-load list automatically if user pasted text in quickSendList or recipientsText without clicking Muat
  if (!state.recipients.length) {
    const quickText = el('quickSendList')?.value.trim() || '';
    const mainText = el('recipientsText')?.value.trim() || '';
    if (quickText) {
      el('recipientsText').value = quickText;
      await parseRecipientsFromText(quickText);
    } else if (mainText) {
      await parseRecipientsFromText(mainText);
    }
  }

  if (!state.recipients.length) {
    setFeedback('sendFeedback', 'Daftar target penerima masih kosong. Paste daftar email di atas atau di halaman Target dulu.', true);
    return;
  }
  if (!validateAttachments()) return;

  if (state.dbConnected && (!el('attachments')?.files || el('attachments').files.length === 0)) {
    return startChunkedDbCampaign();
  }
  if (state.isVercel) {
    return runClientSideSendQueue();
  }

  setFeedback('sendFeedback', 'Memulai antrean pengiriman...');
  const form = buildFormDataWithAttachments();
  form.append('recipients', JSON.stringify(state.recipients));
  if (state.senderPool.length > 0) {
    form.append('senderAccounts', JSON.stringify(state.senderPool));
  }
  form.append('delaySeconds', el('delaySeconds').value);
  form.append('jitterSeconds', el('jitterSeconds').value);
  form.append('batchSize', el('batchSize').value);
  form.append('batchPauseSeconds', el('batchPauseSeconds').value);
  form.append('skipPreviouslySent', String(el('skipPreviouslySent').checked));
  form.append('dryRun', String(el('dryRun').checked));

  try {
    const res = await fetch('/api/start-job', { method: 'POST', body: form });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Gagal memulai pengiriman');

    const skipInfo = data.skippedCount > 0 ? ` (${data.skippedCount} dilewati karena sudah pernah terkirim)` : '';
    setFeedback('sendFeedback', `Pengiriman berjalan untuk ${data.total} target${skipInfo}...`, false);
    startPolling();
  } catch (err) {
    setFeedback('sendFeedback', err.message, true);
  }
}

async function cancelBulkJob() {
  if (state.activeCampaignId) {
    const cid = state.activeCampaignId;
    if (state.campaignAbort) { try { state.campaignAbort.abort(); } catch {} }
    await fetch(`/api/campaigns/${cid}/cancel`, { method: 'POST' }).catch(() => {});
    state.campaignRunning = false;
    el('btnStartSend').disabled = false;
    const bp = el('btnPauseCampaign'); if (bp) bp.disabled = true;
    el('btnCancelSend').disabled = true;
    el('serverStatus').textContent = 'Dibatalkan';
    el('serverStatus').className = 'badge badge-danger';
    setFeedback('sendFeedback', `Campaign #${cid} dibatalkan.`, true);
    return;
  }
  if (state.isVercel) {
    state.clientCancel = true;
    return;
  }
  await fetch('/api/cancel-job', { method: 'POST' });
}

const PENDING_JOB_KEY = 'emailaja_pending_job_v1';
const MAX_PERSISTED_LOGS = 150;

function hashString(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  }
  return String(h >>> 0);
}

function queueFingerprint() {
  return hashString([
    el('emailSubject').value,
    el('emailBody').value,
    state.recipients.map((r) => String(r.email || '').toLowerCase()).join(',')
  ].join('|'));
}

function loadPendingJob() {
  try {
    const raw = localStorage.getItem(PENDING_JOB_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function savePendingJob(data) {
  try {
    if (data) localStorage.setItem(PENDING_JOB_KEY, JSON.stringify(data));
    else localStorage.removeItem(PENDING_JOB_KEY);
  } catch (_) { }
}

function clearPendingJob() {
  state.resumeJob = null;
  savePendingJob(null);
}

function renderLogRows(logs) {
  el('logTableBody').innerHTML = logs
    .slice(-60)
    .reverse()
    .map((l) => `<tr><td>${l.index}</td><td>${escapeHtml(l.email)}</td><td>${escapeHtml(l.perusahaan || '-')}</td><td class="${l.status === 'sent' ? 'status-sent' : 'status-failed'}">${String(l.status || '').toUpperCase()}</td><td>${escapeHtml(l.message || '')}</td></tr>`)
    .join('');
}

function restorePendingJob() {
  const pending = loadPendingJob();
  if (!pending || !pending.jobId || !Array.isArray(pending.recipients) || !pending.recipients.length) return;

  const total = Number(pending.total) || pending.recipients.length;
  const nextIndex = Number(pending.nextIndex) || 0;
  if (nextIndex < 1 || nextIndex >= total) {
    savePendingJob(null);
    return;
  }

  state.resumeJob = pending;
  state.recipients = pending.recipients;
  state.columns = ['email', 'nama', 'perusahaan', 'posisi'];
  state.currentLogs = Array.isArray(pending.logs) ? pending.logs : [];

  el('emailSubject').value = pending.subject || '';
  el('emailBody').value = pending.body || '';
  el('isHtml').checked = Boolean(pending.isHtml);
  el('dryRun').checked = Boolean(pending.dryRun);
  if (pending.delaySec != null) el('delaySeconds').value = pending.delaySec;
  if (pending.jitterSec != null) el('jitterSeconds').value = pending.jitterSec;
  if (pending.batchSize != null) el('batchSize').value = pending.batchSize;
  if (pending.batchPauseSec != null) el('batchPauseSeconds').value = pending.batchPauseSec;

  renderRecipientsTable();
  renderLogRows(state.currentLogs);

  const pct = total > 0 ? Math.round((nextIndex / total) * 100) : 0;
  el('progressText').textContent = `${nextIndex} / ${total} diproses (${pct}%)`;
  el('progressCounts').textContent = `Terkirim: ${pending.sent || 0} | Gagal: ${pending.failed || 0}`;
  el('progressFill').style.width = `${pct}%`;
  el('serverStatus').textContent = 'Antrean Terputus';
  el('serverStatus').className = 'badge badge-running';
  setFeedback(
    'sendFeedback',
    `Ditemukan antrean yang terputus (${nextIndex}/${total} diproses). Klik "Mulai Kirim Semua" untuk melanjutkan — email yang sudah terkirim otomatis dilewati. Pilih ulang lampiran bila sebelumnya ada.`,
    false
  );
}

async function runClientSideSendQueue() {
  const dryRun = el('dryRun').checked;
  const senders = state.senderPool.length > 0
    ? state.senderPool
    : [{
      ...getSmtpConfig(),
      fromName: el('fromName').value.trim(),
      fromEmail: el('fromEmail').value.trim(),
      replyTo: el('replyTo').value.trim()
    }];

  if (!dryRun && !senders.some((s) => s.host && s.user && (s.pass || s.profileId))) {
    setFeedback('sendFeedback', 'Konfigurasi SMTP belum lengkap (atau aktifkan Mode Simulasi).', true);
    return;
  }

  const total = state.recipients.length;
  const delaySec = Math.max(0, Number(el('delaySeconds').value) || 0);
  const jitterSec = Math.max(0, Number(el('jitterSeconds').value) || 0);
  const batchSize = Math.max(0, Number(el('batchSize').value) || 0);
  const batchPauseSec = Math.max(0, Number(el('batchPauseSeconds').value) || 0);
  const files = Array.from(el('attachments').files || []);
  const subject = el('emailSubject').value;
  const body = el('emailBody').value;
  const isHtml = el('isHtml').checked;

  // Resume an interrupted queue when the campaign (subject/body/recipients) is unchanged
  const fingerprint = queueFingerprint();
  let jobId = `job_${Date.now()}`;
  let startIndex = 0;
  let sent = 0;
  let failed = 0;

  if (state.resumeJob
    && state.resumeJob.fingerprint === fingerprint
    && Number(state.resumeJob.nextIndex) > 0
    && Number(state.resumeJob.nextIndex) < total) {
    jobId = state.resumeJob.jobId;
    startIndex = Number(state.resumeJob.nextIndex);
    sent = Number(state.resumeJob.sent) || 0;
    failed = Number(state.resumeJob.failed) || 0;
    state.currentLogs = Array.isArray(state.resumeJob.logs) ? state.resumeJob.logs : [];
  } else {
    state.resumeJob = null;
    state.currentLogs = [];
  }

  let lastPersistAt = 0;
  const persist = (nextIndex) => {
    if (files.length > 0 || nextIndex < 1) return; // attachments cannot be restored after reload
    // Throttle: tulis localStorage maksimal 1x per 2 detik (sebelumnya tiap email, JSON.stringify besar berulang)
    const now = Date.now();
    if (now - lastPersistAt < 2000) return;
    lastPersistAt = now;
    savePendingJob({
      jobId,
      total,
      nextIndex,
      sent,
      failed,
      fingerprint,
      subject,
      body,
      isHtml,
      dryRun,
      delaySec,
      jitterSec,
      batchSize,
      batchPauseSec,
      recipients: state.recipients,
      logs: state.currentLogs.slice(-MAX_PERSISTED_LOGS)
    });
  };

  state.clientCancel = false;
  el('btnStartSend').disabled = true;
  el('btnCancelSend').disabled = false;
  el('serverStatus').textContent = dryRun ? 'Simulasi Berjalan' : 'Mengirim...';
  el('serverStatus').className = 'badge badge-running';
  setFeedback('sendFeedback', startIndex > 0
    ? `Melanjutkan antrean dari target #${startIndex + 1} dari ${total} ...`
    : `Mengirim ${total} email via mode Serverless Vercel (jangan tutup tab ini)...`, false);

  for (let i = startIndex; i < total; i++) {
    if (state.clientCancel) break;
    const recipient = state.recipients[i];
    const account = senders[i % senders.length];

    const form = new FormData();
    for (const f of files) form.append('attachments', f);
    form.append('account', JSON.stringify(account));
    form.append('recipient', JSON.stringify(recipient));
    form.append('subject', subject);
    form.append('body', body);
    form.append('isHtml', String(isHtml));
    form.append('dryRun', String(dryRun));
    form.append('jobId', jobId);
    form.append('index', String(i + 1));
    form.append('total', String(total));
    form.append('sentSoFar', String(sent));
    form.append('failedSoFar', String(failed));

    try {
      const res = await fetch('/api/send-one', { method: 'POST', body: form });
      const data = await res.json();
      if (res.ok && data.ok) {
        sent += 1;
        state.currentLogs.push({
          index: i + 1,
          email: recipient.email,
          nama: recipient.nama || '',
          perusahaan: recipient.perusahaan || '',
          status: 'sent',
          message: data.status === 'skipped' ? (data.message || 'Sudah terkirim (dilewati)') : data.message
        });
      } else {
        failed += 1;
        state.currentLogs.push({
          index: i + 1,
          email: recipient.email,
          nama: recipient.nama || '',
          perusahaan: recipient.perusahaan || '',
          status: 'failed',
          message: data.error || 'Gagal'
        });
      }
    } catch (err) {
      failed += 1;
      state.currentLogs.push({
        index: i + 1,
        email: recipient.email,
        nama: recipient.nama || '',
        perusahaan: recipient.perusahaan || '',
        status: 'failed',
        message: err.message
      });
    }

    persist(i + 1);

    const processed = sent + failed;
    const pct = Math.round((processed / total) * 100);
    el('progressText').textContent = `${processed} / ${total} diproses (${pct}%)`;
    el('progressCounts').textContent = `Terkirim: ${sent} | Gagal: ${failed}`;
    el('progressFill').style.width = `${pct}%`;
    renderLogRows(state.currentLogs);

    if (i < total - 1 && !state.clientCancel) {
      const isBatch = batchSize > 0 && (i + 1) % batchSize === 0;
      const jitter = jitterSec > 0 ? Math.random() * jitterSec : 0;
      const waitMs = ((delaySec + jitter) + (isBatch ? batchPauseSec : 0)) * (dryRun ? 100 : 1000);
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  clearPendingJob();
  el('btnStartSend').disabled = false;
  el('btnCancelSend').disabled = true;
  el('serverStatus').textContent = state.clientCancel ? 'Dibatalkan' : 'Selesai';
  el('serverStatus').className = state.clientCancel ? 'badge badge-danger' : 'badge badge-success';
  setFeedback('sendFeedback', state.clientCancel ? 'Pengiriman dibatalkan.' : `Selesai! Terkirim: ${sent}, Gagal: ${failed}.`, failed > 0 || state.clientCancel);
  if (state.dbConnected) refreshTiDbHistory();
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function startPolling() {
  stopPolling();
  pollJobStatus();
  state.pollTimer = setInterval(pollJobStatus, 1000);
}

async function pollJobStatus() {
  // Jangan polling saat tab tersembunyi atau request sebelumnya belum selesai
  if (document.hidden || state.pollInFlight) return;
  state.pollInFlight = true;
  try {
    const res = await fetch('/api/job-status');
    const { job } = await res.json();
    if (!job) return;

    const processed = job.sent + job.failed;
    const pct = job.total > 0 ? Math.round((processed / job.total) * 100) : 0;

    el('progressText').textContent = `${processed} / ${job.total} diproses (${pct}%)`;
    el('progressCounts').textContent = `Terkirim: ${job.sent} | Gagal: ${job.failed}`;
    el('progressFill').style.width = `${pct}%`;

    const isRunning = job.status === 'running';
    el('btnStartSend').disabled = isRunning;
    el('btnCancelSend').disabled = !isRunning;

    const badge = el('serverStatus');
    if (job.status === 'running') {
      badge.textContent = job.dryRun ? 'Simulasi Berjalan' : 'Mengirim...';
      badge.className = 'badge badge-running';
    } else if (job.status === 'completed') {
      badge.textContent = 'Selesai';
      badge.className = 'badge badge-success';
      stopPolling();
      setFeedback('sendFeedback', `Selesai! Terkirim: ${job.sent}, Gagal: ${job.failed}.`, job.failed > 0);
      if (state.dbConnected) refreshTiDbHistory();
    } else if (job.status === 'cancelled') {
      badge.textContent = 'Dibatalkan';
      badge.className = 'badge badge-danger';
      stopPolling();
      setFeedback('sendFeedback', 'Pengiriman dibatalkan oleh pengguna.', true);
    } else if (job.status === 'error') {
      badge.textContent = 'Error';
      badge.className = 'badge badge-danger';
      stopPolling();
    }

    if (job.logs && job.logs.length) {
      // Render ulang hanya jika daftar log benar-benar berubah (hemat kerja DOM tiap detik)
      const prev = state.currentLogs[state.currentLogs.length - 1];
      const next = job.logs[job.logs.length - 1];
      const unchanged = state.currentLogs.length === job.logs.length
        && prev && next
        && prev.index === next.index
        && prev.status === next.status
        && prev.message === next.message;
      if (!unchanged) {
        state.currentLogs = job.logs;
        renderLogRows(job.logs);
      }
    }
  } catch (_) {
    // Ignore transient polling errors
  } finally {
    state.pollInFlight = false;
  }
}

// Saat tab kembali aktif, langsung perbarui status tanpa menunggu interval berikutnya.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.pollTimer) pollJobStatus();
});

function validateAttachments(showFeedback = true) {
  const files = Array.from(el('attachments').files || []);
  let error = '';
  if (files.length) {
    const total = files.reduce((s, f) => s + f.size, 0);
    if (files.some((f) => f.size > state.maxFileBytes)) {
      error = `Ada lampiran yang melebihi batas ${(state.maxFileBytes / 1024 / 1024).toFixed(1)} MB per file${state.isVercel ? ' (batas payload Vercel)' : ''}.`;
    } else if (total > state.maxTotalBytes) {
      error = `Total lampiran ${(total / 1024 / 1024).toFixed(2)} MB melebihi batas ${(state.maxTotalBytes / 1024 / 1024).toFixed(1)} MB${state.isVercel ? ' (batas payload Vercel 4.5 MB)' : ''}.`;
    }
  }

  if (error) {
    state.attachmentError = true;
    if (showFeedback) setFeedback('sendFeedback', error, true);
  } else if (state.attachmentError) {
    state.attachmentError = false;
    setFeedback('sendFeedback', '');
  }
  return !error;
}

function renderAttachmentsList() {
  const files = Array.from(el('attachments').files || []);
  const total = files.reduce((s, f) => s + f.size, 0);
  const totalClass = total > state.maxTotalBytes ? 'status-failed' : '';
  el('attachmentList').innerHTML = files
    .map((f) => `<li>📄 ${escapeHtml(f.name)} (${(f.size / 1024).toFixed(1)} KB)</li>`)
    .join('') + (files.length
      ? `<li class="${totalClass}">Total: ${(total / 1024 / 1024).toFixed(2)} MB / batas ${(state.maxTotalBytes / 1024 / 1024).toFixed(1)} MB</li>`
      : '');
  validateAttachments();
  updateSendReadiness();
}

// Event bindings
el('btnVerifySmtp').addEventListener('click', verifySmtpConnection);
el('btnParseRecipients').addEventListener('click', () => parseRecipientsFromText());
el('recipientsText').addEventListener('paste', () => {
  setTimeout(() => parseRecipientsFromText(), 50);
});
el('btnRecipientsToComposer').addEventListener('click', async () => {
  if (!state.recipients.length && el('recipientsText').value.trim()) {
    await parseRecipientsFromText();
  }
  navigateTo('composer');
});
el('btnRecipientsToSend').addEventListener('click', async () => {
  if (!state.recipients.length && el('recipientsText').value.trim()) {
    await parseRecipientsFromText();
  }
  navigateTo('send');
});
el('btnQuickLoadList').addEventListener('click', async () => {
  const txt = el('quickSendList').value.trim();
  if (!txt) return setFeedback('sendFeedback', 'Tempel daftar email terlebih dahulu di kotak Quick Paste.', true);
  el('recipientsText').value = txt;
  const count = await parseRecipientsFromText(txt);
  setFeedback(
    'sendFeedback',
    count > 0 ? `${count} target berhasil dimuat! Cek pengaturan lalu klik "Mulai Kirim Semua".` : 'Tidak ada email valid ditemukan.',
    count === 0
  );
});
if (el('btnSendGoAttachments')) {
  el('btnSendGoAttachments').addEventListener('click', () => {
    navigateTo('composer');
    el('attachments')?.focus();
  });
}
el('btnClearRecipients').addEventListener('click', () => {
  el('recipientsText').value = '';
  el('csvFile').value = '';
  state.recipients = [];
  renderRecipientsTable();
  setFeedback('recipientsFeedback', '');
});
el('csvFile').addEventListener('change', handleCsvUpload);
el('btnDownloadSampleCsv').addEventListener('click', downloadSampleCsv);
el('attachments').addEventListener('change', renderAttachmentsList);
el('emailSubject').addEventListener('input', schedulePreview);
el('emailBody').addEventListener('input', schedulePreview);
el('delaySeconds').addEventListener('input', scheduleEstimate);
el('jitterSeconds').addEventListener('input', scheduleEstimate);
el('btnSendTest').addEventListener('click', sendTestEmail);
el('btnStartSend').addEventListener('click', startBulkJob);
el('btnCancelSend').addEventListener('click', cancelBulkJob);

// ==================== TiDB Functions ====================

function updateTiDbBadge(connected, host = '') {
  state.dbConnected = connected;
  if (el('homeStatDb')) el('homeStatDb').textContent = connected ? 'Online' : 'Off';
  const badge = el('tidbStatusBadge');
  if (connected) {
    badge.textContent = 'TiDB: Terhubung';
    badge.title = host ? `Terhubung ke ${host}` : 'Terhubung ke TiDB';
    badge.className = 'badge badge-success';
  } else {
    badge.textContent = 'TiDB: Belum Terhubung';
    badge.title = '';
    badge.className = 'badge badge-neutral';
  }
}

async function loadTiDbStatus() {
  try {
    const res = await fetch('/api/db/status');
    const { db } = await res.json();
    if (!db) return;
    if (db.host) el('tidbHost').value = db.host;
    if (db.port) el('tidbPort').value = db.port;
    if (db.user) el('tidbUser').value = db.user;
    if (db.database) el('tidbDatabase').value = db.database;
    el('tidbSsl').checked = Boolean(db.ssl);
    updateTiDbBadge(db.connected, db.host);
    if (db.connected) {
      await refreshAllTiDbData();
    }
  } catch (_) { }
}

async function connectTiDb() {
  setFeedback('tidbFeedback', 'Menghubungkan ke TiDB & menyiapkan tabel...');
  try {
    const res = await fetch('/api/db/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host: el('tidbHost').value.trim(),
        port: Number(el('tidbPort').value) || 4000,
        user: el('tidbUser').value.trim(),
        password: el('tidbPassword').value,
        database: el('tidbDatabase').value.trim() || 'email_aja',
        ssl: el('tidbSsl').checked,
        saveEnv: el('tidbSaveEnv').checked
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Gagal terhubung ke TiDB');
    updateTiDbBadge(true, data.db?.host);
    setFeedback('tidbFeedback', data.message, false);
    await refreshAllTiDbData();
  } catch (err) {
    updateTiDbBadge(false);
    setFeedback('tidbFeedback', err.message, true);
  }
}

async function refreshAllTiDbData() {
  await Promise.all([
    refreshSmtpProfiles(),
    refreshTemplates(),
    state.page === 'history' ? refreshTiDbHistory() : Promise.resolve()
  ]);
}

async function refreshSmtpProfiles() {
  if (!state.dbConnected) return;
  const res = await fetch('/api/db/smtp-profiles');
  const data = await res.json();
  state.smtpProfiles = data.profiles || [];
  el('savedSmtpSelect').innerHTML = state.smtpProfiles.length
    ? state.smtpProfiles.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.smtp_user)})</option>`).join('')
    : '<option value="">-- Belum ada profil tersimpan --</option>';
}

async function saveSmtpProfileToDb() {
  if (!state.dbConnected) return setFeedback('smtpFeedback', 'Hubungkan TiDB dulu.', true);
  const name = prompt('Nama profil SMTP (misal: Gmail Utama / Brevo):');
  if (!name) return;
  const cfg = getSmtpConfig();
  const res = await fetch('/api/db/smtp-profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      preset_id: el('presetSelect').value,
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      smtp_user: cfg.user,
      smtp_pass: cfg.pass,
      from_name: el('fromName').value.trim(),
      from_email: el('fromEmail').value.trim(),
      reply_to: el('replyTo').value.trim()
    })
  });
  const data = await res.json();
  if (data.ok) {
    setFeedback('smtpFeedback', 'Profil SMTP disimpan ke TiDB.', false);
    await refreshSmtpProfiles();
  } else {
    setFeedback('smtpFeedback', data.error, true);
  }
}

function loadSelectedSmtpProfile() {
  const id = Number(el('savedSmtpSelect').value);
  const p = state.smtpProfiles.find((x) => x.id === id);
  if (!p) return;
  state.loadedProfileId = p.id;
  if (p.preset_id) el('presetSelect').value = p.preset_id;
  el('smtpHost').value = p.host;
  el('smtpPort').value = p.port;
  el('smtpSecure').checked = Boolean(p.secure);
  el('smtpUser').value = p.smtp_user;
  el('smtpPass').value = '';
  el('smtpPass').placeholder = '(Tersimpan aman di TiDB — kosongkan jika tidak diubah)';
  el('fromName').value = p.from_name || '';
  el('fromEmail').value = p.from_email || '';
  el('replyTo').value = p.reply_to || '';
  setFeedback('smtpFeedback', `Profil "${p.name}" dimuat (password aman di server).`, false);
}

async function deleteSelectedSmtpProfile() {
  const id = Number(el('savedSmtpSelect').value);
  if (!id) return;
  await fetch(`/api/db/smtp-profiles/${id}`, { method: 'DELETE' });
  await refreshSmtpProfiles();
}

async function saveRecipientsToDb() {
  if (!state.dbConnected) return alert('Hubungkan TiDB terlebih dahulu.');
  if (!state.recipients.length) return alert('Daftar penerima masih kosong.');
  const res = await fetch('/api/db/recipients', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipients: state.recipients })
  });
  const data = await res.json();
  if (data.ok) {
    alert(`${data.saved} target penerima berhasil disimpan ke TiDB!`);
  } else {
    alert(data.error || 'Gagal menyimpan penerima.');
  }
}

async function loadRecipientsFromDb() {
  if (!state.dbConnected) return alert('Hubungkan TiDB terlebih dahulu.');
  const res = await fetch('/api/db/recipients');
  const data = await res.json();
  if (data.ok) {
    state.recipients = data.recipients || [];
    state.columns = ['email', 'nama', 'perusahaan', 'posisi'];
    renderRecipientsTable();
  } else {
    alert(data.error || 'Gagal memuat penerima dari TiDB.');
  }
}

async function refreshTemplates() {
  if (!state.dbConnected) return;
  const res = await fetch('/api/db/templates');
  const data = await res.json();
  state.templates = data.templates || [];
  el('savedTemplateSelect').innerHTML = state.templates.length
    ? state.templates.map((t) => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join('')
    : '<option value="">-- Belum ada template tersimpan --</option>';
}

async function saveTemplateToDb() {
  if (!state.dbConnected) return alert('Hubungkan TiDB terlebih dahulu.');
  const name = prompt('Nama template (misal: Lamaran Backend Intern):');
  if (!name) return;
  const res = await fetch('/api/db/templates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      subject: el('emailSubject').value,
      body: el('emailBody').value,
      is_html: el('isHtml').checked
    })
  });
  const data = await res.json();
  if (data.ok) {
    await refreshTemplates();
  } else {
    alert(data.error || 'Gagal menyimpan template.');
  }
}

function loadSelectedTemplate() {
  const id = Number(el('savedTemplateSelect').value);
  const t = state.templates.find((x) => x.id === id);
  if (!t) return;
  el('emailSubject').value = t.subject;
  el('emailBody').value = t.body;
  el('isHtml').checked = Boolean(t.is_html);
  updatePreview();
}

async function deleteSelectedTemplate() {
  const id = Number(el('savedTemplateSelect').value);
  if (!id) return;
  await fetch(`/api/db/templates/${id}`, { method: 'DELETE' });
  await refreshTemplates();
}

async function refreshTiDbHistory() {
  if (!state.dbConnected) return;
  const res = await fetch('/api/db/jobs');
  const data = await res.json();
  const jobs = data.jobs || [];
  if (!jobs.length) {
    el('historyTableBody').innerHTML = '<tr><td colspan="6" class="muted center">Belum ada riwayat pengiriman di TiDB.</td></tr>';
    return;
  }
  el('historyTableBody').innerHTML = jobs
    .map((j) => `<tr>
      <td><code>${escapeHtml(j.id)}</code></td>
      <td>${escapeHtml(j.subject || '-')}</td>
      <td>${escapeHtml(j.status)}${j.dry_run ? ' (Simulasi)' : ''}</td>
      <td>${j.sent} / ${j.total} (Gagal: ${j.failed})</td>
      <td>${j.started_at ? new Date(j.started_at).toLocaleString('id-ID') : '-'}</td>
      <td><button type="button" class="btn btn-ghost btn-view-logs" data-job-id="${escapeHtml(j.id)}">Lihat Log</button></td>
    </tr>`)
    .join('');
}

el('historyTableBody').addEventListener('click', (e) => {
  const btn = e.target.closest('.btn-view-logs');
  if (btn && btn.dataset.jobId) {
    window.viewJobLogs(btn.dataset.jobId);
  }
});

window.viewJobLogs = async function (jobId) {
  const res = await fetch(`/api/db/jobs/${encodeURIComponent(jobId)}/logs`);
  const data = await res.json();
  if (!data.ok) return alert(data.error);
  const logs = data.logs || [];
  if (!logs.length) return alert('Log kosong untuk job ini.');
  state.currentLogs = logs.map((l) => ({ ...l, index: l.recipient_index }));
  el('logTableBody').innerHTML = logs
    .map((l) => `<tr>
      <td>${l.recipient_index}</td>
      <td>${escapeHtml(l.email)}</td>
      <td>${escapeHtml(l.perusahaan || '-')}</td>
      <td class="${l.status === 'sent' ? 'status-sent' : 'status-failed'}">${l.status.toUpperCase()}</td>
      <td>${escapeHtml(l.message)}</td>
    </tr>`)
    .join('');
  navigateTo('send');
};

el('btnConnectTiDb').addEventListener('click', connectTiDb);
el('btnSaveSmtpProfile').addEventListener('click', saveSmtpProfileToDb);
el('btnLoadSmtpProfile').addEventListener('click', loadSelectedSmtpProfile);
el('btnDeleteSmtpProfile').addEventListener('click', deleteSelectedSmtpProfile);
el('btnSaveRecipientsDb').addEventListener('click', saveRecipientsToDb);
el('btnLoadRecipientsDb').addEventListener('click', loadRecipientsFromDb);
el('btnSaveTemplate').addEventListener('click', saveTemplateToDb);
el('btnLoadTemplate').addEventListener('click', loadSelectedTemplate);
el('btnDeleteTemplate').addEventListener('click', deleteSelectedTemplate);
el('btnRefreshHistory').addEventListener('click', refreshTiDbHistory);

function exportCurrentLogsCsv() {
  if (!state.currentLogs.length) return alert('Belum ada log pengiriman untuk di-export.');
  const escapeCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['index', 'email', 'nama', 'perusahaan', 'status', 'message', 'timestamp'].join(',');
  const rows = state.currentLogs.map((l) =>
    [l.index || l.recipient_index, l.email, l.nama || '', l.perusahaan || '', l.status, l.message || '', l.timestamp || l.created_at || '']
      .map(escapeCsv)
      .join(',')
  );
  const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `laporan-email-${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function loadFailedRecipientsFromLogs() {
  const failed = state.currentLogs.filter((l) => l.status === 'failed' && l.email);
  if (!failed.length) return alert('Tidak ada email berstatus FAILED di log saat ini.');
  state.recipients = failed.map((l) => ({
    email: l.email,
    nama: l.nama || '',
    perusahaan: l.perusahaan || '',
    posisi: ''
  }));
  state.columns = ['email', 'nama', 'perusahaan', 'posisi'];
  renderRecipientsTable();
  setFeedback('sendFeedback', `${state.recipients.length} target yang gagal dimuat ulang ke daftar penerima.`, false);
}

el('btnExportLogs').addEventListener('click', exportCurrentLogsCsv);
el('btnRetryFailed').addEventListener('click', async () => {
  if (state.activeCampaignId) {
    const r = await fetch(`/api/campaigns/${state.activeCampaignId}/retry-failed`, { method: 'POST' });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.retried > 0) {
      setFeedback('sendFeedback', `Mengulang ${d.retried} target gagal...`, false);
      return runChunkedCampaignLoop(state.activeCampaignId);
    }
  }
  return loadFailedRecipientsFromLogs();
});

// ==================== Company Finder ====================

async function findCompaniesAuto() {
  const mode = el('findMode').value;
  const posisi = el('findPosisi').value.trim();
  const lokasi = el('findLokasi').value.trim();
  const industri = el('findIndustri').value.trim();
  const limit = Number(el('findLimit').value) || 10;
  const serperApiKey = el('findSerperKey').value.trim();

  if (!posisi && !industri) {
    setFeedback('finderFeedback', 'Isi minimal Posisi/Topik atau Industri terlebih dahulu.', true);
    return;
  }

  el('btnFindCompanies').disabled = true;
  setFeedback('finderFeedback', `Sedang mencari website perusahaan (${mode}) dan mengekstrak email kontak...`);
  try {
    const res = await fetch('/api/find-companies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, posisi, lokasi, industri, limit, serperApiKey })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Gagal mencari perusahaan');

    state.foundCompanies = data.results || [];
    renderFinderResults();
    const blockedNote = data.searchBlocked
      ? ' — Mesin pencari gratis membatasi IP server cloud. Masukkan Serper API Key (gratis di serper.dev) atau jalankan di localhost.'
      : '';
    setFeedback(
      'finderFeedback',
      `Selesai (${data.engine}): memindai ${data.scannedCount} website, ditemukan ${state.foundCompanies.length} perusahaan dengan email publik.${blockedNote}`,
      state.foundCompanies.length === 0
    );
  } catch (err) {
    setFeedback('finderFeedback', err.message, true);
  } finally {
    el('btnFindCompanies').disabled = false;
  }
}

function renderFinderResults() {
  const wrap = el('finderResultsWrap');
  el('btnAddFoundToTargets').disabled = state.foundCompanies.length === 0;
  if (!state.foundCompanies.length) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  el('finderTableBody').innerHTML = state.foundCompanies
    .map((c, idx) => `<tr>
      <td><input type="checkbox" class="finder-check" data-idx="${idx}" checked /></td>
      <td>${escapeHtml(c.perusahaan)}</td>
      <td><code>${escapeHtml(c.email)}</code></td>
      <td>${escapeHtml(c.posisi)}</td>
      <td><a href="${escapeHtml(c.sourceUrl)}" target="_blank" rel="noopener" style="color:#93c5fd;">${escapeHtml(c.website)}</a></td>
    </tr>`)
    .join('');
}

function addFoundCompaniesToTargets() {
  const checks = Array.from(document.querySelectorAll('.finder-check:checked'));
  if (!checks.length) return alert('Pilih minimal 1 perusahaan.');

  const existingEmails = new Set(state.recipients.map((r) => String(r.email || '').toLowerCase()));
  let added = 0;
  for (const chk of checks) {
    const item = state.foundCompanies[Number(chk.dataset.idx)];
    if (!item || existingEmails.has(item.email.toLowerCase())) continue;
    existingEmails.add(item.email.toLowerCase());
    state.recipients.push({
      email: item.email,
      nama: item.nama || 'Tim Rekrutmen / HRD',
      perusahaan: item.perusahaan,
      posisi: item.posisi
    });
    added += 1;
  }
  state.columns = ['email', 'nama', 'perusahaan', 'posisi'];
  renderRecipientsTable();
  setFeedback('finderFeedback', `${added} perusahaan baru ditambahkan ke halaman Target (lihat menu Target di toolbar kiri).`, false);
}

el('btnFindCompanies').addEventListener('click', findCompaniesAuto);
el('btnAddFoundToTargets').addEventListener('click', addFoundCompaniesToTargets);
el('finderSelectAll').addEventListener('change', (e) => {
  document.querySelectorAll('.finder-check').forEach((c) => {
    c.checked = e.target.checked;
  });
});

const BUILTIN_TEMPLATES = {
  magang: {
    subject: 'Lamaran Magang {{posisi}} - {{perusahaan}}',
    body: `Halo {{nama}},\n\nPerkenalkan saya [Nama Kamu], mahasiswa/fresh graduate yang sangat tertarik untuk melamar posisi magang {{posisi}} di {{perusahaan}}.\n\nBersama email ini saya lampirkan CV (PDF) dan portofolio untuk bahan pertimbangan Bapak/Ibu. Besar harapan saya dapat berdiskusi lebih lanjut mengenai kesempatan berkontribusi di {{perusahaan}}.\n\nTerima kasih atas waktu dan perhatiannya.\n\nHormat saya,\n[Nama Kamu]\n[No. HP / LinkedIn]`
  },
  sponsorship: {
    subject: 'Penawaran Kerja Sama Sponsorship {{posisi}} - {{perusahaan}}',
    body: `Halo {{nama}},\n\nPerkenalkan saya [Nama Kamu] dari [Nama Organisasi / Panitia]. Kami sedang menyelenggarakan acara {{posisi}} yang akan dihadiri oleh [jumlah & profil peserta].\n\nMelihat keselarasan visi {{perusahaan}} dengan audiens acara kami, kami bermaksud menawarkan kesempatan kerja sama sponsorship agar brand {{perusahaan}} dapat tampil dan berinteraksi langsung dengan peserta.\n\nBersama email ini kami lampirkan Proposal Sponsorship (PDF) untuk bahan pertimbangan. Apabila Bapak/Ibu berkenan, kami sangat terbuka untuk menjadwalkan diskusi singkat minggu ini.\n\nTerima kasih atas perhatiannya.\n\nSalam hangat,\n[Nama Kamu]\n[Jabatan / No. WhatsApp]`
  },
  kemitraan: {
    subject: 'Penawaran Kemitraan Strategis - {{perusahaan}}',
    body: `Halo {{nama}},\n\nPerkenalkan saya [Nama Kamu] dari [Nama Brand / Perusahaan Kamu]. Kami melihat perkembangan {{perusahaan}} yang sangat relevan dengan layanan/komunitas yang kami bangun.\n\nKami ingin mengajak {{perusahaan}} untuk menjajaki peluang kemitraan strategis ({{posisi}}) yang saling menguntungkan kedua belah pihak.\n\nTerlampir Company Profile / Deck singkat (PDF) sebagai gambaran awal. Jika tertarik, silakan balas email ini agar kami dapat mengatur waktu diskusi singkat.\n\nTerima kasih.\n\nHormat saya,\n[Nama Kamu]\n[Kontak / Website]`
  }
};

el('builtinTemplateSelect').addEventListener('change', (e) => {
  const tpl = BUILTIN_TEMPLATES[e.target.value];
  if (!tpl) return;
  el('emailSubject').value = tpl.subject;
  el('emailBody').value = tpl.body;
  updatePreview();
});

// ==================== Universal AI Research & Auto-Draft ====================

async function runUniversalAiResearch() {
  const prompt = el('aiPromptInput').value.trim();
  if (!prompt) {
    setFeedback('aiFeedback', 'Tulis dulu tujuan & kriteria target kamu di kotak di atas.', true);
    return;
  }

  el('btnRunUniversalAi').disabled = true;
  setFeedback('aiFeedback', 'Sedang meriset target di web, mengekstrak email, dan menyusun draf email...');

  try {
    const res = await fetch('/api/ai/research-and-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        limit: Number(el('aiLimit').value) || 10,
        aiProvider: el('aiProvider').value,
        aiApiKey: el('aiApiKey').value.trim(),
        serperApiKey: el('aiSerperKey').value.trim()
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Gagal menjalankan riset otomatis');

    // Fill email composer with generated draft
    if (data.draft?.subject) el('emailSubject').value = data.draft.subject;
    if (data.draft?.body) el('emailBody').value = data.draft.body;

    // Load found targets into recipients list
    const results = data.results || [];
    if (results.length) {
      state.recipients = results.map((r) => ({
        email: r.email,
        nama: r.nama || 'Tim Terkait',
        perusahaan: r.perusahaan || '',
        posisi: r.posisi || '',
        catatan: r.catatan || ''
      }));
      state.columns = ['email', 'nama', 'perusahaan', 'posisi', 'catatan'];
      renderRecipientsTable();
    } else {
      updatePreview();
    }

    const aiLabel = data.usedAi ? `AI ${data.aiProvider || 'Pintar'} + Web Crawler` : 'Universal Crawler';
    const blockedNote = data.searchBlocked
      ? ' — Mesin pencari gratis membatasi IP cloud Vercel. Isi Serper API Key (gratis 2.500x di serper.dev) atau token DeepSeek/Gemini.'
      : '';
    const detailInfo = data.crawledEmailsCount !== undefined
      ? `memindai ${data.scannedCount} website (${data.crawledEmailsCount} ada email, ${results.length} lolos filter)`
      : `memindai ${data.scannedCount} website, ${results.length} target siap dikirim`;
    setFeedback(
      'aiFeedback',
      `Selesai (${aiLabel} via ${data.engine}): ${detailInfo} & draf email otomatis terisi!${blockedNote}`,
      results.length === 0
    );
  } catch (err) {
    setFeedback('aiFeedback', err.message, true);
  } finally {
    el('btnRunUniversalAi').disabled = false;
  }
}

el('btnRunUniversalAi').addEventListener('click', runUniversalAiResearch);

// ==================== Multi-Sender Pool ====================

function renderSenderPool() {
  const wrap = el('senderPoolWrap');
  el('senderPoolCount').textContent = state.senderPool.length;
  if (el('homeStatSenders')) el('homeStatSenders').textContent = String(state.senderPool.length);
  if (!state.senderPool.length) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  el('senderPoolBody').innerHTML = state.senderPool
    .map((acc, idx) => `<tr>
      <td>${escapeHtml(acc.fromEmail || acc.user)} ${acc.fromName ? `(${escapeHtml(acc.fromName)})` : ''}</td>
      <td>${escapeHtml(acc.host)}:${acc.port}</td>
      <td><button type="button" class="btn btn-ghost" data-remove-index="${idx}">Hapus</button></td>
    </tr>`)
    .join('');
}

function removeSenderFromPool(idx) {
  state.senderPool.splice(idx, 1);
  renderSenderPool();
}

// Event delegation: menggantikan onclick inline (inline handler diblokir CSP script-src 'self')
el('senderPoolBody').addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-remove-index]');
  if (!btn) return;
  removeSenderFromPool(Number(btn.dataset.removeIndex));
});

function addCurrentSmtpToPool() {
  const cfg = getSmtpConfig();
  if (!cfg.host || !cfg.user || (!cfg.pass && !cfg.profileId)) {
    return setFeedback('smtpFeedback', 'Isi Host, SMTP User, dan Password sebelum menambahkan ke Pool.', true);
  }
  const exists = state.senderPool.some((s) => s.user.toLowerCase() === cfg.user.toLowerCase() && s.host === cfg.host);
  if (exists) {
    return setFeedback('smtpFeedback', `Akun ${cfg.user} sudah ada di Pool Rotasi.`, true);
  }
  state.senderPool.push({
    ...cfg,
    fromName: el('fromName').value.trim(),
    fromEmail: el('fromEmail').value.trim(),
    replyTo: el('replyTo').value.trim()
  });
  renderSenderPool();
  setFeedback('smtpFeedback', `Akun ${cfg.user} ditambahkan! Total di Pool Rotasi: ${state.senderPool.length} akun.`, false);
}

function loadAllTiDbProfilesToPool() {
  if (!state.smtpProfiles.length) {
    return setFeedback('smtpFeedback', 'Belum ada profil SMTP tersimpan di TiDB.', true);
  }
  let added = 0;
  for (const p of state.smtpProfiles) {
    const exists = state.senderPool.some((s) => s.user.toLowerCase() === p.smtp_user.toLowerCase() && s.host === p.host);
    if (exists) continue;
    state.senderPool.push({
      profileId: p.id,
      host: p.host,
      port: p.port,
      secure: Boolean(p.secure),
      user: p.smtp_user,
      pass: '',
      fromName: p.from_name || '',
      fromEmail: p.from_email || '',
      replyTo: p.reply_to || ''
    });
    added += 1;
  }
  renderSenderPool();
  setFeedback('smtpFeedback', `${added} akun dari TiDB ditambahkan ke Pool Rotasi (Total: ${state.senderPool.length} akun).`, false);
}

el('btnAddToSenderPool').addEventListener('click', addCurrentSmtpToPool);
el('btnLoadAllSmtpToPool').addEventListener('click', loadAllTiDbProfilesToPool);

// ==================== Auth, Register & Google Linking ====================

function setAuthMode(mode) {
  state.authMode = mode;
  const isReg = mode === 'register';
  el('tabLogin').classList.toggle('active', !isReg);
  el('tabRegister').classList.toggle('active', isReg);
  el('authNameGroup').classList.toggle('hidden', !isReg);
  el('btnAuthSubmit').textContent = isReg ? 'Daftar Sekarang' : 'Masuk';
  setFeedback('authFeedback', '');
}

function renderAuthUI() {
  const gate = el('authGate');
  const main = el('mainAppContent');
  const bar = el('accountBar');
  const adminSec = el('sec-admin');
  const navAdmin = el('navAdminLink');

  // Bootstrap hint: no accounts exist yet -> first registration becomes Admin
  const notice = el('authNotice');
  if (notice) {
    notice.classList.toggle('hidden', !state.needsBootstrapAdmin);
    if (state.needsBootstrapAdmin) {
      notice.textContent = 'Belum ada akun terdaftar. Daftar sekarang untuk menjadi Admin pertama — pendaftaran publik akan otomatis ditutup setelah akun Admin dibuat.';
    }
  }

  // Toggle Daftar Baru tab visibility based on admin setting
  el('tabRegister').classList.toggle('hidden', !state.registrationEnabled);
  if (!state.registrationEnabled && state.authMode === 'register') {
    setAuthMode('login');
  }

  if (state.dbConnected && !state.user) {
    gate.classList.remove('hidden');
    main.classList.add('hidden');
    bar.classList.add('hidden');
    adminSec.classList.add('hidden');
    navAdmin.classList.add('hidden');
    document.body.classList.add('logged-out');
    if (!state.registrationEnabled) {
      setFeedback('authFeedback', 'Pendaftaran akun baru saat ini ditutup oleh Admin.', false);
    }
    return;
  }

  document.body.classList.remove('logged-out');
  gate.classList.add('hidden');
  main.classList.remove('hidden');

  if (state.user) {
    const isAdmin = state.user.role === 'admin';
    bar.classList.remove('hidden');
    el('adminRoleBadge').classList.toggle('hidden', !isAdmin);
    adminSec.classList.toggle('hidden', !isAdmin);
    navAdmin.classList.toggle('hidden', !isAdmin);
    if (!isAdmin && state.page === 'admin') navigateTo('home');

    el('accountDisplayName').textContent = state.user.name || state.user.email;
    el('accountDisplayEmail').textContent = state.user.email;
    const avatar = el('accountAvatar');
    if (state.user.avatar_url) {
      avatar.innerHTML = `<img src="${escapeHtml(state.user.avatar_url)}" alt="avatar" />`;
    } else {
      avatar.textContent = (state.user.name || state.user.email || 'U').charAt(0).toUpperCase();
    }

    const linked = Boolean(state.user.google_id && state.user.google_email);
    el('googleLinkedBadge').classList.toggle('hidden', !linked);
    el('btnUseGoogleSmtp').classList.toggle('hidden', !linked);
    el('btnUnlinkGoogle').classList.toggle('hidden', !linked);
    el('btnLinkGoogle').classList.toggle('hidden', linked);
    if (linked) {
      el('googleLinkedBadge').textContent = `Google Tertaut: ${state.user.google_email}`;
    }

    if (isAdmin && state.page === 'admin') {
      loadAdminOverview();
    }
    if (!state.activeCampaignChecked) {
      state.activeCampaignChecked = true;
      checkActiveCampaignOnLoad();
    }
  } else {
    bar.classList.add('hidden');
    adminSec.classList.add('hidden');
    navAdmin.classList.add('hidden');
  }
}

// ==================== Admin Monitoring & Settings ====================

async function loadAdminOverview() {
  if (!state.user || state.user.role !== 'admin') return;
  try {
    const res = await fetch('/api/admin/overview');
    const data = await res.json();
    if (!res.ok || !data.ok) return;

    state.registrationEnabled = Boolean(data.registrationEnabled);
    updateAdminRegUI();
    renderAdminUsers(data.users || []);
    renderAdminActivity(data.activity || []);
    renderAdminJobs(data.jobs || []);
  } catch (_) { }
}

function updateAdminRegUI() {
  const badge = el('adminRegStatusBadge');
  const btn = el('btnToggleRegistration');
  if (state.registrationEnabled) {
    badge.textContent = 'Pendaftaran: Terbuka';
    badge.className = 'badge badge-success';
    btn.textContent = 'Matikan Pendaftaran';
    btn.className = 'btn btn-danger';
  } else {
    badge.textContent = 'Pendaftaran: Ditutup';
    badge.className = 'badge badge-danger';
    btn.textContent = 'Aktifkan Pendaftaran';
    btn.className = 'btn btn-primary';
  }
}

function renderAdminUsers(users) {
  if (!users.length) {
    el('adminUsersBody').innerHTML = '<tr><td colspan="7" class="muted center">Belum ada user.</td></tr>';
    return;
  }
  el('adminUsersBody').innerHTML = users
    .map((u) => {
      const isSelf = Number(u.id) === Number(state.user?.id);
      const isActive = Number(u.is_active) !== 0;
      return `<tr>
        <td>#${u.id}</td>
        <td><strong>${escapeHtml(u.email)}</strong><br><span class="muted">${escapeHtml(u.name || '-')}</span></td>
        <td>${escapeHtml(u.role)}</td>
        <td>${escapeHtml(u.google_email || '-')}</td>
        <td>${u.total_sent || 0} email (${u.total_jobs || 0} job)</td>
        <td class="${isActive ? 'status-sent' : 'status-failed'}">${isActive ? 'AKTIF' : 'DIBLOKIR'}</td>
        <td>
          ${isSelf ? '<span class="muted">(Kamu)</span>' : `
            <button type="button" class="btn btn-ghost btn-admin-toggle-active" data-uid="${u.id}" data-next="${isActive ? '0' : '1'}">${isActive ? 'Blokir' : 'Aktifkan'}</button>
            <button type="button" class="btn btn-ghost btn-admin-toggle-role" data-uid="${u.id}" data-next="${u.role === 'admin' ? 'user' : 'admin'}">${u.role === 'admin' ? 'Jadikan User' : 'Jadikan Admin'}</button>
          `}
        </td>
      </tr>`;
    })
    .join('');
}

function renderAdminActivity(activity) {
  if (!activity.length) {
    el('adminActivityBody').innerHTML = '<tr><td colspan="5" class="muted center">Belum ada aktivitas tercatat.</td></tr>';
    return;
  }
  el('adminActivityBody').innerHTML = activity
    .map((a) => `<tr>
      <td>${a.created_at ? new Date(a.created_at).toLocaleString('id-ID') : '-'}</td>
      <td>${escapeHtml(a.user_email || '-')}</td>
      <td><code>${escapeHtml(a.action)}</code></td>
      <td>${escapeHtml(a.details || '-')}</td>
      <td>${escapeHtml(a.ip_address || '-')}</td>
    </tr>`)
    .join('');
}

function renderAdminJobs(jobs) {
  if (!jobs.length) {
    el('adminJobsBody').innerHTML = '<tr><td colspan="6" class="muted center">Belum ada campaign.</td></tr>';
    return;
  }
  el('adminJobsBody').innerHTML = jobs
    .map((j) => `<tr>
      <td><code>${escapeHtml(j.id)}</code></td>
      <td>${escapeHtml(j.user_email || '-')}</td>
      <td>${escapeHtml(j.subject || '-')}</td>
      <td>${escapeHtml(j.status)}${j.dry_run ? ' (Simulasi)' : ''}</td>
      <td>${j.sent} / ${j.total} (Gagal: ${j.failed})</td>
      <td><button type="button" class="btn btn-ghost btn-admin-view-job" data-job-id="${escapeHtml(j.id)}">Lihat Log</button></td>
    </tr>`)
    .join('');
}

el('btnRefreshAdmin').addEventListener('click', loadAdminOverview);

el('btnToggleRegistration').addEventListener('click', async () => {
  const next = !state.registrationEnabled;
  const res = await fetch('/api/admin/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ registrationEnabled: next })
  });
  const data = await res.json();
  if (!res.ok || !data.ok) return setFeedback('adminFeedback', data.error || 'Gagal mengubah pengaturan.', true);
  state.registrationEnabled = Boolean(data.registrationEnabled);
  updateAdminRegUI();
  setFeedback('adminFeedback', state.registrationEnabled ? 'Pendaftaran akun baru sekarang DIBUKA.' : 'Pendaftaran akun baru sekarang DIMATIKAN.', false);
  loadAdminOverview();
});

el('adminUsersBody').addEventListener('click', async (e) => {
  const activeBtn = e.target.closest('.btn-admin-toggle-active');
  if (activeBtn) {
    const uid = Number(activeBtn.dataset.uid);
    const nextActive = activeBtn.dataset.next === '1';
    await fetch(`/api/admin/users/${uid}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: nextActive })
    });
    return loadAdminOverview();
  }
  const roleBtn = e.target.closest('.btn-admin-toggle-role');
  if (roleBtn) {
    const uid = Number(roleBtn.dataset.uid);
    const nextRole = roleBtn.dataset.next;
    await fetch(`/api/admin/users/${uid}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: nextRole })
    });
    return loadAdminOverview();
  }
});

el('adminJobsBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-admin-view-job');
  if (!btn || !btn.dataset.jobId) return;
  const res = await fetch(`/api/admin/jobs/${encodeURIComponent(btn.dataset.jobId)}/logs`);
  const data = await res.json();
  if (!res.ok || !data.ok) return alert(data.error || 'Gagal memuat log.');
  const logs = data.logs || [];
  if (!logs.length) return alert('Log kosong untuk job ini.');
  state.currentLogs = logs.map((l) => ({ ...l, index: l.recipient_index }));
  el('logTableBody').innerHTML = logs
    .map((l) => `<tr>
      <td>${l.recipient_index}</td>
      <td>${escapeHtml(l.email)}</td>
      <td>${escapeHtml(l.perusahaan || '-')}</td>
      <td class="${l.status === 'sent' ? 'status-sent' : 'status-failed'}">${l.status.toUpperCase()}</td>
      <td>${escapeHtml(l.message)}</td>
    </tr>`)
    .join('');
  navigateTo('send');
});

el('tabLogin').addEventListener('click', () => setAuthMode('login'));
el('tabRegister').addEventListener('click', () => setAuthMode('register'));

el('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const endpoint = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
  const payload = {
    email: el('authEmail').value.trim(),
    password: el('authPassword').value
  };
  if (state.authMode === 'register') {
    payload.name = el('authName').value.trim();
  }

  setFeedback('authFeedback', 'Memproses...');
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Autentikasi gagal');
    state.user = data.user;
    state.needsBootstrapAdmin = false;
    if (typeof data.registrationEnabled === 'boolean') {
      state.registrationEnabled = data.registrationEnabled;
    }
    renderAuthUI();
    if (data.autoClosedRegistration) {
      setFeedback('sendFeedback', 'Kamu terdaftar sebagai Admin pertama. Pendaftaran publik otomatis DITUTUP demi keamanan — buka lagi dari Panel Admin bila perlu.', false);
    }
    await loadTiDbStatus();
  } catch (err) {
    setFeedback('authFeedback', err.message, true);
  }
});

function startGoogleOAuth(mode = 'login') {
  if (!state.googleEnabled) {
    const cb = state.googleCallbackUrl || `${window.location.origin}/api/auth/google/callback`;
    const msg = `Google OAuth belum dikonfigurasi. Tambahkan GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET di Vercel Env Variables dengan Authorized Redirect URI: ${cb}`;
    if (mode === 'link') {
      alert(msg);
    } else {
      setFeedback('authFeedback', msg, true);
    }
    return;
  }
  window.location.href = `/api/auth/google?mode=${mode}`;
}

el('btnGoogleLogin').addEventListener('click', () => startGoogleOAuth('login'));
el('btnLinkGoogle').addEventListener('click', () => startGoogleOAuth('link'));

el('btnUseGoogleSmtp').addEventListener('click', () => {
  if (!state.user?.google_email) return;
  el('presetSelect').value = 'gmail';
  applyPreset('gmail');
  el('smtpUser').value = state.user.google_email;
  el('fromName').value = state.user.name || '';
  setFeedback('smtpFeedback', `Email Google (${state.user.google_email}) diisi ke SMTP. Tinggal masukkan App Password Google 16 digit.`, false);
  navigateTo('smtp');
});

el('btnUnlinkGoogle').addEventListener('click', async () => {
  const res = await fetch('/api/auth/google/unlink', { method: 'POST' });
  const data = await res.json();
  if (!res.ok || !data.ok) return alert(data.error || 'Gagal memutus tautan Google');
  state.user = data.user;
  renderAuthUI();
});

el('btnLogout').addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  state.user = null;
  state.smtpProfiles = [];
  state.templates = [];
  state.senderPool = [];
  renderAuthUI();
});

async function initApp() {
  try {
    const res = await fetch('/api/auth/status');
    const auth = await res.json();
    state.isVercel = Boolean(auth.isVercel);
    state.googleEnabled = Boolean(auth.googleEnabled);
    state.googleCallbackUrl = auth.googleCallbackUrl || '';
    state.registrationEnabled = auth.registrationEnabled !== false;
    state.needsBootstrapAdmin = Boolean(auth.needsBootstrapAdmin);
    state.dbConnected = Boolean(auth.dbConnected);
    state.user = auth.user || null;
    if (auth.attachmentLimits) {
      state.maxFileBytes = Number(auth.attachmentLimits.maxFileBytes) || state.maxFileBytes;
      state.maxTotalBytes = Number(auth.attachmentLimits.maxTotalBytes) || state.maxTotalBytes;
    }
    if (el('attachmentLabel')) {
      const limitText = state.isVercel
        ? `total maks ${(state.maxTotalBytes / 1024 / 1024).toFixed(1)}MB`
        : `maks ${(state.maxFileBytes / 1024 / 1024).toFixed(0)}MB/file`;
      el('attachmentLabel').textContent = `Lampiran File (CV PDF, Proposal, Portofolio — ${limitText})`;
    }
    if (state.dbConnected && state.user && auth.smtpEncryption === 'derived-fallback') {
      setFeedback('smtpFeedback', 'Tips keamanan: set SESSION_SECRET di environment agar password SMTP di database dienkripsi dengan kunci khusus.', false);
    }

    if (auth.hasServerDeepSeek) {
      el('aiServerBadge').textContent = 'DeepSeek Aktif (Server Env)';
      el('aiProvider').value = 'deepseek';
    } else if (auth.hasServerGemini) {
      el('aiServerBadge').textContent = 'Gemini Aktif (Server Env)';
      el('aiProvider').value = 'gemini';
    }

    if (auth.requiresPin) {
      let pin = sessionStorage.getItem('app_pin') || '';
      while (true) {
        if (!pin) {
          pin = prompt('Masukkan PIN Akses (APP_PIN) untuk membuka Email Aja:') || '';
        }
        const chk = await fetch('/api/auth/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin })
        });
        if (chk.ok) {
          sessionStorage.setItem('app_pin', pin);
          break;
        }
        pin = '';
        alert('PIN salah. Coba lagi.');
      }
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get('authError')) {
      const code = params.get('authError');
      if (code === 'google_not_configured') {
        setFeedback('authFeedback', `Google OAuth belum aktif. Isi GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET di Vercel (Redirect URI: ${state.googleCallbackUrl}).`, true);
      } else if (code === 'registration_closed') {
        setFeedback('authFeedback', 'Pendaftaran akun baru sedang ditutup oleh Admin.', true);
      } else if (code === 'account_disabled') {
        setFeedback('authFeedback', 'Akun ini telah dinonaktifkan oleh Admin.', true);
      } else {
        setFeedback('authFeedback', `Login Google gagal: ${code}`, true);
      }
      window.history.replaceState({}, '', '/');
    } else if (params.get('googleLinked')) {
      window.history.replaceState({}, '', '/');
    }
  } catch (_) { }

  renderAuthUI();
  await loadPresets();
  if (!state.dbConnected || state.user) {
    await loadTiDbStatus();
  }
  if (state.isVercel) {
    restorePendingJob();
  }
  updatePreview();
}

initApp();

// ==================== Sidebar Router Init & PWA Install ====================

initSidebar();
navigateTo(window.location.hash || '#/home', { silent: true });

let deferredInstallPrompt = null;
const btnInstallPwa = el('btnInstallPwa');

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (btnInstallPwa) btnInstallPwa.classList.remove('hidden');
});

if (btnInstallPwa) {
  btnInstallPwa.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    btnInstallPwa.classList.add('hidden');
  });
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => { });
}


// ==================== RFC-001 TiDB Chunked Campaign Engine ====================
state.activeCampaignId = null;
state.campaignAbort = null;
state.campaignRunning = false;

function renderCampaignProgress({ sent = 0, failed = 0, total = 0, remaining = 0 }) {
  const processed = Number(sent) + Number(failed);
  const t = Math.max(Number(total) || (processed + Number(remaining)), 1);
  const pct = Math.min(100, Math.round((processed / t) * 100));
  el('progressText').textContent = `${processed} / ${t} diproses (${pct}%)`;
  el('progressCounts').textContent = `Terkirim: ${sent} | Gagal: ${failed} | Sisa: ${remaining}`;
  el('progressFill').style.width = `${pct}%`;
}

async function startChunkedDbCampaign() {
  const subject = el('emailSubject').value.trim();
  const bodyText = el('emailBody').value;
  const isHtml = Boolean(el('isHtml')?.checked);
  const dryRun = Boolean(el('dryRun')?.checked);
  const delayMs = Math.max(0, Math.min(2500, (Number(el('delaySeconds')?.value) || 0) * (dryRun ? 50 : 1000)));
  const smtpPool = state.senderPool.length ? state.senderPool : (typeof getCurrentSmtpAccount === 'function' ? [getCurrentSmtpAccount()] : []);
  const recipients = state.recipients.map((r) => ({ email: r.email, name: r.nama || r.name || '', company: r.perusahaan || r.company || '' }));

  setFeedback('sendFeedback', 'Membuat antrean campaign di TiDB...');
  state.currentLogs = [];
  const res = await fetch('/api/campaigns', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subject, bodyText, bodyHtml: isHtml ? bodyText : '', smtpPool, delayMs, dryRun, recipients }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    setFeedback('sendFeedback', data.error || 'Gagal membuat campaign.', true);
    return;
  }
  state.activeCampaignId = data.campaign.id;
  el('campaignResumeBanner')?.classList.add('hidden');
  return runChunkedCampaignLoop(data.campaign.id);
}

async function runChunkedCampaignLoop(campaignId) {
  if (state.campaignRunning) return;
  state.activeCampaignId = campaignId;
  state.campaignRunning = true;
  state.campaignAbort = new AbortController();
  el('btnStartSend').disabled = true;
  const bp = el('btnPauseCampaign'); if (bp) bp.disabled = false;
  el('btnCancelSend').disabled = false;
  el('campaignResumeBanner')?.classList.add('hidden');
  el('serverStatus').textContent = 'Mengirim (Chunked)…';
  el('serverStatus').className = 'badge badge-running';

  let last = { status: 'running', sent: 0, failed: 0, total: 0, remaining: 1 };
  try {
    while (state.campaignRunning && !state.campaignAbort.signal.aborted) {
      const res = await fetch(`/api/campaigns/${campaignId}/tick`, {
        method: 'POST',
        signal: state.campaignAbort.signal,
      });
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || 'Tick gagal');
      last = d;
      if (Array.isArray(d.batchLogs)) {
        d.batchLogs.forEach((l) => state.currentLogs.push({
          index: state.currentLogs.length + 1,
          email: l.email, nama: l.name || '', perusahaan: l.company || '',
          status: l.status, message: l.message || '',
        }));
        renderLogRows(state.currentLogs);
      }
      renderCampaignProgress(d);
      if (d.status !== 'running' || Number(d.remaining) === 0) break;
    }
  } catch (err) {
    if (err && err.name !== 'AbortError') {
      setFeedback('sendFeedback', `Tick berhenti: ${err.message}`, true);
    }
  } finally {
    state.campaignRunning = false;
    el('btnStartSend').disabled = false;
    if (bp) bp.disabled = true;
    el('btnCancelSend').disabled = last.status !== 'paused';
  }

  if (last.status === 'completed') {
    el('serverStatus').textContent = 'Selesai';
    el('serverStatus').className = 'badge badge-success';
    setFeedback('sendFeedback', `Campaign #${campaignId} selesai! Terkirim: ${last.sent}, Gagal: ${last.failed}.`, last.failed > 0);
    if (typeof refreshTiDbHistory === 'function') refreshTiDbHistory();
  } else if (last.status === 'paused') {
    el('serverStatus').textContent = 'Dijeda';
    el('serverStatus').className = 'badge';
    setFeedback('sendFeedback', `Campaign #${campaignId} dijeda. Sisa ${last.remaining} target.`, false);
    const ban = el('campaignResumeBanner');
    if (ban) {
      ban.classList.remove('hidden');
      el('campaignResumeText').textContent = `Campaign #${campaignId} dijeda (${last.sent} terkirim, ${last.failed} gagal, ${last.remaining} tersisa).`;
    }
  }
}

async function pauseChunkedCampaign() {
  if (!state.activeCampaignId) return;
  const cid = state.activeCampaignId;
  if (state.campaignAbort) { try { state.campaignAbort.abort(); } catch {} }
  state.campaignRunning = false;
  await fetch(`/api/campaigns/${cid}/pause`, { method: 'POST' }).catch(() => {});
  el('btnStartSend').disabled = false;
  const bp = el('btnPauseCampaign'); if (bp) bp.disabled = true;
  el('serverStatus').textContent = 'Dijeda';
  el('serverStatus').className = 'badge';
  setFeedback('sendFeedback', `Campaign #${cid} dijeda.`, false);
  const ban = el('campaignResumeBanner');
  if (ban) {
    ban.classList.remove('hidden');
    el('campaignResumeText').textContent = `Campaign #${cid} dijeda. Klik Lanjutkan untuk meneruskan.`;
  }
}

async function checkActiveCampaignOnLoad() {
  if (!state.dbConnected || !state.user) return;
  try {
    const res = await fetch('/api/campaigns/active');
    if (!res.ok) return;
    const d = await res.json();
    const camp = d && d.campaign;
    if (!camp) return;
    state.activeCampaignId = camp.id;
    state.currentLogs = (camp.logs || []).filter((r) => r.status === 'sent' || r.status === 'failed').map((r, idx) => ({
      index: idx + 1, email: r.email, nama: r.name || '', perusahaan: r.company || '',
      status: r.status, message: r.last_error || (r.status === 'sent' ? 'Terkirim' : 'Gagal'),
    }));
    renderLogRows(state.currentLogs);
    renderCampaignProgress({ sent: camp.sent_count, failed: camp.failed_count, total: camp.total_count, remaining: camp.remaining });
    const ban = el('campaignResumeBanner');
    if (ban) {
      ban.classList.remove('hidden');
      el('campaignResumeText').textContent = `Campaign #${camp.id} (${camp.status}): ${camp.sent_count} terkirim, ${camp.failed_count} gagal, ${camp.remaining} tersisa.`;
    }
  } catch {}
}

el('btnPauseCampaign')?.addEventListener('click', pauseChunkedCampaign);
el('btnResumeCampaign')?.addEventListener('click', async () => {
  if (!state.activeCampaignId) return;
  await fetch(`/api/campaigns/${state.activeCampaignId}/resume`, { method: 'POST' });
  runChunkedCampaignLoop(state.activeCampaignId);
});
el('btnDiscardCampaign')?.addEventListener('click', async () => {
  if (!state.activeCampaignId) return;
  await fetch(`/api/campaigns/${state.activeCampaignId}/cancel`, { method: 'POST' });
  state.activeCampaignId = null;
  el('campaignResumeBanner')?.classList.add('hidden');
  setFeedback('sendFeedback', 'Campaign dibatalkan.', true);
});
window.addEventListener('DOMContentLoaded', () => setTimeout(checkActiveCampaignOnLoad, 800));
