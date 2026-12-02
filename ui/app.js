// Studio — bảng job + popup chi tiết / thêm job / cài đặt (giao diện kiểu Frappe UI).
(function () {
  const $ = (id) => document.getElementById(id);
  const S = window.studio;
  const STATUS = { cho: 'Chờ', dang_chay: 'Đang chạy', xong: 'Xong', loi: 'Lỗi' };
  const KIND = { model: 'Có người', product: 'Chỉ SP' };
  const LABEL = { product: 'Sản phẩm', refs: 'Ảnh tham chiếu', sample: 'Video mẫu', prompt: 'Prompt', video: 'Video', post: 'Hậu kỳ' };
  const SOON = 'Có ở bước 2';
  let jobs = [], openId = null, settings = {};
  const filter = { status: '', kind: '', year: String(new Date().getFullYear()), q: '' };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fileUrl = (p) => 'file:///' + String(p).replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
  const badge = (st, extra) => `<span class="badge b-${st}">${STATUS[st] || st}${extra ? ' · ' + esc(extra) : ''}</span>`;
  const cleanErr = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  function toast(html, ms = 4500) {
    const t = $('toast'); t.innerHTML = html; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ── popup chung ──
  const openDlg = (id) => $(id).classList.add('show');
  const closeDlg = (id) => { $(id).classList.remove('show'); if (id === 'job-dlg') openId = null; };
  document.querySelectorAll('.scrim').forEach((s) => {
    s.addEventListener('click', (e) => { if (e.target === s || e.target.closest('[data-close]')) closeDlg(s.id); });
  });

  function failedStep(j) {
    if (!j.duration_ok) return 'Thời lượng';
    const s = j.steps.find((x) => x.status === 'loi'); return s ? LABEL[s.step] : '';
  }
  function runningStep(j) { const s = j.steps.find((x) => x.status === 'dang_chay'); return s ? LABEL[s.step] : ''; }
  function statusBadge(j) {
    if (j.status === 'loi') return j.duration_ok ? badge('loi', failedStep(j)) : `<span class="badge b-warn">Lỗi · Thời lượng</span>`;
    if (j.status === 'dang_chay') return badge('dang_chay', runningStep(j));
    return badge(j.status);
  }
  function durCell(j) {
    if (!j.duration_ok) return `<span class="dur-bad" title="Chỉ 4–15 giây. Job này không chạy.">${esc(j.duration || '?')}s ✕</span>`;
    return `${j.effective_duration}s${j.duration ? '' : ' <span class="muted" style="font-size:12px">mặc định</span>'}`;
  }

  // ── bảng ──
  const yearOf = (j) => String(j.created_at || '').slice(0, 4);
  function visible() {
    const q = filter.q.toLowerCase();
    return jobs.filter((j) => (!filter.status || j.status === filter.status)
      && (!filter.kind || j.kind === filter.kind)
      && (!filter.year || yearOf(j) === filter.year)
      && (!q || [j.title, j.item_id, j.shopee_url, j.model_url, j.sample_url, j.note].some((v) => String(v || '').toLowerCase().includes(q))));
  }

  function render() {
    // đếm theo trạng thái (trong năm + kiểu đang lọc)
    const base = jobs.filter((j) => (!filter.year || yearOf(j) === filter.year) && (!filter.kind || j.kind === filter.kind));
    const c = { xong: 0, dang_chay: 0, loi: 0, cho: 0 };
    base.forEach((j) => { c[j.status] = (c[j.status] || 0) + 1; });
    $('c-all').textContent = base.length;
    for (const k of Object.keys(c)) $('c-' + k).textContent = c[k];
    $('sum').textContent = base.length ? `${base.length} job · ${c.xong} xong · ${c.dang_chay} đang chạy · ${c.loi} lỗi · ${c.cho} chờ` : '';

    const list = visible();
    const empty = $('empty');
    if (!jobs.length) {
      empty.innerHTML = 'Chưa có job. Bấm <b>⤒ Nhập Excel</b> hoặc <b>＋ Thêm job</b>.<br><span style="font-size:12.5px">Cột Excel: STT · Link Shopee · Link nhân vật · Link video mẫu · Thời lượng · Ghi chú</span>';
    } else empty.textContent = 'Không có job khớp bộ lọc.';
    empty.style.display = list.length ? 'none' : '';

    $('tbody').innerHTML = list.map((j, i) => `
      <tr data-id="${j.id}">
        <td class="stt">${j.stt || i + 1}</td>
        <td>
          <div class="name ${j.title ? '' : 'none'}" title="${esc(j.title || j.shopee_url)}">${esc(j.title || '(chưa lấy tên)')}</div>
          <div class="sub">${esc(j.item_id || '—')} ${statusBadge(j)}</div>
        </td>
        <td><span class="badge b-gray">${KIND[j.kind]}</span></td>
        <td>${durCell(j)}</td>
        <td><div class="steps">${j.steps.map((s) => `<i class="st ${s.status}" title="${LABEL[s.step]}: ${STATUS[s.status]}"></i>`).join('')}</div></td>
        <td>${j.video_path ? `<span class="vid"><span class="thumb"></span>${j.effective_duration}s</span>` : '<span class="muted">—</span>'}</td>
        <td><button class="kebab" data-menu="${j.id}" title="Thao tác">⋮</button></td>
      </tr>`).join('');
  }

  function renderYears() {
    const ys = [...new Set(jobs.map(yearOf).filter(Boolean))];
    const cur = String(new Date().getFullYear());
    if (!ys.includes(cur)) ys.push(cur);
    ys.sort().reverse();
    $('f-year').innerHTML = ys.map((y) => `<option value="${y}"${y === filter.year ? ' selected' : ''}>Năm: ${y}</option>`).join('')
      + `<option value=""${!filter.year ? ' selected' : ''}>Năm: Tất cả</option>`;
  }

  function renderAccounts(s) {
    settings = s;
    const a = (label, val) => `<div class="a" data-open-settings title="${esc(val || 'chưa chọn')}"><span class="dot ${val ? '' : 'off'}"></span><span class="t">${label} · ${esc(val || 'chưa chọn')}</span></div>`;
    $('acc').innerHTML = a('Veo3', s.veo3Email) + a('ChatGPT', s.gptAccount) + a('Drive', s.driveEmail)
      + '<button class="btn-ghost set" data-open-settings>⚙ Cài đặt</button>';
    $('chip-dur').innerHTML = `Thời lượng mặc định: <b>${s.defaultDuration}s</b>`;
  }

  async function load() {
    const r = await S.list();
    jobs = r.jobs;
    renderAccounts(r.settings);
    renderYears();
    render();
    if (openId) openJob(openId, true);
  }

  // ── menu ⋮ ──
  let menuEl = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  function showMenu(id, btn) {
    closeMenu();
    const r = btn.getBoundingClientRect();
    menuEl = document.createElement('div');
    menuEl.className = 'menu';
    menuEl.innerHTML = `<button data-a="view">👁 Xem chi tiết</button><button data-a="folder">📂 Mở thư mục</button>
      <button data-a="retry" disabled title="${SOON}">↻ Chạy lại</button>`;
    document.body.appendChild(menuEl);
    menuEl.style.top = Math.min(r.bottom + 4, innerHeight - menuEl.offsetHeight - 8) + 'px';
    menuEl.style.left = (r.right - menuEl.offsetWidth) + 'px';
    menuEl.onclick = (e) => {
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      closeMenu();
      if (b.dataset.a === 'view') openJob(id);
      if (b.dataset.a === 'folder') S.openFolder(id);
    };
  }

  const VERIFY_MSG = 'Kikivoice đang bị chặn (Cloudflare/Geetest). Bấm "Mở Chrome để xác minh", giải ô xác minh trong 2 phút, rồi bấm "Chạy lại".';
  function stepError(s) {
    if (!s.error) return '';
    if (s.error === 'KIKI_VERIFY') return `<div class="errbox">⚠️ ${VERIFY_MSG}<button class="btn-subtle" data-post-verify>Mở Chrome để xác minh</button></div>`;
    return `<div class="err">${esc(s.error)}</div>`;
  }
  const postMsg = (m) => `<div class="prog">${esc(m)}</div>`;
  async function runPost(btn) {
    const id = openId; if (!id) return;
    btn.disabled = true; btn.textContent = '⏳ Đang chạy…';
    const r = await S.postRun(id);
    if (!r.ok && r.code !== 'KIKI_VERIFY') toast('❌ ' + esc(r.error), 8000);
    if (openId === id) openJob(id, true);
  }

  // ── chi tiết job ──
  async function openJob(id, refresh) {
    const j = await S.get(id);
    if (!j) return;
    openId = id;
    $('m-title').textContent = j.title || '(chưa lấy tên)';
    $('m-sub').innerHTML = `${esc(j.item_id || '—')} ${statusBadge(j)} <span class="badge b-gray">${KIND[j.kind]}</span> <span class="badge b-gray">${j.duration_ok ? j.effective_duration + 's' : 'thời lượng sai'}</span>`;
    const refs = j.files.filter((f) => /[\\/]ref_\d+\.(jpe?g|png|webp)$/i.test(f));
    const model = j.files.find((f) => /[\\/]model\.(jpe?g|png|webp)$/i.test(f));
    const video = j.video_path || j.files.find((f) => /[\\/]video\.mp4$/i.test(f));
    const link = (u) => u ? `<a data-href="${esc(u)}" title="${esc(u)}">${esc(u.length > 64 ? u.slice(0, 64) + '…' : u)}</a>` : null;
    $('m-body').innerHTML = `
      <div class="grid">
        <div class="card"><div class="ct">Đầu vào</div>
          <div class="kv">
            <span class="k">Shopee</span>${link(j.shopee_url)}
            <span class="k">Nhân vật</span>${link(j.model_url) || '<span class="muted">Không có → Chỉ SP</span>'}
            <span class="k">Video mẫu</span>${link(j.sample_url) || '<span class="muted">Không có → ChatGPT tự lên kịch bản</span>'}
            <span class="k">Thời lượng</span>${j.duration_ok ? `<span>${j.effective_duration}s${j.duration ? '' : ' (mặc định)'}</span>` : `<span class="err">${esc(j.error || 'Không hợp lệ')}</span>`}
            <span class="k">Ghi chú</span><span>${esc(j.note || '—')}</span>
            <span class="k">Từ</span><span>${esc(j.source_file || '—')}</span>
          </div>
          <div class="ct" style="margin-top:14px">Ảnh tham chiếu${refs.length ? ` (${refs.length})` : ''}</div>
          <div class="refs">${model ? `<img src="${fileUrl(model)}" title="Nhân vật">` : ''}${refs.map((f) => `<img src="${fileUrl(f)}" title="${esc(f.split(/[\\/]/).pop())}">`).join('') || (model ? '' : '<span class="muted">Chưa có</span>')}</div>
        </div>
        <div class="card"><div class="ct">Video kết quả</div>
          ${video ? `<video class="player" src="${fileUrl(video)}" controls></video>` : '<div class="ph">Chưa có video</div>'}
        </div>
      </div>
      <div class="card"><div class="ct">Các bước</div>
        <table class="tl">${j.steps.map((s, i) => `<tr>
          <td class="n">${i + 1}</td><td style="width:170px">${LABEL[s.step]}</td><td style="width:110px">${badge(s.status)}</td>
          <td><span class="muted" style="font-size:12.5px">${esc(s.output || '—')}</span>${s.step === 'post' && s.status === 'dang_chay' ? postMsg('Đang chạy…') : ''}${stepError(s)}</td>
          <td style="width:120px;text-align:right">${s.step === 'post'
    ? `<button class="btn-subtle" data-post-run ${video && s.status !== 'dang_chay' ? '' : 'disabled'} title="${video ? '' : 'Job chưa có video'}">↻ Chạy lại</button>`
    : `<button class="btn-subtle" disabled title="${SOON}">↻ Chạy lại</button>`}</td></tr>`).join('')}
        </table>
      </div>`;
    if (!refresh) openDlg('job-dlg');
  }
  $('m-folder').onclick = () => openId && S.openFolder(openId);
  $('m-body').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-href]');
    if (a) { e.preventDefault(); S.openLink(a.dataset.href); return; }
    const run = e.target.closest('[data-post-run]');
    if (run && !run.disabled) { runPost(run); return; }
    const v = e.target.closest('[data-post-verify]');
    if (v) busy(v, async () => {
      const r = await S.postVerify();
      toast(r.ok && r.verified ? '✅ Đã xác minh. Bấm "Chạy lại" ở bước Hậu kỳ.' : '❌ Chưa xác minh xong' + (r.error ? ': ' + esc(r.error) : ''), 6000);
    });
  });

  // ── sự kiện bảng / lọc ──
  $('tbody').addEventListener('click', (e) => {
    const k = e.target.closest('[data-menu]');
    if (k) { e.stopPropagation(); showMenu(Number(k.dataset.menu), k); return; }
    const tr = e.target.closest('tr[data-id]');
    if (tr) openJob(Number(tr.dataset.id));
  });
  document.addEventListener('click', (e) => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
    if (e.target.closest('[data-open-settings]')) openSettings();
  });
  document.querySelectorAll('.nav[data-filter]').forEach((n) => n.addEventListener('click', () => {
    document.querySelectorAll('.nav[data-filter]').forEach((x) => x.classList.toggle('on', x === n));
    filter.status = n.dataset.filter; render();
  }));
  $('q').addEventListener('input', (e) => { filter.q = e.target.value.trim(); render(); });
  $('f-kind').addEventListener('change', (e) => { filter.kind = e.target.value; render(); });
  $('f-year').addEventListener('change', (e) => { filter.year = e.target.value; render(); });
  $('chip-dur').onclick = () => openSettings();
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeMenu();
    if ($('pick-dlg').classList.contains('show')) { closeDlg('pick-dlg'); return; }
    ['job-dlg', 'add-dlg', 'set-dlg'].forEach(closeDlg);
  });

  // ── nhập Excel ──
  $('btn-import').onclick = async () => {
    try {
      const r = await S.importExcel();
      if (r.canceled) return;
      const sk = r.skipped.length ? `<br><span class="muted">Bỏ qua ${r.skipped.length}: ${r.skipped.map((s) => `#${s.stt || '?'} ${esc(s.reason)}`).slice(0, 6).join(', ')}</span>` : '';
      toast(`✅ ${esc(r.file)}: thêm <b>${r.added}</b>/${r.total} job${r.updated ? `, cập nhật ${r.updated}` : ''}${sk}`);
      load();
    } catch (e) { toast('❌ ' + esc(cleanErr(e)), 8000); }
  };
  $('btn-folder').onclick = () => S.openFolder(null);

  // ── thêm job thủ công ──
  $('btn-add').onclick = () => {
    ['a-shopee', 'a-model', 'a-sample', 'a-duration', 'a-note'].forEach((f) => { $(f).value = ''; });
    $('add-log').textContent = '';
    openDlg('add-dlg'); $('a-shopee').focus();
  };
  $('add-save').onclick = async () => {
    const shopee = $('a-shopee').value.trim();
    if (!/^https?:\/\/(\S+\.)?shopee\./i.test(shopee)) { $('add-log').textContent = '❌ Cần link Shopee'; return; }
    const d = $('a-duration').value.trim();
    if (d && !(Number.isInteger(Number(d)) && d >= 4 && d <= 15)) { $('add-log').textContent = '❌ Thời lượng chỉ 4–15 giây'; return; }
    const r = await S.addJob({ shopee_url: shopee, model_url: $('a-model').value, sample_url: $('a-sample').value, duration: d || null, duration_text: d, note: $('a-note').value });
    if (r.skipped) { $('add-log').textContent = `⚠️ Không thêm: ${r.skipped}${r.id ? ` (job #${r.id})` : ''}`; return; }
    toast(r.updated ? `✅ Đã cập nhật job #${r.id}` : `✅ Đã thêm job #${r.id}`, 2500);
    closeDlg('add-dlg'); load();
  };

  // ── cài đặt ──
  const countBadge = (n, none) => n ? `<span class="badge b-xong">${n} tài khoản</span>` : `<span class="badge b-warn">${none}</span>`;
  const fill = (sel, list, cur) => {
    $(sel).innerHTML = (list.length ? `<option value="">— chọn —</option>` : `<option value="">Chưa có tài khoản — bấm Đăng nhập</option>`)
      + list.map((x) => `<option value="${esc(x)}"${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('');
    renderAccList(sel);
  };
  // Mỗi thẻ chỉ hiện tài khoản đang dùng + nút "Đổi tài khoản" (select ẩn vẫn là nguồn giá trị)
  const PICK_NAMES = { 's-veo3': 'Veo3', 's-gpt': 'ChatGPT', 's-drive': 'Google Drive' };
  let pickSel = null;
  const accOpts = (sel) => [...$(sel).options].filter((o) => o.value);
  function renderAccList(sel) {
    const s = $(sel), box = $('l-' + sel), n = accOpts(sel).length;
    const swap = n ? `<button type="button" class="btn-subtle sm" data-pick="${sel}">Đổi tài khoản${n > 1 ? ` (${n})` : ''}</button>` : '';
    box.innerHTML = s.value
      ? `<div class="acc-item on"><span class="av">${esc(s.value[0].toUpperCase())}</span><span class="em" title="${esc(s.value)}">${esc(s.value)}</span><span class="tag">đang dùng</span>${swap}</div>`
      : `<div class="acc-empty">${n ? 'Chưa chọn tài khoản.' : 'Chưa có tài khoản. Bấm Đăng nhập bên dưới.'}${swap}</div>`;
    if (pickSel === sel && $('pick-dlg').classList.contains('show')) renderPick();
  }
  function renderPick() {
    const s = $(pickSel), q = $('pick-q').value.trim().toLowerCase();
    const items = accOpts(pickSel).filter((o) => o.value.toLowerCase().includes(q));
    $('pick-list').innerHTML = items.length ? items.map((o) => {
      const on = o.value === s.value;
      return `<div class="acc-item pick${on ? ' on' : ''}" data-v="${esc(o.value)}"><span class="av">${esc(o.value[0].toUpperCase())}</span><span class="em" title="${esc(o.value)}">${esc(o.value)}</span>${on ? '<span class="tick">✓</span>' : ''}</div>`;
    }).join('') : '<div class="acc-empty">Không có tài khoản nào khớp.</div>';
  }
  function openPick(sel) {
    pickSel = sel; $('pick-q').value = '';
    $('pick-title').textContent = 'Đổi tài khoản ' + PICK_NAMES[sel];
    $('pick-sub').textContent = accOpts(sel).length + ' tài khoản đã đăng nhập';
    renderPick(); openDlg('pick-dlg'); $('pick-q').focus();
  }
  document.querySelectorAll('.acclist').forEach((box) => box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]'); if (b) openPick(b.dataset.pick);
  }));
  $('pick-q').addEventListener('input', renderPick);
  $('pick-list').addEventListener('click', (e) => {
    const it = e.target.closest('.acc-item'); if (!it) return;
    const s = $(pickSel); s.value = it.dataset.v; s.dispatchEvent(new Event('change')); renderAccList(pickSel);
    closeDlg('pick-dlg');
  });
  $('pick-add').onclick = () => { const sel = pickSel; closeDlg('pick-dlg'); $(sel + '-add').click(); };  $('set-dlg').addEventListener('click', (e) => {
    const c = e.target.closest('[data-copy]'), o = e.target.closest('[data-openlink]');
    if (c) { const v = $(c.dataset.copy).value; if (v) { navigator.clipboard.writeText(v); const t = c.textContent; c.textContent = '✓ Đã chép'; setTimeout(() => { c.textContent = t; }, 1200); } }
    if (o) { const v = $(o.dataset.openlink).value.trim(); if (/^https?:\/\//.test(v)) S.openLink(v); }
  });
  async function openSettings() {
    const r = await S.accounts();
    const s = r.settings;
    fill('s-veo3', r.veo3, s.veo3Email); $('b-veo3').innerHTML = countBadge(r.veo3.length, 'Chưa có');
    fill('s-gpt', r.gpt, s.gptAccount); $('b-gpt').innerHTML = countBadge(r.gpt.length, 'Chưa có');
    gptProjects = { ...(s.gptProjects || {}) };
    showGptProject();
    fill('s-drive', r.drive, s.driveEmail); $('b-drive').innerHTML = countBadge(r.drive.length, 'Chưa đăng nhập');
    $('s-drive-folder').value = s.driveFolder || '';
    $('s-drive-cid').value = s.driveClientId || '';
    $('s-drive-cs').value = '';
    $('s-drive-cs').placeholder = s.hasDriveSecret ? '✅ Đã lưu — chỉ nhập khi muốn đổi' : 'Chưa có — dán Client Secret vào đây';
    $('b-oauth').innerHTML = s.driveClientId && s.hasDriveSecret ? '<span class="badge b-xong">đã lưu</span>' : '<span class="badge b-warn">thiếu</span>';
    $('s-duration').value = s.defaultDuration;
    $('set-log').textContent = '';
    openDlg('set-dlg');
    refreshPost(true);
    refreshLogos();
  }

  // ── Kikivoice / Demucs ──
  const KIKI_TXT = { cloudflare: 'cần xác minh (Cloudflare)', geetest: 'cần xác minh (ô xác minh)' };
  const kikiSet = (badge, res) => { $('b-kiki').innerHTML = badge; $('s-kiki-res').textContent = res; };
  async function refreshPost(check) {
    if (check) kikiSet('<span class="badge b-gray">đang kiểm tra…</span>', 'Đang kiểm tra ngầm (tối đa 20 giây)…');
    else if (!$('b-kiki').innerHTML) kikiSet('<span class="badge b-gray">chưa kiểm tra</span>', '');
    const r = await S.postStatus({ check });
    if (!r.ok) { if (check) kikiSet('<span class="badge b-warn">không kiểm tra được</span>', '❌ ' + r.error); $('set-log').textContent = '❌ ' + r.error; return; }
    $('s-voice').value = r.voiceSample || '';
    $('s-voice').title = r.voiceSample && !r.voiceExists ? 'File không còn tồn tại' : (r.voiceSample || '');
    $('b-demucs').innerHTML = r.demucs ? '<span class="badge b-xong">đã cài</span>' : '<span class="badge b-warn">chưa cài</span>';
    $('s-demucs-install').disabled = r.demucs;
    const k = r.kiki;
    if (!k) return;
    const t = new Date().toLocaleTimeString('vi-VN');
    if (k.unknown) kikiSet('<span class="badge b-warn">không kiểm tra được</span>', `Không kiểm tra được ngầm (${k.unknown}). Hãy bấm "Mở Chrome để xác minh". (${t})`);
    else if (k.ready) kikiSet('<span class="badge b-xong">đã xác minh</span>', `✅ Đã xác minh, dùng được. (${t})`);
    else kikiSet(`<span class="badge b-warn">${KIKI_TXT[k.reason] || 'cần xác minh'}</span>`, `⚠️ Cần xác minh. Bấm "Mở Chrome để xác minh". (${t})`);
  }
  $('s-kiki-check').onclick = (e) => busy(e.currentTarget, () => refreshPost(true), '⏳ Đang kiểm tra…');
  $('s-kiki-verify').onclick = (e) => busy(e.currentTarget, async () => {
    $('set-log').textContent = 'Qua Cloudflare, rồi giải ô xác minh trong 2 phút…';
    const r = await S.postVerify();
    $('set-log').textContent = r.ok && r.verified ? '✅ Đã xác minh' : '❌ Chưa xác minh xong' + (r.error ? ': ' + r.error : '');
    if (r.ok && r.verified) { kikiSet('<span class="badge b-xong">đã xác minh</span>', `✅ Đã xác minh, dùng được. (${new Date().toLocaleTimeString('vi-VN')})`); await refreshPost(false); }
    else await refreshPost(true); // hết 2 phút / chưa xong: tự kiểm tra lại
  }, '⏳ Đang chờ…');
  $('s-voice-pick').onclick = async () => {
    const r = await S.postPickVoice();
    if (r.ok && !r.canceled) refreshPost(false); else if (!r.ok) $('set-log').textContent = '❌ ' + r.error;
  };
  $('s-demucs-install').onclick = (e) => busy(e.currentTarget, async () => {
    $('set-log').textContent = 'Đang cài Demucs (lần đầu vài phút, tải khá nặng)…';
    const r = await S.postEnsureDemucs();
    $('set-log').textContent = r.ok ? '✅ Đã cài Demucs' : '❌ ' + r.error;
    await refreshPost(false);
  }, '⏳ Đang cài…');
  // ── Logo ──
  function renderLogos(r) {
    const grid = $('s-logo-grid');
    grid.innerHTML = r.items.map((l) => `<button type="button" data-logo="${esc(l.name)}" title="${esc(l.name)}" class="${l.name === r.selected ? 'on' : ''}"><img src="${l.src}" alt=""></button>`).join('');
    const cur = r.items.find((l) => l.name === r.selected);
    $('s-logo-prev').src = cur ? cur.src : '';
    $('s-logo-name').textContent = cur ? cur.name : 'Chưa có logo';
  }
  async function refreshLogos() {
    const r = await S.logoList();
    if (r.ok) renderLogos(r); else $('set-log').textContent = '❌ ' + r.error;
  }
  $('s-logo-grid').onclick = async (e) => {
    const b = e.target.closest('[data-logo]'); if (!b) return;
    const r = await S.logoSelect(b.dataset.logo);
    if (r.ok) renderLogos(r); else $('set-log').textContent = '❌ ' + r.error;
  };
  $('s-logo-add').onclick = async () => {
    const r = await S.logoAdd();
    if (r.ok) renderLogos(r); else $('set-log').textContent = '❌ ' + r.error;
  };
  $('s-logo-dir').onclick = async () => { const r = await S.logoOpenDir(); if (!r.ok) $('set-log').textContent = '❌ ' + r.error; };
  S.onPostProgress((m) => {
    if ($('set-dlg').classList.contains('show')) $('set-log').textContent = m;
    if ($('job-dlg').classList.contains('show')) { const p = $('m-body').querySelector('.prog'); if (p) p.textContent = m; }
  });
  // Link Project gắn theo từng tài khoản ChatGPT: đổi tài khoản → hiện link của tài khoản đó.
  let gptProjects = {};
  function showGptProject() {
    const acc = $('s-gpt').value;
    $('s-gpt-project').disabled = !acc;
    $('s-gpt-project').value = acc ? (gptProjects[acc] || '') : '';
    $('s-gpt-project-hint').textContent = acc ? `Mỗi lần chạy, chat mới mở trong Project này của ${acc}.` : 'Chọn tài khoản trước.';
  }
  $('s-gpt').addEventListener('change', showGptProject);
  $('s-gpt-project').addEventListener('input', (e) => { const acc = $('s-gpt').value; if (acc) gptProjects[acc] = e.target.value.trim(); });

  const formSettings = () => ({
    veo3Email: $('s-veo3').value, gptAccount: $('s-gpt').value, gptProjects,
    driveEmail: $('s-drive').value, driveFolder: $('s-drive-folder').value,
    driveClientId: $('s-drive-cid').value, driveClientSecret: $('s-drive-cs').value,
    defaultDuration: $('s-duration').value,
  });
  async function saveSettings(quiet) {
    const d = Number($('s-duration').value);
    if (!(Number.isInteger(d) && d >= 4 && d <= 15)) { $('set-log').textContent = '❌ Thời lượng mặc định chỉ 4–15 giây'; return false; }
    try {
      const s = await S.setSettings(formSettings());
      renderAccounts(s); render();
      if (!quiet) { toast('✅ Đã lưu cài đặt', 2500); closeDlg('set-dlg'); }
      return true;
    } catch (e) { $('set-log').textContent = '❌ ' + cleanErr(e); return false; }
  }
  async function busy(btn, fn, label) {
    const t = btn.textContent; btn.disabled = true; btn.textContent = label || '⏳ Đang mở…';
    try { await fn(); } finally { btn.disabled = false; btn.textContent = t; }
  }
  $('set-save').onclick = () => saveSettings(false);
  $('s-veo3-add').onclick = (e) => busy(e.currentTarget, async () => {
    if (!(await saveSettings(true))) return;   // giữ phần đang sửa trước khi mở Chrome
    $('set-log').textContent = 'Đăng nhập Google/Veo3 trong cửa sổ Chrome vừa mở…';
    const r = await S.loginVeo3();
    if (r.ok) await openSettings();             // tài khoản mới đã được chọn sẵn
    $('set-log').textContent = r.ok ? `✅ Đã thêm và chọn Veo3: ${r.email}` : '❌ ' + r.error;
  });
  $('s-gpt-add').onclick = (e) => busy(e.currentTarget, async () => {
    if (!(await saveSettings(true))) return;
    $('set-log').textContent = 'Đăng nhập ChatGPT trong cửa sổ Chrome vừa mở (tối đa 3 phút) — app tự lấy email…';
    const r = await S.loginGpt();
    if (r.ok) { await openSettings(); $('s-gpt-project').focus(); }
    $('set-log').textContent = r.ok ? `✅ Đã thêm và chọn ChatGPT: ${r.account} — dán link Project nếu có` : '❌ ' + r.error;
  });
  $('s-drive-add').onclick = (e) => busy(e.currentTarget, async () => {
    if (!(await saveSettings(true))) return;   // lưu Client ID/Secret trước
    $('set-log').textContent = 'Đăng nhập Google trong cửa sổ vừa mở…';
    const r = await S.loginDrive();
    $('set-log').textContent = r.ok ? `✅ Đã thêm Google: ${r.email}` : '❌ ' + r.error;
    if (r.ok) { await openSettings(); $('s-drive').value = r.email; renderAccList('s-drive'); }
  });
  $('s-drive-check').onclick = (e) => busy(e.currentTarget, async () => {
    if (!(await saveSettings(true))) return;
    const r = await S.checkDrive();
    $('set-log').textContent = r.ok ? `✅ Vào được thư mục (${r.count} file)` : '❌ ' + r.error;
  });
  S.onLog((m) => { if ($('set-dlg').classList.contains('show')) $('set-log').textContent = String(m).slice(0, 200); });

  // ── Mục lục Cài đặt: bấm để cuộn, mục đang xem sáng lên, chấm màu theo nhãn trạng thái ──
  (function () {
    const body = document.querySelector('#set-dlg .dbody'), links = [...document.querySelectorAll('#set-toc .tl2')];
    links.forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); document.querySelector(a.getAttribute('href')).scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
    const mark = () => {
      let cur = links[0];
      links.forEach((a) => { if (document.querySelector(a.getAttribute('href')).getBoundingClientRect().top - body.getBoundingClientRect().top < 80) cur = a; });
      if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4) cur = links[links.length - 1];
      links.forEach((a) => a.classList.toggle('on', a === cur));
    };
    body.addEventListener('scroll', mark);
    const dots = () => document.querySelectorAll('#set-toc .d[data-for]').forEach((d) => {
      const b = document.getElementById(d.dataset.for).querySelector('.badge');
      d.className = 'd' + (!b ? '' : b.classList.contains('b-xong') ? ' ok' : b.classList.contains('b-warn') ? ' warn' : '');
    });
    document.querySelectorAll('#set-toc .d[data-for]').forEach((d) => new MutationObserver(dots).observe(document.getElementById(d.dataset.for), { childList: true, subtree: true }));
    new MutationObserver(mark).observe(document.getElementById('set-dlg'), { attributes: true, attributeFilter: ['class'] });
    mark();
  })();
  S.onChanged(load);
  load();
})();
