const mysql = require('mysql2/promise');
const secretbox = require('./secretbox');

// Versi skema saat ini. Naikkan setiap kali DDL/migrasi di initSchema() berubah supaya
// cold start berikutnya bisa melewati seluruh blok DDL lewat fast-path (1 query saja).
const SCHEMA_VERSION = '1';

class TiDBStore {
  constructor() {
    this.pool = null;
    this.config = null;
    this.lastError = null;
    this.connectingPromise = null;
    this._secretsMigrated = false;
    this._settingCache = new Map();
    this._userCountCache = null;
    this._smtpProfileCache = new Map();
  }

  isConnected() {
    return Boolean(this.pool);
  }

  async ensureConnected() {
    if (this.pool) return true;
    if (!process.env.TIDB_HOST || !process.env.TIDB_USER) return false;
    if (this.connectingPromise) return this.connectingPromise;

    this.connectingPromise = (async () => {
      try {
        const host = process.env.TIDB_HOST.trim();
        const port = Number(process.env.TIDB_PORT || 4000) || 4000;
        const user = process.env.TIDB_USER.trim();
        const password = process.env.TIDB_PASSWORD || '';
        const database = (process.env.TIDB_DATABASE || 'email_aja').trim() || 'email_aja';
        const useSsl = process.env.TIDB_SSL !== 'false';
        const sslOption = useSsl ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined;

        const pool = mysql.createPool({
          host,
          port,
          user,
          password,
          database,
          ssl: sslOption,
          waitForConnections: true,
          connectionLimit: 5,
          connectTimeout: 15000,
          enableKeepAlive: true,
          keepAliveInitialDelay: 10000
        });

        // Fast check: verify DB & activity_logs table exist; fall back to full bootstrap/migration if missing
        try {
          await pool.query('SELECT 1 FROM activity_logs LIMIT 1');
          this.pool = pool;
          this.config = { host, port, user, database, ssl: useSsl };
          this.lastError = null;
          // Transparently encrypt legacy plaintext SMTP secrets on cold start (best effort)
          this.migrateSmtpSecrets().catch(() => { });
          return true;
        } catch {
          await pool.end().catch(() => { });
          return await this.connect();
        }
      } catch (err) {
        this.lastError = err.message || 'Gagal terhubung ke TiDB.';
        return false;
      } finally {
        this.connectingPromise = null;
      }
    })();

    return this.connectingPromise;
  }

  getStatus() {
    return {
      connected: this.isConnected(),
      host: this.config?.host || process.env.TIDB_HOST || '',
      port: this.config?.port || Number(process.env.TIDB_PORT) || 4000,
      user: this.config?.user || process.env.TIDB_USER || '',
      database: this.config?.database || process.env.TIDB_DATABASE || 'email_aja',
      ssl: this.config ? Boolean(this.config.ssl) : process.env.TIDB_SSL !== 'false',
      lastError: this.lastError
    };
  }

  /**
   * Connects to TiDB (from explicit config or environment variables) and ensures tables exist.
   */
  async connect(overrideConfig = null) {
    const host = (overrideConfig?.host ?? process.env.TIDB_HOST ?? '').trim();
    const port = Number(overrideConfig?.port ?? process.env.TIDB_PORT ?? 4000) || 4000;
    const user = (overrideConfig?.user ?? process.env.TIDB_USER ?? '').trim();
    const password = overrideConfig?.password ?? process.env.TIDB_PASSWORD ?? '';
    const database = (overrideConfig?.database ?? process.env.TIDB_DATABASE ?? 'email_aja').trim() || 'email_aja';
    const useSsl = overrideConfig?.ssl !== undefined
      ? Boolean(overrideConfig.ssl)
      : process.env.TIDB_SSL !== 'false';

    if (!host || !user) {
      this.lastError = 'TIDB_HOST dan TIDB_USER belum diisi.';
      return false;
    }

    const sslOption = useSsl ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined;

    try {
      // Create database if it does not exist yet
      const bootstrapConn = await mysql.createConnection({
        host,
        port,
        user,
        password,
        ssl: sslOption,
        connectTimeout: 15000
      });
      await bootstrapConn.query(`CREATE DATABASE IF NOT EXISTS \`${database.replace(/`/g, '')}\``);
      await bootstrapConn.end();

