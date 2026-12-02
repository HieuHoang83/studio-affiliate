/**
 * tools/capture-veo3.js — mở Flow (labs.google) bằng tài khoản Veo3 của Studio, ghi MỌI request API
 * (aisandbox-pa + labs.google/fx/api) kèm body + response → data/captures/veo3-<giờ>.json
 *
 * Dùng:  cd studio && node_modules\.bin\electron … KHÔNG cần — chạy bằng node:
 *        node tools/capture-veo3.js [email]
 * Rồi trong Chrome: tạo 1 video (chọn model mới, ảnh tham chiếu, 9:16, thời lượng…) → chờ xong → tải về.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const config = require('../core/config');
const session = require('../lib/veo3-session');
const { Veo3Client } = require('../lib/veo3-client');

const email = process.argv[2] || fs.readdirSync(session.ACCOUNTS_DIR).find((d) => !d.startsWith('_'));
if (!email) { console.error('Chưa có tài khoản Veo3 trong data/.veo3-accounts'); process.exit(1); }

const OUT_DIR = config.resolveDataDir('captures');
fs.mkdirSync(OUT_DIR, { recursive: true });
const OUT = path.join(OUT_DIR, `veo3-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`);
// Flow đã chuyển sang flow.google.com → bắt mọi XHR/fetch tới domain Google, trừ log/analytics/static.
const MATCH = /(googleapis\.com|labs\.google|flow\.google\.com|google\.com\/)/i;
const NOISE = /play\.google\.com\/log|google-analytics|googletagmanager|fonts\.g|gstatic|\/_\/js\/|recaptcha|\.(js|css|woff2?|png|svg|ico)(\?|$)/i;
const SKIP_BODY = /\/media\/|:getMediaUrl|flow-content/i;        // tải file lớn → không ghi body
const cap = (s, n = 30000) => (s == null ? null : String(s).slice(0, n));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const items = [];
const flush = () => { try { fs.writeFileSync(OUT, JSON.stringify({ email, items }, null, 2)); } catch {} };

(async () => {
  const client = new Veo3Client(session.accountConfig(email));
  client._browserOpts = { headless: false, isolated: true, debugPort: 9334 };
  log('🌐 Mở Flow bằng tài khoản', email);
  await client._initBrowser(log, { headless: false });
  const page = client.page;
  const browser = client.browser || page.browser();

  // Gắn vào MỌI tab (Flow có thể mở dự án ở tab/cửa sổ khác).
  const seen = new WeakSet();
  let allCount = 0;
  function attach(p) {
    if (!p || seen.has(p)) return; seen.add(p);
    p.on('request', (req) => {
      const url = req.url();
      allCount++;
      if (!['xhr', 'fetch'].includes(req.resourceType()) || !MATCH.test(url) || NOISE.test(url) || req.method() === 'OPTIONS') return;
      const rec = { t: new Date().toISOString().slice(11, 23), method: req.method(), url, reqBody: cap(req.postData()), status: null, resBody: null };
      items.push(rec); req.__rec = rec; flush();
      log('➡️ ', req.method(), url.split('?')[0].slice(0, 120));
    });
    p.on('response', async (resp) => {
      const rec = resp.request().__rec;
      if (!rec) return;
      rec.status = resp.status();
      if (!SKIP_BODY.test(rec.url)) { try { rec.resBody = cap(await resp.text()); } catch {} }
      flush();
      log('⬅️ ', rec.status, rec.url.split('?')[0].slice(0, 120));
    });
  }
  for (const p of await browser.pages()) attach(p);
  browser.on('targetcreated', async (t) => { if (t.type() === 'page') attach(await t.page()); });
  setInterval(async () => { for (const p of await browser.pages().catch(() => [])) attach(p); }, 3000);

  await page.goto('https://flow.google.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log('goto:', e.message));
  log('✅ SẴN SÀNG — tạo 1 video trên Flow. Ghi vào:', OUT);
  setInterval(async () => {
    const ps = await browser.pages().catch(() => []);
    log(`   [${items.length}/${allCount} request] tab: ` + ps.map((p) => p.url().slice(0, 80)).join(' | '));
  }, 15000);
  setInterval(flush, 5000);
  await new Promise(() => {});
})().catch((e) => { log('❌', e.message); process.exit(1); });
