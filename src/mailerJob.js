const fs = require('fs');
const { createTransporter } = require('./smtp');
const { renderTemplate, textToSimpleHtml } = require('./template');
const db = require('./db');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    this.currentJob = {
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
    this.cancelRequested = false;
  }

  isRunning() {
    return this.currentJob.status === 'running';
  }

  _pushLog(entry) {
    this.currentJob.logs.push(entry);
    if (this.currentJob.logs.length > 250) {
      this.currentJob.logs.shift();
    }
  }

  getStatus() {
    return {
      ...this.currentJob,
      logs: this.currentJob.logs
    };
  }

  cancel() {
    if (this.isRunning()) {
      this.cancelRequested = true;
      return true;
    }
    return false;
  }

  /**
   * Starts an asynchronous bulk email job with configurable delay and random jitter.
   */
  startJob(options) {
    if (this.isRunning()) {
      throw new Error('Masih ada proses pengiriman yang sedang berjalan.');
    }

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

    const jobId = `job_${Date.now()}`;
    this.cancelRequested = false;
    this.currentJob = {
      id: jobId,
      status: 'running',
      dryRun: Boolean(dryRun),
      total: recipients.length,
      sent: 0,
      failed: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      logs: []
    };

    // Persist initial job record to TiDB if connected
    db.createJobRecord({ ...this.currentJob, userId, subject }).catch(() => {});

    // Run asynchronously in background
    this._processQueue({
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

  async _processQueue(opts) {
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

    const transporters = [];
    try {
      if (!dryRun) {
        for (const acc of senderAccounts) {
          transporters.push({
            account: acc,
            transporter: createTransporter(acc)
          });
        }
      }

      const mailAttachments = attachments.map((file) => ({
        filename: file.originalname,
        path: file.path
      }));

      for (let i = 0; i < recipients.length; i++) {
        if (this.cancelRequested) {
          this.currentJob.status = 'cancelled';
          break;
        }

        const recipient = recipients[i];
        const renderedSubject = renderTemplate(subject, recipient);
        const renderedBody = renderTemplate(body, recipient);
        const senderIdx = i % senderAccounts.length;
        const activeAcc = senderAccounts[senderIdx] || {};
        const senderLabel = activeAcc.fromEmail || activeAcc.user || `Akun #${senderIdx + 1}`;

        try {
          if (dryRun) {
            // Simulate realistic short processing time in dry-run mode
            await sleep(80);
            this.currentJob.sent += 1;
            const logEntry = {
              index: i + 1,
              email: recipient.email,
              nama: recipient.nama || '',
              perusahaan: recipient.perusahaan || '',
              status: 'sent',
              message: `[SIMULASI via ${senderLabel}] Subject: "${renderedSubject}" (${mailAttachments.length} lampiran)`,
              timestamp: new Date().toISOString()
            };
            this._pushLog(logEntry);
            db.appendJobLog(this.currentJob.id, logEntry).catch(() => {});
          } else {
            const { transporter, account } = transporters[senderIdx];
            const senderAddress = account.fromEmail || account.user;
            const formattedFrom = account.fromName
              ? `"${account.fromName.replace(/"/g, '')}" <${senderAddress}>`
              : senderAddress;

            const mailOptions = {
              from: formattedFrom,
              to: recipient.email,
              subject: renderedSubject,
              attachments: mailAttachments
            };

            if (account.replyTo) {
              mailOptions.replyTo = account.replyTo;
            }

            if (isHtml) {
              mailOptions.html = renderedBody;
            } else {
              mailOptions.text = renderedBody;
              mailOptions.html = textToSimpleHtml(renderedBody);
            }

            const info = await transporter.sendMail(mailOptions);
            this.currentJob.sent += 1;
            const logEntry = {
              index: i + 1,
              email: recipient.email,
              nama: recipient.nama || '',
              perusahaan: recipient.perusahaan || '',
              status: 'sent',
              message: `Terkirim via ${senderAddress} (${info.messageId || 'OK'})`,
              timestamp: new Date().toISOString()
            };
            this._pushLog(logEntry);
            db.appendJobLog(this.currentJob.id, logEntry).catch(() => {});
          }
        } catch (err) {
          this.currentJob.failed += 1;
          const logEntry = {
            index: i + 1,
            email: recipient.email,
            nama: recipient.nama || '',
            perusahaan: recipient.perusahaan || '',
            status: 'failed',
            message: `[via ${senderLabel}] ${err.message || 'Gagal mengirim email'}`,
            timestamp: new Date().toISOString()
          };
          this._pushLog(logEntry);
          db.appendJobLog(this.currentJob.id, logEntry).catch(() => {});
        }
        db.updateJobRecord(this.currentJob).catch(() => {});

        // Wait before next email (skip delay after last email or if cancelled)
        if (i < recipients.length - 1 && !this.cancelRequested) {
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

      if (this.currentJob.status === 'running') {
        this.currentJob.status = 'completed';
      }
    } catch (fatalErr) {
      this.currentJob.status = 'error';
      this.currentJob.logs.push({
        index: 0,
        email: '-',
        status: 'failed',
        message: `Fatal error: ${fatalErr.message}`,
        timestamp: new Date().toISOString()
      });
    } finally {
      this.currentJob.finishedAt = new Date().toISOString();
      db.updateJobRecord(this.currentJob).catch(() => {});
      for (const item of transporters) {
        if (item.transporter && typeof item.transporter.close === 'function') {
          item.transporter.close();
        }
      }
      cleanupFiles(attachments);
    }
  }
}

module.exports = new MailerJobManager();
