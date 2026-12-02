/**
 * studio/core/config.js — cấu hình của app Studio (độc lập, không dùng gì ngoài thư mục studio/).
 * Dữ liệu (DB, phiên đăng nhập, file job) nằm ở studio/data/ (bản đóng gói: AppData/Studio).
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// .env trong studio/ (không bắt buộc)
try {
  const envPath = path.join(ROOT, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#') || !t.includes('=')) continue;
      const i = t.indexOf('=');
      const k = t.slice(0, i).trim(); const v = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
      if (k && v && !process.env[k]) process.env[k] = v;
    }
  }
} catch {}

function dataRoot() {
  if (ROOT.includes('app.asar')) {
    try { const { app } = require('electron'); if (app && app.getPath) return path.join(app.getPath('userData'), 'data'); } catch {}
  }
  return path.join(ROOT, 'data');
}
const DATA_DIR = dataRoot();
fs.mkdirSync(DATA_DIR, { recursive: true });

/** Thư mục/file dữ liệu ghi được: studio/data/<rel> */
const resolveDataDir = (rel) => path.join(DATA_DIR, rel);

function resolveBin(name) {
  const exe = process.platform === 'win32' ? name + '.exe' : name;
  const cands = [];
  try { if (process.resourcesPath) cands.push(path.join(process.resourcesPath, 'bin', exe)); } catch {}
  cands.push(path.join(ROOT, 'bin', exe));
  for (const c of cands) if (fs.existsSync(c)) return c;
  return name;   // dùng trong PATH
}

function defaultChromePath() {
  if (process.platform === 'darwin') return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (process.platform === 'win32') {
    const c = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')];
    return c.find((p) => fs.existsSync(p)) || c[0];
  }
  return 'google-chrome';
}

module.exports = {
  ROOT, DATA_DIR, resolveDataDir,
  CHROME_PATH: process.env.CHROME_PATH || defaultChromePath(),
  CHROME_PROFILE: resolveDataDir('.veo3-profile'),
  FLOW_URL: 'https://labs.google/fx/vi/tools/flow',
  RECAPTCHA_KEY: '6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV',   // site key công khai của labs.google
  FFMPEG: process.env.FFMPEG_BIN || resolveBin('ffmpeg'),
  FFPROBE: process.env.FFPROBE_BIN || resolveBin('ffprobe'),
  YT_DLP: process.env.YT_DLP_BIN || resolveBin('yt-dlp'),
  GOOGLE_DRIVE_TOKEN_DIR: resolveDataDir('.gdrive-tokens'),
};
