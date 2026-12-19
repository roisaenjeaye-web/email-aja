/**
 * Self-evaluation script for Email Aja optimizations.
 * Run with: npm test   (no DB / network required — pure unit + in-memory checks)
 */
const assert = require('assert');

const secretbox = require('../src/secretbox');
const { renderTemplate, textToSimpleHtml } = require('../src/template');
const { extractEmailsFromHtml, parseBingResults } = require('../src/finder');
const { distillSearchKeywords } = require('../src/ai');
const mailerJob = require('../src/mailerJob');

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}

console.log('\n[1] secretbox (AES-256-GCM)');
test('roundtrip encrypt/decrypt produces original password', () => {
  const original = 'app-password-rahasia-123!@#';
  const enc = secretbox.encryptSecret(original);
  assert.ok(enc.startsWith(secretbox.PREFIX), 'prefix missing');
  assert.ok(!enc.includes(original), 'plaintext leaked in ciphertext');
  assert.strictEqual(secretbox.decryptSecret(enc), original);
});

test('two encryptions of same plaintext produce different ciphertexts (random IV)', () => {
  const a = secretbox.encryptSecret('sama');
  const b = secretbox.encryptSecret('sama');
  assert.notStrictEqual(a, b);
  assert.strictEqual(secretbox.decryptSecret(a), secretbox.decryptSecret(b));
});

test('legacy plaintext passes through unchanged (transparent migration)', () => {
  assert.strictEqual(secretbox.decryptSecret('password-lama-plaintext'), 'password-lama-plaintext');
  assert.strictEqual(secretbox.decryptSecret(''), '');
  assert.strictEqual(secretbox.encryptSecret(''), '');
});

test('encrypting an already-encrypted value is a no-op (no double encryption)', () => {
  const once = secretbox.encryptSecret('abc');
  assert.strictEqual(secretbox.encryptSecret(once), once);
});

test('tampered ciphertext is rejected', () => {
  const enc = secretbox.encryptSecret('abc');
  const raw = Buffer.from(enc.slice(secretbox.PREFIX.length), 'base64');
  raw[raw.length - 1] ^= 0xff;
  const tampered = secretbox.PREFIX + raw.toString('base64');
  assert.throws(() => secretbox.decryptSecret(tampered), /tidak dapat didekripsi/);
});

test('wrong key (rotation) produces clear error message', () => {
  process.env.SESSION_SECRET = 'kunci-pertama';
  const enc = secretbox.encryptSecret('sangat-rahasia');
  process.env.SESSION_SECRET = 'kunci-kedua';
  assert.throws(() => secretbox.decryptSecret(enc), /Kunci SESSION_SECRET kemungkinan berubah/);
  process.env.SESSION_SECRET = 'kunci-pertama';
  assert.strictEqual(secretbox.decryptSecret(enc), 'sangat-rahasia');
  delete process.env.SESSION_SECRET;
});

console.log('\n[2] template rendering');
test('renderTemplate substitutes placeholders case-insensitively', () => {
  const out = renderTemplate('Halo {{ NAMA }} di {{perusahaan}}', { nama: 'Sinta', Perusahaan: 'PT Maju' });
  assert.strictEqual(out, 'Halo Sinta di PT Maju');
});

test('unknown placeholder is replaced with empty string', () => {
  assert.strictEqual(renderTemplate('[{{tidak_ada}}]', {}), '[]');
});

test('textToSimpleHtml escapes HTML (XSS safe for preview)', () => {
  const html = textToSimpleHtml('<script>alert(1)</script>\nbaris2');
  assert.ok(!html.includes('<script>'), 'script tag not escaped');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<br>'));
});

test('auto-infers HRD/person name & company from recipient email when missing', () => {
  const out1 = renderTemplate('Halo {{nama}} di {{perusahaan}}', { email: 'hrd@nikifour.co.id' });
  assert.strictEqual(out1, 'Halo Tim HRD / Rekrutmen di Nikifour');
  const out2 = renderTemplate('Halo {{nama}} di {{perusahaan}}', { email: 'sinta.dewi@gmail.com' });
  assert.strictEqual(out2, 'Halo Sinta Dewi di Perusahaan Bapak/Ibu');
  const out3 = renderTemplate('{{posisi|Magang}} - {{posisi}}', { email: 'hrd@a.com', posisi: '' });
  assert.strictEqual(out3, 'Magang - yang tersedia');
});

