const crypto = require('crypto');
const { promisify } = require('util');

const scryptAsync = promisify(crypto.scrypt);

const SESSION_COOKIE = 'email_aja_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

function getSigningSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) {
    return process.env.SESSION_SECRET.trim();
  }
  // Stable fallback secret across serverless invocations when SESSION_SECRET isn't explicitly set
  const seed = process.env.TIDB_PASSWORD || process.env.APP_PIN || 'email-aja-local-dev-secret';
  return crypto.createHash('sha256').update(`email-aja:${seed}`).digest('hex');
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(String(password), salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, originalHex] = storedHash.split(':');
  const originalBuf = Buffer.from(originalHex, 'hex');
  if (originalBuf.length !== 64) return false; // hash lama selalu 64 byte (scrypt keylen 64)
  const derivedBuf = await scryptAsync(String(password), salt, 64);
  return crypto.timingSafeEqual(derivedBuf, originalBuf);
}

function signToken(payloadObj, ttlSec = SESSION_TTL_SEC) {
  const payload = {
    ...payloadObj,
    exp: Math.floor(Date.now() / 1000) + ttlSec
  };
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', getSigningSecret()).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function isHttpsRequest(req) {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

function setSessionCookie(req, res, user) {
  const token = signToken({ uid: user.id, email: user.email });
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SEC}`
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getSessionFromRequest(req) {
  const cookies = parseCookies(req);
  const raw = cookies[SESSION_COOKIE];
  return verifyToken(raw);
}

function getBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  return `${proto}://${host}`;
}

function isGoogleConfigured() {
  return Boolean((process.env.GOOGLE_CLIENT_ID || '').trim() && (process.env.GOOGLE_CLIENT_SECRET || '').trim());
}

function buildGoogleAuthUrl({ baseUrl, mode = 'login', userId = null }) {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const redirectUri = `${baseUrl}/api/auth/google/callback`;
  const state = signToken({ mode, userId, nonce: crypto.randomBytes(8).toString('hex') }, 600);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'online',
    prompt: 'select_account',
    state
  });

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function exchangeGoogleCode({ code, redirectUri }) {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code'
    })
  });

  if (!tokenRes.ok) {
    const text = await tokenRes.text().catch(() => '');
    throw new Error(`Google token exchange gagal (${tokenRes.status}): ${text.slice(0, 150)}`);
  }

  const tokenData = await tokenRes.json();
  const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokenData.access_token}` }
  });

  if (!userRes.ok) {
    throw new Error(`Gagal mengambil profil Google (${userRes.status})`);
  }

  const profile = await userRes.json();
  if (!profile.email || !profile.sub) {
    throw new Error('Profil Google tidak mengembalikan email yang valid.');
  }
  return {
    googleId: String(profile.sub),
    email: String(profile.email).toLowerCase(),
    name: profile.name || profile.email.split('@')[0],
    avatarUrl: profile.picture || ''
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  verifyToken,
  setSessionCookie,
  clearSessionCookie,
  getSessionFromRequest,
  getBaseUrl,
  isGoogleConfigured,
  buildGoogleAuthUrl,
  exchangeGoogleCode
};
