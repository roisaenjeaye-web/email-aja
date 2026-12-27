const secretbox = require('./secretbox');
const fs = require('fs');
const { createTransporter } = require('./smtp');
const { renderTemplate, textToSimpleHtml } = require('./template');
const db = require('./db');

const AUTH_ERROR_REGEX = /auth|535|534|530|invalid login|username and password not accepted|badcredentials|EAUTH|not authenticated/i;
const CONNECTION_ERROR_REGEX = /ECONNECTION|ETIMEDOUT|ECONNRESET|ESOCKET|connection timeout|greeting never received|socket closed|fetch failed|timeout/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createIdleJob() {
  return {
    id: null,
    status: 'idle',
    dryRun: false,
    total: 0,
    sent: 0,
    failed: 0,
    startedAt: null,
    finishedAt: null,
    logs: []
  };
}

function isAuthError(err) {
  if (!err) return false;
  if (err.code === 'EAUTH') return true;
  return AUTH_ERROR_REGEX.test(String(err.message || err.response || ''));
}

function isConnectionError(err) {
  if (!err) return false;
  if (['ECONNECTION', 'ETIMEDOUT', 'ECONNRESET', 'ESOCKET'].includes(err.code)) return true;
  return CONNECTION_ERROR_REGEX.test(String(err.message || ''));
}

function formatFrom(account) {
  const senderAddress = account.fromEmail || account.user;
  return account.fromName
    ? `"${String(account.fromName).replace(/"/g, '')}" <${senderAddress}>`
    : senderAddress;
}

function cleanupFiles(files = []) {
  for (const f of files) {
    if (f && f.path) {
      fs.unlink(f.path, () => {});
    }
  }
}

class MailerJobManager {
  constructor() {
    // One concurrent job per user (key = userId). Keeps multi-user local mode isolated.
    this.jobs = new Map();
  }

  _pruneOldJobs(maxAgeMs = 60 * 60 * 1000) {
    const now = Date.now();
    for (const [key, entry] of this.jobs.entries()) {
      if (!entry || !entry.job) {
        this.jobs.delete(key);
        continue;
      }
      if (entry.job.status === 'running') {
        entry._idleSince = null;
        continue;
      }
      const rawTs = entry.job.finishedAt || entry.job.startedAt;
      const parsedTs = typeof rawTs === 'number' ? rawTs : (rawTs ? Date.parse(rawTs) : NaN);
      const idleSince = Number.isFinite(parsedTs) ? parsedTs : (entry._idleSince || (entry._idleSince = now));
      if (now - idleSince > maxAgeMs) {
        this.jobs.delete(key);
      }
    }
  }

  _key(userId) {
    return String(userId ?? 0);
  }

  _entry(userId) {
    return this.jobs.get(this._key(userId)) || null;
  }

  isRunning(userId = 0) {
    const entry = this._entry(userId);
    return Boolean(entry && entry.job.status === 'running');
  }

  _pushLog(job, entry) {
    job.logs.push(entry);
    if (job.logs.length > 250) {
      job.logs.shift();
    }
  }

  getStatus(userId = 0) {
    this._pruneOldJobs();
    const entry = this._entry(userId);
    if (!entry) return createIdleJob();
    return {
      ...entry.job,
      logs: entry.job.logs
    };
  }

  cancel(userId = 0) {
    const entry = this._entry(userId);
    if (entry && entry.job.status === 'running') {
      entry.cancelRequested = true;
      return true;
    }
    return false;
  }

