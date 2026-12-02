/**
 * studio/accounts.js — tài khoản dùng cho Studio: Veo3 (render), ChatGPT (viết prompt), Google Drive (upload).
 * Không lưu mật khẩu: mỗi tài khoản là 1 phiên đăng nhập (profile Chrome / token OAuth) trên máy.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const config = require('./config');
const veoSession = require('../lib/veo3-session');
const { Veo3Client } = require('../lib/veo3-client');
const gpt = require('../lib/chatgpt-web');
const { GoogleDrive, startAuthServer } = require('../lib/google-drive');

// ── Veo3: .veo3-accounts/<email>/cookies.json ──
function listVeo3() {
  const dir = veoSession.ACCOUNTS_DIR;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((d) => !d.startsWith('_') && fs.existsSync(path.join(dir, d, 'cookies.json')));
}
/** Mở Chrome (profile tạm) → user đăng nhập Google/Flow → lấy email → giữ profile thành tài khoản. */
async function loginVeo3(onLog = () => {}) {
  const tmp = path.join(veoSession.ACCOUNTS_DIR, '_login_tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const tmpCfg = { ...config, CHROME_PROFILE: path.join(tmp, 'profile'), COOKIES_FILE: path.join(tmp, 'cookies.json'), TOKEN_FILE: path.join(tmp, 'token.json') };
  onLog('Mở Chrome để đăng nhập Veo3…');
  const client = await Veo3Client.create(tmpCfg, onLog);   // tự hiện Chrome khi chưa có phiên
  let email = null;
  try { email = await client.getCurrentEmail(onLog); } finally { await client.close(); }
  if (!email) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('Chưa lấy được email — đăng nhập xong rồi thử lại'); }
  const target = path.join(veoSession.ACCOUNTS_DIR, veoSession.safe(email));
  fs.rmSync(target, { recursive: true, force: true });
  try { fs.renameSync(tmp, target); } catch { fs.cpSync(tmp, target, { recursive: true }); fs.rmSync(tmp, { recursive: true, force: true }); }
  return email;
}

// ── ChatGPT: .chatgpt-profile (default) + .chatgpt-accounts/<tên>/profile ──
const listGpt = () => gpt.listAccounts();
/** Mở Chrome (profile tạm) → user đăng nhập ChatGPT → tự đọc email → lưu profile theo email. */
async function loginGpt(onLog = () => {}) {
  const TMP = '_login_tmp';
  const tmpDir = path.dirname(gpt.profileDirOf(TMP));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const c = new gpt.ChatGPTWeb({ account: TMP, projectUrl: 'https://chatgpt.com/', onLog });
  let email = null;
  try {
    await c.open();   // chờ đăng nhập xong (tối đa 3 phút)
    email = await c.page.evaluate(async () => {
      try { const r = await fetch('/api/auth/session', { credentials: 'include' }); const j = await r.json(); return (j && j.user && j.user.email) || null; } catch { return null; }
    });
  } finally { await c.close(); }
  if (!email) { fs.rmSync(tmpDir, { recursive: true, force: true }); throw new Error('Không đọc được email ChatGPT — đăng nhập xong rồi thử lại'); }
  const name = gpt.safeName(email.toLowerCase());
  const target = path.dirname(gpt.profileDirOf(name));
  await new Promise((r) => setTimeout(r, 1000));   // chờ Chrome nhả file
  fs.rmSync(target, { recursive: true, force: true });
  try { fs.renameSync(tmpDir, target); } catch { fs.cpSync(tmpDir, target, { recursive: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); }
  return name;
}

// ── Google Drive: .gdrive-tokens/studio/<email>/<email>.json ──
const DRIVE_DIR = path.join(config.GOOGLE_DRIVE_TOKEN_DIR, 'studio');
function listDrive() {
  if (!fs.existsSync(DRIVE_DIR)) return [];
  return fs.readdirSync(DRIVE_DIR).filter((d) => !d.startsWith('_') && new GoogleDrive(path.join(DRIVE_DIR, d)).isAuthenticated());
}
const driveOf = (email) => new GoogleDrive(path.join(DRIVE_DIR, email));

async function loginDrive({ clientId, clientSecret }, openAuthWindow) {
  if (!clientId || !clientSecret) throw new Error('Thiếu Google OAuth Client ID / Secret (Cài đặt → Google Drive)');
  const tmp = path.join(DRIVE_DIR, '_new');
  fs.rmSync(tmp, { recursive: true, force: true });
  const d = new GoogleDrive(tmp);
  const { redirectUri, codePromise, state } = await startAuthServer();
  const close = openAuthWindow(d.getAuthUrl(clientId, redirectUri, state));
  try {
    const { code } = await codePromise;
    const tokens = await d.exchangeCode(clientId, clientSecret, code, redirectUri);
    const email = tokens.email || 'unknown';
    const target = path.join(DRIVE_DIR, email);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(tmp, target);
    return email;
  } finally { close(); }
}

/** Link hoặc ID thư mục Drive → ID. */
function driveFolderId(s) {
  const v = String(s || '').trim();
  const m = v.match(/\/folders\/([a-zA-Z0-9_-]+)/) || v.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return m ? m[1] : (/^[a-zA-Z0-9_-]{10,}$/.test(v) ? v : '');
}

async function checkDriveFolder({ email, folder, clientId, clientSecret }) {
  const id = driveFolderId(folder);
  if (!id) throw new Error('Link/ID thư mục Drive không hợp lệ');
  const files = await driveOf(email).listFiles(id, clientId, clientSecret);
  return { id, count: Array.isArray(files) ? files.length : (files.files || []).length };
}

module.exports = { listVeo3, loginVeo3, listGpt, loginGpt, listDrive, loginDrive, driveOf, driveFolderId, checkDriveFolder };
