'use strict';

const crypto = require('crypto');

function b64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlDecode(str) {
  const pad = (4 - (str.length % 4)) % 4;
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad), 'base64');
}

function verifySsoToken(token, { secret, expectedAud = 'email-aja', nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!token || typeof token !== 'string' || !secret) {
    throw new Error('Invalid SSO token format');
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new Error('Invalid SSO token format');
  }
  const [ver, payloadB64, sigB64] = parts;
  const expectedSig = b64UrlEncode(crypto.createHmac('sha256', secret).update(`${ver}.${payloadB64}`).digest());
  const a = Buffer.from(expectedSig, 'utf8');
  const b = Buffer.from(sigB64, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Invalid SSO signature');
  }
  const data = JSON.parse(b64UrlDecode(payloadB64).toString('utf8'));
  if (data.iss !== 'rois-os') throw new Error('Invalid SSO issuer');
  if (data.aud !== expectedAud) throw new Error('Invalid SSO audience');
  if (data.role !== 'owner') throw new Error('Invalid SSO role');
  if (!data.jti || !data.iat || !data.exp || !data.sub) throw new Error('Missing SSO claims');
  if (nowSec > Number(data.exp) + 5) throw new Error('SSO token expired');
  if (Number(data.iat) > nowSec + 5) throw new Error('SSO token not yet valid');
  return data;
}

module.exports = { verifySsoToken, b64UrlEncode, b64UrlDecode };
