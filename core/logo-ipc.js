/**
 * studio/core/logo-ipc.js — chọn logo thay watermark Veo3 (thư mục data/brand/logos).
 * Kênh: logo:list, logo:select, logo:add, logo:openDir.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, shell } = require('electron');
const db = require('./db');
const { LOGO_DIR, DEFAULT_LOGO, EXTS, listLogos } = require('./logo');

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

function register(getWin) {
  const wrap = (fn) => async (...a) => {
    try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, error: e.message }; }
  };
  const state = async () => {
    await db.open();
    const names = listLogos();
    let selected = db.getSettings().logo || DEFAULT_LOGO;
    if (!names.includes(selected)) selected = names.includes(DEFAULT_LOGO) ? DEFAULT_LOGO : (names[0] || '');
    const items = names.map((name) => {
      const ext = path.extname(name).toLowerCase();
      return { name, src: `data:${MIME[ext] || 'image/png'};base64,${fs.readFileSync(path.join(LOGO_DIR, name)).toString('base64')}` };
    });
    return { items, selected };
  };

  ipcMain.handle('logo:list', wrap(state));

  ipcMain.handle('logo:select', wrap(async (_e, name) => {
    if (!listLogos().includes(name)) throw new Error('Không thấy logo này');
    await db.open(); db.setSettings({ logo: name });
    return state();
  }));

  ipcMain.handle('logo:add', wrap(async () => {
    const r = await dialog.showOpenDialog(getWin() || undefined, { title: 'Chọn ảnh logo', properties: ['openFile'], filters: [{ name: 'Ảnh', extensions: EXTS.map((e) => e.slice(1)) }] });
    if (r.canceled || !r.filePaths[0]) return { canceled: true, ...(await state()) };
    fs.mkdirSync(LOGO_DIR, { recursive: true });
    const src = r.filePaths[0];
    const ext = path.extname(src), base = path.basename(src, ext);
    let name = base + ext, i = 2;
    while (fs.existsSync(path.join(LOGO_DIR, name))) name = `${base}_${i++}${ext}`;
    fs.copyFileSync(src, path.join(LOGO_DIR, name));
    await db.open(); db.setSettings({ logo: name });
    return state();
  }));

  ipcMain.handle('logo:openDir', wrap(async () => {
    fs.mkdirSync(LOGO_DIR, { recursive: true });
    const err = await shell.openPath(LOGO_DIR);
    if (err) throw new Error(err);
    return {};
  }));
}

module.exports = { register };
