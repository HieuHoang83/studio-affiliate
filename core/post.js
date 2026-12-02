/**
 * studio/core/post.js — hậu kỳ: đổi giọng video Veo3 (đã có giọng AI + nhạc + SFX) sang giọng clone, GIỮ nhạc/SFX.
 *
 * Luồng: tách audio → Demucs (vocals / no_vocals) → vocals gửi kikivoice → trộn giọng mới + no_vocals (loudnorm) → ghép vào video.
 *
 * API:
 *   ensureDemucs({onStatus})                  → cài venv studio/data/py + demucs (1 lần)
 *   kikivoiceStatus()                         → { ready, reason: null|'cloudflare'|'geetest' }  (mở Chrome ngắn, không tốn credit)
 *   openKikivoiceVerify()                     → mở Chrome để người dùng qua Cloudflare/Geetest, xong khi qua (tối đa 2 phút)
 *   postProcess({input, voice, outDir, onStatus}) → { outPath, voiceId, steps }
 *       voice: đường dẫn file giọng mẫu (video/audio) hoặc voice_id dạng 'free/...'
 *       lỗi có err.code === 'KIKI_VERIFY' khi bị Cloudflare/Geetest chặn.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const config = require('./config');
const kiki = require('../lib/kikivoice');

const PY_DIR = config.resolveDataDir('py');
const VENV_PY = path.join(PY_DIR, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const noop = () => {};

function run(cmd, args, { timeoutMs = 0, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = '';
    const feed = (d) => { const s = d.toString(); out += s; if (out.length > 20000) out = out.slice(-20000); if (onLine) onLine(s); };
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    const t = timeoutMs ? setTimeout(() => { p.kill(); reject(new Error('Quá thời gian: ' + path.basename(cmd))); }, timeoutMs) : null;
    p.on('error', reject);
    p.on('close', (c) => { if (t) clearTimeout(t); c === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} lỗi (${c}): ${out.slice(-400)}`)); });
  });
}
const ffmpeg = (args) => run(config.FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', ...args]);
function duration(p) {
  return Number(spawnSync(config.FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], { encoding: 'utf8' }).stdout) || 0;
}

function demucsInstalled() {
  if (!fs.existsSync(VENV_PY)) return false;
  return spawnSync(VENV_PY, ['-c', 'import demucs, torch, torchaudio'], { windowsHide: true }).status === 0;
}

/** Cài Python venv + demucs vào studio/data/py (cần Python 3 trong PATH, chỉ lần đầu). */
async function ensureDemucs({ onStatus = noop } = {}) {
  if (demucsInstalled()) return VENV_PY;
  if (!fs.existsSync(VENV_PY)) {
    onStatus('Tạo môi trường Python…');
    const py = process.platform === 'win32' ? 'python' : 'python3';
    await run(py, ['-m', 'venv', PY_DIR]).catch((e) => { throw new Error('Cần cài Python 3 (không tìm thấy): ' + e.message); });
  }
  onStatus('Cài Demucs (lần đầu, vài phút)…');
  // torch/torchaudio 2.5.1: bản mới của torchaudio cần torchcodec, demucs 4.0.1 chưa hỗ trợ.
  await run(VENV_PY, ['-m', 'pip', 'install', '--disable-pip-version-check', 'torch==2.5.1', 'torchaudio==2.5.1', 'demucs', 'soundfile']);
  if (!demucsInstalled()) throw new Error('Cài Demucs không thành công');
  return VENV_PY;
}

const kikivoiceStatus = (opts) => kiki.probe(opts);
const openKikivoiceVerify = () => kiki.verify({ maxSec: 120 });

/** Chỉ tách: input (video/audio) → outDir/vocals.wav, no_vocals.wav, no_vocals.mp3. */
async function separateOnly({ input, outDir, onStatus = noop }) {
  if (!input || !fs.existsSync(input)) throw new Error('Không thấy file đầu vào');
  fs.mkdirSync(outDir, { recursive: true });
  const py = await ensureDemucs({ onStatus });
  onStatus('Tách audio…');
  const work = path.join(outDir, '_work');
  fs.mkdirSync(work, { recursive: true });
  const audio = path.join(work, 'audio.wav');
  await ffmpeg(['-i', input, '-vn', '-ac', '2', '-ar', '44100', audio]);
  onStatus('Tách giọng / nhạc (Demucs)…');
  await run(py, ['-m', 'demucs', '--two-stems=vocals', '-n', 'htdemucs', '-d', 'cpu', '-o', work, audio], { timeoutMs: 15 * 60000 });
  const stem = path.join(work, 'htdemucs', 'audio');
  const vocals = path.join(outDir, 'vocals.wav');
  const noVocals = path.join(outDir, 'no_vocals.wav');
  fs.copyFileSync(path.join(stem, 'vocals.wav'), vocals);
  fs.copyFileSync(path.join(stem, 'no_vocals.wav'), noVocals);
  const noVocalsMp3 = path.join(outDir, 'no_vocals.mp3');
  await ffmpeg(['-i', noVocals, '-b:a', '192k', noVocalsMp3]);
  fs.rmSync(work, { recursive: true, force: true });
  return { vocals, noVocals, noVocalsMp3 };
}

async function postProcess({ input, voice, outDir, onStatus = noop, interactive = true }) {
  if (!input || !fs.existsSync(input)) throw new Error('Không thấy video đầu vào');
  if (!voice) throw new Error('Thiếu giọng mẫu (voice)');
  fs.mkdirSync(outDir, { recursive: true });
  const steps = [];
  const step = (s) => { steps.push(s); onStatus(s); };

  const py = await ensureDemucs({ onStatus });

  const { vocals, noVocals } = await separateOnly({ input, outDir: path.join(outDir, 'sep'), onStatus });

  // kikivoice chỉ nhận video → bọc vocals vào 1 video đen nhỏ.
  const vocalsVideo = path.join(outDir, 'vocals.mp4');
  await ffmpeg(['-f', 'lavfi', '-i', 'color=c=black:s=128x128:r=10', '-i', vocals, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', vocalsVideo]);

  step('Đổi giọng (kikivoice)…');
  const opt = String(voice).startsWith('free/') ? { voiceId: voice } : { voiceRefPath: voice };
  const r = await kiki.changeVoice({ videoPath: vocalsVideo, outPath: path.join(outDir, 'kiki_unused.mp4'), audioOnly: true, interactive, onLog: (...a) => onStatus(a.join(' ')), ...opt });

  step('Trộn giọng mới + nhạc nền…');
  const dur = duration(input);
  const mixed = path.join(outDir, 'mix.wav');
  await ffmpeg(['-i', r.audioPath, '-i', noVocals,
    '-filter_complex', '[0:a]aresample=44100,apad[v];[1:a]aresample=44100[m];[v][m]amix=inputs=2:duration=longest:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[a]',
    '-map', '[a]', '-t', dur.toFixed(3), '-ac', '2', mixed]);

  step('Ghép vào video…');
  const outPath = path.join(outDir, 'result.mp4');
  await ffmpeg(['-i', input, '-i', mixed, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', outPath]);
  step('Xong');
  return { outPath, voiceId: r.voiceId, steps };
}

module.exports = { separateOnly, postProcess, kikivoiceStatus, openKikivoiceVerify, ensureDemucs };


