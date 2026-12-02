const { Veo3Client } = require('./veo3-client');
const logger = require('./logger');

// ─── Generate Image ─────────────────────────────────────

// Upload nhiều ảnh tham chiếu → trả về danh sách URI (để tái dùng cho nhiều lần gen, KHỎI upload lại).
Veo3Client.prototype.uploadRefImages = async function (base64List = [], { concurrency = 6, onLog = () => {} } = {}) {
  if (!base64List.length) return [];
  await this.ensureBrowser(onLog);
  try { await this.getToken(onLog); } catch (e) { onLog('⚠️ warm token: ' + e.message); }   // warm trước khi song song
  const out = new Array(base64List.length);
  let next = 0;
  const worker = async () => { let i; while ((i = next++) < base64List.length) { out[i] = await this.uploadImage(base64List[i]); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, base64List.length)) }, worker));
  return out;
};

// Sinh ảnh từ prompt + ảnh tham chiếu. Có thể truyền refs (base64 → tự upload) HOẶC refUris (đã upload sẵn).
Veo3Client.prototype.generateImage = async function ({ prompt, model = 'GEM_PIX_2', aspectRatio = 'IMAGE_ASPECT_RATIO_PORTRAIT', refs = [], refUris = null, projectId, onLog = () => {} }) {
  await this.ensureBrowser(onLog);
  const token = await this.getToken(onLog);
  const rcToken = await this.getRecaptchaToken('IMAGE_GENERATION');
  const batchId = crypto.randomUUID().toLowerCase();
  const seed = Math.floor(Math.random() * 900000) + 100000;
  const projId = projectId || 'img-' + Date.now();
  const uris = (Array.isArray(refUris) && refUris.length) ? refUris
    : (refs.length > 0 ? await Promise.all(refs.map(r => this.uploadImage(r))) : []);

  const result = await this.page.evaluate(async (promptText, rcKey, modelKey, ar, seed, bId, tok, rcTok, projId, refJson) => {
    const refs = JSON.parse(refJson);
    const payload = {
      clientContext: { recaptchaContext: { token: rcTok, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' }, projectId: projId, tool: 'PINHOLE', sessionId: crypto.randomUUID() },
      mediaGenerationContext: { batchId: bId }, useNewMedia: true,
      requests: [{ clientContext: { recaptchaContext: { token: rcTok, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' }, projectId: projId, tool: 'PINHOLE', sessionId: crypto.randomUUID() }, imageModelName: modelKey, imageAspectRatio: ar, structuredPrompt: { parts: [{ text: promptText }] }, seed, imageInputs: refs.map(uri => ({ name: uri })) }]
    };
    const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/projects/' + projId + '/flowMedia:batchGenerateImages', {
      method: 'POST', credentials: 'include',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'text/plain;charset=UTF-8', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' },
      body: JSON.stringify(payload)
    });
    return JSON.stringify({ status: resp.status, body: await resp.json() });
  }, prompt, this.config.RECAPTCHA_KEY, model, aspectRatio, seed, batchId, token, rcToken, projId, JSON.stringify(uris));

  const data = JSON.parse(result);
  if (data.status === 401 || data.body?.error?.code === 401) this._invalidateToken();
  if (data.status !== 200) throw new Error('Image gen HTTP ' + data.status + ': ' + JSON.stringify(data.body).substring(0, 400));
  // Một số response trả ảnh ở vị trí khác nhau → dò nhiều khả năng.
  const m = data.body?.media?.[0];
  const fifeUrl = m?.image?.generatedImage?.fifeUrl || m?.image?.fifeUrl || m?.generatedImage?.fifeUrl || m?.fifeUrl
    || data.body?.images?.[0]?.fifeUrl || data.body?.generatedImages?.[0]?.fifeUrl;
  if (!fifeUrl) throw new Error('Veo3 không trả ảnh (model có thể từ chối prompt/ref). Body: ' + JSON.stringify(data.body).substring(0, 400));
  return fifeUrl;
};

// Sinh NHIỀU ảnh trong 1 lần gọi (mỗi item 1 request: prompt + 1+ refUris) → trả [{ fifeUrl, name }].
// Mỗi item có thể truyền `refUri` (string, 1 ảnh) hoặc `refUris` (string[], nhiều ảnh).
// `name` = media URI trên Veo3 (tái dùng trực tiếp, KHỎI upload lại). Nhanh hơn nhiều so với gọi từng ảnh.
Veo3Client.prototype.generateImagesBatch = async function ({ items = [], model = 'GEM_PIX_2', aspectRatio = 'IMAGE_ASPECT_RATIO_PORTRAIT', projectId, onLog = () => {} }) {
  if (!items.length) return [];
  await this.ensureBrowser(onLog);
  const token = await this.getToken(onLog);
  const rcToken = await this.getRecaptchaToken('IMAGE_GENERATION');
  const batchId = crypto.randomUUID().toLowerCase();
  const projId = projectId || 'img-' + Date.now();
  const reqs = items.map((it) => ({
    prompt: it.prompt || '',
    refUris: it.refUris || (it.refUri ? [it.refUri] : []),
    seed: Math.floor(Math.random() * 900000) + 100000,
  }));

  const result = await this.page.evaluate(async (modelKey, ar, bId, tok, rcTok, projId, reqsJson) => {
    const reqList = JSON.parse(reqsJson);
    const payload = {
      clientContext: { recaptchaContext: { token: rcTok, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' }, projectId: projId, tool: 'PINHOLE', sessionId: crypto.randomUUID() },
      mediaGenerationContext: { batchId: bId }, useNewMedia: true,
      requests: reqList.map((r) => ({ clientContext: { recaptchaContext: { token: rcTok, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' }, projectId: projId, tool: 'PINHOLE', sessionId: crypto.randomUUID() }, imageModelName: modelKey, imageAspectRatio: ar, structuredPrompt: { parts: [{ text: r.prompt }] }, seed: r.seed, imageInputs: r.refUris.map(uri => ({ name: uri })) }))
    };
    const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/projects/' + projId + '/flowMedia:batchGenerateImages', {
      method: 'POST', credentials: 'include',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'text/plain;charset=UTF-8', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' },
      body: JSON.stringify(payload)
    });
    return JSON.stringify({ status: resp.status, body: await resp.json() });
  }, model, aspectRatio, batchId, token, rcToken, projId, JSON.stringify(reqs));

  const data = JSON.parse(result);
  if (data.status === 401 || data.body?.error?.code === 401) this._invalidateToken();
  if (data.status !== 200) throw new Error('Image gen HTTP ' + data.status + ': ' + JSON.stringify(data.body).substring(0, 400));
  const media = data.body?.media || data.body?.generatedImages || [];
  return media.map((m) => ({
    fifeUrl: m?.image?.generatedImage?.fifeUrl || m?.image?.fifeUrl || m?.generatedImage?.fifeUrl || m?.fifeUrl || null,
    name: m?.name || m?.media?.name || m?.image?.name || m?.mediaId || null,
  }));
};

// ─── Generate Video (text-to-video) ─────────────────────

Veo3Client.prototype.generateVideo = async function ({ prompt, model = 'abra_t2v', aspectRatio = 'VIDEO_ASPECT_RATIO_PORTRAIT', onLog = () => {} }) {
  await this.ensureBrowser(onLog);
  const token = await this.getToken(onLog);
  const rcToken = await this.getRecaptchaToken('VIDEO_GENERATION');
  const batchId = crypto.randomUUID().toLowerCase();
  const seed = Math.floor(Math.random() * 99000) + 1000;
  const projectId = this.config.PROJECT_ID || 'vid-' + Date.now();

  const result = await this.page.evaluate(async (promptText, rcKey, modelKey, ar, seed, bId, tok, rcTok, projId) => {
    const payload = {
      mediaGenerationContext: { batchId: bId, audioFailurePreference: 'BLOCK_SILENCED_VIDEOS' },
      clientContext: { recaptchaContext: { token: rcTok, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' }, projectId: projId, tool: 'PINHOLE', userPaygateTier: 'PAYGATE_TIER_ONE', sessionId: crypto.randomUUID() },
      useV2ModelConfig: true,
      requests: [{ aspectRatio: ar, seed, textInput: { structuredPrompt: { parts: [{ text: promptText }] } }, videoModelKey: modelKey, metadata: {} }]
    };
    const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/video:batchAsyncGenerateVideoText', {
      method: 'POST', credentials: 'include',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'text/plain;charset=UTF-8', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' },
      body: JSON.stringify(payload)
    });
    return JSON.stringify({ status: resp.status, body: await resp.json() });
  }, prompt, this.config.RECAPTCHA_KEY, model, aspectRatio, seed, batchId, token, rcToken, projectId);

  const data = JSON.parse(result);
  if (data.status !== 200) {
    if (data.status === 401 || data.body?.error?.code === 401) this._invalidateToken();
    logger.debug('veo3-gen-error', { api: 'video:batchAsyncGenerateVideoText', status: data.status, model, aspectRatio, projectId, body: data.body });
    throw new Error('Video gen failed: ' + JSON.stringify(data.body).substring(0, 500));
  }
  const ops = data.body?.operations;
  const media = data.body?.media;
  const opName = ops?.[0]?.operation?.name || media?.[0]?.name || data.body?.workflows?.[0]?.metadata?.primaryMediaId;
  if (!opName) throw new Error('No operation name: ' + JSON.stringify(data.body).substring(0, 300));
  return { operationName: opName, projectId };
};

// ─── Generate Video with References (image-to-video) ────

Veo3Client.prototype.generateVideoWithReferences = async function ({ prompt, model = 'abra_r2v', aspectRatio = 'VIDEO_ASPECT_RATIO_PORTRAIT', refUris = [], audioFailurePreference = 'BLOCK_SILENCED_VIDEOS', onLog = () => {} }) {
  await this.ensureBrowser(onLog);
  const token = await this.getToken(onLog);
  const rcToken = await this.getRecaptchaToken('VIDEO_GENERATION');
  const batchId = crypto.randomUUID().toLowerCase();
  const seed = Math.floor(Math.random() * 99000) + 1000;
  const projectId = this.config.PROJECT_ID || this._cachedProjectId || 'vid-' + Date.now();
  if (!this.config.PROJECT_ID && !this._cachedProjectId) onLog('  ⚠️ No projectId — reference media may not be found.');
  if (!refUris.length) throw new Error('No reference URIs provided');
  onLog(`  Using ${refUris.length} reference(s)...`);

  const result = await this.page.evaluate(async (promptText, rcKey, modelKey, ar, seed, bId, tok, rcTok, projId, refJson, audioPref) => {
    const uris = JSON.parse(refJson);
    const payload = {
      mediaGenerationContext: { batchId: bId, audioFailurePreference: audioPref },
      clientContext: { recaptchaContext: { token: rcTok, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' }, projectId: projId, tool: 'PINHOLE', sessionId: crypto.randomUUID() },
      useV2ModelConfig: true,
      requests: [{
        aspectRatio: ar, seed,
        textInput: { structuredPrompt: { parts: [{ text: promptText }] } },
        videoModelKey: modelKey, metadata: {},
        referenceImages: uris.map(uri => ({ mediaId: uri, imageUsageType: 'IMAGE_USAGE_TYPE_ASSET' })),
      }]
    };
    const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/video:batchAsyncGenerateVideoReferenceImages', {
      method: 'POST', credentials: 'include',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'text/plain;charset=UTF-8', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' },
      body: JSON.stringify(payload)
    });
    return JSON.stringify({ status: resp.status, body: await resp.json() });
  }, prompt, this.config.RECAPTCHA_KEY, model, aspectRatio, seed, batchId, token, rcToken, projectId, JSON.stringify(refUris), audioFailurePreference);

  const data = JSON.parse(result);
  if (data.status !== 200) {
    if (data.status === 401 || data.body?.error?.code === 401) this._invalidateToken();
    logger.debug('veo3-gen-ref-error', { api: 'video:batchAsyncGenerateVideoReferenceImages', status: data.status, model, aspectRatio, projectId, refUris, body: data.body });
    throw new Error('Video gen with references failed: ' + JSON.stringify(data.body).substring(0, 500));
  }
  const ops = data.body?.operations;
  const media = data.body?.media;
  const workflow = data.body?.workflows?.[0];
  const opName = media?.[0]?.name || workflow?.metadata?.primaryMediaId || ops?.[0]?.operation?.name;
  onLog(`  OP name: ${opName}, projectId: ${projectId}`);
  if (!opName) throw new Error('No operation name: ' + JSON.stringify(data.body).substring(0, 300));
  return { operationName: opName, projectId };
};

// ─── Edit Video (reskin) ──────────────────────────────

Veo3Client.prototype.editVideoWithReferences = async function ({ prompt, videoUri, refImageUris = [], aspectRatio = 'VIDEO_ASPECT_RATIO_PORTRAIT', duration = 5, model = 'abra_edit', onLog = () => {} }) {
  await this.ensureBrowser(onLog);
  const token = await this.getToken(onLog);
  const rcToken = await this.getRecaptchaToken('VIDEO_GENERATION');
  const batchId = crypto.randomUUID().toLowerCase();
  const seed = Math.floor(Math.random() * 99000) + 1000;
  const projectId = this.config.PROJECT_ID || this._cachedProjectId || 'vid-' + Date.now();
  if (!projectId || projectId.startsWith('vid-')) onLog('  ⚠️ No real projectId — media may not be found.');
  if (!videoUri) throw new Error('Reskin needs video URI');
  const frames = Math.max(24, Math.round(Number(duration || 5) * 24));
  onLog(`  Reskin: video + ${refImageUris.length} images (${frames} frames)...`);
  onLog(`  Prompt: ${String(prompt).slice(0, 160)}${String(prompt).length > 160 ? '…' : ''}`);

  const result = await this.page.evaluate(async (promptText, modelKey, ar, seed, bId, tok, rcTok, projId, vId, refJson, frameCount) => {
    const refIds = JSON.parse(refJson);
    const payload = {
      mediaGenerationContext: { batchId: bId, audioFailurePreference: 'BLOCK_SILENCED_VIDEOS' },
      clientContext: { recaptchaContext: { token: rcTok, applicationType: 'RECAPTCHA_APPLICATION_TYPE_WEB' }, projectId: projId, tool: 'PINHOLE', userPaygateTier: 'PAYGATE_TIER_ONE', sessionId: crypto.randomUUID() },
      requests: [{
        aspectRatio: ar, seed,
        textInput: { structuredPrompt: { parts: [{ text: promptText }] } },
        videoModelKey: modelKey, metadata: {},
        videoInput: { mediaId: vId, startFrameIndex: 0, endFrameIndex: frameCount },
        referenceImages: refIds.map(id => ({ mediaId: id, imageUsageType: 'IMAGE_USAGE_TYPE_ASSET' })),
      }]
    };
    const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/video:batchAsyncGenerateVideoEditVideo', {
      method: 'POST', credentials: 'include',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'text/plain;charset=UTF-8', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' },
      body: JSON.stringify(payload)
    });
    return JSON.stringify({ status: resp.status, body: await resp.json() });
  }, prompt, model, aspectRatio, seed, batchId, token, rcToken, projectId, videoUri, JSON.stringify(refImageUris), frames);

  const data = JSON.parse(result);
  if (data.status !== 200) {
    if (data.status === 401 || data.body?.error?.code === 401) this._invalidateToken();
    logger.debug('veo3-edit-video-error', { api: 'video:batchAsyncGenerateVideoEditVideo', status: data.status, model, aspectRatio, projectId, videoUri, refImageUris, body: data.body });
    throw new Error('Reskin video failed: ' + JSON.stringify(data.body).substring(0, 500));
  }
  const ops = data.body?.operations;
  const media = data.body?.media;
  const workflow = data.body?.workflows?.[0];
  const opName = media?.[0]?.name || workflow?.metadata?.primaryMediaId || ops?.[0]?.operation?.name;
  onLog(`  OP name: ${opName}, projectId: ${projectId}`);
  if (!opName) throw new Error('No operation name: ' + JSON.stringify(data.body).substring(0, 300));
  return { operationName: opName, projectId };
};

// ─── Poll video status ──────────────────────────────────

Veo3Client.prototype.pollVideo = async function (operationName, projectId, onProgress, onLog = () => {}) {
  if (!this._token || Date.now() + 5 * 60 * 1000 >= this._token.expires_at) await this.ensureBrowser(onLog);
  const token = await this.getToken(onLog);
  for (let i = 1; i <= 60; i++) {
    await new Promise(r => setTimeout(r, 10000));
    const result = await this._safeEvaluate(async (opName, projId, tok) => {
      const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/video:batchCheckAsyncVideoGenerationStatus', {
        method: 'POST', credentials: 'include',
        headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'text/plain;charset=UTF-8', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' },
        body: JSON.stringify({ media: [{ name: opName, projectId: projId }] })
      });
      return JSON.stringify({ body: await resp.json() });
    }, operationName, projectId, token);
    const pd = JSON.parse(result);
    const me = pd.body?.media?.[0] || pd.body?.workflows?.[0];
    const meta = me?.mediaMetadata?.mediaStatus;
    const status = meta?.mediaGenerationStatus || me?.mediaGenerationStatus || meta?.state || 'UNKNOWN';
    onProgress?.(i, status);
    if (status === 'MEDIA_GENERATION_STATUS_SUCCESSFUL') return me?.name || meta?.generatedMedia?.[0]?.name;
    if (status === 'MEDIA_GENERATION_STATUS_FAILED') {
      const errDetail = me?.error?.message || meta?.error?.message || me?.mediaMetadata?.error?.message || JSON.stringify(me).substring(0, 500);
      logger.debug('veo3-poll-failed', { api: 'video:batchCheckAsyncVideoGenerationStatus', operationName, projectId, detail: me });
      throw new Error('Video failed: ' + errDetail);
    }
  }
  throw new Error('Video generation timed out');
};

Veo3Client.prototype.checkBatch = async function (operations, onLog = () => {}) {
  if (!operations.length) return [];
  if (!this._token || Date.now() + 5 * 60 * 1000 >= this._token.expires_at) await this.ensureBrowser(onLog);
  const token = await this.getToken(onLog);
  const mediaReq = operations.map(o => ({ name: o.operationName, projectId: o.projectId }));

  const result = await this._safeEvaluate(async (media, tok) => {
    const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/video:batchCheckAsyncVideoGenerationStatus', {
      method: 'POST', credentials: 'include',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'text/plain;charset=UTF-8', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' },
      body: JSON.stringify({ media })
    });
    return JSON.stringify({ status: resp.status, body: await resp.json() });
  }, mediaReq, token);

  const data = JSON.parse(result);
  const arr = data.body?.media || data.body?.workflows || [];
  return operations.map((op, i) => {
    const me = arr[i] || {};
    const meta = me?.mediaMetadata?.mediaStatus;
    const status = meta?.mediaGenerationStatus || me?.mediaGenerationStatus || meta?.state || 'UNKNOWN';
    const mediaName = me?.name || meta?.generatedMedia?.[0]?.name || null;
    const error = me?.error?.message || meta?.error?.message
      || me?.mediaMetadata?.mediaStatus?.error?.message
      || meta?.raiResult?.reason || me?.raiResult?.reason
      || (me?.raiResult ? JSON.stringify(me.raiResult).slice(0, 240) : null)
      || (meta?.raiFilteredReason ? String(meta.raiFilteredReason) : null)
      || null;
    return { operationName: op.operationName, status, mediaName, error };
  });
};

// ─── Project management ────────────────────────────────
// (Bỏ Veo3Client.listProjects — KHÔNG gọi Veo3 searchUserProjects nữa.
//  Danh sách dự án lấy từ backend/DB, xem db.listProjects + IPC pipeline:listAccountProjects.)

Veo3Client.prototype._getOrCreateProjectId = async function (token, projectName = 'GenVideo') {
  await this.ensureBrowser();
  // Dùng token từ ensureBrowser (fresh, cùng phiên Chrome) — token tham số có thể là cache cũ đã hết hạn
  const freshToken = await this.getToken();
  const result = await this.page.evaluate(async (tok, name) => {
    try {
      // CSRF token từ cookie (một số tài khoản/region yêu cầu — giống bản test chẩn đoán).
      // Cookie NextAuth dạng "<token>|<hash>" (thường lưu thành "<token>%7C<hash>") — server chỉ
      // cần phần TOKEN trước dấu phân tách, gửi cả chuỗi (kèm hash) sẽ bị từ chối là sai CSRF → 401.
      let csrfToken = '';
      try {
        for (const [k, v] of document.cookie.split(';').map(c => c.trim().split('='))) {
          if (/xsrf|csrf|__Host-.*sid/i.test(k)) { csrfToken = decodeURIComponent(v).split('|')[0]; break; }
        }
      } catch {}
      const headers = { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/fx/vi/tools/flow' };
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
      const resp = await fetch('https://labs.google/fx/api/trpc/project.createProject', {
        method: 'POST', credentials: 'include',
        headers,
        body: JSON.stringify({ json: { projectTitle: name, toolName: 'PINHOLE' } })
      });
      const body = await resp.json();
      if (!resp.ok) return JSON.stringify({ error: 'HTTP ' + resp.status, detail: JSON.stringify(body).substring(0, 500) });
      return JSON.stringify({ ok: true, body });
    } catch (e) {
      return JSON.stringify({ error: e.toString() });
    }
  }, freshToken, projectName);

  const r = JSON.parse(result);
  if (r.ok && r.body?.result?.data?.json?.result?.projectId) {
    return r.body.result.data.json.result.projectId;
  }

  const errMsg = r.error || r.body?.error?.message || JSON.stringify(r).substring(0, 200);
  const detail = r.detail ? ' — chi tiết: ' + r.detail : '';
  if (/40[13]/.test(String(errMsg))) {
    throw new Error('Phiên đăng nhập Veo3 hết hạn hoặc tài khoản chưa kích hoạt Veo3 (HTTP 401/403). Hãy ĐĂNG NHẬP LẠI (nút 🔁 trong Pool); nếu là tài khoản mới, mở labs.google/fx đăng nhập rồi tạo thử 1 project BẰNG TAY (chấp nhận điều khoản) trước.' + detail);
  }
  throw new Error(`Failed to create Veo3 project: ${errMsg}${detail}`);
};

Veo3Client.prototype._deleteProject = async function (projectId) {
  await this.ensureBrowser();
  const freshToken = await this.getToken();
  const result = await this.page.evaluate(async (tok, pid) => {
    try {
      let csrfToken = '';
      try {
        for (const [k, v] of document.cookie.split(';').map(c => c.trim().split('='))) {
          if (/xsrf|csrf|__Host-.*sid/i.test(k)) { csrfToken = decodeURIComponent(v).split('|')[0]; break; }
        }
      } catch {}
      const headers = { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/fx/vi/tools/flow' };
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
      const resp = await fetch('https://labs.google/fx/api/trpc/project.deleteProject', {
        method: 'POST', credentials: 'include',
        headers,
        body: JSON.stringify({ json: { projectToDeleteId: pid } })
      });
      const body = await resp.json();
      if (!resp.ok) return JSON.stringify({ error: 'HTTP ' + resp.status, detail: JSON.stringify(body).substring(0, 500) });
      return JSON.stringify({ ok: true });
    } catch (e) {
      return JSON.stringify({ error: e.toString() });
    }
  }, freshToken, projectId);

  const r = JSON.parse(result);
  if (r.ok) return true;
  throw new Error('Failed to delete Veo3 project: ' + (r.error || r.detail || JSON.stringify(r).substring(0, 200)));
};
