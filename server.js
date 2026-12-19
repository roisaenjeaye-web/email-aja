require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { parse } = require('csv-parse/sync');

const { SMTP_PRESETS, verifySmtp, createTransporter } = require('./src/smtp');
const { renderTemplate, textToSimpleHtml } = require('./src/template');
const mailerJob = require('./src/mailerJob');
const db = require('./src/db');
const { findInternshipTargets, findUniversalTargets } = require('./src/finder');
const { planUniversalCampaign, enrichTargetsWithAi } = require('./src/ai');

const app = express();
const PORT = process.env.PORT || 3000;

const IS_VERCEL = Boolean(process.env.VERCEL);

let storage;
if (IS_VERCEL) {
  storage = multer.memoryStorage();
} else {
  const uploadDir = path.join(__dirname, 'uploads');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  } else {
    // Clean up any stale temp files older than 1 hour on startup
    const oneHourAgo = Date.now() - 3600 * 1000;
    for (const name of fs.readdirSync(uploadDir)) {
      const fullPath = path.join(uploadDir, name);
      try {
        if (fs.statSync(fullPath).mtimeMs < oneHourAgo) {
          fs.unlinkSync(fullPath);
        }
      } catch {}
    }
  }
  storage = multer.diskStorage({
    destination: (_, __, cb) => cb(null, uploadDir),
    filename: (_, file, cb) => {
      const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
      cb(null, `${Date.now()}_${safeName}`);
    }
  });
}

