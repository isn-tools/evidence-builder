/* Evidence Builder — semua proses di browser, data disimpan otomatis di IndexedDB. */
(function () {
  'use strict';

  const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const DEFAULT_CATS = [
    ['Meeting', '09:00', '16:30'],
    ['Snack Pagi', '09:30', '10:15'],
    ['Makan Siang', '12:00', '13:00'],
    ['Snack Sore', '15:00', '15:45'],
    ['Makan Malam', '18:30', '20:00'],
    ['Mobil', '07:00', '08:30'],
    ['Kamar', '14:00', '21:00'],
  ];
  const MAX_PX = 2000;      // resolusi simpan foto
  const PDF_PX = 1600;      // resolusi foto di PDF

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const uid = () => Math.random().toString(36).slice(2, 10);
  const pad = (n) => String(n).padStart(2, '0');
  const toMin = (t) => { if (!t) return null; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const fromMin = (m) => { m = Math.max(0, Math.min(1439, m)); return pad(Math.floor(m / 60)) + ':' + pad(m % 60); };
  const fmtDate = (iso) => { if (!iso) return '-'; const [y, m, d] = iso.split('-').map(Number); return `${d} ${BULAN[m - 1]} ${y}`; };
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const wmText = (iso, time) => `${fmtDate(iso)}   ${time ? time.replace(':', ' : ') : '--:--'}`;

  // ---------- STATE ----------
  let S = null;
  const freshState = () => ({
    meta: { title: '', lokasi: '', start: todayIso(), days: 1, dayPrefix: 'Meeting Day' },
    files: { notaDinas: [], budget: [], daftarHadir: [], lampiran: [] },
    includeBudget: true, timeMode: 'spread', defaultCols: 'auto', quality: '0.8',
    budgetItems: [], includeBudgetSummary: true,
    inbox: [], generatedAt: null,
    days: [],
  });
  const newCat = (name, start, end) => ({ id: uid(), name, start, end, cols: '', photos: [] });
  const newDay = (date) => ({ id: uid(), date, customDate: false, cats: DEFAULT_CATS.map(c => newCat(...c)) });

  function syncDays() {
    const n = Math.max(1, Math.min(14, +S.meta.days || 1));
    while (S.days.length < n) S.days.push(newDay(addDays(S.meta.start, S.days.length)));
    if (S.days.length > n) {
      const removed = S.days.slice(n);
      const photos = removed.reduce((a, d) => a + d.cats.reduce((b, c) => b + c.photos.length, 0), 0);
      if (photos && !confirm(`Mengurangi jumlah hari akan menghapus ${photos} foto di hari terakhir. Lanjutkan?`)) {
        S.meta.days = S.days.length; $('#mDays').value = S.days.length; return;
      }
      S.days.length = n;
    }
    S.days.forEach((d, i) => { if (!d.customDate) d.date = addDays(S.meta.start, i); });
  }

  // ---------- PERSISTENCE (IndexedDB) ----------
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('evidence-builder', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function idb(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction('kv', mode); const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => res(req && req.result); tx.onerror = () => rej(tx.error);
    });
  }
  let saveTimer = null;
  // Centang hanya muncul kalau simpan otomatis benar-benar berhasil.
  const SAVED = ['Tersimpan otomatis', 'ok'];
  let lastSave = SAVED;
  function setStatus(text, kind = '') {
    const el = $('#saveStatus');
    el.className = `muted ${kind}`.trim(); el.lastElementChild.textContent = text;
  }
  function save() {
    clearTimeout(saveTimer);
    setStatus('Menyimpan…');
    saveTimer = setTimeout(async () => {
      updateSteps();
      try { await idb('readwrite', s => s.put(S, 'state')); lastSave = SAVED; }
      catch (e) { console.error(e); lastSave = ['Gagal menyimpan (penyimpanan browser penuh?)', 'fail']; }
      setStatus(...lastSave);
    }, 400);
  }

  // ---------- IMAGE HELPERS ----------
  const urlCache = new Map();
  function blobUrl(obj) {
    if (!urlCache.has(obj.id)) urlCache.set(obj.id, URL.createObjectURL(obj.blob));
    return urlCache.get(obj.id);
  }
  function canvasToBlob(c, type = 'image/jpeg', q = 0.9) { return new Promise(r => c.toBlob(r, type, q)); }
  async function loadBitmap(blob) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
    catch (_) {
      return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(blob); });
    }
  }
  async function resizeToJpeg(blob, maxPx, q) {
    const bmp = await loadBitmap(blob);
    const w0 = bmp.width, h0 = bmp.height, k = Math.min(1, maxPx / Math.max(w0, h0));
    const w = Math.round(w0 * k), h = Math.round(h0 * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(bmp, 0, 0, w, h);
    return { blob: await canvasToBlob(c, 'image/jpeg', q), w, h };
  }
  // Baca DateTimeOriginal dari EXIF JPEG → "HH:MM" (dan tanggal)
  async function readExif(file) {
    try {
      const buf = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
      if (buf.getUint16(0) !== 0xffd8) return null;
      let off = 2;
      while (off < buf.byteLength - 4) {
        const marker = buf.getUint16(off), len = buf.getUint16(off + 2);
        if (marker === 0xffe1 && buf.getUint32(off + 4) === 0x45786966) {
          const t = off + 10, le = buf.getUint16(t) === 0x4949;
          const u16 = o => buf.getUint16(t + o, le), u32 = o => buf.getUint32(t + o, le);
          const findTag = (ifd, tag) => { const n = u16(ifd); for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (u16(e) === tag) return e; } return null; };
          const readStr = (e) => { const cnt = u32(e + 4), vo = cnt > 4 ? u32(e + 8) : e + 8; let s = ''; for (let i = 0; i < cnt - 1; i++) s += String.fromCharCode(buf.getUint8(t + vo + i)); return s; };
          const ifd0 = u32(4);
          let e = null; const ep = findTag(ifd0, 0x8769);
          if (ep) e = findTag(u32(ep + 8), 0x9003);
          if (!e) e = findTag(ifd0, 0x0132);
          if (!e) return null;
          const m = readStr(e).match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})/);
          return m ? { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` } : null;
        }
        if ((marker & 0xff00) !== 0xff00) break;
        off += 2 + len;
      }
    } catch (_) { /* abaikan */ }
    return null;
  }
  // Gambar foto + watermark tanggal & jam (sama gayanya dengan contoh evidence)
  const WM_PT = 8.5; // ukuran huruf watermark di dokumen (pt)
  async function renderWatermarked(photo, dateIso, maxPx, q, dispH) {
    const bmp = await loadBitmap(photo.blob);
    // Semua foto dinormalkan ke resolusi yang sama (foto kecil ikut diperbesar),
    // supaya watermark selalu tajam dan ukurannya sama di dokumen.
    const k = maxPx / Math.max(bmp.width, bmp.height);
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, w, h);
    // Di dokumen, foto satu baris tingginya sama → ukuran huruf mengikuti tinggi foto
    // (ukuran tampil sama), dibatasi agar tidak melebihi lebar foto yang sempit.
    const text = wmText(dateIso, photo.time);
    const font = (s) => `600 ${s}px Calibri, "Segoe UI", Arial, sans-serif`;
    // dispH = tinggi foto di halaman (pt). Bila diketahui, huruf dikunci ±8.5pt di dokumen
    // sehingga watermark semua foto berukuran sama, apa pun resolusi/bentuk fotonya.
    let fs = Math.round(dispH ? WM_PT * h / dispH : h * 0.045);
    x.font = font(fs);
    const tw = x.measureText(text).width;
    if (tw > w * 0.85) fs = Math.floor(fs * (w * 0.85) / tw);
    fs = Math.max(10, fs);
    x.font = font(fs);
    x.textAlign = 'right'; x.textBaseline = 'alphabetic';
    const px = w - fs * 0.9, py = h - fs * 0.7;
    x.shadowColor = 'rgba(0,0,0,.85)'; x.shadowBlur = fs * 0.25; x.shadowOffsetX = 1; x.shadowOffsetY = 1;
    x.fillStyle = '#fff'; x.fillText(text, px, py);
    x.shadowBlur = 0; x.shadowOffsetX = 0; x.shadowOffsetY = 0; x.fillText(text, px, py);
    return { bytes: new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', q)).arrayBuffer()), w, h };
  }

  // ---------- TIME ASSIGNMENT ----------
  function usedTimes(dateIso, exclude) {
    const set = new Set();
    S.days.filter(d => d.date === dateIso).forEach(d => d.cats.forEach(c => c.photos.forEach(p => {
      if (!exclude.has(p) && p.time) set.add(toMin(p.time));
    })));
    return set;
  }
  // Atur jam untuk `targets` (subset foto di kategori) — jam unik per tanggal.
  function assignTimes(day, cat, targets) {
    if (!targets.length) return;
    const tset = new Set(targets);
    const used = usedTimes(day.date, tset);
    let s = toMin(cat.start), e = toMin(cat.end);
    if (s == null) s = 9 * 60; if (e == null || e <= s) e = s + 60;
    const n = cat.photos.length, step = Math.max(1, Math.floor((e - s) / (n + 1)));
    let last = -1;
    cat.photos.forEach((p, i) => {
      if (!tset.has(p)) { if (p.time) last = Math.max(last, toMin(p.time)); return; }
      let t;
      if (S.timeMode === 'exif' && p.exif && p.exif.time) t = toMin(p.exif.time);
      else {
        const jitter = Math.floor(step / 3);
        t = s + step * (i + 1) + (jitter ? Math.floor(Math.random() * (2 * jitter + 1)) - jitter : 0);
        if (t <= last) t = last + 1;
      }
      while (used.has(t)) t++;
      t = Math.min(t, 1439);
      used.add(t); last = Math.max(last, t);
      p.time = fromMin(t);
    });
  }
  function autoAll() {
    S.days.forEach(d => d.cats.forEach(c => c.photos.forEach(p => { p.time = ''; })));
    S.days.forEach(d => d.cats.forEach(c => assignTimes(d, c, c.photos)));
  }

  // ---------- VALIDATION ----------
  function validate() {
    const errors = [], dupIds = new Set();
    const byDate = {};
    S.days.forEach((d, di) => d.cats.forEach(c => c.photos.forEach((p, pi) => {
      if (!p.time) { errors.push(`Hari ${di + 1} – ${c.name} foto #${pi + 1}: jam belum diisi.`); dupIds.add(p.id); return; }
      const k = d.date + ' ' + p.time;
      (byDate[k] = byDate[k] || []).push({ p, label: `Hari ${di + 1} ${c.name} #${pi + 1}` });
    })));
    Object.entries(byDate).forEach(([k, arr]) => {
      if (arr.length > 1) {
        arr.forEach(a => dupIds.add(a.p.id));
        const [date, time] = k.split(' ');
        errors.push(`Jam ${time} dipakai ${arr.length}× pada ${fmtDate(date)}: ${arr.map(a => a.label).join(', ')}.`);
      }
    });
    const dates = S.days.map(d => d.date); const dd = dates.filter((x, i) => dates.indexOf(x) !== i);
    if (dd.length) errors.push(`Ada hari dengan tanggal yang sama (${[...new Set(dd)].map(fmtDate).join(', ')}).`);
    return { errors, dupIds };
  }
  function renderValidation() {
    const { errors, dupIds } = validate();
    const total = countPhotos();
    const fixable = dupIds.size > 0;
    let html = errors.length
      ? `<div class="msg err"><div class="msg-head"><b>⚠ ${errors.length} masalah jam foto</b>${fixable ? '<button class="small" id="btnFixTimes">Perbaiki otomatis</button>' : ''}</div>`
        + `<ul>${errors.slice(0, 6).map(e => `<li>${e}</li>`).join('')}${errors.length > 6 ? `<li>… dan ${errors.length - 6} lainnya.</li>` : ''}</ul></div>`
      : (total ? `<div class="msg ok">✓ ${total} foto, semua jam unik per tanggal.</div>` : '');
    if (S.inbox.length) html += `<div class="msg warn">ℹ ${S.inbox.length} foto belum dikelompokkan dan <b>tidak ikut</b> ke dokumen. Seret ke kategorinya dulu.</div>`;
    $('#validation').innerHTML = html;
    const fb = $('#btnFixTimes'); if (fb) fb.onclick = fixConflicts;
    $$('.photo').forEach(el => el.classList.toggle('dup', dupIds.has(el.dataset.id)));
    updateSteps();
    return errors;
  }
  // Isi ulang hanya jam yang bentrok/kosong; foto pertama dengan jam tsb dipertahankan.
  function fixConflicts() {
    const seen = new Set(); let n = 0;
    S.days.forEach(d => d.cats.forEach(c => {
      const redo = [];
      c.photos.forEach(p => {
        const k = d.date + ' ' + p.time;
        if (!p.time || seen.has(k)) { p.time = ''; redo.push(p); } else seen.add(k);
      });
      if (redo.length) { n += redo.length; assignTimes(d, c, redo); redo.forEach(p => seen.add(d.date + ' ' + p.time)); }
    }));
    renderDays(); save();
    toast(n ? `Jam ${n} foto sudah diperbaiki.` : 'Tidak ada jam yang perlu diperbaiki.');
  }

  // ---------- STEP STATUS (✓) ----------
  function stepDone(n) {
    if (n === 1) return !!(S.meta.title && S.meta.start);
    if (n === 2) return S.files.notaDinas.length > 0;
    if (n === 3) return S.files.budget.length > 0 || S.budgetItems.length > 0;
    if (n === 4) return countPhotos() > 0 && !S.inbox.length && !validate().errors.length;
    if (n === 5) return !!S.generatedAt;
    return false;
  }
  function updateSteps() {
    $$('#steps button').forEach(b => {
      const n = +b.dataset.step, done = stepDone(n);
      if (!b.dataset.label) b.dataset.label = b.textContent.replace(/^\s*\S+\s*/, '').trim();
      b.classList.toggle('done', done);
      $('b', b).textContent = done ? '✓' : n;
      b.setAttribute('aria-label', `Langkah ${n}: ${b.dataset.label}${done ? ' (sudah lengkap)' : ''}`);
    });
  }

  // ---------- TOAST & MODAL ----------
  let toastTimer = null;
  function toast(text, opt = {}) {
    const t = $('#toast');
    t.className = 'toast' + (opt.error ? ' error' : '');
    t.innerHTML = '';
    const span = document.createElement('span'); span.textContent = text; t.appendChild(span);
    if (opt.undo) {
      const b = document.createElement('button'); b.textContent = 'Urungkan'; b.className = 'small';
      b.onclick = () => { opt.undo(); t.classList.add('hidden'); }; t.appendChild(b);
    }
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), opt.undo ? 7000 : 3500);
  }
  function ask({ title, text, buttons }) {
    return new Promise(res => {
      const m = $('#modal');
      $('#modalTitle').textContent = title; $('#modalText').textContent = text;
      const box = $('#modalButtons'); box.innerHTML = '';
      const done = (v) => { m.classList.add('hidden'); document.removeEventListener('keydown', esc); res(v); };
      const esc = (e) => { if (e.key === 'Escape') done(null); };
      buttons.forEach(b => {
        const el = document.createElement('button'); el.textContent = b.label;
        el.className = b.kind === 'danger' ? 'danger' : b.kind === 'primary' ? 'primary' : '';
        el.onclick = () => done(b.value); box.appendChild(el);
      });
      document.addEventListener('keydown', esc);
      m.classList.remove('hidden'); box.lastElementChild.focus();
    });
  }
  const countPhotos = () => S.days.reduce((a, d) => a + d.cats.reduce((b, c) => b + c.photos.length, 0), 0);

  // ---------- RENDER: STEP 1 ----------
  function bindMeta() {
    const m = S.meta;
    $('#mTitle').value = m.title; $('#mLokasi').value = m.lokasi; $('#mStart').value = m.start;
    $('#mDays').value = m.days; $('#mDayPrefix').value = m.dayPrefix;
    $('#includeBudget').checked = S.includeBudget; $('#timeMode').value = S.timeMode;
    $('#defaultCols').value = S.defaultCols; $('#quality').value = S.quality;
  }
  function wireMeta() {
    $('#mTitle').oninput = e => { S.meta.title = e.target.value; save(); };
    $('#mLokasi').oninput = e => { S.meta.lokasi = e.target.value; save(); };
    $('#mDayPrefix').oninput = e => { S.meta.dayPrefix = e.target.value; save(); };
    $('#mStart').onchange = e => { S.meta.start = e.target.value || todayIso(); syncDays(); renderDays(); save(); };
    $('#mDays').onchange = e => { S.meta.days = +e.target.value || 1; syncDays(); renderDays(); save(); };
    $('#includeBudget').onchange = e => { S.includeBudget = e.target.checked; save(); };
    $('#timeMode').onchange = e => { S.timeMode = e.target.value; save(); };
    $('#defaultCols').onchange = e => { S.defaultCols = e.target.value; save(); };
    $('#quality').onchange = e => { S.quality = e.target.value; save(); };
  }

  // ---------- RENDER: FILE LISTS ----------
  function renderFileList(key) {
    const ul = $('#list-' + key), arr = S.files[key];
    markDrop($(`.drop[data-target="${key}"]`), arr.length > 0);
    ul.innerHTML = '';
    arr.forEach((f, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="tag${f.type === 'application/pdf' ? '' : ' img'}">${f.type === 'application/pdf' ? 'PDF' : 'Gambar'}</span><span class="name"></span>
        <span class="actions-mini"><button class="ghost small" data-a="view">Lihat</button><button class="ghost small" data-a="up" aria-label="Naikkan urutan">↑</button>
        <button class="ghost small" data-a="down" aria-label="Turunkan urutan">↓</button><button class="danger small" data-a="del">Hapus</button></span>`;
      $('.name', li).textContent = f.name;
      $('.name', li).title = f.name;
      li.onclick = (ev) => {
        const a = ev.target.dataset.a; if (!a) return;
        if (a === 'view') window.open(blobUrl(f), '_blank');
        if (a === 'del') arr.splice(i, 1);
        if (a === 'up' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
        if (a === 'down' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
        if (a !== 'view') { renderFileList(key); save(); }
      };
      ul.appendChild(li);
    });
  }
  const markDrop = (el, filled) => el.classList.toggle('has-files', filled);
  function wireDrop(el, onFiles) {
    const input = $('input', el);
    input.onchange = () => { const fs = [...input.files]; input.value = ''; if (fs.length) onFiles(fs); };
    el.ondragenter = el.ondragover = () => el.classList.add('over');
    el.ondragleave = el.ondrop = () => el.classList.remove('over');
  }
  function wireFileDrops() {
    $$('.drop[data-target]').forEach(el => {
      const key = el.dataset.target;
      wireDrop(el, (fs) => {
        fs.forEach(f => {
          if (f.type !== 'application/pdf' && !f.type.startsWith('image/')) return toast(`${f.name}: hanya PDF atau gambar.`, { error: true });
          S.files[key].push({ id: uid(), name: f.name, type: f.type, blob: f });
        });
        renderFileList(key); save();
      });
    });
  }

  // ---------- RENDER: STEP 4 (TRAY / DAYS / CATEGORIES / PHOTOS) ----------
  const selected = new Set();            // foto terpilih di tray (tidak disimpan)
  const PALETTE = ['#0f766e', '#d97706', '#65a30d', '#db2777', '#7c3aed', '#0891b2', '#ea580c', '#64748b', '#e11d48', '#a16207'];
  function catColor(name) {
    const i = DEFAULT_CATS.findIndex(c => norm(c[0]) === norm(name));
    if (i >= 0) return PALETTE[i];
    let h = 0; for (const ch of norm(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }
  const CAT_ICONS = [
    [/snack|kopi|coffee|kudapan/, 'coffee'], [/makan|lunch|dinner|sarapan|breakfast|konsumsi/, 'meal'],
    [/mobil|kendaraan|transport|bus|sewa/, 'car'], [/kamar|hotel|penginapan|room/, 'bed'], [/meeting|rapat|workshop|acara|pembukaan/, 'meeting'],
  ];
  function catIcon(name) {
    const hit = CAT_ICONS.find(([re]) => re.test(norm(name)));
    return hit ? hit[1] : 'tag';
  }
  function findPhoto(id) {
    for (const d of S.days) for (const c of d.cats) for (const p of c.photos) if (p.id === id) return p;
    return S.inbox.find(p => p.id === id) || null;
  }
  // lokasi foto: { list, index, day, cat } (day/cat null jika di tray)
  function locate(id) {
    for (const d of S.days) for (const c of d.cats) { const i = c.photos.findIndex(p => p.id === id); if (i >= 0) return { list: c.photos, index: i, day: d, cat: c }; }
    const i = S.inbox.findIndex(p => p.id === id);
    return i >= 0 ? { list: S.inbox, index: i, day: null, cat: null } : null;
  }
  const dayLabel = (day, di) => `${S.meta.dayPrefix || 'Day'} ${di + 1} – ${fmtDate(day.date)}`;

  function renderDays() {
    renderTray();
    const root = $('#days'); root.innerHTML = '';
    S.days.forEach((day, di) => {
      const el = $('#tplDay').content.firstElementChild.cloneNode(true);
      $('.day-title', el).textContent = dayLabel(day, di);
      const dInput = $('.day-date', el); dInput.value = day.date;
      dInput.onchange = () => {
        day.date = dInput.value || day.date; day.customDate = true;
        $('.day-title', el).textContent = dayLabel(day, di);
        $$('.wm', el).forEach(w => { const p = findPhoto(w.dataset.id); if (p) w.textContent = wmText(day.date, p.time); });
        renderTrayTargets(); renderValidation(); save();
      };
      const allFolded = day.cats.length && day.cats.every(c => c.collapsed);
      const fold = $('.btn-fold-all', el); fold.textContent = allFolded ? 'Buka semua' : 'Lipat semua';
      fold.onclick = () => { day.cats.forEach(c => c.collapsed = !allFolded); renderDays(); save(); };
      const cats = $('.cats', el);
      day.cats.forEach((cat, ci) => cats.appendChild(renderCat(day, cat, ci)));
      $('.btn-add-cat', el).onclick = () => {
        const name = $('.new-cat', el).value.trim(); if (!name) return;
        day.cats.push(newCat(name, '09:00', '17:00')); renderDays(); save();
      };
      $('.new-cat', el).onkeydown = (e) => { if (e.key === 'Enter') $('.btn-add-cat', el).click(); };
      root.appendChild(el);
    });
    renderValidation();
  }

  function renderCat(day, cat, ci) {
    const el = $('#tplCat').content.firstElementChild.cloneNode(true);
    el.style.setProperty('--c', catColor(cat.name));
    el.classList.toggle('collapsed', !!cat.collapsed);
    el.classList.toggle('empty', !cat.photos.length);
    $('.cat-no', el).textContent = `${ci + 1}.`;
    $('.cat-ic use', el).setAttribute('href', '#i-' + catIcon(cat.name));
    $('.cat-title', el).textContent = cat.name;
    $('.cat-count', el).textContent = cat.photos.length ? `${cat.photos.length} foto` : 'kosong';
    $('.cat-time', el).textContent = `${cat.start || '--:--'}–${cat.end || '--:--'}`;
    const toggle = $('.cat-toggle', el);
    toggle.setAttribute('aria-expanded', String(!cat.collapsed));
    toggle.onclick = () => { cat.collapsed = !cat.collapsed; el.classList.toggle('collapsed', cat.collapsed); toggle.setAttribute('aria-expanded', String(!cat.collapsed)); save(); };

    // menu ⋯
    const menu = $('.menu', el);
    $('.btn-menu', el).onclick = (e) => { e.stopPropagation(); const open = menu.classList.contains('hidden'); closeMenus(); if (open) openMenu(menu); };
    menu.onclick = (e) => e.stopPropagation();
    const name = $('.cat-name', el); name.value = cat.name;
    name.oninput = () => { cat.name = name.value; $('.cat-title', el).textContent = cat.name; el.style.setProperty('--c', catColor(cat.name)); $('.cat-ic use', el).setAttribute('href', '#i-' + catIcon(cat.name)); save(); };
    name.onchange = () => renderTrayTargets();
    const st = $('.cat-start', el), en = $('.cat-end', el), cols = $('.cat-cols', el);
    st.value = cat.start; en.value = cat.end; cols.value = cat.cols || '';
    const timeLbl = () => { $('.cat-time', el).textContent = `${cat.start || '--:--'}–${cat.end || '--:--'}`; };
    st.onchange = () => { cat.start = st.value; timeLbl(); save(); };
    en.onchange = () => { cat.end = en.value; timeLbl(); save(); };
    cols.onchange = () => { cat.cols = cols.value; save(); };
    const move = (dir) => { const i = day.cats.indexOf(cat), j = i + dir; if (j < 0 || j >= day.cats.length) return; [day.cats[i], day.cats[j]] = [day.cats[j], day.cats[i]]; renderDays(); save(); };
    $('.btn-up', el).onclick = () => move(-1);
    $('.btn-down', el).onclick = () => move(1);
    $('.btn-auto', el).onclick = () => { cat.photos.forEach(p => p.time = ''); assignTimes(day, cat, cat.photos); renderDays(); save(); toast(`Jam di "${cat.name}" diisi ulang.`); };
    $('.btn-del-cat', el).onclick = async () => {
      if (cat.photos.length) {
        const r = await ask({ title: 'Hapus kategori?', text: `Kategori "${cat.name}" berisi ${cat.photos.length} foto. Foto-fotonya mau dikemanakan?`,
          buttons: [{ label: 'Batal', value: null }, { label: 'Pindahkan foto ke "belum dikelompokkan"', value: 'tray' }, { label: 'Hapus beserta foto', value: 'del', kind: 'danger' }] });
        if (!r) return;
        if (r === 'tray') S.inbox.push(...cat.photos);
      }
      day.cats.splice(day.cats.indexOf(cat), 1); renderDays(); save();
    };

    const grid = $('.photos', el);
    grid.dataset.day = day.id; grid.dataset.cat = cat.id;
    cat.photos.forEach(p => grid.appendChild(renderPhoto(p, day)));
    wireDropTarget(grid, el);
    wireDrop($('[data-photos]', el), (fs) => addPhotos(day, cat, fs, el));
    return el;
  }
  // Buka ke bawah; bila ruang di bawah kurang dan di atas cukup, buka ke atas.
  function openMenu(menu) {
    menu.classList.remove('hidden', 'up');
    const btn = menu.parentElement.getBoundingClientRect(), need = menu.offsetHeight + 12;
    const nav = $('.steps').getBoundingClientRect();
    if (innerHeight - btn.bottom < need && btn.top - Math.max(0, nav.bottom) >= need) menu.classList.add('up');
    menu.scrollIntoView({ block: 'nearest' });
  }
  function closeMenus() { $$('.cat .menu').forEach(m => m.classList.add('hidden')); }

  function renderPhoto(p, day) {
    const inTray = !day;
    const el = document.createElement('div'); el.className = 'photo'; el.dataset.id = p.id; el.draggable = true;
    el.classList.toggle('sel', inTray && selected.has(p.id));
    el.innerHTML = `<div class="thumb"><img loading="lazy" alt=""><span class="wm" data-id="${p.id}"></span>${inTray ? '<span class="check" aria-hidden="true">✓</span>' : ''}</div>
      <div class="bar">${inTray ? `<span class="fname"></span>` : '<input type="time" aria-label="Jam watermark">'}
        <button class="ghost" data-a="l" aria-label="Geser ke kiri" title="Geser ke kiri">◀</button><button class="ghost" data-a="r" aria-label="Geser ke kanan" title="Geser ke kanan">▶</button><button class="danger" data-a="x" aria-label="Hapus foto" title="Hapus foto">✕</button></div>`;
    const img = $('img', el); img.src = blobUrl(p); img.alt = p.name; img.title = inTray ? 'Klik untuk memilih, klik ganda untuk memperbesar' : 'Klik untuk memperbesar';
    const wm = $('.wm', el);
    if (inTray) {
      wm.textContent = p.exif ? `Kamera: ${fmtDate(p.exif.date)} ${p.exif.time}` : '';
      $('.fname', el).textContent = p.name;
      $('.thumb', el).onclick = () => { selected.has(p.id) ? selected.delete(p.id) : selected.add(p.id); el.classList.toggle('sel', selected.has(p.id)); updateTrayTools(); };
      $('.thumb', el).ondblclick = () => openLightbox(p, null);
    } else {
      wm.textContent = wmText(day.date, p.time);
      const t = $('input', el); t.value = p.time;
      t.onchange = () => { p.time = t.value; wm.textContent = wmText(day.date, p.time); renderValidation(); save(); };
      $('.thumb', el).onclick = () => openLightbox(p, day);
    }
    $('.bar', el).onclick = (ev) => {
      const a = ev.target.dataset.a; if (!a) return;
      const loc = locate(p.id); if (!loc) return;
      const arr = loc.list, i = loc.index;
      if (a === 'x') { arr.splice(i, 1); selected.delete(p.id); toast('Foto dihapus.', { undo: () => { arr.splice(i, 0, p); renderDays(); save(); } }); }
      if (a === 'l' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
      if (a === 'r' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
      renderDays(); save();
    };
    el.ondragstart = (e) => {
      const ids = inTray && selected.has(p.id) ? [...selected] : [p.id];
      e.dataTransfer.setData('text/x-photo', ids.join(','));
      e.dataTransfer.effectAllowed = 'move';
      el.classList.add('dragging');
    };
    el.ondragend = () => { el.classList.remove('dragging'); $$('.drag-over').forEach(x => x.classList.remove('drag-over')); };
    return el;
  }

  // ---- drag & drop antar kategori / tray ----
  function dropIndex(grid, e) {
    const items = $$('.photo:not(.dragging)', grid);
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (e.clientY < r.top) return i;
      if (e.clientY <= r.bottom && e.clientX < r.left + r.width / 2) return i;
    }
    return items.length;
  }
  function wireDropTarget(grid, zoneEl) {
    const zone = zoneEl || grid;
    const isPhotoDrag = (e) => [...e.dataTransfer.types].includes('text/x-photo');
    zone.addEventListener('dragover', (e) => {
      if (isPhotoDrag(e) || [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); zone.classList.add('drag-over'); }
    });
    zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('drag-over'); });
    zone.addEventListener('drop', (e) => {
      zone.classList.remove('drag-over');
      if (isPhotoDrag(e)) {
        e.preventDefault();
        const ids = e.dataTransfer.getData('text/x-photo').split(',').filter(Boolean);
        movePhotos(ids, grid.dataset.drop === 'tray' ? null : { dayId: grid.dataset.day, catId: grid.dataset.cat }, dropIndex(grid, e));
      } else if (e.dataTransfer.files.length && !e.target.closest('.drop')) {
        e.preventDefault();
        const files = [...e.dataTransfer.files];
        if (grid.dataset.drop === 'tray') addToTray(files);
        else { const day = S.days.find(d => d.id === grid.dataset.day); const cat = day.cats.find(c => c.id === grid.dataset.cat); addPhotos(day, cat, files, zone); }
      }
    });
  }
  // pindahkan foto (ids) ke kategori target (null = tray) pada posisi index
  function movePhotos(ids, target, index) {
    const day = target && S.days.find(d => d.id === target.dayId);
    const cat = day && day.cats.find(c => c.id === target.catId);
    const destList = cat ? cat.photos : S.inbox;
    const moving = [], needTime = [];
    ids.forEach(id => {
      const loc = locate(id); if (!loc) return;
      const photo = loc.list[loc.index];
      if (loc.list === destList && loc.index < index) index--;
      loc.list.splice(loc.index, 1);
      moving.push({ photo, fromDate: loc.day ? loc.day.date : null, fromList: loc.list });
    });
    const photos = moving.map(m => m.photo);
    destList.splice(Math.max(0, Math.min(index, destList.length)), 0, ...photos);
    if (cat) {
      moving.forEach(m => {
        const sameList = m.fromList === destList;
        if (!sameList && (!m.photo.time || m.fromDate !== day.date)) { m.photo.time = ''; needTime.push(m.photo); }
      });
      // jam yang bentrok di tanggal tujuan juga diisi ulang
      const used = usedTimes(day.date, new Set(photos));
      photos.forEach(p => { if (p.time && used.has(toMin(p.time)) && !needTime.includes(p)) { p.time = ''; needTime.push(p); } });
      assignTimes(day, cat, needTime);
      if (cat.collapsed) cat.collapsed = false;
    }
    ids.forEach(id => selected.delete(id));
    renderDays(); save();
    if (cat && moving.length && moving[0].fromList !== destList) toast(`${photos.length} foto dipindah ke ${cat.name}.`);
  }
  // ---- tray: foto belum dikelompokkan ----
  async function processImages(files, onProgress) {
    const imgs = files.filter(f => f.type.startsWith('image/'));
    const out = [];
    for (let i = 0; i < imgs.length; i++) {
      onProgress && onProgress(i + 1, imgs.length);
      try {
        const exif = await readExif(imgs[i]);
        const r = await resizeToJpeg(imgs[i], MAX_PX, 0.9);
        out.push({ id: uid(), name: imgs[i].name, blob: r.blob, w: r.w, h: r.h, time: '', exif });
      } catch (e) { console.error(e); toast(`Gagal membaca ${imgs[i].name}`, { error: true }); }
    }
    if (imgs.length < files.length) toast(`${files.length - imgs.length} file dilewati (bukan gambar).`, { error: true });
    return out;
  }
  async function addToTray(files) {
    const zone = $('#trayDrop'); zone.classList.add('busy');
    let ps;
    try { ps = await processImages(files, (i, n) => { $('.t-busy', zone).textContent = `Memproses foto ${i} dari ${n}…`; }); }
    finally { zone.classList.remove('busy'); }
    // urutkan berdasar waktu kamera, lalu nama file
    ps.sort((a, b) => ((a.exif ? a.exif.date + a.exif.time : '~') + a.name).localeCompare((b.exif ? b.exif.date + b.exif.time : '~') + b.name, undefined, { numeric: true }));
    S.inbox.push(...ps);
    renderDays(); save();
    if (ps.length) toast(`${ps.length} foto ditambahkan. Seret ke kategorinya, atau pilih lalu klik "Pindahkan".`);
  }
  function renderTrayTargets() {
    const sel = $('#trayTarget'), prev = sel.value;
    sel.innerHTML = '<option value="">Pindahkan ke kategori…</option>' + S.days.map((d, di) =>
      `<optgroup label="${dayLabel(d, di).replace(/"/g, '&quot;')}">` + d.cats.map(c => `<option value="${d.id}|${c.id}">${c.name.replace(/</g, '&lt;')}</option>`).join('') + '</optgroup>').join('');
    sel.value = prev;
  }
  function updateTrayTools() {
    const n = selected.size;
    $('#trayMove').disabled = !n || !$('#trayTarget').value;
    $('#trayDelete').disabled = !n;
    $('#trayMove').textContent = n ? `Pindahkan ${n} foto` : 'Pindahkan yang dipilih';
    $('#traySelectAll').textContent = n && n === S.inbox.length ? 'Batal pilih' : 'Pilih semua';
  }
  function renderTray() {
    const tray = $('#tray'), grid = $('#trayGrid');
    [...selected].forEach(id => { if (!S.inbox.some(p => p.id === id)) selected.delete(id); });
    grid.innerHTML = '';
    S.inbox.forEach(p => grid.appendChild(renderPhoto(p, null)));
    $('#trayCount').textContent = S.inbox.length;
    tray.classList.toggle('has-items', S.inbox.length > 0);
    markDrop($('#trayDrop'), S.inbox.length > 0);
    renderTrayTargets(); updateTrayTools();
  }
  function wireTray() {
    const grid = $('#trayGrid'); grid.dataset.drop = 'tray';
    wireDropTarget(grid, $('#tray'));
    wireDrop($('#trayDrop'), addToTray);
    $('#traySelectAll').onclick = () => {
      if (selected.size === S.inbox.length) selected.clear(); else S.inbox.forEach(p => selected.add(p.id));
      $$('#trayGrid .photo').forEach(el => el.classList.toggle('sel', selected.has(el.dataset.id))); updateTrayTools();
    };
    $('#trayTarget').onchange = updateTrayTools;
    $('#trayMove').onclick = () => {
      const [dayId, catId] = $('#trayTarget').value.split('|'); if (!catId) return;
      const cat = S.days.find(d => d.id === dayId).cats.find(c => c.id === catId);
      movePhotos(S.inbox.filter(p => selected.has(p.id)).map(p => p.id), { dayId, catId }, cat.photos.length);
    };
    $('#trayDelete').onclick = () => {
      const removed = S.inbox.filter(p => selected.has(p.id));
      S.inbox = S.inbox.filter(p => !selected.has(p.id)); selected.clear();
      renderDays(); save();
      toast(`${removed.length} foto dihapus.`, { undo: () => { S.inbox.push(...removed); renderDays(); save(); } });
    };
  }

  async function addPhotos(day, cat, files, catEl) {
    const label = $('[data-photos] span', catEl); const orig = label.textContent;
    const added = await processImages(files, (i, n) => { label.textContent = `Memproses ${i}/${n}…`; });
    label.textContent = orig;
    cat.photos.push(...added);
    cat.collapsed = false;
    assignTimes(day, cat, added);
    renderDays(); save();
  }

  // ---- lightbox ----
  function openLightbox(p, day) {
    const lb = $('#lightbox');
    $('img', lb).src = blobUrl(p); $('img', lb).alt = p.name;
    $('.lb-caption', lb).textContent = day ? `${p.name}  ·  ${wmText(day.date, p.time)}` : p.name;
    lb.classList.remove('hidden'); $('.lb-close', lb).focus();
  }
  function wireLightbox() {
    const lb = $('#lightbox');
    lb.onclick = () => lb.classList.add('hidden');
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { lb.classList.add('hidden'); closeMenus(); } });
    document.addEventListener('click', closeMenus);
  }

  // ---------- PLAN BUDGET ITEMS ----------
  const rupiah = (n) => Math.round(n || 0).toLocaleString('id-ID');
  // "1.250.000" / "1,250,000" / "Rp 450.000" / "2,5" → angka
  function parseNum(s) {
    s = String(s == null ? '' : s).replace(/rp\.?/i, '').replace(/\s/g, '');
    if (!s) return 0;
    if (/^-?\d{1,3}([.,]\d{3})+$/.test(s)) return +s.replace(/[.,]/g, '');
    if (/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s)) return +s.replace(/\./g, '').replace(',', '.');
    if (/^-?\d{1,3}(,\d{3})+\.\d+$/.test(s)) return +s.replace(/,/g, '');
    const v = parseFloat(s.replace(',', '.'));
    return isNaN(v) ? 0 : v;
  }
  const catNames = () => [...new Set(S.days.flatMap(d => d.cats.map(c => c.name.trim())).filter(Boolean))];
  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function guessCat(text) {
    const t = norm(text);
    const names = catNames();
    // pilih kategori yang namanya muncul paling awal di uraian (seri → nama terpanjang)
    const hits = names.map(n => ({ n, i: (' ' + t + ' ').indexOf(' ' + norm(n) + ' ') })).filter(h => h.i >= 0)
      .sort((a, b) => a.i - b.i || b.n.length - a.n.length);
    if (hits.length) return hits[0].n;
    return names.find(n => norm(n).split(' ').every(w => t.includes(w))) || '';
  }
  // jumlah foto & hari evidence untuk kategori tertentu
  function evidenceFor(catName) {
    const r = { count: 0, days: [] };
    if (!catName) return r;
    S.days.forEach((d, di) => {
      const n = d.cats.filter(c => norm(c.name) === norm(catName)).reduce((a, c) => a + c.photos.length, 0);
      if (n) { r.count += n; r.days.push(di + 1); }
    });
    return r;
  }
  const itemTotal = (it) => (+it.qty || 0) * (+it.price || 0);
  const newItem = (o = {}) => ({ id: uid(), item: '', cat: '', qty: 1, unit: '', price: 0, ...o });

  function renderBudget() {
    const tb = $('#budgetRows'); tb.innerHTML = '';
    const names = catNames();
    S.budgetItems.forEach((it, i) => {
      const tr = document.createElement('tr');
      const opts = ['<option value="">— tanpa foto —</option>']
        .concat([...new Set([...names, it.cat].filter(Boolean))].map(n => `<option>${n.replace(/</g, '&lt;')}</option>`)).join('');
      tr.innerHTML = `<td class="no">${i + 1}</td>
        <td><input data-f="item"></td>
        <td><select data-f="cat">${opts}</select></td>
        <td class="w-vol"><input data-f="qty" class="num" inputmode="decimal"></td>
        <td class="w-sat"><input data-f="unit"></td>
        <td class="w-harga"><input data-f="price" class="num" inputmode="numeric"></td>
        <td class="num" data-total></td><td data-ev></td>
        <td><button class="danger small" data-a="del" title="Hapus">✕</button></td>`;
      $('[data-f=item]', tr).value = it.item;
      $('[data-f=cat]', tr).value = it.cat;
      $('[data-f=qty]', tr).value = it.qty;
      $('[data-f=unit]', tr).value = it.unit;
      $('[data-f=price]', tr).value = it.price ? rupiah(it.price) : '';
      tr.oninput = tr.onchange = (ev) => {
        const f = ev.target.dataset.f; if (!f) return;
        const v = ev.target.value;
        it[f] = (f === 'qty' || f === 'price') ? parseNum(v) : v;
        if (f === 'item' && ev.type === 'change' && !it.cat) { it.cat = guessCat(v); $('[data-f=cat]', tr).value = it.cat; }
        if (f === 'price' && ev.type === 'change') ev.target.value = it.price ? rupiah(it.price) : '';
        updateBudgetRow(tr, it); updateBudgetTotals(); save();
      };
      $('[data-a=del]', tr).onclick = () => { S.budgetItems.splice(i, 1); renderBudget(); save(); };
      updateBudgetRow(tr, it);
      tb.appendChild(tr);
    });
    if (!S.budgetItems.length) tb.innerHTML = '<tr><td colspan="9" class="muted" style="text-align:center;padding:14px">Belum ada item. Klik “+ Tambah item” atau tempel dari Excel.</td></tr>';
    $('#includeBudgetSummary').checked = S.includeBudgetSummary;
    updateBudgetTotals();
  }
  function evBadge(it) {
    if (!it.cat) return '<span class="badge na">n/a</span>';
    const e = evidenceFor(it.cat);
    return e.count ? `<span class="badge ok">${e.count} foto · H${e.days.join(',')}</span>` : '<span class="badge no">Belum ada</span>';
  }
  function updateBudgetRow(tr, it) { $('[data-total]', tr).textContent = rupiah(itemTotal(it)); $('[data-ev]', tr).innerHTML = evBadge(it); }
  function budgetStats() {
    const items = S.budgetItems, total = items.reduce((a, it) => a + itemTotal(it), 0);
    const linked = items.filter(it => it.cat), missing = linked.filter(it => !evidenceFor(it.cat).count);
    return { items, total, linked, missing };
  }
  function updateBudgetTotals() {
    const st = budgetStats();
    $('#budgetTotal').textContent = rupiah(st.total);
    $('#budgetFoto').innerHTML = st.linked.length
      ? (st.missing.length ? `<span class="badge no">${st.missing.length} item tanpa foto</span>` : '<span class="badge ok">Lengkap</span>') : '';
  }
  function pasteBudget() {
    const raw = $('#budgetPaste').value; if (!raw.trim()) return;
    let added = 0;
    raw.split(/\r?\n/).forEach(line => {
      if (!line.trim()) return;
      const c = line.split(/\t|;|\s{2,}/).map(s => s.trim());
      if (!c[0] || (/uraian|item|deskripsi|keterangan/i.test(c[0]) && !parseNum(c[1]))) return; // baris judul
      const item = c[0];
      let cat = c[4] ? (catNames().find(n => norm(n) === norm(c[4])) || c[4]) : guessCat(item);
      S.budgetItems.push(newItem({ item, qty: parseNum(c[1]) || 1, unit: c[2] || '', price: parseNum(c[3]), cat }));
      added++;
    });
    $('#budgetPaste').value = '';
    renderBudget(); save();
    toast(`${added} item ditambahkan ke tabel.`);
  }

  // ---------- STEP NAV & SUMMARY ----------
  function goStep(n) {
    $$('[data-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== String(n)));
    $$('#steps button').forEach(b => b.classList.toggle('active', b.dataset.step === String(n)));
    document.body.classList.toggle('at-home', n === 0);
    if (n !== 5) $('#result').replaceChildren(); // hasil lama bisa tidak sesuai lagi setelah data diubah
    if (n === 0) $('#btnStart').textContent = hasWork() ? 'Lanjutkan pekerjaan' : 'Mulai dokumen baru';
    if (n === 3) renderBudget();
    if (n === 5) renderSummary();
    if (n === 4) renderValidation();
    window.scrollTo(0, 0);
  }
  function renderSummary() {
    const f = S.files, errs = validate().errors;
    const row = (k, v, ok) => `<tr><th>${k}</th><td class="${ok === undefined ? '' : ok ? 'good' : 'bad'}">${v}</td></tr>`;
    let cats = '';
    S.days.forEach((d, di) => {
      const parts = d.cats.map(c => `${c.name}: ${c.photos.length}`).join(' · ');
      cats += row(`${S.meta.dayPrefix} ${di + 1} (${fmtDate(d.date)})`, parts);
    });
    $('#summary').innerHTML = `<table>
      ${row('Judul', S.meta.title || '<i>belum diisi</i>', !!S.meta.title)}
      ${row('Nota Dinas', f.notaDinas.length ? f.notaDinas.length + ' file' : 'belum ada', f.notaDinas.length > 0)}
      ${row('Plan Budget', (f.budget.length ? f.budget.length + ' file' : 'belum ada') + (S.includeBudget ? ' (disertakan)' : ' (tidak disertakan)'), f.budget.length > 0)}
      ${(() => {
        const b = budgetStats(); if (!b.items.length) return row('Item budget', 'belum diisi (ringkasan tidak dibuat)');
        return row('Item budget', `${b.items.length} item · Total Rp ${rupiah(b.total)}` + (b.missing.length ? ` · ${b.missing.length} item belum ada foto: ${b.missing.map(i => i.item).join(', ')}` : ' · semua item terkait sudah ada foto'), !b.missing.length)
          + row('Halaman ringkasan', S.includeBudgetSummary ? 'dibuat' : 'tidak dibuat');
      })()}
      ${cats}
      ${row('Total foto', countPhotos(), countPhotos() > 0)}
      ${row('Validasi jam', errs.length ? errs.length + ' masalah — perbaiki di langkah 4' : 'OK, semua unik', !errs.length)}
      ${row('Daftar Hadir / Lampiran', `${f.daftarHadir.length} / ${f.lampiran.length} file`)}
    </table>`;
  }

  // ---------- PDF GENERATION ----------
  const A4 = [595.28, 841.89];
  async function embedImageBlob(out, blob) {
    let bytes = new Uint8Array(await blob.arrayBuffer());
    if (blob.type === 'image/png') return out.embedPng(bytes);
    if (blob.type !== 'image/jpeg' && blob.type !== 'image/jpg') bytes = new Uint8Array(await (await resizeToJpeg(blob, 2400, 0.9)).blob.arrayBuffer());
    return out.embedJpg(bytes);
  }
  async function appendFiles(out, list) {
    for (const f of list) {
      if (f.type === 'application/pdf') {
        const src = await PDFLib.PDFDocument.load(await f.blob.arrayBuffer(), { ignoreEncryption: true });
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach(p => out.addPage(p));
      } else {
        const img = await embedImageBlob(out, f.blob);
        const land = img.width > img.height * 1.1;
        const [W, H] = land ? [A4[1], A4[0]] : A4;
        const page = out.addPage([W, H]);
        const k = Math.min((W - 30) / img.width, (H - 30) / img.height);
        const w = img.width * k, h = img.height * k;
        page.drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
      }
    }
  }
  function wrap(text, font, size, maxW) {
    const words = text.split(/\s+/).filter(Boolean), lines = []; let cur = '';
    words.forEach(w => { const t = cur ? cur + ' ' + w : w; if (font.widthOfTextAtSize(t, size) > maxW && cur) { lines.push(cur); cur = w; } else cur = t; });
    if (cur) lines.push(cur); return lines;
  }
  const safe = (s) => (s || '').replace(/[^\x20-\x7E -ÿ–—‘’“”•]/g, '');

  async function buildEvidence(out, progress) {
    const { StandardFonts, rgb } = PDFLib;
    const bold = await out.embedFont(StandardFonts.HelveticaBold);
    const reg = await out.embedFont(StandardFonts.Helvetica);
    const [W, H] = A4, ML = 56, MR = 56, MT = 54, MB = 48, CW = W - ML - MR, GAP = 10;
    const black = rgb(0, 0, 0);
    const q = +S.quality;
    let page, y;
    const newPage = () => { page = out.addPage(A4); y = H - MT; };
    const center = (txt, font, size) => { const w = font.widthOfTextAtSize(txt, size); page.drawText(txt, { x: (W - w) / 2, y, size, font, color: black }); };

    newPage();
    const title = safe(S.meta.title || 'Evidence Kegiatan');
    wrap(title, bold, 15, CW).forEach(l => { y -= 15; center(l, bold, 15); y -= 5; });
    if (S.meta.lokasi) { y -= 4; wrap(safe(S.meta.lokasi), reg, 9.5, CW).forEach(l => { y -= 10; center(l, reg, 9.5); y -= 3; }); }
    y -= 26;

    const total = countPhotos(); let done = 0;
    for (let di = 0; di < S.days.length; di++) {
      const day = S.days[di];
      const cats = day.cats.filter(c => c.photos.length);
      if (!cats.length) continue;
      if (di > 0 && y < H - MT - 1) newPage();
      y -= 12; center(safe(`${S.meta.dayPrefix || 'Day'} ${di + 1} – ${fmtDate(day.date)}`), bold, 11.5); y -= 16;

      for (let ci = 0; ci < cats.length; ci++) {
        const cat = cats[ci], n = cat.photos.length;
        const colSetting = cat.cols || S.defaultCols;
        const cols = colSetting === 'auto' || !colSetting ? (n % 3 === 0 ? 3 : 2) : +colSetting;
        // siapkan baris
        const rows = [];
        for (let i = 0; i < n; i += cols) rows.push(cat.photos.slice(i, i + cols));
        for (let ri = 0; ri < rows.length; ri++) {
          const row = rows[ri];
          // tinggi seragam dalam satu baris, lebar total = lebar konten (baris tak penuh dianggap penuh)
          const asp = row.map(p => p.w / p.h), sumA = asp.reduce((a, b) => a + b, 0);
          const slots = Math.max(row.length, cols), effA = sumA / row.length * slots;
          const rowH = Math.min((CW - GAP * (slots - 1)) / effA, H - MT - MB - 40);
          const need = rowH + (ri === 0 ? 22 : 0);
          if (y - need < MB) newPage();
          if (ri === 0) {
            y -= 11; page.drawText(safe(`${ci + 1}.`), { x: ML, y, size: 10.5, font: bold, color: black });
            page.drawText(safe(cat.name), { x: ML + 20, y, size: 10.5, font: bold, color: black }); y -= 9;
          }
          const usedW = sumA * rowH + (row.length - 1) * GAP;
          let x = ML + (CW - usedW) / 2;
          for (const p of row) {
            const r = await renderWatermarked(p, day.date, PDF_PX, q, rowH);
            const img = await out.embedJpg(r.bytes);
            const w = rowH * r.w / r.h;
            page.drawImage(img, { x, y: y - rowH, width: w, height: rowH });
            x += w + GAP;
            progress(`Memasang foto ${++done} dari ${total}…`, done / total);
          }
          y -= rowH + GAP;
        }
        y -= 8;
      }
    }
  }

  async function buildBudgetSummary(out) {
    const { StandardFonts, rgb } = PDFLib;
    const bold = await out.embedFont(StandardFonts.HelveticaBold);
    const reg = await out.embedFont(StandardFonts.Helvetica);
    const [W, H] = A4, ML = 56, MT = 54, MB = 48, CW = W - 112;
    const cols = [
      { k: 'no', t: 'No', w: 20, a: 'c' }, { k: 'item', t: 'Uraian', w: 120 }, { k: 'cat', t: 'Kategori Evidence', w: 72 },
      { k: 'vol', t: 'Volume', w: 50, a: 'r' }, { k: 'price', t: 'Harga Satuan (Rp)', w: 64, a: 'r' },
      { k: 'total', t: 'Jumlah (Rp)', w: 70, a: 'r' }, { k: 'foto', t: 'Foto', w: 30, a: 'c' }, { k: 'st', t: 'Status', w: 57, a: 'c' },
    ];
    const FS = 8, LH = 10, PADX = 3, PADY = 4;
    const black = rgb(0, 0, 0), white = rgb(1, 1, 1), grid = rgb(0.76, 0.82, 0.8);
    const head = rgb(0.07, 0.37, 0.34), zebra = rgb(0.965, 0.98, 0.975), totalFill = rgb(0.9, 0.95, 0.94);
    const red = rgb(0.73, 0.11, 0.11), green = rgb(0.08, 0.5, 0.24);
    const redBg = rgb(1, 0.89, 0.89), greenBg = rgb(0.86, 0.99, 0.91), greyBg = rgb(0.93, 0.94, 0.96);
    const accent = rgb(0.06, 0.46, 0.43);
    let page, y;
    const center = (txt, font, size) => page.drawText(txt, { x: (W - font.widthOfTextAtSize(txt, size)) / 2, y, size, font, color: black });

    const drawRow = (cells, opt = {}) => {
      const lines = cols.map((c, i) => wrap(safe(String(cells[i] ?? '')), opt.bold ? bold : reg, FS, c.w - PADX * 2));
      const h = Math.max(1, ...lines.map(l => l.length)) * LH + PADY * 2;
      if (y - h < MB) { newPage(true); }
      let x = ML;
      cols.forEach((c, i) => {
        const fill = (opt.cellFill && opt.cellFill[i]) || opt.fill;
        if (fill) page.drawRectangle({ x, y: y - h, width: c.w, height: h, color: fill });
        page.drawRectangle({ x, y: y - h, width: c.w, height: h, borderColor: opt.fill === head ? head : grid, borderWidth: 0.5 });
        const font = opt.bold || (opt.boldCols && opt.boldCols.includes(i)) ? bold : reg;
        const color = (opt.colors && opt.colors[i]) || opt.textColor || black;
        lines[i].forEach((ln, li) => {
          const tw = font.widthOfTextAtSize(ln, FS);
          const tx = c.a === 'r' ? x + c.w - PADX - tw : c.a === 'c' ? x + (c.w - tw) / 2 : x + PADX;
          page.drawText(ln, { x: tx, y: y - PADY - FS - li * LH + 1, size: FS, font, color });
        });
        x += c.w;
      });
      y -= h;
    };
    const header = () => drawRow(cols.map(c => c.t), { bold: true, fill: head, textColor: white });
    function newPage(withHeader) { page = out.addPage(A4); y = H - MT; if (withHeader) header(); }

    newPage(false);
    y -= 14; center('Ringkasan Plan Budget vs Evidence', bold, 14); y -= 8;
    page.drawLine({ start: { x: (W - 60) / 2, y }, end: { x: (W + 60) / 2, y }, thickness: 1.5, color: accent });
    y -= 4;
    wrap(safe(S.meta.title || ''), reg, 9.5, CW).forEach(l => { y -= 11; center(l, reg, 9.5); });
    const range = S.days.length > 1 ? `${fmtDate(S.days[0].date)} s.d. ${fmtDate(S.days[S.days.length - 1].date)}` : fmtDate(S.days[0] && S.days[0].date);
    y -= 12; center(safe(range + (S.meta.lokasi ? ' · ' + S.meta.lokasi.split(',')[0] : '')), reg, 9);
    y -= 20;
    header();
    const st = budgetStats();
    st.items.forEach((it, i) => {
      const e = evidenceFor(it.cat);
      const status = !it.cat ? 'Tanpa foto' : e.count ? `Ada (H${e.days.join(',')})` : 'Belum ada';
      drawRow([
        i + 1, it.item, it.cat || '-', `${(+it.qty || 0).toLocaleString('id-ID')} ${it.unit || ''}`.trim(),
        rupiah(it.price), rupiah(itemTotal(it)), it.cat ? e.count : '-', status,
      ], {
        fill: i % 2 ? zebra : null,
        colors: { 7: !it.cat ? null : e.count ? green : red },
        cellFill: { 7: !it.cat ? null : e.count ? greenBg : redBg },
        boldCols: [7],
      });
    });
    // baris total
    const totalCells = ['', 'TOTAL', '', '', '', rupiah(st.total), String(st.items.reduce((a, it) => a + (it.cat ? evidenceFor(it.cat).count : 0), 0)), ''];
    drawRow(totalCells, { bold: true, fill: totalFill });

    // catatan
    const notes = [
      `Jumlah item: ${st.items.length}. Item terkait kategori foto: ${st.linked.length}. Item tanpa evidence foto: ${st.missing.length}.`,
      'Kolom Foto = jumlah foto evidence pada kategori terkait di seluruh hari; H1, H2, ... = hari kegiatan yang memiliki foto.',
      'Setiap foto diberi watermark tanggal & jam pengambilan; jam tidak ada yang sama pada tanggal yang sama.',
    ];
    if (st.missing.length) notes.push('Belum ada foto untuk: ' + st.missing.map(m => m.item).join('; ') + '.');
    y -= 14;
    if (y - notes.length * 24 < MB) newPage(false);
    page.drawText('Catatan:', { x: ML, y, size: 8.5, font: bold, color: black }); y -= 12;
    notes.forEach((n, ni) => {
      const isMissing = st.missing.length && ni === notes.length - 1;
      wrap(safe('• ' + n), isMissing ? bold : reg, 8.5, CW).forEach(l => { page.drawText(l, { x: ML, y, size: 8.5, font: isMissing ? bold : reg, color: isMissing ? red : black }); y -= 11; });
    });
  }

  // Susun PDF lengkap; sections = halaman awal tiap bagian (dipakai pratinjau)
  async function buildPdf(prog) {
    const out = await PDFLib.PDFDocument.create(), sections = [];
    out.setTitle(S.meta.title || 'Evidence'); out.setCreator('Evidence Builder');
    const part = async (label, msg, frac, fn) => {
      prog(msg, frac);
      const from = out.getPageCount(); await fn();
      if (out.getPageCount() > from) sections.push({ label, page: from });
    };
    await part('Nota Dinas', 'Menggabungkan Nota Dinas…', 0.03, () => appendFiles(out, S.files.notaDinas));
    if (S.includeBudget) await part('Plan Budget', 'Menggabungkan Plan Budget…', 0.07, () => appendFiles(out, S.files.budget));
    if (S.includeBudgetSummary && S.budgetItems.length) await part('Ringkasan Budget', 'Membuat ringkasan budget…', 0.1, () => buildBudgetSummary(out));
    await part('Foto Evidence', 'Menyusun foto evidence…', 0.12, () => buildEvidence(out, (t, f) => prog(t, 0.12 + 0.73 * f)));
    await part('Daftar Hadir', 'Menggabungkan lampiran…', 0.86, () => appendFiles(out, S.files.daftarHadir));
    await part('Lampiran', 'Menggabungkan lampiran…', 0.9, () => appendFiles(out, S.files.lampiran));
    prog('Menyimpan PDF…', 0.94);
    const bytes = await out.save();
    const name = (S.meta.title || 'Evidence').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.pdf';
    return { bytes, name, pages: out.getPageCount(), sections, size: (bytes.length / 1048576).toFixed(1) + ' MB' };
  }
  function savePdf(r) {
    download(new Blob([r.bytes], { type: 'application/pdf' }), r.name);
    markGenerated();
    showResult({ icon: 'doc', title: 'PDF selesai dibuat', name: r.name, meta: `${r.pages} halaman, ${r.size}`,
      tip: 'File ada di folder unduhan. Periksa sebentar isinya, lalu kirim ke Finance. Simpan juga file proyeknya kalau mungkin perlu revisi.', project: true });
  }
  // ---------- PROSES & HASIL ----------
  function showProgress(text, frac) {
    $('#progress').classList.remove('hidden');
    $('#pgLabel').textContent = text;
    if (frac === undefined) return; // tahap tanpa hitungan: posisi bilah tetap
    const pct = Math.round(frac * 100);
    $('#pgBar').style.width = pct + '%'; $('#pgPct').textContent = pct + '%'; $('#pgTrack').setAttribute('aria-valuenow', pct);
  }
  function showResult({ icon, title, name, meta, tip, project }) {
    const el = document.createElement('div'); el.className = 'result';
    el.innerHTML = `<span class="res-ic"><svg class="ic" width="26" height="26" aria-hidden="true"><use href="#i-${icon}"/></svg></span>
      <div class="res-body"><h3></h3><p class="res-name"></p><p class="res-tip"></p></div>`;
    $('h3', el).textContent = title;
    const size = document.createElement('span'); size.textContent = ` (${meta})`;
    $('.res-name', el).append(name, size); $('.res-tip', el).textContent = tip;
    if (project) {
      const b = document.createElement('button'); b.textContent = 'Simpan file proyek'; b.onclick = saveProject; el.appendChild(b);
    }
    $('#result').replaceChildren(el);
    if ($('[data-panel="5"]').classList.contains('hidden')) toast(title + '.');
    else el.scrollIntoView({ block: 'nearest' });
  }
  // Satu proses dalam satu waktu: semua tombol hasil dikunci sampai selesai.
  async function runTask(failText, fn) {
    const btns = $$('.outputs button:not([data-next])');
    if (btns.some(b => b.disabled)) return;
    btns.forEach(b => { b.disabled = true; });
    $('#result').replaceChildren(); showProgress('Menyiapkan…', 0); $('#progress').scrollIntoView({ block: 'nearest' });
    try { const finish = await fn(showProgress); $('#progress').classList.add('hidden'); if (finish) finish(); }
    catch (e) { console.error(e); toast(`${failText}: ${e.message}`, { error: true }); }
    finally { $('#progress').classList.add('hidden'); btns.forEach(b => { b.disabled = false; }); }
  }
  async function withPdf(use) {
    if (await checkBeforeGenerate()) await runTask('Gagal membuat PDF', async (prog) => use(await buildPdf(prog), prog));
  }
  const generate = () => withPdf((r) => () => savePdf(r));

  // ---------- PRATINJAU ----------
  const preview = () => withPdf(async (r, prog) => {
    prog('Menyiapkan pratinjau…', 0.97);
    await ensurePdfJs();
    const doc = await window.pdfjsLib.getDocument({ data: r.bytes.slice() }).promise;
    const box = $('#preview'), list = $('#pvPages'), jump = $('#pvJump'), heads = [];
    let closed = false;
    list.replaceChildren(); jump.replaceChildren();
    for (let i = 1; i <= doc.numPages; i++) {
      const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
      const num = document.createElement('div'); num.className = 'pv-num'; num.textContent = `Halaman ${i} dari ${doc.numPages}`;
      const el = document.createElement('div'); el.className = 'pv-page'; el.dataset.n = i; el.style.aspectRatio = `${vp.width} / ${vp.height}`;
      list.append(num, el); heads.push(num);
    }
    r.sections.forEach(s => {
      const b = document.createElement('button'); b.textContent = s.label;
      b.onclick = () => { list.scrollTop += heads[s.page].getBoundingClientRect().top - list.getBoundingClientRect().top - 10; };
      jump.appendChild(b);
    });
    $('#pvInfo').textContent = `${r.pages} halaman, ${r.size}`;
    box.classList.remove('hidden'); document.body.classList.add('no-scroll'); list.scrollTop = 0; $('#pvClose').focus();

    // hanya halaman di sekitar layar yang digambar, supaya dokumen panjang tetap ringan
    const draw = async (el) => {
      const page = await doc.getPage(+el.dataset.n), base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: el.clientWidth * Math.min(2, Math.max(1.5, devicePixelRatio || 1)) / base.width });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      if (el.dataset.near) el.replaceChildren(c);
    };
    const io = new IntersectionObserver(es => es.forEach(({ target: el, isIntersecting }) => {
      if (isIntersecting) { el.dataset.near = '1'; if (!el.firstChild) draw(el).catch(e => { if (!closed) console.error(e); }); }
      else { delete el.dataset.near; el.replaceChildren(); }
    }), { root: list, rootMargin: '1200px 0px' });
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') { // fokus tetap di dalam pratinjau
        const f = [...$$('button', box), list], i = f.indexOf(document.activeElement);
        e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      }
    };
    const close = () => {
      closed = true; io.disconnect(); document.removeEventListener('keydown', onKey);
      box.classList.add('hidden'); document.body.classList.remove('no-scroll');
      list.replaceChildren(); doc.destroy(); $('#btnPreview').focus();
    };
    document.addEventListener('keydown', onKey);
    $$('.pv-page', list).forEach(el => io.observe(el));
    $('#pvClose').onclick = close;
    $('#pvDownload').onclick = () => { close(); savePdf(r); };
  });
  async function downloadZip() {
    const errs = renderValidation();
    if (errs.length) { const r = await ask({ title: 'Ada jam foto yang bentrok', text: 'Tetap download foto dengan jam seperti sekarang?', buttons: [{ label: 'Batal', value: null }, { label: 'Tetap download', value: 'go', kind: 'primary' }] }); if (!r) return; }
    let k = 0; const total = countPhotos();
    if (!total) return toast('Belum ada foto di kategori mana pun.', { error: true });
    await runTask('Gagal membuat ZIP', async (prog) => {
      const files = [];
      for (let di = 0; di < S.days.length; di++) {
        const d = S.days[di];
        for (let ci = 0; ci < d.cats.length; ci++) {
          const c = d.cats[ci];
          for (let pi = 0; pi < c.photos.length; pi++) {
            const p = c.photos[pi];
            prog(`Memberi watermark foto ${++k} dari ${total}…`, 0.95 * k / total);
            const r = await renderWatermarked(p, d.date, MAX_PX, 0.92);
            const safeName = c.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_');
            files.push({ name: `Hari${di + 1}_${d.date}/${pad(ci + 1)}_${safeName}/${pad(pi + 1)}_${(p.time || '').replace(':', '')}.jpg`, data: r.bytes });
          }
        }
      }
      const zip = MiniZip.makeZip(files), name = 'foto-evidence-watermark.zip';
      download(zip, name);
      return () => showResult({ icon: 'photo', title: 'Foto selesai dikemas', name, meta: `${files.length} foto, ${(zip.size / 1048576).toFixed(1)} MB`,
        tip: 'File ada di folder unduhan. Foto sudah ber-watermark dan tersusun per hari dan kategori.' });
    });
  }
  // ---------- WORD (.docx) GENERATION ----------
  // Tata letak sama dengan PDF (satuan point), A4 dengan margin yang sama.
  const loadScript = (src) => new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Gagal memuat ' + src));
    document.head.appendChild(s);
  });
  let pdfjsReady = null;
  function ensurePdfJs() {
    // worker dimuat sebagai <script> biasa → pdf.js berjalan di main thread (aman juga saat dibuka via file://)
    if (!pdfjsReady) pdfjsReady = loadScript('lib/pdf.worker.min.js').then(() => loadScript('lib/pdf.min.js'))
      .then(() => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js'; });
    return pdfjsReady;
  }
  // File lampiran (PDF / gambar) → daftar gambar JPEG per halaman
  async function fileToImages(f, prog) {
    if (f.type !== 'application/pdf') {
      const r = await resizeToJpeg(f.blob, 2200, 0.88);
      return [{ bytes: new Uint8Array(await r.blob.arrayBuffer()), w: r.w, h: r.h }];
    }
    await ensurePdfJs();
    const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(await f.blob.arrayBuffer()), isEvalSupported: false }).promise;
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      prog && prog(`Mengubah ${f.name} halaman ${i}/${pdf.numPages}…`);
      const page = await pdf.getPage(i);
      const vp = page.getViewport({ scale: 2 });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: x, viewport: vp }).promise;
      pages.push({ bytes: new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', 0.85)).arrayBuffer()), w: c.width, h: c.height });
      page.cleanup();
    }
    await pdf.destroy();
    return pages;
  }

  function DocxWriter() {
    const xe = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const EMU = 12700; // per point
    const media = []; const body = [];
    let started = false;
    const self = {
      xe, body, media,
      // run teks
      run(text, o = {}) {
        const rp = (o.bold ? '<w:b/>' : '') + (o.color ? `<w:color w:val="${o.color}"/>` : '') + (o.size ? `<w:sz w:val="${Math.round(o.size * 2)}"/><w:szCs w:val="${Math.round(o.size * 2)}"/>` : '');
        return `<w:r>${rp ? `<w:rPr>${rp}</w:rPr>` : ''}<w:t xml:space="preserve">${xe(text)}</w:t></w:r>`;
      },
      para(runs, o = {}) {
        const pp = (o.pageBreak && started ? '<w:pageBreakBefore/>' : '') + (o.keepNext ? '<w:keepNext/>' : '') + (o.keepLines ? '<w:keepLines/>' : '')
          + `<w:spacing w:before="${Math.round((o.before || 0) * 20)}" w:after="${Math.round((o.after || 0) * 20)}" w:line="240" w:lineRule="auto"/>`
          + (o.indent ? `<w:ind w:left="${o.indent * 20}" w:hanging="${o.indent * 20}"/>` : '')
          + (o.align ? `<w:jc w:val="${o.align}"/>` : '');
        body.push(`<w:p><w:pPr>${pp}</w:pPr>${Array.isArray(runs) ? runs.join('') : runs}</w:p>`);
        started = true;
      },
      // gambar inline, ukuran dalam point
      image(bytes, wPt, hPt) {
        const n = media.length + 1, rid = 'rIdImg' + n;
        media.push({ name: `media/image${n}.jpg`, rid, data: bytes });
        const cx = Math.round(wPt * EMU), cy = Math.round(hPt * EMU);
        return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Gambar ${n}"/>`
          + `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>`
          + `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
          + `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}.jpg"/><pic:cNvPicPr/></pic:nvPicPr>`
          + `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
          + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`
          + `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
      },
      // tabel: cols [{w (pt), align}], rows [{cells:[{text,bold,color,fill}], header, fill, bold}]
      table(cols, rows) {
        const grid = cols.map(c => `<w:gridCol w:w="${Math.round(c.w * 20)}"/>`).join('');
        const b = (s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="C2D1CC"/>`;
        let x = `<w:tbl><w:tblPr><w:tblW w:w="${Math.round(cols.reduce((a, c) => a + c.w, 0) * 20)}" w:type="dxa"/><w:jc w:val="center"/>`
          + `<w:tblBorders>${b('top')}${b('left')}${b('bottom')}${b('right')}${b('insideH')}${b('insideV')}</w:tblBorders>`
          + `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="70" w:type="dxa"/><w:bottom w:w="50" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${grid}</w:tblGrid>`;
        rows.forEach(r => {
          x += `<w:tr><w:trPr><w:cantSplit/>${r.header ? '<w:tblHeader/>' : ''}</w:trPr>`;
          r.cells.forEach((c, i) => {
            const fill = c.fill || r.fill;
            x += `<w:tc><w:tcPr><w:tcW w:w="${Math.round(cols[i].w * 20)}" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}<w:vAlign w:val="center"/></w:tcPr>`
              + `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:jc w:val="${cols[i].align || 'left'}"/></w:pPr>`
              + self.run(c.text, { bold: c.bold || r.bold, color: c.color || r.color, size: 8.5 }) + `</w:p></w:tc>`;
          });
          x += '</w:tr>';
        });
        body.push(x + '</w:tbl>');
        started = true;
      },
      build(title) {
        const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
        const sect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1120" w:bottom="960" w:left="1120" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>';
        const enc = new TextEncoder();
        const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body.join('')}${sect}</w:body></w:document>`;
        const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
          + `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="id-ID"/></w:rPr></w:rPrDefault>`
          + `<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
          + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`;
        const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
          + `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
          + media.map(m => `<Relationship Id="${m.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${m.name}"/>`).join('')
          + `</Relationships>`;
        const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
          + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/>`
          + `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`
          + `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`
          + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
        const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
          + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>`
          + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
        const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xe(title)}</dc:title><dc:creator>Evidence Builder</dc:creator></cp:coreProperties>`;
        return MiniZip.makeZip([
          { name: '[Content_Types].xml', data: enc.encode(ct) },
          { name: '_rels/.rels', data: enc.encode(rootRels) },
          { name: 'docProps/core.xml', data: enc.encode(core) },
          { name: 'word/document.xml', data: enc.encode(doc) },
          { name: 'word/styles.xml', data: enc.encode(styles) },
          { name: 'word/_rels/document.xml.rels', data: enc.encode(rels) },
          ...media.map(m => ({ name: 'word/' + m.name, data: m.data })),
        ]);
      },
    };
    return self;
  }

  const CW_PT = A4[0] - 112, CH_PT = A4[1] - 54 - 48 - 16; // area isi halaman (pt)

  async function docxAttachments(dx, list, prog) {
    for (const f of list) {
      for (const pg of await fileToImages(f, prog)) {
        const k = Math.min(CW_PT / pg.w, CH_PT / pg.h);
        dx.para(dx.image(pg.bytes, pg.w * k, pg.h * k), { align: 'center', pageBreak: true });
      }
    }
  }
  function docxBudgetSummary(dx) {
    const st = budgetStats();
    dx.para(dx.run('Ringkasan Plan Budget vs Evidence', { bold: true, size: 14 }), { align: 'center', pageBreak: true, after: 4 });
    if (S.meta.title) dx.para(dx.run(S.meta.title, { size: 9.5 }), { align: 'center' });
    const range = S.days.length > 1 ? `${fmtDate(S.days[0].date)} s.d. ${fmtDate(S.days[S.days.length - 1].date)}` : fmtDate(S.days[0] && S.days[0].date);
    dx.para(dx.run(range + (S.meta.lokasi ? ' · ' + S.meta.lokasi.split(',')[0] : ''), { size: 9 }), { align: 'center', after: 14 });
    const cols = [{ w: 22, align: 'center' }, { w: 118 }, { w: 72 }, { w: 50, align: 'right' }, { w: 64, align: 'right' }, { w: 70, align: 'right' }, { w: 30, align: 'center' }, { w: 57, align: 'center' }];
    const rows = [{ header: true, bold: true, fill: '115E56', color: 'FFFFFF', cells: ['No', 'Uraian', 'Kategori Evidence', 'Volume', 'Harga Satuan (Rp)', 'Jumlah (Rp)', 'Foto', 'Status'].map(text => ({ text })) }];
    st.items.forEach((it, i) => {
      const e = evidenceFor(it.cat);
      const status = !it.cat ? 'Tanpa foto' : e.count ? `Ada (H${e.days.join(',')})` : 'Belum ada';
      rows.push({
        fill: i % 2 ? 'F6FAF9' : null, cells: [
          { text: i + 1 }, { text: it.item }, { text: it.cat || '-' }, { text: `${(+it.qty || 0).toLocaleString('id-ID')} ${it.unit || ''}`.trim() },
          { text: rupiah(it.price) }, { text: rupiah(itemTotal(it)) }, { text: it.cat ? e.count : '-' },
          { text: status, bold: true, color: !it.cat ? null : e.count ? '15803D' : 'B91C1C', fill: !it.cat ? null : e.count ? 'DCFCE7' : 'FEE2E2' },
        ],
      });
    });
    rows.push({ bold: true, fill: 'E6F2EF', cells: [{ text: '' }, { text: 'TOTAL' }, { text: '' }, { text: '' }, { text: '' }, { text: rupiah(st.total) }, { text: st.items.reduce((a, it) => a + (it.cat ? evidenceFor(it.cat).count : 0), 0) }, { text: '' }] });
    dx.table(cols, rows);
    dx.para(dx.run('Catatan:', { bold: true, size: 8.5 }), { before: 12, after: 2 });
    [`Jumlah item: ${st.items.length}. Item terkait kategori foto: ${st.linked.length}. Item tanpa evidence foto: ${st.missing.length}.`,
      'Kolom Foto = jumlah foto evidence pada kategori terkait di seluruh hari; H1, H2, ... = hari kegiatan yang memiliki foto.',
      'Setiap foto diberi watermark tanggal & jam pengambilan; jam tidak ada yang sama pada tanggal yang sama.']
      .forEach(n => dx.para(dx.run('• ' + n, { size: 8.5 }), { after: 1 }));
    if (st.missing.length) dx.para(dx.run('• Belum ada foto untuk: ' + st.missing.map(m => m.item).join('; ') + '.', { size: 8.5, bold: true, color: 'B91C1C' }));
  }
  async function docxEvidence(dx, prog) {
    const GAP = 8, q = +S.quality;
    dx.para(dx.run(S.meta.title || 'Evidence Kegiatan', { bold: true, size: 15 }), { align: 'center', pageBreak: true, after: 4 });
    if (S.meta.lokasi) dx.para(dx.run(S.meta.lokasi, { size: 9.5 }), { align: 'center' });
    const total = countPhotos(); let done = 0, firstDay = true;
    for (let di = 0; di < S.days.length; di++) {
      const day = S.days[di], cats = day.cats.filter(c => c.photos.length);
      if (!cats.length) continue;
      dx.para(dx.run(`${S.meta.dayPrefix || 'Day'} ${di + 1} – ${fmtDate(day.date)}`, { bold: true, size: 11.5 }),
        { align: 'center', pageBreak: !firstDay, before: firstDay ? 22 : 0, after: 10, keepNext: true });
      firstDay = false;
      for (let ci = 0; ci < cats.length; ci++) {
        const cat = cats[ci], n = cat.photos.length;
        const colSetting = cat.cols || S.defaultCols;
        const cols = colSetting === 'auto' || !colSetting ? (n % 3 === 0 ? 3 : 2) : +colSetting;
        dx.para(dx.run(`${ci + 1}.   ${cat.name}`, { bold: true, size: 10.5 }), { keepNext: true, before: 4, after: 4 });
        for (let i = 0; i < n; i += cols) {
          const row = cat.photos.slice(i, i + cols);
          const asp = row.map(p => p.w / p.h), sumA = asp.reduce((a, b) => a + b, 0);
          const slots = Math.max(row.length, cols), effA = sumA / row.length * slots;
          const rowH = Math.min((CW_PT - 6 - GAP * (slots - 1)) / effA, CH_PT - 60);
          const runs = [];
          for (let k = 0; k < row.length; k++) {
            const r = await renderWatermarked(row[k], day.date, PDF_PX, q, rowH);
            if (k) runs.push(`<w:r><w:rPr><w:sz w:val="${GAP * 2}"/></w:rPr><w:t xml:space="preserve">  </w:t></w:r>`);
            runs.push(dx.image(r.bytes, rowH * r.w / r.h, rowH));
            prog(`Memasang foto ${++done} dari ${total}…`, done / total);
          }
          dx.para(runs, { align: 'center', after: 8, keepLines: true });
        }
      }
    }
  }
  async function checkBeforeGenerate() {
    const errs = renderValidation();
    if (errs.length) {
      const r = await ask({ title: 'Ada jam foto yang bentrok', text: `${errs.length} masalah jam foto harus diperbaiki dulu supaya tidak ada jam yang sama pada tanggal yang sama.`,
        buttons: [{ label: 'Lihat di langkah 4', value: 'see' }, { label: 'Perbaiki otomatis', value: 'fix', kind: 'primary' }] });
      if (r === 'fix') { fixConflicts(); if (validate().errors.length) { goStep(4); return false; } }
      else { goStep(4); return false; }
    }
    if (S.inbox.length) {
      const r = await ask({ title: 'Ada foto belum dikelompokkan', text: `${S.inbox.length} foto belum dimasukkan ke kategori dan tidak akan ikut ke dokumen.`,
        buttons: [{ label: 'Kelompokkan dulu', value: null }, { label: 'Lanjut tanpa foto itu', value: 'go', kind: 'primary' }] });
      if (!r) { goStep(4); return false; }
    }
    if (!countPhotos()) {
      const r = await ask({ title: 'Belum ada foto evidence', text: 'Dokumen akan dibuat tanpa foto. Lanjutkan?', buttons: [{ label: 'Batal', value: null }, { label: 'Tetap buat', value: 'go', kind: 'primary' }] });
      if (!r) return false;
    }
    return true;
  }
  const markGenerated = () => { S.generatedAt = new Date().toISOString(); save(); updateSteps(); };
  async function generateWord() {
    if (!(await checkBeforeGenerate())) return;
    await runTask('Gagal membuat Word', async (prog) => {
      const dx = DocxWriter();
      prog('Memproses Nota Dinas…', 0.03); await docxAttachments(dx, S.files.notaDinas, prog);
      if (S.includeBudget) { prog('Memproses Plan Budget…', 0.09); await docxAttachments(dx, S.files.budget, prog); }
      if (S.includeBudgetSummary && S.budgetItems.length) docxBudgetSummary(dx);
      await docxEvidence(dx, (t, f) => prog(t, 0.15 + 0.65 * f));
      prog('Memproses lampiran…', 0.82);
      await docxAttachments(dx, S.files.daftarHadir, prog);
      await docxAttachments(dx, S.files.lampiran, prog);
      prog('Menyimpan Word…', 0.95);
      const blob = dx.build(S.meta.title || 'Evidence');
      const name = (S.meta.title || 'Evidence').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.docx';
      download(new Blob([blob], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), name);
      markGenerated();
      return () => showResult({ icon: 'doc', title: 'Word selesai dibuat', name, meta: `${dx.media.length} gambar, ${(blob.size / 1048576).toFixed(1)} MB`,
        tip: 'File ada di folder unduhan dan masih bisa disunting di Word. Simpan juga file proyeknya kalau mungkin perlu revisi.', project: true });
    });
  }

  // ---------- FILE PROYEK (.evidence) ----------
  // ZIP berisi project.json + semua foto/dokumen; bisa dibuka di komputer/browser lain.
  async function saveProject() {
    const files = [], enc = new TextEncoder();
    let n = 0;
    async function pack(v) {
      if (v instanceof Blob) {
        const path = `files/${++n}`;
        files.push({ name: path, data: new Uint8Array(await v.arrayBuffer()) });
        return { __blob: path, type: v.type };
      }
      if (Array.isArray(v)) { const a = []; for (const x of v) a.push(await pack(x)); return a; }
      if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = await pack(v[k]); return o; }
      return v;
    }
    setStatus('Menyiapkan file proyek…');
    try {
      const json = await pack(S);
      const zip = MiniZip.makeZip([{ name: 'project.json', data: enc.encode(JSON.stringify({ app: 'evidence-builder', version: 1, savedAt: new Date().toISOString(), state: json })) }, ...files]);
      const name = (S.meta.title || 'proyek-evidence').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.evidence';
      download(zip, name);
      toast(`File proyek disimpan: ${name} (${(zip.size / 1048576).toFixed(1)} MB)`);
      return true;
    } catch (e) { console.error(e); toast('Gagal menyimpan file proyek: ' + e.message, { error: true }); return false; }
    finally { setStatus(...lastSave); }
  }
  const hasWork = () => !!(S.meta.title || countPhotos() || S.inbox.length || S.budgetItems.length || Object.values(S.files).some(a => a.length));
  async function openProject(file) {
    try {
      const entries = await MiniZip.readZip(await file.arrayBuffer());
      const meta = JSON.parse(new TextDecoder().decode(entries.get('project.json') || new Uint8Array()));
      if (meta.app !== 'evidence-builder') throw new Error('Bukan file proyek Evidence Builder');
      if (hasWork()) {
        const r = await ask({ title: 'Buka file proyek?', text: `Pekerjaan yang sedang terbuka akan diganti dengan isi "${file.name}".`,
          buttons: [{ label: 'Batal', value: null }, { label: 'Simpan pekerjaan sekarang dulu', value: 'save' }, { label: 'Ganti', value: 'ok', kind: 'primary' }] });
        if (!r) return;
        if (r === 'save' && !(await saveProject())) return;
      }
      const unpack = (v) => {
        if (Array.isArray(v)) return v.map(unpack);
        if (v && typeof v === 'object') {
          if (v.__blob) { const d = entries.get(v.__blob); if (!d) throw new Error('File hilang di dalam proyek: ' + v.__blob); return new Blob([d], { type: v.type }); }
          const o = {}; for (const k of Object.keys(v)) o[k] = unpack(v[k]); return o;
        }
        return v;
      };
      urlCache.forEach(u => URL.revokeObjectURL(u)); urlCache.clear(); selected.clear();
      S = Object.assign(freshState(), unpack(meta.state));
      refreshAll(); goStep(1); save();
      toast(`Proyek "${S.meta.title || file.name}" dibuka.`);
    } catch (e) { console.error(e); toast('Gagal membuka file proyek: ' + e.message, { error: true }); }
  }
  async function resetAll() {
    if (hasWork()) {
      const r = await ask({ title: 'Mulai dokumen baru?', text: 'Semua data yang sedang dikerjakan (info, file, foto, budget) akan dihapus dari browser ini. Simpan file proyek dulu supaya bisa dibuka lagi nanti.',
        buttons: [{ label: 'Batal', value: null }, { label: 'Simpan file proyek dulu', value: 'save', kind: 'primary' }, { label: 'Hapus & mulai baru', value: 'reset', kind: 'danger' }] });
      if (!r) return;
      if (r === 'save') { await saveProject(); return; }
    }
    await idb('readwrite', s => s.delete('state')); urlCache.forEach(u => URL.revokeObjectURL(u)); urlCache.clear(); selected.clear();
    S = freshState(); refreshAll(); goStep(1); save();
    toast('Dokumen baru dimulai.');
  }
  function refreshAll() {
    syncDays(); bindMeta(); Object.keys(S.files).forEach(renderFileList); renderDays(); renderBudget();
  }

  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // ---------- INIT ----------
  async function init() {
    try { S = await idb('readonly', s => s.get('state')); } catch (e) { console.error(e); }
    if (S) setStatus(...SAVED); else S = freshState();
    S = Object.assign(freshState(), S);
    syncDays();
    bindMeta(); wireMeta(); wireFileDrops(); wireTray(); wireLightbox();
    Object.keys(S.files).forEach(renderFileList);
    renderDays();
    $$('#steps button').forEach(b => b.onclick = () => goStep(+b.dataset.step));
    $$('[data-next]').forEach(b => b.onclick = () => goStep(+b.dataset.next));
    $('#btnAutoAll').onclick = async () => {
      const r = await ask({ title: 'Isi ulang semua jam?', text: 'Jam watermark SEMUA foto akan diisi ulang otomatis. Jam yang sudah Anda ubah manual akan hilang.', buttons: [{ label: 'Batal', value: null }, { label: 'Isi ulang', value: 'go', kind: 'primary' }] });
      if (r) { autoAll(); renderDays(); save(); toast('Semua jam diisi ulang.'); }
    };
    $('#btnSaveProject').onclick = saveProject;
    $('#openProject').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openProject(f); };
    $('#btnAddBudget').onclick = () => { S.budgetItems.push(newItem()); renderBudget(); save(); const ins = $$('#budgetRows [data-f=item]'); ins[ins.length - 1].focus(); };
    $('#btnPasteBudget').onclick = pasteBudget;
    $('#includeBudgetSummary').onchange = e => { S.includeBudgetSummary = e.target.checked; save(); };
    renderBudget();
    $('#btnGenerate').onclick = generate;
    $('#btnPreview').onclick = preview;
    $('#btnWord').onclick = generateWord;
    $('#btnZip').onclick = downloadZip;
    $('#btnReset').onclick = resetAll;
    $('#btnHome').onclick = () => goStep(0);
    $('#btnStart').onclick = () => goStep(1);
    $('#btnHomeOpen').onclick = () => $('#openProject').click();
    goStep(hasWork() ? 1 : 0);
    if (typeof PDFLib === 'undefined') alert('Library PDF (lib/pdf-lib.min.js) tidak ditemukan.');
  }
  init();
})();
