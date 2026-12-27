require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const multer = require('multer');
const { parse } = require('csv-parse/sync');

const { SMTP_PRESETS, verifySmtp, createTransporter } = require('./src/smtp');
const { renderTemplate, textToSimpleHtml, inferNameFromEmail, inferCompanyFromEmail } = require('./src/template');
const mailerJob = require('./src/mailerJob');
const db = require('./src/db');
const auth = require('./src/auth');
const { findInternshipTargets, findUniversalTargets } = require('./src/finder');
const { planUniversalCampaign, enrichTargetsWithAi } = require('./src/ai');
const secretbox = require('./src/secretbox');
const { emitAuthAudit } = require('./src/roisAudit');
const { verifySsoToken } = require('./src/ssoHandoff');

const app = express();
const PORT = process.env.PORT || 3000;

const IS_VERCEL = Boolean(process.env.VERCEL);

// Aset statis (app.js/styles.css) di index.html dimuat dengan query ?v=<versi>,
// jadi aman di-cache lama (immutable) di produksi. Di lokal tetap no-cache agar
// perubahan file langsung terlihat tanpa hard refresh.
const IS_PROD = IS_VERCEL || process.env.NODE_ENV === 'production';
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

// Vercel serverless functions enforce a ~4.5 MB request body limit, so keep a safe margin there.
const MAX_FILE_BYTES = IS_VERCEL ? Math.floor(3.5 * 1024 * 1024) : 15 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = IS_VERCEL ? 4 * 1024 * 1024 : 100 * 1024 * 1024;
const AUTO_CLOSE_REGISTRATION = process.env.AUTO_CLOSE_REGISTRATION !== 'false';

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
      } catch { }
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
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // CSP ketat: script hanya same-origin (tanpa inline handler), style boleh inline (banyak atribut style di HTML)
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https://*.googleusercontent.com",
      "connect-src 'self'",
      "worker-src 'self'",
      "manifest-src 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'"
    ].join('; ')
  );
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_BYTES,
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
      fs.unlink(f.path, () => { });
    }
  }
}

/**
 * Multer wrapper that enforces per-file & total attachment limits and always returns JSON errors.
 */
function attachmentUpload(req, res, next) {
  upload.array('attachments', 10)(req, res, (err) => {
    if (!err) {
      const files = req.files || [];
      const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
      if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        cleanupUploadedFiles(files);
        return res.status(413).json({
          ok: false,
          error: `Total ukuran lampiran ${(totalBytes / 1024 / 1024).toFixed(2)} MB melebihi batas ${(MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024).toFixed(1)} MB${IS_VERCEL ? ' (batas payload Vercel 4.5 MB)' : ''}. Kompres PDF atau ganti lampiran dengan tautan di isi email.`
        });
      }
      return next();
    }

    cleanupUploadedFiles(req.files || []);
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          ok: false,
          error: `Ukuran satu file melebihi batas ${(MAX_FILE_BYTES / 1024 / 1024).toFixed(1)} MB${IS_VERCEL ? ' (batas payload Vercel)' : ''}.`
        });
      }
      return res.status(400).json({ ok: false, error: `Upload lampiran gagal: ${err.message}` });
    }
    return res.status(400).json({ ok: false, error: err?.message || 'Upload lampiran gagal.' });
  });
}

const COMPRESSIBLE_CONTENT_RE = /^(text\/|application\/(json|javascript|manifest\+json|xml|xhtml\+xml)|image\/svg\+xml)/i;

function gzipMiddleware(req, res, next) {
  if (req.method === 'HEAD' || req.headers.range) return next();
  const acceptEncoding = String(req.headers['accept-encoding'] || '').toLowerCase();
  const useBrotli = acceptEncoding.includes('br');
  if (!useBrotli && !acceptEncoding.includes('gzip')) return next();

  const origWrite = res.write;
  const origEnd = res.end;
  const origWriteHead = res.writeHead;
  let stream = null;
  let decided = false;
  let ending = false;
  let backpressured = false;

  function initCompression() {
    if (decided) return;
    decided = true;
    const status = res.statusCode;
    const encoding = res.getHeader('Content-Encoding');
    const type = String(res.getHeader('Content-Type') || '');
    const rawLen = res.getHeader('Content-Length');
    const knownLen = rawLen !== undefined ? Number(rawLen) : NaN;

    if (
      status === 204 ||
      status === 304 ||
      encoding ||
      !COMPRESSIBLE_CONTENT_RE.test(type) ||
      (Number.isFinite(knownLen) && knownLen < 1024)
    ) {
      return;
    }

    res.removeHeader('Content-Length');
    res.setHeader('Content-Encoding', useBrotli ? 'br' : 'gzip');
    res.vary('Accept-Encoding');

    stream = useBrotli
      ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
      : zlib.createGzip();
    stream.on('data', (chunk) => {
      if (!origWrite.call(res, chunk)) {
        backpressured = true;
        stream.pause();
      }
    });
    stream.on('drain', () => {
      if (!ending && !backpressured) {
        res.emit('drain');
      }
    });
    stream.on('end', () => {
      origEnd.call(res);
    });
    stream.on('error', () => {
      if (!res.writableEnded) origEnd.call(res);
    });
    res.on('drain', () => {
      if (stream && backpressured) {
        backpressured = false;
        stream.resume();
      }
    });
    res.on('close', () => {
      if (stream && !stream.destroyed) stream.destroy();
    });
  }

  res.writeHead = function writeHeadWrapper(...args) {
    if (typeof args[0] === 'number') res.statusCode = args[0];
    const statusMessage = typeof args[1] === 'string' ? args[1] : undefined;
    const maybeHeaders = typeof args[1] === 'object' && args[1] !== null
      ? args[1]
      : (typeof args[2] === 'object' && args[2] !== null ? args[2] : null);
    if (maybeHeaders) {
      for (const [k, v] of Object.entries(maybeHeaders)) {
        res.setHeader(k, v);
      }
    }
    initCompression();
    return statusMessage !== undefined
      ? origWriteHead.call(res, res.statusCode, statusMessage)
      : origWriteHead.call(res, res.statusCode);
  };

  res.write = function writeWrapper(chunk, encoding, cb) {
    initCompression();
    if (!stream) return origWrite.call(res, chunk, encoding, cb);
    return stream.write(chunk, encoding, cb);
  };

  res.end = function endWrapper(chunk, encoding, cb) {
    if (typeof chunk === 'function') {
      cb = chunk;
      chunk = undefined;
      encoding = undefined;
    } else if (typeof encoding === 'function') {
      cb = encoding;
      encoding = undefined;
    }
    if (!decided && chunk !== undefined) {
      const byteLen = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk), encoding);
      if (byteLen < 1024) {
        decided = true;
        return origEnd.call(res, chunk, encoding, cb);
      }
    }
    initCompression();
    if (!stream) return origEnd.call(res, chunk, encoding, cb);
    ending = true;
    if (cb) res.once('finish', cb);
    if (chunk !== undefined) {
      stream.end(chunk, encoding);
    } else {
      stream.end();
    }
    return res;
  };

  next();
}

