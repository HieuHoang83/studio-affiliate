const { Veo3Client } = require('./veo3-client');
const fs = require('fs');
const path = require('path');
const logger = require('./logger');

// ─── Upload image ───────────────────────────────────────

Veo3Client.prototype._uploadImage = async function (b64, ext) {
  await this.ensureBrowser();
  const token = await this.getToken();

  let projectId = this.config.PROJECT_ID || this._cachedProjectId;
  if (!projectId) {
    projectId = await this._getOrCreateProjectId(token);
    this._cachedProjectId = projectId;
  }

  let cleanBase64 = b64;
  if (typeof cleanBase64 === 'string' && cleanBase64.includes(',')) cleanBase64 = cleanBase64.split(',')[1];

  const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
  const mimeType = mimeMap[ext] || 'image/jpeg';
  const fileName = 'ref_' + Date.now() + '.' + ext;

  const result = await this.page.evaluate(async (b64, tok, projId, mime, fname) => {
    const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/flow/uploadImage', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + tok,
        'Content-Type': 'application/json',
        'Origin': 'https://labs.google',
        'Referer': 'https://labs.google/'
      },
      body: JSON.stringify({
        clientContext: { projectId: projId, tool: 'PINHOLE' },
        imageBytes: b64, mimeType: mime, fileName: fname,
      })
    });
    const body = await resp.json();
    return JSON.stringify({ status: resp.status, body });
  }, cleanBase64, token, projectId, mimeType, fileName);

  const data = JSON.parse(result);
  const uri = data.body?.media?.name || data.body?.imageUri || data.body?.uri || data.body?.name;
  if (!uri) {
    logger.debug('veo3-upload-image-error', { api: 'flow/uploadImage', status: data.status, body: data.body });
    throw new Error('Image upload failed: ' + JSON.stringify(data.body).substring(0, 300));
  }
  return uri;
};

// ─── Upload video (chunked) ─────────────────────────────

Veo3Client.prototype._sendSeparateFinalize = async function (sessionUrl, token, videoSize, onLog) {
  const finalResp = await fetch(sessionUrl, {
    method: 'PUT',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Length': '0',
      'X-Goog-Upload-Command': 'finalize',
      'X-Goog-Upload-Offset': String(videoSize),
    },
  });
  const finalText = await finalResp.text();
  const finalStatus = finalResp.headers.get('X-Goog-Upload-Status');
  onLog?.(`    Separate finalize: HTTP ${finalResp.status}, status=${finalStatus}, body: ${finalText.substring(0, 300)}`);
  if (finalResp.status >= 200 && finalResp.status <= 201) {
    let mediaId = this.extractMediaId(finalText);
    if (!mediaId && finalStatus === 'final') mediaId = this._mediaIdFromHeaders(finalResp);
    if (mediaId) return mediaId;
  }
  if (finalStatus === 'final') {
    const headerUri = finalResp.headers.get('X-Goog-Upload-Resource-URI') || finalResp.headers.get('Location') || finalResp.headers.get('Content-Location');
    if (headerUri) {
      const idMatch = headerUri.match(/media\/[a-zA-Z0-9_-]+/);
      if (idMatch) return idMatch[0];
    }
  }
  onLog?.(`    ❌ Separate finalize headers: ${[...finalResp.headers].slice(0, 10).map(h => h.join(': ')).join(', ')}`);
  return null;
};

Veo3Client.prototype._uploadVideo = async function (videoBuffer, fileName, onLog) {
  await this.ensureBrowser(onLog);
  const token = await this.getToken(onLog);

  let projectId = this.config.PROJECT_ID || this._cachedProjectId;
  if (!projectId) {
    projectId = await this._getOrCreateProjectId(token);
    this._cachedProjectId = projectId;
  }

  const videoSize = videoBuffer.length;
  onLog?.(`  Video size: ${(videoSize / 1024 / 1024).toFixed(2)} MB`);
  onLog?.(`  Starting video upload session...`);

  const startResult = await this.page.evaluate(async (pId, size, tok) => {
    const resp = await fetch('https://labs.google/fx/api/upload-video?action=start', {
      method: 'POST', credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + tok,
        'X-Upload-Project-Id': pId,
        'X-Upload-Content-Length': String(size),
        'X-Upload-Content-Type': 'video/mp4',
        'Origin': 'https://labs.google',
        'Referer': 'https://labs.google/fx/vi/tools/flow'
      },
      body: '{}'
    });
    const text = await resp.text();
    return JSON.stringify({ status: resp.status, body: text });
  }, projectId, videoSize, token);

  const startData = JSON.parse(startResult);
  if (startData.status >= 300) throw new Error('Upload session start failed: HTTP ' + startData.status);
  const sessionUrl = JSON.parse(startData.body).sessionUrl;
  if (!sessionUrl) throw new Error('No sessionUrl: ' + startData.body.substring(0, 200));
  onLog?.(`  Session URL obtained, uploading chunks...`);

  const CHUNK = 1048576;
  const numChunks = Math.ceil(videoSize / CHUNK);
  let mediaId;

  for (let i = 0; i < numChunks; i++) {
    const offset = i * CHUNK;
    const chunk = videoBuffer.slice(offset, Math.min(offset + CHUNK, videoSize));
    const isLast = i === numChunks - 1;
    const contentLength = isLast ? String(videoSize) : String(chunk.length);
    const resp = await fetch(sessionUrl, {
      method: 'PUT',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'video/mp4',
        'Content-Length': String(chunk.length),
        'X-Goog-Upload-Command': isLast ? 'upload, finalize' : 'upload',
        'X-Goog-Upload-Offset': String(offset),
        'X-Goog-Upload-Content-Length': contentLength,
        'X-Goog-Upload-Content-Type': 'video/mp4',
      },
      body: chunk,
    });
    const text = await resp.text();
    const uploadStatus = resp.headers.get('X-Goog-Upload-Status');
    onLog?.(`    Chunk ${i + 1}/${numChunks}: HTTP ${resp.status}, status=${uploadStatus}`);
    if (isLast) {
      if (resp.status >= 200 && resp.status <= 201) {
        mediaId = this.extractMediaId(text) || this._mediaIdFromHeaders(resp);
      }
      if (!mediaId) {
        onLog?.(`    ❌ Headers: ${[...resp.headers].slice(0, 10).map(h => h.join(': ')).join(', ')}`);
      }
    }
  }

  // Fallback: nhịp "upload, finalize" gộp đôi khi không trả mediaId → gửi finalize RIÊNG 1 nhịp.
  if (!mediaId) {
    onLog?.(`  ⚠️ Finalize gộp không trả mediaId — thử finalize riêng...`);
    try { mediaId = await this._sendSeparateFinalize(sessionUrl, token, videoSize, onLog); } catch (e) { onLog?.(`    ❌ Finalize riêng lỗi: ${e.message}`); }
  }

  if (!mediaId) throw new Error('Video upload failed: no mediaId after finalize');
  onLog?.(`  ✅ Video uploaded: ${mediaId}`);
  return mediaId;
};

