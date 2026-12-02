/**
 * kikivoice.js — đổi giọng video bằng kikivoice.ai (AI Voice Changer).
 *
 * Gọi thẳng API như Veo3:
 *   - Node gọi thẳng: create-voice, upload (custom-voice-upload / file-upload.kikivoice.ai — không có Cloudflare),
 *     tải mp3 kết quả (kikivoice-file.com).
 *   - kikivoice.ai/jsapi/* nằm sau Cloudflare (chặn Node theo dấu TLS, kể cả có cookie) → gọi qua 1 tab Chrome
 *     (profile .kikivoice-profile) bằng page.evaluate(fetch). Chỉ là các call JSON nhỏ.
 *
 * Luồng: get-cloning-file-sig → create-voice → check-vc-source-upload → upload
 *        → create-new-vc-task (Geetest lần đầu theo IP) → poll get-vc-task-status → tải mp3 → ghép ffmpeg.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const puppeteer = require('puppeteer-core');
const config = require('../core/config');

const BASE = 'https://kikivoice.ai';
const PROFILE = config.resolveDataDir('.kikivoice-profile');

/** Lỗi cần người dùng xác minh Cloudflare/Geetest (UI mở Chrome để họ bấm). */
function verifyError(msg) { const e = new Error(msg); e.code = 'KIKI_VERIFY'; return e; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ff(args) {
  const r = spawnSync(config.FFMPEG, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg lỗi: ' + (r.stderr || '').slice(-400));
}
function probeDuration(p) {
  return Number(spawnSync(config.FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], { encoding: 'utf8' }).stdout) || 0;
}

/** Phiên jsapi qua Chrome (chỉ dùng cho kikivoice.ai/jsapi/*). */
async function openSession({ headless = false, onLog, waitSec = 120, gotoMs = 90000 }) {
  const browser = await puppeteer.launch({
    executablePath: config.CHROME_PATH, headless, userDataDir: PROFILE, defaultViewport: null,
    args: ['--no-first-run', '--disable-blink-features=AutomationControlled'],
    ignoreDefaultArgs: ['--enable-automation'],
  });
  const page = (await browser.pages())[0] || await browser.newPage();
  onLog('🌐 Mở kikivoice (lấy phiên Cloudflare)…');
  await page.goto(`${BASE}/ai-voice-changer/vn`, { waitUntil: 'domcontentloaded', timeout: gotoMs }).catch(async (e) => { await browser.close().catch(() => {}); throw e; });
  const ua = await page.evaluate(() => navigator.userAgent);

  // jsapi(method, path, body?) — body: object → JSON; { form: {...} } → multipart. Không phải JSON → { _html: true }.
  const jsapi = async (method, p, body) => {
    for (let i = 0; ; i++) {
      try {
        return await page.evaluate(async (method, p, body) => {
          const o = { method };
          if (body && body.form) { const fd = new FormData(); for (const [k, v] of Object.entries(body.form)) fd.append(k, v); o.body = fd; }
          else if (body) { o.headers = { 'content-type': 'application/json' }; o.body = JSON.stringify(body); }
          const r = await fetch(p, o);
          const t = await r.text();
          try { return JSON.parse(t); } catch { return { _html: true, status: r.status }; }
        }, method, p, body || null);
      } catch (e) {
        if (i < 5 && /context was destroyed|navigation|Failed to fetch/i.test(e.message)) { await sleep(3000); continue; }
        throw e;
      }
    }
  };

  // Chờ qua Cloudflare. Nếu hiện ô xác minh, NGƯỜI DÙNG tự bấm trong cửa sổ Chrome (chờ tối đa 3 phút).
  onLog('   (nếu Chrome hiện ô xác minh Cloudflare, hãy tự bấm qua — chờ tối đa 2 phút)');
  for (let i = 0; i < Math.ceil(waitSec / 2); i++) {
    const s = await jsapi('GET', '/jsapi/get-cloning-file-sig');
    if (s && s.error_code === 0) return { browser, page, ua, jsapi };
    await sleep(2000);
  }
  await browser.close();
  throw verifyError('Không qua được Cloudflare');
}

/**
 * Kiểm tra sẵn sàng (không tốn credit): mở phiên, thử create-new-vc-task với file giả.
 * Trả { ready, reason }. reason: 'cloudflare' | 'geetest' | null.
 */
async function probe({ onLog = () => {}, waitSec = 20, headless = false, gotoMs } = {}) {
  let sess;
  try { sess = await openSession({ onLog, waitSec, headless, gotoMs }); }
  catch (e) { if (e.code === 'KIKI_VERIFY') return { ready: false, reason: 'cloudflare' }; throw e; }
  try {
    const t = await sess.jsapi('POST', '/jsapi/create-new-vc-task', { form: { source_file_id: 'probe', target_kind: 'custom', voice_id: 'probe', speed: '1', volume: '100', audio_format: 'mp3', audio_high_quality: '0', accepted_terms: 'true', lang_name_code: 'vn' } });
    if (t._html) return { ready: false, reason: 'cloudflare' };
    if (t.error_code === 777) return { ready: false, reason: 'geetest', validationUrlPath: t.validation_url_path };
    return { ready: true, reason: null };
  } finally { await sess.browser.close().catch(() => {}); }
}

/** Mở Chrome (profile kikivoice) để người dùng qua Cloudflare + Geetest. Xong khi hết bị chặn (tối đa 2 phút). */
async function verify({ onLog = () => {}, maxSec = 120 } = {}) {
  const t0 = Date.now();
  const left = () => Math.max(5, maxSec - Math.round((Date.now() - t0) / 1000));
  const sess = await openSession({ onLog, waitSec: maxSec });
  try {
    const form = { source_file_id: 'probe', target_kind: 'custom', voice_id: 'probe', speed: '1', volume: '100', audio_format: 'mp3', audio_high_quality: '0', accepted_terms: 'true', lang_name_code: 'vn' };
    let t = await sess.jsapi('POST', '/jsapi/create-new-vc-task', { form });
    if (t.error_code !== 777) return { ok: true };
    onLog('🧩 Giải Geetest trong tab Chrome…');
    const vp = await sess.browser.newPage(); await vp.bringToFront().catch(() => {});
    await vp.goto(BASE + t.validation_url_path, { waitUntil: 'domcontentloaded' }).catch(() => {});
    for (let i = 0; i < Math.ceil(left() / 3); i++) {
      await sleep(3000);
      t = await sess.jsapi('POST', '/jsapi/create-new-vc-task', { form });
      if (t.error_code !== 777 && !t._html) return { ok: true };
    }
    throw verifyError('Chưa xác minh Geetest');
  } finally { await sess.browser.close().catch(() => {}); }
}

/** POST multipart thẳng từ Node. */
async function postFile(url, field, filePath, mime, ua) {
  const fd = new FormData();
  fd.append(field, new Blob([fs.readFileSync(filePath)], { type: mime }), path.basename(filePath));
  const r = await fetch(url, { method: 'POST', body: fd, headers: { 'user-agent': ua, origin: BASE, referer: BASE + '/' } });
  const t = await r.text();
  try { return JSON.parse(t); } catch { throw new Error(`${r.status} ${t.slice(0, 200)}`); }
}

/**
 * @param {object} o
 * @param {string} o.videoPath    video cần đổi giọng
 * @param {string} [o.voiceRefPath] file (video/audio) chứa giọng mẫu để clone
 * @param {string} [o.voiceId]    dùng giọng đã clone sẵn (bỏ qua bước clone)
 * @param {string} o.outPath      video kết quả
 */
async function changeVoice({ videoPath, voiceRefPath, voiceId, outPath, headless = false, onLog = console.log, interactive = true, audioOnly = false }) {
  const workDir = path.dirname(outPath);
  fs.mkdirSync(workDir, { recursive: true });
  const sess = await openSession({ headless, onLog, waitSec: interactive ? 120 : 20 });
  const { jsapi, ua } = sess;
  try {
    const sigs = await jsapi('GET', '/jsapi/get-cloning-file-sig');
    const src = sigs.vc_source_access;

    // 1) Giọng clone (Node → custom-voice-upload)
    if (!voiceId) {
      const refMp3 = path.join(workDir, 'voice_ref.mp3');
      ff(['-y', '-i', voiceRefPath, '-vn', '-ac', '1', '-ar', '44100', '-b:a', '128k', refMp3]);
      onLog('🎙️ Tạo giọng clone…');
      const q = new URLSearchParams({ sig: sigs.sig, voice_name: 'pipeline-' + Date.now().toString().slice(-6), denoise: '1', asr: '1' });
      const v = await postFile(`${sigs.kiki_voice_microservices_api_create_voice_url}?${q}`, 'voice-file', refMp3, 'audio/mpeg', ua);
      if (v.errcode !== 0) throw new Error('create-voice: ' + JSON.stringify(v));
      voiceId = v.voice_id;
    }
    onLog('   voice_id:', voiceId);

    // 2) Kiểm tra + tải video nguồn (Node → file-upload)
    const dur = probeDuration(videoPath);
    const size = fs.statSync(videoPath).size;
    const chk = await jsapi('POST', '/jsapi/check-vc-source-upload', {
      file_name: path.basename(videoPath), file_size_bytes: size, mime_type: 'video/mp4', media_kind: 'video',
      estimated_effective_duration_seconds: dur, duration_check_mode: 'browser_metadata', source_origin: 'upload', was_trimmed_locally: false,
    });
    if (!chk.success) throw new Error('check-vc-source-upload: ' + JSON.stringify(chk));
    onLog(`📤 Tải video nguồn (${(size / 1048576).toFixed(1)} MB, ${dur.toFixed(1)}s, ~${chk.data.estimated_required_credits} credit)…`);
    const up = await postFile(`${src.upload_url}?sig=${encodeURIComponent(src.sig)}`, 'custom-file', videoPath, 'video/mp4', ua);
    if (up.errcode !== 0) throw new Error('upload: ' + JSON.stringify(up));
    onLog('   file_id:', up.file_id);

    // 3) Tạo job
    const form = { source_file_id: up.file_id, target_kind: 'custom', voice_id: voiceId, speed: '1', volume: '100',
      audio_format: 'mp3', audio_high_quality: '0', accepted_terms: 'true', lang_name_code: 'vn' };
    let task = await jsapi('POST', '/jsapi/create-new-vc-task', { form });
    if (!interactive && (task._html || task.error_code === 777)) throw verifyError('Cần xác minh ' + (task._html ? 'Cloudflare' : 'Geetest'));
    if (task._html) {
      // Cloudflare chặn lệnh tạo job → nạp lại trang để người dùng tự qua xác minh, rồi thử lại.
      onLog('🛡️ Cloudflare đòi xác minh: hãy bấm qua trong cửa sổ Chrome (chờ tối đa 2 phút)…');
      await sess.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
      for (let i = 0; i < 24 && task._html; i++) { await sleep(5000); task = await jsapi('POST', '/jsapi/create-new-vc-task', { form }); }
    }
    if (task.error_code === 777) {
      onLog('🧩 Cần xác minh Geetest: giải trong tab Chrome mới (chờ tối đa 2 phút)…');
      const vp = await sess.browser.newPage(); await vp.bringToFront().catch(() => {});
      await vp.goto(BASE + task.validation_url_path, { waitUntil: 'domcontentloaded' }).catch(() => {});
      for (let i = 0; i < 24; i++) {
        await sleep(5000);
        task = await jsapi('POST', '/jsapi/create-new-vc-task', { form });
        if (task.success) break;
      }
      await vp.close().catch(() => {});
    }
    if (!task.success) throw new Error('create-new-vc-task: ' + JSON.stringify(task));
    onLog(`⚙️ Job ${task.job_id} (ước tính ${task.estimated_time_seconds}s, trừ ${task.deducted_credits} credit)`);

    // 4) Poll
    let audioUrl = null;
    for (let i = 0; i < 36 && !audioUrl; i++) {   // tối đa 3 phút
      await sleep(5000);
      const st = await jsapi('GET', '/jsapi/get-vc-task-status?job_id=' + encodeURIComponent(task.job_id));
      if (st._html) continue;
      if (st.job_state === 2 && st.audiourl) audioUrl = st.audiourl;
      else if (st.success === false || st.job_state > 2) throw new Error('Job lỗi: ' + JSON.stringify(st));
    }
    if (!audioUrl) throw new Error('Hết thời gian chờ job');

    // 5) Tải mp3 (Node) + ghép
    onLog('⬇️ Tải audio đã đổi giọng…');
    const r = await fetch(audioUrl, { headers: { 'user-agent': ua, referer: BASE + '/' } });
    if (!r.ok) throw new Error('Tải mp3 lỗi ' + r.status);
    const resMp3 = path.join(workDir, 'voice_changed.mp3');
    fs.writeFileSync(resMp3, Buffer.from(await r.arrayBuffer()));

    if (audioOnly) return { outPath: null, audioPath: resMp3, voiceId, jobId: task.job_id };
    onLog('🎬 Ghép audio mới vào video…');
    ff(['-y', '-i', videoPath, '-i', resMp3, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', outPath]);
    return { outPath, audioPath: resMp3, voiceId, jobId: task.job_id };
  } finally {
    await sess.browser.close().catch(() => {});
  }
}

module.exports = { changeVoice, probe, verify };

if (require.main === module) {
  const [videoPath, voiceRef, outPath] = process.argv.slice(2);
  if (!videoPath || !voiceRef || !outPath) { console.log('Dùng: node lib/kikivoice.js <video> <giọng_mẫu | voice_id> <out.mp4>'); process.exit(1); }
  const opt = voiceRef.startsWith('free/') ? { voiceId: voiceRef } : { voiceRefPath: voiceRef };
  changeVoice({ videoPath, outPath, ...opt }).then((r) => console.log('✅', JSON.stringify(r))).catch((e) => { console.error('❌', e.message); process.exit(1); });
}