  /**
   * Starts an asynchronous bulk email job with configurable delay and random jitter.
   */
  startJob(options) {
    const {
      userId = 0,
      smtpConfig,
      senderAccounts = [],
      fromName,
      fromEmail,
      replyTo,
      subject,
      body,
      isHtml = false,
      recipients = [],
      attachments = [],
      delaySeconds = 5,
      jitterSeconds = 3,
      batchSize = 0,
      batchPauseSeconds = 30,
      dryRun = false
    } = options;

    if (this.isRunning(userId)) {
      throw new Error('Masih ada proses pengiriman yang sedang berjalan untuk akun ini.');
    }
    if (!recipients.length) {
      throw new Error('Daftar penerima kosong.');
    }

    const effectiveSenders = Array.isArray(senderAccounts) && senderAccounts.length > 0
      ? senderAccounts
      : [{
          ...smtpConfig,
          fromName,
          fromEmail,
          replyTo
        }];

    if (!dryRun && !effectiveSenders.some((s) => s && s.host && s.user)) {
      throw new Error('Konfigurasi SMTP belum lengkap (host & user wajib diisi).');
    }

    const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const entry = {
      job: {
        id: jobId,
        status: 'running',
        dryRun: Boolean(dryRun),
        total: recipients.length,
        sent: 0,
        failed: 0,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        logs: []
      },
      cancelRequested: false
    };
    this.jobs.set(this._key(userId), entry);

    // Persist initial job record to TiDB if connected
    db.createJobRecord({ ...entry.job, userId, subject }).catch(() => {});

    // Run asynchronously in background
    this._processQueue(entry, {
      senderAccounts: effectiveSenders,
      subject,
      body,
      isHtml,
      recipients,
      attachments,
      delaySeconds: Math.max(0, Number(delaySeconds) || 0),
      jitterSeconds: Math.max(0, Number(jitterSeconds) || 0),
      batchSize: Math.max(0, Number(batchSize) || 0),
      batchPauseSeconds: Math.max(0, Number(batchPauseSeconds) || 0),
      dryRun: Boolean(dryRun)
    });

    return jobId;
  }

