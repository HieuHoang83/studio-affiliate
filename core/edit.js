/**
 * studio/core/edit.js — dựng nhẹ: phát hiện cắt cảnh, chuyển cảnh, zoom, bám beat.
 *
 * API:
 *   detectScenes(video, {threshold=0.3})                  → [giây]
 *   applyTransitions({input, cuts, style, dur, out})      → out (cùng thời lượng, giữ audio gốc)
 *   applyZoom({input, out, from, to, punchAt})            → out
 *   snapToBeats(cuts, beats, tol=0.3)                     → [giây]
 *   getBeats(audio)                                       → {bpm, beats[]}
 *   editVideo({input, audio, out, level, onStatus})       → {out, cuts, bpm, beats, steps}
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const config = require('./config');

const VENV_PY = path.join(config.resolveDataDir('py'), process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const ANALYZE = path.join(config.resolveDataDir('py'), 'analyze.py');
const TIMEOUT = 180000; // 3 phút
const noop = () => {};

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = '';
    const feed = (d) => { out += d.toString(); if (out.length > 200000) out = out.slice(-200000); };
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    const t = setTimeout(() => { p.kill(); reject(new Error('Quá thời gian: ' + path.basename(cmd))); }, TIMEOUT);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (c) => { clearTimeout(t); c === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} lỗi (${c}): ${out.slice(-600)}`)); });
  });
}
const ffmpeg = (args) => run(config.FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', ...args]);

function probe(p) {
  const r = spawnSync(config.FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration', '-of', 'json', p], { encoding: 'utf8' });
  const j = JSON.parse(r.stdout || '{}');
  const v = (j.streams || []).find((s) => s.codec_type === 'video') || {};
  const [a, b] = String(v.r_frame_rate || '30/1').split('/').map(Number);
  return {
    duration: Number(j.format && j.format.duration) || 0,
    width: v.width || 720, height: v.height || 1280,
    fps: Math.round((a / (b || 1)) * 1000) / 1000 || 30,
    hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio'),
  };
}

async function detectScenes(video, { threshold = 0.3 } = {}) {
  const out = await run(config.FFMPEG, ['-hide_banner', '-nostats', '-i', video, '-an', '-vf', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-']);
  const cuts = [];
  for (const m of out.matchAll(/pts_time:([\d.]+)/g)) cuts.push(Math.round(Number(m[1]) * 1000) / 1000);
  return cuts;
}

function snapToBeats(cuts, beats, tol = 0.3) {
  return cuts.map((c) => {
    let best = c, bd = tol + 1e-9;
    for (const b of beats || []) { const d = Math.abs(b - c); if (d < bd) { bd = d; best = b; } }
    return best;
  });
}

async function getBeats(audio) {
  if (!fs.existsSync(VENV_PY) || !fs.existsSync(ANALYZE)) throw new Error('Thiếu venv hoặc analyze.py (cài librosa vào studio/data/py)');
  const wav = path.join(os.tmpdir(), `beat_${Date.now()}.wav`);
  try {
    await ffmpeg(['-i', audio, '-vn', '-ac', '1', '-ar', '22050', wav]);
    const out = await run(VENV_PY, [ANALYZE, wav]);
    const j = JSON.parse(out.trim().split('\n').pop());
    return { bpm: j.bpm, beats: j.beats };
  } finally { try { fs.unlinkSync(wav); } catch {} }
}

/**
 * xfade tại mỗi điểm cắt. Đoạn i được kéo dài `dur` giây bằng khung cuối đóng băng (tpad clone),
 * xfade chồng `dur` giây nên tổng thời lượng = gốc, và các khung sau cắt vẫn đúng giờ → audio gốc khớp.
 */
