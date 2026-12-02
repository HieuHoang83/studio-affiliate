/**
 * studio/core/ipc.js — cửa sổ chính + IPC của app Studio (ui/index.html).
 * Bước 1: xem bảng job, nhập Excel, cài thời lượng, mở thư mục. (Chạy/chạy lại: bước 2.)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, shell, BrowserWindow } = require('electron');
const db = require('./db');
const { readJobs } = require('./excel');

const accounts = require('./accounts');

let win = null;

/** Cài đặt gửi sang giao diện: không gửi Client Secret, chỉ báo đã có hay chưa. */
function publicSettings() {
  const s = db.getSettings();
  const { driveClientSecret, ...rest } = s;
  return { ...rest, hasDriveSecret: !!driveClientSecret };
}

function openWindow() {
  if (win && !win.isDestroyed()) { win.focus(); return; }
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600,
    title: 'Studio — Video Affiliate', backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
  win.on('closed', () => { win = null; });
  return win;
}

function notify() { if (win && !win.isDestroyed()) win.webContents.send('studio:changed'); }

function register() {
  require('./post-ipc').register(() => win, notify);
  require('./logo-ipc').register(() => win);
  ipcMain.handle('studio:list', async () => { await db.open(); return { jobs: db.listJobs(), settings: publicSettings() }; });

  // ── Cài đặt tài khoản ──
  ipcMain.handle('studio:accounts', async () => {
    await db.open();
    return { settings: publicSettings(), veo3: accounts.listVeo3(), gpt: accounts.listGpt(), drive: accounts.listDrive() };
  });
  const wrap = (fn) => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, error: e.message }; } };
  const log = (m) => { if (win && !win.isDestroyed()) win.webContents.send('studio:log', m); };
  ipcMain.handle('studio:loginVeo3', wrap(async () => {
    const email = await accounts.loginVeo3(log);
    await db.open(); db.setSettings({ veo3Email: email }); notify();
    return { email };
  }));
  ipcMain.handle('studio:loginGpt', wrap(async () => {
    const acc = await accounts.loginGpt(log);
    await db.open(); db.setSettings({ gptAccount: acc }); notify();
    return { account: acc };
  }));
  ipcMain.handle('studio:loginDrive', wrap(async () => {
    await db.open();
    const s = db.getSettings();
    const email = await accounts.loginDrive({ clientId: s.driveClientId, clientSecret: s.driveClientSecret }, (url) => {
      const w = new BrowserWindow({ width: 600, height: 720, autoHideMenuBar: true, title: 'Google Drive — Đăng nhập', parent: win || undefined });
      w.loadURL(url);
      return () => { if (!w.isDestroyed()) w.close(); };
    });
    db.setSettings({ driveEmail: email }); notify();
    return { email };
  }));
  ipcMain.handle('studio:checkDrive', wrap(async () => {
    await db.open();
    const s = db.getSettings();
    if (!s.driveEmail) throw new Error('Chưa chọn tài khoản Google');
    return accounts.checkDriveFolder({ email: s.driveEmail, folder: s.driveFolder, clientId: s.driveClientId, clientSecret: s.driveClientSecret });
  }));

  ipcMain.handle('studio:get', async (_e, id) => {
    await db.open();
    const j = db.getJob(id);
    if (!j) return null;
    // file đã có trong thư mục job (ảnh ref, video…) để popup hiển thị
    j.files = fs.existsSync(j.dir) ? fs.readdirSync(j.dir).map((f) => path.join(j.dir, f)) : [];
    return j;
  });

  ipcMain.handle('studio:import', async () => {
    const r = await dialog.showOpenDialog(win || undefined, { title: 'Chọn file Excel job', filters: [{ name: 'Excel', extensions: ['xlsx'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    await db.open();
    const { jobs } = await readJobs(r.filePaths[0]);
    let added = 0, updated = 0; const skipped = [];
    for (const j of jobs) {
      const res = db.addJob(j);
      if (res.updated) updated++;
      else if (res.id && !res.skipped) added++;
      else skipped.push({ stt: j.stt, reason: res.skipped });
    }
    db.save(); notify();
    return { file: path.basename(r.filePaths[0]), total: jobs.length, added, updated, skipped };
  });

  ipcMain.handle('studio:addJob', async (_e, j) => {
    await db.open();
    const res = db.addJob({ ...j, duration: j.duration ? Number(j.duration) : null, source_file: 'thủ công' });
    db.save(); notify();
    return res;
  });

  ipcMain.handle('studio:setSettings', async (_e, s) => {
    await db.open();
    const patch = { ...s };
    if (!patch.driveClientSecret) delete patch.driveClientSecret;   // để trống = giữ secret cũ
    if (patch.driveFolder != null && patch.driveFolder !== '' && !accounts.driveFolderId(patch.driveFolder)) throw new Error('Link/ID thư mục Drive không hợp lệ');
    db.setSettings(patch); notify(); return publicSettings();
  });

  ipcMain.handle('studio:openLink', async (_e, url) => {
    url = String(url || '');
    if (/^https?:\/\//i.test(url)) { await shell.openExternal(url); return true; }   // link web
    if (fs.existsSync(url)) { shell.showItemInFolder(url); return true; }             // file trên máy
    return false;
  });

  ipcMain.handle('studio:openFolder', async (_e, id) => {
    await db.open();
    const dir = id ? db.getJob(id).dir : db.DATA_DIR;
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
}

module.exports = { register, openWindow, notify };