console.log('\n[3] crawler email extraction');
test('extracts plain, mailto, HTML-entity and obfuscated emails', () => {
  const html = `
    Hubungi hrd@perusahaan.co.id atau info&#64;contoh.com
    <a href="mailto:career@startup.id">career@startup.id</a>
    Kontak: rekrutmen [at] korporasi [dot] com
    Spam: no-reply@duckduckgo.com dan wixpress@example.com
  `;
  const emails = extractEmailsFromHtml(html, 'magang');
  assert.ok(emails.includes('hrd@perusahaan.co.id'), 'plain missing');
  assert.ok(emails.includes('info@contoh.com'), 'html entity missing');
  assert.ok(emails.includes('career@startup.id'), 'mailto missing');
  assert.ok(emails.includes('rekrutmen@korporasi.com'), 'obfuscated missing');
  assert.ok(!emails.some((e) => e.includes('wixpress')), 'junk filter not applied');
});

test('hrd/career emails ranked above generic emails for magang mode', () => {
  const emails = extractEmailsFromHtml('info@a.com, hrd@a.com, career@a.com', 'magang');
  assert.strictEqual(emails[0] === 'hrd@a.com' || emails[0] === 'career@a.com', true, `got order: ${emails.join(',')}`);
  assert.strictEqual(emails[emails.length - 1], 'info@a.com');
});

test('deduplicates emails found in multiple formats', () => {
  const emails = extractEmailsFromHtml('HRD@A.com hrd@a.com <a href="mailto:hrd@a.com">x</a>', 'magang');
  assert.strictEqual(emails.filter((e) => e === 'hrd@a.com').length, 1);
});

test('distillSearchKeywords strips Indonesian filler words', () => {
  const core = distillSearchKeywords('cari perusahaan yang bisa magang it di karawang yang bisa conversi sks');
  assert.strictEqual(core, 'perusahaan magang it karawang');
});

test('parseBingResults decodes base64 ck/a links and direct URLs', () => {
  const encoded = 'a1' + Buffer.from('https://nikifour.co.id/kontak', 'utf8').toString('base64');
  const html = `<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;u=${encoded}">PT Niki Four</a></h2></li>`;
  const parsed = parseBingResults(html);
  assert.strictEqual(parsed.length, 1);
  assert.strictEqual(parsed[0].url, 'https://nikifour.co.id/kontak');
  assert.strictEqual(parsed[0].title, 'PT Niki Four');
});

