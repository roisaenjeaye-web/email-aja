/**
 * Universal AI helper using Google Gemini API (or fallback heuristic when no API key is set).
 */

async function callGeminiJson(apiKey, promptText) {
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json'
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  return JSON.parse(raw);
}

/**
 * Turns a free-form user goal into search queries, target email keywords, and a tailored email template.
 */
async function planUniversalCampaign(userPrompt, geminiApiKey = '') {
  const cleanPrompt = String(userPrompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Masukkan instruksi atau keyword terlebih dahulu.');
  }

  if (!geminiApiKey) {
    return {
      usedAi: false,
      searchQueries: [
        `${cleanPrompt} kontak email`,
        `${cleanPrompt} contact email`
      ],
      priorityKeywords: ['contact', 'info', 'hello', 'admin', 'hrd', 'career', 'marketing', 'partnership', 'support'],
      defaultRole: 'Tim Terkait',
      topicLabel: cleanPrompt,
      subject: `Perihal: ${cleanPrompt} - {{perusahaan}}`,
      body: `Halo {{nama}},\n\nPerkenalkan saya [Nama Kamu]. Saya menghubungi {{perusahaan}} terkait: ${cleanPrompt}.\n\n{{catatan}}\n\nApabila Bapak/Ibu berkenan, saya sangat terbuka untuk berdiskusi lebih lanjut. Terima kasih atas waktu dan perhatiannya.\n\nHormat saya,\n[Nama Kamu]\n[Kontak Kamu]`
    };
  }

  const systemPrompt = `Kamu adalah asisten riset & outreach B2B/karir universal.
User ingin melakukan outreach email dengan instruksi berikut:
"${cleanPrompt}"

Tugasmu mengembalikan JSON valid dengan struktur persis berikut:
{
  "searchQueries": ["query pencarian google/duckduckgo ke-1 yang spesifik untuk menemukan website target asli (bukan portal lowongan/sosmed)", "query ke-2"],
  "priorityKeywords": ["kata kunci bagian email yang paling relevan diprioritaskan, misal hrd, career, marketing, partnership, sales, info, admin"],
  "defaultRole": "sebutan penerima default jika nama tidak diketahui, misal Tim HRD / Tim Marketing / Pemilik Usaha",
  "topicLabel": "ringkasan singkat topik 2-5 kata",
  "subject": "Subject email profesional dengan placeholder {{perusahaan}} atau {{posisi}} jika cocok",
  "body": "Isi email dalam Bahasa Indonesia yang natural, sopan, singkat, tidak spammy, dan menggunakan placeholder {{nama}}, {{perusahaan}}, {{posisi}}, dan {{catatan}}"
}`;

  const plan = await callGeminiJson(geminiApiKey, systemPrompt);
  return {
    usedAi: true,
    searchQueries: Array.isArray(plan.searchQueries) && plan.searchQueries.length
      ? plan.searchQueries.slice(0, 3)
      : [`${cleanPrompt} kontak email`],
    priorityKeywords: Array.isArray(plan.priorityKeywords) ? plan.priorityKeywords : ['info', 'contact'],
    defaultRole: plan.defaultRole || 'Tim Terkait',
    topicLabel: plan.topicLabel || cleanPrompt,
    subject: plan.subject || `Perihal: ${cleanPrompt} - {{perusahaan}}`,
    body: plan.body || `Halo {{nama}},\n\nSaya menghubungi {{perusahaan}} terkait ${cleanPrompt}.\n\n{{catatan}}`
  };
}

/**
 * Uses Gemini to filter scraped targets by relevance and generate a personalized 1-sentence opener ({{catatan}}).
 */
async function enrichTargetsWithAi(userPrompt, candidates, geminiApiKey = '') {
  if (!geminiApiKey || !candidates.length) {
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
1. Evaluasi apakah masing-masing website relevan dengan instruksi user (buang jika itu situs berita, blog umum, portal lowongan, atau jelas tidak nyambung).
2. Rapikan nama perusahaan/instansi.
3. Buat 1 kalimat pembuka personal ("catatan") dalam Bahasa Indonesia berdasarkan deskripsi/website mereka.

Kembalikan JSON:
{
  "items": [
    { "idx": 0, "relevant": true, "perusahaan": "Nama Perusahaan Rapi", "catatan": "1 kalimat personal..." }
  ]
}`;

  try {
    const parsed = await callGeminiJson(geminiApiKey, prompt);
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
    return enriched;
  } catch {
    return candidates;
  }
}

module.exports = {
  planUniversalCampaign,
  enrichTargetsWithAi
};
