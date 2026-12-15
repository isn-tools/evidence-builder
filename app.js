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
  function save() {
    clearTimeout(saveTimer);
    $('#saveStatus').textContent = 'Menyimpan…';
    saveTimer = setTimeout(async () => {
      try { await idb('readwrite', s => s.put(S, 'state')); $('#saveStatus').textContent = 'Tersimpan otomatis'; }
      catch (e) { console.error(e); $('#saveStatus').textContent = 'Gagal menyimpan (penyimpanan browser penuh?)'; }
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
  async function renderWatermarked(photo, dateIso, maxPx, q) {
    const bmp = await loadBitmap(photo.blob);
    const k = Math.min(1, maxPx / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.drawImage(bmp, 0, 0, w, h);
    const fs = Math.max(14, Math.round(Math.min(w, h) * 0.045));
    x.font = `600 ${fs}px Calibri, "Segoe UI", Arial, sans-serif`;
    x.textAlign = 'right'; x.textBaseline = 'alphabetic';
    const text = wmText(dateIso, photo.time);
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
    $('#validation').innerHTML = errors.length
      ? errors.slice(0, 8).map(e => `<div class="msg err">⚠ ${e}</div>`).join('') + (errors.length > 8 ? `<div class="msg err">… dan ${errors.length - 8} masalah lain.</div>` : '')
      : (total ? `<div class="msg ok">✓ ${total} foto, semua jam unik per tanggal.</div>` : '');
    $$('.photo').forEach(el => el.classList.toggle('dup', dupIds.has(el.dataset.id)));
    return errors;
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
    ul.innerHTML = '';
    arr.forEach((f, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="tag${f.type === 'application/pdf' ? '' : ' img'}">${f.type === 'application/pdf' ? 'PDF' : 'Gambar'}</span><span class="name"></span>
        <button class="ghost small" data-a="view">Lihat</button><button class="ghost small" data-a="up">↑</button>
        <button class="ghost small" data-a="down">↓</button><button class="danger small" data-a="del">Hapus</button>`;
      $('.name', li).textContent = f.name;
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
          if (f.type !== 'application/pdf' && !f.type.startsWith('image/')) return alert(`${f.name}: hanya PDF atau gambar.`);
          S.files[key].push({ id: uid(), name: f.name, type: f.type, blob: f });
        });
        renderFileList(key); save();
      });
    });
  }

  // ---------- RENDER: STEP 4 (DAYS / CATEGORIES / PHOTOS) ----------
  function renderDays() {
    const root = $('#days'); root.innerHTML = '';
    S.days.forEach((day, di) => {
      const el = $('#tplDay').content.firstElementChild.cloneNode(true);
      $('.day-title', el).textContent = `${S.meta.dayPrefix || 'Day'} ${di + 1} – ${fmtDate(day.date)}`;
      const dInput = $('.day-date', el); dInput.value = day.date;
      dInput.onchange = () => {
        day.date = dInput.value || day.date; day.customDate = true;
        $('.day-title', el).textContent = `${S.meta.dayPrefix || 'Day'} ${di + 1} – ${fmtDate(day.date)}`;
        $$('.wm', el).forEach(w => { const p = findPhoto(w.dataset.id); if (p) w.textContent = wmText(day.date, p.time); });
        renderValidation(); save();
      };
      const cats = $('.cats', el);
      day.cats.forEach((cat, ci) => cats.appendChild(renderCat(day, cat, ci)));
      $('.btn-add-cat', el).onclick = () => {
        const name = $('.new-cat', el).value.trim(); if (!name) return;
        day.cats.push(newCat(name, '09:00', '17:00')); renderDays(); save();
      };
      root.appendChild(el);
    });
    renderValidation();
  }
  function findPhoto(id) {
    for (const d of S.days) for (const c of d.cats) for (const p of c.photos) if (p.id === id) return p;
    return null;
  }
  const PALETTE = ['#2563eb', '#f59e0b', '#16a34a', '#db2777', '#7c3aed', '#0891b2', '#ea580c', '#65a30d', '#e11d48', '#0d9488'];
  function catColor(name) {
    const i = DEFAULT_CATS.findIndex(c => norm(c[0]) === norm(name));
    if (i >= 0) return PALETTE[i];
    let h = 0; for (const ch of norm(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }
  function renderCat(day, cat, ci) {
    const el = $('#tplCat').content.firstElementChild.cloneNode(true);
    el.style.setProperty('--c', catColor(cat.name));
    $('.cat-no', el).textContent = ci + 1;
    const cnt = document.createElement('span'); cnt.className = 'cat-count';
    cnt.textContent = cat.photos.length ? `${cat.photos.length} foto` : 'belum ada foto';
    $('.cat-head', el).insertBefore(cnt, $('.btn-up', el));
    const name = $('.cat-name', el); name.value = cat.name;
    name.oninput = () => { cat.name = name.value; el.style.setProperty('--c', catColor(cat.name)); save(); };
    const st = $('.cat-start', el), en = $('.cat-end', el), cols = $('.cat-cols', el);
    st.value = cat.start; en.value = cat.end; cols.value = cat.cols || '';
    st.onchange = () => { cat.start = st.value; save(); };
    en.onchange = () => { cat.end = en.value; save(); };
    cols.onchange = () => { cat.cols = cols.value; save(); };
    const move = (dir) => { const i = day.cats.indexOf(cat), j = i + dir; if (j < 0 || j >= day.cats.length) return; [day.cats[i], day.cats[j]] = [day.cats[j], day.cats[i]]; renderDays(); save(); };
    $('.btn-up', el).onclick = () => move(-1);
    $('.btn-down', el).onclick = () => move(1);
    $('.btn-auto', el).onclick = () => { cat.photos.forEach(p => p.time = ''); assignTimes(day, cat, cat.photos); renderDays(); save(); };
    $('.btn-del-cat', el).onclick = () => {
      if (cat.photos.length && !confirm(`Hapus kategori "${cat.name}" beserta ${cat.photos.length} foto?`)) return;
      day.cats.splice(day.cats.indexOf(cat), 1); renderDays(); save();
    };
    const grid = $('.photos', el);
    cat.photos.forEach((p, pi) => grid.appendChild(renderPhoto(day, cat, p, pi)));
    wireDrop($('[data-photos]', el), (fs) => addPhotos(day, cat, fs, el));
    return el;
  }
  function renderPhoto(day, cat, p, pi) {
    const el = document.createElement('div'); el.className = 'photo'; el.dataset.id = p.id;
    el.innerHTML = `<div class="thumb"><img loading="lazy"><span class="wm" data-id="${p.id}"></span></div>
      <div class="bar"><input type="time"><button class="ghost" data-a="l" title="Geser kiri">◀</button><button class="ghost" data-a="r" title="Geser kanan">▶</button><button class="danger" data-a="x" title="Hapus">✕</button></div>
      ${p.exif ? `<div class="exif">EXIF: ${fmtDate(p.exif.date)} ${p.exif.time}</div>` : ''}`;
    $('img', el).src = blobUrl(p);
    $('img', el).title = p.name;
    const wm = $('.wm', el); wm.textContent = wmText(day.date, p.time);
    const t = $('input', el); t.value = p.time;
    t.onchange = () => { p.time = t.value; wm.textContent = wmText(day.date, p.time); renderValidation(); save(); };
    $('.bar', el).onclick = (ev) => {
      const a = ev.target.dataset.a; if (!a) return;
      const arr = cat.photos, i = arr.indexOf(p);
      if (a === 'x') arr.splice(i, 1);
      if (a === 'l' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
      if (a === 'r' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
      renderDays(); save();
    };
    return el;
  }
  async function addPhotos(day, cat, files, catEl) {
    const imgs = files.filter(f => f.type.startsWith('image/'));
    const label = $('[data-photos] span', catEl); const orig = label.textContent;
    const added = [];
    for (let i = 0; i < imgs.length; i++) {
      label.textContent = `Memproses ${i + 1}/${imgs.length}…`;
      try {
        const exif = await readExif(imgs[i]);
        const r = await resizeToJpeg(imgs[i], MAX_PX, 0.9);
        const p = { id: uid(), name: imgs[i].name, blob: r.blob, w: r.w, h: r.h, time: '', exif };
        cat.photos.push(p); added.push(p);
      } catch (e) { console.error(e); alert(`Gagal membaca ${imgs[i].name}`); }
    }
    label.textContent = orig;
    // urutkan foto baru berdasar jam EXIF jika ada
    assignTimes(day, cat, added);
    renderDays(); save();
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
    alert(`${added} item ditambahkan.`);
  }

  // ---------- STEP NAV & SUMMARY ----------
  function goStep(n) {
    $$('[data-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== String(n)));
    $$('#steps button').forEach(b => b.classList.toggle('active', b.dataset.step === String(n)));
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
            const r = await renderWatermarked(p, day.date, PDF_PX, q);
            const img = await out.embedJpg(r.bytes);
            const w = rowH * r.w / r.h;
            page.drawImage(img, { x, y: y - rowH, width: w, height: rowH });
            x += w + GAP;
            progress(`Memasang foto ${++done}/${total}…`);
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
    const black = rgb(0, 0, 0), white = rgb(1, 1, 1), grid = rgb(0.8, 0.8, 0.86);
    const head = rgb(0.17, 0.2, 0.36), zebra = rgb(0.97, 0.97, 0.98), totalFill = rgb(0.92, 0.93, 0.96);
    const red = rgb(0.73, 0.11, 0.11), green = rgb(0.08, 0.5, 0.24);
    const redBg = rgb(1, 0.89, 0.89), greenBg = rgb(0.86, 0.99, 0.91), greyBg = rgb(0.93, 0.94, 0.96);
    const accent = rgb(0.17, 0.2, 0.36);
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

  async function generate() {
    if (!checkBeforeGenerate()) return;
    const btn = $('#btnGenerate'); btn.disabled = true;
    const prog = (t) => { $('#progress').textContent = t; };
    try {
      const out = await PDFLib.PDFDocument.create();
      out.setTitle(S.meta.title || 'Evidence'); out.setCreator('Evidence Builder');
      prog('Menggabungkan Nota Dinas…'); await appendFiles(out, S.files.notaDinas);
      if (S.includeBudget) { prog('Menggabungkan Plan Budget…'); await appendFiles(out, S.files.budget); }
      if (S.includeBudgetSummary && S.budgetItems.length) { prog('Membuat ringkasan budget…'); await buildBudgetSummary(out); }
      await buildEvidence(out, prog);
      prog('Menggabungkan lampiran…');
      await appendFiles(out, S.files.daftarHadir);
      await appendFiles(out, S.files.lampiran);
      prog('Menyimpan PDF…');
      const bytes = await out.save();
      const name = (S.meta.title || 'Evidence').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.pdf';
      download(new Blob([bytes], { type: 'application/pdf' }), name);
      prog(`Selesai: ${name} (${(bytes.length / 1048576).toFixed(1)} MB, ${out.getPageCount()} halaman)`);
    } catch (e) {
      console.error(e); prog(''); alert('Gagal membuat PDF: ' + e.message);
    } finally { btn.disabled = false; }
  }
  async function downloadZip() {
    const errs = renderValidation();
    if (errs.length && !confirm('Ada jam yang bentrok/kosong. Tetap download?')) return;
    const files = [];
    let k = 0; const total = countPhotos();
    for (let di = 0; di < S.days.length; di++) {
      const d = S.days[di];
      for (let ci = 0; ci < d.cats.length; ci++) {
        const c = d.cats[ci];
        for (let pi = 0; pi < c.photos.length; pi++) {
          const p = c.photos[pi];
          $('#progress').textContent = `Watermark ${++k}/${total}…`;
          const r = await renderWatermarked(p, d.date, MAX_PX, 0.92);
          const safeName = c.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_');
          files.push({ name: `Hari${di + 1}_${d.date}/${pad(ci + 1)}_${safeName}/${pad(pi + 1)}_${(p.time || '').replace(':', '')}.jpg`, data: r.bytes });
        }
      }
    }
    if (!files.length) { $('#progress').textContent = ''; return alert('Belum ada foto.'); }
    download(MiniZip.makeZip(files), 'foto-evidence-watermark.zip');
    $('#progress').textContent = `ZIP berisi ${files.length} foto siap.`;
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
        const b = (s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFC3D0"/>`;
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
    const rows = [{ header: true, bold: true, fill: '2C335C', color: 'FFFFFF', cells: ['No', 'Uraian', 'Kategori Evidence', 'Volume', 'Harga Satuan (Rp)', 'Jumlah (Rp)', 'Foto', 'Status'].map(text => ({ text })) }];
    st.items.forEach((it, i) => {
      const e = evidenceFor(it.cat);
      const status = !it.cat ? 'Tanpa foto' : e.count ? `Ada (H${e.days.join(',')})` : 'Belum ada';
      rows.push({
        fill: i % 2 ? 'F7F7FA' : null, cells: [
          { text: i + 1 }, { text: it.item }, { text: it.cat || '-' }, { text: `${(+it.qty || 0).toLocaleString('id-ID')} ${it.unit || ''}`.trim() },
          { text: rupiah(it.price) }, { text: rupiah(itemTotal(it)) }, { text: it.cat ? e.count : '-' },
          { text: status, bold: true, color: !it.cat ? null : e.count ? '15803D' : 'B91C1C', fill: !it.cat ? null : e.count ? 'DCFCE7' : 'FEE2E2' },
        ],
      });
    });
    rows.push({ bold: true, fill: 'EBEDF5', cells: [{ text: '' }, { text: 'TOTAL' }, { text: '' }, { text: '' }, { text: '' }, { text: rupiah(st.total) }, { text: st.items.reduce((a, it) => a + (it.cat ? evidenceFor(it.cat).count : 0), 0) }, { text: '' }] });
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
            const r = await renderWatermarked(row[k], day.date, PDF_PX, q);
            if (k) runs.push(`<w:r><w:rPr><w:sz w:val="${GAP * 2}"/></w:rPr><w:t xml:space="preserve">  </w:t></w:r>`);
            runs.push(dx.image(r.bytes, rowH * r.w / r.h, rowH));
            prog(`Memasang foto ${++done}/${total}…`);
          }
          dx.para(runs, { align: 'center', after: 8, keepLines: true });
        }
      }
    }
  }
  function checkBeforeGenerate() {
    const errs = renderValidation();
    if (errs.length) { alert('Masih ada jam foto yang bentrok/kosong. Perbaiki dulu di langkah 4.\n\n' + errs.slice(0, 5).join('\n')); goStep(4); return false; }
    if (!countPhotos() && !confirm('Belum ada foto evidence. Tetap generate?')) return false;
    return true;
  }
  async function generateWord() {
    if (!checkBeforeGenerate()) return;
    const btn = $('#btnWord'); btn.disabled = true;
    const prog = (t) => { $('#progress').textContent = t; };
    try {
      const dx = DocxWriter();
      prog('Memproses Nota Dinas…'); await docxAttachments(dx, S.files.notaDinas, prog);
      if (S.includeBudget) { prog('Memproses Plan Budget…'); await docxAttachments(dx, S.files.budget, prog); }
      if (S.includeBudgetSummary && S.budgetItems.length) docxBudgetSummary(dx);
      await docxEvidence(dx, prog);
      prog('Memproses lampiran…');
      await docxAttachments(dx, S.files.daftarHadir, prog);
      await docxAttachments(dx, S.files.lampiran, prog);
      prog('Menyimpan Word…');
      const blob = dx.build(S.meta.title || 'Evidence');
      const name = (S.meta.title || 'Evidence').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.docx';
      download(new Blob([blob], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), name);
      prog(`Selesai: ${name} (${(blob.size / 1048576).toFixed(1)} MB, ${dx.media.length} gambar)`);
    } catch (e) {
      console.error(e); prog(''); alert('Gagal membuat Word: ' + e.message);
    } finally { btn.disabled = false; }
  }

  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // ---------- INIT ----------
  async function init() {
    try { S = await idb('readonly', s => s.get('state')); } catch (e) { console.error(e); }
    if (!S) S = freshState();
    S = Object.assign(freshState(), S);
    syncDays();
    bindMeta(); wireMeta(); wireFileDrops();
    Object.keys(S.files).forEach(renderFileList);
    renderDays();
    $$('#steps button').forEach(b => b.onclick = () => goStep(+b.dataset.step));
    $$('[data-next]').forEach(b => b.onclick = () => goStep(+b.dataset.next));
    $('#btnAutoAll').onclick = () => { if (confirm('Atur ulang jam SEMUA foto?')) { autoAll(); renderDays(); save(); } };
    $('#btnAddBudget').onclick = () => { S.budgetItems.push(newItem()); renderBudget(); save(); const ins = $$('#budgetRows [data-f=item]'); ins[ins.length - 1].focus(); };
    $('#btnPasteBudget').onclick = pasteBudget;
    $('#includeBudgetSummary').onchange = e => { S.includeBudgetSummary = e.target.checked; save(); };
    renderBudget();
    $('#btnGenerate').onclick = generate;
    $('#btnWord').onclick = generateWord;
    $('#btnZip').onclick = downloadZip;
    $('#btnReset').onclick = async () => {
      if (!confirm('Hapus semua data (info, file, foto) dan mulai dari awal?')) return;
      await idb('readwrite', s => s.delete('state')); urlCache.forEach(u => URL.revokeObjectURL(u)); urlCache.clear();
      S = freshState(); syncDays(); bindMeta(); Object.keys(S.files).forEach(renderFileList); renderDays(); renderBudget(); goStep(1); save();
    };
    if (typeof PDFLib === 'undefined') alert('Library PDF (lib/pdf-lib.min.js) tidak ditemukan.');
  }
  init();
})();
