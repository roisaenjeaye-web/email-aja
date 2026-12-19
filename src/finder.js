const EMAIL_EXTRACT_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const IGNORED_DOMAINS = [
  'linkedin.com', 'jobstreet.co.id', 'jobstreet.com', 'glints.com',
  'kalibrr.com', 'indeed.com', 'glassdoor.com', 'karir.com',
  'instagram.com', 'facebook.com', 'twitter.com', 'x.com',
  'youtube.com', 'tiktok.com', 'wikipedia.org', 'github.com',
  'medium.com', 'duckduckgo.com', 'google.com', 'bing.com'
];

const JUNK_EMAIL_PARTS = [
  'example.com', 'domain.com', 'email.com', 'sentry.io',
  'wixpress.com', 'w3.org', 'schema.org', 'cloudflare.com',
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.css', '.js'
];

const MODE_CONFIG = {
  magang: {
    querySuffix: 'career OR karir OR magang OR kontak email',
    subPaths: ['/career', '/careers', '/karir', '/jobs', '/contact', '/contact-us', '/kontak'],
    priorityKeywords: [
      'hrd', 'hr@', 'career', 'careers', 'recruit', 'recruitment',
      'talent', 'jobs', 'job@', 'hiring', 'people', 'magang', 'intern'
    ],
    defaultNama: 'Tim Rekrutmen / HRD',
    defaultPosisi: 'Magang / Intern'
  },
  sponsorship: {
    querySuffix: 'sponsorship OR marketing OR partnership OR brand OR kontak email',
    subPaths: ['/contact', '/contact-us', '/kontak', '/partnership', '/about', '/about-us', '/media'],
    priorityKeywords: [
      'sponsor', 'sponsorship', 'partnership', 'partnerships', 'marketing',
      'brand', 'comms', 'pr@', 'event', 'collab', 'csr', 'media', 'promo'
    ],
    defaultNama: 'Tim Marketing / Sponsorship',
    defaultPosisi: 'Sponsorship Event'
  },
  kemitraan: {
    querySuffix: 'partnership OR kemitraan OR kerjasama OR business development OR kontak email',
    subPaths: ['/partnership', '/partners', '/contact', '/contact-us', '/kontak', '/about', '/business'],
    priorityKeywords: [
      'partnership', 'partnerships', 'partner', 'bd@', 'business',
      'collab', 'kerjasama', 'kemitraan', 'marketing', 'sales', 'growth'
    ],
    defaultNama: 'Tim Partnership / Business Development',
    defaultPosisi: 'Kemitraan / Partnership'
  }
};

function getModeConfig(mode = 'magang') {
  return MODE_CONFIG[mode] || MODE_CONFIG.magang;
}

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '[::1]') return true;
  // Check IPv4 private / loopback / link-local ranges
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [, a, b] = ipv4.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function isIgnoredDomain(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    const host = parsed.hostname.toLowerCase();
    if (isPrivateOrLocalHost(host)) return true;
    return IGNORED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return true;
  }
}

function isValidExtractedEmail(email) {
  const lower = email.toLowerCase();
  if (lower.length > 100) return false;
  return !JUNK_EMAIL_PARTS.some((part) => lower.includes(part));
}

function scoreEmail(email, mode = 'magang', customKeywords = null) {
  const lower = email.toLowerCase();
  const keywords = Array.isArray(customKeywords) && customKeywords.length
    ? customKeywords.map((k) => String(k).toLowerCase())
    : getModeConfig(mode).priorityKeywords;
  for (let i = 0; i < keywords.length; i++) {
    if (lower.includes(keywords[i])) return 100 - i;
  }
  if (lower.startsWith('info@') || lower.startsWith('hello@') || lower.startsWith('contact@')) {
    return 40;
  }
  return 20;
}

function extractCompanyName(html, fallbackUrl) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    const cleaned = titleMatch[1]
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .split(/\s[|\-–—]\s/)[0]
      .trim();
    if (cleaned && cleaned.length <= 60) return cleaned;
  }
  try {
    return new URL(fallbackUrl).hostname.replace(/^www\./, '');
  } catch {
    return 'Perusahaan';
  }
}

async function fetchTextWithTimeout(url, timeoutMs = 5500, maxBytes = 512 * 1024) {
  try {
    const parsed = new URL(url);
    if (isPrivateOrLocalHost(parsed.hostname)) return '';
  } catch {
    return '';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml'
      }
    });
    if (!res.ok || !res.body) return '';
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('text/html') && !ct.includes('text/plain')) return '';

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: false });
    let total = 0;
    let out = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      out += decoder.decode(value, { stream: true });
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    return out;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Searches via Serper.dev Google Search API when an API key is provided.
 */
async function searchViaSerper(query, apiKey, limit = 15) {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ q: query, gl: 'id', hl: 'id', num: Math.min(30, limit * 2) })
  });
  if (!res.ok) {
    throw new Error(`Serper API error (${res.status})`);
  }
  const data = await res.json();
  return (data.organic || []).map((item) => ({
    url: item.link,
    title: item.title || ''
  }));
}

/**
 * Searches via DuckDuckGo HTML endpoint (no API key required).
 */
async function searchViaDuckDuckGo(query) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const html = await fetchTextWithTimeout(url, 8000);
  if (!html) return [];

  const results = [];
  const linkRegex = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRegex.exec(html)) !== null) {
    let href = match[1];
    // Unwrap DuckDuckGo uddg redirect if present
    if (href.includes('uddg=')) {
      try {
        const parsed = new URL(href.startsWith('http') ? href : `https:${href}`);
        href = decodeURIComponent(parsed.searchParams.get('uddg') || href);
      } catch {}
    }
    if (href.startsWith('http')) {
      const title = match[2].replace(/<[^>]+>/g, '').trim();
      results.push({ url: href, title });
    }
  }
  return results;
}

