/**
 * studio/core/prompt-step.js — bước "Prompt" của job Chỉ SP (không nhân vật).
 * Gửi MASTER RULE (rules/product-only.md) + thông tin sp + ảnh tham chiếu + thời lượng cho ChatGPT,
 * nhận 1 khối code = prompt.txt, tách lời thoại VIETNAMESE VOICE-OVER SCRIPT = voiceover.txt.
 * Video CÓ tiếng (giọng + nhạc + SFX): không thêm "silent / no audio" vào prompt.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const RULE_FILE = path.join(__dirname, '..', 'rules', 'product-only.md');

const BOTH_NOTE = 'Rule trên gồm MASTER RULE và phần ADVANCED PROMPT ENGINEERING ở cuối, cùng áp dụng; khi mâu thuẫn, thời lượng và yêu cầu của job được ưu tiên (không cố định 15 giây). Dùng cấu trúc 19 phần của MASTER RULE, rule nâng cao chỉ bổ sung cách phân tích và mô tả cảnh.';

const SKIP_OK = 'Bỏ qua bước trả lời OK. Dưới đây là thông tin và ảnh sản phẩm, hãy xuất ngay prompt cuối cùng.';

/** Thông tin sp (product.json) → chỉ phần dùng được: tên, giá, phân loại, tính năng... */
function productFacts(info) {
  const { url, image_urls, ...facts } = info || {};
  return facts;
}

/** Tin nhắn gửi ChatGPT. seconds = thời lượng của job. */
function buildMessage(info, images, seconds, { note = '', variant = '' } = {}) {
  const rule = fs.readFileSync(RULE_FILE, 'utf8');
  const f = productFacts(info);
  const lines = [
    rule.trimEnd(),
    '',
    BOTH_NOTE,
    '',
    SKIP_OK,
    '',
    'THÔNG TIN SẢN PHẨM (chỉ dùng những gì có ở đây, không bịa):',
    `- Tên: ${f.title || ''}`,
    `- Giá: ${f.price || ''}`,
    `- Phân loại: ${(f.variations || []).join(' | ')}`,
    `- Tính năng: ${(f.features || []).join('; ')}`,
    ...Object.keys(f).filter((k) => !['title', 'price', 'variations', 'features'].includes(k) && f[k] && (!Array.isArray(f[k]) || f[k].length))
      .map((k) => `- ${k}: ${typeof f[k] === 'string' ? f[k] : JSON.stringify(f[k])}`),
    '',
    `Các ảnh đính kèm (${images.length} ảnh) là ảnh tham chiếu sản phẩm đã lọc.${variant ? ` Phiên bản trong ảnh: ${variant}. Video chỉ dùng đúng phiên bản này.` : ''}`,
    `Thời lượng video: ${seconds} giây`,
    `(Dùng ${seconds} giây thay cho mọi chỗ ghi mặc định 15 giây trong rule; chia SCENE TIMELINE và lời thoại cho vừa ${seconds} giây.)`,
  ];
  if (note) lines.push('', `YÊU CẦU THÊM: ${note}`);
  return lines.join('\n');
}

/** Lời thoại: nội dung dưới tiêu đề "VIETNAMESE VOICE-OVER SCRIPT" đến tiêu đề phần kế tiếp. */
function extractVoiceover(prompt) {
  const ls = String(prompt).split(/\r?\n/);
  const isHead = (l) => /^\s*(?:#+\s*|\*\*)?(?:\d+[.)]\s*)?[A-Z][A-Z0-9 \-\/&()]{4,}(?:\*\*)?\s*:?\s*(?:\*\*)?$/.test(l.trim()) && !/[a-zà-ỹ]/.test(l);
  const s = ls.findIndex((l) => /VIETNAMESE VOICE-OVER SCRIPT/i.test(l) && isHead(l));
  if (s < 0) return '';
  let e = ls.length;
  for (let i = s + 1; i < ls.length; i++) if (isHead(ls[i])) { e = i; break; }
  return ls.slice(s + 1, e).join('\n').trim();
}

/** r = kết quả gpt.ask ({text, codes}). Trả {prompt, voiceover}. */
function parseAnswer(r) {
  const codes = (r.codes && r.codes.length ? r.codes : (r.code ? [r.code] : [])).filter(Boolean);
  const prompt = codes.length ? codes.reduce((a, b) => (b.length > a.length ? b : a)) : '';
  if (!prompt) throw new Error('ChatGPT không trả khối code prompt');
  const voiceover = extractVoiceover(prompt);
  if (!voiceover) throw new Error('Prompt thiếu phần VIETNAMESE VOICE-OVER SCRIPT');
  return { prompt, voiceover };
}

/**
 * Chạy bước: ghi <dir>/prompt.txt + <dir>/voiceover.txt.
 * @param gpt ChatGPTWeb đã tạo sẵn
 * @param info product.json đã đọc
 * @param images đường dẫn ảnh tham chiếu (ref_*.jpg)
 */
async function runPromptStep(gpt, { info, images, seconds, dir, note = '', variant = '' }) {
  const msg = buildMessage(info, images, seconds, { note, variant });
  const r = await gpt.ask(msg, { files: images });
  const out = parseAnswer(r);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'prompt.txt'), out.prompt, 'utf8');
  fs.writeFileSync(path.join(dir, 'voiceover.txt'), out.voiceover, 'utf8');
  return out;
}

module.exports = { buildMessage, parseAnswer, extractVoiceover, runPromptStep, RULE_FILE };
