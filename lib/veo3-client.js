const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const os = require('os');
const logger = require('./logger');

function findChromePath() {
  const plat = process.platform;
  const candidates = [process.env.CHROME_PATH];
  if (plat === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(os.homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else if (plat === 'win32') {
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(os.homedir(), 'AppData', 'Local', 'Chromium', 'Application', 'chrome.exe'),
      path.join(os.homedir(), 'scoop', 'apps', 'googlechrome', 'current', 'chrome.exe'),
      path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    );
  } else {
    candidates.push('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser');
  }
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

const DEFAULT_TOKEN_FILE = path.join(__dirname, '..', '.veo3-token.json');
const DEFAULT_COOKIES_FILE = path.join(__dirname, '..', '.veo3-cookies.json');
const REFRESH_THRESHOLD_MS = 10 * 60 * 1000;

class Veo3Client {
  constructor(config) {
    this.config = config;
    this.browser = null;
    this.page = null;
    this._token = null;
    this._tokenCaptured = false;
    this._cachedProjectId = null;
  }

  _tokenFile() { return (this.config && this.config.TOKEN_FILE) || DEFAULT_TOKEN_FILE; }
  _cookiesFile() { return (this.config && this.config.COOKIES_FILE) || DEFAULT_COOKIES_FILE; }

  async getCurrentEmail(onLog = () => {}) {
    if (this._token && this._token.email) return this._token.email;
    const t = await this._loadToken();
    if (t && t.email) return t.email;
    return '';
  }

  static async create(config, onLog = console.log, opts = {}) {
    const client = new Veo3Client(config);
    client._browserOpts = opts || {};   // { isolated, debugPort } — cô lập cho đa tài khoản
    const cached = client._loadToken();
    const hasCookies = fs.existsSync(client._cookiesFile());

    if (cached) {
      const isValid = await client._validateToken(cached, onLog);
      if (isValid) {
        client._token = cached;
        client._tokenCaptured = false;
        onLog('✅ Token valid (valid until ' + new Date(cached.expires_at).toLocaleTimeString() + ')');
        return client;
      }
    }

    const forceVisible = opts && opts.headless === false;
    if (hasCookies && !forceVisible) {
      onLog(' Token expired — trying headless browser with saved cookies...');
      try {
        await client._initBrowser(onLog, { headless: true });
        await client._navigateAndCapture(onLog);
        const token = await client._captureAndSaveToken(onLog);
        if (token) {
          onLog('✅ Token captured (headless)!');
          return client;
        }
      } catch (e) {
        onLog('  Headless attempt failed: ' + e.message);
      }
      try { await client.close(); } catch {}
    }

    onLog('🌐 Opening Chrome for login...');
    try {
      await client._initBrowser(onLog, { headless: false });
      const newToken = await client._navigateAndCapture(onLog, { visible: true });
      if (!newToken) throw new Error('Failed to capture token');
      await client._dumpCookies(onLog);
      onLog(' Cookies saved — future runs will be invisible!');
      return client;
    } catch (e) {
      try { await client.close(); } catch {}
      throw e;
    }
  }

  // ─── Cookies ──────────────────────────────────────────

  async _dumpCookies(onLog) {
    if (!this.page) return;
    try {
      let cookies = [];
      if (typeof this.browser.cookies === 'function') {
        cookies = await this.browser.cookies();
      } else if (this.browser.defaultBrowserContext && typeof this.browser.defaultBrowserContext().cookies === 'function') {
        cookies = await this.browser.defaultBrowserContext().cookies();
      } else {
        cookies = await this.page.cookies();
      }
      fs.writeFileSync(this._cookiesFile(), JSON.stringify(cookies, null, 2), 'utf-8');
      onLog(`🍪 ${cookies.length} cookies saved`);
    } catch (e) {
      onLog('⚠️  Failed to save cookies: ' + e.message);
    }
  }

  async _loadCookies() {
    if (!fs.existsSync(this._cookiesFile())) return [];
    try { return JSON.parse(fs.readFileSync(this._cookiesFile(), 'utf-8')); } catch { return []; }
  }

  // ─── Token persistence ────────────────────────────────

  _loadToken() {
    if (!fs.existsSync(this._tokenFile())) return null;
    try {
      const data = JSON.parse(fs.readFileSync(this._tokenFile(), 'utf-8'));
      if (data.access_token && data.expires_at) return data;
    } catch {}
    return null;
  }

  _saveToken(tokenData) {
    fs.writeFileSync(this._tokenFile(), JSON.stringify(tokenData, null, 2), 'utf-8');
  }

  _invalidateToken() {
    if (fs.existsSync(this._tokenFile())) {
      try { fs.unlinkSync(this._tokenFile()); } catch {}
    }
  }

  async _validateToken(tokenData, onLog) {
    const bufferMs = 5 * 60 * 1000;
    if (Date.now() + bufferMs >= tokenData.expires_at) {
      onLog('⏰ Token expired or expiring soon');
      return false;
    }
    return true;
  }

  async _captureAndSaveToken(onLog) {
    if (!this.page) return null;
    const result = await this.page.evaluate(async () => {
      try {
        const resp = await fetch('https://labs.google/fx/api/auth/session', {
          method: 'GET', credentials: 'include'
        });
        if (resp.ok) {
          const text = await resp.text();
          if (text && text.length > 10) {
            const data = JSON.parse(text);
            if (data.access_token) return JSON.stringify({ ok: true, ...data });
          }
        }
      } catch {}
      return JSON.stringify({ ok: false });
    });
    const r = JSON.parse(result);
    if (!r.ok || !r.access_token) return null;

    let email = r.email || '';
    if (!email) {
      try {
        email = await this.page.evaluate(() => document.querySelector('[data-email]')?.getAttribute('data-email') || '');
      } catch {}
    }
    if (!email) {
      try {
        email = await this.page.evaluate(() => document.body.innerHTML.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/)?.[1] || '');
      } catch {}
    }
    // Refresh headless đôi khi KHÔNG lộ email ra DOM/response (khác lần login đầu, có UI hiện).
    // Mất email ở đây sẽ làm verifyAccount/check tài khoản báo sai "trống" dù access_token vẫn còn
    // hợp lệ → giữ lại email đã biết trước đó (in-memory hoặc token cũ đã lưu) thay vì ghi đè rỗng.
    if (!email) {
      email = (this._token && this._token.email) || (this._loadToken() || {}).email || '';
    }
    const tokenData = {
      access_token: r.access_token,
      expires_at: r.expires ? new Date(r.expires).getTime() : Date.now() + 55 * 60 * 1000,
      captured_at: Date.now(),
      email
    };
    const maxExpiry = Date.now() + 55 * 60 * 1000;
    if (tokenData.expires_at > maxExpiry) tokenData.expires_at = maxExpiry;
    this._saveToken(tokenData);
    this._token = tokenData;
    this._tokenCaptured = true;
    onLog('💾 Token saved (valid until ' + new Date(tokenData.expires_at).toLocaleTimeString() + ')');
    if (email) onLog('   Account: ' + email);
    return tokenData;
  }

  // ─── Browser management ───────────────────────────────

  // Vá các tín hiệu automation mà Google dùng để chặn login. Chạy TRƯỚC khi document của trang
  // được tạo (evaluateOnNewDocument) nên áp dụng cho mọi lần điều hướng, gồm cả accounts.google.com.
  async _applyStealth(page) {
    try {
      await page.evaluateOnNewDocument(() => {
        try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); } catch {}
        try { delete navigator.__proto__.webdriver; } catch {}
        try { Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en', 'vi'] }); } catch {}
        try {
          if (!window.chrome) window.chrome = { runtime: {} };
        } catch {}
      });
    } catch {}
  }

  async _initBrowser(onLog, { headless = true } = {}) {
    // Cô lập đa tài khoản: mỗi client 1 Chrome riêng + remote-debugging-port riêng.
    const isolated = !!(this._browserOpts && this._browserOpts.isolated);
    const debugPort = this._browserOpts && this._browserOpts.debugPort;
    const profileDir = this.config.CHROME_PROFILE;
    if (fs.existsSync(profileDir)) {
      for (const f of fs.readdirSync(profileDir)) {
        if (f.includes('Singleton') || f.includes('lock') || f.includes('LOCK')) {
          try { fs.unlinkSync(path.join(profileDir, f)); } catch {}
        }
      }
    } else {
      fs.mkdirSync(profileDir, { recursive: true });
    }

    let chromePath = this.config.CHROME_PATH;
    if (chromePath && !fs.existsSync(chromePath)) chromePath = null;
    if (!chromePath) {
      chromePath = findChromePath();
      if (chromePath) onLog(`🔍 Auto-detected Chrome at: ${chromePath}`);
    }
    if (!chromePath) {
      throw new Error(
        'Chrome not found. Set CHROME_PATH env var or install Chrome.\n' +
        '  macOS: /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n' +
        '  Windows: C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      );
    }

    onLog(headless ? '🕶️ Launching headless Chrome (invisible)...' : '🌐 Launching visible Chrome...');
    onLog(`  Chrome path: ${chromePath}`);
    onLog(`  Profile: ${profileDir}`);

    // KHÔNG dùng Chrome chung (cổng 9222) khi chạy cô lập đa tài khoản → mỗi account 1 instance riêng.
    if (!isolated) {
      try {
        this.browser = await puppeteer.connect({ browserURL: 'http://localhost:9222', defaultViewport: null });
        this._connectedExisting = true;
        onLog('  ✅ Connected to existing Chrome on port 9222');
        const pages = await this.browser.pages();
        this.page = pages[0] || await this.browser.newPage();
        return;
      } catch (e) {
        onLog(`  Cannot connect to port 9222 (${e.message}), launching new instance...`);
      }
    }

    const launchArgs = ['--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled', '--no-sandbox', '--disable-features=ChromeWhatsNewUI', '--disable-dev-shm-usage'];
    if (debugPort) launchArgs.push(`--remote-debugging-port=${debugPort}`);
    // offscreen: cửa sổ thật (reCAPTCHA cần) nhưng đặt NGOÀI màn hình → "chạy nền", không đập vào mắt.
    if (this._browserOpts && this._browserOpts.offscreen && !headless) {
      launchArgs.push('--window-position=-32000,-32000', '--window-size=1200,800');
    }
    this.browser = await puppeteer.launch({
      executablePath: chromePath,
      headless: headless ? true : false,
      defaultViewport: null,
      userDataDir: profileDir,
      args: launchArgs,
      // Google chặn "Sign in with Google" khi thấy cờ automation. Bỏ --enable-automation
      // (puppeteer tự thêm) để navigator.webdriver không bị set = true → login Google không bị block.
      ignoreDefaultArgs: ['--enable-automation'],
    }).catch(err => {
      onLog(`  ❌ Launch error: ${err.message}`);
      throw err;
    });
    this._connectedExisting = false;

    const pages = await this.browser.pages();
    this.page = pages[0] || await this.browser.newPage();
    // Ẩn dấu vết automation trên MỌI trang/popup (kể cả màn đăng nhập Google mở ở tab mới):
    // xoá navigator.webdriver — đây là tín hiệu chính khiến Google báo "browser may not be secure".
    this._applyStealth(this.page).catch(() => {});
    this.browser.on('targetcreated', async (t) => {
      try { const p = await t.page(); if (p) this._applyStealth(p).catch(() => {}); } catch {}
    });
    const cookies = await this._loadCookies();
    if (cookies.length > 0) {
      try { await this.page.setCookie(...cookies); } catch {}
      onLog(`🍪 Loaded ${cookies.length} saved cookies`);
    }
  }

  async _navigateAndCapture(onLog, { visible = false } = {}) {
    onLog('🔐 Navigating to labs.google...');
    const gotoResult = await this.page.goto(this.config.FLOW_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => {
      onLog(`⚠️ Goto warning: ${e.message}`);
      return null;
    });
    if (gotoResult) onLog(`📍 Page loaded: ${gotoResult.url()}`);
    else {
      try { onLog(`📍 Current URL: ${await this.page.url()}`); } catch {}
    }
    if (visible) {
      onLog('⏳ Chrome is open — please log in to your Google account at labs.google');
      onLog('⏳ Script will wait up to 10 minutes...');
      let lastLabsUrl = 0;
      for (let i = 0; i < 200; i++) {
        await new Promise(r => setTimeout(r, 3000));
        if (this.browser && !this.browser.isConnected()) {
          onLog('⚠️ Browser disconnected — Chrome may have crashed');
          break;
        }
        try {
          const url = await this.page.url();
          const onLabs = url.includes('labs.google');
          if (onLabs) lastLabsUrl = i;

          // Chỉ capture token khi page ĐANG ở labs.google (cùng origin, tránh CSP block)
          if (onLabs) {
            const token = await this._captureAndSaveToken(onLog);
            if (token) {
              onLog('✅ Login detected — token captured!');
              return token;
            }
          }

          // Nếu user đã login xong mà OAuth redirect không về labs.google,
          // tự navigate về để hoàn tất
          if (!onLabs && i > 40 && i - lastLabsUrl > 20) {
            onLog('🔄 Chuyển hướng về labs.google để hoàn tất đăng nhập...');
            await this.page.goto(this.config.FLOW_URL, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          }
        } catch (e) {
          onLog(`⚠️ Poll ${i} error: ${e.message}`);
        }
        if (i % 10 === 0) {
          try { onLog(`📍 Status ${i}: URL=${(await this.page.url()).substring(0, 80)}`); } catch {}
        }
        if (i === 0) onLog('⏳ Waiting for login in Chrome window...');
        if (i === 20) onLog('⏳ Still waiting... (1 minute)');
        if (i === 50) onLog('⏳ Still waiting... (2.5 minutes)');
        if (i === 100) onLog('⏳ Still waiting... (5 minutes)');
      }
      if (this.browser && this.browser.isConnected()) {
        onLog('⚠️ Login timeout after 10 minutes. Token could not be captured.');
      }
      return null;
    }
    await new Promise(r => setTimeout(r, 5000));
    const url = this.page.url();
    if (url.includes('labs.google')) onLog('✅ Session active (headless)!');
    else onLog('⚠️  Page URL: ' + url.substring(0, 60));
    await new Promise(r => setTimeout(r, 3000));
  }

  async _refreshBrowserSession(onLog) {
    await this.close();
    const hasCookies = fs.existsSync(this._cookiesFile());
    const forceVisible = this._browserOpts && this._browserOpts.headless === false;
    await this._initBrowser(onLog, { headless: forceVisible ? false : hasCookies });
    await this._navigateAndCapture(onLog);
  }

  // ─── Public: token ────────────────────────────────────

  async getToken(onLog = () => {}) {
    if (this._token && !this._tokenCaptured) {
      const bufferMs = 5 * 60 * 1000;
      if (Date.now() + bufferMs < this._token.expires_at) return this._token.access_token;
    }
    if (!this.browser || !this.browser.isConnected()) {
      onLog?.('🔄 Refreshing token...');
      await this._refreshBrowserSession(onLog);
    }
    const tokenData = await this._captureAndSaveToken(onLog);
    if (!tokenData) throw new Error('Failed to capture token');
    return tokenData.access_token;
  }

  async getRecaptchaToken(action = 'VIDEO_GENERATION') {
    if (!this.browser) throw new Error('Browser not initialized');
    // Simulate human behavior so reCAPTCHA v3 scores "real user"
    try {
      await this.page.evaluate(() => { window.scrollTo(0, Math.floor(Math.random() * 400) + 100); });
      await this.page.mouse.move(150 + Math.random() * 300, 150 + Math.random() * 300);
      await new Promise(r => setTimeout(r, 800 + Math.random() * 600));
      await this.page.evaluate(() => { window.scrollTo(0, Math.floor(Math.random() * 200)); });
      await this.page.mouse.move(250 + Math.random() * 200, 200 + Math.random() * 200);
      await new Promise(r => setTimeout(r, 400 + Math.random() * 400));
    } catch {}
    const result = await this.page.evaluate(async (rcKey, actionName) => {
      if (typeof window.grecaptcha === 'undefined' || typeof window.grecaptcha.enterprise === 'undefined') {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = 'https://www.google.com/recaptcha/enterprise.js?render=' + rcKey;
          s.onload = resolve;
          s.onerror = reject;
          document.head.appendChild(s);
        });
        await new Promise(r => setTimeout(r, 2000));
      }
      const rcToken = await new Promise((resolve, reject) => {
        window.grecaptcha.enterprise.ready(async () => {
          try { resolve(await window.grecaptcha.enterprise.execute(rcKey, { action: actionName })); }
          catch (e) { reject(e); }
        });
      });
      return JSON.stringify({ ok: true, token: rcToken });
    }, this.config.RECAPTCHA_KEY, action);
    const r = JSON.parse(result);
    if (!r.ok) throw new Error('reCAPTCHA failed');
    return r.token;
  }

  // page.evaluate có thể ném "Execution context was destroyed" khi trang Flow (SPA, chế độ
  // browser HIỆN) tự điều hướng giữa lúc poll/tải. Context mới sẵn sàng ngay sau đó → thử lại.
  async _safeEvaluate(fn, ...args) {
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        if (!this.page || this.page.isClosed()) {   // page bị đóng → lấy lại 1 page trên đúng origin
          await this.ensureBrowser();
          if (!this.page || this.page.isClosed()) {
            this.page = await this.browser.newPage();
            await this.page.goto(this.config.FLOW_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
          }
        }
        return await this.page.evaluate(fn, ...args);
      } catch (err) {
        const m = String((err && err.message) || '');
        const transient = /Execution context was destroyed|Cannot find context|Target closed|detached Frame|page has been closed|Session closed/i.test(m);
        if (!transient || attempt === 3) throw err;
        lastErr = err;
        try { await this.page.waitForNavigation({ timeout: 3000, waitUntil: 'domcontentloaded' }); } catch {}
        await new Promise(r => setTimeout(r, 1200));
      }
    }
    throw lastErr;
  }

  async ensureBrowser(onLog = () => {}) {
    if (this.browser && this.browser.isConnected()) return;
    const hasCookies = fs.existsSync(this._cookiesFile());
    // Reskin/gen bị reCAPTCHA chặn (UNUSUAL_ACTIVITY) khi chạy HEADLESS → cho phép ép browser HIỆN
    // qua opts.headless === false (parallel-gen/casting truyền vào). Browser hiện dùng profile đã
    // đăng nhập sẵn nên reCAPTCHA chấm điểm "người thật" và submit qua được.
    const forceVisible = this._browserOpts && this._browserOpts.headless === false;
    const maxRetries = 2;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        await this._initBrowser(onLog, { headless: forceVisible ? false : hasCookies });
        if (forceVisible) {
          onLog('🌐 Browser visible — chờ login nếu cần...');
          await this._navigateAndCapture(onLog, { visible: true });
        } else {
          await this._navigateAndCapture(onLog);
          await this._captureAndSaveToken(onLog);
        }
        return;
      } catch (err) {
        if (attempt < maxRetries) {
          onLog(`  Browser init attempt ${attempt} failed, retrying...`);
          await this.close();
          await new Promise(r => setTimeout(r, 2000));
        } else {
          throw err;
        }
      }
    }
  }

  async close() {
    if (this.page) {
      try { await this.page.close(); } catch {}
      this.page = null;
    }
    if (this.browser) {
      try { await this.browser.close(); } catch {}
      if (!this._connectedExisting) {
        try { await this.browser.process()?.kill('SIGKILL'); } catch {}
      }
      this.browser = null;
    }
  }
}

module.exports = { Veo3Client };

require('./veo3-upload');
require('./veo3-download');
require('./veo3-gen');