app.use(gzipMiddleware);
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    const base = path.basename(filePath);
    if (base === 'sw.js') {
      res.setHeader('Cache-Control', 'no-store');
    } else if (base === 'index.html') {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (base === 'app.js' || base === 'styles.css') {
      // index.html memuat file ini dengan ?v=<versi>; naikkan versi setiap isi file berubah.
      res.setHeader('Cache-Control', IS_PROD ? IMMUTABLE_CACHE_CONTROL : 'no-cache');
    } else if (base === 'icon.svg' || base === 'manifest.json' || base.startsWith('icon-')) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    }
  }
}));

// Cache lookup user per sesi (TTL singkat) supaya polling /api/job-status tiap 1 detik
// tidak memicu findUserById ke TiDB pada setiap request. Invalidasi manual dipanggil
// setelah update user (admin update, link/unlink Google).
const USER_CACHE_TTL_MS = 30 * 1000;
const userCache = new Map();

async function findUserCached(uid) {
  const id = Number(uid);
  if (!id) return null;
  const hit = userCache.get(id);
  if (hit && hit.expiresAt > Date.now()) return hit.user;
  let user;
  try {
    user = await db.findUserById(id);
  } catch (_) {
    return null; // error DB sesaat: jangan di-cache
  }
  if (userCache.size >= 500) {
    const now = Date.now();
    for (const [key, entry] of userCache) {
      if (entry.expiresAt <= now) userCache.delete(key);
    }
    if (userCache.size >= 1000) userCache.clear();
  }
  userCache.set(id, { user, expiresAt: Date.now() + USER_CACHE_TTL_MS });
  return user;
}

function invalidateUserCache(uid) {
  const id = Number(uid);
  if (id) userCache.delete(id);
}

app.use('/api', async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const requiredPin = (process.env.APP_PIN || '').trim();
  const publicPinPaths = ['/health', '/auth/check', '/auth/status', '/auth/google', '/auth/google/callback'];
  if (requiredPin && !publicPinPaths.includes(req.path)) {
    const provided = String(req.headers['x-app-pin'] || req.query.pin || '').trim();
    if (provided !== requiredPin) {
      return res.status(401).json({ ok: false, requiresPin: true, error: 'PIN akses salah atau belum dimasukkan.' });
    }
  }
  if (req.path !== '/db/connect' && req.path !== '/auth/check') {
    await db.ensureConnected().catch(() => { });
  }

  // Attach authenticated user from signed session cookie if DB is connected
  req.user = null;
  if (db.isConnected()) {
    const session = auth.getSessionFromRequest(req);
    if (session && session.uid) {
      const u = await findUserCached(session.uid);
      if (u && u.is_active === 0) {
        auth.clearSessionCookie(req, res);
      } else if (u) {
        req.user = u;
      }
    }
  }

  // Protect application API endpoints when TiDB is connected
  const openPaths = [
    '/health',
    '/presets',
    '/auth/status',
    '/auth/check',
    '/auth/login',
    '/auth/register',
    '/auth/logout',
    '/auth/google',
    '/auth/google/callback',
    '/db/status',
    '/db/connect'
  ];
  if (db.isConnected() && !openPaths.includes(req.path) && !req.user) {
    return res.status(401).json({ ok: false, requiresAuth: true, error: 'Silakan login atau daftar terlebih dahulu.' });
  }
  next();
});

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket?.remoteAddress || '';
}

// Lightweight in-memory brute-force guard for login/register (per IP + email)
const authAttempts = new Map();
function authRateLimited(key, max = 15, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(key, { count: 1, resetAt: now + windowMs });
    if (authAttempts.size > 2000) {
      for (const [k, v] of authAttempts) {
        if (now > v.resetAt) authAttempts.delete(k);
      }
    }
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}

function resetAuthRateLimit(key) {
  authAttempts.delete(key);
}

function audit(req, action, details = '') {
  db.logActivity({
    userId: req.user?.id || 0,
    userEmail: req.user?.email || '',
    action,
    details,
    ip: getClientIp(req)
  }).catch(() => { });
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Khusus Admin.' });
  }
  next();
}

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

