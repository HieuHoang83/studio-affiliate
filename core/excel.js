/**
 * studio/excel.js — đọc file Excel input → danh sách job.
 * Cột (không phân biệt hoa/thường, có dấu hay không):
 *   STT | Link Shopee | Link nhân vật | Link video mẫu | Thời lượng | Ghi chú
 */
'use strict';
const path = require('path');
const ExcelJS = require('exceljs');

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd')
  .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

// tên cột đã chuẩn hoá → trường job
const COLS = {
  stt: 'stt',
  link_shopee: 'shopee_url', shopee: 'shopee_url', link_san_pham: 'shopee_url', link_sp: 'shopee_url', san_pham: 'shopee_url',
  link_nhan_vat: 'model_url', nhan_vat: 'model_url', link_anh_nhan_vat: 'model_url', anh_nhan_vat: 'model_url', link_nguoi_mau: 'model_url',
  link_video_mau: 'sample_url', video_mau: 'sample_url', link_video: 'sample_url',
  thoi_luong: 'duration', thoi_gian: 'duration', duration: 'duration',
  ghi_chu: 'note', note: 'note',
};

function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v.hyperlink) return v.hyperlink;           // ô dạng link
    if (v.text) return typeof v.text === 'string' ? v.text : (v.text.richText || []).map((t) => t.text).join('');
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if (v.result != null) return String(v.result);  // công thức
  }
  return String(v).trim();
}

async function readJobs(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('File Excel không có sheet');

  // Tìm dòng tiêu đề (trong 5 dòng đầu) có cột Link Shopee.
  let headRow = 0, map = {};
  for (let r = 1; r <= Math.min(5, ws.rowCount) && !headRow; r++) {
    const m = {};
    ws.getRow(r).eachCell((c, col) => { const f = COLS[norm(cellText(c.value))]; if (f && !Object.values(m).includes(f)) m[col] = f; });
    if (Object.values(m).includes('shopee_url')) { headRow = r; map = m; }
  }
  if (!headRow) throw new Error('Không tìm thấy cột "Link Shopee" trong 5 dòng đầu');

  const jobs = [];
  for (let r = headRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const j = { source_file: path.basename(file) };
    for (const [col, field] of Object.entries(map)) j[field] = cellText(row.getCell(Number(col)).value);
    if (!j.shopee_url) continue;
    j.stt = Number(j.stt) || null;
    // "10", "10s", "10 giây" → 10. Chữ lạ → NaN (job sẽ bị đánh lỗi, không chạy). Trống → null (dùng mặc định).
    const dt = String(j.duration || '').trim();
    j.duration_text = dt;
    j.duration = dt ? Number(dt.replace(/\s*(s|sec|giây|giay)$/i, '').replace(',', '.')) : null;
    jobs.push(j);
  }
  return { jobs, columns: Object.values(map) };
}

module.exports = { readJobs };
