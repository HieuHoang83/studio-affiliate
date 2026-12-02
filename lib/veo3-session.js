/**
 * Veo3 Session (đa tài khoản) — phiên đăng nhập lưu LOCAL theo email
 * ==================================================================
 * Mỗi tài khoản Veo3 (email) có thư mục riêng .veo3-accounts/<email>/
 * gồm cookies.json + token.json + profile/ (Chrome profile riêng).
 * DB chỉ lưu email + nhãn; cookie KHÔNG rời máy.
 */
const fs = require('fs');
const path = require('path');
const config = require('../core/config');

// Lưu ở thư mục GHI ĐƯỢC & BỀN (kể cả bản đóng gói exe) → phiên không mất khi mở lại app
const ACCOUNTS_DIR = config.resolveDataDir('.veo3-accounts');
const ACTIVE_FILE = config.resolveDataDir('.veo3-active.json');

function safe(email) { return String(email || '').trim().toLowerCase().replace(/[^a-z0-9._@-]/g, '_'); }

function accountDir(email) {
  const d = path.join(ACCOUNTS_DIR, safe(email));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Config Veo3Client riêng cho 1 tài khoản (profile + cookie + token tách biệt) */
function accountConfig(email) {
  const d = accountDir(email);
  return {
    ...config,
    CHROME_PROFILE: path.join(d, 'profile'),
    COOKIES_FILE: path.join(d, 'cookies.json'),
    TOKEN_FILE: path.join(d, 'token.json'),
  };
}

/** Đã có phiên (cookie) lưu local cho email này chưa */
function hasSession(email) {
  return fs.existsSync(path.join(accountDir(email), 'cookies.json'));
}

function clearSession(email) {
  try { fs.rmSync(accountDir(email), { recursive: true, force: true }); } catch {}
  const cur = getActiveEmail();
  if (cur && cur.toLowerCase() === String(email).toLowerCase()) setActiveEmail(null);
}

function getActiveEmail() {
  try { return JSON.parse(fs.readFileSync(ACTIVE_FILE, 'utf-8')).email || null; }
  catch { return null; }
}
function setActiveEmail(email) {
  fs.writeFileSync(ACTIVE_FILE, JSON.stringify({ email: email || null }), 'utf-8');
}

// ── Render-Free: 1 project Veo3 DUY NHẤT/tài khoản (ảnh tham chiếu + video cảnh đều
//    nằm trong project này → reference URI giữa các bước luôn resolve được). ──
function renderFreeProjectFile(email) { return path.join(accountDir(email), 'renderfree-project.json'); }
function getRenderFreeProjectId(email) {
  try { return JSON.parse(fs.readFileSync(renderFreeProjectFile(email), 'utf-8')).projectId || null; }
  catch { return null; }
}
function setRenderFreeProjectId(email, projectId) {
  if (!projectId) return;
  try { fs.writeFileSync(renderFreeProjectFile(email), JSON.stringify({ projectId }), 'utf-8'); } catch {}
}

module.exports = {
  ACCOUNTS_DIR, safe, accountDir, accountConfig, hasSession, clearSession, getActiveEmail, setActiveEmail,
  getRenderFreeProjectId, setRenderFreeProjectId,
};