(async () => {
  console.log('\n[4] mailerJob multi-user isolation & sender failover');
  const recipients = [
    { email: 'a@contoh.com', nama: 'A', perusahaan: 'PT A' },
    { email: 'b@contoh.com', nama: 'B', perusahaan: 'PT B' },
    { email: 'c@contoh.com', nama: 'C', perusahaan: 'PT C' }
  ];
  const base = {
    smtpConfig: { host: 'smtp.invalid', port: 587, user: 'u@x.com', pass: 'p' },
    subject: 'Halo {{nama}}',
    body: 'Isi untuk {{perusahaan}}',
    recipients,
    dryRun: true,
    delaySeconds: 0,
    jitterSeconds: 0
  };

  await testAsync('idle status for a user that never sent anything', async () => {
    assert.strictEqual(mailerJob.getStatus(999).status, 'idle');
    assert.strictEqual(mailerJob.isRunning(999), false);
  });

  await testAsync('empty recipient list is rejected', async () => {
    assert.throws(() => mailerJob.startJob({ ...base, userId: 50, recipients: [] }), /kosong/i);
  });

  await testAsync('two users can run jobs concurrently and stay isolated', async () => {
    const idA = mailerJob.startJob({ ...base, userId: 101 });
    const idB = mailerJob.startJob({ ...base, userId: 102 });
    assert.notStrictEqual(idA, idB);
    assert.strictEqual(mailerJob.isRunning(101), true);
    assert.strictEqual(mailerJob.isRunning(102), true);
    assert.strictEqual(mailerJob.isRunning(103), false);
    assert.throws(() => mailerJob.startJob({ ...base, userId: 101 }), /berjalan/i, 'same user must not start 2 jobs');

    assert.strictEqual(mailerJob.cancel(101), true);
    assert.strictEqual(mailerJob.cancel(103), false, 'user 103 has no job');

    // wait for both to settle
    for (let i = 0; i < 60; i++) {
      if (!mailerJob.isRunning(101) && !mailerJob.isRunning(102)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.strictEqual(mailerJob.cancel(101), false, 'cancel after job finished returns false');
    const jobA = mailerJob.getStatus(101);
    const jobB = mailerJob.getStatus(102);
    assert.strictEqual(jobA.status, 'cancelled');
    assert.strictEqual(jobB.status, 'completed');
    assert.strictEqual(jobB.sent, 3, 'user 102 must receive all 3');
    assert.strictEqual(jobB.logs.length, 3);
    assert.ok(jobB.logs.every((l) => l.status === 'sent'));
    assert.strictEqual(mailerJob.getStatus(103).status, 'idle');
  });

  console.log('\n[5] Performance optimizations (pooled SMTP, job pruning, TiDB cache)');
  const { createTransporter } = require('../src/smtp');
  const db = require('../src/db');

  await testAsync('createTransporter supports pooled mode cleanly and closes', async () => {
    const plain = createTransporter({ host: 'smtp.invalid', port: 587, user: 'u', pass: 'p' });
    const pooled = createTransporter({ host: 'smtp.invalid', port: 587, user: 'u', pass: 'p' }, { pooled: true });
    assert.ok(!plain.options?.pool, 'default transporter should not pool');
    assert.strictEqual(pooled.options?.pool, true, 'pooled transporter must enable pool=true');
    assert.strictEqual(pooled.options?.maxConnections, 1);
    plain.close();
    pooled.close();
  });

  await testAsync('mailerJob._pruneOldJobs removes stale finished entries only', async () => {
    mailerJob.jobs.set('__stale_user__', {
      job: { status: 'completed', finishedAt: new Date(Date.now() - 10_000).toISOString(), logs: [] }
    });
    mailerJob.jobs.set('__fresh_user__', {
      job: { status: 'completed', finishedAt: new Date().toISOString(), logs: [] }
    });
    mailerJob._pruneOldJobs(1000);
    assert.strictEqual(mailerJob.jobs.has('__stale_user__'), false);
    assert.strictEqual(mailerJob.jobs.has('__fresh_user__'), true);
    mailerJob.jobs.delete('__fresh_user__');
  });

  await testAsync('TiDBStore getSetting/countUsers caches reads and invalidates on write', async () => {
    const origPool = db.pool;
    let queries = 0;
    db._settingCache.clear();
    db._userCountCache = null;
    db.pool = {
      query: async (sql) => {
        queries += 1;
        if (sql.includes('app_settings') && sql.startsWith('SELECT')) {
          return [[{ setting_value: '1' }]];
        }
        if (sql.includes('COUNT(*) AS cnt FROM users')) {
          return [[{ cnt: 4 }]];
        }
        return [{ insertId: 1 }];
      }
    };
    try {
      assert.strictEqual(await db.getSetting('registration_enabled', '1'), '1');
      assert.strictEqual(await db.getSetting('registration_enabled', '1'), '1');
      assert.strictEqual(queries, 1, 'second getSetting should hit cache');

      await db.setSetting('registration_enabled', '0');
      assert.strictEqual(await db.getSetting('registration_enabled', '1'), '0', 'setSetting updates cache');
      assert.strictEqual(queries, 2, 'getSetting after setSetting must not hit DB');

      assert.strictEqual(await db.countUsers(), 4);
      assert.strictEqual(await db.countUsers(), 4);
      assert.strictEqual(queries, 3, 'second countUsers should hit cache');
    } finally {
      db._settingCache.clear();
      db._userCountCache = null;
      db.pool = origPool;
    }
  });

  console.log('\n=== SUMMARY ===');
  const failed = results.filter((r) => !r.ok);
  console.log(`Total: ${results.length} | Passed: ${results.length - failed.length} | Failed: ${failed.length}`);
  if (failed.length) {
    for (const f of failed) console.log(`  - ${f.name}: ${f.error}`);
    process.exit(1);
  }
  console.log('Semua self-eval lulus.');
})();