async function applyTransitions({ input, cuts, style = 'fade', dur = 0.3, out }) {
  const info = probe(input);
  const pts = [...new Set((cuts || []).map(Number))].filter((c) => c > dur + 0.05 && c < info.duration - dur - 0.05).sort((a, b) => a - b);
  // bỏ điểm cắt quá gần nhau
  const cs = pts.filter((c, i) => i === 0 || c - pts[i - 1] > dur * 2);
  const argsBase = ['-i', input];
  if (!cs.length) { await ffmpeg([...argsBase, '-c', 'copy', out]); return { out, cuts: [] }; }
  const bounds = [0, ...cs, info.duration];
  const n = bounds.length - 1;
  const f = [];
  for (let i = 0; i < n; i++) {
    const last = i === n - 1;
    f.push(`[0:v]trim=start=${bounds[i]}:end=${bounds[i + 1]},setpts=PTS-STARTPTS,fps=${info.fps}${last ? '' : `,tpad=stop_mode=clone:stop_duration=${dur}`}[s${i}]`);
  }
  let prev = 's0', len = bounds[1] - bounds[0];
  for (let i = 1; i < n; i++) {
    const off = Math.round(len * 1000) / 1000; // len = độ dài gốc đoạn trước (chưa tính phần đệm)
    f.push(`[${prev}][s${i}]xfade=transition=${style}:duration=${dur}:offset=${off}[x${i}]`);
    prev = `x${i}`;
    len += bounds[i + 1] - bounds[i];
  }
  f.push(`[${prev}]format=yuv420p,trim=duration=${info.duration}[v]`);
  const map = info.hasAudio ? ['-map', '0:a', '-c:a', 'copy'] : [];
  await ffmpeg([...argsBase, '-filter_complex', f.join(';'), '-map', '[v]', ...map, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart', out]);
  return { out, cuts: cs };
}

/** Zoom mượt: phóng 3x trước rồi zoompan (làm tròn ở độ phân giải cao nên không rung). */
async function applyZoom({ input, out, from = 1.0, to = 1.08, punchAt = [] }) {
  const info = probe(input);
  const N = Math.max(1, Math.round(info.duration * info.fps));
  const base = `${from}+${(to - from).toFixed(4)}*on/${N}`;
  const punch = (punchAt || []).map((p) => `0.05*exp(-8*(in_time-${p}))*gte(in_time,${p})`).join('+');
  const z = punch ? `${base}+${punch}` : base;
  const W = info.width, H = info.height;
  const vf = `scale=${W * 3}:${H * 3}:flags=bicubic,zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${info.fps},format=yuv420p`;
  const map = info.hasAudio ? ['-map', '0:a', '-c:a', 'copy'] : [];
  await ffmpeg(['-i', input, '-vf', vf, '-map', '0:v', ...map, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart', out]);
  return out;
}

async function editVideo({ input, audio, out, level = 'light', onStatus = noop }) {
  if (level === 'off') { fs.copyFileSync(input, out); return { out, cuts: [], bpm: null, beats: [], steps: ['off'] }; }
  const info = probe(input);
  const tmp = path.join(os.tmpdir(), `edit_${Date.now()}`);
  fs.mkdirSync(tmp, { recursive: true });
  const steps = [];
  try {
    onStatus('Tìm điểm cắt cảnh…');
    let cuts = await detectScenes(input);
    steps.push(`scenes:${cuts.length}`);
    let bpm = null, beats = [];
    if (level === 'full') {
      onStatus('Phân tích beat…');
      try {
        ({ bpm, beats } = await getBeats(audio || input));
        cuts = snapToBeats(cuts, beats, 0.3);
        steps.push('beat');
      } catch (e) { onStatus('Bỏ qua beat: ' + e.message.slice(0, 120)); steps.push('beat-skip'); }
    }
    let cur = input;
    if (cuts.length) {
      onStatus('Chuyển cảnh…');
      const t = path.join(tmp, 'trans.mp4');
      const r = await applyTransitions({ input: cur, cuts, style: 'fade', dur: 0.3, out: t });
      cuts = r.cuts; cur = t; steps.push('transition');
    } else steps.push('no-cut');
    onStatus('Zoom…');
    await applyZoom({ input: cur, out, from: 1.0, to: 1.08, punchAt: level === 'full' ? cuts : [] });
    steps.push('zoom');
    return { out, cuts, bpm, beats, steps, duration: info.duration };
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
}

module.exports = { detectScenes, applyTransitions, applyZoom, snapToBeats, getBeats, editVideo };