// ─── Public upload methods ──────────────────────────────

Veo3Client.prototype.uploadMedia = async function (base64Data, fileExt = 'jpg', onLog) {
  const videoExts = ['mp4', 'webm', 'mov', 'avi'];
  if (videoExts.includes(fileExt.toLowerCase())) {
    const buf = Buffer.from(base64Data, 'base64');
    return this._uploadVideo(buf, 'media_' + Date.now() + '.' + fileExt, onLog);
  }
  return this._uploadImage(base64Data, fileExt);
};

Veo3Client.prototype.uploadImage = async function (base64Data) {
  return this.uploadMedia(base64Data, 'jpg');
};

// Bỏ TIẾNG video trước khi upload lên Veo3 → tỉ lệ lỗi gen thấp hơn.
// `-c copy -an`: giữ nguyên stream video, chỉ bỏ audio (nhanh, không re-encode). Lỗi/ffmpeg thiếu → dùng bản gốc.
function stripAudioToTemp(inPath, onLog) {
  return new Promise((resolve) => {
    const out = inPath.replace(/\.[^.]+$/, '') + '.muted.mp4';
    const FFMPEG = require('../core/config').FFMPEG;
    const { spawn } = require('child_process');
    let p;
    try { p = spawn(FFMPEG, ['-y', '-i', inPath, '-c', 'copy', '-an', out]); }
    catch { return resolve(inPath); }
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', () => resolve(inPath));
    p.on('close', (code) => {
      if (code === 0 && fs.existsSync(out)) { onLog?.('  🔇 Đã bỏ tiếng video trước khi upload (giảm lỗi gen)'); resolve(out); }
      else resolve(inPath);   // copy không được (codec) → giữ bản gốc, vẫn upload được
    });
  });
}

Veo3Client.prototype.uploadMediaFromFile = async function (filePath, onLog) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const videoExts = ['mp4', 'webm', 'mov', 'avi'];
  const isVideo = videoExts.includes(ext);
  onLog?.(`  Uploading ${path.basename(filePath)} (${ext})...`);

  if (isVideo) {
    const muted = await stripAudioToTemp(filePath, onLog);
    const videoBuffer = fs.readFileSync(muted);
    try {
      const mediaId = await this._uploadVideo(videoBuffer, path.basename(filePath), onLog);
      onLog?.(`  ✅ Uploaded: ${mediaId}`);
      return mediaId;
    } finally {
      if (muted !== filePath) { try { fs.unlinkSync(muted); } catch {} }   // dọn file tạm muted
    }
  }

  const base64 = fs.readFileSync(filePath, 'base64');
  const uri = await this._uploadImage(base64, ext);
  onLog?.(`  ✅ Uploaded: ${uri}`);
  return uri;
};

// ─── Helpers ────────────────────────────────────────────

Veo3Client.prototype.extractMediaId = function (text) {
  try {
    const parsed = JSON.parse(text);
    return parsed.media?.name || parsed.mediaId || parsed.name || parsed.id
      || parsed.media?.mediaId || parsed.resourceName || parsed.resource?.name
      || parsed.resource?.mediaId || parsed.resource?.id || parsed.media?.resourceName
      || parsed.uploadDetails?.mediaId || parsed.uploadDetails?.name;
  } catch {}
  const guid = text.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i);
  if (guid) return guid[0];
  const pathMatch = text.match(/media\/[a-zA-Z0-9_-]+/);
  if (pathMatch) return pathMatch[0];
  const mediaPath = text.match(/projects\/[^/]+\/media\/[a-zA-Z0-9_-]+/);
  if (mediaPath) return mediaPath[0];
  return null;
};

Veo3Client.prototype._mediaIdFromHeaders = function (resp) {
  const headerUri = resp.headers.get('X-Goog-Upload-Resource-URI') || resp.headers.get('Location') || resp.headers.get('Content-Location');
  if (headerUri) {
    const idMatch = headerUri.match(/media\/[a-zA-Z0-9_-]+/);
    if (idMatch) return idMatch[0];
    const fullPath = headerUri.match(/projects\/[^/]+\/media\/[a-zA-Z0-9_-]+/);
    if (fullPath) return fullPath[0];
  }
  return null;
};