  async _processQueue(entry, opts) {
    const {
      senderAccounts,
      subject,
      body,
      isHtml,
      recipients,
      attachments,
      delaySeconds,
      jitterSeconds,
      batchSize,
      batchPauseSeconds,
      dryRun
    } = opts;

    const job = entry.job;
    const senderSlots = senderAccounts.map((account, idx) => ({
      idx,
      account,
      transporter: null,
      disabled: false,
      failures: 0
    }));

    const closeSlot = (slot) => {
      if (slot.transporter && typeof slot.transporter.close === 'function') {
        try {
          slot.transporter.close();
        } catch (_) {}
      }
      slot.transporter = null;
    };

    const getTransporter = (slot) => {
      if (!slot.transporter) {
        slot.transporter = createTransporter(slot.account, { pooled: true });
      }
      return slot.transporter;
    };

    const pickSender = (startIdx, exclude) => {
      const count = senderSlots.length;
      for (let step = 0; step < count; step++) {
        const slot = senderSlots[(startIdx + step) % count];
        if (!slot.disabled && !exclude.has(slot.idx)) return slot;
      }
      return null;
    };

    try {
      const mailAttachments = attachments.map((file) => (file.buffer
        ? { filename: file.originalname, content: file.buffer }
        : { filename: file.originalname, path: file.path }));

      for (let i = 0; i < recipients.length; i++) {
        if (entry.cancelRequested) {
          job.status = 'cancelled';
          break;
        }

        const recipient = recipients[i];
        const renderedSubject = renderTemplate(subject, recipient);
        const renderedBody = renderTemplate(body, recipient);
        const startSenderIdx = i % senderSlots.length;
        const defaultSender = senderSlots[startSenderIdx];

        try {
          if (dryRun) {
            // Simulate realistic short processing time in dry-run mode
            await sleep(80);
            job.sent += 1;
            const senderLabel = defaultSender?.account?.fromEmail || defaultSender?.account?.user || `Akun #${startSenderIdx + 1}`;
            const logEntry = {
              index: i + 1,
              email: recipient.email,
              nama: recipient.nama || '',
              perusahaan: recipient.perusahaan || '',
              status: 'sent',
              message: `[SIMULASI via ${senderLabel}] Subject: "${renderedSubject}" (${mailAttachments.length} lampiran)`,
              timestamp: new Date().toISOString()
            };
            this._pushLog(job, logEntry);
            db.appendJobLog(job.id, logEntry).catch(() => {});
          } else {
            const buildMail = (slot) => {
              const account = slot.account;
              const mailOptions = {
                from: formatFrom(account),
                to: recipient.email,
                subject: renderedSubject,
                attachments: mailAttachments
              };
              if (account.replyTo) mailOptions.replyTo = account.replyTo;
              if (isHtml) {
                mailOptions.html = renderedBody;
              } else {
                mailOptions.text = renderedBody;
                mailOptions.html = textToSimpleHtml(renderedBody);
              }
              return mailOptions;
            };

            const exclude = new Set();
            let delivered = null;
            let lastErr = null;

            for (let attempt = 0; attempt < Math.max(1, Math.min(3, senderSlots.length)); attempt++) {
              const slot = pickSender(startSenderIdx, exclude);
              if (!slot) break;
              try {
                const info = await getTransporter(slot).sendMail(buildMail(slot));
                slot.failures = 0;
                delivered = { slot, info };
                break;
              } catch (err) {
                lastErr = err;
                exclude.add(slot.idx);
                closeSlot(slot);

                if (isAuthError(err)) {
                  // Credentials rejected: retire this sender for the rest of the job and fail over
                  slot.disabled = true;
                  continue;
                }

                slot.failures += 1;
                if (slot.failures >= 3) slot.disabled = true;
                if (isConnectionError(err) && attempt === 0) {
                  await sleep(1000);
                  continue;
                }
                break;
              }
            }

            if (!delivered) {
              throw lastErr || new Error('Semua akun pengirim gagal atau dinonaktifkan.');
            }

            const senderAddress = delivered.slot.account.fromEmail || delivered.slot.account.user;
            job.sent += 1;
            const logEntry = {
              index: i + 1,
              email: recipient.email,
              nama: recipient.nama || '',
              perusahaan: recipient.perusahaan || '',
              status: 'sent',
              message: `Terkirim via ${senderAddress} (${delivered.info?.messageId || 'OK'})`,
              timestamp: new Date().toISOString()
            };
            this._pushLog(job, logEntry);
            db.appendJobLog(job.id, logEntry).catch(() => {});
          }
        } catch (err) {
          job.failed += 1;
          const failedSender = defaultSender?.account?.fromEmail || defaultSender?.account?.user || 'SMTP';
          const logEntry = {
            index: i + 1,
            email: recipient.email,
            nama: recipient.nama || '',
            perusahaan: recipient.perusahaan || '',
            status: 'failed',
            message: `[via ${failedSender}] ${err.message || 'Gagal mengirim email'}`,
            timestamp: new Date().toISOString()
          };
          this._pushLog(job, logEntry);
          db.appendJobLog(job.id, logEntry).catch(() => {});
        }
        db.updateJobRecord(job).catch(() => {});

        // Wait before next email (skip delay after last email or if cancelled)
        if (i < recipients.length - 1 && !entry.cancelRequested) {
          const isBatchBoundary = batchSize > 0 && (i + 1) % batchSize === 0;
          const jitter = jitterSeconds > 0 ? Math.random() * jitterSeconds : 0;
          const extraBatchMs = isBatchBoundary
            ? (dryRun ? Math.min(400, batchPauseSeconds * 50) : batchPauseSeconds * 1000)
            : 0;
          const totalDelayMs = (dryRun
            ? Math.min(300, (delaySeconds + jitter) * 100)
            : (delaySeconds + jitter) * 1000) + extraBatchMs;

          if (totalDelayMs > 0) {
            await sleep(totalDelayMs);
          }
        }
      }

      if (job.status === 'running') {
        job.status = 'completed';
      }
    } catch (fatalErr) {
      job.status = 'error';
      job.logs.push({
        index: 0,
        email: '-',
        status: 'failed',
        message: `Fatal error: ${fatalErr.message}`,
        timestamp: new Date().toISOString()
      });
    } finally {
      job.finishedAt = new Date().toISOString();
      db.updateJobRecord(job).catch(() => {});
      for (const slot of senderSlots) closeSlot(slot);
      cleanupFiles(attachments);
    }
  }


