/**
 * Studio — app riêng tạo video affiliate từ Excel (Shopee + nhân vật + video mẫu → ChatGPT → Veo3 → Drive).
 * Chạy:  cd studio && npm install && npm start
 */
'use strict';
const { app, BrowserWindow } = require('electron');
const ipc = require('./core/ipc');

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { const w = BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });

app.whenReady().then(() => {
  ipc.register();
  ipc.openWindow();
});
app.on('window-all-closed', () => app.quit());
