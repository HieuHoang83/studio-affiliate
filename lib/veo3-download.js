const { Veo3Client } = require('./veo3-client');
const fs = require('fs');

// Tải 1 media (JSON base64) theo đúng name. Lỗi → ném (để caller lùi/ retry).
Veo3Client.prototype._fetchMediaToFile = async function (name, outputPath) {
  const token = await this.getToken();
  const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/media/' + name, {
    headers: { 'Authorization': 'Bearer ' + token, 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' }
  });
  if (!resp.ok) {
    if (resp.status === 401) this._invalidateToken();
    throw new Error('HTTP ' + resp.status);
  }
  const data = await resp.json();
  const b64 = data.video?.encodedVideo;
  if (!b64) throw new Error('No encodedVideo');
  fs.writeFileSync(outputPath, Buffer.from(b64, 'base64'));
  return outputPath;
};

/**
 * Tải video gen về.
 *  opts.upsampled=true → tải bản 1080 ("<mediaId>_upsampled" — Veo3 tự upscale 1080x1920 ở NỀN sau
 *    khi gen xong). Vì upscale chạy nền nên CHỜ (poll) tới khi bản 1080 sẵn sàng mới tải; chỉ lùi về
 *    720 nếu quá `maxWaitMs` (mặc định 10 phút). Cấu hình qua env VEO3_UPSAMPLE_WAIT_MS / _INTERVAL_MS.
 *  opts.onLog → log tiến trình chờ / độ phân giải.
 * Trả về outputPath (giữ nguyên giao kèo cũ cho các caller hiện có).
 */
Veo3Client.prototype.downloadVideo = async function (mediaId, outputPath, opts = {}) {
  const log = opts.onLog || (() => {});
  if (opts.upsampled) {
    const intervalMs = opts.upsampledIntervalMs || Number(process.env.VEO3_UPSAMPLE_INTERVAL_MS) || 8000;
    // Veo3 KHÔNG tự upscale clip mới → bản _upsampled chỉ có sau khi TRIGGER upscale (chưa làm).
    // Tạm chờ ngắn rồi lùi 720 để run không treo; khi đã có trigger sẽ chờ poll job upscale thật.
    const maxWaitMs = opts.upsampledWaitMs || Number(process.env.VEO3_UPSAMPLE_WAIT_MS) || 24000;
    const t0 = Date.now();
    let attempt = 0;
    while (true) {
      attempt++;
      try {
        await this._fetchMediaToFile(mediaId + '_upsampled', outputPath);
        log(`  ✅ Tải 1080 xong (chờ upscale ${Math.round((Date.now() - t0) / 1000)}s).`);
        return outputPath;
      } catch (e) {
        const waited = Date.now() - t0;
        if (waited >= maxWaitMs) {
          log(`  ⤵️ Bản 1080 vẫn chưa sẵn sàng sau ${Math.round(waited / 1000)}s → tải bản 720.`);
          break;
        }
        if (attempt === 1 || attempt % 3 === 0) log(`  ⏳ Chờ Veo3 upscale 1080… (${Math.round(waited / 1000)}s)`);
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
  }
  return this._fetchMediaToFile(mediaId, outputPath);
};

Veo3Client.prototype.downloadImage = async function (fifeUrl, outputPath) {
  const resp = await fetch(fifeUrl, { headers: { 'Referer': 'https://labs.google/' } });
  if (!resp.ok) throw new Error('Image download failed: HTTP ' + resp.status);
  fs.writeFileSync(outputPath, Buffer.from(await resp.arrayBuffer()));
  return outputPath;
};

/** Tải media (ảnh HOẶC video) về theo media name/uri đã upload. Thử nhiều dạng response. */
Veo3Client.prototype.downloadMediaFile = async function (mediaName, outputPath) {
  const token = await this.getToken();
  const resp = await fetch('https://aisandbox-pa.googleapis.com/v1/media/' + encodeURIComponent(mediaName), {
    headers: { 'Authorization': 'Bearer ' + token, 'Origin': 'https://labs.google', 'Referer': 'https://labs.google/' }
  });
  if (!resp.ok) {
    if (resp.status === 401) this._invalidateToken();
    throw new Error('Download failed: HTTP ' + resp.status);
  }
  const data = await resp.json();
  const b64 = data.video?.encodedVideo || data.image?.encodedImage || data.image?.imageBytes || data.encodedImage || data.imageBytes;
  if (b64) { fs.writeFileSync(outputPath, Buffer.from(b64, 'base64')); return outputPath; }
  const fife = data.image?.fifeUrl || data.fifeUrl || data.image?.servingUrl;
  if (fife) return this.downloadImage(fife, outputPath);
  throw new Error('Không có nội dung tải được trong media response');
};

Veo3Client.prototype.renameMedia = async function (mediaName, newName, projectId, onLog = () => {}) {
  const token = await this.getToken(onLog);

  const input = encodeURIComponent(JSON.stringify({ json: { projectId } }));
  const result = await this.page.evaluate(async (url) => {
    const r = await fetch(url, { credentials: 'include' });
    return JSON.stringify({ status: r.status, text: await r.text() });
  }, `https://labs.google/fx/api/trpc/flow.projectInitialData?input=${input}`);

  const resp = JSON.parse(result);
  if (resp.status !== 200) throw new Error('API error: HTTP ' + resp.status);
  const projectData = JSON.parse(resp.text).result?.data?.json;
  const workflows = projectData.projectContents?.workflows || [];
  const mediaList = projectData.projectContents?.media || [];

  const mediaItem = mediaList.find(m => m.name === mediaName);
  let workflowId = null;

  if (mediaItem && mediaItem.workflowId) {
    workflowId = mediaItem.workflowId;
  } else {
    const wf = workflows.find(w => w.metadata?.primaryMediaId === mediaName);
    if (wf) workflowId = wf.name;
  }

  if (!workflowId) {
    throw new Error(`No workflow found for media '${mediaName}'. Cannot rename.`);
  }

  const patchResp = await fetch(`https://aisandbox-pa.googleapis.com/v1/flowWorkflows/${workflowId}`, {
    method: 'PATCH',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json',
      'Origin': 'https://labs.google',
      'Referer': 'https://labs.google/',
    },
    body: JSON.stringify({
      workflow: { name: workflowId, projectId, metadata: { displayName: newName } },
      updateMask: 'metadata.displayName',
    }),
  });

  if (!patchResp.ok) {
    const text = await patchResp.text();
    throw new Error(`Rename failed: HTTP ${patchResp.status} — ${text.substring(0, 300)}`);
  }

  onLog(`  ✅ Renamed workflow ${workflowId} → "${newName}"`);
  return newName;
};
