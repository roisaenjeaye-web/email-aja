const EMAIL_EXTRACT_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const IGNORED_DOMAINS = [
  'linkedin.com', 'jobstreet.co.id', 'jobstreet.com', 'glints.com',
  'kalibrr.com', 'indeed.com', 'glassdoor.com', 'karir.com',
  'kitalulus.com', 'dealls.com', 'pintarnya.com', 'loker.id',
  'instagram.com', 'facebook.com', 'twitter.com', 'x.com',
  'youtube.com', 'tiktok.com', 'wikipedia.org', 'github.com',
  'medium.com', 'duckduckgo.com', 'google.com', 'bing.com',
  'microsoft.com', 'whatsapp.com', 'apple.com', 'adobe.com',
  'banpt.or.id', 'ahu.go.id', 'rumahweb.com', 'slideshare.net',
  'scribd.com', 'academia.edu', 'blogspot.com', 'wordpress.com',
  'kompas.com', 'detik.com', 'tribunnews.com', 'kumparan.com',
  'idntimes.com', 'allrecipes.com', 'cookpad.com', 'resepkoki.id'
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

function decodeBasicHtmlEntities(text) {
  return String(text || '')
    .replace(/&#0*64;|&#x0*40;|&commat;/gi, '@')
    .replace(/&#0*46;|&#x0*2e;|&period;/gi, '.')
    .replace(/&nbsp;/gi, ' ');
}

/**
 * Recovers emails written in human obfuscated form, e.g. "hrd [at] company [dot] com".
 */
function extractObfuscatedEmails(text) {
  const out = [];
  const re = /([a-z0-9._%+-]{2,})\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|\s+at\s+)\s*([a-z0-9-]+(?:\.[a-z0-9-]+)*)\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\s+dot\s+)\s*([a-z]{2,10})/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    out.push(`${match[1]}@${match[2]}.${match[3]}`);
  }
  return out;
}

const CONTACT_LINK_HINT = /(contact|kontak|hubungi|career|karir|karier|recruit|rekrut|hiring|loker|lowongan|about|tentang|profil|team|partnership|partner|kemitraan|collab|media|press|pers|impressum|legal)/i;
const SKIP_LINK_EXT = /\.(pdf|jpg|jpeg|png|gif|svg|webp|css|js|zip|rar|mp4|mp3|ico|xml|json)(\?|$)/i;

/**
 * Finds same-origin contact / career / about pages worth crawling next.
 */
