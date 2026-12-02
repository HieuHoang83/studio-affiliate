/**
 * studio/db.js — SQLite (sql.js, thuần JS — chạy được cả trong Electron) lưu job + checklist bước.
 * File: studio/data/studio.db (ghi lại sau mỗi lần sửa). File của từng job: studio/data/jobs/<id>/.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const config = require('./config');

const DATA_DIR = config.DATA_DIR;   // studio/data (bản đóng gói: AppData)
const DB_FILE = path.join(DATA_DIR, 'studio.db');

const STEPS = ['product', 'refs', 'sample', 'prompt', 'video', 'post'];
const STEP_LABEL = { product: 'Sản phẩm', refs: 'Ảnh tham chiếu', sample: 'Video mẫu', prompt: 'Prompt', video: 'Video', post: 'Hậu kỳ' };
const DURATION = { min: 4, max: 15, def: 15 };

let db = null;

async function open() {
  if (db) return db;
  const SQL = await initSqlJs({ locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f) });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = fs.existsSync(DB_FILE) ? new SQL.Database(fs.readFileSync(DB_FILE)) : new SQL.Database();
  db.run(`
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stt INTEGER,
      shopee_url TEXT NOT NULL,
      item_id TEXT,
      model_url TEXT,
      sample_url TEXT,
      duration INTEGER,
      note TEXT,
      kind TEXT NOT NULL,             -- 'model' (có nhân vật) | 'product' (chỉ sp)
      status TEXT NOT NULL DEFAULT 'cho',   -- cho | dang_chay | xong | loi
      title TEXT,
      error TEXT,
      video_path TEXT,
      source_file TEXT,
      created_at TEXT DEFAULT (datetime('now','localtime')),
      updated_at TEXT DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS job_steps (
      job_id INTEGER NOT NULL,
      step TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'cho',
      output TEXT,
      error TEXT,
      updated_at TEXT DEFAULT (datetime('now','localtime')),
      PRIMARY KEY (job_id, step)
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  save();
  return db;
}

function save() { fs.writeFileSync(DB_FILE, Buffer.from(db.export())); }

function all(sql, params = []) {
  const st = db.prepare(sql); st.bind(params);
  const rows = []; while (st.step()) rows.push(st.getAsObject());
  st.free(); return rows;
}
const one = (sql, params) => all(sql, params)[0] || null;

/** Thời lượng của job hợp lệ? (null = dùng mặc định → hợp lệ) */
function durationOk(v) {
  return v == null || (Number.isInteger(Number(v)) && v >= DURATION.min && v <= DURATION.max);
}

function clampDuration(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(DURATION.max, Math.max(DURATION.min, n));
}

// ── settings ──
// Cài đặt (chuỗi). Client Secret Google chỉ nằm trong file DB trên máy (studio-data, git bỏ qua).
const SETTING_KEYS = ['veo3Email', 'gptAccount', 'driveEmail', 'driveFolder', 'driveClientId', 'driveClientSecret', 'voiceSample', 'logo'];

function getSettings() {
  const s = Object.fromEntries(all('SELECT key, value FROM settings').map((r) => [r.key, r.value]));
  const out = { defaultDuration: clampDuration(s.defaultDuration) || DURATION.def, durationMin: DURATION.min, durationMax: DURATION.max };
  for (const k of SETTING_KEYS) out[k] = s[k] || '';
  out.driveClientId ||= process.env.GOOGLE_DRIVE_CLIENT_ID || '';
  out.driveClientSecret ||= process.env.GOOGLE_DRIVE_CLIENT_SECRET || '';
  // Link Project ChatGPT gắn theo TỪNG tài khoản: { "<tài khoản>": "<link>" }.
  // Link trong .env (CHATGPT_PROJECT_URL) là của tài khoản "default" (profile cũ).
  let projects = {};
  try { projects = JSON.parse(s.gptProjects || '{}') || {}; } catch {}
  if (!projects.default && process.env.CHATGPT_PROJECT_URL) projects.default = process.env.CHATGPT_PROJECT_URL;
  // bản cũ lưu 1 link chung (gptProjectUrl) → gán cho tài khoản đã chọn lúc đó
  if (s.gptProjectUrl && s.gptAccount && !projects[s.gptAccount]) projects[s.gptAccount] = s.gptProjectUrl;
  out.gptProjects = projects;
  out.gptProjectUrl = projects[out.gptAccount] || '';   // link của tài khoản đang chọn
  out.driveFolder ||= process.env.GOOGLE_DRIVE_FOLDER || '';
  return out;
}
function setSettings(patch = {}) {
  const put = (k, v) => db.run('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)', [k, v]);
  if (patch.defaultDuration != null) put('defaultDuration', String(clampDuration(patch.defaultDuration) || DURATION.def));
  for (const k of SETTING_KEYS) if (patch[k] != null) put(k, String(patch[k]).trim());
  if (patch.gptProjects && typeof patch.gptProjects === 'object') {
    const clean = {};
    for (const [acc, url] of Object.entries(patch.gptProjects)) if (acc && String(url || '').trim()) clean[acc] = String(url).trim();
    put('gptProjects', JSON.stringify(clean));
  }
  save(); return getSettings();
}

