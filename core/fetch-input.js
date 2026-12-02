/**
 * studio/core/fetch-input.js — tải 1 input (ảnh nhân vật / video mẫu) về thư mục job.
 * Nhận:
 *   - Link Google Drive (file/d/<id>, open?id=, uc?id=) → tải bằng tài khoản Drive đang chọn
 *     (đọc được cả file không chia sẻ công khai); chưa chọn tài khoản → thử link công khai.
 *   - Đường dẫn file trên máy → copy.
 *   - Link ảnh/video trực tiếp (http) → tải.
 *   - Link video mạng xã hội (Facebook, TikTok, YouTube…) → yt-dlp.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');
const accounts = require('./accounts');

/** Link Drive dạng FILE → id (link THƯ MỤC trả null). */
function driveFileId(url) {
  const u = String(url || '');
  if (!/drive\.google\.com|docs\.google\.com/.test(u) || /\/folders\//.test(u)) return null;
  const m = u.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || u.match(/[?&]id=([a-zA-Z0-9_-]+)/) || u.match(/\/d\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : null;
}

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/quicktime': '.mov' };

function ytdlp(url, outBase, onLog) {
  return new Promise((resolve, reject) => {
    const args = ['--no-warnings', '--no-playlist', '-f', 'bv*+ba/b', '--merge-output-format', 'mp4', '-o', `${outBase}.%(ext)s`, url];
    if (path.isAbsolute(config.FFMPEG)) args.unshift('--ffmpeg-location', path.dirname(config.FFMPEG));
    const p = spawn(config.YT_DLP, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.stdout.on('data', (d) => { const m = String(d).match(/(\d+(\.\d+)?)%/); if (m) onLog(`   tải ${m[1]}%`); });
    p.on('error', reject);
    p.on('close', (code) => {
      const f = `${outBase}.mp4`;
      if (code === 0 && fs.existsSync(f)) resolve(f);
      else reject(new Error('yt-dlp lỗi: ' + err.trim().split('\n').pop()));
    });
  });
}

/**
 * @param {string} src     link hoặc đường dẫn
 * @param {string} outBase đường dẫn không đuôi, vd <jobDir>/model
 * @param {object} settings db.getSettings() (để lấy tài khoản Drive)
 * @param {'image'|'video'} kind
 * @returns {Promise<string>} file đã tải
 */
async function fetchInput(src, outBase, settings, kind, onLog = () => {}) {
  src = String(src || '').trim();
  if (!src) throw new Error('Thiếu link');
  fs.mkdirSync(path.dirname(outBase), { recursive: true });

  // 1) File trên máy
  if (!/^https?:\/\//i.test(src)) {
    if (!fs.existsSync(src)) throw new Error('Không thấy file: ' + src);
    const f = outBase + (path.extname(src).toLowerCase() || (kind === 'video' ? '.mp4' : '.jpg'));
    fs.copyFileSync(src, f);
    return f;
  }

  // 2) Google Drive
  const id = driveFileId(src);
  if (id) {
    if (settings.driveEmail) {
      const tmp = outBase + '.part';
      await accounts.driveOf(settings.driveEmail).downloadFile(id, tmp, settings.driveClientId, settings.driveClientSecret);
      const f = outBase + (kind === 'video' ? '.mp4' : sniffImageExt(tmp));
      fs.renameSync(tmp, f);
      return f;
    }
    onLog('   (chưa chọn tài khoản Drive → thử link công khai)');
    return download(`https://drive.google.com/uc?export=download&id=${id}`, outBase, kind,
      'Tải từ Drive thất bại: chọn tài khoản Google trong Cài đặt, hoặc chia sẻ file "Bất kỳ ai có đường liên kết"');
  }

  // 3) Video mạng xã hội → yt-dlp
  if (kind === 'video' && !/\.(mp4|mov|webm)(\?|$)/i.test(src)) return ytdlp(src, outBase, onLog);

  // 4) Link trực tiếp
  return download(src, outBase, kind);
}

async function download(url, outBase, kind, failMsg) {
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, redirect: 'follow', signal: AbortSignal.timeout(120000) });
  const ct = (r.headers.get('content-type') || '').split(';')[0];
  if (!r.ok || !(ct.startsWith(kind === 'video' ? 'video/' : 'image/') || ct === 'application/octet-stream')) {
    throw new Error(failMsg || `Tải lỗi (${r.status}, ${ct || 'không rõ loại'}): ${url}`);
  }
  const f = outBase + (EXT[ct] || (kind === 'video' ? '.mp4' : '.jpg'));
  fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  return f;
}

function sniffImageExt(file) {
  const b = fs.readFileSync(file).subarray(0, 12);
  if (b[0] === 0x89 && b[1] === 0x50) return '.png';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
  throw new Error('File trên Drive không phải ảnh (jpg/png/webp)');
}

module.exports = { fetchInput, driveFileId };