function extractCandidateLinks(html, baseUrl, max = 4) {
  if (!html) return [];
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const found = [];
  const seen = new Set();
  const regex = /<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = regex.exec(html)) !== null) {
    const rawHref = match[1].trim();
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) continue;
    let abs;
    try {
      abs = new URL(rawHref, base);
    } catch {
      continue;
    }
    if (abs.origin !== base.origin) continue;
    if (!/^https?:$/.test(abs.protocol)) continue;
    if (SKIP_LINK_EXT.test(abs.pathname)) continue;
    if (abs.pathname === base.pathname && !abs.search) continue;

    const label = match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!CONTACT_LINK_HINT.test(`${abs.pathname} ${label}`)) continue;

    const key = `${abs.origin}${abs.pathname}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(abs.toString());
    if (found.length >= max) break;
  }
  return found;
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

const PAGE_CACHE_TTL_MS = 5 * 60 * 1000;
const PAGE_CACHE_MAX = 300;
const pageCache = new Map();

function cacheGet(url) {
  const hit = pageCache.get(url);
  if (!hit) return null;
  if (Date.now() - hit.ts > PAGE_CACHE_TTL_MS) {
    pageCache.delete(url);
    return null;
  }
  return hit.value;
}

function cacheSet(url, value) {
  if (!value) return;
  if (pageCache.size >= PAGE_CACHE_MAX) {
    pageCache.delete(pageCache.keys().next().value);
  }
  pageCache.set(url, { ts: Date.now(), value });
}

async function fetchTextUncached(url, timeoutMs = 5500, maxBytes = 512 * 1024) {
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
        await reader.cancel().catch(() => { });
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

async function fetchTextWithTimeout(url, timeoutMs = 5500, maxBytes = 512 * 1024) {
  const cached = cacheGet(url);
  if (cached !== null) return cached;
  const text = await fetchTextUncached(url, timeoutMs, maxBytes);
  if (text) cacheSet(url, text);
  return text;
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

let lastDdgCallAt = 0;

function unwrapDdgHref(href) {
  let out = String(href || '').replace(/&amp;/g, '&');
  if (out.includes('uddg=')) {
    try {
      const parsed = new URL(out.startsWith('http') ? out : `https:${out}`);
      out = decodeURIComponent(parsed.searchParams.get('uddg') || out);
    } catch { }
  }
  return out;
}

/**
 * Generic DuckDuckGo result parser that works for both the HTML and Lite endpoints.
 */
function parseDdgResults(html, max = 20) {
  if (!html) return [];
  const results = [];
  const seen = new Set();
  const linkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRegex.exec(html)) !== null && results.length < max) {
    const href = unwrapDdgHref(match[1]);
    if (!/^https?:\/\//i.test(href)) continue;
    let host = '';
    try {
      host = new URL(href).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (/(^|\.)duckduckgo\.com$/.test(host)) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    const title = match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    results.push({ url: href, title });
  }
  return results;
}

function parseBingResults(html, max = 20) {
  if (!html) return [];
  const results = [];
  const seen = new Set();
  const regex = /<li class="b_algo"[\s\S]*?<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = regex.exec(html)) !== null && results.length < max) {
    let href = String(match[1] || '').replace(/&amp;/g, '&');
    if (href.includes('bing.com/ck/a') && href.includes('u=')) {
      try {
        const uParam = new URL(href).searchParams.get('u') || '';
        if (uParam.startsWith('a1')) {
          href = Buffer.from(uParam.slice(2), 'base64').toString('utf8');
        }
      } catch { }
    }
    if (!/^https?:\/\//i.test(href) || seen.has(href)) continue;
    seen.add(href);
    const title = match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    results.push({ url: href, title });
  }
  return results;
}

async function searchViaBing(query) {
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}`;
  const html = await fetchTextUncached(url, 5000);
  const parsed = parseBingResults(html);
  // Filter out generic global noise when Bing serves non-regional results
  const tokens = String(query || '').toLowerCase().split(/\s+/).filter((w) => w.length >= 4 && !['kontak', 'email', 'karir', 'perusahaan'].includes(w));
  if (!tokens.length) return parsed;
  return parsed.filter((item) => {
    const hay = `${item.url} ${item.title}`.toLowerCase();
    return hay.includes('.id') || tokens.some((t) => hay.includes(t));
  });
}

/**
 * Searches via DuckDuckGo (HTML + Lite), falling back to Bing when DDG blocks cloud IPs.
 */
