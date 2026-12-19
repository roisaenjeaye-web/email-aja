/**
 * End-to-end HTTP smoke test in local mode (no TiDB).
 * Spawns server.js on port 3999, exercises API endpoints, then kills it.
 * Run with: node scripts/smoke-http.js
 */
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;

const checks = [];
function check(name, cond, detail = '') {
  checks.push({ name, ok: Boolean(cond) });
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail && !cond ? ` -> ${detail}` : ''}`);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHealth(retries = 40) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch (_) {}
    await wait(250);
  }
  return false;
}

(async () => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), TIDB_HOST: '', TIDB_USER: '', APP_PIN: '', NODE_ENV: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += d.toString(); });
  child.stderr.on('data', (d) => { serverLog += d.toString(); });

  try {
    const up = await waitForHealth();
    if (!up) throw new Error(`Server tidak siap. Log:\n${serverLog}`);

    // 1. Static page carries new UI hooks + gzip & static Cache-Control headers
    const htmlRes = await fetch(`${BASE}/`, { headers: { 'Accept-Encoding': 'gzip' } });
    const html = await htmlRes.text();
    check('index.html berisi #authNotice & #attachmentLabel', html.includes('id="authNotice"') && html.includes('id="attachmentLabel"'));
    check('index.html terkompresi gzip', htmlRes.headers.get('content-encoding') === 'gzip', htmlRes.headers.get('content-encoding') || 'none');
    check('index.html memuat app.js?v= dengan defer + preload', /<script src="\/app\.js\?v=[^"]+" defer><\/script>/.test(html) && /<link rel="preload" href="\/app\.js\?v=[^"]+" as="script"/.test(html));

    const jsRes = await fetch(`${BASE}/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    const jsBody = await jsRes.text();
    check('/app.js gzip + cache lokal no-cache', jsRes.ok && jsBody.includes('scheduleEstimate') && jsRes.headers.get('content-encoding') === 'gzip' && jsRes.headers.get('cache-control') === 'no-cache', `enc=${jsRes.headers.get('content-encoding')} cc=${jsRes.headers.get('cache-control')}`);

    const swRes = await fetch(`${BASE}/sw.js`);
    await swRes.text();
    check('/sw.js memakai Cache-Control: no-store', swRes.headers.get('cache-control') === 'no-store', swRes.headers.get('cache-control') || 'none');

    // 2. Health endpoint
    const health = await (await fetch(`${BASE}/api/health`)).json();
    check('GET /api/health ok & mode lokal', health.ok === true && health.isVercel === false);
    check('health melaporkan enkripsi smtp', /aes-256-gcm/.test(health.smtpSecrets || ''), health.smtpSecrets);

    // 3. Auth status
    const status = await (await fetch(`${BASE}/api/auth/status`)).json();
    check('auth/status limit lampiran lokal 15MB', status.attachmentLimits?.maxFileBytes === 15 * 1024 * 1024, JSON.stringify(status.attachmentLimits));
    check('auth/status punya autoCloseRegistration', status.autoCloseRegistration === true);

    // 4. Cache-Control no-store on /api
    const apiRes = await fetch(`${BASE}/api/presets`);
    check('API mengirim Cache-Control: no-store', (apiRes.headers.get('cache-control') || '').includes('no-store'));

    // 5. parse-csv via JSON text (dedupe + invalid filtered)
    const csvText = 'email,nama,perusahaan\nhrd@a.com,Ani,PT A\nHRD@a.com,Duplikat,PT A\ncareer@b.co.id,Budi,PT B\nnot-an-email,X,Y';
    const parsed = await (await fetch(`${BASE}/api/parse-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: csvText })
    })).json();
    check('parse-csv text: 2 unik, 1 duplikat, 1 invalid dibuang', parsed.ok && parsed.count === 2 && parsed.duplicatesRemoved === 1, JSON.stringify(parsed));

    // 6. parse-csv via multipart file upload (diskStorage -> file.path)
    const csvBlob = new Blob(['email,nama\nfile1@x.com,Satu\nfile2@y.com,Dua\n'], { type: 'text/csv' });
    const fd = new FormData();
    fd.append('file', csvBlob, 'target.csv');
    const parsedFile = await (await fetch(`${BASE}/api/parse-csv`, { method: 'POST', body: fd })).json();
    check('parse-csv upload file: 2 target', parsedFile.ok && parsedFile.count === 2, JSON.stringify(parsedFile));

    // 6b. parse-csv freeform ("PT - email", "Nama <email>", multiple emails/line) & Excel TSV
    const freeText = 'PT Maju Jaya - hrd@maju.co.id\nIbu Sinta <sinta@startup.id>\na@x.com; b@y.com\nhrd@maju.co.id';
    const parsedFree = await (await fetch(`${BASE}/api/parse-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: freeText })
    })).json();
    check('parse-csv freeform: 4 unik, 1 duplikat, perusahaan terbaca', parsedFree.ok && parsedFree.count === 4 && parsedFree.duplicatesRemoved === 1 && parsedFree.recipients[0]?.perusahaan === 'PT Maju Jaya', JSON.stringify(parsedFree));

    const tsvText = 'email\tnama\tperusahaan\nhrd@tsv.id\tBudi\tPT TSV';
    const parsedTsv = await (await fetch(`${BASE}/api/parse-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: tsvText })
    })).json();
    check('parse-csv Excel TSV header: terbaca rapi', parsedTsv.ok && parsedTsv.count === 1 && parsedTsv.recipients[0]?.perusahaan === 'PT TSV', JSON.stringify(parsedTsv));

    // 7. Dry-run bulk job (in-memory queue, no TiDB)
    const jobForm = new FormData();
    jobForm.append('smtpConfig', JSON.stringify({ host: 'smtp.invalid', port: 587, user: 'u@x.com', pass: 'p' }));
    jobForm.append('subject', 'Halo {{nama}}');
    jobForm.append('body', 'Untuk {{perusahaan}}');
    jobForm.append('recipients', JSON.stringify([
      { email: 'a@contoh.com', nama: 'A', perusahaan: 'PT A' },
      { email: 'b@contoh.com', nama: 'B', perusahaan: 'PT B' },
      { email: 'c@contoh.com', nama: 'C', perusahaan: 'PT C' }
    ]));
    jobForm.append('dryRun', 'true');
    jobForm.append('delaySeconds', '0');
    jobForm.append('jitterSeconds', '0');
    const started = await (await fetch(`${BASE}/api/start-job`, { method: 'POST', body: jobForm })).json();
    check('POST /api/start-job dry-run diterima', started.ok && Boolean(started.jobId), JSON.stringify(started));

    let job = null;
    for (let i = 0; i < 40; i++) {
      await wait(100);
      const s = await (await fetch(`${BASE}/api/job-status`)).json();
      job = s.job;
      if (job && job.status !== 'running') break;
    }
    check('job dry-run selesai dengan 3 terkirim', job?.status === 'completed' && job?.sent === 3 && job?.failed === 0, JSON.stringify(job && { status: job.status, sent: job.sent, failed: job.failed }));
    check('job log berisi 3 entri', Array.isArray(job?.logs) && job.logs.length === 3);

    // 8. Invalid recipient emails are filtered in start-job
    const jobForm2 = new FormData();
    jobForm2.append('smtpConfig', JSON.stringify({ host: 'smtp.invalid', port: 587, user: 'u@x.com', pass: 'p' }));
    jobForm2.append('subject', 'Test');
    jobForm2.append('body', 'Isi');
    jobForm2.append('recipients', JSON.stringify([{ email: 'bukan-email' }, { email: '' }]));
    jobForm2.append('dryRun', 'true');
    const badJob = await (await fetch(`${BASE}/api/start-job`, { method: 'POST', body: jobForm2 })).json();
    check('recipient invalid ditolak dengan pesan jelas', badJob.ok === false && /valid/i.test(badJob.error || ''), JSON.stringify(badJob));

    // 9. Oversized attachment rejected as JSON 413 (server-side guard)
    const big = Buffer.alloc(16 * 1024 * 1024, 97);
    const bigForm = new FormData();
    bigForm.append('attachments', new Blob([big], { type: 'application/pdf' }), 'besar.pdf');
    bigForm.append('smtpConfig', JSON.stringify({ host: 'smtp.invalid', port: 587, user: 'u@x.com', pass: 'p' }));
    bigForm.append('testEmail', 'test@contoh.com');
    bigForm.append('subject', 'Test');
    bigForm.append('body', 'Isi');
    const bigRes = await fetch(`${BASE}/api/send-test`, { method: 'POST', body: bigForm });
    let bigData = {};
    try { bigData = await bigRes.json(); } catch (_) {}
    check('lampiran 16MB ditolak 413 + JSON', bigRes.status === 413 && bigData.ok === false && /batas/i.test(bigData.error || ''), `status=${bigRes.status} body=${JSON.stringify(bigData).slice(0, 120)}`);

    // 10. Malformed JSON returns JSON 400 (not HTML stack trace)
    const badJson = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":' });
    let badJsonBody = {};
    try { badJsonBody = await badJson.json(); } catch (_) {}
    check('JSON rusak ditangani rapi (400 JSON)', badJson.status === 400 && badJsonBody.ok === false, `status=${badJson.status} body=${JSON.stringify(badJsonBody)}`);
  } catch (err) {
    check('smoke test tanpa exception', false, err.message);
  } finally {
    child.kill();
  }

  const failed = checks.filter((c) => !c.ok);
  console.log(`\nSMOKE SUMMARY: ${checks.length - failed.length}/${checks.length} lulus`);
  process.exit(failed.length ? 1 : 0);
})();
