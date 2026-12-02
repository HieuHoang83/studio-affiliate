// Cover the Veo watermark with a round shop logo.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const BIN = path.join(__dirname, '..', 'bin');
const FFMPEG = path.join(BIN, 'ffmpeg.exe');
const FFPROBE = path.join(BIN, 'ffprobe.exe');

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    const out = []; let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (c) => c === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${path.basename(cmd)} exit ${c}: ${err.slice(-400)}`)));
  });
}

async function probe(video) {
  const o = await run(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', video]);
  const j = JSON.parse(o.toString());
  return { w: j.streams[0].width, h: j.streams[0].height, dur: parseFloat(j.format.duration) };
}

// Watermark = pixels that stay static across frames and are brighter than the area around them.
// Search region: bottom-right corner. Falls back to a default box when nothing static is found.
async function findWatermark(video, { frames = 10 } = {}) {
  const { w, h, dur } = await probe(video);
  const rw = Math.round(w * 0.34), rh = Math.round(h * 0.16);
  const rx = w - rw, ry = h - rh;
  const raw = await run(FFMPEG, ['-v', 'error', '-i', video, '-vf',
    `fps=${(frames / dur).toFixed(5)},crop=${rw}:${rh}:${rx}:${ry},format=gray`,
    '-frames:v', String(frames), '-f', 'rawvideo', '-']);
  const n = Math.floor(raw.length / (rw * rh));
  // default box measured on Veo output 720x1280: sparkle at x585 y1155, 50x50
  const fallback = { x: Math.round(w * 0.8125), y: Math.round(h * 0.9023), w: Math.round(w * 0.0694), h: Math.round(w * 0.0694), found: false };
  const win = 24; // refine only inside the default box +-win px
  if (n < 3) return fallback;
  const size = rw * rh, R = 12;
  // per frame: brightness above the local surroundings. A fixed watermark stays brighter than its
  // surroundings in every frame, while the moving scene does not.
  const dm = new Float32Array(size), dsq = new Float32Array(size);
  for (let f = 0; f < n; f++) {
    const fr = raw.subarray(f * size, (f + 1) * size);
    const ii = new Float64Array((rw + 1) * (rh + 1));
    for (let y = 0; y < rh; y++) { let row = 0; for (let x = 0; x < rw; x++) { row += fr[y * rw + x]; ii[(y + 1) * (rw + 1) + x + 1] = ii[y * (rw + 1) + x + 1] + row; } }
    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
      const xa = Math.max(0, x - R), xb = Math.min(rw, x + R + 1), ya = Math.max(0, y - R), yb = Math.min(rh, y + R + 1);
      const s = ii[yb * (rw + 1) + xb] - ii[ya * (rw + 1) + xb] - ii[yb * (rw + 1) + xa] + ii[ya * (rw + 1) + xa];
      const d = fr[y * rw + x] - s / ((xb - xa) * (yb - ya));
      dm[y * rw + x] += d / n; dsq[y * rw + x] += d * d / n;
    }
  }
  const cand = [];
  for (let i = 0; i < size; i++) {
    const sd = Math.sqrt(Math.max(0, dsq[i] - dm[i] * dm[i]));
    const px = rx + (i % rw), py = ry + ((i / rw) | 0);
    if (px < fallback.x - win || px > fallback.x + fallback.w + win || py < fallback.y - win || py > fallback.y + fallback.h + win) continue;
    if (dm[i] > 6 && sd < 14) cand.push(i);
  }
  // keep pixels with enough neighbours (drop isolated noise)
  const mask = new Uint8Array(size); cand.forEach((i) => { mask[i] = 1; });
  let x0 = rw, y0 = rh, x1 = -1, y1 = -1, cnt = 0;
  for (const i of cand) {
    const x = i % rw, y = (i / rw) | 0;
    let nb = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < rw && yy < rh) nb += mask[yy * rw + xx];
    }
    if (nb >= 8) { cnt++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (cnt < 40 || x1 - x0 > rw * 0.6 || y1 - y0 > rh * 0.6) return fallback;
  return { x: rx + x0, y: ry + y0, w: x1 - x0 + 1, h: y1 - y0 + 1, found: true };
}

// Round PNG: ffmpeg geq alpha mask, outside the circle is transparent.
async function makeRound(logo, outPng, size = 512) {
  const r = size / 2;
  await run(FFMPEG, ['-v', 'error', '-y', '-i', logo, '-vf',
    `crop='min(iw,ih)':'min(iw,ih)',scale=${size}:${size},format=rgba,` +
    `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*clip(${r}-hypot(X-${r - 0.5},Y-${r - 0.5})+0.5,0,1)'`,
    '-frames:v', '1', outPng]);
  return outPng;
}

const BRAND = path.join(__dirname, '..', 'data', 'brand');
const LOGO_DIR = path.join(BRAND, 'logos');
const DEFAULT_LOGO = 'logo_round.png';
const EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

function listLogos() {
  if (!fs.existsSync(LOGO_DIR)) return [];
  return fs.readdirSync(LOGO_DIR).filter((f) => EXTS.includes(path.extname(f).toLowerCase())).sort();
}

// logo: đường dẫn ảnh; bỏ trống → logo đã chọn trong Settings (mặc định logo_round.png).
async function selectedLogoPath() {
  const db = require('./db');
  await db.open();
  const names = listLogos();
  const want = db.getSettings().logo || DEFAULT_LOGO;
  const name = names.includes(want) ? want : (names.includes(DEFAULT_LOGO) ? DEFAULT_LOGO : names[0]);
  if (!name) throw new Error('Chưa có logo trong ' + LOGO_DIR);
  return path.join(LOGO_DIR, name);
}

async function overlayLogo({ input, logo, out, onStatus = () => {} }) {
  if (!logo) logo = await selectedLogoPath();
  const cache = path.join(BRAND, '_cache');
  fs.mkdirSync(cache, { recursive: true });
  onStatus('Tim watermark');
  const box = await findWatermark(input);
  const margin = Math.max(6, Math.round(Math.max(box.w, box.h) * 0.15));
  const d = Math.round(Math.max(box.w, box.h) + margin * 2);
  const { w, h } = await probe(input);
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const x = Math.max(0, Math.min(w - d, Math.round(cx - d / 2)));
  const y = Math.max(0, Math.min(h - d, Math.round(cy - d / 2)));
  onStatus('Cat logo tron');
  const round = await makeRound(logo, path.join(cache, 'round.png'), 512);
  onStatus('Chen logo');
  await run(FFMPEG, ['-v', 'error', '-y', '-i', input, '-i', round, '-filter_complex',
    `[1:v]scale=${d}:${d}[l];[0:v][l]overlay=${x}:${y}:format=auto,format=yuv420p[v]`,
    '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-c:a', 'copy', '-movflags', '+faststart', out]);
  onStatus('Xong');
  return { out, box, logo: { x, y, size: d } };
}

module.exports = { overlayLogo, findWatermark, makeRound, selectedLogoPath, listLogos, LOGO_DIR, DEFAULT_LOGO, EXTS };

if (require.main === module) {
  const root = path.join(__dirname, '..', 'data');
  overlayLogo({
    input: path.join(root, 'post', 'result_edit.mp4'),
    out: path.join(root, 'post', 'result_logo_cfg.mp4'),
    onStatus: (s) => console.log(s),
  }).then((r) => console.log(JSON.stringify(r))).catch((e) => { console.error(e); process.exit(1); });
}



