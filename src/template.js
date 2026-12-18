/**
 * Renders a template string by replacing {{key}} placeholders with recipient values.
 * Matching is case-insensitive on trimmed keys.
 */
function renderTemplate(template, variables = {}) {
  if (!template) return '';

  const normalized = {};
  for (const [k, v] of Object.entries(variables)) {
    normalized[String(k).trim().toLowerCase()] = v == null ? '' : String(v);
  }

  return String(template).replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, rawKey) => {
    const key = rawKey.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(normalized, key) ? normalized[key] : '';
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
  textToSimpleHtml
};
