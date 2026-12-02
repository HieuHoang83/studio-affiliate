/**
 * studio/core/post-ipc.js — cầu nối giao diện ↔ core/post.js (hậu kỳ đổi giọng).
 * Kênh: post:status, post:verify, post:ensureDemucs, post:pickVoice, post:run. Sự kiện: post:progress.
 * post:run chỉ chạy bước Hậu kỳ cho 1 job đã có video; chưa có engine chạy cả job.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ipcMain, dialog, BrowserWindow } = require('electron');
const db = require('./db');
const config = require('./config');
const post = require('./post');

const PY = path.join(config.resolveDataDir('py'), process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

function demucsInstalled() {
  return new Promise((resolve) => {
    if (!fs.existsSync(PY)) return resolve(false);
    const p = spawn(PY, ['-c', 'import demucs, torch, torchaudio'], { windowsHide: true });
    p.on('error', () => resolve(false));
    p.on('close', (c) => resolve(c === 0));
  });
}

function register(getWin, notify) {
  const send = (m) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('post:progress', String(m).slice(0, 200)); };
  const wrap = (fn) => async (...a) => {
    try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, code: e.code || null, error: e.message }; }
  };

  // check=true → mở kiểm tra kikivoice thật (chậm); mặc định chỉ báo Demucs + file giọng.
  ipcMain.handle('post:status', wrap(async (_e, opts = {}) => {
    await db.open();
    const voice = db.getSettings().voiceSample;
    const out = { demucs: await demucsInstalled(), voiceSample: voice, voiceExists: !!voice && fs.existsSync(voice), kiki: null };
    if (opts.check) {
      // Kiểm tra ngầm (headless, không hiện cửa sổ Chrome), tối đa ~20s.
      let timer;
      const limit = new Promise((res) => { timer = setTimeout(() => res({ unknown: 'quá 20 giây chưa có kết quả' }), 20000); });
      const k = await Promise.race([
        post.kikivoiceStatus({ headless: true, waitSec: 8, gotoMs: 15000 }).catch((e) => ({ unknown: String(e.message || e).slice(0, 160) })),
        limit,
      ]);
      clearTimeout(timer);
      out.kiki = k.unknown ? { ready: null, reason: null, unknown: k.unknown } : { ready: !!k.ready, reason: k.reason || null };
    }
    return out;
  }));

  ipcMain.handle('post:verify', wrap(async () => { const r = await post.openKikivoiceVerify(); return { verified: !!(r && r.ok) }; }));

  ipcMain.handle('post:ensureDemucs', wrap(async () => { await post.ensureDemucs({ onStatus: send }); return {}; }));

  ipcMain.handle('post:pickVoice', wrap(async () => {
    const r = await dialog.showOpenDialog(getWin() || undefined, { title: 'Chọn file giọng mẫu', properties: ['openFile'], filters: [{ name: 'Video / âm thanh', extensions: ['mp4', 'mov', 'mkv', 'webm', 'mp3', 'wav', 'm4a'] }] });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    await db.open(); db.setSettings({ voiceSample: r.filePaths[0] }); notify();
    return { path: r.filePaths[0] };
  }));

  ipcMain.handle('post:run', wrap(async (_e, jobId) => {
    await db.open();
    const j = db.getJob(jobId);
    if (!j) throw new Error('Không thấy job');
    const input = j.video_path || path.join(j.dir, 'video.mp4');
    const voice = db.getSettings().voiceSample;
    db.setStep(jobId, 'post', { status: 'dang_chay' }); notify();
    try {
      if (!fs.existsSync(input)) throw new Error('Job chưa có video để hậu kỳ');
      if (!voice) throw new Error('Chưa chọn file giọng mẫu (Cài đặt → Kikivoice)');
      const r = await post.postProcess({ input, voice, outDir: path.join(j.dir, 'post'), onStatus: send });
      db.setStep(jobId, 'post', { status: 'xong', output: r.outPath }); notify();
      return { outPath: r.outPath };
    } catch (e) {
      db.setStep(jobId, 'post', { status: 'loi', error: e.code === 'KIKI_VERIFY' ? 'KIKI_VERIFY' : e.message }); notify();
      throw e;
    }
  }));
}

module.exports = { register };
