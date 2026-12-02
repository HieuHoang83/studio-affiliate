/**
 * chatgpt-web.js — dùng ChatGPT (chatgpt.com) bằng tài khoản của bạn qua Chrome thật.
 * Lái giao diện như người dùng: mở chat mới → đính kèm file → dán nội dung → gửi → đọc câu trả lời.
 * Phiên đăng nhập giữ trong .chatgpt-profile/ (đăng nhập tay 1 lần).
 */
'use strict';
const path = require('path');
const puppeteer = require('puppeteer-core');
const config = require('../core/config');

const fs = require('fs');
const URL = 'https://chatgpt.com/';
const PROFILE = config.resolveDataDir('.chatgpt-profile');                 // tài khoản "default" (cũ)
const ACCOUNTS_DIR = config.resolveDataDir('.chatgpt-accounts');                 // tài khoản khác: <tên>/profile

const safeName = (s) => String(s || '').trim().replace(/[^a-zA-Z0-9._@-]/g, '_');
function profileDirOf(account) {
  return !account || account === 'default' ? PROFILE : path.join(ACCOUNTS_DIR, safeName(account), 'profile');
}
/** Danh sách tài khoản ChatGPT đã có profile trên máy. */
function listAccounts() {
  const out = [];
  if (fs.existsSync(PROFILE)) out.push('default');
  if (fs.existsSync(ACCOUNTS_DIR)) {
    for (const d of fs.readdirSync(ACCOUNTS_DIR)) if (!d.startsWith('_') && fs.existsSync(path.join(ACCOUNTS_DIR, d, 'profile'))) out.push(d);
  }
  return out;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SEL = {
  composer: '.ProseMirror[contenteditable="true"], #prompt-textarea',
  send: 'button[aria-label="Send"], [data-testid="send-button"]',
  stop: 'button[aria-label^="Stop"], [data-testid="stop-button"]',
  file: 'input[type="file"][accept*="video"], input[type="file"][accept=""], input[type="file"]',
  assistant: '[data-content-search-unit-key$=":assistant"], [data-message-author-role="assistant"]',
  login: '[data-testid="login-button"]',
};

class ChatGPTWeb {
  /**
   * @param {string} [projectUrl] link 1 Project (không gian) trên ChatGPT, vd https://chatgpt.com/g/g-p-xxx/project
   *   → mỗi chat mới mở trong Project đó. Mặc định: CHATGPT_PROJECT_URL trong .env, không có thì chat thường.
   */
  constructor({ onLog = console.log, projectUrl = process.env.CHATGPT_PROJECT_URL, account = 'default' } = {}) {
    this.profileDir = profileDirOf(account);
    // Link 1 chat trong Project (/g/g-p-xxx/c/yyy) → đổi về trang Project để mỗi lần mở chat mới.
    const m = projectUrl && projectUrl.match(/^(https:\/\/chatgpt\.com\/g\/g-p-[^/]+)/);
    this.onLog = onLog; this.browser = null; this.page = null; this.startUrl = m ? `${m[1]}/project` : (projectUrl || URL);
  }

  async open() {
    if (this.page) return;
    this.browser = await puppeteer.launch({
      executablePath: config.CHROME_PATH, headless: false, userDataDir: this.profileDir,
      defaultViewport: null, protocolTimeout: 0,
      args: ['--no-first-run', '--disable-blink-features=AutomationControlled'],
      ignoreDefaultArgs: ['--enable-automation'],
    });
    this.page = (await this.browser.pages())[0] || await this.browser.newPage();
    await this._newChat(true);
  }

  async _newChat(first = false) {
    await this.page.goto(this.startUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    if (first) this.onLog(`🌐 Mở ChatGPT${this.startUrl !== URL ? ' (trong Project)' : ''}…`);
    await this.page.waitForSelector(SEL.composer, { visible: true, timeout: 120000 })
      .catch(() => { throw new Error('Không thấy ô chat ChatGPT'); });
    // Trang cho chat khi CHƯA đăng nhập (bản free, giới hạn file) → bắt buộc đăng nhập tài khoản thật.
    const t0 = Date.now();
    let warned = false;
    while (await this.page.$(SEL.login)) {
      if (!warned) { this.onLog('🔐 Chưa đăng nhập: hãy đăng nhập tài khoản ChatGPT Plus của bạn trong cửa sổ Chrome (chờ tối đa 3 phút)…'); warned = true; }
      if (Date.now() - t0 > 180000) throw new Error('Chưa đăng nhập ChatGPT');
      await sleep(3000);
    }
    if (warned) {
      this.onLog('✅ Đã đăng nhập');
      await this.page.goto(this.startUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await this.page.waitForSelector(SEL.composer, { visible: true, timeout: 60000 });
    }
    await sleep(1500);
  }

  /**
   * Gửi 1 tin nhắn (chat mới) kèm file, chờ trả lời xong.
   * @returns {Promise<{text:string, code:string|null}>}
   */
  async ask(text, { files = [], timeoutMs = 180000 } = {}) {
    await this.open();
    const p = this.page;
    if (this._used) await this._newChat();
    this._used = true;

    if (files.length) {
      // Chọn input nhận video + nhiều file (danh sách selector ghép bằng dấu phẩy trả theo thứ tự DOM, nên phải thử từng cái).
      let input = null;
      for (const s of SEL.file.split(',').map((x) => x.trim())) {
        for (const h of await p.$$(s)) { if (await h.evaluate((e) => e.multiple)) { input = h; break; } }
        if (input) break;
      }
      if (!input) throw new Error('Không tìm thấy nút đính kèm file');
      await input.uploadFile(...files);
      this.onLog(`📎 Đính kèm ${files.length} file…`);
    }

    // Dán nội dung (insertText nhanh hơn gõ từng phím, giữ nguyên xuống dòng).
    await p.click(SEL.composer);
    await p.evaluate((t) => document.execCommand('insertText', false, t), text);

    // Chờ upload xong (nút gửi bật) rồi gửi.
    const before = await p.$$eval(SEL.assistant, (a) => a.length);
    await sleep(2000);
    const t0 = Date.now();
    for (;;) {
      const ok = await p.$eval(SEL.send, (b) => !b.disabled).catch(() => false);
      if (ok) break;
      if (Date.now() - t0 > 90000) throw new Error('Upload file quá lâu / nút gửi không bật');
      await sleep(1000);
    }
    await p.click(SEL.send);
    this.onLog('⏳ Chờ ChatGPT trả lời…');

    // Chờ có câu trả lời mới, hết nút stop và nội dung đứng yên 3s.
    let last = '', stableSince = 0, lastLog = Date.now(), status = 'chưa có trả lời';
    for (;;) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`ChatGPT trả lời quá lâu (đã nhận ${last.length} ký tự)`);
      if (Date.now() - lastLog > 20000) { lastLog = Date.now(); this.onLog(`   … ${Math.round((Date.now() - t0) / 1000)}s, ${status}, ${last.length} ký tự`); }
      await sleep(1500);
      const st = await p.evaluate((sel, before) => {
        const all = document.querySelectorAll(sel.assistant);
        if (all.length <= before) return null;
        const m = all[all.length - 1];
        // Khối code: <pre> (giao diện cũ) hoặc <code> dạng khối (giao diện mới, không có <pre>). Bỏ code inline ngắn và phần tử lồng nhau.
        const els = [...m.querySelectorAll('pre, code')].filter((e) => e.tagName === 'PRE' || /\n/.test(e.textContent) || e.textContent.length > 120);
        const codes = els.filter((e) => !els.some((o) => o !== e && o.contains(e))).map((e) => e.textContent);
        const code = codes[0] || null;
        const busy = [...document.querySelectorAll(sel.stop)].some((b) => b.offsetParent !== null);   // nút Stop ẩn vẫn nằm trong DOM
        const text = m.innerText.replace(/^ChatGPT said:\s*/, '');
        return { text, code, codes, busy };
      }, SEL, before);
      status = !st ? 'chưa có trả lời' : st.busy ? 'đang viết' : 'xong?';
      if (!st || st.busy || !st.text.trim()) { stableSince = 0; continue; }
      if (st.text !== last) { last = st.text; stableSince = Date.now(); continue; }
      if (Date.now() - stableSince >= 5000) {
        // Khối code trên chatgpt.com có dòng nhãn ngôn ngữ ở đầu ("Plain text", "JSON"…) → bỏ.
        const clean = (s) => s.replace(/^\s*(plain ?text|text|json|markdown|md|txt)[ \t]*(\r?\n|(?=[\[{A-Z]))/i, '').trim();
        const codes = st.codes.map(clean);
        return { text: st.text.trim(), code: codes[0] || null, codes };
      }
    }
  }

  async close() { if (this.browser) await this.browser.close().catch(() => {}); this.browser = this.page = null; }
}

module.exports = { ChatGPTWeb, listAccounts, profileDirOf, safeName };