app.get('/api/auth/status', async (req, res) => {
  const [registrationEnabled, userCount] = await Promise.all([
    db.isRegistrationEnabled().catch(() => true),
    db.isConnected() ? db.countUsers().catch(() => null) : Promise.resolve(null)
  ]);
  res.json({
    ok: true,
    requiresPin: Boolean((process.env.APP_PIN || '').trim()),
    isVercel: IS_VERCEL,
    dbConnected: db.isConnected(),
    registrationEnabled,
    needsBootstrapAdmin: db.isConnected() && userCount === 0,
    userCount,
    autoCloseRegistration: AUTO_CLOSE_REGISTRATION,
    smtpEncryption: secretbox.isUsingExplicitKey() ? 'SESSION_SECRET' : 'derived-fallback',
    attachmentLimits: {
      maxFileBytes: MAX_FILE_BYTES,
      maxTotalBytes: MAX_TOTAL_ATTACHMENT_BYTES
    },
    version: process.env.VERCEL_GIT_COMMIT_SHA || 'dev',
    googleEnabled: auth.isGoogleConfigured(),
    googleCallbackUrl: `${auth.getBaseUrl(req)}/api/auth/google/callback`,
    hasServerDeepSeek: Boolean((process.env.DEEPSEEK_API_KEY || '').trim()),
    hasServerGemini: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    user: req.user || null
  });
});

