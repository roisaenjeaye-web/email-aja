const nodemailer = require('nodemailer');

/**
 * Built-in SMTP presets covering free, budget, and paid email providers.
 */
const SMTP_PRESETS = {
  gmail: {
    id: 'gmail',
    label: 'Gmail SMTP (Gratis - App Password)',
    tier: 'Gratis (~500/hari)',
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    hint: 'Gunakan email Gmail & App Password 16 digit (aktifkan 2FA di akun Google terlebih dahulu).'
  },
  outlook: {
    id: 'outlook',
    label: 'Outlook / Microsoft 365',
    tier: 'Gratis / Workspace',
    host: 'smtp-mail.outlook.com',
    port: 587,
    secure: false,
    hint: 'Gunakan akun Outlook/Hotmail atau Microsoft 365.'
  },
  brevo: {
    id: 'brevo',
    label: 'Brevo (ex-Sendinblue)',
    tier: 'Gratis 300/hari | Murah',
    host: 'smtp-relay.brevo.com',
    port: 587,
    secure: false,
    hint: 'User adalah email login Brevo, Password adalah SMTP Key dari dashboard Brevo.'
  },
  resend: {
    id: 'resend',
    label: 'Resend SMTP',
    tier: 'Gratis 100/hari | Pro',
    host: 'smtp.resend.com',
    port: 465,
    secure: true,
    hint: 'User: "resend", Password: API Key Resend (wajib domain terverifikasi).'
  },
  ses: {
    id: 'ses',
    label: 'Amazon SES (Singapore)',
    tier: 'Murah (~$0.10 / 1.000 email)',
    host: 'email-smtp.ap-southeast-1.amazonaws.com',
    port: 587,
    secure: false,
    hint: 'Gunakan SMTP Credentials IAM dari AWS SES console.'
  },
  custom: {
    id: 'custom',
    label: 'Custom SMTP Server',
    tier: 'Bebas',
    host: '',
    port: 587,
    secure: false,
    hint: 'Masukkan detail host, port, dan kredensial SMTP penyedia pilihanmu.'
  }
};

/**
 * Creates a Nodemailer transporter from user-supplied SMTP config.
 */
function createTransporter(config, { pooled = false } = {}) {
  const port = Number(config.port) || 587;
  const secure = Boolean(config.secure) || port === 465;

  const options = {
    host: String(config.host || '').trim(),
    port,
    secure,
    auth: {
      user: String(config.user || '').trim(),
      pass: String(config.pass || '')
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000
  };

  if (pooled) {
    options.pool = true;
    options.maxConnections = 1;
    options.maxMessages = 100;
  }

  return nodemailer.createTransport(options);
}

/**
 * Verifies SMTP connectivity and authentication.
 */
async function verifySmtp(config) {
  const transporter = createTransporter(config);
  try {
    await transporter.verify();
    return true;
  } finally {
    if (typeof transporter.close === 'function') {
      transporter.close();
    }
  }
}

module.exports = {
  SMTP_PRESETS,
  createTransporter,
  verifySmtp
};
