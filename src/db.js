const mysql = require('mysql2/promise');

class TiDBStore {
  constructor() {
    this.pool = null;
    this.config = null;
    this.lastError = null;
    this.connectingPromise = null;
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
          connectTimeout: 15000
        });

        // Fast check: verify DB & users table exist; fall back to full bootstrap/migration if missing
        try {
          await pool.query('SELECT 1 FROM users LIMIT 1');
          this.pool = pool;
          this.config = { host, port, user, database, ssl: useSsl };
          this.lastError = null;
          return true;
        } catch {
          await pool.end().catch(() => {});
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
        await this.pool.end().catch(() => {});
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
        connectTimeout: 15000
      });

      this.config = { host, port, user, database, ssl: useSsl };
      await this.initSchema();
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

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        name VARCHAR(255) DEFAULT '',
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

    // Safe additive migrations for existing deployments
    for (const tbl of ['recipients', 'templates', 'smtp_profiles', 'jobs']) {
      await this.pool.query(`ALTER TABLE ${tbl} ADD COLUMN user_id BIGINT NOT NULL DEFAULT 0`).catch(() => {});
    }
    await this.pool.query('ALTER TABLE recipients DROP INDEX uq_recipient_email').catch(() => {});
    await this.pool.query('ALTER TABLE recipients ADD UNIQUE KEY uq_user_recipient_email (user_id, email)').catch(() => {});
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
      'SELECT id, email, name, password_hash, google_id, google_email, avatar_url, created_at FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
      [String(email || '').trim()]
    );
    return rows[0] || null;
  }

  async findUserByGoogleId(googleId) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      'SELECT id, email, name, password_hash, google_id, google_email, avatar_url, created_at FROM users WHERE google_id = ? LIMIT 1',
      [String(googleId || '').trim()]
    );
    return rows[0] || null;
  }

  async findUserById(id) {
    const pool = this._requirePool();
    const [rows] = await pool.query(
      'SELECT id, email, name, google_id, google_email, avatar_url, created_at FROM users WHERE id = ? LIMIT 1',
      [id]
    );
    return rows[0] || null;
  }

  async createUser({ email, name = '', passwordHash = null, googleId = null, googleEmail = '', avatarUrl = '' }) {
    const pool = this._requirePool();
    const [result] = await pool.query(
      `INSERT INTO users (email, name, password_hash, google_id, google_email, avatar_url)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [String(email || '').trim().toLowerCase(), name, passwordHash, googleId, googleEmail, avatarUrl]
    );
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
      } catch (_) {}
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

  async getSmtpProfileById(id, userId = 0) {
    const pool = this._requirePool();
    const [rows] = await pool.query('SELECT id, name, preset_id, host, port, secure, smtp_user, smtp_pass, from_name, from_email, reply_to FROM smtp_profiles WHERE id = ? AND user_id = ? LIMIT 1', [id, userId]);
    return rows[0] || null;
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
        profile.smtp_pass,
        profile.from_name || '',
        profile.from_email || '',
        profile.reply_to || ''
      ]
    );
    return result.insertId;
  }

  async deleteSmtpProfile(id, userId = 0) {
    const pool = this._requirePool();
    await pool.query('DELETE FROM smtp_profiles WHERE id = ? AND user_id = ?', [id, userId]);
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
      [jobId, log.index, log.email, log.nama || '', log.perusahaan || '', log.status, log.message || '']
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
}

module.exports = new TiDBStore();