app.post('/api/auth/register', async (req, res) => {
  try {
    if (!db.isConnected()) {
      return res.status(400).json({ ok: false, error: 'Database TiDB belum terhubung.' });
    }
    const allowed = await db.isRegistrationEnabled();
    if (!allowed) {
      return res.status(403).json({ ok: false, error: 'Pendaftaran akun baru sedang ditutup oleh Admin.' });
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    const name = String(req.body?.name || '').trim();
    const password = String(req.body?.password || '');

    const registerLimitKey = `register:${getClientIp(req)}:${email}`;
    if (authRateLimited(registerLimitKey, 10)) {
      return res.status(429).json({ ok: false, error: 'Terlalu banyak percobaan pendaftaran. Coba lagi beberapa menit lagi.' });
    }
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ ok: false, error: 'Format email tidak valid.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ ok: false, error: 'Password minimal 6 karakter.' });
    }

    const existing = await db.findUserByEmail(email);
    if (existing) {
      return res.status(400).json({ ok: false, error: 'Email sudah terdaftar. Silakan login.' });
    }

    const passwordHash = await auth.hashPassword(password);
    const user = await db.createUser({
      email,
      name: name || email.split('@')[0],
      passwordHash
    });
    auth.setSessionCookie(req, res, user);
    req.user = user;
    resetAuthRateLimit(registerLimitKey);
    audit(req, 'register', `User baru terdaftar (${user.role})`);

    // Security hardening: the first account is the bootstrap Admin — close public registration automatically
    let autoClosedRegistration = false;
    if (user.role === 'admin' && AUTO_CLOSE_REGISTRATION) {
      const userCount = await db.countUsers().catch(() => 0);
      if (userCount <= 1) {
        await db.setSetting('registration_enabled', '0').catch(() => { });
        autoClosedRegistration = true;
        audit(req, 'auto_close_registration', 'Pendaftaran ditutup otomatis setelah Admin pertama dibuat');
      }
    }
    const registrationEnabled = autoClosedRegistration
      ? false
      : await db.isRegistrationEnabled().catch(() => true);
    res.json({ ok: true, user, autoClosedRegistration, registrationEnabled });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal mendaftar.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    if (!db.isConnected()) {
      return res.status(400).json({ ok: false, error: 'Database TiDB belum terhubung.' });
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    const loginLimitKey = `login:${getClientIp(req)}:${email}`;
    if (authRateLimited(loginLimitKey, 15)) {
      emitAuthAudit({ userEmail: email, userRole: 'unknown', eventType: 'lockout', ipAddress: getClientIp(req), userAgent: req.get('user-agent') || '' }).catch(() => {});
      return res.status(429).json({ ok: false, error: 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.' });
    }

    const userRow = await db.findUserByEmail(email);
    if (!userRow) {
      emitAuthAudit({ userEmail: email, userRole: 'unknown', eventType: 'login_failed', ipAddress: getClientIp(req), userAgent: req.get('user-agent') || '' }).catch(() => {});
      return res.status(401).json({ ok: false, error: 'Email atau password salah.' });
    }
    if (userRow.is_active === 0) {
      return res.status(403).json({ ok: false, error: 'Akun kamu telah dinonaktifkan oleh Admin.' });
    }
    if (!userRow.password_hash) {
      return res.status(401).json({ ok: false, error: 'Akun ini terdaftar lewat Google. Silakan klik Masuk dengan Google.' });
    }
    if (!(await auth.verifyPassword(password, userRow.password_hash))) {
      emitAuthAudit({ userEmail: email, userRole: userRow.role || 'user', eventType: 'login_failed', ipAddress: getClientIp(req), userAgent: req.get('user-agent') || '' }).catch(() => {});
      return res.status(401).json({ ok: false, error: 'Email atau password salah.' });
    }

    const user = await db.findUserById(userRow.id);
    auth.setSessionCookie(req, res, user);
    req.user = user;
    resetAuthRateLimit(loginLimitKey);
    audit(req, 'login', 'Login via email/password');
    emitAuthAudit({ userEmail: user.email, userRole: user.role || 'user', eventType: 'login_success', ipAddress: getClientIp(req), userAgent: req.get('user-agent') || '' }).catch(() => {});
    res.json({ ok: true, user });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal login.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  if (req.user) {
    audit(req, 'logout', 'Logout');
    emitAuthAudit({ userEmail: req.user.email, userRole: req.user.role || 'user', eventType: 'logout', ipAddress: getClientIp(req), userAgent: req.get('user-agent') || '' }).catch(() => {});
  }
  auth.clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/google', (req, res) => {
  if (!auth.isGoogleConfigured()) {
    return res.redirect('/?authError=google_not_configured');
  }
  const mode = req.query.mode === 'link' ? 'link' : 'login';
  if (mode === 'link' && !req.user) {
    return res.redirect('/?authError=login_required_for_link');
  }
  const url = auth.buildGoogleAuthUrl({
    baseUrl: auth.getBaseUrl(req),
    mode,
    userId: req.user ? req.user.id : null
  });
  res.redirect(url);
});

app.get('/api/auth/google/callback', async (req, res) => {
  try {
    if (!db.isConnected()) {
      return res.redirect('/?authError=db_not_connected');
    }
    const { code, state, error } = req.query;
    if (error || !code || !state) {
      return res.redirect('/?authError=google_cancelled');
    }

    const parsedState = auth.verifyToken(String(state));
    if (!parsedState) {
      return res.redirect('/?authError=invalid_oauth_state');
    }

    const redirectUri = `${auth.getBaseUrl(req)}/api/auth/google/callback`;
    const gUser = await auth.exchangeGoogleCode({ code: String(code), redirectUri });

    if (parsedState.mode === 'link' && parsedState.userId) {
      const owner = await db.findUserByGoogleId(gUser.googleId);
      if (owner && Number(owner.id) !== Number(parsedState.userId)) {
        return res.redirect('/?authError=google_already_linked');
      }
      const linked = await db.linkGoogleToUser(parsedState.userId, {
        googleId: gUser.googleId,
        googleEmail: gUser.email,
        avatarUrl: gUser.avatarUrl
      });
      invalidateUserCache(parsedState.userId);
      auth.setSessionCookie(req, res, linked);
      req.user = linked;
      audit(req, 'link_google', `Menautkan Google: ${gUser.email}`);
      return res.redirect('/?googleLinked=1');
    }

    // Login or auto-register via Google
    let user = await db.findUserByGoogleId(gUser.googleId);
    if (!user) {
      const byEmail = await db.findUserByEmail(gUser.email);
      if (byEmail) {
        if (byEmail.is_active === 0) {
          return res.redirect('/?authError=account_disabled');
        }
        user = await db.linkGoogleToUser(byEmail.id, {
          googleId: gUser.googleId,
          googleEmail: gUser.email,
          avatarUrl: gUser.avatarUrl
        });
        invalidateUserCache(byEmail.id);
      } else {
        const allowed = await db.isRegistrationEnabled();
        if (!allowed) {
          return res.redirect('/?authError=registration_closed');
        }
        user = await db.createUser({
          email: gUser.email,
          name: gUser.name,
          passwordHash: null,
          googleId: gUser.googleId,
          googleEmail: gUser.email,
          avatarUrl: gUser.avatarUrl
        });
        // First account (bootstrap Admin) registered via Google: close public registration automatically
        if (user.role === 'admin' && AUTO_CLOSE_REGISTRATION) {
          const userCount = await db.countUsers().catch(() => 0);
          if (userCount <= 1) {
            await db.setSetting('registration_enabled', '0').catch(() => { });
            audit(req, 'auto_close_registration', 'Pendaftaran ditutup otomatis setelah Admin pertama dibuat (Google)');
          }
        }
      }
    }
    if (user.is_active === 0) {
      return res.redirect('/?authError=account_disabled');
    }
    auth.setSessionCookie(req, res, user);
    req.user = user;
    audit(req, 'login_google', `Login via Google (${gUser.email})`);
    emitAuthAudit({ userEmail: user.email || gUser.email, userRole: user.role || 'user', eventType: 'login_success', ipAddress: getClientIp(req), userAgent: req.get('user-agent') || '', meta: { provider: 'google' } }).catch(() => {});
    res.redirect('/');
  } catch (err) {
    res.redirect(`/?authError=${encodeURIComponent(err.message || 'google_failed')}`);
  }
});

app.post('/api/auth/google/unlink', async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ ok: false, error: 'Belum login.' });
    const updated = await db.unlinkGoogleFromUser(req.user.id);
    invalidateUserCache(req.user.id);
    audit(req, 'unlink_google', 'Memutus tautan Google');
    res.json({ ok: true, user: updated });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

async function resolveSmtpAccount(acc = {}, userId = 0) {
  if (acc && acc.profileId && db.isConnected()) {
    const row = await db.getSmtpProfileById(acc.profileId, userId);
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

  // Check if it looks like CSV/TSV with headers (has comma/semicolon/tab and "email" in first line)
  const firstLine = trimmed.split(/\r?\n/)[0].toLowerCase();
  const hasTab = firstLine.includes('\t');
  const hasComma = firstLine.includes(',');
  const hasSemi = firstLine.includes(';');
  const hasDelimiter = hasTab || hasComma || hasSemi;

  if (hasDelimiter && firstLine.includes('email')) {
    const delimiter = hasTab ? '\t' : (hasSemi && !hasComma ? ';' : ',');
    const records = parse(trimmed, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      delimiter,
      relax_column_count: true
    });
    const rawList = records.map(normalizeRecipientRow).filter((r) => EMAIL_REGEX.test(r.email));
    const { recipients, duplicatesRemoved } = deduplicateRecipients(rawList);
    const columns = recipients.length ? Object.keys(recipients[0]) : [];
    return { recipients, columns, duplicatesRemoved };
  }

  // Flexible line parser: handles plain emails, "PT A - hrd@a.com", "Nama <email>", "a@b.com; c@d.com", or Excel rows without header
  const EMAIL_FINDER = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const rawList = [];
  for (const line of lines) {
    const parts = line.split(/[,;\t]+/).map((p) => p.trim()).filter(Boolean);
    const firstEmail = parts[0] && EMAIL_REGEX.test(parts[0]) ? parts[0] : '';

    if (firstEmail) {
      // Standard "email, nama, perusahaan, posisi" or multiple emails separated by comma/semicolon
      const extraEmails = parts.slice(1).filter((p) => EMAIL_REGEX.test(p));
      if (extraEmails.length) {
        for (const em of [firstEmail, ...extraEmails]) {
          rawList.push({ email: em, nama: '', perusahaan: '', posisi: '' });
        }
      } else {
        rawList.push({
          email: firstEmail,
          nama: parts[1] || '',
          perusahaan: parts[2] || '',
          posisi: parts[3] || ''
        });
      }
      continue;
    }

    // Fallback: extract any email(s) anywhere on the line (e.g. "PT Maju <hrd@maju.co.id>" or "PT Maju - hrd@maju.co.id")
    const foundEmails = line.match(EMAIL_FINDER) || [];
    if (!foundEmails.length) continue;

    if (foundEmails.length === 1) {
      const em = foundEmails[0];
      const remainder = line
        .replace(em, '')
        .replace(/[<>()\[\]]/g, ' ')
        .replace(/^[\s\-–—|:;,]+|[\s\-–—|:;,]+$/g, '')
        .trim();
      const extraParts = remainder ? remainder.split(/[,;\t\-|]+/).map((p) => p.trim()).filter(Boolean) : [];
      rawList.push({
        email: em,
        nama: extraParts[1] || '',
        perusahaan: extraParts[0] || '',
        posisi: extraParts[2] || ''
      });
    } else {
      for (const em of foundEmails) {
        rawList.push({ email: em, nama: '', perusahaan: '', posisi: '' });
      }
    }
  }

  const { recipients: uniqueList, duplicatesRemoved } = deduplicateRecipients(rawList);
  const enrichedList = uniqueList.map((r) => ({
    ...r,
    nama: String(r.nama || '').trim() || inferNameFromEmail(r.email),
    perusahaan: String(r.perusahaan || '').trim() || inferCompanyFromEmail(r.email)
  }));
  return {
    recipients: enrichedList,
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
    const smtpConfig = await resolveSmtpAccount(req.body, req.user?.id || 0);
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
      // Serverless (Vercel) uses memoryStorage (buffer); local mode uses diskStorage (path)
      rawText = req.file.buffer
        ? req.file.buffer.toString('utf8')
        : fs.readFileSync(req.file.path, 'utf8');
      if (req.file.path) fs.unlink(req.file.path, () => { });
    }

    const { recipients, columns, duplicatesRemoved } = parseRecipientsFromText(rawText);
    res.json({ ok: true, count: recipients.length, duplicatesRemoved, columns, recipients });
  } catch (err) {
    if (req.file && req.file.path) fs.unlink(req.file.path, () => { });
    res.status(400).json({ ok: false, error: `Gagal membaca data penerima: ${err.message}` });
  }
});

app.post('/api/send-test', attachmentUpload, async (req, res) => {
  const files = req.files || [];
  try {
    const rawSmtp = JSON.parse(req.body.smtpConfig || '{}');
    const smtpConfig = await resolveSmtpAccount(rawSmtp, req.user?.id || 0);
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
    audit(req, 'send_test', `Ke ${testEmail} via ${senderAddress}`);
    res.json({ ok: true, message: `Email test terkirim ke ${testEmail} (${info.messageId || 'OK'})` });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal mengirim email test.' });
  } finally {
    cleanupUploadedFiles(files);
  }
});

// Single-email serverless endpoint (used by Vercel client-side queue)
// Pool transporter untuk /api/send-one: satu koneksi SMTP dipakai ulang antar request
// selama instance function masih hangat (di serverless koneksi bertahan beberapa menit).
const SEND_ONE_TRANSPORTER_TTL_MS = 5 * 60 * 1000;
const sendOneTransporters = new Map(); // key -> { transporter, expiresAt }

function smtpAccountCacheKey(account) {
  return crypto.createHash('sha256')
    .update(`${account.host}|${Number(account.port) || 587}|${account.user}|${account.pass}`)
    .digest('hex');
}

function getPooledTransporter(account) {
  const key = smtpAccountCacheKey(account);
  const now = Date.now();
  const entry = sendOneTransporters.get(key);
  if (entry && entry.expiresAt > now) {
    entry.expiresAt = now + SEND_ONE_TRANSPORTER_TTL_MS;
    return entry.transporter;
  }
  if (entry) {
    try { entry.transporter.close(); } catch (_) { }
    sendOneTransporters.delete(key);
  }
  if (sendOneTransporters.size >= 8) {
    for (const [k, v] of sendOneTransporters) {
      if (v.expiresAt <= now) {
        try { v.transporter.close(); } catch (_) { }
        sendOneTransporters.delete(k);
      }
    }
  }
  const transporter = createTransporter(account, { pooled: true });
  sendOneTransporters.set(key, { transporter, expiresAt: now + SEND_ONE_TRANSPORTER_TTL_MS });
  return transporter;
}

function evictPooledTransporter(account) {
  const key = smtpAccountCacheKey(account);
  const entry = sendOneTransporters.get(key);
  if (!entry) return;
  sendOneTransporters.delete(key);
  try { entry.transporter.close(); } catch (_) { }
}

app.post('/api/send-one', attachmentUpload, async (req, res) => {
  const files = req.files || [];
  try {
    const bodyData = req.body || {};
    const uid = req.user?.id || 0;
    const rawAcc = typeof bodyData.account === 'string' ? JSON.parse(bodyData.account || '{}') : (bodyData.account || {});
    const account = await resolveSmtpAccount(rawAcc, uid);
    const recipient = typeof bodyData.recipient === 'string' ? JSON.parse(bodyData.recipient || '{}') : (bodyData.recipient || {});
    const dryRun = bodyData.dryRun === 'true' || bodyData.dryRun === true;
    const isHtml = bodyData.isHtml === 'true' || bodyData.isHtml === true;
    const jobId = bodyData.jobId || `job_${Date.now()}`;
    const index = Number(bodyData.index) || 1;
    const total = Number(bodyData.total) || 1;
    const sentSoFar = Number(bodyData.sentSoFar) || 0;
    const failedSoFar = Number(bodyData.failedSoFar) || 0;

    if (!EMAIL_REGEX.test(String(recipient.email || '').trim())) {
      throw new Error('Email penerima tidak valid.');
    }

    // Idempotency guard: retried requests for the same job & email are never delivered twice
    if (db.isConnected() && jobId) {
      const alreadySent = await db.hasJobLog(jobId, recipient.email).catch(() => false);
      if (alreadySent) {
        return res.json({ ok: true, status: 'skipped', message: 'Sudah terkirim di job ini (dilewati otomatis)' });
      }
    }

    if (db.isConnected() && index === 1) {
      await db.ensureJobRecord({ id: jobId, userId: uid, status: 'running', dryRun, subject: bodyData.subject || '', total }).catch(() => { });
      audit(req, dryRun ? 'send_bulk_dryrun' : 'send_bulk', `Kirim ${total} email | Subject: "${bodyData.subject || ''}"`);
    }

    const renderedSubject = renderTemplate(bodyData.subject || '', recipient);
    const renderedBody = renderTemplate(bodyData.body || '', recipient);
    const senderLabel = account.fromEmail || account.user || 'SMTP';

    if (dryRun) {
      const msg = `[SIMULASI via ${senderLabel}] Subject: "${renderedSubject}" (${files.length} lampiran)`;
      if (db.isConnected()) {
        await Promise.all([
          db.appendJobLog(jobId, { index, email: recipient.email, nama: recipient.nama || '', perusahaan: recipient.perusahaan || '', status: 'sent', message: msg }).catch(() => { }),
          db.updateJobRecord({ id: jobId, status: index >= total ? 'completed' : 'running', sent: sentSoFar + 1, failed: failedSoFar }).catch(() => { })
        ]);
      }
      return res.json({ ok: true, status: 'sent', message: msg });
    }

    if (!account.host || !account.user || !account.pass) {
      throw new Error('Konfigurasi SMTP akun pengirim belum lengkap.');
    }

    const transporter = getPooledTransporter(account);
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

    let info;
    try {
      info = await transporter.sendMail(mailOptions);
    } catch (err) {
      // Koneksi pooled bisa basi (timeout/putus di sisi SMTP): buang agar request berikutnya membuka koneksi baru
      evictPooledTransporter(account);
      throw err;
    }

    const msg = `Terkirim via ${senderAddress} (${info.messageId || 'OK'})`;
    if (db.isConnected()) {
      await Promise.all([
        db.appendJobLog(jobId, { index, email: recipient.email, nama: recipient.nama || '', perusahaan: recipient.perusahaan || '', status: 'sent', message: msg }).catch(() => { }),
        db.updateJobRecord({ id: jobId, status: index >= total ? 'completed' : 'running', sent: sentSoFar + 1, failed: failedSoFar }).catch(() => { })
      ]);
    }
    res.json({ ok: true, status: 'sent', message: msg });
  } catch (err) {
    res.status(400).json({ ok: false, status: 'failed', error: err.message || 'Gagal mengirim email' });
  } finally {
    cleanupUploadedFiles(files);
  }
});

app.post('/api/start-job', attachmentUpload, async (req, res) => {
  const files = req.files || [];
  try {
    const bodyData = req.body || {};
    const uid = req.user?.id || 0;
    const rawSmtp = typeof bodyData.smtpConfig === 'string' ? JSON.parse(bodyData.smtpConfig || '{}') : (bodyData.smtpConfig || {});
    const smtpConfig = await resolveSmtpAccount(rawSmtp, uid);
    const rawAccounts = typeof bodyData.senderAccounts === 'string' ? JSON.parse(bodyData.senderAccounts || '[]') : (bodyData.senderAccounts || []);
    const senderAccounts = await Promise.all((Array.isArray(rawAccounts) ? rawAccounts : []).map((a) => resolveSmtpAccount(a, uid)));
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
    recipients = recipients.filter((r) => r && EMAIL_REGEX.test(String(r.email || '').trim()));
    if (recipients.length === 0) {
      throw new Error('Tidak ada alamat email penerima yang valid.');
    }
    if (!bodyData.subject || !bodyData.body) {
      throw new Error('Subject dan isi email tidak boleh kosong.');
    }

    let skippedCount = 0;
    if (skipPreviouslySent && db.isConnected()) {
      const sentSet = await db.getPreviouslySentEmails(uid);
      const filtered = recipients.filter((r) => !sentSet.has(String(r.email || '').trim().toLowerCase()));
      skippedCount = recipients.length - filtered.length;
      recipients = filtered;
      if (recipients.length === 0) {
        throw new Error(`Semua ${skippedCount} target sudah pernah dikirimi email sebelumnya.`);
      }
    }

    const jobId = mailerJob.startJob({
      userId: uid,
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

    audit(req, dryRun ? 'start_job_dryrun' : 'start_job', `${recipients.length} target | Subject: "${bodyData.subject}"`);
    res.json({ ok: true, jobId, total: recipients.length, skippedCount });
  } catch (err) {
    cleanupUploadedFiles(files);
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/job-status', (req, res) => {
  res.json({ ok: true, job: mailerJob.getStatus(req.user?.id || 0) });
});

app.post('/api/cancel-job', (req, res) => {
  const cancelled = mailerJob.cancel(req.user?.id || 0);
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
  if (db.isConnected() && (!req.user || req.user.role !== 'admin')) {
    return res.status(403).json({ ok: false, error: 'Hanya Admin yang boleh mengubah konfigurasi TiDB.' });
  }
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

app.get('/api/db/recipients', async (req, res) => {
  try {
    const recipients = await db.listRecipients(req.user?.id || 0);
    res.json({ ok: true, recipients });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/db/recipients', async (req, res) => {
  try {
    const list = req.body?.recipients || [];
    const saved = await db.upsertRecipients(list, req.user?.id || 0);
    audit(req, 'save_recipients', `Menyimpan ${saved} target penerima ke TiDB`);
    res.json({ ok: true, saved });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/db/recipients/:id', async (req, res) => {
  try {
    await db.deleteRecipient(req.params.id, req.user?.id || 0);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/db/recipients', async (req, res) => {
  try {
    await db.clearRecipients(req.user?.id || 0);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/db/templates', async (req, res) => {
  try {
    const templates = await db.listTemplates(req.user?.id || 0);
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
    const id = await db.saveTemplate({ name, subject, body, is_html }, req.user?.id || 0);
    audit(req, 'save_template', `Template: "${name}"`);
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/db/templates/:id', async (req, res) => {
  try {
    await db.deleteTemplate(req.params.id, req.user?.id || 0);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/db/smtp-profiles', async (req, res) => {
  try {
    const profiles = await db.listSmtpProfiles(req.user?.id || 0);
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
    const id = await db.saveSmtpProfile(profile, req.user?.id || 0);
    audit(req, 'save_smtp_profile', `Profil: "${profile.name}" (${profile.smtp_user})`);
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/db/smtp-profiles/:id', async (req, res) => {
  try {
    await db.deleteSmtpProfile(req.params.id, req.user?.id || 0);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/db/jobs', async (req, res) => {
  try {
    const jobs = await db.listJobs(req.user?.id || 0);
    res.json({ ok: true, jobs });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/db/jobs/:id/logs', async (req, res) => {
  try {
    const logs = await db.getJobLogs(req.params.id, req.user?.id || 0);
    res.json({ ok: true, logs });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/ai/research-and-draft', async (req, res) => {
  try {
    const { prompt, limit, aiProvider, aiApiKey, geminiApiKey, deepseekApiKey, serperApiKey } = req.body || {};
    if (!prompt || !String(prompt).trim()) {
      return res.status(400).json({ ok: false, error: 'Masukkan instruksi atau keyword tujuan email kamu.' });
    }

    const aiOptions = {
      provider: aiProvider || '',
      apiKey: (aiApiKey || deepseekApiKey || geminiApiKey || '').trim()
    };
    const activeSerperKey = (serperApiKey || process.env.SERPER_API_KEY || '').trim();

    const plan = await planUniversalCampaign(prompt, aiOptions);
    const crawlResult = await findUniversalTargets({
      queries: plan.searchQueries,
      suggestedWebsites: plan.suggestedWebsites,
      priorityKeywords: plan.priorityKeywords,
      defaultRole: plan.defaultRole,
      topicLabel: plan.topicLabel,
      limit: limit || 10,
      serperApiKey: activeSerperKey
    });

    const enrichedResults = await enrichTargetsWithAi(prompt, crawlResult.results, aiOptions);
    audit(req, 'ai_research', `[${plan.aiProvider || 'Standar'}] Prompt: "${String(prompt).slice(0, 100)}" -> ${enrichedResults.length} target`);

    res.json({
      ok: true,
      usedAi: plan.usedAi,
      aiProvider: plan.aiProvider,
      engine: crawlResult.engine,
      queries: plan.searchQueries,
      scannedCount: crawlResult.scannedCount,
      crawledEmailsCount: crawlResult.results.length,
      searchBlocked: crawlResult.searchBlocked,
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
    audit(req, 'find_companies', `Mode: ${mode || 'magang'} | ${posisi || ''} ${lokasi || ''} -> ${result.results.length} target`);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Gagal mencari perusahaan.' });
  }
});

// ==================== Admin Endpoints ====================

app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  try {
    const [registrationEnabled, users, activity, jobs] = await Promise.all([
      db.isRegistrationEnabled(),
      db.listAllUsers(),
      db.listAllActivity(150),
      db.listAllJobs(100)
    ]);
    res.json({ ok: true, registrationEnabled, users, activity, jobs });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/admin/settings', requireAdmin, async (req, res) => {
  try {
    const enabled = Boolean(req.body?.registrationEnabled);
    await db.setSetting('registration_enabled', enabled ? '1' : '0');
    audit(req, 'admin_toggle_registration', enabled ? 'Pendaftaran DIBUKA oleh Admin' : 'Pendaftaran DITUTUP oleh Admin');
    res.json({ ok: true, registrationEnabled: enabled });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.patch('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const targetId = Number(req.params.id);
    if (targetId === Number(req.user.id)) {
      return res.status(400).json({ ok: false, error: 'Tidak bisa mengubah role/status akun admin milik sendiri.' });
    }
    const { role, is_active } = req.body || {};
    const updated = await db.updateUserAdmin(targetId, { role, is_active });
    invalidateUserCache(targetId);
    audit(req, 'admin_update_user', `User #${targetId} (${updated?.email || ''}) -> role=${updated?.role}, active=${updated?.is_active}`);
    res.json({ ok: true, user: updated });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/admin/jobs/:id/logs', requireAdmin, async (req, res) => {
  try {
    const logs = await db.getAdminJobLogs(req.params.id);
    res.json({ ok: true, logs });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});


// RFC-001 Cryptographic SSO v1 Consumer (atomic anti-replay, mapped admin only)
app.get('/auth/sso', async (req, res) => {
  res.set('Cache-Control', 'no-store, private');
  try {
    const token = String(req.query.token || '').trim();
    const secret = String(process.env.SSO_SHARED_SECRET || '').trim();
    const mappedEmail = String(process.env.SSO_MAPPED_ADMIN_EMAIL || '').trim().toLowerCase();
    const claims = verifySsoToken(token, { secret, expectedAud: process.env.APP_SSO_AUDIENCE || 'email-aja' });
    if (!mappedEmail || String(claims.sub || '').trim().toLowerCase() !== mappedEmail) {
      return res.status(403).send('SSO subject not mapped to local admin');
    }
    if (!db.isConnected()) return res.status(503).send('Database unavailable');
    const fresh = await db.consumeSsoNonce(claims.jti);
    if (!fresh) return res.status(401).send('SSO token replay detected');
    const user = await db.findUserByEmail(mappedEmail);
    if (!user || user.role !== 'admin' || user.is_active === 0) {
      return res.status(403).send('Mapped admin account not available');
    }
    auth.setSessionCookie(req, res, await db.findUserById(user.id));
    emitAuthAudit({ userEmail: mappedEmail, userRole: 'admin', eventType: 'sso_handoff', ipAddress: getClientIp(req), userAgent: req.get('user-agent') || '', meta: { jti: claims.jti } }).catch(() => {});
    return res.redirect('/');
  } catch (err) {
    return res.status(401).send(err && err.message ? err.message : 'Unauthorized');
  }
});

// RFC-001 Serverless-Safe Chunked Campaign Endpoints (TiDB-backed state machine)
app.post('/api/campaigns', async (req, res) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  if (!db.isConnected()) return res.status(400).json({ ok: false, error: 'Database TiDB belum terhubung.' });
  try {
    const rawPoolMeta = JSON.stringify({
      accounts: Array.isArray(req.body?.smtpPool) ? req.body.smtpPool : [],
      dryRun: Boolean(req.body?.dryRun),
    });
    const storedPool = (typeof secretbox.encrypt === 'function')
      ? ('enc:' + secretbox.encrypt(rawPoolMeta))
      : rawPoolMeta;
    const camp = await db.createCampaign({
      userId: req.user.id,
      subject: req.body?.subject || '',
      bodyText: req.body?.bodyText || '',
      bodyHtml: req.body?.bodyHtml || '',
      smtpPoolJson: storedPool,
      delayMs: Number(req.body?.delayMs || 1500),
      recipients: Array.isArray(req.body?.recipients) ? req.body.recipients : [],
    });
    res.json({ ok: true, campaign: camp });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});


app.get('/api/campaigns/active', async (req, res) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  if (!db.isConnected()) return res.json({ ok: true, campaign: null });
  try {
    const camp = await db.getActiveCampaign(req.user.id);
    if (camp) delete camp.smtp_pool_json;
    res.json({ ok: true, campaign: camp });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/campaigns/:id/pause', async (req, res) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  await db.setCampaignStatus(Number(req.params.id), req.user.id, 'paused');
  res.json({ ok: true, status: 'paused' });
});

app.post('/api/campaigns/:id/resume', async (req, res) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  await db.setCampaignStatus(Number(req.params.id), req.user.id, 'running');
  res.json({ ok: true, status: 'running' });
});

app.get('/api/campaigns/:id', async (req, res) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const camp = await db.getCampaign(Number(req.params.id), req.user.id);
  if (!camp) return res.status(404).json({ ok: false, error: 'Campaign not found' });
  const remaining = await db.countRemainingRecipients(camp.id);
  res.json({ ok: true, campaign: { ...camp, remaining } });
});

app.post('/api/campaigns/:id/tick', async (req, res) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  try {
    const result = await mailerJob.tickCampaign({ userId: req.user.id, campaignId: Number(req.params.id), maxBatch: 3, budgetMs: 8000 });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/campaigns/:id/cancel', async (req, res) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  await db.setCampaignStatus(Number(req.params.id), req.user.id, 'cancelled');
  res.json({ ok: true, status: 'cancelled' });
});

app.post('/api/campaigns/:id/retry-failed', async (req, res) => {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const retried = await db.retryFailedRecipients(Number(req.params.id), req.user.id);
  res.json({ ok: true, retried });
});

app.get('/api/health', (_, res) => {
  res.json({
    ok: true,
    uptime: Math.round(process.uptime()),
    dbConnected: db.isConnected(),
    isVercel: IS_VERCEL,
    version: process.env.VERCEL_GIT_COMMIT_SHA || 'dev',
    smtpSecrets: secretbox.isUsingExplicitKey() ? 'aes-256-gcm (SESSION_SECRET)' : 'aes-256-gcm (derived key)'
  });
});

// Global error handler (oversized payloads on serverless, malformed JSON, etc.)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.too.large' || err?.status === 413 || err?.statusCode === 413) {
    return res.status(413).json({
      ok: false,
      error: 'Payload terlalu besar untuk server ini (batas Vercel 4.5 MB). Kurangi ukuran lampiran atau gunakan tautan di isi email.'
    });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: 'Format JSON tidak valid.' });
  }
  return res.status(500).json({ ok: false, error: err?.message || 'Terjadi kesalahan pada server.' });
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
      await db.pool.end().catch(() => { });
    }
    process.exit(0);
  });
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);

module.exports = app;
