/**
 * Universal AI helper supporting DeepSeek (deepseek-chat) and Google Gemini,
 * with heuristic fallback when no API key is configured.
 */

async function postJsonWithRetry(url, headers, payload, label, { timeoutMs = 45000, retries = 1 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const err = new Error(`${label} error (${res.status}): ${errText.slice(0, 200)}`);
        err.retryable = res.status === 429 || res.status >= 500;
        throw err;
      }

      return await res.json();
    } catch (err) {
      lastErr = err;
      const retryable = err.retryable
        || err.name === 'TimeoutError'
        || err.name === 'AbortError'
        || /fetch failed|ECONNRESET|ETIMEDOUT|socket/i.test(String(err.message || ''));
      if (attempt >= retries || !retryable) throw err;
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function callDeepSeekJson(apiKey, promptText) {
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const data = await postJsonWithRetry(
    'https://api.deepseek.com/chat/completions',
    {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    {
      model,
      messages: [
        { role: 'system', content: 'Kamu adalah asisten riset & outreach. Balas HANYA dengan JSON valid.' },
        { role: 'user', content: promptText }
      ],
      temperature: 0.4,
      response_format: { type: 'json_object' }
    },
    'DeepSeek API'
  );

  const raw = data?.choices?.[0]?.message?.content || '{}';
  return JSON.parse(raw);
}

async function callGeminiJson(apiKey, promptText) {
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const data = await postJsonWithRetry(
    url,
    { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    {
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json'
      }
    },
    'Gemini API'
  );

  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  return JSON.parse(raw);
}

function resolveAiConfig({ provider = '', apiKey = '' } = {}) {
  const cleanKey = String(apiKey || '').trim();
  const envDeepSeek = (process.env.DEEPSEEK_API_KEY || '').trim();
  const envGemini = (process.env.GEMINI_API_KEY || '').trim();

  if (cleanKey) {
    // Auto-detect provider by key prefix when user pastes a key directly
    if (cleanKey.startsWith('sk-')) return { provider: 'deepseek', apiKey: cleanKey };
    if (cleanKey.startsWith('AIza')) return { provider: 'gemini', apiKey: cleanKey };
    return { provider: provider === 'gemini' ? 'gemini' : 'deepseek', apiKey: cleanKey };
  }

  if (provider === 'gemini' && envGemini) return { provider: 'gemini', apiKey: envGemini };
  if (provider === 'deepseek' && envDeepSeek) return { provider: 'deepseek', apiKey: envDeepSeek };
  if (envDeepSeek) return { provider: 'deepseek', apiKey: envDeepSeek };
  if (envGemini) return { provider: 'gemini', apiKey: envGemini };
  return { provider: '', apiKey: '' };
}

async function callAiJson(aiCfg, promptText) {
  if (aiCfg.provider === 'deepseek') {
    return callDeepSeekJson(aiCfg.apiKey, promptText);
  }
  return callGeminiJson(aiCfg.apiKey, promptText);
}

function distillSearchKeywords(text) {
  const stopWords = new Set([
    'cari', 'carikan', 'tolong', 'dong', 'bro', 'brok', 'gua', 'gw', 'saya', 'aku',
    'mau', 'ingin', 'butuh', 'yang', 'bisa', 'dapat', 'untuk', 'buat', 'dengan',
    'di', 'ke', 'dari', 'pada', 'atau', 'dan', 'juga', 'aja', 'saja', 'gitu',
    'conversi', 'konversi', 'sks', 'secara', 'langsung', 'kira', 'kirim', 'email'
  ]);
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !stopWords.has(w));
  return words.slice(0, 6).join(' ') || String(text || '').trim();
}

/**
 * Turns a free-form user goal into search queries, target email keywords, and a tailored email template.
 */
async function planUniversalCampaign(userPrompt, aiOptions = {}) {
  const cleanPrompt = String(userPrompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Masukkan instruksi atau keyword terlebih dahulu.');
  }

  const aiCfg = typeof aiOptions === 'string'
    ? resolveAiConfig({ apiKey: aiOptions })
    : resolveAiConfig(aiOptions);

  if (!aiCfg.apiKey) {
    const core = distillSearchKeywords(cleanPrompt);
    return {
      usedAi: false,
      aiProvider: null,
      searchQueries: [
        `${core} kontak email`,
        `${core} karir`
      ],
      suggestedWebsites: [],
      priorityKeywords: ['hrd', 'career', 'magang', 'intern', 'contact', 'info', 'hello', 'admin', 'marketing', 'partnership'],
      defaultRole: 'Tim Terkait',
      topicLabel: core,
      subject: `Perihal: ${core} - {{perusahaan}}`,
      body: `Halo {{nama}},\n\nPerkenalkan saya [Nama Kamu]. Saya menghubungi {{perusahaan}} terkait ${core}.\n\n{{catatan}}\n\nApabila Bapak/Ibu berkenan, saya sangat terbuka untuk berdiskusi lebih lanjut. Terima kasih atas waktu dan perhatiannya.\n\nHormat saya,\n[Nama Kamu]\n[Kontak Kamu]`
    };
  }

  const systemPrompt = `Kamu adalah asisten riset & outreach B2B/karir universal.
User ingin melakukan outreach email dengan instruksi berikut:
"${cleanPrompt}"

Tugasmu mengembalikan JSON valid dengan struktur persis berikut:
{
  "searchQueries": ["query pencarian pendek 3-5 kata dalam Bahasa Indonesia, misal 'perusahaan IT Karawang kontak email'", "query alternatif ke-2"],
  "suggestedWebsites": [
    "WAJIB isi 10-15 URL website resmi perusahaan / instansi / startup / software house / perusahaan kawasan industri NYATA di Indonesia yang relevan dengan lokasi & bidang di atas (termasuk perusahaan manufaktur/korporasi besar di kota tersebut yang punya divisi terkait, seperti IT). Contoh format: https://nikifour.co.id — HANYA website resmi perusahaan nyata, BUKAN portal loker/sosmed/berita."
  ],
  "priorityKeywords": ["kata kunci bagian email yang paling relevan diprioritaskan, misal hrd, career, recruit, talent, info, contact, admin"],
  "defaultRole": "sebutan penerima default jika nama tidak diketahui, misal Tim HRD / Tim IT / Tim Marketing",
  "topicLabel": "ringkasan singkat topik 2-5 kata",
  "subject": "Subject email profesional dengan placeholder {{perusahaan}} atau {{posisi}} jika cocok",
  "body": "Isi email dalam Bahasa Indonesia yang natural, sopan, singkat, tidak spammy, dan menggunakan placeholder {{nama}}, {{perusahaan}}, {{posisi}}, dan {{catatan}}"
}`;

  const plan = await callAiJson(aiCfg, systemPrompt);
  return {
    usedAi: true,
    aiProvider: aiCfg.provider === 'deepseek' ? 'DeepSeek' : 'Gemini',
    searchQueries: Array.isArray(plan.searchQueries) && plan.searchQueries.length
      ? plan.searchQueries.slice(0, 3)
      : [`${distillSearchKeywords(cleanPrompt)} kontak email`],
    suggestedWebsites: Array.isArray(plan.suggestedWebsites)
      ? plan.suggestedWebsites.filter((u) => /^https?:\/\//i.test(String(u || ''))).slice(0, 15)
      : [],
    priorityKeywords: Array.isArray(plan.priorityKeywords) ? plan.priorityKeywords : ['info', 'contact'],
    defaultRole: plan.defaultRole || 'Tim Terkait',
    topicLabel: plan.topicLabel || cleanPrompt,
    subject: plan.subject || `Perihal: ${cleanPrompt} - {{perusahaan}}`,
    body: plan.body || `Halo {{nama}},\n\nSaya menghubungi {{perusahaan}} terkait ${cleanPrompt}.\n\n{{catatan}}`
  };
}

/**
 * Uses AI (DeepSeek or Gemini) to filter scraped targets by relevance and generate a personalized opener ({{catatan}}).
 */
async function enrichTargetsWithAi(userPrompt, candidates, aiOptions = {}) {
  const aiCfg = typeof aiOptions === 'string'
    ? resolveAiConfig({ apiKey: aiOptions })
    : resolveAiConfig(aiOptions);

  if (!aiCfg.apiKey || !candidates.length) {
    return candidates.map((c) => ({
      ...c,
      catatan: c.snippet ? `Saya melihat profil ${c.perusahaan} dan tertarik untuk menjalin komunikasi lebih lanjut.` : ''
    }));
  }

  const compactList = candidates.map((c, idx) => ({
    idx,
    perusahaan: c.perusahaan,
    email: c.email,
    website: c.website,
    snippet: (c.snippet || '').slice(0, 220)
  }));

  const prompt = `Instruksi user: "${userPrompt}"

Berikut daftar website & email yang ditemukan:
${JSON.stringify(compactList)}

Tugasmu:
1. Evaluasi masing-masing website: HANYA buang (relevant: false) jika situs tersebut jelas merupakan situs berita, blog artikel pengertian, portal lowongan kerja, kampus, atau situs luar negeri yang sama sekali tidak bisa dihubungi untuk tujuan user. Pertahankan perusahaan resmi yang bisa menjadi target outreach (meskipun deskripsi singkatnya belum menyebut semua syarat detail seperti SKS/magang).
2. Rapikan nama perusahaan/instansi.
3. Buat 1 kalimat pembuka personal ("catatan") dalam Bahasa Indonesia berdasarkan deskripsi/website mereka.

Kembalikan JSON:
{
  "items": [
    { "idx": 0, "relevant": true, "perusahaan": "Nama Perusahaan Rapi", "catatan": "1 kalimat personal..." }
  ]
}`;

  try {
    const parsed = await callAiJson(aiCfg, prompt);
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    const byIdx = new Map(items.map((it) => [Number(it.idx), it]));

    const enriched = [];
    for (let i = 0; i < candidates.length; i++) {
      const decision = byIdx.get(i);
      if (decision && decision.relevant === false) continue;
      enriched.push({
        ...candidates[i],
        perusahaan: decision?.perusahaan || candidates[i].perusahaan,
        catatan: decision?.catatan || ''
      });
    }
    // Never return 0 if candidates existed and AI accidentally over-filtered everything
    return enriched.length ? enriched : candidates;
  } catch {
    return candidates;
  }
}

module.exports = {
  planUniversalCampaign,
  enrichTargetsWithAi,
  resolveAiConfig,
  distillSearchKeywords
};