app.disable('x-powered-by');
app.use((_, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

const upload = multer({
  storage,
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB per file
    files: 10
  }
});

function toNodemailerAttachment(file) {
  if (file.buffer) {
    return { filename: file.originalname, content: file.buffer };
  }
  return { filename: file.originalname, path: file.path };
}

function cleanupUploadedFiles(files = []) {
  for (const f of files) {
    if (f && f.path) {
      fs.unlink(f.path, () => {});
    }
  }
}

app.disable('x-powered-by');
app.use((_, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', async (req, res, next) => {
  const requiredPin = (process.env.APP_PIN || '').trim();
  if (requiredPin && req.path !== '/health' && req.path !== '/auth/check' && req.path !== '/auth/status') {
    const provided = String(req.headers['x-app-pin'] || req.query.pin || '').trim();
    if (provided !== requiredPin) {
      return res.status(401).json({ ok: false, requiresPin: true, error: 'PIN akses salah atau belum dimasukkan.' });
    }
  }
  if (req.path !== '/db/connect' && req.path !== '/auth/check' && req.path !== '/auth/status') {
    await db.ensureConnected().catch(() => {});
  }
  next();
});

app.post('/api/auth/check', (req, res) => {
  const requiredPin = (process.env.APP_PIN || '').trim();
  if (!requiredPin) {
    return res.json({ ok: true, requiresPin: false, isVercel: IS_VERCEL });
  }
  const provided = String(req.body?.pin || req.headers['x-app-pin'] || '').trim();
  if (provided === requiredPin) {
    return res.json({ ok: true, requiresPin: true, authorized: true, isVercel: IS_VERCEL });
  }
  return res.status(401).json({ ok: false, requiresPin: true, authorized: false, isVercel: IS_VERCEL, error: 'PIN akses salah.' });
});

app.get('/api/auth/status', (_, res) => {
  res.json({
    ok: true,
    requiresPin: Boolean((process.env.APP_PIN || '').trim()),
    isVercel: IS_VERCEL
  });
});

// Clean up any stale temporary uploads older than 1 hour on startup
try {
  const oneHourAgo = Date.now() - 3600 * 1000;
  for (const fname of fs.readdirSync(uploadDir)) {
    const fpath = path.join(uploadDir, fname);
    const stat = fs.statSync(fpath);
    if (stat.isFile() && stat.mtimeMs < oneHourAgo) {
      fs.unlinkSync(fpath);
    }
  }
} catch (_) {}

async function resolveSmtpAccount(acc = {}) {
  if (acc && acc.profileId && db.isConnected()) {
    const row = await db.getSmtpProfileById(acc.profileId);
    if (row) {
      return {
        host: row.host,
        port: row.port,
        secure: Boolean(row.secure),
        user: row.smtp_user,
        pass: row.smtp_pass,
        fromName: acc.fromName || row.from_name || '',
        fromEmail: acc.fromEmail || row.from_email || '',
        replyTo: acc.replyTo || row.reply_to || ''
      };
    }
  }
  return acc;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeRecipientRow(row) {
  const normalized = {};
  for (const [k, v] of Object.entries(row)) {
    const cleanKey = String(k || '').trim().toLowerCase();
    if (cleanKey) {
      normalized[cleanKey] = v == null ? '' : String(v).trim();
    }
  }

  // Support common email column aliases
  const email =
    normalized.email ||
    normalized.e_mail ||
    normalized['email_hrd'] ||
    normalized['alamat_email'] ||
    Object.values(normalized).find((val) => EMAIL_REGEX.test(val)) ||
    '';

  normalized.email = email.trim();
  return normalized;
}

function deduplicateRecipients(list) {
  const seen = new Set();
  const unique = [];
  let duplicatesRemoved = 0;
  for (const r of list) {
    const key = String(r.email || '').trim().toLowerCase();
    if (!key || !EMAIL_REGEX.test(key)) continue;
    if (seen.has(key)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(key);
    unique.push(r);
  }
  return { recipients: unique, duplicatesRemoved };
}

function parseRecipientsFromText(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return { recipients: [], columns: [], duplicatesRemoved: 0 };

  // Check if it looks like CSV with headers (has comma/semicolon and "email" in first line)
  const firstLine = trimmed.split(/\r?\n/)[0].toLowerCase();
  const hasDelimiter = firstLine.includes(',') || firstLine.includes(';');

  if (hasDelimiter && firstLine.includes('email')) {
    const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
    const records = parse(trimmed, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      delimiter
    });
    const rawList = records.map(normalizeRecipientRow).filter((r) => EMAIL_REGEX.test(r.email));
    const { recipients, duplicatesRemoved } = deduplicateRecipients(rawList);
    const columns = recipients.length ? Object.keys(recipients[0]) : [];
    return { recipients, columns, duplicatesRemoved };
  }

  // Otherwise treat each line as an email or "email, nama, perusahaan, posisi"
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const rawList = [];
  for (const line of lines) {
    const parts = line.split(/[,;\t]+/).map((p) => p.trim());
    const email = parts[0] || '';
    if (EMAIL_REGEX.test(email)) {
      rawList.push({
        email,
        nama: parts[1] || '',
        perusahaan: parts[2] || '',
        posisi: parts[3] || ''
      });
    }
  }

  const { recipients, duplicatesRemoved } = deduplicateRecipients(rawList);
  return {
    recipients,
    columns: ['email', 'nama', 'perusahaan', 'posisi'],
    duplicatesRemoved
  };
}

app.get('/api/presets', (_, res) => {
  res.json({
    presets: Object.values(SMTP_PRESETS),
    defaults: {
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: Number(process.env.SMTP_PORT) || 587,
      secure: process.env.SMTP_SECURE === 'true',
      user: process.env.SMTP_USER || ''
    }
  });
});

app.post('/api/verify-smtp', async (req, res) => {
  try {
    const smtpConfig = await resolveSmtpAccount(req.body);
    if (!smtpConfig || !smtpConfig.host || !smtpConfig.user || !smtpConfig.pass) {
      return res.status(400).json({ ok: false, error: 'Host, User, dan Password SMTP wajib diisi.' });
    }
    await verifySmtp(smtpConfig);
    res.json({ ok: true, message: 'Koneksi SMTP berhasil terverifikasi!' });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal terhubung ke server SMTP.' });
  }
});

app.post('/api/parse-csv', upload.single('file'), (req, res) => {
  try {
    let rawText = req.body?.text || '';
    if (req.file) {
      rawText = fs.readFileSync(req.file.path, 'utf8');
      fs.unlink(req.file.path, () => {});
    }

    const { recipients, columns, duplicatesRemoved } = parseRecipientsFromText(rawText);
    res.json({ ok: true, count: recipients.length, duplicatesRemoved, columns, recipients });
  } catch (err) {
    if (req.file) fs.unlink(req.file.path, () => {});
    res.status(400).json({ ok: false, error: `Gagal membaca data penerima: ${err.message}` });
  }
});

app.post('/api/send-test', upload.array('attachments', 10), async (req, res) => {
  const files = req.files || [];
  try {
    const rawSmtp = JSON.parse(req.body.smtpConfig || '{}');
    const smtpConfig = await resolveSmtpAccount(rawSmtp);
    const sampleRecipient = JSON.parse(req.body.sampleRecipient || '{}');
    const { testEmail, fromName, fromEmail, replyTo, subject, body, isHtml } = req.body;

    if (!EMAIL_REGEX.test(testEmail || '')) {
      return res.status(400).json({ ok: false, error: 'Email tujuan test tidak valid.' });
    }
    if (!smtpConfig.host || !smtpConfig.user || !smtpConfig.pass) {
      return res.status(400).json({ ok: false, error: 'Konfigurasi SMTP belum lengkap.' });
    }

    const transporter = createTransporter(smtpConfig);
    const senderAddress = fromEmail || smtpConfig.user;
    const formattedFrom = fromName ? `"${fromName.replace(/"/g, '')}" <${senderAddress}>` : senderAddress;

    const renderedSubject = renderTemplate(subject, sampleRecipient);
    const renderedBody = renderTemplate(body, sampleRecipient);

    const mailOptions = {
      from: formattedFrom,
      to: testEmail,
      subject: `[TEST] ${renderedSubject}`,
      attachments: files.map(toNodemailerAttachment)
    };

    if (replyTo) mailOptions.replyTo = replyTo;
    if (isHtml === 'true') {
      mailOptions.html = renderedBody;
    } else {
      mailOptions.text = renderedBody;
      mailOptions.html = textToSimpleHtml(renderedBody);
    }

    const info = await transporter.sendMail(mailOptions);
    transporter.close();
    res.json({ ok: true, message: `Email test terkirim ke ${testEmail} (${info.messageId || 'OK'})` });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal mengirim email test.' });
  } finally {
    cleanupUploadedFiles(files);
  }
});

// Single-email serverless endpoint (used by Vercel client-side queue)
app.post('/api/send-one', upload.array('attachments', 10), async (req, res) => {
  const files = req.files || [];
  try {
    const bodyData = req.body || {};
    const rawAcc = typeof bodyData.account === 'string' ? JSON.parse(bodyData.account || '{}') : (bodyData.account || {});
    const account = await resolveSmtpAccount(rawAcc);
    const recipient = typeof bodyData.recipient === 'string' ? JSON.parse(bodyData.recipient || '{}') : (bodyData.recipient || {});
    const dryRun = bodyData.dryRun === 'true' || bodyData.dryRun === true;
    const isHtml = bodyData.isHtml === 'true' || bodyData.isHtml === true;
    const jobId = bodyData.jobId || `job_${Date.now()}`;
    const index = Number(bodyData.index) || 1;
    const total = Number(bodyData.total) || 1;
    const sentSoFar = Number(bodyData.sentSoFar) || 0;
    const failedSoFar = Number(bodyData.failedSoFar) || 0;

    if (!recipient.email) {
      throw new Error('Email penerima tidak valid.');
    }

    if (db.isConnected() && index === 1) {
      await db.createJobRecord({ id: jobId, status: 'running', dryRun, subject: bodyData.subject || '', total }).catch(() => {});
    }

    const renderedSubject = renderTemplate(bodyData.subject || '', recipient);
    const renderedBody = renderTemplate(bodyData.body || '', recipient);
    const senderLabel = account.fromEmail || account.user || 'SMTP';

    if (dryRun) {
      const msg = `[SIMULASI via ${senderLabel}] Subject: "${renderedSubject}" (${files.length} lampiran)`;
      if (db.isConnected()) {
        await db.appendJobLog(jobId, { index, email: recipient.email, nama: recipient.nama || '', perusahaan: recipient.perusahaan || '', status: 'sent', message: msg }).catch(() => {});
        await db.updateJobRecord({ id: jobId, status: index >= total ? 'completed' : 'running', sent: sentSoFar + 1, failed: failedSoFar }).catch(() => {});
      }
      return res.json({ ok: true, status: 'sent', message: msg });
    }

    if (!account.host || !account.user || !account.pass) {
      throw new Error('Konfigurasi SMTP akun pengirim belum lengkap.');
    }

    const transporter = createTransporter(account);
    const senderAddress = account.fromEmail || account.user;
    const formattedFrom = account.fromName ? `"${account.fromName.replace(/"/g, '')}" <${senderAddress}>` : senderAddress;

    const mailOptions = {
      from: formattedFrom,
      to: recipient.email,
      subject: renderedSubject,
      attachments: files.map(toNodemailerAttachment)
    };
    if (account.replyTo) mailOptions.replyTo = account.replyTo;
    if (isHtml) {
      mailOptions.html = renderedBody;
    } else {
      mailOptions.text = renderedBody;
      mailOptions.html = textToSimpleHtml(renderedBody);
    }

    const info = await transporter.sendMail(mailOptions);
    transporter.close();

    const msg = `Terkirim via ${senderAddress} (${info.messageId || 'OK'})`;
    if (db.isConnected()) {
      await db.appendJobLog(jobId, { index, email: recipient.email, nama: recipient.nama || '', perusahaan: recipient.perusahaan || '', status: 'sent', message: msg }).catch(() => {});
      await db.updateJobRecord({ id: jobId, status: index >= total ? 'completed' : 'running', sent: sentSoFar + 1, failed: failedSoFar }).catch(() => {});
    }
    res.json({ ok: true, status: 'sent', message: msg });
  } catch (err) {
    res.status(400).json({ ok: false, status: 'failed', error: err.message || 'Gagal mengirim email' });
  } finally {
    cleanupUploadedFiles(files);
  }
});

app.post('/api/start-job', upload.array('attachments', 10), async (req, res) => {
  const files = req.files || [];
  try {
    const bodyData = req.body || {};
    const rawSmtp = typeof bodyData.smtpConfig === 'string' ? JSON.parse(bodyData.smtpConfig || '{}') : (bodyData.smtpConfig || {});
    const smtpConfig = await resolveSmtpAccount(rawSmtp);
    const rawAccounts = typeof bodyData.senderAccounts === 'string' ? JSON.parse(bodyData.senderAccounts || '[]') : (bodyData.senderAccounts || []);
    const senderAccounts = await Promise.all((Array.isArray(rawAccounts) ? rawAccounts : []).map(resolveSmtpAccount));
    let recipients = typeof bodyData.recipients === 'string' ? JSON.parse(bodyData.recipients || '[]') : (bodyData.recipients || []);
    const dryRun = bodyData.dryRun === 'true' || bodyData.dryRun === true;
    const skipPreviouslySent = bodyData.skipPreviouslySent === 'true' || bodyData.skipPreviouslySent === true;

    const hasPool = Array.isArray(senderAccounts) && senderAccounts.length > 0;
    if (!dryRun && !hasPool && (!smtpConfig.host || !smtpConfig.user || !smtpConfig.pass)) {
      throw new Error('Konfigurasi SMTP belum lengkap (atau tambahkan akun ke Pool Pengirim / aktifkan Mode Simulasi).');
    }
    if (!Array.isArray(recipients) || recipients.length === 0) {
      throw new Error('Daftar penerima kosong. Tambahkan minimal 1 email.');
    }
    if (!bodyData.subject || !bodyData.body) {
      throw new Error('Subject dan isi email tidak boleh kosong.');
    }

    let skippedCount = 0;
    if (skipPreviouslySent && db.isConnected()) {
      const sentSet = await db.getPreviouslySentEmails();
      const filtered = recipients.filter((r) => !sentSet.has(String(r.email || '').trim().toLowerCase()));
      skippedCount = recipients.length - filtered.length;
      recipients = filtered;
      if (recipients.length === 0) {
        throw new Error(`Semua ${skippedCount} target sudah pernah dikirimi email sebelumnya.`);
      }
    }

    const jobId = mailerJob.startJob({
      smtpConfig,
      senderAccounts,
      fromName: bodyData.fromName || '',
      fromEmail: bodyData.fromEmail || '',
      replyTo: bodyData.replyTo || '',
      subject: bodyData.subject,
      body: bodyData.body,
      isHtml: bodyData.isHtml === 'true' || bodyData.isHtml === true,
      recipients,
      attachments: files,
      delaySeconds: Number(bodyData.delaySeconds ?? 5),
      jitterSeconds: Number(bodyData.jitterSeconds ?? 3),
      batchSize: Number(bodyData.batchSize ?? 0),
      batchPauseSeconds: Number(bodyData.batchPauseSeconds ?? 30),
      dryRun
    });

    res.json({ ok: true, jobId, total: recipients.length, skippedCount });
  } catch (err) {
    for (const f of files) {
      fs.unlink(f.path, () => {});
    }
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/job-status', (_, res) => {
  res.json({ ok: true, job: mailerJob.getStatus() });
});

app.post('/api/cancel-job', (_, res) => {
  const cancelled = mailerJob.cancel();
  res.json({ ok: cancelled, message: cancelled ? 'Pengiriman dibatalkan.' : 'Tidak ada proses yang berjalan.' });
});

// ==================== TiDB Endpoints ====================

function saveTiDbConfigToEnv(cfg) {
  if (IS_VERCEL) return;
  const envPath = path.join(__dirname, '.env');
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const lines = existing.split(/\r?\n/).filter((l) => l.trim() !== '');
  const updates = {
    TIDB_HOST: cfg.host || '',
    TIDB_PORT: String(cfg.port || 4000),
    TIDB_USER: cfg.user || '',
    TIDB_PASSWORD: cfg.password || '',
    TIDB_DATABASE: cfg.database || 'email_aja',
    TIDB_SSL: cfg.ssl === false ? 'false' : 'true'
  };

  const map = new Map();
  for (const line of lines) {
    const idx = line.indexOf('=');
    if (idx > 0 && !line.trim().startsWith('#')) {
      map.set(line.slice(0, idx).trim(), line.slice(idx + 1));
    }
  }
  for (const [k, v] of Object.entries(updates)) {
    map.set(k, v);
  }
  const output = Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  fs.writeFileSync(envPath, output, 'utf8');
}

app.get('/api/db/status', (_, res) => {
  res.json({ ok: true, db: db.getStatus() });
});

app.post('/api/db/connect', async (req, res) => {
  try {
    const { host, port, user, password, database, ssl, saveEnv } = req.body || {};
    await db.connect({ host, port, user, password, database, ssl });
    if (saveEnv) {
      saveTiDbConfigToEnv({ host, port, user, password, database, ssl });
    }
    res.json({ ok: true, message: 'Terhubung ke TiDB & tabel siap digunakan!', db: db.getStatus() });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal terhubung ke TiDB.' });
  }
});

app.get('/api/db/recipients', async (_, res) => {
  try {
    const recipients = await db.listRecipients();
    res.json({ ok: true, recipients });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/db/recipients', async (req, res) => {
  try {
    const list = req.body?.recipients || [];
    const saved = await db.upsertRecipients(list);
    res.json({ ok: true, saved });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/db/recipients/:id', async (req, res) => {
  try {
    await db.deleteRecipient(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/db/recipients', async (_, res) => {
  try {
    await db.clearRecipients();
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/db/templates', async (_, res) => {
  try {
    const templates = await db.listTemplates();
    res.json({ ok: true, templates });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/db/templates', async (req, res) => {
  try {
    const { name, subject, body, is_html } = req.body || {};
    if (!name || !subject || !body) {
      return res.status(400).json({ ok: false, error: 'Nama template, subject, dan isi email wajib diisi.' });
    }
    const id = await db.saveTemplate({ name, subject, body, is_html });
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/db/templates/:id', async (req, res) => {
  try {
    await db.deleteTemplate(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/db/smtp-profiles', async (_, res) => {
  try {
    const profiles = await db.listSmtpProfiles();
    res.json({ ok: true, profiles });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/db/smtp-profiles', async (req, res) => {
  try {
    const profile = req.body || {};
    if (!profile.name || !profile.host || !profile.smtp_user || !profile.smtp_pass) {
      return res.status(400).json({ ok: false, error: 'Nama profil, host, user, dan password SMTP wajib diisi.' });
    }
    const id = await db.saveSmtpProfile(profile);
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/db/smtp-profiles/:id', async (req, res) => {
  try {
    await db.deleteSmtpProfile(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/db/jobs', async (_, res) => {
  try {
    const jobs = await db.listJobs();
    res.json({ ok: true, jobs });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/db/jobs/:id/logs', async (req, res) => {
  try {
    const logs = await db.getJobLogs(req.params.id);
    res.json({ ok: true, logs });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/ai/research-and-draft', async (req, res) => {
  try {
    const { prompt, limit, geminiApiKey, serperApiKey } = req.body || {};
    if (!prompt || !String(prompt).trim()) {
      return res.status(400).json({ ok: false, error: 'Masukkan instruksi atau keyword tujuan email kamu.' });
    }

    const activeGeminiKey = (geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
    const activeSerperKey = (serperApiKey || process.env.SERPER_API_KEY || '').trim();

    const plan = await planUniversalCampaign(prompt, activeGeminiKey);
    const crawlResult = await findUniversalTargets({
      queries: plan.searchQueries,
      priorityKeywords: plan.priorityKeywords,
      defaultRole: plan.defaultRole,
      topicLabel: plan.topicLabel,
      limit: limit || 10,
      serperApiKey: activeSerperKey
    });

    const enrichedResults = await enrichTargetsWithAi(prompt, crawlResult.results, activeGeminiKey);

    res.json({
      ok: true,
      usedAi: plan.usedAi,
      engine: crawlResult.engine,
      queries: plan.searchQueries,
      scannedCount: crawlResult.scannedCount,
      draft: {
        subject: plan.subject,
        body: plan.body
      },
      results: enrichedResults
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal melakukan riset otomatis.' });
  }
});

app.post('/api/find-companies', async (req, res) => {
  try {
    const { mode, posisi, lokasi, industri, limit, serperApiKey } = req.body || {};
    if (!posisi && !industri) {
      return res.status(400).json({ ok: false, error: 'Isi minimal Posisi/Topik atau Industri yang ingin dicari.' });
    }
    const result = await findInternshipTargets({
      mode: mode || 'magang',
      posisi,
      lokasi,
      industri,
      limit,
      serperApiKey: (serperApiKey || process.env.SERPER_API_KEY || '').trim()
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal mencari perusahaan.' });
  }
});

app.get('/api/health', (_, res) => {
  res.json({ ok: true, uptime: process.uptime(), dbConnected: db.isConnected() });
});

let server = null;
if (!IS_VERCEL) {
  server = app.listen(PORT, async () => {
    console.log(`Email Aja server berjalan di http://localhost:${PORT}`);
    if (process.env.TIDB_HOST && process.env.TIDB_USER) {
      try {
        await db.connect();
        console.log('TiDB terhubung & skema tabel siap.');
      } catch (err) {
        console.warn('Gagal auto-connect ke TiDB:', err.message);
      }
    }
  });
}

function gracefulShutdown() {
  if (!server) return process.exit(0);
  server.close(async () => {
    if (db.pool) {
      await db.pool.end().catch(() => {});
    }
    process.exit(0);
  });
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);

module.exports = app;
