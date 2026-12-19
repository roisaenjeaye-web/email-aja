const FREE_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.id', 'ymail.com',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com'
]);

const ROLE_PREFIX_MAP = [
  { re: /^(hr|hrd|rekrut|rekrutmen|recruit|recruitment|talent|career|careers|karir|karier|jobs|job|hiring|people|magang|intern)/i, label: 'Tim HRD / Rekrutmen' },
  { re: /^(sponsor|sponsorship|marketing|brand|promo|pr|comms|media|event|csr)/i, label: 'Tim Marketing / Sponsorship' },
  { re: /^(partner|partners|partnership|partnerships|bd|business|collab|kerjasama|kemitraan|sales|growth)/i, label: 'Tim Partnership' },
  { re: /^(info|hello|halo|contact|kontak|admin|support|cs|office|mail|sekretariat)/i, label: 'Bapak/Ibu' }
];

function toTitleCase(str) {
  return String(str || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function inferCompanyFromEmail(email) {
  const parts = String(email || '').trim().toLowerCase().split('@');
  if (parts.length !== 2) return '';
  const domain = parts[1];
  if (!domain || FREE_MAIL_DOMAINS.has(domain)) return 'Perusahaan Bapak/Ibu';
  const base = domain.split('.')[0] || '';
  const cleaned = base.replace(/[-_]+/g, ' ').trim();
  if (!cleaned) return 'Perusahaan Bapak/Ibu';
  return cleaned.length <= 3 ? cleaned.toUpperCase() : toTitleCase(cleaned);
}

function inferNameFromEmail(email) {
  const parts = String(email || '').trim().split('@');
  if (parts.length !== 2) return 'Bapak/Ibu';
  const local = parts[0].replace(/\+.*$/, '');
  for (const rule of ROLE_PREFIX_MAP) {
    if (rule.re.test(local)) return rule.label;
  }
  const cleanTokens = local.replace(/[0-9]+/g, '').split(/[._-]+/).filter((t) => t.length >= 2);
  if (cleanTokens.length >= 1 && cleanTokens.length <= 3) {
    return toTitleCase(cleanTokens.join(' '));
  }
  return 'Bapak/Ibu';
}

/**
 * Fills missing nama/perusahaan/posisi fields intelligently from the recipient email.
 */
function enrichRecipientFields(variables = {}) {
  const out = { ...variables };
  const email = out.email || out.Email || '';
  if (!email) return out;

  if (!String(out.nama || '').trim()) {
    out.nama = inferNameFromEmail(email);
  }
  if (!String(out.perusahaan || '').trim()) {
    out.perusahaan = inferCompanyFromEmail(email);
  }
  return out;
}

/**
 * Renders a template string by replacing {{key}} or {{key|fallback}} placeholders.
 * Matching is case-insensitive on trimmed keys.
 */
function renderTemplate(template, variables = {}) {
  if (!template) return '';

  const enriched = enrichRecipientFields(variables);
  const hasEmail = Boolean(enriched.email || enriched.Email);
  const normalized = {};
  for (const [k, v] of Object.entries(enriched)) {
    normalized[String(k).trim().toLowerCase()] = v == null ? '' : String(v);
  }

  return String(template).replace(/\{\{\s*([^}|]+?)(?:\|([^}]*))?\s*\}\}/g, (_, rawKey, fallback) => {
    const key = rawKey.trim().toLowerCase();
    const val = Object.prototype.hasOwnProperty.call(normalized, key) ? normalized[key] : '';
    if (val) return val;
    if (fallback !== undefined) return fallback.trim();
    if (hasEmail && key === 'posisi') return 'yang tersedia';
    return '';
  });
}

/**
 * Converts plain text with newlines into basic safe HTML paragraphs if needed.
 */
function textToSimpleHtml(text) {
  const escaped = String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped.replace(/\r?\n/g, '<br>\n');
}

module.exports = {
  renderTemplate,
  textToSimpleHtml,
  enrichRecipientFields,
  inferNameFromEmail,
  inferCompanyFromEmail
};