function extractEmailsFromHtml(html, mode = 'magang', customKeywords = null) {
  if (!html) return [];
  const decoded = html.replace(/mailto:/gi, ' ');
  const matches = decoded.match(EMAIL_EXTRACT_REGEX) || [];
  const unique = Array.from(new Set(matches.map((e) => e.trim())));
  return unique
    .filter(isValidExtractedEmail)
    .sort((a, b) => scoreEmail(b, mode, customKeywords) - scoreEmail(a, mode, customKeywords));
}

function extractMetaDescription(html) {
  const match = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
  return match && match[1] ? match[1].replace(/\s+/g, ' ').trim() : '';
}

async function crawlSiteForEmails(targetUrl, fallbackTitle = '', mode = 'magang', customKeywords = null) {
  let origin = '';
  try {
    origin = new URL(targetUrl).origin;
  } catch {
    return null;
  }

  const landingHtml = await fetchTextWithTimeout(targetUrl, 6000);
  let emails = extractEmailsFromHtml(landingHtml, mode, customKeywords);
  let sourceUrl = targetUrl;

  if (!emails.length) {
    const subPaths = getModeConfig(mode).subPaths.slice(0, 3);
    const subResults = await Promise.all(
      subPaths.map(async (sub) => {
        const subUrl = `${origin}${sub}`;
        const subHtml = await fetchTextWithTimeout(subUrl, 4000);
        const found = extractEmailsFromHtml(subHtml, mode, customKeywords);
        return found.length ? { found, subUrl } : null;
      })
    );
    const hit = subResults.find(Boolean);
    if (hit) {
      emails = hit.found;
      sourceUrl = hit.subUrl;
    }
  }

  if (!emails.length) return null;

  return {
    perusahaan: extractCompanyName(landingHtml, targetUrl) || fallbackTitle,
    website: origin,
    email: emails[0],
    allEmails: emails.slice(0, 3),
    snippet: extractMetaDescription(landingHtml) || fallbackTitle,
    sourceUrl
  };
}

/**
 * Finds companies matching internship, sponsorship, or partnership criteria and extracts contact emails.
 */
async function findInternshipTargets({ mode = 'magang', posisi = '', lokasi = '', industri = '', limit = 10, serperApiKey = '' }) {
  const cfg = getModeConfig(mode);
  const maxResults = Math.max(1, Math.min(30, Number(limit) || 10));
  const queryParts = [industri || 'perusahaan', posisi, lokasi, cfg.querySuffix]
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const query = queryParts.join(' ');

  const rawResults = serperApiKey
    ? await searchViaSerper(query, serperApiKey, maxResults)
    : await searchViaDuckDuckGo(query);

  // Deduplicate by origin and skip job aggregators
  const seenOrigins = new Set();
  const candidates = [];
  for (const item of rawResults) {
    if (isIgnoredDomain(item.url)) continue;
    try {
      const origin = new URL(item.url).origin;
      if (!seenOrigins.has(origin)) {
        seenOrigins.add(origin);
        candidates.push(item);
      }
    } catch {}
    if (candidates.length >= maxResults * 2) break;
  }

  const found = [];
  const concurrency = 4;
  for (let i = 0; i < candidates.length && found.length < maxResults; i += concurrency) {
    const batch = candidates.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map((c) => crawlSiteForEmails(c.url, c.title, mode).catch(() => null))
    );
    for (const item of settled) {
      if (item && found.length < maxResults) {
        found.push({
          ...item,
          posisi: posisi || cfg.defaultPosisi,
          nama: cfg.defaultNama
        });
      }
    }
  }

  return {
    mode,
    query,
    engine: serperApiKey ? 'Serper (Google)' : 'DuckDuckGo (Gratis)',
    scannedCount: candidates.length,
    results: found
  };
}

/**
 * Universal target finder supporting multiple AI-generated search queries & dynamic priority keywords.
 */
async function findUniversalTargets({
  queries = [],
  priorityKeywords = [],
  defaultRole = 'Tim Terkait',
  topicLabel = '',
  limit = 10,
  serperApiKey = ''
}) {
  const maxResults = Math.max(1, Math.min(30, Number(limit) || 10));
  const rawResults = [];

  for (const q of queries.slice(0, 3)) {
    const list = serperApiKey
      ? await searchViaSerper(q, serperApiKey, maxResults)
      : await searchViaDuckDuckGo(q);
    rawResults.push(...list);
  }

  const seenOrigins = new Set();
  const candidates = [];
  for (const item of rawResults) {
    if (isIgnoredDomain(item.url)) continue;
    try {
      const origin = new URL(item.url).origin;
      if (!seenOrigins.has(origin)) {
        seenOrigins.add(origin);
        candidates.push(item);
      }
    } catch {}
    if (candidates.length >= maxResults * 2) break;
  }

  const found = [];
  const concurrency = 4;
  for (let i = 0; i < candidates.length && found.length < maxResults; i += concurrency) {
    const batch = candidates.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map((c) => crawlSiteForEmails(c.url, c.title, 'magang', priorityKeywords).catch(() => null))
    );
    for (const item of settled) {
      if (item && found.length < maxResults) {
        found.push({
          ...item,
          posisi: topicLabel,
          nama: defaultRole
        });
      }
    }
  }

  return {
    queries,
    engine: serperApiKey ? 'Serper (Google)' : 'DuckDuckGo (Gratis)',
    scannedCount: candidates.length,
    results: found
  };
}

module.exports = {
  findInternshipTargets,
  findUniversalTargets,
  extractEmailsFromHtml
};
