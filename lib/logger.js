/**
 * Debug Logger — ghi log chi tiết ra file để soi lỗi (API nào, status, body)
 * =========================================================================
 * File: logs/debug-YYYY-MM-DD.log  (mỗi dòng 1 JSON)
 */
const fs = require('fs');
const path = require('path');

const LOG_DIR = require('../core/config').resolveDataDir('logs');

function ensureDir() { try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {} }
function logFile() { return path.join(LOG_DIR, 'debug-' + new Date().toISOString().slice(0, 10) + '.log'); }

function safe(o) {
  try {
    const s = JSON.stringify(o);
    if (s.length > 12000) return JSON.parse(s.slice(0, 0) + JSON.stringify({ truncated: true, preview: s.slice(0, 12000) }));
    return o;
  } catch { return { raw: String(o) }; }
}

/** Ghi 1 sự kiện debug. tag = loại (vd 'veo3-gen-error'), data = object chi tiết */
function debug(tag, data = {}) {
  ensureDir();
  const line = JSON.stringify({ ts: new Date().toISOString(), tag, ...safe(data) }) + '\n';
  try { fs.appendFileSync(logFile(), line, 'utf-8'); } catch {}
  // Cũng in ra console để onLog bắt được
  try { console.log(`[${tag}] ` + JSON.stringify(safe(data)).slice(0, 300)); } catch {}
}

module.exports = { debug, LOG_DIR, logFile };