// ── jobs ──
function itemIdOf(url) {
  const m = String(url).match(/product\/\d+\/(\d+)/) || String(url).match(/-i\.\d+\.(\d+)/);
  return m ? m[1] : null;
}

/** Thêm job. Trùng (cùng link sp + nhân vật + video mẫu) → bỏ qua. */
function addJob(j) {
  const shopee = String(j.shopee_url || '').trim();
  if (!shopee) return { skipped: 'thiếu link Shopee' };
  const model = (j.model_url || '').trim() || null;
  const sample = (j.sample_url || '').trim() || null;
  const dup = one("SELECT id FROM jobs WHERE shopee_url=? AND IFNULL(model_url,'')=? AND IFNULL(sample_url,'')=?", [shopee, model || '', sample || '']);
  // Thời lượng lấy từ Excel. Trống → dùng mặc định. Ngoài 4–15s → KHÔNG chạy (đánh lỗi), không tự ép.
  const raw = j.duration == null || j.duration === '' ? null : Number(j.duration);
  const durBad = raw != null && !(Number.isInteger(raw) && raw >= DURATION.min && raw <= DURATION.max);
  const durErr = durBad ? `Thời lượng "${j.duration_text ?? j.duration}" không hợp lệ (chỉ ${DURATION.min}–${DURATION.max}s, số nguyên). Sửa Excel rồi nhập lại.` : null;
  const durVal = raw == null ? null : (Number.isFinite(raw) ? raw : 0);
  if (dup) {
    // Job trùng CHƯA chạy bước nào → cập nhật thời lượng/ghi chú theo Excel mới (vd sửa thời lượng sai rồi nhập lại).
    const started = one("SELECT COUNT(*) AS n FROM job_steps WHERE job_id=? AND status<>'cho'", [dup.id]).n > 0;
    if (started) return { skipped: 'trùng (đã chạy, dùng Chạy lại)', id: dup.id };
    db.run("UPDATE jobs SET duration=?, note=?, status=?, error=?, updated_at=datetime('now','localtime') WHERE id=?",
      [durVal, (j.note || '').trim() || null, durBad ? 'loi' : 'cho', durErr, dup.id]);
    return { id: dup.id, updated: true };
  }
  db.run(`INSERT INTO jobs(stt, shopee_url, item_id, model_url, sample_url, duration, note, kind, source_file, status, error)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
  [j.stt ?? null, shopee, itemIdOf(shopee), model, sample, durVal, (j.note || '').trim() || null,
    model ? 'model' : 'product', j.source_file || null, durBad ? 'loi' : 'cho', durErr]);
  const id = one('SELECT last_insert_rowid() AS id').id;
  for (const s of STEPS) db.run('INSERT INTO job_steps(job_id, step, status) VALUES(?,?,?)', [id, s, 'cho']);
  return { id };
}

function listJobs() {
  const jobs = all('SELECT * FROM jobs ORDER BY id');
  const steps = all('SELECT job_id, step, status FROM job_steps');
  const by = {};
  for (const s of steps) (by[s.job_id] ||= {})[s.step] = s.status;
  const def = getSettings().defaultDuration;
  return jobs.map((j) => ({ ...j, effective_duration: j.duration || def, duration_ok: durationOk(j.duration), steps: STEPS.map((s) => ({ step: s, status: (by[j.id] || {})[s] || 'cho' })) }));
}

function getJob(id) {
  const j = one('SELECT * FROM jobs WHERE id=?', [id]);
  if (!j) return null;
  const steps = all('SELECT * FROM job_steps WHERE job_id=?', [id]);
  const map = Object.fromEntries(steps.map((s) => [s.step, s]));
  return {
    ...j,
    effective_duration: j.duration || getSettings().defaultDuration,   // 1 số duy nhất dùng cho cả mô tả video mẫu, prompt và Veo3
    duration_ok: durationOk(j.duration),
    dir: path.join(DATA_DIR, 'jobs', String(id)),
    steps: STEPS.map((s) => ({ step: s, label: STEP_LABEL[s], status: 'cho', output: null, error: null, ...(map[s] || {}) })),
  };
}

function setStep(jobId, step, { status, output, error }) {
  db.run('INSERT OR IGNORE INTO job_steps(job_id, step, status) VALUES(?,?,?)', [jobId, step, 'cho']);   // job cũ chưa có bước mới
  db.run(`UPDATE job_steps SET status=?, output=COALESCE(?, output), error=?, updated_at=datetime('now','localtime') WHERE job_id=? AND step=?`,
    [status, output ?? null, error ?? null, jobId, step]);
  save();
}

function updateJob(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  db.run(`UPDATE jobs SET ${keys.map((k) => `${k}=?`).join(', ')}, updated_at=datetime('now','localtime') WHERE id=?`, [...keys.map((k) => fields[k]), id]);
  save();
}

module.exports = { open, save, STEPS, STEP_LABEL, DURATION, DATA_DIR, getSettings, setSettings, addJob, listJobs, getJob, setStep, updateJob, clampDuration, durationOk };
