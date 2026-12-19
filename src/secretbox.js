const crypto = require('crypto');

/**
 * AES-256-GCM envelope encryption for secrets stored in the database
 * (currently SMTP passwords / API keys inside smtp_profiles.smtp_pass).
 *
 * Format: enc:v1:<base64(iv[12] | authTag[16] | ciphertext)>
 * Legacy plaintext values are passed through unchanged so existing rows keep working
 * and can be transparently migrated to encrypted form by the store.
 */
const PREFIX = 'enc:v1:';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function getSecretSeed() {
  return (process.env.SESSION_SECRET || '').trim()
    || (process.env.TIDB_PASSWORD || '').trim()
    || (process.env.APP_PIN || '').trim()
    || 'email-aja-local-dev-secret';
}

let cachedKey = null;
let cachedSeed = null;

function getKey() {
  const seed = getSecretSeed();
  if (cachedKey && cachedSeed === seed) return cachedKey;
  cachedSeed = seed;
  cachedKey = crypto.createHash('sha256').update(`email-aja:smtp-secret:v1:${seed}`).digest();
  return cachedKey;
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

function encryptSecret(plain) {
  const text = String(plain ?? '');
  if (!text) return text;
  if (isEncrypted(text)) return text;

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${Buffer.concat([iv, tag, encrypted]).toString('base64')}`;
}

function decryptSecret(stored) {
  const value = String(stored ?? '');
  if (!value || !isEncrypted(value)) return value; // legacy plaintext or empty

  try {
    const raw = Buffer.from(value.slice(PREFIX.length), 'base64');
    if (raw.length <= IV_LENGTH + TAG_LENGTH) {
      throw new Error('invalid payload');
    }
    const iv = raw.subarray(0, IV_LENGTH);
    const tag = raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
    const data = raw.subarray(IV_LENGTH + TAG_LENGTH);
    const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (_) {
    throw new Error('Password SMTP tersimpan tidak dapat didekripsi. Kunci SESSION_SECRET kemungkinan berubah — simpan ulang profil SMTP tersebut.');
  }
}

function isUsingExplicitKey() {
  return Boolean((process.env.SESSION_SECRET || '').trim());
}

module.exports = {
  PREFIX,
  isEncrypted,
  encryptSecret,
  decryptSecret,
  isUsingExplicitKey
};
