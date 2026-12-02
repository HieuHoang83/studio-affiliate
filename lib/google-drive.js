const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const crypto = require('crypto');

// Cần quyền GHI (tạo folder + upload video), không chỉ đọc. drive.readonly chỉ cho đọc → upload
// báo "insufficient authentication scopes". Dùng scope drive đầy đủ (đọc folder + tạo/ghi file).
const SCOPES = 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';

function makeId() {
  return crypto.randomBytes(16).toString('hex');
}

function apiRequest(method, url, accessToken, body, contentType) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: u.hostname, path: u.pathname + u.search,
      method,
      headers: { 'Authorization': 'Bearer ' + accessToken },
    };
    if (body) {
      opts.headers['Content-Length'] = Buffer.byteLength(body);
      if (contentType) opts.headers['Content-Type'] = contentType;
    }
    const req = https.request(opts, (res) => {
      let chunks = '';
      res.on('data', (c) => chunks += c);
      res.on('end', () => {
        try { resolve(JSON.parse(chunks)); }
        catch { resolve({ error: chunks }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function startAuthServer() {
  const state = makeId();
  let resolveCode, rejectCode;
  const codePromise = new Promise((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/oauth2callback') {
      const code = u.searchParams.get('code');
      const returnedState = u.searchParams.get('state');
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end('<h3>Lỗi: không nhận được mã xác thực</h3><p>Vui lòng thử lại.</p>');
        rejectCode(new Error('No code received'));
        return;
      }
      if (returnedState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end('<h3>Lỗi: state mismatch</h3>');
        rejectCode(new Error('State mismatch'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h3>✅ Xác thực thành công!</h3><p>Bạn có thể đóng tab này và quay lại ứng dụng.</p>');
      server.close();
      resolveCode({ code, state });
    }
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
      resolve({ server, redirectUri, state, codePromise });
    });
    server.on('error', reject);
  });
}

function uploadMultipart(localPath, fileName, mimeType, parentFolderId, accessToken) {
  const boundary = '--------' + Date.now().toString(36);
  const metadata = { name: fileName, parents: parentFolderId ? [parentFolderId] : [] };
  const metaStr = JSON.stringify(metadata);
  const fileBuf = fs.readFileSync(localPath);
  const head = Buffer.from(
    '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    metaStr + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: ' + mimeType + '\r\n\r\n'
  );
  const tail = Buffer.from('\r\n--' + boundary + '--\r\n');
  const totalLen = head.length + fileBuf.length + tail.length;

  return new Promise((resolve, reject) => {
    const u = new URL(UPLOAD_API + '?uploadType=multipart');
    const opts = {
      hostname: u.hostname, path: u.pathname + u.search,
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'multipart/related; boundary=' + boundary,
        'Content-Length': totalLen,
      },
    };
    const req = https.request(opts, (res) => {
      let chunks = '';
      res.on('data', (c) => chunks += c);
      res.on('end', () => {
        try { resolve(JSON.parse(chunks)); }
        catch { resolve({ error: chunks, id: null }); }
      });
    });
    req.on('error', reject);
    req.write(head);
    req.write(fileBuf);
    req.write(tail);
    req.end();
  });
}

class GoogleDrive {
  constructor(tokenDir) {
    this.tokenDir = tokenDir;
    if (!fs.existsSync(tokenDir)) fs.mkdirSync(tokenDir, { recursive: true });
    this._tokens = null;
    this._loadTokens();
  }

  _tokenPath(email) {
    return path.join(this.tokenDir, (email || 'default') + '.json');
  }

  _loadTokens() {
    try {
      const files = fs.readdirSync(this.tokenDir).filter(f => f.endsWith('.json') && f !== 'drive-config.json');
      for (const f of files) {
        try {
          const data = JSON.parse(fs.readFileSync(path.join(this.tokenDir, f), 'utf-8'));
          if (data && data.access_token) {
            this._tokens = data;
            return;
          }
        } catch {}
      }
    } catch {}
  }

  _saveTokens(tokens) {
    this._tokens = tokens;
    const p = this._tokenPath(tokens.email || 'default');
    fs.writeFileSync(p, JSON.stringify(tokens, null, 2));
  }

  isAuthenticated() {
    return !!(this._tokens && this._tokens.access_token);
  }

  getEmail() {
    return this._tokens?.email || null;
  }

  clear() {
    this._tokens = null;
    try {
      const dir = fs.readdirSync(this.tokenDir);
      for (const f of dir) fs.unlinkSync(path.join(this.tokenDir, f));
    } catch {}
  }

  getAuthUrl(clientId, redirectUri, state, loginHint) {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state: state || '',
    });
    if (loginHint) params.set('login_hint', loginHint);
    return AUTH_URL + '?' + params.toString();
  }

  async exchangeCode(clientId, clientSecret, code, redirectUri) {
    const u = new URL(TOKEN_URL);
    const body = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString();

    const data = await new Promise((resolve, reject) => {
      const opts = {
        hostname: u.hostname, path: u.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
      };
      const req = https.request(opts, (res) => {
        let chunks = '';
        res.on('data', (c) => chunks += c);
        res.on('end', () => {
          try { resolve(JSON.parse(chunks)); }
          catch { reject(new Error('Parse failed')); }
        });
      });
      req.on('error', reject);
      req.write(body);
      req.end();
    });

    if (data.error) throw new Error(data.error_description || data.error);
    if (!data.access_token) throw new Error('Không nhận được access token');

    // Lấy email từ userinfo endpoint
    let email = null;
    try {
      const info = await apiRequest('GET',
        'https://www.googleapis.com/oauth2/v2/userinfo?access_token=' + data.access_token,
        null, null, null
      );
      email = info.email || null;
    } catch {}

    const tokens = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || null,
      expiry: Date.now() + (data.expires_in || 3600) * 1000,
      email,
    };
    this._saveTokens(tokens);
    return tokens;
  }

  async _refreshAccessToken(clientId, clientSecret) {
    if (!this._tokens?.refresh_token) throw new Error('Không có refresh token — cần xác thực lại');

    const u = new URL(TOKEN_URL);
    const body = new URLSearchParams({
      refresh_token: this._tokens.refresh_token,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
    }).toString();

    const data = await new Promise((resolve, reject) => {
      const opts = {
        hostname: u.hostname, path: u.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
      };
      const req = https.request(opts, (res) => {
        let chunks = '';
        res.on('data', (c) => chunks += c);
        res.on('end', () => {
          try { resolve(JSON.parse(chunks)); }
          catch { reject(new Error('Refresh parse failed')); }
        });
      });
      req.on('error', reject);
      req.write(body);
      req.end();
    });

    if (data.error) throw new Error(data.error_description || data.error);
    this._tokens.access_token = data.access_token;
    this._tokens.expiry = Date.now() + (data.expires_in || 3600) * 1000;
    this._saveTokens(this._tokens);
    return data.access_token;
  }

  async _getAccessToken(clientId, clientSecret) {
    if (!this._tokens) throw new Error('Chưa xác thực Google Drive');

    if (this._tokens.expiry > Date.now() + 60000) {
      return this._tokens.access_token;
    }

    if (this._tokens.refresh_token) {
      return await this._refreshAccessToken(clientId, clientSecret);
    }

    throw new Error('Token hết hạn và không có refresh token — cần xác thực lại');
  }

  async uploadFile(localPath, fileName, mimeType, parentFolderId, clientId, clientSecret) {
    const token = await this._getAccessToken(clientId, clientSecret);
    return await uploadMultipart(
      localPath,
      fileName || path.basename(localPath),
      mimeType || 'application/octet-stream',
      parentFolderId,
      token
    );
  }

  async ensureFolder(folderName, parentId, clientId, clientSecret) {
    const token = await this._getAccessToken(clientId, clientSecret);

    const query = `name='${folderName.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    let searchUrl = DRIVE_API + '?q=' + encodeURIComponent(query);
    if (parentId) searchUrl += ' and \'' + parentId + '\' in parents';
    searchUrl += '&fields=files(id,name)';

    const search = await apiRequest('GET', searchUrl, token);
    if (search.files && search.files.length > 0) return search.files[0].id;

    const body = JSON.stringify({
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: parentId ? [parentId] : [],
    });
    const result = await apiRequest('POST', DRIVE_API + '?fields=id', token, body, 'application/json');
    if (result.id) return result.id;
    throw new Error('Không thể tạo thư mục: ' + (result.error?.message || 'unknown'));
  }

  async listFiles(parentId, clientId, clientSecret) {
    const token = await this._getAccessToken(clientId, clientSecret);
    let url = DRIVE_API + '?q=trashed=false';
    if (parentId) url += ' and \'' + parentId + '\' in parents';
    url += '&fields=files(id,name,mimeType,size,createdTime)&orderBy=createdTime desc';
    return await apiRequest('GET', url, token);
  }

  async downloadFile(fileId, destPath, clientId, clientSecret, onProgress) {
    const token = await this._getAccessToken(clientId, clientSecret);

    // Get file metadata first to check mimeType
    const meta = await apiRequest('GET', `${DRIVE_API}/${fileId}?fields=mimeType,name`, token);
    const mimeType = meta?.mimeType || '';

    // If it's a Google Workspace file (e.g. Google Doc, Sheet, Slides), use export endpoint
    if (mimeType.startsWith('application/vnd.google-apps.')) {
      const exportMimeMap = {
        'application/vnd.google-apps.document': 'application/pdf',
        'application/vnd.google-apps.spreadsheet': 'text/csv',
        'application/vnd.google-apps.presentation': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.google-apps.drawing': 'image/png',
        'application/vnd.google-apps.script': 'application/json',
      };
      const exportMime = exportMimeMap[mimeType] || 'application/pdf';
      const exportUrl = `${DRIVE_API}/${fileId}/export?mimeType=${encodeURIComponent(exportMime)}`;

      return new Promise((resolve, reject) => {
        const u = new URL(exportUrl);
        const opts = {
          hostname: u.hostname, path: u.pathname + u.search,
          method: 'GET',
          headers: { 'Authorization': 'Bearer ' + token },
        };
        const req = https.request(opts, (res) => {
          if (res.statusCode !== 200) {
            let err = '';
            res.on('data', (c) => err += c);
            res.on('end', () => reject(new Error(`Drive export failed (${res.statusCode}): ${err.slice(0, 200)}`)));
            return;
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            require('fs').mkdirSync(require('path').dirname(destPath), { recursive: true });
            require('fs').writeFileSync(destPath, Buffer.concat(chunks));
            resolve(destPath);
          });
        });
        req.on('error', reject);
        req.end();
      });
    }

    const u = new URL(`${DRIVE_API}/${fileId}?alt=media`);
    return new Promise((resolve, reject) => {
      const opts = {
        hostname: u.hostname, path: u.pathname + u.search,
        method: 'GET',
        headers: { 'Authorization': 'Bearer ' + token },
      };
      const req = https.request(opts, (res) => {
        if (res.statusCode !== 200) {
          let err = '';
          res.on('data', (c) => err += c);
          res.on('end', () => reject(new Error(`Drive download failed (${res.statusCode}): ${err.slice(0, 200)}`)));
          return;
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let received = 0;
        const chunks = [];
        res.on('data', (c) => {
          chunks.push(c);
          received += c.length;
          if (onProgress && total) onProgress(received / total);
        });
        res.on('end', () => {
          require('fs').mkdirSync(require('path').dirname(destPath), { recursive: true });
          require('fs').writeFileSync(destPath, Buffer.concat(chunks));
          resolve(destPath);
        });
      });
      req.on('error', reject);
      req.end();
    });
  }
}

module.exports = { GoogleDrive, startAuthServer };
