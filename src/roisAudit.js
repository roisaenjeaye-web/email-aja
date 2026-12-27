'use strict';

const crypto = require('crypto');

function signBody(rawBody, secret, timestampSec = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`).digest('hex');
  return {
    'X-Rois-Timestamp': String(timestampSec),
    'X-Rois-Signature': `sha256=${sig}`,
  };
}

async function emitAuthAudit({ userEmail, userRole = 'user', eventType, ipAddress = '', userAgent = '', meta = {} }) {
  const url = (process.env.ROIS_AUTH_AUDIT_URL || '').trim();
  const secret = (process.env.ROIS_WEBHOOK_SECRET || '').trim();
  if (!url || !secret) return { skipped: true };

  const payload = {
    app_name: 'email-aja',
    user_email: String(userEmail || 'unknown').slice(0, 191),
    user_role: userRole ? String(userRole).slice(0, 32) : null,
    event_type: eventType,
    ip_address: String(ipAddress || '').slice(0, 45),
    user_agent: String(userAgent || '').slice(0, 255),
    meta_json: meta && typeof meta === 'object' ? meta : {},
  };
  const raw = JSON.stringify(payload);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...signBody(raw, secret),
      },
      body: raw,
      signal: ctrl.signal,
    });
    return { ok: resp.ok, status: resp.status };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'fetch_failed' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { signBody, emitAuthAudit };