async function searchViaDuckDuckGo(query) {
  const endpoints = [
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`
  ];

  for (const url of endpoints) {
    const wait = Math.max(0, 900 - (Date.now() - lastDdgCallAt));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastDdgCallAt = Date.now();

    const html = await fetchTextWithTimeout(url, 6000);
    const results = parseDdgResults(html);
    if (results.length) return { results, engine: 'DuckDuckGo (Gratis)' };
  }

  // Fallback to Bing HTML if DuckDuckGo blocked or returned 0 results
  const bingResults = await searchViaBing(query);
  if (bingResults.length) return { results: bingResults, engine: 'Bing (Gratis)' };

  return { results: [], engine: 'DuckDuckGo/Bing (Gratis)' };
}

function extractEmailsFromHtml(html, mode = 'magang', customKeywords = null) {
  if (!html) return [];
  const decoded = decodeBasicHtmlEntities(html.replace(/mailto:/gi, ' '));
  const matches = decoded.match(EMAIL_EXTRACT_REGEX) || [];
  const obfuscated = extractObfuscatedEmails(decoded);
  const unique = Array.from(
    new Set([...matches, ...obfuscated].map((e) => e.trim().replace(/^[.,;:]+|[.,;:]+$/g, '')))
  );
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

  const landingHtml = await fetchTextWithTimeout(targetUrl, 4500);
  const collected = new Map(); // lowercased email -> source URL where it was found
  const addEmails = (list, url) => {
    for (const email of list) {
      const key = email.toLowerCase();
      if (!collected.has(key)) collected.set(key, url);
    }
  };
  addEmails(extractEmailsFromHtml(landingHtml, mode, customKeywords), targetUrl);

  // Follow discovered contact/career/about links; fall back to mode default paths when landing has no email
  const discovered = extractCandidateLinks(landingHtml, targetUrl, 4);
  const defaultSubUrls = getModeConfig(mode).subPaths.slice(0, 3).map((p) => `${origin}${p}`);
  const maxExtraPages = collected.size ? 2 : 4;
  const extraUrls = Array.from(new Set([...discovered, ...defaultSubUrls]))
    .filter((u) => u !== targetUrl)
    .slice(0, maxExtraPages);

  if (extraUrls.length) {
    const subResults = await Promise.all(
      extraUrls.map(async (subUrl) => {
        const subHtml = await fetchTextWithTimeout(subUrl, 3500);
        return { subUrl, found: extractEmailsFromHtml(subHtml, mode, customKeywords) };
      })
    );
    for (const r of subResults) addEmails(r.found, r.subUrl);
  }

  if (!collected.size) return null;

  const emails = Array.from(collected.keys()).sort(
    (a, b) => scoreEmail(b, mode, customKeywords) - scoreEmail(a, mode, customKeywords)
  );
  const sourceUrl = collected.get(emails[0]) || targetUrl;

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

  let engineLabel = serperApiKey ? 'Serper (Google)' : 'DuckDuckGo (Gratis)';
  let rawResults = [];
  if (serperApiKey) {
    rawResults = await searchViaSerper(query, serperApiKey, maxResults);
  } else {
    const free = await searchViaDuckDuckGo(query);
    rawResults = free.results;
    engineLabel = free.engine;
  }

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
    } catch { }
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
    engine: engineLabel,
    scannedCount: candidates.length,
    searchBlocked: !serperApiKey && candidates.length === 0,
    results: found
  };
}

/**
 * Universal target finder supporting multiple AI-generated search queries & dynamic priority keywords.
 */
async function findUniversalTargets({
  queries = [],
  suggestedWebsites = [],
  priorityKeywords = [],
  defaultRole = 'Tim Terkait',
  topicLabel = '',
  limit = 10,
  serperApiKey = ''
}) {
  const maxResults = Math.max(1, Math.min(30, Number(limit) || 10));
  const rawResults = [];
  let engineLabel = serperApiKey ? 'Serper (Google)' : 'DuckDuckGo (Gratis)';

  // Prioritize AI-suggested verified domain candidates first when no Serper key is given
  if (!serperApiKey && Array.isArray(suggestedWebsites) && suggestedWebsites.length) {
    for (const siteUrl of suggestedWebsites) {
      rawResults.push({ url: siteUrl, title: '' });
    }
    engineLabel = 'AI + Web Crawler';
  }

  for (const q of queries.slice(0, 2)) {
    if (serperApiKey) {
      const list = await searchViaSerper(q, serperApiKey, maxResults);
      rawResults.push(...list);
    } else if (rawResults.length < maxResults) {
      const free = await searchViaDuckDuckGo(q);
      rawResults.push(...free.results);
      if (free.results.length) {
        engineLabel = suggestedWebsites?.length ? `AI + ${free.engine}` : free.engine;
      }
    }
  }

  if (serperApiKey && Array.isArray(suggestedWebsites)) {
    for (const siteUrl of suggestedWebsites) {
      rawResults.push({ url: siteUrl, title: '' });
    }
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
    } catch { }
    if (candidates.length >= maxResults * 2) break;
  }

  const found = [];
  const concurrency = 6;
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
    engine: engineLabel,
    scannedCount: candidates.length,
    searchBlocked: !serperApiKey && candidates.length === 0,
    results: found
  };
}

module.exports = {
  findInternshipTargets,
  findUniversalTargets,
  extractEmailsFromHtml,
  parseBingResults
};