      if (this.pool) {
        await this.pool.end().catch(() => { });
      }

      this.pool = mysql.createPool({
        host,
        port,
        user,
        password,
        database,
        ssl: sslOption,
        waitForConnections: true,
        connectionLimit: 5,
        connectTimeout: 15000,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10000
      });

      this.config = { host, port, user, database, ssl: useSsl };
      await this.initSchema();
      await this.migrateSmtpSecrets().catch(() => { });
      this.lastError = null;
      return true;
    } catch (err) {
      this.pool = null;
      this.lastError = err.message || 'Gagal terhubung ke TiDB.';
      throw err;
    }
  }

  async initSchema() {
    if (!this.pool) return;

    // Fast-path: lewati seluruh DDL jika versi skema tersimpan sudah sama (hemat ~20 query per cold start)
    try {
      const [rows] = await this.pool.query("SELECT setting_value FROM app_settings WHERE setting_key = 'schema_version' LIMIT 1");
      if (rows[0] && rows[0].setting_value === SCHEMA_VERSION) return;
    } catch (_) {
      // Tabel app_settings belum ada (instalasi baru) -> lanjut init penuh
    }

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        name VARCHAR(255) DEFAULT '',
        role VARCHAR(32) NOT NULL DEFAULT 'user',
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        password_hash VARCHAR(255) DEFAULT NULL,
        google_id VARCHAR(128) DEFAULT NULL,
        google_email VARCHAR(255) DEFAULT '',
        avatar_url VARCHAR(500) DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_user_email (email),
        UNIQUE KEY uq_user_google_id (google_id)
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        setting_key VARCHAR(64) PRIMARY KEY,
        setting_value VARCHAR(500) NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS activity_logs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id BIGINT NOT NULL DEFAULT 0,
        user_email VARCHAR(255) DEFAULT '',
        action VARCHAR(80) NOT NULL,
        details TEXT,
        ip_address VARCHAR(100) DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_activity_created (created_at)
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS recipients (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id BIGINT NOT NULL DEFAULT 0,
        email VARCHAR(255) NOT NULL,
        nama VARCHAR(255) DEFAULT '',
        perusahaan VARCHAR(255) DEFAULT '',
        posisi VARCHAR(255) DEFAULT '',
        extra_json TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_user_recipient_email (user_id, email)
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS templates (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id BIGINT NOT NULL DEFAULT 0,
        name VARCHAR(150) NOT NULL,
        subject VARCHAR(500) NOT NULL,
        body MEDIUMTEXT NOT NULL,
        is_html TINYINT(1) DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS smtp_profiles (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id BIGINT NOT NULL DEFAULT 0,
        name VARCHAR(150) NOT NULL,
        preset_id VARCHAR(50) DEFAULT 'custom',
        host VARCHAR(255) NOT NULL,
        port INT NOT NULL DEFAULT 587,
        secure TINYINT(1) DEFAULT 0,
        smtp_user VARCHAR(255) NOT NULL,
        smtp_pass VARCHAR(500) NOT NULL,
        from_name VARCHAR(255) DEFAULT '',
        from_email VARCHAR(255) DEFAULT '',
        reply_to VARCHAR(255) DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS jobs (
        id VARCHAR(64) PRIMARY KEY,
        user_id BIGINT NOT NULL DEFAULT 0,
        status VARCHAR(32) NOT NULL,
        dry_run TINYINT(1) DEFAULT 0,
        subject VARCHAR(500) DEFAULT '',
        total INT DEFAULT 0,
        sent INT DEFAULT 0,
        failed INT DEFAULT 0,
        started_at DATETIME NULL,
        finished_at DATETIME NULL
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS job_logs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        job_id VARCHAR(64) NOT NULL,
        recipient_index INT NOT NULL,
        email VARCHAR(255) NOT NULL,
        nama VARCHAR(255) DEFAULT '',
        perusahaan VARCHAR(255) DEFAULT '',
        status VARCHAR(32) NOT NULL,
        message TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_job_logs_job_id (job_id)
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS sso_consumed_nonces (
        jti CHAR(36) PRIMARY KEY,
        consumed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS campaigns (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        subject VARCHAR(255) NOT NULL DEFAULT '',
        body_text MEDIUMTEXT,
        body_html MEDIUMTEXT,
        smtp_pool_json MEDIUMTEXT,
        delay_ms INT NOT NULL DEFAULT 1500,
        status ENUM('draft','running','paused','cancelled','completed') NOT NULL DEFAULT 'draft',
        total_count INT NOT NULL DEFAULT 0,
        sent_count INT NOT NULL DEFAULT 0,
        failed_count INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_camp_user (user_id, status)
      )
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS campaign_recipients (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        campaign_id BIGINT UNSIGNED NOT NULL,
        email VARCHAR(191) NOT NULL,
        name VARCHAR(191) NULL,
        company VARCHAR(191) NULL,
        status ENUM('pending','processing','sent','failed') NOT NULL DEFAULT 'pending',
        attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        last_error VARCHAR(500) NULL,
        locked_at TIMESTAMP NULL,
        sent_at TIMESTAMP NULL,
        INDEX idx_cr_claim (campaign_id, status, id)
      )
    `);


    // Safe additive migrations for existing deployments
    await this.pool.query("ALTER TABLE users ADD COLUMN role VARCHAR(32) NOT NULL DEFAULT 'user'").catch(() => { });
    await this.pool.query('ALTER TABLE users ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1').catch(() => { });
    for (const tbl of ['recipients', 'templates', 'smtp_profiles', 'jobs']) {
      await this.pool.query(`ALTER TABLE ${tbl} ADD COLUMN user_id BIGINT NOT NULL DEFAULT 0`).catch(() => { });
    }
    await this.pool.query('ALTER TABLE recipients DROP INDEX uq_recipient_email').catch(() => { });
    await this.pool.query('ALTER TABLE recipients ADD UNIQUE KEY uq_user_recipient_email (user_id, email)').catch(() => { });
    await this.pool.query('ALTER TABLE recipients ADD INDEX idx_recipients_user (user_id)').catch(() => { });
    await this.pool.query('ALTER TABLE templates ADD INDEX idx_templates_user (user_id)').catch(() => { });
    await this.pool.query('ALTER TABLE smtp_profiles ADD INDEX idx_smtp_user (user_id)').catch(() => { });
    await this.pool.query('ALTER TABLE jobs ADD INDEX idx_jobs_user_started (user_id, started_at)').catch(() => { });
    await this.pool.query('ALTER TABLE job_logs ADD INDEX idx_job_logs_job_email (job_id, email)').catch(() => { });

    // Default registration_enabled setting if not yet stored
    await this.pool.query(
      `INSERT IGNORE INTO app_settings (setting_key, setting_value) VALUES ('registration_enabled', '1')`
    );

    // Ensure ADMIN_EMAIL or earliest user has admin role if no admin exists yet
    const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    if (adminEmail) {
      await this.pool.query("UPDATE users SET role = 'admin' WHERE LOWER(email) = ?", [adminEmail]).catch(() => { });
    }
    const [admins] = await this.pool.query("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    if (!admins.length) {
      await this.pool.query("UPDATE users SET role = 'admin' ORDER BY id ASC LIMIT 1").catch(() => { });
    }

    // Tandai skema sudah terpasang agar cold start berikutnya cukup 1 query (lihat fast-path di atas)
    await this.pool.query(
      `INSERT INTO app_settings (setting_key, setting_value) VALUES ('schema_version', ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      [SCHEMA_VERSION]
    ).catch(() => { });
  }

  _requirePool() {
    if (!this.pool) {
      throw new Error('TiDB belum terhubung. Silakan hubungkan TiDB terlebih dahulu.');
    }
    return this.pool;
  }

  // --- Users & Google Linking ---
  async findUserByEmail(email) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      'SELECT id, email, name, role, is_active, password_hash, google_id, google_email, avatar_url, created_at FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
      [String(email || '').trim()]
    );
    return rows[0] || null;
  }

  async findUserByGoogleId(googleId) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      'SELECT id, email, name, role, is_active, password_hash, google_id, google_email, avatar_url, created_at FROM users WHERE google_id = ? LIMIT 1',
      [String(googleId || '').trim()]
    );
    return rows[0] || null;
  }

  async findUserById(id) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      'SELECT id, email, name, role, is_active, google_id, google_email, avatar_url, created_at FROM users WHERE id = ? LIMIT 1',
      [id]
    );
    return rows[0] || null;
  }

  async createUser({ email, name = '', passwordHash = null, googleId = null, googleEmail = '', avatarUrl = '' }) {
    const pool = this._requirePool();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const [countRows] = await pool.query('SELECT COUNT(*) AS cnt FROM users');
    const isFirstUser = Number(countRows[0]?.cnt || 0) === 0;
    const role = isFirstUser || (adminEmail && cleanEmail === adminEmail) ? 'admin' : 'user';

    const [result] = await pool.query(
      `INSERT INTO users (email, name, role, is_active, password_hash, google_id, google_email, avatar_url)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?)`,
      [cleanEmail, name, role, passwordHash, googleId, googleEmail, avatarUrl]
    );
    this._userCountCache = null;
    return await this.findUserById(result.insertId);
  }

  async linkGoogleToUser(userId, { googleId, googleEmail, avatarUrl = '' }) {
    const pool = this._requirePool();
    await pool.query(
      `UPDATE users SET google_id = ?, google_email = ?, avatar_url = IF(? <> '', ?, avatar_url) WHERE id = ?`,
      [googleId, googleEmail, avatarUrl, avatarUrl, userId]
    );
    return await this.findUserById(userId);
  }

  async unlinkGoogleFromUser(userId) {
    const pool = this._requirePool();
    const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ? LIMIT 1', [userId]);
    if (!rows[0] || !rows[0].password_hash) {
      throw new Error('Tidak bisa melepas tautan Google karena akun ini belum punya password.');
    }
    await pool.query("UPDATE users SET google_id = NULL, google_email = '' WHERE id = ?", [userId]);
    return await this.findUserById(userId);
  }

  // --- Recipients ---
  async listRecipients(userId = 0) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      'SELECT id, email, nama, perusahaan, posisi, extra_json, created_at FROM recipients WHERE user_id = ? ORDER BY id DESC LIMIT 1000',
      [userId]
    );
    return rows.map((r) => {
      let extra = {};
      try {
        if (r.extra_json) extra = JSON.parse(r.extra_json);
      } catch (_) { }
      return {
        ...extra,
        id: r.id,
        email: r.email,
        nama: r.nama || '',
        perusahaan: r.perusahaan || '',
        posisi: r.posisi || '',
        created_at: r.created_at
      };
    });
  }

  async upsertRecipients(recipients = [], userId = 0) {
    const pool = this._requirePool();
    const valid = recipients.filter((r) => r && r.email);
    if (!valid.length) return 0;

    const chunkSize = 50;
    let count = 0;
    for (let i = 0; i < valid.length; i += chunkSize) {
      const chunk = valid.slice(i, i + chunkSize);
      const values = [];
      const placeholders = [];
      for (const r of chunk) {
        const { email, nama = '', perusahaan = '', posisi = '', id, created_at, ...rest } = r;
        const extraJson = Object.keys(rest).length ? JSON.stringify(rest) : null;
        placeholders.push('(?, ?, ?, ?, ?, ?)');
        values.push(userId, email, nama, perusahaan, posisi, extraJson);
      }
      await pool.query(
        `INSERT INTO recipients (user_id, email, nama, perusahaan, posisi, extra_json)
         VALUES ${placeholders.join(', ')}
         ON DUPLICATE KEY UPDATE nama = VALUES(nama), perusahaan = VALUES(perusahaan), posisi = VALUES(posisi), extra_json = VALUES(extra_json)`,
        values
      );
      count += chunk.length;
    }
    return count;
  }

  async deleteRecipient(id, userId = 0) {
    const pool = this._requirePool();
    await pool.query('DELETE FROM recipients WHERE id = ? AND user_id = ?', [id, userId]);
  }

  async clearRecipients(userId = 0) {
    const pool = this._requirePool();
    await pool.query('DELETE FROM recipients WHERE user_id = ?', [userId]);
  }

  // --- Templates ---
  async listTemplates(userId = 0) {
    const pool = this._requirePool();
    const [rows] = await pool.query('SELECT id, name, subject, body, is_html, created_at, updated_at FROM templates WHERE user_id = ? ORDER BY id DESC', [userId]);
    return rows;
  }

  async saveTemplate({ name, subject, body, is_html = false }, userId = 0) {
    const pool = this._requirePool();
    const [result] = await pool.query(
      'INSERT INTO templates (user_id, name, subject, body, is_html) VALUES (?, ?, ?, ?, ?)',
      [userId, name, subject, body, is_html ? 1 : 0]
    );
    return result.insertId;
  }

  async deleteTemplate(id, userId = 0) {
    const pool = this._requirePool();
    await pool.query('DELETE FROM templates WHERE id = ? AND user_id = ?', [id, userId]);
  }

  // --- SMTP Profiles ---
  async listSmtpProfiles(userId = 0) {
    const pool = this._requirePool();
    const [rows] = await pool.query('SELECT id, name, preset_id, host, port, secure, smtp_user, from_name, from_email, reply_to, created_at FROM smtp_profiles WHERE user_id = ? ORDER BY id DESC', [userId]);
    return rows.map((r) => ({ ...r, has_pass: true }));
  }

  _invalidateSmtpCache(userId = 0) {
    const prefix = `${userId}:`;
    for (const key of this._smtpProfileCache.keys()) {
      if (key.startsWith(prefix)) {
        this._smtpProfileCache.delete(key);
      }
    }
  }

  async getSmtpProfileById(id, userId = 0) {
    const pool = this._requirePool();
    const cacheKey = `${userId}:${id}`;
    const cached = this._smtpProfileCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value ? { ...cached.value } : null;
    }

    const [rows] = await pool.query('SELECT id, name, preset_id, host, port, secure, smtp_user, smtp_pass, from_name, from_email, reply_to FROM smtp_profiles WHERE id = ? AND user_id = ? LIMIT 1', [id, userId]);
    const row = rows[0] || null;
    if (!row) {
      this._smtpProfileCache.set(cacheKey, { value: null, expiresAt: Date.now() + 60000 });
      return null;
    }

    // Transparently upgrade legacy plaintext rows to AES-256-GCM on first read
    if (row.smtp_pass && !secretbox.isEncrypted(row.smtp_pass)) {
      const encrypted = secretbox.encryptSecret(row.smtp_pass);
      pool.query('UPDATE smtp_profiles SET smtp_pass = ? WHERE id = ?', [encrypted, row.id]).catch(() => { });
    }
    row.smtp_pass = secretbox.decryptSecret(row.smtp_pass);
    this._smtpProfileCache.set(cacheKey, { value: { ...row }, expiresAt: Date.now() + 60000 });
    return row;
  }

  /**
   * Batch-encrypts legacy plaintext SMTP passwords stored before envelope encryption was added.
   */
  async migrateSmtpSecrets() {
    if (this._secretsMigrated || !this.pool) return { migrated: 0 };
    const [rows] = await this.pool.query(
      "SELECT id, smtp_pass FROM smtp_profiles WHERE smtp_pass IS NOT NULL AND smtp_pass <> '' AND smtp_pass NOT LIKE ?",
      [`${secretbox.PREFIX}%`]
    );
    let migrated = 0;
    for (const row of rows) {
      const encrypted = secretbox.encryptSecret(row.smtp_pass);
      await this.pool.query('UPDATE smtp_profiles SET smtp_pass = ? WHERE id = ?', [encrypted, row.id]);
      migrated += 1;
    }
    this._secretsMigrated = true;
    return { migrated };
  }

  async saveSmtpProfile(profile, userId = 0) {
    const pool = this._requirePool();
    const [result] = await pool.query(
      `INSERT INTO smtp_profiles (user_id, name, preset_id, host, port, secure, smtp_user, smtp_pass, from_name, from_email, reply_to)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userId,
        profile.name,
        profile.preset_id || 'custom',
        profile.host,
        Number(profile.port) || 587,
        profile.secure ? 1 : 0,
        profile.smtp_user,
        secretbox.encryptSecret(profile.smtp_pass),
        profile.from_name || '',
        profile.from_email || '',
        profile.reply_to || ''
      ]
    );
    this._invalidateSmtpCache(userId);
    return result.insertId;
  }

  async deleteSmtpProfile(id, userId = 0) {
    const pool = this._requirePool();
    await pool.query('DELETE FROM smtp_profiles WHERE id = ? AND user_id = ?', [id, userId]);
    this._smtpProfileCache.delete(`${userId}:${id}`);
  }

  // --- Jobs & Logs ---
  async createJobRecord(job) {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT INTO jobs (id, user_id, status, dry_run, subject, total, sent, failed, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, NOW())`,
      [job.id, job.userId || 0, job.status, job.dryRun ? 1 : 0, job.subject || '', job.total || 0]
    );
  }

  /**
   * Idempotent job creation (used by serverless send-one so retries never fail on duplicate primary key).
   */
  async ensureJobRecord(job) {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT INTO jobs (id, user_id, status, dry_run, subject, total, sent, failed, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE total = GREATEST(total, VALUES(total)), status = IF(status = 'completed', status, VALUES(status))`,
      [job.id, job.userId || 0, job.status || 'running', job.dryRun ? 1 : 0, job.subject || '', job.total || 0, job.sent || 0, job.failed || 0]
    );
  }

  async hasJobLog(jobId, email) {
    if (!this.pool || !jobId || !email) return false;
    // Email selalu disimpan lowercase (lihat appendJobLog) supaya index
    // idx_job_logs_job_email (job_id, email) terpakai tanpa fungsi LOWER() pada kolom.
    const [rows] = await this.pool.query(
      "SELECT 1 FROM job_logs WHERE job_id = ? AND email = ? AND status = 'sent' LIMIT 1",
      [String(jobId), String(email).trim().toLowerCase()]
    );
    return rows.length > 0;
  }

  async countUsers() {
    if (!this.pool) return 0;
    if (this._userCountCache && this._userCountCache.expiresAt > Date.now()) {
      return this._userCountCache.value;
    }
    const [rows] = await this.pool.query('SELECT COUNT(*) AS cnt FROM users');
    const count = Number(rows[0]?.cnt || 0);
    this._userCountCache = { value: count, expiresAt: Date.now() + 30000 };
    return count;
  }

  async updateJobRecord(job) {
    if (!this.pool) return;
    await this.pool.query(
      `UPDATE jobs SET status = ?, sent = ?, failed = ?, finished_at = IF(? IN ('completed','cancelled','error'), NOW(), finished_at) WHERE id = ?`,
      [job.status, job.sent, job.failed, job.status, job.id]
    );
  }

  async appendJobLog(jobId, log) {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT INTO job_logs (job_id, recipient_index, email, nama, perusahaan, status, message)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [jobId, log.index, String(log.email || '').trim().toLowerCase(), log.nama || '', log.perusahaan || '', log.status, log.message || '']
    );
  }

  async listJobs(userId = 0) {
    const pool = this._requirePool();
    const [rows] = await pool.query('SELECT id, status, dry_run, subject, total, sent, failed, started_at, finished_at FROM jobs WHERE user_id = ? ORDER BY started_at DESC LIMIT 50', [userId]);
    return rows;
  }

  async getJobLogs(jobId, userId = 0) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      `SELECT l.id, l.job_id, l.recipient_index, l.email, l.nama, l.perusahaan, l.status, l.message, l.created_at
       FROM job_logs l
       JOIN jobs j ON j.id = l.job_id
       WHERE l.job_id = ? AND j.user_id = ?
       ORDER BY l.id ASC`,
      [jobId, userId]
    );
    return rows;
  }

  async getPreviouslySentEmails(userId = 0) {
    if (!this.pool) return new Set();
    const [rows] = await this.pool.query(
      `SELECT DISTINCT LOWER(l.email) AS email
       FROM job_logs l
       JOIN jobs j ON j.id = l.job_id
       WHERE l.status = 'sent' AND j.dry_run = 0 AND j.user_id = ?`,
      [userId]
    );
    return new Set(rows.map((r) => r.email));
  }

  // --- App Settings, Audit Logs & Admin Monitoring ---
  async getSetting(key, defaultValue = '') {
    if (!this.pool) return defaultValue;
    const cached = this._settingCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.exists ? cached.value : defaultValue;
    }
    const [rows] = await this.pool.query('SELECT setting_value FROM app_settings WHERE setting_key = ? LIMIT 1', [key]);
    if (rows[0]) {
      this._settingCache.set(key, { exists: true, value: rows[0].setting_value, expiresAt: Date.now() + 30000 });
      return rows[0].setting_value;
    }
    this._settingCache.set(key, { exists: false, value: '', expiresAt: Date.now() + 30000 });
    return defaultValue;
  }

  async setSetting(key, value) {
    const pool = this._requirePool();
    const strVal = String(value);
    await pool.query(
      `INSERT INTO app_settings (setting_key, setting_value)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      [key, strVal]
    );
    this._settingCache.set(key, { exists: true, value: strVal, expiresAt: Date.now() + 30000 });
  }

  async isRegistrationEnabled() {
    if (!this.pool) return true;
    const val = await this.getSetting('registration_enabled', '1');
    return val !== '0' && val !== 'false';
  }

  async logActivity({ userId = 0, userEmail = '', action = '', details = '', ip = '' }) {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT INTO activity_logs (user_id, user_email, action, details, ip_address)
       VALUES (?, ?, ?, ?, ?)`,
      [userId || 0, String(userEmail || '').slice(0, 255), String(action || '').slice(0, 80), String(details || '').slice(0, 2000), String(ip || '').slice(0, 100)]
    );
  }

  async listAllUsers() {
    const pool = this._requirePool();
    const [rows] = await pool.query(`
      SELECT u.id, u.email, u.name, u.role, u.is_active, u.google_email, u.created_at,
             COUNT(DISTINCT j.id) AS total_jobs,
             COALESCE(SUM(j.sent), 0) AS total_sent
      FROM users u
      LEFT JOIN jobs j ON j.user_id = u.id
      GROUP BY u.id, u.email, u.name, u.role, u.is_active, u.google_email, u.created_at
      ORDER BY u.id ASC
    `);
    return rows;
  }

  async updateUserAdmin(userId, { role, is_active }) {
    const pool = this._requirePool();
    if (role !== undefined) {
      await pool.query('UPDATE users SET role = ? WHERE id = ?', [role === 'admin' ? 'admin' : 'user', userId]);
    }
    if (is_active !== undefined) {
      await pool.query('UPDATE users SET is_active = ? WHERE id = ?', [is_active ? 1 : 0, userId]);
    }
    return await this.findUserById(userId);
  }

  async listAllActivity(limit = 150) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      'SELECT id, user_id, user_email, action, details, ip_address, created_at FROM activity_logs ORDER BY id DESC LIMIT ?',
      [Number(limit) || 150]
    );
    return rows;
  }

  async listAllJobs(limit = 100) {
    const pool = this._requirePool();
    const [rows] = await pool.query(`
      SELECT j.id, j.user_id, COALESCE(u.email, '-') AS user_email, COALESCE(u.name, '') AS user_name,
             j.status, j.dry_run, j.subject, j.total, j.sent, j.failed, j.started_at, j.finished_at
      FROM jobs j
      LEFT JOIN users u ON u.id = j.user_id
      ORDER BY j.started_at DESC
      LIMIT ?
    `, [Number(limit) || 100]);
    return rows;
  }

  async getAdminJobLogs(jobId) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      'SELECT id, job_id, recipient_index, email, nama, perusahaan, status, message, created_at FROM job_logs WHERE job_id = ? ORDER BY id ASC',
      [jobId]
    );
    return rows;
  }


  async consumeSsoNonce(jti) {
    if (!this.pool) throw new Error('Database not connected');
    try {
      await this.pool.query('INSERT INTO sso_consumed_nonces (jti) VALUES (?)', [String(jti)]);
      return true;
    } catch (err) {
      if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) return false;
      throw err;
    }
  }

  async createCampaign({ userId, subject, bodyText, bodyHtml, smtpPoolJson, delayMs = 1500, recipients = [] }) {
    if (!this.pool) throw new Error('Database not connected');
    const [res] = await this.pool.query(
      `INSERT INTO campaigns (user_id, subject, body_text, body_html, smtp_pool_json, delay_ms, status, total_count)
       VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`,
      [userId, String(subject || '').slice(0, 255), String(bodyText || ''), String(bodyHtml || ''),
       JSON.stringify(smtpPoolJson || []), Math.max(0, Number(delayMs) || 1500), recipients.length]
    );
    const campaignId = res.insertId;
    if (recipients.length) {
      const vals = recipients.map((r) => [campaignId, String(r.email || '').trim(), r.name || null, r.company || null]);
      await this.pool.query('INSERT INTO campaign_recipients (campaign_id, email, name, company) VALUES ?', [vals]);
    }
    return this.getCampaign(campaignId, userId);
  }

  async getCampaign(campaignId, userId) {
    if (!this.pool) return null;
    const [rows] = await this.pool.query('SELECT * FROM campaigns WHERE id = ? AND user_id = ? LIMIT 1', [campaignId, userId]);
    return rows[0] || null;
  }

  async setCampaignStatus(campaignId, userId, status) {
    if (!this.pool) throw new Error('Database not connected');
    await this.pool.query('UPDATE campaigns SET status = ? WHERE id = ? AND user_id = ?', [status, campaignId, userId]);
  }

  async claimCampaignRecipients(campaignId, limit = 3) {
    if (!this.pool) throw new Error('Database not connected');
    const lim = Math.max(1, Math.min(3, Number(limit) || 3));
    const [rows] = await this.pool.query(
      "SELECT * FROM campaign_recipients WHERE campaign_id = ? AND status = 'pending' ORDER BY id ASC LIMIT ?",
      [campaignId, lim]
    );
    const claimed = [];
    for (const r of rows) {
      const [u] = await this.pool.query(
        "UPDATE campaign_recipients SET status = 'processing', attempts = attempts + 1, locked_at = NOW() WHERE id = ? AND status = 'pending'",
        [r.id]
      );
      if (u.affectedRows === 1) claimed.push(r);
    }
    return claimed;
  }

  async releaseCampaignRecipient(id) {
    await this.pool.query("UPDATE campaign_recipients SET status = 'pending', locked_at = NULL WHERE id = ? AND status = 'processing'", [id]);
  }

  async markCampaignRecipient(id, campaignId, status, errorMsg = null) {
    await this.pool.query(
      "UPDATE campaign_recipients SET status = ?, last_error = ?, sent_at = IF(?='sent', NOW(), sent_at), locked_at = NULL WHERE id = ?",
      [status, errorMsg ? String(errorMsg).slice(0, 500) : null, status, id]
    );
    if (status === 'sent') {
      await this.pool.query('UPDATE campaigns SET sent_count = sent_count + 1 WHERE id = ?', [campaignId]);
    } else if (status === 'failed') {
      await this.pool.query('UPDATE campaigns SET failed_count = failed_count + 1 WHERE id = ?', [campaignId]);
    }
  }

  async retryFailedRecipients(campaignId, userId) {
    const camp = await this.getCampaign(campaignId, userId);
    if (!camp) return 0;
    const [u] = await this.pool.query(
      "UPDATE campaign_recipients SET status = 'pending', last_error = NULL, locked_at = NULL WHERE campaign_id = ? AND status = 'failed'",
      [campaignId]
    );
    if (u.affectedRows > 0) {
      await this.pool.query("UPDATE campaigns SET status = 'running', failed_count = GREATEST(0, failed_count - ?) WHERE id = ?", [u.affectedRows, campaignId]);
    }
    return u.affectedRows;
  }

  async countRemainingRecipients(campaignId) {
    const [rows] = await this.pool.query(
      "SELECT COUNT(*) AS cnt FROM campaign_recipients WHERE campaign_id = ? AND status IN ('pending','processing')",
      [campaignId]
    );
    return Number(rows[0]?.cnt || 0);
  }



  async getCampaignRecipients(campaignId, limit = 150) {
    if (!this.pool) return [];
    const lim = Math.max(1, Math.min(500, Number(limit) || 150));
    const [rows] = await this.pool.query(
      "SELECT id, email, name, company, status, last_error, sent_at FROM campaign_recipients WHERE campaign_id = ? ORDER BY id ASC LIMIT ?",
      [campaignId, lim]
    );
    return rows;
  }

  async getActiveCampaign(userId) {
    if (!this.pool) return null;
    const [rows] = await this.pool.query(
      "SELECT * FROM campaigns WHERE user_id = ? AND status IN ('running','paused') ORDER BY id DESC LIMIT 1",
      [userId]
    );
    const camp = rows[0];
    if (!camp) return null;
    const remaining = await this.countRemainingRecipients(camp.id);
    const logs = await this.getCampaignRecipients(camp.id, 150);
    return { ...camp, remaining, logs };
  }

}

module.exports = new TiDBStore();