  async tickCampaign({ userId, campaignId, maxBatch = 3, budgetMs = 8000 }) {
    const started = Date.now();
    const camp = await db.getCampaign(campaignId, userId);
    if (!camp) return { ok: false, status: 'not_found', processed: 0, remaining: 0, batchLogs: [] };
    if (camp.status !== 'running') {
      const remaining = await db.countRemainingRecipients(campaignId);
      return { ok: true, status: camp.status, processed: 0, remaining, sent: camp.sent_count, failed: camp.failed_count, total: camp.total_count, batchLogs: [] };
    }

    let meta = { accounts: [], dryRun: false };
    try {
      let rawStr = camp.smtp_pool_json || '[]';
      if (typeof rawStr === 'string' && rawStr.startsWith('enc:') && typeof secretbox.decrypt === 'function') {
        rawStr = secretbox.decrypt(rawStr.slice(4));
      } else if (typeof rawStr === 'string' && typeof secretbox.decryptString === 'function' && secretbox.isEncrypted?.(rawStr)) {
        rawStr = secretbox.decryptString(rawStr);
      }
      const parsed = JSON.parse(rawStr);
      if (Array.isArray(parsed)) meta.accounts = parsed;
      else if (parsed && typeof parsed === 'object') {
        meta.accounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
        meta.dryRun = Boolean(parsed.dryRun);
      }
    } catch { meta = { accounts: [], dryRun: false }; }

    const pool = meta.accounts;
    const isDryRun = meta.dryRun;
    const claimed = await db.claimCampaignRecipients(campaignId, Math.min(3, maxBatch));
    let processed = 0;
    const batchLogs = [];

    for (let i = 0; i < claimed.length; i++) {
      const r = claimed[i];
      if (Date.now() - started >= budgetMs) {
        await db.releaseCampaignRecipient(r.id);
        continue;
      }
      const fresh = await db.getCampaign(campaignId, userId);
      if (!fresh || fresh.status !== 'running') {
        await db.releaseCampaignRecipient(r.id);
        continue;
      }
      if (isDryRun) {
        await db.markCampaignRecipient(r.id, campaignId, 'sent', 'Simulasi (Dry Run)');
        batchLogs.push({ id: r.id, email: r.email, name: r.name || '', company: r.company || '', status: 'sent', message: 'Simulasi (Dry Run)' });
        processed++;
        continue;
      }
      if (!pool.length) {
        await db.markCampaignRecipient(r.id, campaignId, 'failed', 'SMTP pool kosong');
        batchLogs.push({ id: r.id, email: r.email, name: r.name || '', company: r.company || '', status: 'failed', message: 'SMTP pool kosong' });
        processed++;
        continue;
      }
      const account = pool[(Number(camp.sent_count || 0) + i) % pool.length];
      try {
        const transporter = createTransporter(account);
        const vars = { email: r.email, name: r.name || '', company: r.company || '' };
        const subj = renderTemplate(camp.subject || '', vars);
        const text = renderTemplate(camp.body_text || '', vars);
        const html = camp.body_html ? renderTemplate(camp.body_html, vars) : textToSimpleHtml(text);
        await transporter.sendMail({ from: formatFrom(account), to: r.email, subject: subj, text, html });
        await db.markCampaignRecipient(r.id, campaignId, 'sent', null);
        batchLogs.push({ id: r.id, email: r.email, name: r.name || '', company: r.company || '', status: 'sent', message: `Terkirim via ${account.fromEmail || account.user || 'SMTP'}` });
      } catch (err) {
        const msg = err && err.message ? err.message : 'send_error';
        await db.markCampaignRecipient(r.id, campaignId, 'failed', msg);
        batchLogs.push({ id: r.id, email: r.email, name: r.name || '', company: r.company || '', status: 'failed', message: msg });
      }
      processed++;
      const delay = Math.min(2500, Math.max(0, Number(camp.delay_ms) || 0));
      if (i < claimed.length - 1 && delay > 0 && (Date.now() - started + delay) < budgetMs) {
        await sleep(delay);
      }
    }

    const remaining = await db.countRemainingRecipients(campaignId);
    const updated = await db.getCampaign(campaignId, userId);
    let finalStatus = updated ? updated.status : camp.status;
    if (remaining === 0 && finalStatus === 'running') {
      await db.setCampaignStatus(campaignId, userId, 'completed');
      finalStatus = 'completed';
    }
    return {
      ok: true,
      processed,
      remaining,
      status: finalStatus,
      sent: updated ? updated.sent_count : 0,
      failed: updated ? updated.failed_count : 0,
      total: updated ? updated.total_count : camp.total_count,
      batchLogs,
    };
  }
}

module.exports = new MailerJobManager();
