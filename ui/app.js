// Crazy Upload UI (tanpa framework).
const $ = (id) => document.getElementById(id);
const isWeb = !window.klipku;
const K = window.klipku || {
  backendInfo: async () => {
    const res = await fetch('/web-info');
    if (!res.ok) throw new Error('Mesin web gagal dihubungi.');
    return res.json();
  },
  openExternal: (url) => window.open(url, '_blank', 'noopener,noreferrer'),
  pickVideo: () => pickBrowserFile('.mp4,.mov,.mkv,.webm,.m4v,.avi'),
  pickImage: () => pickBrowserFile('.png,.jpg,.jpeg,.webp'),
  pickFonts: () => pickBrowserFiles('.ttf,.otf'),
  pathForFile: (file) => file,
};

// Konfigurasi Kreator untuk layar awal & tombol "Dukung Kreator".
const CREATOR = {
  youtubeHandle: '@klipku.studio',
  youtubeUrl: 'https://www.youtube.com/channel/UC_OhI-HCZ65iOma2utL3B7A?sub_confirmation=1',
  saweriaUrl: 'https://saweria.co/rayacill',
};

let B = null; // { url, token }
let APP_VERSION = '';
let filePath = null;
let submitting = false;
let current = null; // id sesi yang sedang dibuka
let es = null; // EventSource progres
let settingsCache = null;
let ready = { ok: false, missing: [] };

const FORMAT_LABEL = { face916: 'Face 9:16', gaming916: 'Gaming', blurbg916: 'Blur BG', template916: 'Template Frame', square: 'Square', landscape: 'Landscape', original: 'Asli' };
const STAGES = ['fetch', 'transcribe', 'detect', 'render'];
const STAGE_LABEL = { queued: 'Menunggu antrian', fetch: 'Ambil video', transcribe: 'Transkrip', detect: 'Cari momen', render: 'Render', done: 'Selesai', error: 'Gagal', cancelled: 'Dibatalkan' };
// bobot tiap tahap terhadap total progres (render paling lama)
const WEIGHT = { fetch: 0.15, transcribe: 0.30, detect: 0.10, render: 0.45 };
const RUNNING = ['queued', 'fetch', 'transcribe', 'detect', 'render'];

// ---------- util ----------

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(B.url + path, {
    method,
    headers: { 'X-Klipku-Token': B.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${res.status}`);
  return data;
}
const media = (path) => `${B.url}${path}${path.includes('?') ? '&' : '?'}t=${B.token}`;

function pickBrowserFile(accept) {
  return pickBrowserFiles(accept).then((f) => f[0] || null);
}

function pickBrowserFiles(accept) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept, multiple: true });
    input.onchange = () => resolve(Array.from(input.files || []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

async function uploadFile(kind, file, options) {
  const headers = { 'X-Klipku-Token': B.token };
  if (options) headers['X-Klipku-Session'] = encodeURIComponent(JSON.stringify(options));
  const res = await fetch(`${B.url}/web-upload/${kind}?filename=${encodeURIComponent(file.name)}`, {
    method: 'POST', headers, body: file,
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.detail || `HTTP ${res.status}`);
  return result;
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), bad ? 7000 : 3500);
}

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k);
  return e;
}

// grup tombol pilih-satu (format, durasi, dsb.)
function choice(id, onChange) {
  const box = $(id);
  const set = (v) => box.querySelectorAll('button').forEach((x) => {
    const on = x.dataset.v === v;
    x.classList.toggle('on', on);
    if (x.getAttribute('role') === 'radio' || box.getAttribute('role') === 'radiogroup') x.setAttribute('aria-checked', String(on));
  });
  box.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b || !box.contains(b)) return;
    set(b.dataset.v);
    onChange && onChange(b.dataset.v);
  });
  return { get: () => (box.querySelector('button.on') || {}).dataset?.v, set };
}

function fmtDur(s) {
  if (!s && s !== 0) return '';
  s = Math.round(s);
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function fmtElapsed(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60);
  return m ? `${m} mnt ${sec % 60} dtk` : `${sec} dtk`;
}
function overallPct(stage, pct) {
  if (stage === 'done') return 100;
  const i = STAGES.indexOf(stage);
  if (i < 0) return 0;
  const before = STAGES.slice(0, i).reduce((a, s) => a + WEIGHT[s], 0);
  return Math.min(100, (before + WEIGHT[stage] * (pct || 0) / 100) * 100);
}

// ---------- navigasi ----------

function show(view) {
  if (view === 'edit' && !EDT.sid) { toast('Pilih proyek dari halaman Hasil video dulu.'); view = 'history'; }
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === `view-${view}`));
  const navKey = view === 'session' || view === 'editor' ? 'history' : view;
  document.querySelectorAll('.nav').forEach((n) => {
    const on = n.dataset.view === navKey;
    n.classList.toggle('on', on);
    if (on) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
  });
  if (view !== 'session' && view !== 'editor' && es) { es.close(); es = null; }
  if (view !== 'editor') { const v = $('ed-video'); if (v) v.pause(); }
  if (view !== 'edit') pauseAllEditVideos();
  const esub = $('nav-edit-sub');
  if (esub) esub.classList.toggle('hidden', view !== 'edit');
  if (view === 'history') {
    loadHistory();
    clearInterval(HIST_TIMER);
    HIST_TIMER = setInterval(loadHistorySoft, 10000);
  } else {
    clearInterval(HIST_TIMER); HIST_TIMER = null;
  }
  if (view === 'edit') { renderEditStrip(); edtControlsSync(); edtMaybeRestore(); }
  if (view === 'schedule') loadSchedule();
  if (view === 'settings') loadSettings();
  if (view === 'create') refreshRunNote();
  if (view === 'process') { loadProcess(); clearInterval(PROC_TIMER); PROC_TIMER = setInterval(loadProcess, 3000); }
  else {
    clearInterval(PROC_TIMER);
    clearTimeout(PROC_NEXT_TIMER); PROC_NEXT_TIMER = null; PROC_NEXT_AT = 0;
    const nx = $('proc-next'); if (nx) nx.classList.add('hidden');
  }
  document.querySelector('main').scrollTop = 0;
}
document.querySelectorAll('.nav').forEach((n) => n.addEventListener('click', () => show(n.dataset.view)));
// sub-menu section sidebar (Edit): lompat ke bagian yang bersangkutan
document.querySelectorAll('#nav-edit-sub [data-goto]').forEach((b) => {
  b.addEventListener('click', () => {
    const t = document.querySelector(b.dataset.goto);
    if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});

// ---------- Proses: monitor antrean render ----------

let PROC_TIMER = null;
let PROC_NEXT_AT = 0;
let PROC_NEXT_TIMER = null;

// Semua sesi selesai -> tampilkan tombol Berikutnya + hitung mundur 10 dtk ke Hasil video
function updateProcNext(allDone) {
  const box = $('proc-next');
  if (!box) return;
  clearTimeout(PROC_NEXT_TIMER);
  PROC_NEXT_TIMER = null;
  if (!allDone) { box.classList.add('hidden'); PROC_NEXT_AT = 0; return; }
  const auto = $('proc-next-auto');
  if (auto && !auto.checked) {
    // Skip otomatis: tombol tetap tampil, tidak ada hitung mundur/redirect.
    PROC_NEXT_AT = 0;
    box.classList.remove('hidden');
    const c = $('proc-next-count');
    if (c) c.textContent = '';
    return;
  }
  if (!PROC_NEXT_AT) PROC_NEXT_AT = Date.now() + 10000;
  box.classList.remove('hidden');
  const tick = () => {
    const left = Math.max(0, Math.ceil((PROC_NEXT_AT - Date.now()) / 1000));
    const c = $('proc-next-count');
    if (c) c.textContent = `Otomatis ke Hasil video dalam ${left} dtk`;
    if (left <= 0) { PROC_NEXT_AT = 0; show('history'); return; }
    PROC_NEXT_TIMER = setTimeout(tick, 500);
  };
  tick();
}
$('proc-next-btn')?.addEventListener('click', () => {
  PROC_NEXT_AT = 0;
  clearTimeout(PROC_NEXT_TIMER);
  show('history');
});
{
  const auto = $('proc-next-auto');
  if (auto) {
    auto.checked = localStorage.getItem('klipku_proc_auto') !== '0';
    auto.addEventListener('change', () => {
      localStorage.setItem('klipku_proc_auto', auto.checked ? '1' : '0');
      PROC_NEXT_AT = 0; // reset hitung mundur agar langsung berlaku
    });
  }
}
const PROC_STAGE_LABEL = {
  queued: 'Antre', fetch: 'Ambil video', transcribe: 'Transkrip', detect: 'Cari momen',
  render: 'Render', done: 'Selesai', error: 'Gagal', cancelled: 'Dibatalkan',
};

let PROC_SID = null; // sesi yang sedang dipantau di panel "Proses berjalan"

function syncProcProgress(d) {
  // Tampilkan sesi berjalan/terbaru di panel progress halaman Proses.
  const p = d.progress || {};
  PROC_SID = d.id;
  RUN.stage = p.stage || d.stage || 'queued';
  RUN.pct = p.pct || 0;
  RUN.detail = p.detail || '';
  RUN.start = RUN.start || (d.created_at ? new Date(d.created_at).getTime() / 1000 : null);
  if (RUNNING.includes(RUN.stage)) {
    RUN.end = null;
  } else if (!RUN.end) {
    // Terminal (done/gagal/batal): bekukan waktu di updated_at sesi —
    // tanpa ini timer terus berjalan walau proses sudah 100%.
    RUN.end = d.updated_at ? new Date(d.updated_at).getTime() / 1000 : Date.now() / 1000;
  }
  drawProgress(d);
  // Log teknis: muat sekali per sesi
  const pre = $('s-log');
  if (pre && pre.dataset.sid !== d.id) {
    pre.dataset.sid = d.id;
    pre.textContent = '';
    api(`/sessions/${d.id}/logs`).then((r) => {
      if (PROC_SID === d.id) pre.textContent = (r.logs || []).join('\n');
    }).catch(() => {});
  }
}

async function loadProcess() {
  const box = $('proc-active');
  const list = $('proc-list');
  const live = $('proc-live');
  if (!box || !list) return;
  try {
    const sessions = await api('/sessions?limit=30');
    const rows = (sessions.sessions || sessions || []).slice(0, 30);
    const details = [];
    for (const s of rows) {
      try { details.push(await api(`/sessions/${s.id}`)); } catch { details.push(s); }
    }
    box.innerHTML = '';
    list.innerHTML = '';
    if (live) live.classList.toggle('hidden', !details.length);
    const isRunning = (d) => {
      const st = d.stage || 'queued';
      return (d.clips || []).some((c) => ['pending', 'rendering', 'tracking'].includes(c.status)) ||
        ['queued', 'fetch', 'transcribe', 'detect', 'render'].includes(st);
    };
    const focus = details.find(isRunning) || details[0];
    if (focus) syncProcProgress(focus);
    const allDone = details.length > 0 && !details.some(isRunning);
    updateProcNext(allDone);
    const nxTitle = $('proc-next-title');
    if (nxTitle) {
      const last = details[0];
      nxTitle.textContent = allDone && last
        ? `Terakhir diproses: ${last.title || last.source_url || last.source_path || '-'}`
        : '';
    }
    if (window.klipku) klipku.setPowerSave(details.some(isRunning));
    for (const d of details) {
      const clips = d.clips || [];
      const stage = d.stage || d.status || 'queued';
      const running = clips.some((c) => ['pending', 'rendering', 'tracking'].includes(c.status)) ||
        ['queued', 'fetch', 'transcribe', 'detect', 'render'].includes(stage);
      autoNotifyCheck(d);
      const card = el('div', { class: 'proc-card' });
      const head = el('div', { class: 'pc-head' });
      head.append(
        el('span', { class: 'pc-title', title: d.source_url || d.source_path || '' },
          d.title || d.source_url || d.source_path || 'Sesi'),
        el('span', { class: `st-chip st-${stage}` }, PROC_STAGE_LABEL[stage] || stage || '?'),
      );
      card.append(head);
      if (d.auto_summary) {
        const sm = d.auto_summary;
        card.append(el('div', { class: 'hint mt-s' },
          `Otomatis: ${sm.ready} siap upload · ${sm.review} perlu dicek · ${sm.failed} gagal` +
          (sm.fail_reasons && sm.fail_reasons.length ? ` — ${sm.fail_reasons[0]}` : '')));
      }
      const prog = d.progress;
      const pctShown = prog && prog.pct != null ? prog.pct : null;
      if (running) {
        card.append(el('div', { class: 'pc-prog' },
          el('span', { class: 'pc-prog-t' }, (prog && prog.detail) || PROC_STAGE_LABEL[stage] || stage),
          el('span', { class: 'pc-prog-p' }, `${Math.floor(pctShown || overallPct(stage, 0))}%`)));
        const bar = el('div', { class: 'meter big mt-s' },
          el('span', { style: `width:${Math.min(100, pctShown || 0)}%` }));
        card.append(bar);
      }
      // Aksi per kartu: Batalkan + Log teknis
      const acts = el('div', { class: 'pc-acts' });
      if (running) {
        acts.append(el('button', {
          class: 'danger xs', type: 'button',
          onclick: async () => {
            try { await api(`/sessions/${d.id}/cancel`, { method: 'POST' }); toast('Membatalkan…'); loadProcess(); }
            catch (e) { toast(e.message, true); }
          },
        }, 'Batalkan'));
      }
      const logDet = el('details', { class: 'log' });
      const logSum = el('summary', { class: 'hint' }, 'Log teknis');
      const logPre = el('pre', {});
      logDet.append(logSum, logPre);
      logSum.onclick = async (ev) => {
        ev.preventDefault();
        if (logPre.dataset.loaded) { logDet.open = !logDet.open; return; }
        try {
          const r = await api(`/sessions/${d.id}/logs`);
          logPre.textContent = (r.logs || []).join('\n') || '(belum ada log)';
          logPre.dataset.loaded = '1';
        } catch { logPre.textContent = 'Gagal memuat log.'; }
        logDet.open = true;
      };
      acts.append(logDet);
      card.append(acts);
      for (const c of clips) {
        const row = el('div', { class: 'pc-clip' });
        const stLabel = { pending: 'Antre', tracking: 'Analisis', rendering: 'Render', done: 'Selesai', failed: 'Gagal', skipped: 'Dilewati', cancelled: 'Batal' }[c.status] || c.status;
        row.append(
          el('span', { class: `st-chip st-${c.status === 'done' ? 'done' : c.status === 'failed' ? 'failed' : 'running'}` }, `#${c.rank} ${stLabel}`),
          el('span', { class: 'grow' }, c.hook_title || c.reason || ''),
        );
        if (c.status === 'done' && c.output_path) {
          const open = el('button', { class: 'ghost xs', onclick: () => openSession(d.id) }, 'Buka');
          row.append(open);
        } else if (c.status === 'failed') {
          const retry = el('button', { class: 'ghost xs', onclick: async () => {
            try { await api(`/clips/${c.id}/render`, { method: 'POST' }); toast('Render diulang.'); loadProcess(); }
            catch (e) { toast(e.message, true); }
          } }, 'Coba Lagi');
          row.append(retry);
          if (c.error) row.append(el('span', { class: 'hint' }, String(c.error).slice(0, 80)));
        }
        card.append(row);
      }
      list.append(card);
    }
    if (!list.children.length) list.append(el('p', { class: 'hint' }, 'Belum ada proses.'));
  } catch (e) {
    list.innerHTML = '';
    list.append(el('p', { class: 'hint' }, `Gagal memuat: ${e.message}`));
  }
}

// ---------- 1. sumber ----------

function parseUrlLines() {
  const seen = new Set();
  const out = [];
  for (const raw of ($('url').value || '').split(/\r?\n/)) {
    const s = raw.trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function updateMultilinkUi() {
  const links = parseUrlLines();
  const badge = $('multilink-badge');
  if (badge) {
    const multi = links.length > 1 && !filePath;
    badge.classList.toggle('hidden', !multi);
    if (multi) {
      badge.textContent = links.length > 10
        ? `⚠ ${links.length} / 10 link — maksimal 10 link per sesi, kelebihan akan ditolak`
        : `🔗 ${links.length} / 10 link siap diproses · tiap link jadi kartu progres sendiri di halaman Proses`;
    }
  }
  updateMoreSummary();
}

function setFile(p) {
  filePath = p;
  const name = p ? (isWeb ? p.name : p.split(/[\\/]/).pop()) : '';
  $('drop').classList.toggle('has-file', !!p);
  $('file-chip').classList.toggle('hidden', !p);
  $('source-alt').classList.toggle('hidden', !!p);
  $('file-name').textContent = name;
  $('file-name').title = isWeb ? name : p || '';
  if (p) { $('url').value = ''; hideDupBanner(); }
  updateMultilinkUi();
  updateRunButton();
}
$('pick').onclick = async () => { const p = await K.pickVideo(); if (p) setFile(p); };
$('clear-file').onclick = () => { setFile(null); $('url').focus(); };

// Tombol Paste: baca clipboard sistem (Electron bridge dulu, navigator.clipboard fallback)
$('paste').onclick = async () => {
  let text = '';
  try { text = (await window.klipku?.readClipboard?.()) || ''; } catch { /* abaikan */ }
  if (!text) {
    try { text = await navigator.clipboard.readText(); } catch { /* abaikan */ }
  }
  text = (text || '').trim();
  if (!text) { toast('Clipboard kosong atau tidak bisa diakses.'); return; }
  // gabung baris lama + baru, buang baris kosong & duplikat, jaga urutan
  const seen = new Set();
  const lines = [];
  for (const raw of ($('url').value + '\n' + text).split(/\r?\n/)) {
    const s = raw.trim();
    if (s && !seen.has(s)) { seen.add(s); lines.push(s); }
  }
  $('url').value = lines.join('\n');
  $('url').dispatchEvent(new Event('input', { bubbles: true }));
  toast(lines.length > 10
    ? `Link ditempel — ${lines.length} link terdeteksi (maksimal 10 per sesi).`
    : 'Link ditempel dari clipboard.');
};

// Tombol Clear kecil: kosongkan kotak link
$('clear-url').onclick = () => {
  $('url').value = '';
  $('url').dispatchEvent(new Event('input', { bubbles: true }));
  $('url').focus();
};
$('url').addEventListener('input', () => {
  $('clear-url')?.classList.toggle('hidden', !$('url').value.trim());
  if ($('url').value.trim()) setFile(null);
  else updateMultilinkUi();
  updateRunButton();
  schedulePreview();
});

// ---------- Riwayat Link Tersimpan (quick-pick) ----------
const DISMISSED_KEY = 'cu_dismissed_links';
function dismissedLinks() {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]')); }
  catch { return new Set(); }
}
function dismissLinkLocal(url) {
  const s = dismissedLinks();
  s.add(url);
  localStorage.setItem(DISMISSED_KEY, JSON.stringify([...s].slice(-300)));
}
async function loadRecentLinks() {
  const box = $('recent-links'), row = $('recent-links-row');
  if (!box || !row) return;
  try {
    const r = await api('/videos/recent-links');
    const dis = dismissedLinks();
    const links = (r.links || []).filter((l) => !dis.has(l.url));
    if (!links.length) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    row.innerHTML = '';
    links.forEach((l) => {
      const b = el('div', { class: 'recent-chip', title: l.url },
        el('span', { class: 'rc-title' }, l.title || l.url),
        el('span', { class: `rc-tag${l.cached ? ' ok' : ''}` }, l.cached ? 'cache' : 'link'),
        el('button', { class: 'rc-del', type: 'button', title: 'Hapus dari riwayat' }, '✕'));
      b.onclick = () => {
        $('url').value = l.url;
        $('url').dispatchEvent(new Event('input', { bubbles: true }));
        toast(l.cached
          ? 'Link cache dipakai — video akan diambil dari cache lokal tanpa download ulang.'
          : 'Link dipakai dari riwayat.');
      };
      b.querySelector('.rc-del').onclick = async (ev) => {
        ev.stopPropagation();
        dismissLinkLocal(l.url);
        try { await api('/videos/recent-links/dismiss', { url: l.url }); } catch { /* biarkan tersembunyi via localStorage */ }
        b.remove();
        if (!row.children.length) box.classList.add('hidden');
        toast('Link dihapus dari riwayat.');
      };
      row.append(b);
    });
  } catch { /* endpoint belum siap — biarkan tersembunyi */ }
}

// ---------- 2. Pratinjau instan (metadata ringan via /preview) ----------

let pvTimer = null;
let pvSeq = 0;
let dupInfo = null; // {url, session_id, title, date, clips} bila link sudah pernah diproses
function schedulePreview() {
  clearTimeout(pvTimer);
  pvTimer = setTimeout(fetchPreview, 900);
}

function dupMessage(d) {
  const tgl = d.date ? new Date(d.date).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  return `Video ini sudah pernah berhasil diproses menjadi ${d.clips} potongan video momen${tgl ? ` pada ${tgl}` : ''} dan tersimpan di Hasil video. Apakah Anda tetap ingin memproses/mengunduhnya lagi?`;
}

function showDupBanner(d) {
  const box = $('pv-dup');
  if (!box) return;
  $('pv-dup-msg').textContent = dupMessage(d);
  box.classList.remove('hidden');
}
function hideDupBanner() {
  dupInfo = null;
  const box = $('pv-dup');
  if (box) box.classList.add('hidden');
}

async function checkVideoHistory(u) {
  dupInfo = null;
  hideDupBanner();
  if (!u.toLowerCase().startsWith('http')) return;
  try {
    const d = await api(`/videos/check-history?url=${encodeURIComponent(u)}`);
    if (d && d.found) {
      dupInfo = { url: u, session_id: d.session_id, title: d.title, date: d.date, clips: d.clips };
      showDupBanner(dupInfo);
    }
  } catch { /* abaikan — cek riwayat opsional */ }
}
let pvItems = [];   // metadata semua link yang sedang ditampilkan
let pvActive = 0;   // indeks kartu yang aktif (disinkron ke Template Tumbnail)

function fmtDurClock(d) {
  return d ? `${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, '0')}` : '';
}

async function fetchPreview() {
  const urls = parseUrlLines().filter((u) => u.toLowerCase().startsWith('http')).slice(0, 10);
  const body = $('pv-body'), hint = $('pv-hint'), cnt = $('pv-count');
  const seq = ++pvSeq;
  if (!urls.length) {
    body.classList.add('hidden');
    if (cnt) cnt.textContent = '';
    hint.textContent = 'Tempel link untuk melihat detail video.';
    checkVideoHistory('');
    pvItems = [];
    return;
  }
  checkVideoHistory(urls[0]); // banner duplikat cukup untuk link pertama
  hint.textContent = urls.length > 1 ? `Mengambil info ${urls.length} video…` : 'Mengambil info video…';
  // peta cache dari riwayat (untuk lencana CACHE per kartu)
  const cachedMap = {};
  try {
    const r = await api('/videos/recent-links');
    (r.links || []).forEach((l) => { cachedMap[l.url] = !!l.cached; });
  } catch { /* opsional */ }
  // metadata semua link diambil paralel
  const results = await Promise.all(urls.map(async (u) => {
    let m = null;
    try { m = await api(`/preview?url=${encodeURIComponent(u)}`); }
    catch { m = await oembedFallback(u); }
    let dup = false;
    try {
      const d = await api(`/videos/check-history?url=${encodeURIComponent(u)}`);
      dup = !!(d && d.found);
    } catch { /* abaikan */ }
    return { url: u, meta: m, dup, cached: !!cachedMap[u] };
  }));
  if (seq !== pvSeq) return;
  pvItems = results;
  pvActive = 0;
  renderPvCards();
  hint.textContent = 'Pratinjau metadata — belum ada render.';
}

function renderPvCards() {
  const body = $('pv-body'), single = $('pv-single'), grid = $('pv-grid');
  const multi = pvItems.length > 1;
  body.classList.remove('hidden');
  body.classList.toggle('multi', multi);
  single.classList.toggle('hidden', multi);
  grid.classList.toggle('hidden', !multi);
  grid.innerHTML = '';
  const cnt = $('pv-count');
  if (cnt) cnt.textContent = pvItems.length ? `Pratinjau ${pvItems.length} / 10 video` : '';
  if (!multi) {
    const it = pvItems[0];
    if (!it || !it.meta) {
      body.classList.add('hidden');
      $('pv-hint').textContent = 'Pratinjau belum tersedia untuk link ini — judul & detail tetap bisa diproses.';
      return;
    }
    $('pv-title').textContent = it.meta.title || '(tanpa judul)';
    $('pv-channel').textContent = it.meta.channel || '';
    $('pv-dur').textContent = fmtDurClock(it.meta.duration);
    showPreviewThumb(it.url, it.meta.thumbnail);
    pvActive = 0;
    drawUniPreview();
    return;
  }
  pvItems.forEach((it, i) => {
    const m = it.meta || {};
    const img = el('img', {
      alt: '', referrerpolicy: 'no-referrer',
      style: 'width: 120px !important; height: 68px !important; max-width: none !important; object-fit: cover; display: block;',
    });
    const card = el('div', {
      class: 'pv-card', role: 'button', tabindex: '0',
      style: 'display: flex; flex-direction: row; align-items: center; gap: 10px;',
    },
      el('div', {
        class: 'pv-card-media',
        style: 'flex: 0 0 120px; width: 120px; height: 68px; min-width: 120px; max-width: 120px; border-radius: 6px; overflow: hidden; position: relative;',
      },
        el('span', { class: 'pv-num' }, `#${i + 1}`),
        img,
        fmtDurClock(m.duration) ? el('span', { class: 'pv-durb' }, fmtDurClock(m.duration)) : null),
      el('div', {
        class: 'pv-card-info',
        style: 'flex: 1; min-width: 0; overflow: hidden;',
      },
        el('b', { class: 'pv-card-title' }, m.title || '(tanpa judul)'),
        el('span', { class: 'hint' }, m.channel || '—'),
        el('span', { class: `pv-st${it.dup ? ' warn' : it.cached ? ' ok' : ''}` },
          it.dup ? 'Pernah diproses' : it.cached ? 'Cache' : 'Siap')));
    const pick = () => activatePvCard(i);
    card.onclick = pick;
    card.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); } };
    grid.append(card);
    bindThumbChain(img, it.url, m.thumbnail);
  });
  activatePvCard(Math.min(pvActive, pvItems.length - 1));
}

// Klik kartu → jadikan sumber aktif untuk kanvas Template Tumbnail
function activatePvCard(i) {
  if (!pvItems.length) return;
  pvActive = Math.max(0, Math.min(i, pvItems.length - 1));
  const it = pvItems[pvActive];
  const m = it.meta || {};
  document.querySelectorAll('#pv-grid .pv-card').forEach((c, j) => {
    c.classList.toggle('active', j === pvActive);
  });
  $('pv-title').textContent = m.title || '(tanpa judul)';
  $('pv-channel').textContent = m.channel || '';
  $('pv-dur').textContent = fmtDurClock(m.duration);
  const img = $('pv-img');
  bindThumbChain(img, it.url, m.thumbnail); // rantai fallback sama seperti kartu
  img.classList.remove('hidden');
  drawUniPreview();
}

// Rantai fallback thumbnail: maxres -> hq -> mq (YouTube) -> thumbnail metadata -> proxy backend.
function ytVideoId(u) {
  const m = (u || '').match(/(?:youtube\.com\/(?:watch\?[^ ]*v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{6,})/i);
  return m ? m[1] : null;
}
function thumbChain(u, thumb) {
  const id = ytVideoId(u);
  const cands = [];
  if (id) {
    cands.push(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
               `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
               `https://i.ytimg.com/vi/${id}/mqdefault.jpg`);
  }
  if (thumb) cands.push(thumb);
  cands.push(media(`/video/thumbnail?url=${encodeURIComponent(u)}`));
  return [...new Set(cands)];
}
function bindThumbChain(img, u, thumb) {
  const chain = thumbChain(u, thumb);
  let i = 0;
  img.classList.remove('hidden');
  img.onerror = () => {
    i += 1;
    if (i < chain.length) img.src = chain[i];
    else { img.classList.add('hidden'); img.onerror = null; }
  };
  img.src = chain[0];
}
function showPreviewThumb(u, thumb) {
  bindThumbChain($('pv-img'), u, thumb);
}

// Fallback pratinjau tanpa backend: YouTube oEmbed -> noembed.com
async function oembedFallback(u) {
  const isYt = /youtube\.com|youtu\.be/i.test(u);
  try {
    if (isYt) {
      const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(u)}&format=json`);
      if (r.ok) {
        const d = await r.json();
        return { title: d.title, channel: d.author_name, thumbnail: d.thumbnail_url, duration: null };
      }
    }
    const r2 = await fetch(`https://noembed.com/embed?url=${encodeURIComponent(u)}`);
    if (r2.ok) {
      const d = await r2.json();
      if (d && d.title) {
        return { title: d.title, channel: d.author_name || '', thumbnail: d.thumbnail_url || '', duration: null };
      }
    }
  } catch { /* abaikan */ }
  return null;
}
const drop = $('drop');
['dragenter', 'dragover'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((e) => drop.addEventListener(e, () => drop.classList.remove('over')));
drop.addEventListener('drop', (ev) => {
  ev.preventDefault();
  const f = ev.dataTransfer.files[0];
  if (!f) return;
  if (!/\.(mp4|mov|mkv|webm|m4v|avi)$/i.test(f.name)) return toast('Format file belum didukung. Pakai MP4, MOV, MKV, atau WEBM.', true);
  setFile(K.pathForFile(f));
});
['dragover', 'drop'].forEach((e) => window.addEventListener(e, (ev) => ev.preventDefault()));

// ---------- 2. format ----------

const FORMAT_SIZES = {
  vertical: [[720, 1280], [1080, 1920], [1440, 2560], [2160, 3840]],
  square: [[720, 720], [1080, 1080], [1440, 1440], [2160, 2160]],
  landscape: [[1280, 720], [1920, 1080], [2560, 1440], [3840, 2160]],
};

function updateResolutionLabels(format) {
  const sizes = FORMAT_SIZES[format] || FORMAT_SIZES.vertical;
  Array.from($('res').options).forEach((option, i) => {
    const label = { '2k': '2K', '4k': '4K' }[option.value] || option.value;
    option.textContent = `${label} · ${sizes[i].join('×')}`;
  });
}

const fmtChoice = choice('format', (v) => {
  $('split-box').classList.toggle('hidden', v !== 'gaming916');
  updateResolutionLabels(v);
  drawUniPreview();
});
updateResolutionLabels(fmtChoice.get());
$('split').addEventListener('input', () => {
  $('split-val').textContent = `${$('split').value}%`;
  drawUniPreview();
});

// ---------- 3. caption (preset dipilih di sini, dirender oleh renderPresets) ----------

let createStyleId = null;
$('subs').addEventListener('change', () => {
  $('create-presets').classList.toggle('dim', !$('subs').checked);
  $('sub-lang-box').classList.toggle('dim', !$('subs').checked);
});

// ---------- 4. Fokus momen: chip multi-pilih ----------

const FOCUS_ITEMS = [
  'Lucu', 'Plot Twist / Kejutan Tak Terduga', 'Emosional / Mengharukan',
  'Debat Panas / Konflik', 'Motivasi', 'Edukasi / Fakta Menarik',
  'Heboh', 'Curhat Colongan', 'Pertanyaan Pancingan',
];
const focusSel = new Set(['Lucu']); // default: chip "Lucu" aktif
(function buildFocusChips() {
  const box = $('focus-chips');
  if (!box) return;
  FOCUS_ITEMS.forEach((label) => {
    const on = focusSel.has(label);
    const b = el('button', { type: 'button', 'aria-pressed': String(on), class: on ? 'on' : '' }, label);
    b.onclick = () => {
      const on = !focusSel.has(label);
      if (on) focusSel.add(label); else focusSel.delete(label);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    };
    box.append(b);
  });
})();
function focusPrompt() {
  const chips = FOCUS_ITEMS.filter((l) => focusSel.has(l));
  const note = ($('prompt') && $('prompt').value || '').trim();
  const parts = [];
  if (chips.length) parts.push(`Fokus momen: ${chips.join(', ')}`);
  if (note) parts.push(note);
  return parts.join('. ') || null;
}

// ---------- 5/6. Gaya judul & subtitle kustom ----------

function titleStyleOpts() {
  const o = {};
  // font/warna judul untuk kanvas branding & overlay viral (incl. Gaming)
  if (!['template916', 'square', 'face916', 'blurbg916', 'landscape', 'gaming916'].includes(fmtChoice.get())) return o;
  const f = $('tpl-font') && $('tpl-font').value;
  if (f) o.title_font = f;
  return o;
}
function subStyleOpts() {
  const o = {};
  const f = $('sub-font') && $('sub-font').value;
  const s = parseInt($('sub-size') && $('sub-size').value, 10);
  const c = $('sub-color') && $('sub-color').value;
  if (f) o.sub_font = f;
  if (s) o.sub_size = s;
  if (c && c !== '#FFFFFF') o.sub_color = c;
  return o;
}

// ---------- 8. Provider transkrip ----------

const trChoice = choice('trprov', () => {});

// ---------- aksi cepat per video: download / transkrip / momen ----------

const TOOL_KIND = { 'tool-full': 'full' };
let toolPoll = null;
let toolBusy = false;
let TOOL_QUEUE = [];    // antrian {kind,url} untuk multi-link
let TOOL_SUMMARY = [];  // ringkasan job yang sudah selesai
let TOOL_ALL_URLS = []; // semua link pada antrean berjalan

function toolFirstUrl() {
  const lines = parseUrlLines();
  return (lines[0] || ($('url').value || '').trim().split('\n')[0] || '').trim();
}
function fmtToolTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function toolResultNode(st) {
  const box = el('div');
  const r = st.result;
  if (st.status === 'error') {
    box.append(el('div', { class: 'tool-err' }, `Gagal: ${st.error || 'tidak diketahui'}`));
    return box;
  }
  if (st.status === 'cancelled') {
    box.append(el('div', {}, 'Dibatalkan.'));
    return box;
  }
  if (st.status !== 'done' || !r) return box;
  if (st.kind === 'download') {
    box.append(el('div', {}, `Video tersimpan: ${r.file}`));
    box.append(el('div', { class: 'hint' }, `${r.title || ''}${r.channel ? ' · ' + r.channel : ''} · ${r.size_mb} MB`));
  } else if (st.kind === 'full') {
    box.append(el('div', {}, `Video tersimpan: ${r.file}`));
    box.append(el('div', { class: 'hint' },
      `${r.title || ''}${r.channel ? ' · ' + r.channel : ''} · ${r.size_mb} MB · ${fmtToolTime(r.duration)} · ${r.words} kata`));
    if (r.text) box.append(el('pre', { class: 'tool-text' }, r.text.slice(0, 2000)));
    box.append(el('div', {}, `Ditemukan ${r.count} momen:`));
    const ul = el('div', { class: 'tool-moments' });
    (r.moments || []).forEach((m, i) => {
      ul.append(el('div', { class: 'tool-moment' },
        `${i + 1}. ${fmtToolTime(m.start_s)}–${fmtToolTime(m.end_s)}  ${m.title || '(tanpa judul)'}${m.score != null ? `  · skor ${m.score}` : ''}`));
    });
    box.append(ul);
    box.append(el('div', { class: 'hint' }, 'Sesi klip potongan asli dibuat otomatis setelah semua link selesai.'));
  } else if (st.kind === 'transcribe') {
    box.append(el('div', {}, `Transkrip selesai: ${r.words} kata · ${fmtToolTime(r.duration)} · bahasa ${r.language || '-'}`));
    if (r.text) box.append(el('pre', { class: 'tool-text' }, r.text.slice(0, 3000)));
    box.append(el('div', { class: 'hint' }, `Tersimpan: ${r.file}`));
  } else if (st.kind === 'moments') {
    box.append(el('div', {}, `Ditemukan ${r.count} momen:`));
    const ul = el('div', { class: 'tool-moments' });
    (r.moments || []).forEach((m, i) => {
      ul.append(el('div', { class: 'tool-moment' },
        `${i + 1}. ${fmtToolTime(m.start_s)}–${fmtToolTime(m.end_s)}  ${m.title || '(tanpa judul)'}${m.score != null ? `  · skor ${m.score}` : ''}`));
    });
    box.append(ul);
  }
  return box;
}
function toolStatusNode(st) {
  const box = el('div');
  const headLabel = { download: 'Download Video', transcribe: 'Transkrip', moments: 'Deteksi Momen', full: 'Download Momen' }[st.kind] || st.kind;
  box.append(el('div', { class: 'tool-head' },
    `${headLabel} — ${st.status}${st.pct ? ` ${Math.round(st.pct)}%` : ''}`));
  const log = (st.log || []).slice(-40);
  if (log.length) box.append(el('pre', { class: 'tool-log' }, log.join('\n')));
  box.append(toolResultNode(st));
  return box;
}
function renderToolOut(st) {
  const mk = (box) => {
    for (const s of TOOL_SUMMARY) box.append(el('div', { class: 'hint' }, s));
    box.append(toolStatusNode(st));
    return box;
  };
  const out = $('tool-out');
  if (out) {
    out.classList.remove('hidden');
    out.textContent = '';
    mk(out);
  }
  // Panel yang sama juga tampil di halaman Proses selama job berjalan
  const live = $('tool-live-body');
  const panel = $('tool-live-panel');
  if (live && panel) {
    live.textContent = '';
    mk(live);
    panel.classList.remove('hidden');
  }
}
async function startToolJob(kind, url) {
  const r = await api(`/api/tools/${kind}`, {
    method: 'POST',
    body: { url, language: $('lang') ? ($('lang').value || null) : null,
            clip_count: parseInt($('count')?.value || 5, 10) || 5,
            clip_duration: (durChoice.get() || '30-60'),
            prompt: (focusPrompt() || null) },
  });
  pollTool(r.job);
}
function toolSummaryLine(st) {
  const r = st.result || {};
  const name = r.title || st.kind || '';
  if (st.status === 'done') {
    if (st.kind === 'full') return `✓ ${name} — ${r.count ?? '?'} momen`;
    return `✓ ${name} — selesai`;
  }
  return `✗ ${name} — ${st.error || st.status}`;
}
async function pollTool(jid) {
  try {
    const st = await api(`/api/tools/${jid}`);
    renderToolOut(st);
    if (['done', 'error', 'cancelled'].includes(st.status)) {
      TOOL_SUMMARY.push(toolSummaryLine(st));
      if (TOOL_QUEUE.length) {
        const next = TOOL_QUEUE.shift();
        renderToolOut({ kind: next.kind, status: 'running', pct: 0, log: [`Berikutnya: ${next.url}`], result: null });
        try { await startToolJob(next.kind, next.url); return; }
        catch (e) { toast(e.message, true); }
      }
      // Semua link selesai -> otomatis buat klip potongan asli (format Original)
      // supaya hasilnya muncul di halaman Hasil video.
      if (st.kind === 'full' && TOOL_ALL_URLS.length) {
        const urls = TOOL_ALL_URLS.slice();
        TOOL_ALL_URLS = [];
        toolBusy = false;
        toolPoll = null;
        document.querySelectorAll('#tool-btns button').forEach((b) => { b.disabled = false; });
        try {
          const body = urls.length > 1 ? { urls } : { url: urls[0] };
          Object.assign(body, {
            clip_count: Math.max(1, Math.min(20, parseInt($('count')?.value || 5, 10) || 5)),
            clip_duration: durChoice.get() || '30-60',
            format: 'original', resolution: $('res')?.value || '1080p',
            subtitle_on: false, language: $('lang')?.value || null,
          });
          const s = await api('/sessions', { method: 'POST', body });
          TOOL_SUMMARY.push('⚙ Membuat klip potongan asli…');
          renderToolOut({ kind: 'full', status: 'done', pct: 100, log: [], result: null });
          toast(`${urls.length > 1 ? urls.length + ' sesi' : 'Sesi'} klip dibuat — diproses di halaman Proses.`);
          show('process');
          pollActive();
          return;
        } catch (e) {
          TOOL_SUMMARY.push(`✗ Gagal membuat klip: ${e.message}`);
          renderToolOut(st);
          toast(e.message, true);
        }
      }
      toolBusy = false;
      toolPoll = null;
      document.querySelectorAll('#tool-btns button').forEach((b) => { b.disabled = false; });
      return;
    }
    toolPoll = setTimeout(() => pollTool(jid), 2000);
  } catch (e) {
    toolBusy = false; toolPoll = null;
    document.querySelectorAll('#tool-btns button').forEach((b) => { b.disabled = false; });
    const out = $('tool-out');
    if (out) { out.classList.remove('hidden'); out.textContent = `Gagal memuat status: ${e.message}`; }
  }
}
Object.entries(TOOL_KIND).forEach(([id, kind]) => {
  const btn = $(id);
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (toolBusy) return;
    // Semua baris link diproses berurutan — bukan hanya yang pertama.
    const urls = parseUrlLines();
    if (!urls.length) return toast('Tempel link video dulu.', true);
    toolBusy = true;
    TOOL_QUEUE = urls.slice(1).map((u) => ({ kind, url: u }));
    TOOL_ALL_URLS = urls.slice();
    TOOL_SUMMARY = [];
    document.querySelectorAll('#tool-btns button').forEach((b) => { b.disabled = true; });
    const out = $('tool-out');
    if (out) { out.classList.remove('hidden'); out.textContent = urls.length > 1 ? `Memproses ${urls.length} video berurutan…` : 'Memulai…'; }
    try {
      await startToolJob(kind, urls[0]);
      show('process'); // pindah ke halaman Proses — progres & hasil tampil di sana
    } catch (e) {
      toolBusy = false;
      TOOL_QUEUE = [];
      document.querySelectorAll('#tool-btns button').forEach((b) => { b.disabled = false; });
      toast(e.message, true);
    }
  });
});

// ---------- opsi lainnya ----------

const durChoice = choice('duration', updateMoreSummary);
function updateMoreSummary() {
  const d = durChoice.get() || '30-60';
  const label = d.includes('-') ? `${d.replace('-', '–')} dtk` : `${d} dtk`;
  const links = parseUrlLines();
  const multi = links.length > 1 && !filePath;
  const compile = false; // mode kompilasi dinonaktifkan (tombol dihapus)
  $('count').disabled = compile;
  const n = Math.max(1, Math.min(20, parseInt($('count').value, 10) || 5));
  const compileHint = $('compile-hint');
  if (compileHint) compileHint.textContent = multi
    ? (compile
      ? 'Semua potongan yang cocok di seluruh video akan dijahit jadi 1 klip.'
      : `Multi-Link aktif (${links.length} video): ${n} klip per video, hasil digabung satu sesi.`)
    : compile
      ? 'Semua potongan yang cocok di seluruh video akan dijahit jadi 1 klip.'
      : 'Kosongkan untuk cari momen viral otomatis seperti biasa.';
  const lang = $('lang').value;
  const langTxt = lang === 'id' ? ' · Indonesia' : lang === 'en' ? ' · Inggris' : '';
  $('more-sum').textContent = `Durasi ${label} · ${multi ? (compile ? '1 klip kompilasi' : `${links.length} link × ${n} klip`) : compile ? '1 klip kompilasi' : `${n} klip`} · ${$('res').selectedOptions[0].textContent}${langTxt}`;
}
['count', 'res', 'lang'].forEach((id) => $(id).addEventListener('input', updateMoreSummary));
// validasi batas 1-20 hanya saat blur (tidak mengganggu ketikan)
$('count').addEventListener('blur', () => {
  $('count').value = Math.max(1, Math.min(20, parseInt($('count').value, 10) || 20));
  updateMoreSummary();
});

// ---------- Reset ke Default halaman Buat klip ----------
function resetCreateDefaults() {
  // Subtitle: preset "Sinema" (default)
  createStyleId = 'builtin-sinema';
  if (typeof renderCreatePresets === 'function') renderCreatePresets();
  // Fokus momen: hanya "Lucu"
  focusSel.clear();
  focusSel.add('Lucu');
  document.querySelectorAll('#focus-chips button').forEach((b) => {
    const on = focusSel.has(b.textContent.trim());
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  // Durasi 60-90, 20 klip, 1080p, bahasa otomatis
  durChoice.set('60-90');
  $('count').value = '20';
  $('res').value = '1080p';
  $('lang').value = '';
  updateMoreSummary();
  toast('Setelan dikembalikan ke default.');
}
$('create-reset') && ($('create-reset').onclick = resetCreateDefaults);

// ---------- kesiapan + tombol utama ----------

function updateRunButton() {
  const hasSource = !!($('url').value.trim() || filePath);
  $('run').disabled = submitting || !hasSource || !ready.ok;
  $('run').title = !hasSource ? 'Tempel link atau pilih file dulu' : !ready.ok ? 'Lengkapi pengaturan dulu' : '';
}

async function refreshRunNote() {
  try {
    const st = await api('/settings');
    settingsCache = st;
    const tm = ['groq', 'offline'].includes(st.settings.transcribe_mode) ? st.settings.transcribe_mode : 'groq';
    const want = tm;
    if (trChoice.get() !== want) trChoice.set(want);
    const p = st.settings.provider;
    const tmode = tm;
    const offline = tmode === 'offline';
    const trProvider = 'groq';
    const missing = [];
    if (!offline && !st.keys[trProvider]) {
      missing.push(`API key ${st.providers[trProvider].label} untuk transkrip online (atau ubah Transkrip ke Offline)`);
    }
    if (offline && !st.settings.whisper[st.settings.whisper_model].installed) missing.push('model transkrip offline');
    if (!st.keys[p] && !(p === trProvider && !offline && missing.length)) missing.push(`API key ${st.providers[p].label}`);
    ready = { ok: !missing.length, missing };
    const box = $('ready');
    box.innerHTML = '';
    if (missing.length) {
      box.append(el('span', { class: 'warn' }, `Belum siap: ${missing.join(', ')}.`),
        el('button', { class: 'ghost sm', onclick: () => show('settings') }, 'Buka Pengaturan'));
    } else {
      box.append(el('span', {}, `AI ${st.providers[p].label} · transkrip ${offline ? 'offline' : 'Groq Whisper'} · hasil ke ${st.settings.output_dir_effective}`));
    }
  } catch { /* backend belum siap */ }
  updateRunButton();
}

$('run').onclick = async () => {
  if (submitting) return;
  const links = parseUrlLines();
  const url = links[0] || '';
  if (dupInfo && dupInfo.url === url) { openDupModal(); return; }
  if (!links.length && !filePath) return toast('Tempel link video atau pilih file dulu.', true);
  if (links.length > 10) return toast('Maksimal 10 link video dalam satu sesi multi-link.', true);
  submitting = true;
  $('run').disabled = true;
  try {
    const multi = links.length > 1;
    const compile = false; // mode kompilasi dinonaktifkan (tombol dihapus)
    const options = {
      url: url || null,
      urls: multi ? links : null,
      file_path: url || isWeb ? null : filePath,
      clip_count: compile ? 1 : Math.max(1, Math.min(20, parseInt($('count').value, 10) || 5)),

      clip_duration: durChoice.get(),
      format: fmtChoice.get(),
      uni_template: UNI.template || null,
      title_fx: UNI.fx || 'normal',
      creator_logo: UNI.logoPath || null,
      logo_size: UNI.logoPath ? (Number($('uni-logo-size')?.value || 60) / 100) : null,
      channel_names: uniChannelNames(),
      brand_color: UNI.brandColor || null,
      brand_size: UNI.brandSize ? Number(UNI.brandSize) : null,
      resolution: $('res').value,
      language: $('lang').value || null,
      subtitle_on: $('subs').checked,
      subtitle_lang: $('subs').checked ? ($('sub-lang').value || null) : null,
      gaming_split: Number($('split').value) / 100,
      caption_style_id: createStyleId,
      title_overlay: $('title-ov').checked,
      hook_clip_on: $('hook-clip').checked,
      prompt: focusPrompt(),
      compile_mode: compile,
      auto_full: $('auto-full') ? $('auto-full').checked : false,
      transcribe_mode: trChoice.get() || 'groq',
      ...titleStyleOpts(),
      ...subStyleOpts(),
    };
    if (isWeb && !url) toast('Mengunggah video…');
    const s = isWeb && !url
      ? await uploadFile('video', filePath, options)
      : await api('/sessions', { method: 'POST', body: options });
    $('url').value = '';
    if ($('prompt')) $('prompt').value = '';
    updateMultilinkUi();
    setFile(null);
    if (s.siblings && s.siblings.length) {
      toast(`${s.siblings.length + 1} job dibuat — satu kartu progres per link.`);
    }
    show('process');
    pollActive();
  } catch (e) {
    toast(e.message, true);
  } finally {
    submitting = false;
    updateRunButton();
  }
}

// Mode otomatis penuh: pengingat tetap nyala + notifikasi + bunyi saat selesai/gagal
(function initAutoFull() {
  const cb = $('auto-full');
  if (!cb) return;
  cb.checked = localStorage.getItem('klipku_auto_full') === '1';
  const syncAutoFullUi = () => {
    const box = $('auto-full-box');
    if (box) box.classList.toggle('on', cb.checked);
    const run = $('run');
    if (run) run.textContent = cb.checked ? 'Buat klip otomatis →' : 'Buat klip →';
  };
  cb.addEventListener('change', () => {
    localStorage.setItem('klipku_auto_full', cb.checked ? '1' : '0');
    syncAutoFullUi();
  });
  syncAutoFullUi();
  if (window.klipku) klipku.setPowerSave(false); // pastikan tidak tertinggal dari sesi sebelumnya
})();

let _beepCtx = null;
function _beep(freq = 880, dur = 0.15, type = 'sine', vol = 0.18, when = 0) {
  try {
    _beepCtx = _beepCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = _beepCtx.currentTime + when;
    const o = _beepCtx.createOscillator();
    const g = _beepCtx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(_beepCtx.destination);
    o.start(t); o.stop(t + dur + 0.02);
  } catch { /* audio diblokir browser */ }
}
const AUTO_NOTIFIED = new Set(); // "sid:stage" yang sudah dinotifikasi
function autoNotifyCheck(d) {
  let opts = {};
  try { opts = JSON.parse(d.opts || '{}'); } catch { /* abaikan */ }
  if (!opts.auto_full) return;
  const key = `${d.id}:${d.stage}`;
  if (AUTO_NOTIFIED.has(key)) return;
  AUTO_NOTIFIED.add(key);
  const sum = d.auto_summary || {};
  const title = d.title || d.source_url || 'Video';
  if (d.stage === 'done') {
    const msg = `${sum.ready ?? '?'} siap upload, ${sum.review ?? '?'} perlu dicek, ${sum.failed ?? '?'} gagal`;
    if (window.klipku && klipku.notify) klipku.notify('Crazy Upload — Selesai', `${title}: ${msg}`);
    else if (window.Notification) { try { new Notification('Crazy Upload — Selesai', { body: `${title}: ${msg}` }); } catch {} }
    _beep(880, 0.18); _beep(1174, 0.28, 'sine', 0.18, 0.18);
    toast(`Mode otomatis selesai — ${msg}.`);
  } else if (d.stage === 'error') {
    const msg = String(d.error || 'kesalahan tidak diketahui').slice(0, 140);
    if (window.klipku && klipku.notify) klipku.notify('Crazy Upload — Gagal', `${title}: ${msg}`);
    else if (window.Notification) { try { new Notification('Crazy Upload — Gagal', { body: `${title}: ${msg}` }); } catch {} }
    _beep(220, 0.4, 'sawtooth', 0.12); _beep(180, 0.4, 'sawtooth', 0.12, 0.15);
  }
};

// ---------- History Duplicate Guard: banner & modal ----------

function openDupModal() {
  if (!dupInfo) return;
  $('dup-msg').textContent = dupMessage(dupInfo);
  $('dup-modal').classList.remove('hidden');
}
$('pv-dup-view') && ($('pv-dup-view').onclick = () => {
  if (dupInfo) { openSession(dupInfo.session_id); hideDupBanner(); }
});
$('pv-dup-hide') && ($('pv-dup-hide').onclick = hideDupBanner);
$('dup-view') && ($('dup-view').onclick = () => {
  $('dup-modal').classList.add('hidden');
  if (dupInfo) { const sid = dupInfo.session_id; hideDupBanner(); openSession(sid); }
});
$('dup-again') && ($('dup-again').onclick = () => {
  $('dup-modal').classList.add('hidden');
  hideDupBanner();
  $('run').click();
});
$('dup-modal') && $('dup-modal').addEventListener('click', (ev) => {
  if (ev.target === $('dup-modal')) $('dup-modal').classList.add('hidden');
});

// ---------- sesi: progres + galeri ----------

const RUN = { start: null, stage: null, pct: 0, detail: '', timer: null };

async function openSession(id) {
  current = id;
  Object.assign(RUN, { start: null, stage: null, pct: 0, detail: '' });
  show('session');
  $('gallery').innerHTML = '';
  $('s-log').textContent = '';
  await renderSession();
  if (es) es.close();
  es = new EventSource(media(`/sessions/${id}/events`));
  es.onmessage = (m) => onEvent(JSON.parse(m.data));
  clearInterval(RUN.timer);
  RUN.timer = setInterval(tickTime, 1000);
}

let renderTimer = null;
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderSession, 250);
}

function onEvent(e) {
  if (e.kind === 'log') {
    const pre = $('s-log');
    pre.textContent += e.text + '\n';
    pre.scrollTop = pre.scrollHeight;
    return;
  }
  if (e.kind === 'stage') {
    if (RUNNING.includes(e.stage) && (!RUN.start || ['done', 'error', 'cancelled'].includes(RUN.stage))) RUN.start = e.ts;
    RUN.stage = e.stage;
    if (!RUNNING.includes(e.stage)) RUN.end = e.ts;
    else RUN.end = null;
    RUN.pct = 0;
    RUN.detail = '';
    drawProgress();
    scheduleRender();
    return;
  }
  if (e.kind === 'progress') {
    if (!RUN.start) RUN.start = e.ts;
    RUN.stage = e.stage;
    RUN.pct = e.pct;
    RUN.detail = e.detail || '';
    drawProgress();
    return;
  }
  scheduleRender();
}

function tickTime() {
  if (!RUN.start) { $('p-time').textContent = ''; return; }
  const end = RUN.end || Date.now() / 1000;
  $('p-time').textContent = `${RUNNING.includes(RUN.stage) ? 'Berjalan' : 'Waktu'} ${fmtElapsed(end - RUN.start)}`;
}

function drawProgress(session) {
  const stage = RUN.stage || (session && session.stage) || 'queued';
  const running = RUNNING.includes(stage);
  const box = $('progress');
  box.classList.toggle('done', stage === 'done');
  box.classList.toggle('error', stage === 'error');
  box.classList.toggle('cancelled', stage === 'cancelled');
  box.classList.toggle('compact', stage === 'done');
  const total = stage === 'done' ? 100 : overallPct(stage, RUN.pct);
  $('p-pct').textContent = running || stage === 'done' ? `${Math.floor(total)}%` : STAGE_LABEL[stage];
  $('bar-fill').style.width = `${total}%`;
  let label = STAGE_LABEL[stage] || stage;
  if (running && STAGES.includes(stage)) label = `${label} · ${Math.floor(RUN.pct || 0)}%`;
  if (stage === 'done' && session) {
    const ok = session.clips.filter((c) => c.status === 'done').length;
    label = `${ok} klip selesai`;
  }
  if (!running && stage !== 'done') $('p-pct').textContent = '';
  $('p-stage').textContent = label;
  $('p-detail').textContent = running ? RUN.detail : '';
  const idx = STAGES.indexOf(stage);
  $('steps').querySelectorAll('li').forEach((li, i) => {
    li.classList.toggle('on', i === idx);
    li.classList.toggle('done', idx > i || stage === 'done');
  });
  $('s-cancel').classList.toggle('hidden', !running);
  $('s-retry').classList.toggle('hidden', !['error', 'cancelled'].includes(stage));
  // badge progres di sidebar (nav Proses) — selalu tampil selama proses aktif
  const np = $('nav-proc-prog');
  if (np) {
    const showBadge = running;
    np.classList.toggle('hidden', !showBadge);
    if (showBadge) {
      np.textContent = `${Math.floor(total)}%`;
      np.style.setProperty('--np', `${total}%`);
      np.title = `${STAGE_LABEL[stage] || stage} · ${Math.floor(total)}%`;
    }
  }
  tickTime();
}

async function renderSession() {
  if (!current) return;
  let s;
  try { s = await api(`/sessions/${current}`); } catch (e) { return toast(e.message, true); }
  if (!RUN.stage || !RUNNING.includes(RUN.stage)) RUN.stage = s.stage;
  $('s-title').textContent = s.title || s.source_url || 'Sesi';
  $('s-title').title = s.title || s.source_url || '';
  $('s-meta').textContent = [s.width && `${s.width}×${s.height}`, s.duration_s && fmtDur(s.duration_s),
    s.created_at && s.created_at.replace('T', ' ').slice(0, 16)].filter(Boolean).join(' · ');
  const running = RUNNING.includes(s.stage);
  $('s-render').disabled = running || !s.clips.length;
  $('s-folder').dataset.path = s.result_dir;
  drawProgress(s);
  const err = $('s-error');
  const failed = s.clips.filter((c) => c.status === 'failed').length;
  const msg = s.stage === 'error' ? s.error : (s.stage === 'done' && failed ? `${failed} klip gagal dirender. Buka kartunya untuk detail, lalu render ulang.` : '');
  err.classList.toggle('hidden', !msg);
  err.textContent = msg || '';

  const g = $('gallery');
  const playing = [...g.querySelectorAll('video')].some((v) => !v.paused);
  if (playing && !running) return; // jangan ganggu video yang sedang diputar
  g.innerHTML = '';
  if (!s.clips.length) {
    if (!running) g.append(el('div', { class: 'empty' }, el('p', {}, s.stage === 'error' ? 'Belum ada klip karena proses berhenti sebelum AI memilih momen.' : 'Belum ada klip.')));
    return;
  }
  for (const c of s.clips) g.append(clipCard(c, running));
}

function clipSegs(c) {
  try {
    const arr = Array.isArray(c.segments) ? c.segments : JSON.parse(c.segments || '[]');
    return Array.isArray(arr) ? arr.filter((x) => x && Number(x.e) > Number(x.s)) : [];
  } catch { return []; }
}

function clipCard(c, running) {
  const shape = c.format === 'square' ? ' square' : c.format === 'landscape' ? ' landscape' : '';
  const ver = encodeURIComponent(c.updated_at);
  let inner;
  if (c.status === 'done') {
    inner = el('video', { src: `${media(`/clips/${c.id}/video`)}&v=${ver}`, controls: true, preload: 'metadata',
      poster: c.thumb_path ? `${media(`/clips/${c.id}/thumb`)}&v=${ver}` : null });
  } else {
    const txt = c.status === 'failed' ? 'Render gagal' : c.status === 'rendering' ? 'Sedang render…'
      : c.status === 'tracking' ? 'Mencari wajah…' : c.status === 'cancelled' ? 'Dibatalkan' : 'Menunggu giliran';
    inner = el('div', { class: 'ph' }, el('span', { class: c.status === 'failed' ? 'state-err' : '' }, txt),
      c.status === 'failed' && c.error ? el('span', { class: 'sub' }, c.error.slice(0, 140)) : null);
  }
  const segs = clipSegs(c);
  const dur = segs.length ? segs.reduce((a, x) => a + (Number(x.e) - Number(x.s)), 0) : (c.end_s - c.start_s);
  const metaTxt = segs.length
    ? `${Math.round(dur)} dtk · ${segs.length} potongan · ${FORMAT_LABEL[c.format]}`
    : `${Math.round(dur)} dtk · ${FORMAT_LABEL[c.format]} · mulai ${fmtDur(c.start_s)}`;
  const note = trackNote(c);
  return el('article', { class: `clip ${c.status}` },
    el('div', { class: `media${shape}` }, inner,
      el('span', { class: 'rank' }, `#${c.rank}`),
      el('span', { class: 'score', title: `Hook ${c.score_hook} · Flow ${c.score_flow} · Value ${c.score_value}` }, String(c.score_total))),
    el('div', { class: 'title', title: c.reason || '' }, c.hook_title),
    el('div', { class: 'meta' }, metaTxt),
    note ? el('div', { class: 'sub' }, note) : null,
    el('div', { class: 'actions' },
      el('button', { class: 'primary sm', disabled: running, onclick: () => openEdit(c.session_id, c.id) }, 'Edit'),
      c.output_path && isWeb ? el('a', { class: 'ghost sm', href: media(`/clips/${c.id}/video`), download: c.output_path.split('/').pop() }, 'Unduh MP4') : null,
      c.output_path && !isWeb ? el('button', { class: 'ghost sm', onclick: () => K.showItem(c.output_path) }, 'Tampilkan file') : null,
      c.status === 'failed' ? el('button', { class: 'ghost sm', disabled: running, onclick: () => rerenderClip(c) }, 'Render ulang') : null));
}

async function rerenderClip(c) {
  try {
    await api(`/clips/${c.id}/render`, { method: 'POST' });
    toast(`Klip #${c.rank} masuk antrian render.`);
    scheduleRender();
  } catch (e) { toast(e.message, true); }
}

function trackNote(c) {
  const tags = [];
  const segs = clipSegs(c);
  if (segs.length) tags.push(`✂️ Kompilasi ${segs.length} potongan`);
  if (c.heat_score >= 55) tags.push(`🔥 Most Replayed ${c.heat_score}%`);
  if (c.hook_clip_on) tags.push('⚡ Hook 5 dtk');
  if (c.format === 'gaming916') {
    try {
      const gc = JSON.parse(c.gaming_crop || '{}');
      if (gc.mode === 'manual') {
        tags.push('Crop manual');
        return tags.join(' · ');
      }
    } catch { /* abaikan */ }
  }
  const t = c.tracking;
  if (t && c.face_tracking) {
    if (c.format === 'gaming916') tags.push(t.facecam ? 'Facecam ketemu' : 'Facecam tengah');
    else if (['face916', 'square'].includes(c.format)) {
      if (t.face_shots < t.shots) tags.push(`${t.shots - t.face_shots} shot tanpa wajah`);
      if (c.format === 'face916' && t.dual_shots) tags.push(`${t.dual_shots} shot 2 orang`);
    }
  }
  return tags.join(' · ');
}

$('back').onclick = () => show('history');
$('s-folder').onclick = () => K.openPath($('s-folder').dataset.path);
$('s-cancel').onclick = async () => {
  const sid = PROC_SID || current; if (!sid) return;
  // Tombol tidak pernah dikunci — klik ulang selalu mengirim permintaan batal.
  // Backend memaksa status "Dibatalkan" setelah 10 dtk bila proses belum berhenti.
  try {
    await api(`/sessions/${sid}/cancel`, { method: 'POST' });
    toast('Membatalkan…');
  } catch (e) { toast(e.message, true); }
};
$('s-retry').onclick = async () => {
  const sid = PROC_SID || current; if (!sid) return;
  try { await api(`/sessions/${sid}/retry`, { method: 'POST' }); RUN.start = null; scheduleRender(); pollActive(); } catch (e) { toast(e.message, true); }
};
$('s-render').onclick = async () => {
  try { await api(`/sessions/${current}/render-all`, { method: 'POST' }); RUN.start = null; scheduleRender(); pollActive(); } catch (e) { toast(e.message, true); }
};

// ---------- indikator proses di sidebar ----------

let activeTimer = null;
let ACTIVE_ID = null;
const AJ_C = 2 * Math.PI * 31; // keliling lingkaran r=31
async function pollActive() {
  clearTimeout(activeTimer);
  let data = { jobs: [] };
  try { data = await api('/active'); } catch { /* abaikan */ }
  const box = $('active-job');
  const jobs = data.jobs || [];
  box.classList.toggle('hidden', !jobs.length);
  ACTIVE_ID = jobs.length ? jobs[0].id : null;
  if (jobs.length) {
    const pct = Math.max(0, Math.min(100, Math.round(data.percent || 0)));
    const fg = $('aj-ring-fg');
    fg.style.strokeDasharray = `${AJ_C}`;
    fg.style.strokeDashoffset = `${AJ_C * (1 - pct / 100)}`;
    $('aj-pct').textContent = `${pct}%`;
    const finished = jobs.filter((j) => (j.overall || 0) >= 100).length;
    const still = jobs.length - finished;
    $('aj-sub').textContent = still > 0
      ? `Memproses ${finished} / ${jobs.length} video`
      : `${pct}% Selesai`;
    box.onclick = () => show('process');
    activeTimer = setTimeout(pollActive, 1000);
  } else if (document.querySelector('#view-history.on')) {
    // batch selesai -> segarkan tab Berhasil/Gagal (dedupe backend sudah jalan)
    loadHistory();
  }
}

// ---------- history ----------

function statusChip(s) {
  if (RUNNING.includes(s.stage)) return el('span', { class: 'st run' }, 'Sedang diproses');
  if (s.stage === 'done') return el('span', { class: 'st done' }, `Selesai · ${s.done_count} klip`);
  if (s.stage === 'error') return el('span', { class: 'st error', title: s.error || '' }, 'Gagal');
  if (s.stage === 'cancelled') return el('span', { class: 'st cancelled' }, 'Dibatalkan');
  return el('span', { class: 'st' }, s.stage);
}

// ---------- Hasil video: tab Berhasil / Gagal ----------

const HV = { tab: 'ok', sessions: [], pendingRetry: new Set(), clips: {} };
const hvIsFail = (s) => ['error', 'cancelled'].includes(s.stage);
function ytVideoId(u) {
  const m = String(u || '').match(/(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|live\/|embed\/)|youtu\.be\/|studio\.youtube\.com\/video\/)([\w-]{11})/);
  return m ? m[1] : '';
}

function hvBindTabs() {
  const ref = $('hv-refresh');
  if (ref && !ref._hvBound) {
    ref._hvBound = true;
    ref.onclick = async () => {
      ref.disabled = true;
      const old = ref.textContent;
      ref.textContent = 'Memindai...';
      try {
        const outDir = ($('outdir') && ($('outdir').title || $('outdir').textContent || '').trim())
          || (() => { try { return localStorage.getItem('klipku_output_dir') || ''; } catch { return ''; } })();
        const r = await api('/api/videos/sync', { method: 'POST', body: { output_dir: outDir || undefined } });
        const n = (r && (r.touched || (r.completed || []).length || r.promoted)) || 0;
        const extra = r && r.removed_failed ? `, ${r.removed_failed} entri Gagal dibersihkan` : '';
        toast(n ? `Daftar hasil video diperbarui (${n} proyek disinkronkan${extra}).` : `Daftar hasil video diperbarui${extra}.`);
      } catch (e) {
        toast(e.message, true);
      } finally {
        ref.disabled = false;
        ref.textContent = old || '↻ Perbarui';
      }
      loadHistory();
    };
  }
  document.querySelectorAll('.hv-tabs [data-hv]').forEach((b) => {
    if (b._hvBound) return;
    b._hvBound = true;
    b.onclick = () => {
      HV.tab = b.dataset.hv;
      document.querySelectorAll('.hv-tabs [data-hv]').forEach((x) => {
        const on = x === b;
        x.classList.toggle('on', on);
        x.setAttribute('aria-selected', String(on));
      });
      renderHistoryList();
    };
  });
  const del = $('hv-del-fail');
  if (del && !del._hvBound) {
    del._hvBound = true;
    del.onclick = async () => {
      const fails = HV.sessions.filter(hvIsFail);
      if (!fails.length) return;
      if (!confirm(`Hapus ${fails.length} proses gagal dari daftar?`)) return;
      for (const s of fails) {
        try { await api(`/sessions/${s.id}`, { method: 'DELETE' }); } catch { /* lanjut */ }
      }
      toast(`${fails.length} proses gagal dihapus.`);
      loadHistory();
    };
  }
}

// Kolom hasil video: judul sesi di atas, klip momen jejer ke kanan (scroll horizontal)
function hvSessionCol(s) {
  const when = new Date(s.created_at).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const del = el('button', {
    class: 'ghost sm', 'aria-label': 'Hapus sesi',
    onclick: async (ev) => {
      ev.stopPropagation();
      if (!confirm('Hapus sesi ini dari Hasil video? File klip yang sudah jadi tetap ada di folder hasil.')) return;
      await api(`/sessions/${s.id}`, { method: 'DELETE' });
      loadHistory();
    },
  }, 'Hapus');
  const head = el('div', { class: 'hv-col-head' },
    el('div', { class: 'min0' },
      el('div', { class: 'hv-col-title', title: `${s.title || s.source_url || ''} — klik untuk edit`,
        role: 'button', tabindex: '0', onclick: () => openEdit(s.id),
        onkeydown: (ev) => { if (ev.key === 'Enter') openEdit(s.id); } },
        s.title || s.source_url || s.source_path || 'Tanpa judul'),
      el('div', { class: 'hint' },
        [when, s.duration_s ? `video ${fmtDur(s.duration_s)}` : null,
         `${s.done_count || 0} klip`].filter(Boolean).join(' · '))),
    statusChip(s),
    el('button', { class: 'primary hv-edit-btn', onclick: () => openEdit(s.id) }, 'Edit'),
    el('button', { class: 'ghost sm', onclick: () => openSession(s.id) }, 'Detail'),
    del);
  const clipsBox = el('div', { class: 'hv-clips' });
  const fill = () => {
    const clips = HV.clips[s.id];
    clipsBox.innerHTML = '';
    if (!clips) { clipsBox.append(el('p', { class: 'hint' }, 'Memuat klip…')); return; }
    if (!clips.length) { clipsBox.append(el('p', { class: 'hint' }, 'Belum ada klip.')); return; }
    const running = RUNNING.includes(s.stage);
    for (const c of clips) clipsBox.append(clipCard(c, running));
  };
  fill();
  if (!(s.id in HV.clips)) {
    api(`/sessions/${s.id}`)
      .then((d) => { HV.clips[s.id] = d.clips || []; fill(); })
      .catch(() => { HV.clips[s.id] = []; fill(); });
  }
  return el('div', { class: 'hv-col' }, head, clipsBox);
}

function renderHistoryList() {
  const box = $('history-list');
  box.innerHTML = '';
  const fails = HV.sessions.filter(hvIsFail);
  const oks = HV.sessions.filter((s) => !hvIsFail(s));
  const on = HV.tab === 'fail' ? fails : oks;
  const okN = $('hv-ok-n'); if (okN) okN.textContent = String(oks.length);
  const fN = $('hv-fail-n'); if (fN) fN.textContent = String(fails.length);
  const delAll = $('hv-del-fail');
  if (delAll) delAll.classList.toggle('hidden', !fails.length);
  if (!on.length) {
    box.append(el('div', { class: 'empty' }, el('p', {},
      HV.tab === 'fail' ? 'Tidak ada proses yang gagal' : 'Belum ada video yang berhasil diproses'),
      HV.tab === 'ok' ? el('button', { class: 'primary', onclick: () => show('create') }, 'Buat klip pertama') : null));
    return;
  }
  for (const s of on) {
    if (!hvIsFail(s)) { box.append(hvSessionCol(s)); continue; }
    const img = s.cover_clip ? el('img', { src: media(`/clips/${s.cover_clip}/thumb`), alt: '' }) : el('div', { class: 'noimg' });
    const del = el('button', {
      class: 'ghost sm', 'aria-label': 'Hapus sesi',
      onclick: async (ev) => {
        ev.stopPropagation();
        if (!confirm('Hapus sesi ini dari Hasil video? File klip yang sudah jadi tetap ada di folder hasil.')) return;
        await api(`/sessions/${s.id}`, { method: 'DELETE' });
        loadHistory();
      },
    }, 'Hapus');
    const when = new Date(s.created_at).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const acts = [del];
    if (hvIsFail(s)) {
      const busy = HV.pendingRetry.has(s.id);
      acts.unshift(el('button', {
        class: 'primary sm', type: 'button', disabled: busy,
        onclick: async (ev) => {
          ev.stopPropagation();
          const btn = ev.currentTarget;
          if (btn.disabled || HV.pendingRetry.has(s.id)) return;
          HV.pendingRetry.add(s.id);
          btn.disabled = true;
          const oldTxt = btn.textContent;
          btn.textContent = 'Memproses...';
          const vid = ytVideoId(s.source_url);
          const tkey = String(s.title || '').trim().toLowerCase();
          const sameSrc = (x) => hvIsFail(x) && x.id !== s.id && (
            (vid && ytVideoId(x.source_url) === vid) ||
            (tkey.length >= 10 && String(x.title || '').trim().toLowerCase() === tkey));
          try {
            // hapus catatan gagal kembar (video_id / judul sama) di backend dulu
            try {
              await api('/api/history/delete', {
                method: 'POST',
                body: { video_id: vid || undefined, url: s.source_url || undefined,
                        title: s.title || undefined, exclude_id: s.id },
              });
            } catch { /* gagal hapus kembar tidak membatalkan retry */ }
            // retry-fresh: sesi gagal dihapus permanen dari DB, sesi baru dibuat
            const ns = await api(`/sessions/${s.id}/retry-fresh`, { method: 'POST' });
            HV.pendingRetry.delete(s.id);
            // buang item yang diklik + semua catatan gagal kembar untuk sumber sama
            HV.sessions = HV.sessions.filter((x) => x.id !== s.id && !sameSrc(x));
            if (ns && ns.id) HV.sessions.unshift(ns);
            renderHistoryList();
            toast('Proses diulang — dipantau di halaman Proses.');
            show('process');
            pollActive();
          } catch (e) {
            HV.pendingRetry.delete(s.id);
            btn.disabled = false;
            btn.textContent = oldTxt;
            toast(e.message, true);
          }
        },
      }, busy ? 'Memproses...' : 'Coba Lagi'));
    }
    const meta = el('div', { class: 'meta' },
      el('div', { class: 't' }, s.title || s.source_url || s.source_path || 'Tanpa judul'),
      el('div', { class: 'hint' }, [when, s.duration_s ? `video ${fmtDur(s.duration_s)}` : null,
        hvIsFail(s) && s.error ? String(s.error).slice(0, 80) : null].filter(Boolean).join(' · ')));
    const openItem = () => (hvIsFail(s) ? openSession(s.id) : openEdit(s.id));
    box.append(el('div', { class: 'item', role: 'button', tabindex: '0', onclick: openItem,
      onkeydown: (ev) => { if (ev.key === 'Enter') openItem(); } },
      img, meta, statusChip(s), ...acts));
  }
}

let HIST_TIMER = null;
let HIST_SIG = '';

async function loadHistory() {
  hvBindTabs();
  try {
    const data = await api('/sessions?limit=100');
    HV.sessions = data.sessions || [];
    HV.clips = {};
    HIST_SIG = HV.sessions.map((s) => `${s.id}:${s.updated_at || ''}`).join('|');
  } catch (e) { return toast(e.message, true); }
  renderHistoryList();
}

// Refresh ringan tiap 10 dtk selama di halaman Hasil video: hanya render ulang
// bila ada sesi baru/berubah — hasil terbaru selalu muncul di urutan atas.
async function loadHistorySoft() {
  try {
    const data = await api('/sessions?limit=100');
    const sig = (data.sessions || []).map((s) => `${s.id}:${s.updated_at || ''}`).join('|');
    if (sig === HIST_SIG) return;
    HIST_SIG = sig;
    HV.sessions = data.sessions || [];
    HV.clips = {};
    renderHistoryList();
  } catch { /* abaikan — coba lagi siklus berikutnya */ }
}

// ---------- Edit: studio 3 zona — strip thumbnail, preview utama, panel kontrol + cover ----------

const EDT = {
  sid: null, session: null, clips: [], active: null, frameWH: null,
  format: 'template916', face: true, subs: true, styleId: null,
  uniTpl: '', uniTpls: [], customStyleId: null,
  hookSec: 3, trans: 'fade', sound: 'none',
  people: 2, blurLv: 20, gameSwap: false,
  th: { top: null, bottom: null },
  thPos: { top: { x: 0, y: 0 }, bottom: { x: 0, y: 0 } },
  titlePos: { x: 0, y: 0 },
  genTitle: null, titleHistory: [],
  faceCands: [], facesKey: '', facesSid: null, facesDone: false,
};

function pauseAllEditVideos() {
  document.querySelectorAll('#view-edit video, #view-edit audio').forEach((m) => {
    try { m.pause(); } catch { /* abaikan */ }
  });
}

async function openEdit(sid, clipId) {
  let s;
  try { s = await api(`/sessions/${sid}`); } catch (e) { return toast(e.message, true); }
  EDT.sid = sid;
  EDT.session = s;
  EDT.clips = s.clips || [];
  EDT.customStyleId = null;
  const done = EDT.clips.filter((c) => c.status === 'done');
  const ref = done[0] || EDT.clips[0];
  if (ref) {
    EDT.format = ref.format || 'template916';
    EDT.face = !!ref.face_tracking;
    EDT.subs = !!ref.subtitle_on;
    EDT.styleId = ref.caption_style_id || null;
  }
  const want = clipId && EDT.clips.find((x) => x.id === clipId);
  EDT.active = (want || done[0] || EDT.clips[0] || {}).id || null;
  EDT.uniTpl = '';
  try {
    const fo = JSON.parse((ref && ref.format_options) || '{}');
    const fopts = fo[EDT.format] || {};
    EDT.uniTpl = fopts.uni_template || '';
    EDT.people = [2, 3, 4].includes(+fopts.people) ? +fopts.people : 2;
    EDT.blurLv = +fopts.blur > 0 ? +fopts.blur : 20;
  } catch { /* abaikan */ }
  try { EDT.gameSwap = !!(JSON.parse((ref && ref.gaming_crop) || '{}').swap); } catch { EDT.gameSwap = false; }
  if (!STYLES.length) await loadStyles();
  EDT.sessTitle = s.title || s.source_url || '';
  EDT.sessDims = s.width && s.height ? `${s.width}×${s.height}` : '';
  const st = $('edt-src-title');
  if (st) { st.textContent = s.title || s.source_url || 'Video sumber'; st.title = st.textContent; }
  edtHeadSync();
  show('edit');
  renderEditStrip();
  edtLoadVideo();
  edtControlsSync();
  edtThOnClip();
  edtFacesLoad();
}

function edtActive() { return EDT.clips.find((c) => c.id === EDT.active) || null; }
function edtHeadSync() {
  const c = edtActive();
  const t = $('edt-title');
  if (t) { t.textContent = c ? (c.hook_title || `Klip #${c.rank}`) : 'Edit'; t.title = t.textContent; }
  const bt = $('edt-big-title');
  if (bt) { bt.textContent = c ? (c.hook_title || `Klip #${c.rank}`) : (EDT.sessTitle || 'Edit'); bt.title = bt.textContent; }
  const bs = $('edt-big-sub');
  if (bs) bs.textContent = [EDT.sessTitle, EDT.sessDims,
    `${EDT.clips.filter((x) => x.status === 'done').length} klip siap`]
    .filter(Boolean).join(' · ');
  const m = $('edt-meta');
  if (m) m.textContent = [EDT.sessTitle, EDT.sessDims,
    `${EDT.clips.filter((x) => x.status === 'done').length} klip siap`]
    .filter(Boolean).join(' · ');
}
// klip 'done' atau 'failed' yang masih punya file output bisa dipilih & dirender ulang
function edtClipReady(c) { return !!c && (c.status === 'done' || (c.status === 'failed' && !!c.output_path)); }

function edtClipDur(c) {
  const segs = clipSegs(c);
  return segs.length ? segs.reduce((a, x) => a + (Number(x.e) - Number(x.s)), 0) : (c.end_s - c.start_s);
}

function renderEditStrip() {
  const box = $('edt-strip');
  if (!box) return;
  box.innerHTML = '';
  if (!EDT.clips.length) {
    box.append(el('p', { class: 'hint' }, 'Proyek ini belum punya klip.'));
    return;
  }
  for (const c of EDT.clips) {
    const pick = () => {
      if (EDT.active === c.id) return;
      const v = $('edt-video'); if (v) v.pause();
      const rv = $('edt-result'); if (rv) rv.pause();
      EDT.active = c.id;
      edtHeadSync();
      renderEditStrip();
      edtStripCenter(true);
      edtLoadVideo();
      edtPreviewSync();
      edtThOnClip();
      edtFacesLoad();
    };
    const card = el('div', {
      class: `edt-pick${EDT.active === c.id ? ' on' : ''}${c.status === 'done' ? '' : ' off'}`,
      role: 'button', tabindex: '0', title: c.hook_title || '', onclick: pick,
      onkeydown: (ev) => { if (ev.key === 'Enter') pick(); },
    });
    const thumbBox = el('div', { class: 'edt-pick-thumb' });
    if (c.status === 'done') {
      thumbBox.append(el('img', {
        src: `${media(`/clips/${c.id}/thumb`)}&v=${encodeURIComponent(c.updated_at || '')}`,
        alt: '', loading: 'lazy',
      }));
    } else {
      thumbBox.append(el('div', { class: 'edt-pick-ph' },
        { failed: 'Render gagal', rendering: 'Render…', tracking: 'Analisis…', cancelled: 'Batal' }[c.status] || 'Belum siap'));
    }
    thumbBox.append(el('span', { class: 'edt-pick-title' }, c.hook_title || `Klip #${c.rank}`));
    card.append(thumbBox);
    card.append(el('div', { class: 'edt-pick-meta' },
      el('span', { class: 'edt-clip-rank' }, `#${c.rank}`),
      /pengisi otomatis/i.test(c.reason || '') ? el('span', { class: 'hint auto-badge' }, 'Otomatis') : null,
      c.needs_review ? el('span', { class: 'hint review-badge', title: 'Mode otomatis: skor rendah / hasil coba ulang / pengisi heatmap — periksa sebelum upload' }, 'Perlu dicek') : null,
      c.title_pending ? el('span', { class: 'hint tp-badge', title: 'Judul belum dipoles AI (kuota habis) — klik "Buat ulang dengan AI" di kolom judul' }, 'Judul mentah') : null,
      el('span', { class: 'hint' }, `${Math.round(edtClipDur(c))} dtk`)));
    box.append(card);
  }
  renderClipPanels();
  edtStripCenter();
  requestAnimationFrame(edtStripFocus);
  box.querySelectorAll('.edt-pick-thumb img').forEach((im) => {
    if (!im.complete) im.addEventListener('load', () => { edtStripCenter(); edtStripFocus(); }, { once: true });
  });
}

function edtStripCenter(smooth) {
  const box = $('edt-strip');
  if (!box) return;
  const on = box.querySelector('.edt-pick.on');
  if (!on) return;
  const r = on.getBoundingClientRect();
  const s = box.getBoundingClientRect();
  const target = box.scrollTop + (r.top + r.height / 2) - (s.top + s.height / 2);
  box.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' });
}

function edtStripFocus() {
  const box = $('edt-strip');
  if (!box) return;
  const s = box.getBoundingClientRect();
  const mid = s.top + s.height / 2;
  const half = s.height / 2 || 1;
  box.querySelectorAll('.edt-pick').forEach((card) => {
    const r = card.getBoundingClientRect();
    const d = Math.abs(r.top + r.height / 2 - mid) / half;
    const sc = Math.max(0.5, 1.1 - d * 0.6);
    card.style.transform = `scale(${sc.toFixed(3)})`;
    card.style.zIndex = sc > 0.88 ? '3' : '1';
    card.classList.toggle('focus', sc > 0.88);
  });
}

(function () {
  const box = $('edt-strip');
  if (!box) return;
  let tick = false;
  box.addEventListener('scroll', () => {
    if (tick) return;
    tick = true;
    requestAnimationFrame(() => { tick = false; edtStripFocus(); });
  });
})();

// Format output: cover-flow — item di bawah mouse tampil besar, lainnya kecil
function edtFmtMouseFocus(ev) {
  const box = $('edt-format');
  if (!box) return;
  const mx = ev.clientX, my = ev.clientY;
  box.querySelectorAll('button').forEach((b) => {
    const r = b.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const d = Math.hypot(mx - cx, my - cy) / 140;
    const sc = Math.max(0.6, 1.22 - d);
    b.style.transform = `scale(${sc.toFixed(3)})`;
    b.style.zIndex = sc > 1 ? '3' : '1';
    b.classList.toggle('focus', sc > 1.05);
  });
}

function edtFmtMouseReset() {
  const box = $('edt-format');
  if (!box) return;
  box.querySelectorAll('button').forEach((b) => {
    b.style.transform = '';
    b.style.zIndex = '';
    b.classList.remove('focus');
  });
}

(function () {
  const box = $('edt-format');
  if (!box) return;
  let tick = false;
  box.addEventListener('mousemove', (ev) => {
    if (tick) return;
    tick = true;
    requestAnimationFrame(() => { tick = false; edtFmtMouseFocus(ev); });
  });
  box.addEventListener('mouseleave', edtFmtMouseReset);
})();

function edtLoadVideo() {
  const c = edtActive();
  const v = $('edt-video');
  if (!v) return;
  v.pause();
  EDT.frameWH = null;
  edtFrameRatioApply();
  if (!edtClipReady(c)) {
    v.removeAttribute('src');
    try { v.load(); } catch { /* abaikan */ }
    const sh = $('edt-stage-hint');
    if (sh) sh.textContent = 'Pilih klip di atas untuk memuat preview.';
    return;
  }
  v.src = `${media(`/clips/${c.id}/video`)}&v=${encodeURIComponent(c.updated_at || '')}`;
  const sh2 = $('edt-stage-hint');
  if (sh2) sh2.textContent = `Klip #${c.rank} — ${c.hook_title || ''}`;
}

const EDT_FMT_CLS = {
  face916: 'f-face', template916: 'f-tpl', gaming916: 'f-gaming',
  blurbg916: 'f-blur', square: 'f-square', landscape: 'f-land',
  original: 'f-land',
};
const EDT_FMT_TAG = {
  gaming916: 'GAMING', blurbg916: 'BLUR BG', template916: 'TEMPLATE',
  face916: 'FACE 9:16', square: 'SQUARE', landscape: 'LANDSCAPE', original: 'ASLI',
};

function _bg(elm, url, extraCls) {
  if (!elm) return;
  elm.classList.toggle('hidden', !url);
  if (extraCls) elm.classList.toggle(extraCls, !!url);
  if (url) {
    if (elm.dataset.src !== url) { elm.src = url; elm.dataset.src = url; }
  } else {
    elm.removeAttribute('src');
    delete elm.dataset.src;
  }
}

function edtFrameRatioApply() {
  const frame = $('edt-frame');
  if (!frame) return;
  frame.style.aspectRatio = '16 / 9';
  frame.style.width = 'min(100%, 300px)';
}

function edtPreviewSync() {
  const frame = $('edt-frame');
  if (!frame || !EDT.sid) return;
  frame.className = `edt-frame ${EDT_FMT_CLS[EDT.format] || 'f-face'}`;
  edtFrameRatioApply();
  scheduleEditSave();
}

(function () {
  const v = $('edt-video');
  if (!v) return;
  v.addEventListener('loadedmetadata', () => {
    if (v.videoWidth && v.videoHeight) {
      EDT.frameWH = { w: v.videoWidth, h: v.videoHeight };
      edtFrameRatioApply();
    }
  });
  v.addEventListener('emptied', () => { EDT.frameWH = null; edtFrameRatioApply(); });
})();

function edtFeatSync() {
  const f = EDT.format;
  const show = (id, on) => { const n = $(id); if (n) n.classList.toggle('hidden', !on); };
  show('edt-p-template', f === 'template916' || f === 'square');
  show('edt-feat-face916', f === 'face916');
  show('edt-feat-blur916', f === 'blurbg916');
  show('edt-feat-gaming916', f === 'gaming916');
}

const edtFmt = choice('edt-format', (v) => { EDT.format = v; edtFeatSync(); edtTplRender(); edtPreviewSync(); });
$('edt-face').addEventListener('change', () => { EDT.face = $('edt-face').checked; edtPreviewSync(); });
$('edt-subs').addEventListener('change', () => { EDT.subs = $('edt-subs').checked; edtPreviewSync(); });
$('edt-gameswap').addEventListener('change', () => { EDT.gameSwap = $('edt-gameswap').checked; edtPreviewSync(); });
function edtSegPick(id, fn) {
  const box = $(id);
  if (!box) return;
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    [...box.children].forEach((x) => {
      const on = x === b;
      x.classList.toggle('on', on);
      x.setAttribute('aria-checked', String(on));
    });
    fn(b.dataset.v);
  });
}
edtSegPick('edt-people', (v) => { EDT.people = Math.min(4, Math.max(2, +v || 2)); edtPreviewSync(); });
edtSegPick('edt-blur', (v) => { EDT.blurLv = Math.min(48, Math.max(2, +v || 20)); edtPreviewSync(); });
edtFeatSync();
$('edt-tr-on').addEventListener('change', () => { $('edt-sub-lang').disabled = !$('edt-tr-on').checked; });
$('edt-sub-lang').disabled = true;
['edt-sub-font', 'edt-sub-size', 'edt-sub-color'].forEach((id) => {
  const n = $(id);
  if (n) n.addEventListener('input', edtPreviewSync);
});

const TPL_COLOR_HEX = {
  'abu abu': '#9aa0a6', biru: '#3b82f6', 'biru tua': '#1d4ed8',
  hijau: '#22c55e', 'hijau tua': '#15803d', hitam: '#111827',
  kuning: '#eab308', 'kuning tua': '#a16207', merah: '#ef4444', 'merah tua': '#b91c1c',
};

function edtTplBtn(id, name, img) {
  const b = el('button', { class: 'edt-tpl', type: 'button', role: 'radio', 'aria-checked': 'false', title: name || id || 'Template' });
  b.dataset.tpl = id || '';
  if (img) b.append(el('img', { src: img, alt: name || '', loading: 'lazy' }));
  b.append(el('span', {}, (name || '').slice(0, 14)));
  b.onclick = () => {
    // klik lagi pada template aktif = lepas pilihan
    EDT.uniTpl = (EDT.uniTpl === (id || '') && id) ? '' : (id || '');
    edtTplRender();
    edtPreviewSync();
  };
  return b;
}

function edtTplGroup(color, items) {
  const g = el('div', { class: 'tpl-group' });
  const hex = TPL_COLOR_HEX[color.toLowerCase()] ||
    `hsl(${[...color].reduce((a, ch) => a + ch.charCodeAt(0) * 37, 0) % 360} 60% 55%)`;
  g.append(el('div', { class: 'tpl-group-lbl' },
    el('i', { style: `background:${hex}` }), color));
  const row = el('div', { class: 'tpl-group-row' });
  items.forEach((t) => row.append(edtTplBtn(t.id, t.label, media(`/templates/universal/${encodeURIComponent(t.id)}/file`))));
  g.append(row);
  return g;
}

async function edtTplRender() {
  const grid = $('edt-tpl-grid');
  if (!grid) return;
  grid.innerHTML = '';
  // template universal hanya untuk format bingkai 9:16 / kotak
  const TPL_OK = ['template916', 'square'];
  if (TPL_OK.includes(EDT.format)) {
    if (!EDT.uniTpls.length) {
      try { EDT.uniTpls = (await api('/templates/universal')).templates || []; } catch { EDT.uniTpls = []; }
    }
    // kelompokkan per warna: "template abu abu 1" -> warna "abu abu", gaya "1"
    const groups = new Map();
    for (const t of EDT.uniTpls) {
      const stem = (t.name || t.id || '').replace(/\.[a-z]+$/i, '');
      const m = /^template\s+(.+?)\s+(\d+)$/i.exec(stem);
      const color = m ? m[1].trim() : 'Lainnya';
      const style = m ? `#${+m[2]}` : stem.slice(0, 12);
      if (!groups.has(color)) groups.set(color, []);
      groups.get(color).push({ id: t.id, label: style, num: m ? +m[2] : 999 });
    }
    [...groups.keys()].sort((a, b) => a.localeCompare(b, 'id')).forEach((color) => {
      const items = groups.get(color).sort((a, b) => a.num - b.num);
      grid.append(edtTplGroup(color, items));
    });
    if (!groups.size) grid.append(el('p', { class: 'hint' }, 'Belum ada template.'));
  } else {
    grid.append(el('p', { class: 'hint' }, 'Template 9:16 tidak tersedia untuk format ini.'));
  }
  [...grid.querySelectorAll('.edt-tpl')].forEach((c) => {
    const on = (c.dataset.tpl || '') === EDT.uniTpl;
    c.classList.toggle('on', on);
    c.setAttribute('aria-checked', String(on));
  });
  edtPreviewSync();
}

function edtPresetsRender() {
  const box = $('edt-presets');
  if (!box) return;
  box.innerHTML = '';
  for (const st of STYLES.filter((x) => x.id !== '__draft')) {
    box.append(presetButton(st, st.id === EDT.styleId, () => {
      EDT.styleId = st.id;
      EDT.customStyleId = null;
      edtSubOptsSync(st);
      edtPresetsRender();
      edtPreviewSync();
    }));
  }
}

function edtSubOptsSync(st) {
  const font = $('edt-sub-font');
  if (font && st) {
    const cur = font.value;
    font.innerHTML = '<option value="">— Font preset —</option>';
    FONTS.forEach((n) => font.append(el('option', { value: n }, n)));
    font.value = cur || '';
  }
  if (st) {
    $('edt-sub-size').placeholder = `Preset: ${st.font_size}`;
    $('edt-sub-color').value = String(st.color || '#FFFFFF').toLowerCase();
  }
}

function edtControlsSync() {
  if (!EDT.sid) return;
  edtFmt.set(EDT.format);
  $('edt-face').checked = EDT.face;
  $('edt-subs').checked = EDT.subs;
  const gs = $('edt-gameswap');
  if (gs) gs.checked = EDT.gameSwap;
  const pp = $('edt-people');
  if (pp) [...pp.children].forEach((x) => {
    const on = +x.dataset.v === EDT.people;
    x.classList.toggle('on', on);
    x.setAttribute('aria-checked', String(on));
  });
  const bl = $('edt-blur');
  if (bl) [...bl.children].forEach((x) => {
    const on = Math.abs(+x.dataset.v - EDT.blurLv) < 0.01;
    x.classList.toggle('on', on);
    x.setAttribute('aria-checked', String(on));
  });
  edtFeatSync();
  edtPresetsRender();
  edtSubOptsSync(STYLES.find((x) => x.id === EDT.styleId) || STYLES[0]);
  $('edt-sub-lang').value = '';
  edtTplRender();
  edtPreviewSync();
}

async function edtPutThumb(blob) {
  const c = edtActive();
  if (!edtClipReady(c)) return toast('Pilih klip selesai dulu.', true);
  const res = await fetch(`${B.url}/clips/${c.id}/thumbnail`, {
    method: 'PUT', headers: { 'X-Klipku-Token': B.token }, body: blob,
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.detail || `HTTP ${res.status}`);
  toast('Thumbnail tersimpan ke klip.');
}

// ---------- Edit: kanvas thumbnail hook 9:16 + artis + render gabungan ----------

function edtThTitle() {
  const man = ($('edt-manual-title') && $('edt-manual-title').value || '').trim();
  const c = edtActive();
  return man || EDT.genTitle || (c && c.hook_title) || '';
}

function edtSlotSync() {
  for (const [which, imgId, btnId, nameId, dflt] of [
    ['top', 'edt-slot-top-img', 'edt-slot-top-x', 'edt-slot-top-name', 'Wajah Atas'],
    ['bottom', 'edt-slot-bot-img', 'edt-slot-bot-x', 'edt-slot-bot-name', 'Wajah Bawah']]) {
    const f = EDT.th[which];
    const img = $(imgId);
    const btn = $(btnId);
    const nm = $(nameId);
    if (img) {
      if (f && f.img) { img.src = f.thumb || ''; img.classList.remove('hidden'); }
      else { img.removeAttribute('src'); img.classList.add('hidden'); }
    }
    if (nm) nm.textContent = f && f.name ? f.name : dflt;
    if (btn) btn.classList.toggle('hidden', !(f && f.img));
  }
  edtThDraw();
  scheduleEditSave();
}

function edtThDraw(cv) {
  cv = cv || $('edt-th-canvas');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.fillStyle = '#0B0F17';
  ctx.fillRect(0, 0, W, H);
  const seam = H * 0.5;
  const F = H * 0.08; // setengah bandwidth feather (~76px pada kanvas 960)
  const f1 = EDT.th.top;
  const f2 = EDT.th.bottom;
  const p1 = EDT.thPos.top || { x: 0, y: 0 };
  const p2 = EDT.thPos.bottom || { x: 0, y: 0 };
  const mkLayer = (fn) => {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    fn(c.getContext('2d'));
    return c;
  };
  const feather = (c, a0, a1) => {
    const g = c.getContext('2d');
    g.globalCompositeOperation = 'destination-in';
    const gr = g.createLinearGradient(0, seam - F, 0, seam + F);
    gr.addColorStop(0, `rgba(0,0,0,${a0})`);
    gr.addColorStop(1, `rgba(0,0,0,${a1})`);
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over';
  };
  // lapisan atas: solid -> fade-out melintasi pita feather di sekitar seam
  const topC = mkLayer((g) => {
    if (f1 && f1.img) coverDrawOff(g, f1.img, 0, -F * 0.5, W, seam + F * 1.5, p1.x / 100 * W, p1.y / 100 * H);
    else { g.fillStyle = '#111827'; g.fillRect(0, 0, W, seam + F * 1.5); }
  });
  feather(topC, 1, 0);
  // lapisan bawah: fade-in -> solid melintasi pita feather yang sama
  const botC = mkLayer((g) => {
    if (f2 && f2.img) coverDrawOff(g, f2.img, 0, seam - F, W, H - seam + F * 1.5, p2.x / 100 * W, p2.y / 100 * H);
    else { g.fillStyle = '#111827'; g.fillRect(0, seam - F, W, H - seam + F * 1.5); }
  });
  feather(botC, 0, 1);
  ctx.drawImage(topC, 0, 0);
  ctx.drawImage(botC, 0, 0);
  const tp = EDT.titlePos || { x: 0, y: 0 };
  const tdx = tp.x / 100 * W, tdy = tp.y / 100 * H;
  const title = edtThTitle();
  if (title) {
    ensureFont('Poppins');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const maxW = W * 0.9;
    const words = title.toUpperCase().split(/\s+/).filter(Boolean);
    let size = Math.min(H * 0.055, 64), lines = [];
    for (; size >= 18; size -= 2) {
      ctx.font = `800 ${size}px "Poppins", sans-serif`;
      lines = [];
      let cur = '';
      for (const w of words) {
        const t = cur ? `${cur} ${w}` : w;
        if (!cur || ctx.measureText(t).width <= maxW) cur = t;
        else { lines.push(cur); cur = w; }
      }
      if (cur) lines.push(cur);
      if (lines.length <= 3 || size <= 20) break;
    }
    ctx.font = `800 ${size}px "Poppins", sans-serif`;
    // gradasi putih -> kuning cerah + garis tepi hitam tebal (gaya thumbnail viral)
    const grad = ctx.createLinearGradient(0, seam - size, 0, seam + size * lines.length);
    grad.addColorStop(0, '#FFFFFF');
    grad.addColorStop(1, '#FFE600');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = Math.max(4, size * 0.16);
    ctx.lineJoin = 'round';
    const lineH = size * 1.12;
    let y = seam - ((lines.length - 1) * lineH) / 2 + tdy;
    for (const ln of lines) {
      ctx.strokeText(ln, W / 2 + tdx, y);
      ctx.fillText(ln, W / 2 + tdx, y);
      y += lineH;
    }
  }
}

function edtThOnClip() {
  const c = edtActive();
  EDT.th.top = null;
  EDT.th.bottom = null;
  EDT.thPos.top = { x: 0, y: 0 };
  EDT.thPos.bottom = { x: 0, y: 0 };
  EDT.titlePos = { x: 0, y: 0 };
  EDT.genTitle = null;
  EDT.titleHistory = [];
  edtProgHide();
  EDT.faceCands = [];
  EDT.facesKey = '';
  const mt = $('edt-manual-title');
  if (mt) mt.value = c ? (c.manual_title || '') : '';
  const ai = $('edt-ai-title');
  if (ai) {
    ai.textContent = c ? (c.hook_title || '—') : '—';
    ai.title = c && c.hook_title ? `Judul AI — klik untuk memakai: ${c.hook_title}` : '';
  }
  const TRANS = ['none', 'fade', 'wipeleft', 'slideup', 'zoomin'];
  const SND = ['none', 'pop', 'ding', 'whoosh', 'riser'];
  const hk = $('edt-hook-sec');
  if (hk && c) {
    const hs = c.hook_seconds;
    const hsn = hs == null || hs === '' ? NaN : Math.round(Number(hs));
    hk.value = ['0', '1', '2', '3', '5'].includes(String(hsn)) ? String(hsn) : '3';
  }
  const tr = $('edt-trans');
  if (tr) tr.value = c && TRANS.includes(c.hook_transition) ? c.hook_transition : 'fade';
  const sd = $('edt-sound');
  if (sd) sd.value = c && SND.includes(c.hook_sound) ? c.hook_sound : 'none';
  EDT.hookSec = hk ? (parseFloat(hk.value) || 0) : 3;
  EDT.trans = tr ? tr.value : 'fade';
  EDT.sound = sd ? sd.value : 'none';
  edtSlotSync();
  edtFacesRender();
}

async function edtFacesLoad() {
  const c = edtActive();
  if (!edtClipReady(c)) { EDT.faceCands = []; edtFacesRender(); return; }
  // Semua klip dalam satu sesi berasal dari video sumber yang sama — daftar
  // wajah artis tidak berubah saat berpindah antar klip, jadi cache per sesi.
  if (EDT.facesSid === EDT.sid && EDT.facesDone) { edtFacesRender(); return; }
  if (EDT.facesSid !== EDT.sid) {
    EDT.facesSid = EDT.sid;
    EDT.faceCands = [];
    EDT.facesDone = false;
    EDT.facesAutoDone = false;
  }
  EDT.facesDone = true;
  try {
    const r = await api(`/clips/${c.id}/artists`);
    EDT.faceCands = r.artists || r.faces || [];
  } catch { EDT.faceCands = []; }
  if (!EDT.faceCands.length) {
    // klip tanpa metadata wajah (mis. hasil scan folder) -> deteksi otomatis
    EDT.facesBusy = true;
    edtFacesRender();
    try {
      const r2 = await api('/api/edit/detect-faces', {
        method: 'POST',
        body: {
          clip_id: c.id,
          video_path: c.output_path || '',
          group_title: (EDT.session && EDT.session.title) || c.hook_title || '',
        },
      });
      EDT.faceCands = r2.faces || [];
    } catch { /* biarkan kosong */ }
    EDT.facesBusy = false;
  }
  // isi otomatis slot Atas/Bawah dari 2 wajah terbaik (tetap bisa ditukar manual)
  if (EDT.faceCands.length && !EDT.facesAutoDone) {
    EDT.facesAutoDone = true;
    const taken = (w) => EDT.th[w] && EDT.th[w].t != null ? EDT.th[w].t : null;
    const free = EDT.faceCands.filter((f) => f.t !== taken('top') && f.t !== taken('bottom'));
    if (!EDT.th.top && free[0]) edtSetFace('top', free[0]);
    const still = EDT.faceCands.filter((f) => f.t !== taken('top') && f.t !== taken('bottom'));
    if (!EDT.th.bottom && (still[0] || free[0])) edtSetFace('bottom', still[0] || free[0]);
  }
  edtFacesRender();
}

function edtFaceImgUrl(f) {
  const c = edtActive();
  if (!c) return '';
  const t = Number.isFinite(+f.t) ? Math.max(0, +f.t) : 0;
  let url = `/clips/${c.id}/thumb-frame?at=${t.toFixed(2)}`;
  if (Array.isArray(f.crop) && f.crop.length === 4) url += `&crop=${f.crop.join(',')}`;
  return media(url);
}

function edtFacesRender() {
  const box = $('edt-faces');
  if (!box) return;
  box.innerHTML = '';
  const c = edtActive();
  if (!edtClipReady(c)) {
    box.append(el('p', { class: 'hint' }, 'Pilih klip selesai untuk memuat wajah terdeteksi.'));
    return;
  }
  EDT.faceCands.forEach((f, i) => {
    const card = el('div', { class: 'edt-face-card', role: 'button', tabindex: '0',
      title: `${f.name || 'Artis'} — klik untuk slot Atas`,
      onclick: () => edtSetFace('top', f),
      onkeydown: (ev) => { if (ev.key === 'Enter') edtSetFace('top', f); } },
      el('div', { class: 'fz' },
        el('img', { src: edtFaceImgUrl(f), alt: f.name || '', loading: 'lazy' })),
      el('span', { class: 'edt-face-lbl', role: 'button', tabindex: '0',
        title: 'Klik untuk mengedit nama artis',
        onclick: (ev) => { ev.stopPropagation(); edtRenameFace(f); },
        onkeydown: (ev) => { if (ev.key === 'Enter') { ev.stopPropagation(); edtRenameFace(f); } } },
        f.name || `Wajah ${i + 1}`),
      el('div', { class: 'row gap-s' },
        el('button', { class: 'fz-at', type: 'button', onclick: (ev) => { ev.stopPropagation(); edtSetFace('top', f); } }, 'Atas'),
        el('button', { class: 'fz-bt', type: 'button', onclick: (ev) => { ev.stopPropagation(); edtSetFace('bottom', f); } }, 'Bawah')));
    box.append(card);
  });
  if (!EDT.faceCands.length) {
    box.append(el('p', { class: 'hint' }, EDT.facesBusy
      ? 'Mendeteksi wajah dalam klip...'
      : 'Tidak ada wajah terdeteksi di klip ini — thumbnail otomatis akan memakai frame tengah paling tajam tanpa wajah. Kamu tetap bisa mengisi manual dengan "Ambil frame saat ini".'));
  }
}

function edtRenameFace(f) {
  const cur = f.name || '';
  const nm = prompt('Nama artis/tokoh:', cur);
  if (nm === null) return;
  f.name = nm.trim().slice(0, 40);
  for (const w of ['top', 'bottom']) {
    const s = EDT.th[w];
    if (s && s.t === f.t) s.name = f.name;
  }
  edtFacesRender();
  edtSlotSync();
}

async function edtSetFace(which, f) {
  if (which !== 'top' && which !== 'bottom') return;
  const c = edtActive();
  if (!c || !f) return;
  const t = Number.isFinite(+f.t) ? Math.max(0, +f.t) : 0;
  const cropQ = Array.isArray(f.crop) && f.crop.length === 4 ? `&crop=${f.crop.join(',')}` : '';
  const urls = [
    `/clips/${c.id}/thumb-frame?at=${t.toFixed(2)}${cropQ}`,
    `/clips/${c.id}/thumb-frame?at=${t.toFixed(2)}`,
    `/clips/${c.id}/thumb`,
  ];
  for (const u of urls) {
    try {
      const blob = await (await fetch(media(u))).blob();
      if (!blob || !blob.size) continue;
      const img = await createImageBitmap(blob);
      EDT.th[which] = { img, thumb: media(u), t, crop: f.crop || null, name: f.name || '' };
      edtSlotSync();
      return;
    } catch { /* coba URL cadangan berikutnya */ }
  }
  toast('Frame artis gagal dimuat.', true);
}

$('edt-th-now').onclick = async () => {
  const v = $('edt-video');
  const c = edtActive();
  if (!edtClipReady(c)) return toast('Pilih klip selesai dulu.', true);
  if (!v.videoWidth) return toast('Video belum siap — tunggu beberapa detik.', true);
  try {
    const cv = document.createElement('canvas');
    cv.width = v.videoWidth; cv.height = v.videoHeight;
    cv.getContext('2d').drawImage(v, 0, 0);
    const bmp = await createImageBitmap(cv);
    const slot = !EDT.th.top ? 'top' : !EDT.th.bottom ? 'bottom' : 'top';
    EDT.th[slot] = { img: bmp, thumb: cv.toDataURL('image/jpeg', 0.85), t: v.currentTime || 0, live: true, name: 'Frame Live' };
    edtSlotSync();
    toast(`Frame saat ini dimasukkan ke slot ${slot === 'top' ? 'Atas' : 'Bawah'}.`);
  } catch (e) { toast(e.message, true); }
};

$('edt-slot-top-x').onclick = () => { EDT.th.top = null; edtSlotSync(); };
$('edt-slot-bot-x').onclick = () => { EDT.th.bottom = null; edtSlotSync(); };
$('edt-manual-title').addEventListener('input', edtThDraw);
$('edt-manual-title').addEventListener('change', async () => {
  const c = edtActive();
  if (!c) return;
  const v = ($('edt-manual-title').value || '').trim();
  c.manual_title = v || null;
  try { await api(`/clips/${c.id}`, { method: 'PATCH', body: { manual_title: v } }); }
  catch (e) { toast(e.message, true); }
  renderClipPanels();
});
$('edt-ai-title').onclick = () => {
  const c = edtActive();
  const mt = $('edt-manual-title');
  if (!c || !c.hook_title || !mt) return;
  mt.value = c.hook_title;
  edtThDraw();
};

const EDT_NAME_STOP = new Set(('video klip full live ep episode part resmi baru terbaru viral lagu dangdut sinetron film barat indonesia cerita akhir akhirnya rahasia terungkap terkungkap alasan sebenarnya beginic kompilasi' +
  ' dan yang di ke dari untuk pada dalam lewat dengan tanpa bisa akan sedang sudah belum masih juga atau tapi karena kalau saat ketika namun bahkan agar supaya lagi sekali tidak bukan ada apa siapa mengapa bagaimana kapan dimana kenapa' +
  ' ya ia kita mereka saya kamu dia hati shorts reels tiktok youtube facebook drama skandal kejutan adu domba konfrontasi debat ngamuk skakmat duel panas posko pendukung artis tokoh wajah').split(/\s+/));

function edtExtractNames(text, limit = 8) {
  if (!text) return [];
  const toks = String(text).match(/[A-Z][A-Za-z'’.]{2,}/g) || [];
  const out = [], seen = new Set();
  let i = 0;
  while (i < toks.length && out.length < limit) {
    const w = toks[i].replace(/^['’.]+|['’.]+$/g, '');
    const wl = w.toLowerCase();
    if (wl.length < 3 || EDT_NAME_STOP.has(wl)) { i += 1; continue; }
    const nx = i + 1 < toks.length ? toks[i + 1].replace(/^['’.]+|['’.]+$/g, '') : '';
    const nxl = nx.toLowerCase();
    if (nx && nxl.length >= 3 && !EDT_NAME_STOP.has(nxl)) {
      const pair = `${w} ${nx}`;
      if (!seen.has(pair.toLowerCase())) { seen.add(pair.toLowerCase()); out.push(pair); }
      i += 2;
      continue;
    }
    if (!seen.has(wl)) { seen.add(wl); out.push(w); }
    i += 1;
  }
  return out;
}

function edtRealNames() {
  const c = edtActive();
  const names = [];
  const push = (n) => {
    n = String(n || '').trim();
    if (!n || /^(artis|tokoh|wajah|host|tamu|narasumber|pemain|wasit|pelatih|manajer|pemeran|karakter|figur|pembawa acara|narator)\b/i.test(n) || names.some((x) => x.toLowerCase() === n.toLowerCase())) return;
    names.push(n);
  };
  for (const w of ['top', 'bottom']) {
    const s = EDT.th[w];
    if (s && s.img) push(s.name);
  }
  for (const f of EDT.faceCands) push(f.name);
  if (names.length < 2 && c) {
    const text = `${(EDT.session && EDT.session.title) || ''} ${c.hook_title || ''} ${c.reason || ''}`;
    edtExtractNames(text).forEach(push);
  }
  return names;
}

function edtLocalTitle(c, artists, prev) {
  const A = (artists[0] || 'BINTANG UTAMA').toUpperCase();
  const B = (artists[1] || 'LAWAN UTAMA').toUpperCase();
  const pool = [
    () => `${A} SKAKMAT ${B}?!`,
    () => `${A} NGAMUK BONGKAR AIB ${B}?!`,
    () => `DUEL PANAS ${A} VS ${B}!`,
    () => `${B} TERIMA BALAS TELAK DARI ${A}!`,
    () => `${A} BANTAH TELAK TUDUHAN ${B}?`,
    () => `TERNYATA INI ALASAN SEBENARNYA?!`,
    () => `NGGAK NYANGKA ISINYA BEGINI!`,
    () => `DETIK-DETIK SEMUA PANIK!`,
    () => `RAHASIA ${A} BARU TERUNGKAP?!`,
    () => `AKHIRNYA ${A} BIKIN GEGER!`,
    () => `INI YANG TERJADI SAAT ${A} DIAM?`,
    () => `FAKTA ${A} YANG JARANG ORANG TAHU!`,
  ];
  const ok = pool.filter((fn) => !prev.includes(fn()));
  const fn = ok.length ? ok[Math.floor(Math.random() * ok.length)] : pool[Math.floor(Math.random() * pool.length)];
  return fn().slice(0, 60);
}

async function edtGenerateTitle() {
  const btn = $('btn-generate-title');
  const c = edtActive();
  if (!btn || !c) return;
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '…';
  try {
    const artists = edtRealNames();
    const prev = EDT.titleHistory.slice(-6);
    let title = '';
    try {
      const r = await api('/edit/generate-hook-title', {
        method: 'POST',
        body: {
          clip_id: c.id,
          session_title: (EDT.session && EDT.session.title) || c.hook_title || '',
          artists, previous: prev,
        },
      });
      title = String((r && r.title) || '').trim();
    } catch { /* fallback lokal */ }
    if (!title) title = edtLocalTitle(c, artists, prev);
    let guard = 0;
    while (EDT.titleHistory.includes(title) && guard++ < 10) {
      title = edtLocalTitle(c, artists, [...prev, title]);
    }
    EDT.titleHistory.push(title);
    if (EDT.titleHistory.length > 14) EDT.titleHistory.shift();
    EDT.genTitle = title;
    const ai = $('edt-ai-title');
    if (ai) {
      ai.textContent = title;
      ai.title = `Judul AI — klik untuk memakai: ${title}`;
    }
    const mt = $('edt-manual-title');
    if (!mt || !mt.value.trim()) edtThDraw();
    scheduleEditSave();
    toast('Judul baru dibuat.');
  } finally {
    btn.disabled = false;
    btn.textContent = old || '✨ Generate';
  }
}
$('btn-generate-title').onclick = edtGenerateTitle;
$('edt-hook-sec').addEventListener('change', (ev) => { EDT.hookSec = parseFloat(ev.target.value) || 0; });
$('edt-trans').addEventListener('change', (ev) => { EDT.trans = ev.target.value; });
$('edt-sound').addEventListener('change', (ev) => { EDT.sound = ev.target.value; });

function edtProgShow() {
  const p = $('edt-prog');
  if (p) p.classList.add('on');
  edtProgSet(0, 'Menyiapkan render…');
}
function edtProgSet(pct, stage) {
  const el = $('edt-prog-pct');
  const f = $('edt-prog-fill');
  const s = $('edt-prog-stage');
  const v = Math.max(0, Math.min(100, Math.round(pct || 0)));
  if (el) el.textContent = `${v}%`;
  if (f) f.style.width = `${v}%`;
  if (s) s.textContent = stage || 'Memproses…';
}
function edtProgHide() {
  const p = $('edt-prog');
  if (p) p.classList.remove('on');
}

// ---------- Edit: auto-save & auto-restore sesi ----------
const EDT_SAVE_KEY = 'ku_edit_last_session';
let _edtSaveTimer = null;
let _edtRestoring = false;

function edtSerializeFace(f) {
  if (!f) return null;
  return {
    t: f.t, crop: f.crop || null, name: f.name || '',
    live: !!f.live,
    has_img: !!f.img,
  };
}

function edtCollectState() {
  const c = edtActive();
  const v = $('edt-video');
  const st = {
    v: 2,
    sid: EDT.sid,
    clip_id: EDT.active,
    video_time: v ? Math.round(v.currentTime * 10) / 10 : 0,
    format: EDT.format, face: EDT.face, subs: EDT.subs,
    people: EDT.people, blur_lv: EDT.blurLv, game_swap: EDT.gameSwap,
    style_id: EDT.styleId, custom_style_id: EDT.customStyleId, uni_tpl: EDT.uniTpl,
    hook_sec: EDT.hookSec, trans: EDT.trans, sound: EDT.sound,
    manual_title: ($('edt-manual-title') && $('edt-manual-title').value) || '',
    gen_title: EDT.genTitle || '',
    th: {
      top: edtSerializeFace(EDT.th.top),
      bottom: edtSerializeFace(EDT.th.bottom),
    },
    th_pos: JSON.parse(JSON.stringify(EDT.thPos)),
    title_pos: JSON.parse(JSON.stringify(EDT.titlePos)),
    faces: (EDT.faceCands || []).map((f) => ({ t: f.t, crop: f.crop || null, name: f.name || '' })),
    result_clip: c && c.status === 'done' ? c.id : null,
  };
  // gambar wajah live (dataURL kanvas) dikirim terpisah agar tersimpan sbg PNG di disk
  for (const [which, key] of [['top', 'top_face_data'], ['bottom', 'bottom_face_data']]) {
    const f = EDT.th[which];
    if (f && f.img && f.thumb && String(f.thumb).startsWith('data:')) st[key] = f.thumb;
  }
  return st;
}

function scheduleEditSave() {
  if (!EDT.sid || _edtRestoring) return;
  clearTimeout(_edtSaveTimer);
  _edtSaveTimer = setTimeout(() => {
    const state = edtCollectState();
    try { localStorage.setItem(EDT_SAVE_KEY, JSON.stringify(state)); } catch { /* abaikan */ }
    api('/edit/save-session', { method: 'POST', body: state }).catch(() => {});
  }, 300);
}

async function edtRestoreFace(which, fd, saved) {
  if (!fd) { if (which === 'top') EDT.th.top = null; else EDT.th.bottom = null; return; }
  if (fd.has_img === false) { if (which === 'top') EDT.th.top = null; else EDT.th.bottom = null; return; }
  try {
    let url = null;
    // 1) gambar PNG hasil simpan sesi (untuk frame live / fallback)
    const pngKey = which === 'top' ? 'top_face_url' : 'bottom_face_url';
    if (saved && saved[pngKey]) url = media(saved[pngKey]);
    // 2) frame artis -> regenerasi thumb-frame dari t+crop
    if (!url && !fd.live && fd.t != null) {
      const c = edtActive();
      if (c) {
        url = `/clips/${c.id}/thumb-frame?at=${Math.max(0, +fd.t || 0).toFixed(2)}`;
        if (Array.isArray(fd.crop) && fd.crop.length === 4) url += `&crop=${fd.crop.join(',')}`;
        url = media(url);
      }
    }
    if (!url) return;
    const blob = await (await fetch(url)).blob();
    const img = await createImageBitmap(blob);
    EDT.th[which] = { img, thumb: url, t: fd.t, crop: fd.crop, name: fd.name || '', live: !!fd.live };
  } catch { /* abaikan */ }
}

let _edtRestoreTried = false;
async function edtMaybeRestore() {
  if (_edtRestoreTried || EDT.sid) return;
  // localStorage = metadata cepat; backend = sumber utama (gambar PNG ada di disk)
  let meta = null;
  try { meta = JSON.parse(localStorage.getItem(EDT_SAVE_KEY) || 'null'); } catch { meta = null; }
  let srv = null;
  try { srv = await api('/edit/load-session'); } catch { srv = null; }
  const d = (srv && srv.sid) ? srv : meta;
  if (!d || !d.sid) return;
  // pakai metadata lokal sebagai pelengkap (bisa lebih baru) + URL gambar dari server
  const merged = { ...(meta || {}), ...(d || {}) };
  if (meta && !srv) merged.top_face_url = meta.top_face_url;
  _edtRestoreTried = true;
  _edtRestoring = true;
  try {
    const s = await api(`/sessions/${d.sid}`);
    if (!s || !s.id) return;
    const clips = (s.clips || []).filter((x) => x.status === 'done' || (x.status === 'failed' && x.output_path));
    if (!clips.length) return;
    // muat ulang sesi seperti buka biasa
    await openEdit(d.sid);
    // terapkan state tersimpan
    if (d.clip_id && clips.some((x) => x.id === d.clip_id)) {
      EDT.active = d.clip_id;
      edtHeadSync();
      renderEditStrip();
      edtLoadVideo();
      edtPreviewSync();
      const vv = $('edt-video');
      if (vv && d.video_time > 0) {
        vv.addEventListener('loadedmetadata', () => { try { vv.currentTime = d.video_time; } catch { /* abaikan */ } }, { once: true });
      }
    }
    if (d.format) EDT.format = d.format;
    if (typeof d.face === 'boolean') EDT.face = d.face;
    if (typeof d.subs === 'boolean') EDT.subs = d.subs;
    if ([2, 3, 4].includes(+d.people)) EDT.people = +d.people;
    if (+d.blur_lv > 0) EDT.blurLv = +d.blur_lv;
    if (typeof d.game_swap === 'boolean') EDT.gameSwap = d.game_swap;
    if (d.style_id) EDT.styleId = d.style_id;
    if (d.custom_style_id) EDT.customStyleId = d.custom_style_id;
    if (d.uni_tpl) EDT.uniTpl = d.uni_tpl;
    edtControlsSync();
    if (d.hook_sec != null) { EDT.hookSec = d.hook_sec; const hk = $('edt-hook-sec'); if (hk) hk.value = String(d.hook_sec); }
    if (d.trans) { EDT.trans = d.trans; const tr = $('edt-trans'); if (tr) tr.value = d.trans; }
    if (d.sound) { EDT.sound = d.sound; const sd = $('edt-sound'); if (sd) sd.value = d.sound; }
    const mt = $('edt-manual-title');
    if (mt && d.manual_title) mt.value = d.manual_title;
    EDT.genTitle = d.gen_title || null;
    if (d.th_pos) EDT.thPos = d.th_pos;
    if (d.title_pos) EDT.titlePos = d.title_pos;
    EDT.titleHistory = [];
    if (Array.isArray(d.faces) && d.faces.length) {
      EDT.faceCands = d.faces.map((f) => ({ t: f.t, crop: f.crop, name: f.name || '' }));
      const c = edtActive();
      if (c) EDT.facesKey = `${c.id}:${c.updated_at || ''}`; // pakai cache, jangan refetch
    }
    await edtRestoreFace('top', merged.th && merged.th.top, merged);
    await edtRestoreFace('bottom', merged.th && merged.th.bottom, merged);
    edtSlotSync();
    edtFacesRender();
    edtThDraw();
    const ai = $('edt-ai-title');
    if (ai && EDT.genTitle) { ai.textContent = EDT.genTitle; ai.title = `Judul AI — klik untuk memakai: ${EDT.genTitle}`; }
    if (d.result_clip && d.result_clip === EDT.active) {
      const v = $('edt-result');
      const rc = clips.find((x) => x.id === d.result_clip);
      if (v && rc) v.src = `${media(`/clips/${d.result_clip}/video`)}&v=${encodeURIComponent(rc.updated_at || '')}`;
    }
    toast('Sesi edit terakhir dipulihkan.');
  } catch { /* abaikan */ }
  _edtRestoring = false;
  scheduleEditSave();
}

async function edtRenderCombined() {
  const c = edtActive();
  if (!edtClipReady(c)) return toast('Pilih klip selesai dulu.', true);
  const btn = $('btn-edit-render-combined');
  btn.disabled = true;
  const btnLbl = btn.querySelector('span');
  if (btnLbl) btnLbl.textContent = 'Merender…';
  try {
    // 1) render kanvas thumbnail -> PNG 1080x1920 (identik dgn layar) -> thumb_intro klip
    edtThDraw();
    const off = document.createElement('canvas');
    off.width = 1080; off.height = 1920;
    edtThDraw(off);
    const pngBlob = await new Promise((res) => off.toBlob(res, 'image/png'));
    if (!pngBlob) throw new Error('Kanvas thumbnail kosong');
    await edtPutThumb(pngBlob);
    // 2) simpan pengaturan format/subtitle + hook ke klip aktif
    const styleId = await edtResolveStyleId();
    if (!styleId) throw new Error('Gaya subtitle tidak valid');
    const fmt = EDT.format;
    let fo = {};
    try { fo = JSON.parse(c.format_options || '{}'); } catch { fo = {}; }
    const cur = { ...(fo[fmt] || {}) };
    if (fmt === 'template916' || fmt === 'square') {
      cur.template_id = null; cur.preset_id = null;
      if (EDT.uniTpl) cur.uni_template = EDT.uniTpl; else delete cur.uni_template;
    } else {
      delete cur.uni_template; delete cur.template_id; delete cur.preset_id;
    }
    if (fmt === 'face916') { cur.people = EDT.people; cur.split_screen = true; }
    if (fmt === 'blurbg916') cur.blur = EDT.blurLv;
    fo[fmt] = cur;
    // hook: ikut dropdown; Nonaktif tapi kanvas berisi -> default 1.5 dtk
    const hasThumb = !!((EDT.th.top && EDT.th.top.img) || (EDT.th.bottom && EDT.th.bottom.img) || edtThTitle());
    const hookSec = hasThumb ? (Number(EDT.hookSec) > 0 ? Number(EDT.hookSec) : 1.5) : 0;
    const body = {
      format: fmt, face_tracking: EDT.face, subtitle_on: EDT.subs,
      caption_style_id: styleId, format_options: fo,
      hook_seconds: hookSec, hook_transition: EDT.trans, hook_sound: EDT.sound,
    };
    if (fmt === 'gaming916') {
      let gc = {};
      try { gc = JSON.parse(c.gaming_crop || '{}'); } catch { gc = {}; }
      gc.swap = EDT.gameSwap;
      body.gaming_crop = gc;
    }
    await api(`/clips/${c.id}`, { method: 'PATCH', body });
    // 3) render gabungan langsung ke file video klip: thumbnail 1080x1920 + transisi + suara
    // lepaskan file video lama agar Windows tidak menolak overwrite (WinError 5)
    const rv = $('edt-result');
    if (rv) { try { rv.pause(); rv.removeAttribute('src'); rv.load(); } catch { /* abaikan */ } }
    const b64 = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result || '').split(',')[1] || '');
      fr.onerror = () => rej(new Error('Gagal membaca kanvas thumbnail'));
      fr.readAsDataURL(pngBlob);
    });
    edtProgSet(5, 'Merender gabungan…');
    const r = await api('/api/edit/render', {
      method: 'POST',
      body: {
        clip_id: c.id,
        video_path: c.output_path || '',
        thumbnail_png_base64: b64,
        hook_duration: hookSec,
        transition_effect: EDT.trans,
        transition_sound: EDT.sound,
      },
    });
    edtProgSet(100, 'Selesai!');
    setTimeout(edtProgHide, 500);
    const v = $('edt-result');
    if (v && r.url) {
      // 't' = token backend (wajib untuk <video> tanpa header), 'v' = cache-buster
      v.src = `${B.url}${r.url}&t=${B.token}&v=${Date.now()}`;
      try { v.load(); } catch { /* abaikan */ }
    }
    if (r.merged) {
      toast(`Render gabungan selesai — hook ${hookSec} dtk + ${EDT.trans}/${EDT.sound}.` +
            (r.log_path ? ` Log: ${r.log_path}` : ''));
      renderEditStrip();
    } else {
      toast('Video dimuat tanpa intro thumbnail.');
    }
    scheduleEditSave();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    if (btnLbl) btnLbl.textContent = 'Render';
  }
}
$('btn-edit-render-combined').onclick = edtRenderCombined;

async function edtPollRender(cid, tries = 0) {
  try {
    const r = await api(`/clips/${cid}/render-status`);
    const pct = Number(r.percent) || 0;
    const stageTxt = r.detail || r.stage || '';
    edtProgSet(pct, stageTxt || 'Merender…');
    if (r.status === 'done' && r.output_path) {
      edtProgSet(100, 'Selesai!');
      setTimeout(edtProgHide, 500);
      const v = $('edt-result');
      v.src = `${media(`/clips/${cid}/video`)}&v=${Date.now()}`;
      if (r.error) toast(`Render selesai, namun: ${r.error}`, true);
      else toast('Render gabungan selesai.');
      const idx = EDT.clips.findIndex((x) => x.id === cid);
      if (idx >= 0) { EDT.clips[idx].status = 'done'; EDT.clips[idx].output_path = r.output_path; renderEditStrip(); }
      scheduleEditSave();
      return;
    }
    if (r.status === 'failed' || r.status === 'cancelled') {
      edtProgHide();
      toast(`Render gagal: ${r.error || r.status}`, true);
      return;
    }
  } catch { /* coba lagi */ }
  if (tries > 240) { edtProgHide(); edtPollResult(cid); return; }
  setTimeout(() => edtPollRender(cid, tries + 1), 500);
}

async function edtPollResult(cid, tries = 0) {
  const hint = $('edt-result-hint');
  try {
    const s = await api(`/sessions/${EDT.sid}`);
    const c = (s.clips || []).find((x) => x.id === cid);
    if (c && c.status === 'done' && c.output_path) {
      const v = $('edt-result');
      v.src = `${media(`/clips/${cid}/video`)}&v=${encodeURIComponent(c.updated_at || '')}&t=${Date.now()}`;
      if (hint) hint.textContent = `Klip #${c.rank} selesai — hook ${EDT.hookSec} dtk + ${EDT.trans}/${EDT.sound}.`;
      toast('Render gabungan selesai.');
      const idx = EDT.clips.findIndex((x) => x.id === cid);
      if (idx >= 0) EDT.clips[idx] = c;
      renderEditStrip();
      return;
    }
    if (c && (c.status === 'failed' || c.status === 'cancelled')) {
      if (hint) hint.textContent = `Render gagal: ${c.error || c.status}`;
      toast(`Render klip gagal: ${c.error || ''}`, true);
      return;
    }
  } catch { /* coba lagi */ }
  if (tries > 120) { if (hint) hint.textContent = 'Render masih berjalan — cek halaman Proses.'; return; }
  if (hint) hint.textContent = `Merender… ${Math.round(tries / 4)} dtk`;
  setTimeout(() => edtPollResult(cid, tries + 1), 3000);
}

async function edtResolveStyleId() {
  const st = STYLES.find((x) => x.id === EDT.styleId);
  const f = $('edt-sub-font').value;
  const s = parseInt($('edt-sub-size').value, 10);
  const c = ($('edt-sub-color').value || '').toLowerCase();
  const base = st || STYLES[0];
  const dirty = (f && f !== base.font_family) || (s && s !== base.font_size) ||
    (c && c !== String(base.color).toLowerCase());
  if (!dirty) return base ? base.id : null;
  if (EDT.customStyleId) return EDT.customStyleId;
  const r = await api('/caption-styles', {
    method: 'POST',
    body: {
      name: `Edit ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`,
      font_family: f || base.font_family,
      font_size: s || base.font_size,
      color: c || base.color,
      highlight_color: base.highlight_color,
      outline_color: base.outline_color,
      outline_px: base.outline_px,
      bold: base.bold || 0, uppercase: base.uppercase ?? 1, box: base.box || 0,
      words_per_line: base.words_per_line || 3, position_y: base.position_y ?? 0.7,
      template: base.template || '',
    },
  });
  EDT.customStyleId = r.id;
  await loadStyles();
  return r.id;
}

async function edtSave(render) {
  if (!EDT.sid) return;
  const clips = EDT.clips.filter((c) => c.status === 'done');
  if (!clips.length) return toast('Tidak ada klip selesai untuk disimpan.', true);
  const styleId = await edtResolveStyleId().catch((e) => { toast(e.message, true); return null; });
  if (!styleId) return;
  const fmt = EDT.format;
  const is916 = fmt === 'template916';
  let ok = 0;
  for (const c of clips) {
    let fo = {};
    try { fo = JSON.parse(c.format_options || '{}'); } catch { fo = {}; }
    const cur = { ...(fo[fmt] || {}) };
    if (is916) {
      cur.template_id = null;
      cur.preset_id = null;
      if (EDT.uniTpl) cur.uni_template = EDT.uniTpl; else delete cur.uni_template;
    } else if (fmt === 'square') {
      if (EDT.uniTpl) cur.uni_template = EDT.uniTpl; else delete cur.uni_template;
      delete cur.template_id; delete cur.preset_id;
    } else {
      delete cur.uni_template; delete cur.template_id; delete cur.preset_id;
    }
    if (fmt === 'face916') { cur.people = EDT.people; cur.split_screen = true; }
    if (fmt === 'blurbg916') cur.blur = EDT.blurLv;
    fo[fmt] = cur;
    const body = { format: fmt, face_tracking: EDT.face, subtitle_on: EDT.subs,
                   caption_style_id: styleId, format_options: fo };
    if (fmt === 'gaming916') {
      let gc = {};
      try { gc = JSON.parse(c.gaming_crop || '{}'); } catch { gc = {}; }
      gc.swap = EDT.gameSwap;
      body.gaming_crop = gc;
    }
    try {
      await api(`/clips/${c.id}`, { method: 'PATCH', body });
      ok++;
    } catch (e) { toast(`Klip #${c.rank}: ${e.message}`, true); }
  }
  toast(`${ok} klip diperbarui.`);
  const lang = $('edt-tr-on').checked ? ($('edt-sub-lang').value || '') : '';
  if (lang) {
    for (const c of clips) {
      try { await api(`/clips/${c.id}/translate`, { method: 'POST', body: { target_lang: lang, translate_title: true } }); }
      catch { /* lanjut */ }
    }
    toast('Subtitle diterjemahkan.');
  }
  if (render) {
    try {
      await api(`/sessions/${EDT.sid}/render-all`, { method: 'POST' });
      toast('Semua klip masuk antrian render ulang (video + cover).');
      pollActive();
    } catch (e) { toast(e.message, true); }
  }
  loadHistory();
  openEdit(EDT.sid);
}
// ---------- pengaturan ----------

async function loadSettings() {
  let st;
  try { st = await api('/settings'); } catch (e) { return toast(e.message, true); }
  settingsCache = st;
  fillTranscribe(st.settings);
  fillCookies(st.settings);
  renderCustomFonts();
  if (st.settings.theme) applyTheme(st.settings.theme, false);
  $('app-ver-status').textContent = 'Crazy Upload Custom Edition';
  if (!isWeb) loadYtdlp();
  const prov = $('provider');
  prov.innerHTML = '';
  for (const [k, p] of Object.entries(st.providers)) prov.append(el('option', { value: k, selected: k === st.settings.provider }, p.label));
  $('model').value = st.settings.model;
  fillModels(st.settings.provider);
  fillGmodel();
  renderGroqOrder(st.settings.groq_model_order);
  const tex = $('title-examples');
  if (tex) {
    tex.value = st.settings.title_examples || '';
    $('save-title-examples').onclick = async () => {
      try {
        await api('/settings', { method: 'PUT', body: { title_examples: tex.value } });
        toast('Contoh judul disimpan — dipakai AI untuk judul berikutnya.');
      } catch (e) { toast(e.message, true); }
    };
  }
  if (st.keys[st.settings.provider] && !DYNAMIC_MODELS[st.settings.provider]) {
    fetchProviderModels(st.settings.provider, true);
  }
  $('outdir').textContent = st.settings.output_dir_effective;
  $('outdir').title = st.settings.output_dir_effective || '';

  const keys = $('keys');
  keys.innerHTML = '';
  for (const [k, p] of Object.entries(st.providers)) {
    const inp = el('input', { type: 'password', placeholder: st.keys[k] ? 'tersimpan (isi untuk mengganti)' : 'tempel API key', autocomplete: 'off' });
    const stat = el('span', { class: `st ${st.keys[k] ? 'ok' : 'hint'}` }, st.keys[k] ? 'tersimpan' : 'kosong');
    keys.append(el('div', { class: 'keyrow' },
      el('span', {}, p.label, ' ', el('a', { href: '#', class: 'hint', onclick: (ev) => { ev.preventDefault(); K.openExternal(p.key_url); } }, 'ambil key')),
      inp,
      el('button', { class: 'ghost sm', onclick: async () => {
        try {
          const val = inp.value.trim();
          await api(`/settings/keys/${k}`, { method: 'PUT', body: { key: val } });
          delete DYNAMIC_MODELS[k];
          let autoSwitched = false;
          if (val && st.settings.provider !== k && !st.keys[st.settings.provider]) {
            const defModel = (st.providers[k] && st.providers[k].models[0]) || '';
            await api('/settings', { method: 'PUT', body: { provider: k, model: defModel } });
            autoSwitched = true;
          }
          if (!val) toast(`Key ${p.label} dihapus.`);
          else if (autoSwitched) toast(`Key ${p.label} disimpan & dipilih sebagai AI aktif.`);
          else toast(`Key ${p.label} disimpan.`);
          await loadSettings();
          refreshRunNote();
        } catch (e) { toast(e.message, true); }
      } }, 'Simpan'),
      el('button', { class: 'ghost sm', onclick: async () => {
        stat.textContent = 'mengecek…';
        const r = await api(`/settings/test-key/${k}`, { method: 'POST' });
        stat.textContent = r.message; stat.className = `st ${r.ok ? 'ok' : 'bad'}`;
        if (r.ok && $('provider').value === k) fetchProviderModels(k, true);
      } }, 'Tes'),
      stat));
  }
}

const DYNAMIC_MODELS = {};

function syncModelChips() {
  const cur = $('model').value.trim();
  document.querySelectorAll('#model-chips button').forEach((b) => b.classList.toggle('on', b.dataset.m === cur));
}

function fillModels(provider) {
  const dl = $('models');
  const chips = $('model-chips');
  const stEl = $('model-status');
  dl.innerHTML = '';
  if (chips) chips.innerHTML = '';
  const dyn = DYNAMIC_MODELS[provider];
  const list = (dyn && dyn.models) || (settingsCache && settingsCache.providers[provider] && settingsCache.providers[provider].models) || [];
  if (stEl) stEl.textContent = dyn && dyn.fromApi ? `(${list.length} model dari API key)` : '';
  list.forEach((m, idx) => {
    dl.append(el('option', { value: m }));
    if (chips && idx < 18) {
      chips.append(el('button', {
        type: 'button', 'data-m': m, class: $('model').value.trim() === m ? 'on' : '',
        onclick: async () => {
          $('model').value = m;
          syncModelChips();
          await api('/settings', { method: 'PUT', body: { model: m } });
          toast(`Model ${m} dipilih.`);
          refreshRunNote();
        },
      }, m));
    }
  });
  if (chips && list.length > 18) {
    chips.append(el('span', { class: 'hint', style: 'align-self:center;font-size:11.5px' }, `+${list.length - 18} lainnya (ketik di kotak)`));
  }
  syncModelChips();
}

async function fetchProviderModels(provider, silent = false) {
  const btn = $('refresh-models');
  const stEl = $('model-status');
  if (btn) btn.disabled = true;
  if (stEl) stEl.textContent = 'memuat…';
  try {
    const r = await api(`/settings/models/${provider}`);
    if (r.ok && Array.isArray(r.models) && r.models.length) {
      DYNAMIC_MODELS[provider] = { models: r.models, fromApi: true };
      if ($('provider').value === provider) fillModels(provider);
      if (provider === 'groq') fillGmodel();
      if (!silent) toast(`${r.models.length} model dimuat dari API key ${settingsCache.providers[provider].label}.`);
    } else {
      if (stEl) stEl.textContent = '';
      if (!silent) toast(r.message || 'Gagal memuat daftar model dari API key.', true);
    }
  } catch (e) {
    if (stEl) stEl.textContent = '';
    if (!silent) toast(e.message, true);
  }
  if (btn) btn.disabled = false;
}

$('refresh-models').onclick = () => fetchProviderModels($('provider').value, false);

$('provider').addEventListener('change', async () => {
  const p = $('provider').value;
  const cached = DYNAMIC_MODELS[p] && DYNAMIC_MODELS[p].models;
  const model = (cached && cached[0]) || settingsCache.providers[p].models[0];
  $('model').value = model;
  fillModels(p);
  await api('/settings', { method: 'PUT', body: { provider: p, model } });
  toast('Provider diganti.');
  refreshRunNote();
  if (settingsCache && settingsCache.keys[p] && !DYNAMIC_MODELS[p]) {
    fetchProviderModels(p, true);
  }
});
$('model').addEventListener('change', async () => {
  const m = $('model').value.trim();
  if (!m) return;
  syncModelChips();
  await api('/settings', { method: 'PUT', body: { model: m } });
  toast('Model disimpan.');
  refreshRunNote();
});

// ---------- Model AI Groq (Cari Momen) ----------
function fillGmodel() {
  const sel = $('gmodel');
  if (!sel) return;
  const dyn = (DYNAMIC_MODELS.groq && DYNAMIC_MODELS.groq.models) ||
    (settingsCache && settingsCache.providers && settingsCache.providers.groq &&
     settingsCache.providers.groq.models) || [];
  const cur = (settingsCache && settingsCache.settings && settingsCache.settings.model) || '';
  const label = (m) => {
    const low = m.toLowerCase();
    if (low.includes('8b') || low.includes('20b') || low.includes('instant')) return `Hemat kuota · ${m}`;
    if (low.includes('70b') || low.includes('27b') || low.includes('32b') || low.includes('maverick')) return `Lebih pintar · ${m}`;
    return m;
  };
  sel.innerHTML = '';
  dyn.forEach((m) => sel.append(el('option', { value: m, selected: m === cur }, label(m))));
  if (cur && !dyn.includes(cur)) sel.append(el('option', { value: cur, selected: true }, `${label(cur)} (tersimpan)`));
  if (!sel.value && dyn.length) sel.value = dyn[0];
}

$('check-groq-models').onclick = async () => {
  const btn = $('check-groq-models');
  btn.disabled = true;
  btn.textContent = 'Mengecek…';
  try {
    const r = await api('/settings/models/groq');
    if (r.ok && Array.isArray(r.models) && r.models.length) {
      DYNAMIC_MODELS.groq = { models: r.models, fromApi: true };
      fillGmodel();
      toast(`${r.models.length} model Groq tersedia di akunmu.`);
    } else {
      toast(r.message || 'Gagal memuat model Groq.', true);
    }
  } catch (e) {
    toast(e.message, true);
  }
  btn.disabled = false;
  btn.textContent = 'Cek Model Tersedia';
};

// ---------- Urutan model cadangan Groq (naik/turun) ----------
const GROQ_ORDER_DEFAULT = ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'allam-2-7b'];
let groqOrderDraft = [];

function renderGroqOrder(saved) {
  const box = $('groq-order');
  if (!box) return;
  groqOrderDraft = (Array.isArray(saved) && saved.length ? saved : GROQ_ORDER_DEFAULT).slice();
  box.innerHTML = '';
  groqOrderDraft.forEach((m, i) => {
    const row = el('div', { class: 'groq-order-row' });
    row.append(el('span', { class: 'groq-order-num' }, `${i + 1}.`));
    row.append(el('span', { class: 'groq-order-name' },
      m.toLowerCase().includes('allam') ? `${m} — kualitas lebih rendah` : m));
    const up = el('button', { class: 'ghost xs', type: 'button', title: 'Naik' }, '▲');
    const dn = el('button', { class: 'ghost xs', type: 'button', title: 'Turun' }, '▼');
    up.disabled = i === 0;
    dn.disabled = i === groqOrderDraft.length - 1;
    up.onclick = () => { [groqOrderDraft[i - 1], groqOrderDraft[i]] = [groqOrderDraft[i], groqOrderDraft[i - 1]]; renderGroqOrder(groqOrderDraft); };
    dn.onclick = () => { [groqOrderDraft[i + 1], groqOrderDraft[i]] = [groqOrderDraft[i], groqOrderDraft[i + 1]]; renderGroqOrder(groqOrderDraft); };
    row.append(up, dn);
    box.append(row);
  });
}

$('save-groq-order').onclick = async () => {
  const order = groqOrderDraft.filter(Boolean);
  if (!order.length) { toast('Urutan model kosong.', true); return; }
  try {
    const r = await api('/settings', { method: 'PUT', body: { groq_model_order: order, provider: 'groq', model: order[0] } });
    if (r && r.settings) {
      settingsCache.settings = r.settings;
      $('model').value = order[0];
      fillGmodel();
    }
    toast('Urutan model cadangan disimpan.');
  } catch (e) {
    toast(e.message, true);
  }
};

$('gmodel').addEventListener('change', async () => {
  const m = $('gmodel').value;
  if (!m) return;
  await api('/settings', { method: 'PUT', body: { provider: 'groq', model: m } });
  $('model').value = m;
  syncModelChips();
  toast('Model AI Groq disimpan.');
  refreshRunNote();
});
$('pick-out').onclick = async () => {
  const p = await K.pickFolder();
  if (!p) return;
  try {
    await api('/settings', { method: 'PUT', body: { output_dir: p } });
    try { localStorage.setItem('klipku_output_dir', p); } catch { /* abaikan */ }
    const ob = $('outdir');
    if (ob) { ob.textContent = p; ob.title = p; }
    loadSettings(); toast('Folder hasil diganti.');
  } catch (e) { toast(e.message, true); }
};


$('selftest').onclick = async () => {
  const b = $('selftest');
  b.disabled = true; b.textContent = 'Menguji…';
  const t = $('selftest-out');
  t.innerHTML = '';
  try {
    const r = await api('/selftest', { method: 'POST' });
    for (const x of r.results) t.append(el('tr', {}, el('td', { class: x.ok ? 'ok' : 'bad' }, x.ok ? '✓' : '✗'), el('td', {}, x.test, el('div', { class: 'hint' }, x.detail))));
    t.append(el('tr', {}, el('td', { class: r.ok ? 'ok' : 'bad' }, r.ok ? '✓' : '✗'), el('td', {}, r.ok ? 'Semua lulus' : 'Ada yang gagal')));
  } catch (e) { toast(e.message, true); }
  b.disabled = false; b.textContent = 'Jalankan tes';
};

// ---------- preset caption & font ----------

let STYLES = [];
let FONTS = [];
const FONT_FILE = {
  'Poppins ExtraBold': 'Poppins-ExtraBold.ttf', 'Poppins SemiBold': 'Poppins-SemiBold.ttf',
  Anton: 'Anton-Regular.ttf', 'Bebas Neue': 'BebasNeue-Regular.ttf', 'Archivo Black': 'ArchivoBlack-Regular.ttf',
};
let FONT_URL = {}; // family -> '/fonts/...' atau '/fonts/custom/...' (dari backend)
const loadedFonts = new Set();
function ensureFont(family) {
  if (loadedFonts.has(family)) return;
  const builtin = FONT_FILE[family];
  const custom = FONT_URL[family];
  const url = builtin ? `/fonts/${builtin}` : custom;
  if (!url) return;
  loadedFonts.add(family);
  // nama file font bisa mengandung spasi/kurung — wajib quoted + encoded
  // agar FontFace benar-benar memuat (kalau gagal, canvas fallback = "font tidak berubah")
  const f = new FontFace(family, `url("${encodeURI(media(url)).replace(/#/g, '%23')}")`);
  f.load().then((ff) => { document.fonts.add(ff); drawOverlay(); thDraw(); }).catch(() => loadedFonts.delete(family));
}

async function loadStyles() {
  try {
    const r = await api('/caption-styles');
    STYLES = r.styles;
    FONTS = r.fonts;
    FONT_URL = r.font_files || {};
    STYLES.forEach((x) => ensureFont(x.font_family));
    ensureFont('Poppins ExtraBold');
    if ($('th-font')) thFillFonts();
    fillFontSelects();
    if (!createStyleId || !STYLES.some((x) => x.id === createStyleId)) createStyleId = r.default;
    renderCreatePresets();
  } catch { /* belum siap */ }
}

// ---------- font judul untuk Template Universal ----------

function fillFontSelects() {
  ['tpl-font', 'sub-font'].forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '';
    sel.append(el('option', { value: '' }, id === 'tpl-font' ? '— Default —' : '— Ikuti preset —'));
    FONTS.forEach((n) => sel.append(el('option', { value: n }, n)));
    sel.value = cur;
  });
}

// ---------- Live preview Template Judul ----------

['tpl-font'].forEach((id) => {
  const n = $(id);
  if (n) n.addEventListener('input', () => {
    drawUniPreview();
  });
});

// ---------- Template Universal: pratinjau 9:16 & pengaturan ----------

const UNI = { template: '', logoPath: '', fx: 'normal', templates: [],
  brandColor: '', brandSize: '' };
// 16 template bingkai tipografi judul (kunci = backend render.py _fx_title_items)
const UNI_FX = [
  ['normal', 'Normal', '<span class="tf tf-normal tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['box', 'Box Garis Tipis', '<span class="tf tf-box tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['lines_tb', 'Garis Atas-Bawah', '<span class="tf tf-lines_tb tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['hollow', 'Hollow + Solid', '<span class="tf tf-hollow tf-dark"><span class="tf-a"><span class="tf-l">AJE</span></span><span class="tf-b"><span class="tf-l">G</span></span></span>'],
  ['brackets', 'Kurung Siku Lebar', '<span class="tf tf-brackets tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['corner', 'Corner Frame', '<span class="tf tf-corner tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['dash', 'Garis Pendek Tengah', '<span class="tf tf-dash tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['yellow_box', 'Blok Kuning + Box', '<span class="tf tf-yellow_box tf-dark"><span class="tf-a"><span class="tf-l">AJE</span></span><span class="tf-b"><span class="tf-l">G</span></span></span>'],
  ['tiltbox', 'Kotak Miring', '<span class="tf tf-tiltbox tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['brackets_bold', 'Kurung Siku Tebal', '<span class="tf tf-brackets_bold tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['search', 'Search Bar Merah', '<span class="tf tf-search tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['left_bracket', 'Siku Kiri', '<span class="tf tf-left_bracket tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['subbar', 'Modern Sub-Bar', '<span class="tf tf-subbar tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['twotone', 'Miring Dua Nada', '<span class="tf tf-twotone tf-dark"><span class="tf-a"><span class="tf-l">AJE</span></span><span class="tf-b"><span class="tf-l">G</span></span></span>'],
  ['lowerthird', 'Lower Third Merah', '<span class="tf tf-lowerthird tf-dark"><span class="tf-a"><span class="tf-l">AJE</span></span><span class="tf-b"><span class="tf-l">G</span></span></span>'],
  ['corners', 'Frame Sudut Miring', '<span class="tf tf-corners tf-dark"><span class="tf-l">AJE G</span></span>'],
  ['block_lines', 'Blok Warna + Garis', '<span class="tf tf-block_lines tf-dark"><span class="tf-l">AJE G</span></span>'],
];
const UNI_CHAN_KEYS = ['youtube', 'facebook', 'instagram', 'tiktok'];
// posisi px kanvas 1080×1920: baris1 Y=1345, baris2 Y=1485
const UNI_SOC_POS = { youtube: [165, 1345], facebook: [630, 1345], instagram: [165, 1485], tiktok: [630, 1485] };
// overlay viral: grid 2 kolom × 2 baris di area aman bawah (Y 1660–1780)
const VF_SOC = [
  ['youtube', 'YT', '#FF0000', 48, 1660],
  ['facebook', 'f', '#1877F2', 470, 1660],
  ['instagram', 'Ig', '#C13584', 48, 1730],
  ['tiktok', 'Tt', '#010101', 470, 1730],
];
// mode Blur BG: channel kreator di area blur bawah (tepat di bawah video 16:9)
const VF_SOC_BLUR = [
  ['youtube', 'YT', '#FF0000', 48, 1330],
  ['facebook', 'f', '#1877F2', 470, 1330],
  ['instagram', 'Ig', '#C13584', 48, 1460],
  ['tiktok', 'Tt', '#010101', 470, 1460],
];

function uniChannelNames() {
  const o = {};
  UNI_CHAN_KEYS.forEach((k) => {
    const v = ($(`uni-ch-${k}`) && $(`uni-ch-${k}`).value || '').trim();
    if (v) o[k] = v;
  });
  return o;
}
function uniChanProfiles() {
  try { return JSON.parse(localStorage.getItem('cu_chan_profiles') || '[]'); } catch { return []; }
}
function uniFillChannels() {
  const profs = uniChanProfiles();
  const last = profs[profs.length - 1] || {};
  UNI_CHAN_KEYS.forEach((k) => {
    const inp = $(`uni-ch-${k}`);
    if (!inp) return;
    if (!inp.value) inp.value = last[k] || '';
    const dl = $(`uni-dl-${k}`);
    if (dl) {
      dl.innerHTML = '';
      [...new Set(profs.map((p) => p[k]).filter(Boolean))].forEach((v) => dl.append(el('option', { value: v })));
    }
    inp.oninput = drawUniPreview;
  });
}

async function loadUniversal() {
  const grid = $('uni-template-grid');
  UNI.templates = [];
  try {
    const r = await api('/templates/universal');
    UNI.templates = r.templates || [];
  } catch { /* endpoint belum siap */ }
  if (grid) {
    grid.innerHTML = '';
    const mk = (id, name, img) => {
      const b = el('button', { class: 'uni-tpl', type: 'button', title: name || id,
        role: 'radio', 'aria-checked': 'false' });
      b.dataset.tpl = id || '';
      if (img) b.append(el('img', { src: img, alt: name || id, loading: 'lazy' }));
      b.append(el('span', {}, (name || id || '').slice(0, 18)));
      b.onclick = () => {
        UNI.template = id || '';
        localStorage.setItem('cu_uni_template', UNI.template);
        [...grid.children].forEach((c) => c.setAttribute('aria-checked', String(c === b)));
        grid.querySelectorAll('.uni-tpl').forEach((c) => c.classList.toggle('on', c === b));
        drawUniPreview();
      };
      return b;
    };
    grid.append(mk('', 'Tanpa template', null));
    UNI.templates.forEach((t) =>
      grid.append(mk(t.id, t.name, media(`/templates/universal/${encodeURIComponent(t.id)}/file`))));
  }
  UNI.template = localStorage.getItem('cu_uni_template') || '';
  if (!UNI.template || !UNI.templates.some((t) => t.id === UNI.template)) UNI.template = '';
  if (grid) {
    [...grid.children].forEach((c) => {
      const on = (c.dataset.tpl || '') === UNI.template;
      c.classList.toggle('on', on);
      c.setAttribute('aria-checked', String(on));
    });
  }
  UNI.logoPath = localStorage.getItem('cu_creator_logo') || '';
  const ln = $('uni-logo-name');
  if (ln) ln.textContent = UNI.logoPath ? UNI.logoPath.split(/[\\/]/).pop() : 'belum ada';
  const _lsz = $('uni-logo-size');
  if (_lsz) {
    const sv = parseInt(localStorage.getItem('cu_logo_size') || '60', 10);
    _lsz.value = String(Math.max(5, Math.min(100, Number.isFinite(sv) ? sv : 60)));
    const lv = $('uni-logo-size-val');
    if (lv) lv.textContent = `${_lsz.value}%`;
    const dy = $('uni-logo-dirty');
    if (dy) dy.classList.add('hidden');
  }
  UNI.fx = localStorage.getItem('cu_title_fx') || 'normal';
  if (!UNI_FX.some(([id]) => id === UNI.fx)) UNI.fx = 'normal';
  const fxGrid = $('uni-fx');
  if (fxGrid && !fxGrid.children.length) {
    UNI_FX.forEach(([id, name, sample]) => {
      const b = el('button', { class: `fx-card fx-${id}`, type: 'button', role: 'radio',
        'aria-checked': 'false', title: name },
        el('span', { class: 'fx-thumb' }),
        el('span', {}, name));
      b.querySelector('.fx-thumb').innerHTML = sample;
      b.onclick = () => {
        UNI.fx = id;
        localStorage.setItem('cu_title_fx', id);
        [...fxGrid.children].forEach((c) => {
          c.classList.toggle('on', c === b);
          c.setAttribute('aria-checked', String(c === b));
        });
        drawUniPreview();
      };
      fxGrid.append(b);
    });
  }
  if (fxGrid) {
    [...fxGrid.children].forEach((c, i) => {
      const on = UNI_FX[i] && UNI_FX[i][0] === UNI.fx;
      c.classList.toggle('on', on);
      c.setAttribute('aria-checked', String(on));
    });
  }
  uniFillChannels();
  const bc = $('uni-brand-color'), bs = $('uni-brand-size');
  if (bc) {
    UNI.brandColor = localStorage.getItem('cu_brand_color') || '';
    bc.value = UNI.brandColor;
    bc.onchange = () => {
      UNI.brandColor = bc.value;
      localStorage.setItem('cu_brand_color', UNI.brandColor);
      drawUniPreview();
    };
  }
  if (bs) {
    UNI.brandSize = localStorage.getItem('cu_brand_size') || '';
    bs.value = UNI.brandSize;
    bs.onchange = () => {
      UNI.brandSize = bs.value;
      localStorage.setItem('cu_brand_size', UNI.brandSize);
      drawUniPreview();
    };
  }
  drawUniPreview();
}

// ---------- Variasi Bentuk Font Judul (preview) ----------

const _escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// wrap teks ke baris — estimasi sama dengan _wrap_text di backend/render.py (0.52em/karakter)
function _tfWrap(text, fsPx, maxWPx) {
  const cpl = Math.max(4, Math.floor(maxWPx / (fsPx * 0.52)));
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = `${cur} ${w}`.trim();
    if (cur && t.length > cpl) { lines.push(cur); cur = w; } else { cur = t; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}
// bagi kata jadi dua grup seimbang — sama dengan _split_two di backend
function _tfSplit2(text) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length <= 1) return [text || '', ''];
  const h = Math.ceil(words.length / 2);
  return [words.slice(0, h).join(' '), words.slice(h).join(' ')];
}

// Gaya 2-baris: hollow, yellow_box, twotone, lowerthird (sama dengan backend)
const TF_TWO = new Set(['hollow', 'yellow_box', 'twotone', 'lowerthird']);

function setFrameTitle(elm, text, frame, fsPx, maxWPx, light) {
  frame = frame || 'normal';
  const L = (t) => `<span class="tf-l">${_escHtml(t)}</span>`;
  let inner;
  if (TF_TWO.has(frame)) {
    const [a, b] = _tfSplit2(text);
    inner = `<span class="tf-a">${_tfWrap(a, fsPx, maxWPx).map(L).join('')}</span>`;
    if (b) inner += `<span class="tf-b">${_tfWrap(b, fsPx, maxWPx).map(L).join('')}</span>`;
  } else {
    inner = _tfWrap(text, fsPx, maxWPx).map(L).join('');
  }
  elm.innerHTML = `<span class="tf tf-${frame} ${light ? 'tf-light' : 'tf-dark'}">${inner}</span>`;
}

// ---------- Kontras otomatis teks channel thd latar (sampling canvas) ----------
const _lumaCv = document.createElement('canvas');
_lumaCv.width = _lumaCv.height = 48;
let _lumaCtx = null;

// Rata-rata luminance (0..255) area `er` (screen px) pada `img` (object-fit: cover
// di dalam box `ir`). Mengembalikan null bila gambar belum siap / CORS.
function imgLuma(img, er, ir) {
  try {
    if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight || !ir.width) return null;
    const ctx = _lumaCtx || (_lumaCtx = _lumaCv.getContext('2d', { willReadFrequently: true }));
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const s = Math.max(ir.width / iw, ir.height / ih);           // object-fit: cover
    const dw = iw * s, dh = ih * s;
    const ox = ir.left + (ir.width - dw) / 2, oy = ir.top + (ir.height - dh) / 2;
    let sx = (er.left - ox) / s, sy = (er.top - oy) / s;
    let sw = er.width / s, sh = er.height / s;
    sx = Math.max(0, Math.min(iw - 1, sx)); sy = Math.max(0, Math.min(ih - 1, sy));
    sw = Math.min(sw, iw - sx); sh = Math.min(sh, ih - sy);
    if (sw < 2 || sh < 2) return null;
    ctx.clearRect(0, 0, 48, 48);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 48, 48);
    const d = ctx.getImageData(0, 0, 48, 48).data;
    let t = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) {
      t += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++;
    }
    return n ? t / n : null;
  } catch { return null; }
}

// Terapkan kelas kontras ke elemen teks: gelap → putih+outline hitam,
// terang → hitam #111 + outline putih. null (tak terbaca) → putih aman.
// ukuran font nama channel — mirror _brand_fs di backend/render.py
function brandFs(text, availW, dh, fy, baseFs) {
  const m = Number(UNI.brandSize) || 0;
  if (m > 0) return Math.max(10, Math.round(m * fy));
  const norm = 1920 / Math.max(1, dh);
  const fit = (availW * norm) / Math.max(1, (text || 'x').length) / 0.55;
  const hi = Math.max(baseFs * 1.8, 57.6);
  return Math.max(10, Math.round(Math.min(hi, fit) * fy));
}

// badge ikon platform: warna kontras latar (atau warna manual), huruf lawannya
function applyBadgeContrast(badgeEl, imgEl) {
  if (!badgeEl || !imgEl) return;
  const mc = (UNI.brandColor || '').trim();
  let bg, fg;
  if (mc) {
    bg = mc;
    const r = parseInt(mc.slice(1, 3), 16), g = parseInt(mc.slice(3, 5), 16), b = parseInt(mc.slice(5, 7), 16);
    fg = (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5 ? '#111' : '#fff';
  } else {
    const l = imgLuma(imgEl, badgeEl.getBoundingClientRect(), imgEl.getBoundingClientRect());
    const light = l !== null && l >= 140;
    bg = light ? '#111111' : '#FFFFFF';
    fg = light ? '#FFFFFF' : '#111111';
  }
  badgeEl.style.background = bg;
  badgeEl.style.color = fg;
}

function applyChanContrast(textEl, imgEl) {
  if (!textEl || !imgEl) return;
  const mc = (UNI.brandColor || '').trim();
  textEl.classList.remove('ct-light', 'ct-dark', 'ct-manual');
  textEl.style.color = '';
  if (mc) {
    // override manual: stroke dipilih dari luminance warna itu
    const r = parseInt(mc.slice(1, 3), 16), g = parseInt(mc.slice(3, 5), 16), b = parseInt(mc.slice(5, 7), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    textEl.classList.add('ct-manual', lum < 0.5 ? 'cm-d' : 'cm-l');
    textEl.style.color = mc;
    return;
  }
  const l = imgLuma(imgEl, textEl.getBoundingClientRect(), imgEl.getBoundingClientRect());
  const light = l !== null && l >= 140;
  textEl.classList.toggle('ct-light', light);
  textEl.classList.toggle('ct-dark', !light);
}

function drawUniPreview() {
  const stage = $('uni-stage');
  if (!stage) return;
  // kanvas virtual per format: Landscape 1920×1080 (16:9), lainnya 1080×1920 (9:16)
  const isLand = fmtChoice.get() === 'landscape';
  const DW = isLand ? 1920 : 1080;
  const DH = isLand ? 1080 : 1920;
  stage.style.width = isLand ? '320px' : '240px';
  stage.style.aspectRatio = isLand ? '16 / 9' : '9 / 16';
  const cv = $('uni-canvas');
  if (cv) {
    cv.style.width = `${DW}px`;
    cv.style.height = `${DH}px`;
    cv.style.transform = `scale(${(stage.clientWidth / DW).toFixed(4)})`;
  }
  // mode viral (Face 9:16 / Blur BG / Landscape): video full + overlay, tanpa template
  const isTpl = ['template916', 'square'].includes(fmtChoice.get());
  if (cv) cv.classList.toggle('viral', !isTpl);
  const vl = $('vf-layer');
  if (vl) vl.hidden = isTpl;
  // mode viral: grid template disembunyikan, grid Variasi Bentuk Font naik ke atas
  const tw = $('uni-tpl-wrap');
  if (tw) tw.classList.toggle('hidden', !isTpl);
  const uc = document.querySelector('.uni-controls');
  if (uc) uc.classList.toggle('viral-mode', !isTpl);
  if (!isTpl) { drawViralPreview(); return; }
  const bg = $('uni-bg');
  if (UNI.template) {
    const src = media(`/templates/universal/${encodeURIComponent(UNI.template)}/file`);
    if (bg.getAttribute('src') !== src) bg.src = src;
    bg.onload = () => drawUniPreview(); // sampling kecerahan butuh gambar termuat
    bg.hidden = false;
  } else {
    bg.hidden = true;
    bg.removeAttribute('src');
  }
  const isSq = fmtChoice.get() === 'square';
  $('uni-video').classList.toggle('square', isSq);
  const chan = (($('pv-channel') && $('pv-channel').textContent) || '').trim();
  $('uni-chan').textContent = chan || '';
  const pvTitle = (($('pv-title') && $('pv-title').textContent) || '').trim();
  const tt = $('uni-titletext');
  const ttText = (pvTitle && !/^\(tanpa judul\)$/i.test(pvTitle)) ? pvTitle : 'Judul video sumber';
  const font = ($('tpl-font') && $('tpl-font').value) || '';
  const size = parseInt($('tpl-size') && $('tpl-size').value, 10) || 162;
  const color = ($('tpl-color') && $('tpl-color').value) || '#111111';
  if (font) { ensureFont(font); tt.style.fontFamily = `"${font}", sans-serif`; }
  else tt.style.fontFamily = '';
  tt.style.color = color || '#111111';
  // ukuran font = px pada kanvas 1920px tinggi; auto-fit agar muat di kotak 890×230
  const box = $('uni-titlebox');
  tt.textContent = ttText;
  let px = size;
  tt.style.fontSize = `${px}px`;
  for (let i = 0; i < 30 && box && tt.scrollHeight > box.clientHeight - 8 && px > 18; i++) {
    px = Math.max(18, px - 3);
    tt.style.fontSize = `${px}px`;
  }
  // template bingkai tipografi: kotak putih → dekorasi gelap (tf-light)
  setFrameTitle(tt, ttText, UNI.fx, px, 810, true);
  const pvImg = $('pv-img'), vi = $('uni-video-img');
  if (pvImg && !pvImg.classList.contains('hidden') && pvImg.src) {
    if (vi.getAttribute('src') !== pvImg.src) vi.src = pvImg.src;
    vi.hidden = false;
    vi.onerror = () => { vi.hidden = true; };
  } else {
    vi.hidden = true;
    vi.removeAttribute('src');
  }
  const lg = $('uni-logo');
  if (UNI.logoPath) {
    const src = media(`/img-file?path=${encodeURIComponent(UNI.logoPath)}`);
    if (lg.getAttribute('src') !== src) lg.src = src;
    lg.hidden = false;
    // slider % → px kanvas 1080 (100% = 480px → 1% = 4.8px)
    lg.style.width = `${((Number($('uni-logo-size').value || 60)) * 4.8).toFixed(1)}px`;
    lg.onerror = () => { lg.hidden = true; };
  } else {
    lg.hidden = true;
    lg.removeAttribute('src');
  }
  const soc = $('uni-soc');
  soc.innerHTML = '';
  const bgImg = $('uni-bg');
  UNI_CHAN_KEYS.forEach((k) => {
    const v = ($(`uni-ch-${k}`) && $(`uni-ch-${k}`).value || '').trim();
    if (!v) return;
    const [dx, dy] = UNI_SOC_POS[k];
    const sp = el('span', { style: `left:${dx}px;top:${dy}px;` }, v);
    soc.append(sp);
    applyChanContrast(sp, bgImg);
    sp.style.fontSize = `${brandFs(v, 390, DH, DH / 1920, 28)}px`;
  });
  const chEl = $('uni-chan');
  if (chEl) chEl.style.fontSize = `${brandFs(chan, 620, DH, DH / 1920, 32)}px`;
  applyChanContrast(chEl, bgImg);
}

// ---------- Overlay viral (Face 9:16 / Blur BG / Landscape) ----------

function drawViralPreview() {
  const vl = $('vf-layer');
  if (!vl) return;
  const fmt = fmtChoice.get();
  const isBlur = fmt === 'blurbg916';
  const isLand = fmt === 'landscape';
  const isGaming = fmt === 'gaming916';
  vl.classList.toggle('vf-blur', isBlur);
  vl.classList.toggle('vf-land', isLand);
  vl.classList.toggle('vf-gaming', isGaming);
  const pvImg = $('pv-img'), vi = $('vf-img');
  const pvSrc = (pvImg && !pvImg.classList.contains('hidden') && pvImg.src) ? pvImg.src : '';
  if (pvSrc) {
    if (vi.getAttribute('src') !== pvSrc) vi.src = pvSrc;
    vi.onload = () => drawViralPreview(); // sampling kecerahan butuh gambar termuat
    vi.hidden = false;
    vi.onerror = () => { vi.hidden = true; };
    // latar blur = sumber gambar yang sama, hanya tampil di mode Blur BG
    const vb = $('vf-bgblur');
    if (vb) {
      if (vb.getAttribute('src') !== pvSrc) vb.src = pvSrc;
      vb.onload = () => drawViralPreview();
      vb.hidden = !isBlur;
      vb.onerror = () => { vb.hidden = true; };
    }
    // mode Gaming: panel gameplay = sumber yang sama di paruh bawah
    const vg = $('vf-game');
    if (vg) {
      if (vg.getAttribute('src') !== pvSrc) vg.src = pvSrc;
      vg.onload = () => drawViralPreview();
      vg.hidden = false;
      vg.onerror = () => { vg.hidden = true; };
    }
  } else {
    vi.hidden = true;
    const vb = $('vf-bgblur');
    if (vb) { vb.hidden = true; vb.removeAttribute('src'); }
    const vg = $('vf-game');
    if (vg) { vg.hidden = true; vg.removeAttribute('src'); }
  }
  // tinggi panel facecam mengikuti slider "Tinggi bagian facecam"
  if (isGaming) {
    const sp = Number(($('split') && $('split').value) || 50);
    vl.style.setProperty('--fc', `${Math.max(25, Math.min(60, sp))}%`);
  } else {
    vl.style.removeProperty('--fc');
  }
  const chan = (($('pv-channel') && $('pv-channel').textContent) || '').trim();
  $('vf-chan').textContent = chan.toUpperCase();
  const pvTitle = (($('pv-title') && $('pv-title').textContent) || '').trim();
  const tt = $('vf-title');
  const ttText = (pvTitle && !/^\(tanpa judul\)$/i.test(pvTitle)) ? pvTitle.toUpperCase() : 'JUDUL HOOK VIRAL';
  tt.textContent = ttText;
  const font = ($('tpl-font') && $('tpl-font').value) || '';
  const size = parseInt($('tpl-size') && $('tpl-size').value, 10) || 162;
  if (font) { ensureFont(font); tt.style.fontFamily = `"${font}", sans-serif`; }
  else tt.style.fontFamily = '';
  let col = ($('tpl-color') && $('tpl-color').value) || '#FFFFFF';
  if (col === '#111111') col = '#FFFFFF'; // judul viral di atas video → jangan gelap
  tt.style.color = col;
  // Landscape: kanvas 1920×1080 → skala font mengikuti tinggi desain (×0.5625)
  const fsScale = isLand ? 0.5625 : 1;
  let px = Math.min(260, size) * fsScale;
  tt.style.fontSize = `${px}px`;
  for (let i = 0; i < 30 && tt.scrollHeight > tt.clientHeight - 12 && px > 40; i++) {
    px -= 3;
    tt.style.fontSize = `${px}px`;
  }
  setFrameTitle(tt, ttText, UNI.fx, px, isLand ? 1450 : 960, false);
  const lg = $('vf-logo');
  if (UNI.logoPath) {
    const src = media(`/img-file?path=${encodeURIComponent(UNI.logoPath)}`);
    if (lg.getAttribute('src') !== src) lg.src = src;
    lg.hidden = false;
    lg.style.width = `${((Number($('uni-logo-size').value || 60)) * 4.8).toFixed(1)}px`;
    lg.onerror = () => { lg.hidden = true; };
  } else {
    lg.hidden = true;
    lg.removeAttribute('src');
  }
  const soc = $('vf-soc');
  soc.innerHTML = '';
  const creditBg = isBlur ? $('vf-bgblur') : $('vf-img');
  const socBg = isBlur ? $('vf-bgblur') : (isGaming ? $('vf-game') : $('vf-img'));
  const chanUp = ($('vf-chan').textContent || '').trim();
  const cvH = isLand ? 1080 : 1920;
  const fyV = cvH / 1920;
  $('vf-chan').style.fontSize = `${brandFs(chanUp, isLand ? 1100 : 560, cvH, fyV, 30)}px`;
  applyChanContrast(document.querySelector('.vf-credit-t i'), creditBg);
  applyChanContrast($('vf-chan'), creditBg);
  (isBlur ? VF_SOC_BLUR : VF_SOC).forEach(([k, badge, bcol, x, y]) => {
    void x; void y; // Landscape: posisi diatur CSS flex (static), lainnya inline
    const v = ($(`uni-ch-${k}`) && $(`uni-ch-${k}`).value || '').trim();
    const item = el('div', { class: 'vs-item', style: `left:${x}px;top:${y}px;` },
      el('span', { class: 'vs-badge' }, badge));
    if (v) {
      const nm = el('span', { class: 'vs-name' }, v);
      nm.style.fontSize = `${brandFs(v, 320, cvH, fyV, 26)}px`;
      item.append(nm);
      soc.append(item);
      applyChanContrast(nm, socBg);
      applyBadgeContrast(item.querySelector('.vs-badge'), socBg);
      return;
    }
    soc.append(item);
    applyBadgeContrast(item.querySelector('.vs-badge'), socBg);
  });
}

if ($('uni-logo-pick')) {
  $('uni-logo-pick').onclick = async () => {
    try {
      let p = null;
      if (isWeb) {
        const f = await pickBrowserFile('.png,.jpg,.jpeg,.webp');
        if (f) p = (await uploadFile('asset', f)).path;
      } else {
        p = await K.pickImage();
      }
      if (!p) return;
      UNI.logoPath = p;
      localStorage.setItem('cu_creator_logo', p);
      $('uni-logo-name').textContent = p.split(/[\\/]/).pop();
      drawUniPreview();
    } catch (e) { toast(e.message, true); }
  };
  $('uni-logo-size').addEventListener('input', () => {
    $('uni-logo-size-val').textContent = `${$('uni-logo-size').value}%`;
    const dy = $('uni-logo-dirty');
    if (dy) dy.classList.remove('hidden');
    drawUniPreview();
  });
  $('uni-logo-save').onclick = () => {
    const v = Math.max(5, Math.min(100, parseInt($('uni-logo-size').value, 10) || 60));
    localStorage.setItem('cu_logo_size', String(v));
    const dy = $('uni-logo-dirty');
    if (dy) dy.classList.add('hidden');
    toast(`Ukuran logo ${v}% tersimpan.`);
  };
  $('uni-chan-save').onclick = () => {
    const p = uniChannelNames();
    if (!Object.keys(p).length) return toast('Isi minimal satu nama channel dulu.', true);
    const profs = uniChanProfiles().filter((x) => JSON.stringify(x) !== JSON.stringify(p));
    profs.push(p);
    localStorage.setItem('cu_chan_profiles', JSON.stringify(profs.slice(-10)));
    uniFillChannels();
    toast('Profil channel tersimpan.');
  };
}

// ---------- Caption Editor ----------

const ED = {
  clip: null, words: [], overrides: {}, styleId: null, session: null, raf: 0,
  source: { width: 1920, height: 1080, duration_s: 0 }, facecam: null, heatmap: [],
  gamingCrop: { mode: 'auto', facecam: null, gameplay: null },
  start_s: 0, end_s: 30, segments: [], curSeg: 0, timeline: [], peak: null, wordsVersion: 0, wordsTimer: null,
};

function groupWords(ws, maxWords, maxChars = 64) {
  const groups = [];
  let cur = [];
  let curLen = 0;
  ws.forEach((w, i) => {
    curLen += w.t.length + (cur.length ? 1 : 0);
    cur.push(w);
    const nxt = ws[i + 1];
    if (cur.length >= maxWords || curLen > maxChars || /[.,?!…;:]$/.test(w.t) || (nxt && nxt.s - w.e > 0.5) || !nxt) {
      groups.push(cur);
      cur = [];
      curLen = 0;
    }
  });
  return groups;
}

// Samakan backend/captions.py::_caption_breaks — maks 2 baris ±32 huruf.
function capBreaks(texts) {
  const total = texts.reduce((a, t) => a + t.length, 0) + Math.max(0, texts.length - 1);
  const cpl = total <= 64 ? 32 : Math.max(32, Math.ceil(total / 2));
  const breaks = new Set();
  let lineLen = 0, lines = 1;
  texts.forEach((t, i) => {
    const need = t.length + (lineLen ? 1 : 0);
    if (lineLen && lineLen + need > cpl && lines < 2) { breaks.add(i); lines++; lineLen = t.length; }
    else lineLen += need;
  });
  return breaks;
}

function edStyle() { return STYLES.find((x) => x.id === ED.styleId) || STYLES[0]; }
function edActiveWords() {
  return ED.words
    .map((w) => ({ ...w, t: (ED.overrides[w.i] ?? w.orig).trim() }))
    .filter((w) => w.t);
}

// ---------- Gaming Manual Crop ----------

function gcSourceAR() {
  const v = $('ed-video');
  const w = (v && v.videoWidth) || ED.source.width || 1920;
  const h = (v && v.videoHeight) || ED.source.height || 1080;
  return w / Math.max(1, h);
}
function gcSplit() { return Math.max(0.25, Math.min(0.60, Number($('ed-split').value || 40) / 100)); }
function gcNormRatio(which) {
  const split = gcSplit();
  const outAR = 9 / 16;
  const targetPixelRatio = which === 'facecam' ? (outAR / split) : (outAR / (1 - split));
  return targetPixelRatio / gcSourceAR();
}
function gcFitBox(box, which) {
  const nr = gcNormRatio(which);
  let [x, y, w, h] = box;
  const cx = x + w / 2;
  const cy = y + h / 2;
  h = Math.max(0.08, Math.min(1, h));
  w = h * nr;
  if (w > 1) { w = 1; h = w / nr; }
  if (w < 0.08) { w = 0.08; h = Math.min(1, w / nr); w = h * nr; }
  x = Math.max(0, Math.min(1 - w, cx - w / 2));
  y = Math.max(0, Math.min(1 - h, cy - h / 2));
  return [x, y, w, h];
}
function gcDefaultBoxes() {
  const nrFc = gcNormRatio('facecam');
  const nrGp = gcNormRatio('gameplay');
  let fc;
  if (ED.facecam && ED.facecam.rect && ED.facecam.rect.length === 4) {
    const [x0, y0, x1, y1] = ED.facecam.rect;
    fc = gcFitBox([x0, y0, Math.max(0.12, x1 - x0), Math.max(0.12, y1 - y0)], 'facecam');
  } else if (ED.facecam && typeof ED.facecam.cx === 'number') {
    const h = Math.max(0.22, Math.min(0.45, (ED.facecam.h || 0.12) * 2.5));
    const w = Math.min(0.9, h * nrFc);
    fc = gcFitBox([ED.facecam.cx - w / 2, ED.facecam.cy - h * 0.45, w, h], 'facecam');
  } else {
    const h = 0.30;
    const w = Math.min(0.5, h * nrFc);
    fc = gcFitBox([0.03, 0.04, w, h], 'facecam');
  }
  const gpH = Math.min(1, 1 / Math.max(nrGp, 1));
  const gpW = gpH * nrGp;
  const gp = gcFitBox([(1 - gpW) / 2, (1 - gpH) / 2, gpW, gpH], 'gameplay');
  return { facecam: fc, gameplay: gp };
}
function gcEnsureBoxes() {
  const defs = gcDefaultBoxes();
  if (!Array.isArray(ED.gamingCrop.facecam) || ED.gamingCrop.facecam.length !== 4) ED.gamingCrop.facecam = defs.facecam;
  else ED.gamingCrop.facecam = gcFitBox(ED.gamingCrop.facecam, 'facecam');
  if (!Array.isArray(ED.gamingCrop.gameplay) || ED.gamingCrop.gameplay.length !== 4) ED.gamingCrop.gameplay = defs.gameplay;
  else ED.gamingCrop.gameplay = gcFitBox(ED.gamingCrop.gameplay, 'gameplay');
}
function gcIsManual() { return ED.format === 'gaming916' && ED.gamingCrop.mode === 'manual'; }

function gcRenderBoxes() {
  if (!gcIsManual()) return;
  gcEnsureBoxes();
  $('gc-board').style.aspectRatio = String(gcSourceAR());
  for (const [key, id] of [['facecam', 'gc-box-fc'], ['gameplay', 'gc-box-gp']]) {
    const [x, y, w, h] = ED.gamingCrop[key];
    const b = $(id);
    b.style.left = `${x * 100}%`;
    b.style.top = `${y * 100}%`;
    b.style.width = `${w * 100}%`;
    b.style.height = `${h * 100}%`;
  }
}

let layoutRequest = 0;
let layoutTimer;
let currentLayout;

function refreshLayout() {
  closeRenderedFrame();
  const revision = ++layoutRequest;
  clearTimeout(layoutTimer);
  currentLayout = null;
  if (!ED.clip || gcIsManual()) return;
  const cid = ED.clip.id;
  const body = {
    format: ED.format, face_tracking: $('ed-face').checked, gaming_split: gcSplit(), gaming_crop: ED.gamingCrop,
    start_s: ED.start_s, end_s: ED.end_s, segments: ED.segments,
    hook_clip_on: $('ed-hook-clip').checked, peak_s: ED.peak, format_options: ED.formatOptions,
  };
  $('ed-stage-hint').textContent = 'Memuat framing…';
  layoutTimer = setTimeout(async () => {
    try {
      const layout = await api(`/clips/${cid}/layout`, { method: 'POST', body });
      if (revision !== layoutRequest) return;
      currentLayout = layout;
      $('ed-stage-hint').textContent = layout.provisional
        ? 'Framing sementara. Render akan menganalisis wajah untuk potongan ini.'
        : 'Preview mengikuti susunan panel dan area crop ekspor.';
      drawOverlay();
    } catch (err) {
      if (revision === layoutRequest) $('ed-stage-hint').textContent = `Framing belum tersedia. ${err.message}`;
    }
  }, 80);
}

function currentShot() {
  if (!currentLayout) return null;
  const t = edRel();
  return currentLayout.shots.find((s) => s.e > t) || currentLayout.shots.at(-1);
}

function drawLayoutFrame(canvas, video) {
  const layout = currentLayout;
  const shot = currentShot();
  if (!shot || video.readyState < 2) return;
  const stage = $('ed-stage');
  const w = Math.max(2, Math.round(stage.clientWidth * devicePixelRatio));
  const h = Math.max(2, Math.round(stage.clientHeight * devicePixelRatio));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  const vw = video.videoWidth, vh = video.videoHeight;
  ctx.fillStyle = shot.color || 'black';
  ctx.fillRect(0, 0, w, h);
  if (shot.kind === 'template') {
    drawTemplateFrame(ctx, video, shot, w, h);
    return;
  }
  if (shot.boxes) {
    const sx = vw / layout.source_width, sy = vh / layout.source_height;
    const top = shot.boxes.length === 1 ? h : Math.round(h * (shot.top || layout.height / 2) / layout.height);
    shot.boxes.forEach((box, i) => {
      if (!box) {
        drawVideoFit(ctx, video, w, i ? h - top : top, i ? top : 0);
        return;
      }
      const [bw, bh, x, y] = box;
      ctx.drawImage(video, x * sx, y * sy, bw * sx, bh * sy, 0, i ? top : 0, w, i ? h - top : top);
    });
    return;
  }
  if (shot.kind === 'blur') {
    const fill = Math.max(w / vw, h / vh);
    ctx.save();
    ctx.filter = `blur(${Math.max(1, shot.blur * w / layout.width)}px) brightness(${1 - shot.dim})`;
    ctx.drawImage(video, (w - vw * fill) / 2, (h - vh * fill) / 2, vw * fill, vh * fill);
    ctx.restore();
  }
  const fit = Math.min(w / vw, h / vh);
  ctx.drawImage(video, (w - vw * fit) / 2, (h - vh * fit) * (shot.y ?? 0.5), vw * fit, vh * fit);
}

// ---------- Template Frame 9:16: template background & preset branding ----------

ED.brand = { templates: [], presets: [], loaded: false };
const brandImgs = {};

function brandImg(url) {
  if (!url) return null;
  if (!brandImgs[url]) {
    const img = new Image();
    img.src = url;
    img.onload = () => { if ($('view-editor')?.classList.contains('on')) drawOverlay(); };
    brandImgs[url] = img;
  }
  const im = brandImgs[url];
  return im.complete && im.naturalWidth ? im : null;
}

async function pickAssetPath() {
  const p = await K.pickImage();
  if (!p) return null;
  if (isWeb) return { path: (await uploadFile('asset', p)).path, name: p.name };
  return { path: p, name: String(p).split(/[\\/]/).pop() };
}

function tplOpts() {
  return ED.formatOptions?.template916 || {};
}

function saveTplOpts(patch) {
  ED.formatOptions.template916 = { ...tplOpts(), ...patch };
}

// Samakan backend render.py::_src_text — selalu 'Source : X', anti dobel prefix.
function srcText(raw) {
  const t = (raw || '').replace(/^\s*(source|sumber)\s*:\s*/i, '').trim();
  return t ? `Source : ${t}` : '';
}

// Samakan backend render.py::_contrast_color — luminance kotak → warna font.
function contrastColor(hex) {
  const h = (hex || '#ffffff').replace('#', '');
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  if ([r, g, b].some(Number.isNaN)) return '#111111';
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#111111' : '#ffffff';
}

async function loadBrand() {
  fillBrandUi();
  if (ED.brand.loaded) return;
  try {
    const [t, p] = await Promise.all([api('/brand/templates'), api('/brand/presets')]);
    ED.brand.templates = t.templates || [];
    ED.brand.presets = p.presets || [];
    ED.brand.loaded = true;
  } catch (e) { toast(e.message, true); }
  fillBrandUi();
}

function fillBrandUi() {
  const opts = tplOpts();
  const sel = $('ed-tpl');
  sel.replaceChildren(el('option', { value: '' }, '— Tanpa template (latar gelap) —'),
    ...ED.brand.templates.map((t) => el('option', { value: t.id }, t.name)));
  sel.value = ED.brand.templates.some((t) => t.id === opts.template_id) ? opts.template_id : '';
  const psel = $('ed-preset');
  psel.replaceChildren(el('option', { value: '' }, '— Tanpa preset —'),
    ...ED.brand.presets.map((p) => el('option', { value: p.id }, p.name)));
  psel.value = ED.brand.presets.some((p) => p.id === opts.preset_id) ? opts.preset_id : '';
  $('ed-tpl-y').value = opts.y ?? 0.235;
  $('ed-tpl-title').value = opts.title || '';
  $('ed-tpl-source').value = opts.source || '';
  const fsel = $('ed-tpl-font');
  if (fsel && !fsel.options.length) {
    fsel.append(el('option', { value: '' }, '— Default (Poppins ExtraBold) —'));
    FONTS.forEach((n) => fsel.append(el('option', { value: n }, n)));
  }
  if (fsel) fsel.value = opts.title_font || '';
  const boxColor = opts.box_color || '#ffffff';
  $('ed-tpl-tcolor').value = opts.title_color || contrastColor(boxColor);
  $('ed-tpl-bcolor').value = boxColor;
  syncPresetForm();
}

function syncPresetForm() {
  const p = ED.brand.presets.find((x) => x.id === $('ed-preset').value);
  $('ed-preset-name').value = p?.channel_name || '';
  $('ed-preset-source').value = p?.source_text || '';
  $('ed-preset-st').textContent = p ? '' : 'Pilih preset atau buat baru.';
}

// Mirror backend pngbox.fit_title: estimasi lebar + wrap per kata +
// perkecil font sampai <=3 baris & kotak muat (min_size = batas terbaca).
function tplEstW(text, fs) {
  let caps = 0;
  for (const ch of text) {
    if (!/[A-Za-z]/.test(ch) || (ch >= 'A' && ch <= 'Z')) caps++;
  }
  return text.length * fs * 0.52 + caps * fs * 0.06;
}
function tplWrapEst(txt, fs, maxW) {
  const words = (txt || '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (cur && tplEstW(t, fs) > maxW) { lines.push(cur); cur = w; }
    else cur = t;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [txt || ''];
}
function tplFitTitle(title, width, fs0, maxLines = 3, minSize = 38, maxBoxH = 653) {
  const txt = (title || '').trim();
  let fs = Math.max(Math.round(fs0), minSize);
  let padX, padY, lineH, lines, boxH, innerW;
  for (;;) {
    padX = Math.round(fs * 1.0); padY = Math.round(fs * 0.75); lineH = Math.round(fs * 1.30);
    innerW = Math.max(40, width - 2 * padX);
    lines = tplWrapEst(txt, fs, innerW);
    boxH = lines.length * lineH + 2 * padY;
    if ((lines.length <= maxLines && boxH <= maxBoxH) || fs <= minSize) break;
    fs = Math.max(minSize, Math.trunc(fs * 0.92));
  }
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    let last = lines[lines.length - 1];
    while (last && tplEstW(last + ' …', fs) > innerW) {
      const i = last.lastIndexOf(' ');
      if (i < 0) break;
      last = last.slice(0, i);
    }
    lines[lines.length - 1] = `${last} …`.trim();
    boxH = lines.length * lineH + 2 * padY;
  }
  return { tsize: fs, lines, lineH, boxH, padX, padY };
}

// Susunannya otomatis: Source di puncak → kotak putih judul → video 16:9 →
// nama channel samar di dalam video (selaras dengan backend render.py).
function drawTemplateFrame(ctx, video, shot, w, h) {
  // Mirror backend render.py::_tpl_layout — semua hitungan dalam ruang 1080x1920
  // lalu diskalakan k = h/1920 ke piksel canvas.
  ctx.fillStyle = '#0B0F17';
  ctx.fillRect(0, 0, w, h);
  const opts = tplOpts();
  const tpl = ED.brand.templates.find((t) => t.id === (shot.template_id ?? opts.template_id));
  const tplImg = tpl ? brandImg(media(`/brand/templates/${tpl.id}/file`)) : null;
  if (tplImg) {
    const s = Math.max(w / tplImg.naturalWidth, h / tplImg.naturalHeight);
    const dw = tplImg.naturalWidth * s, dh = tplImg.naturalHeight * s;
    ctx.drawImage(tplImg, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  const vw = video.videoWidth, vh0 = video.videoHeight;
  const vh_f = 1080 * vh0 / vw;                    // tinggi video ruang-frame
  const vh = vh_f * (h / 1920);
  const k = h / 1920;
  const clip = ED.clip || {};
  const preset = ED.brand.presets.find((p) => p.id === (shot.preset_id ?? opts.preset_id));
  const chan = (clip.source_channel || '').trim();
  const source = srcText(opts.source || preset?.source_text || chan);
  const name = (preset?.channel_name || '').trim();
  const title = (opts.title || '').trim() || (clip.hook_title || '').trim();

  // --- metrik kotak judul: font menyusut agar <=3 baris muat (mirror backend fit_title) ---
  const usz = parseInt(opts.title_size, 10) || 0;
  const tsize0 = usz ? Math.max(24, Math.min(200, usz))
                     : Math.round(Math.min(162, Math.max(44, vh_f * 0.30)));
  const fit = title ? tplFitTitle(title, 1080, tsize0) : null;
  const tsize = fit ? fit.tsize : tsize0;
  const padX = fit ? fit.padX : tsize, padY = fit ? fit.padY : tsize * 0.75;
  const lineH = fit ? fit.lineH : tsize * 1.30;
  const titleLines = fit ? fit.lines : [];
  const boxH_f = titleLines.length ? fit.boxH : 0;
  const gap_f = 58;                                // H*0.03
  // posisi video: didorong ke bawah bila kotak judul tinggi (area aman);
  // default digeser ±3–4% ke atas, subtitle ikut naik (lihat drawOverlay)
  let y = Number(shot.y ?? opts.y ?? 0.235);
  y = Math.max(0, Math.min(1, y));
  const vy_y = (1920 - vh_f) * y;
  const top_zone = boxH_f ? 0.19 * 1920 : 0.12 * 1920;
  const vy_min = top_zone + boxH_f + gap_f;
  const vy_f = Math.max(vy_min, Math.min(vy_y, 1920 - vh_f));
  const box_top_f = vy_f - gap_f - boxH_f;
  const src_y_f = Math.max(0.10 * 1920, box_top_f - 52);
  const vy = vy_f * k, box_top = box_top_f * k, boxH = boxH_f * k;

  ctx.drawImage(video, 0, vy, w, vh);

  // --- Posisi 3: teks Source rata tengah tepat di atas kotak judul ---
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  if (source) {
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.font = `600 ${Math.round(36 * k)}px "Poppins", sans-serif`;
    ctx.lineWidth = Math.max(1, 36 * k * 0.14);
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 36 * k * 0.22;
    ctx.shadowOffsetY = 36 * k * 0.1;
    ctx.textBaseline = 'top';
    ctx.strokeText(source, w / 2, src_y_f * k);
    ctx.fillText(source, w / 2, src_y_f * k);
    ctx.restore();
  }

  // --- Posisi 2: kotak solid + judul di atas tepi video ---
  if (title && boxH > 0) {
    const bcolor = opts.box_color || '#ffffff';
    const tcolor = opts.title_color || contrastColor(bcolor);
    const tfont = opts.title_font || 'Poppins ExtraBold';
    ensureFont(tfont);   // muat FontFace bila font kustom (nama family internal)
    ctx.save();
    ctx.globalAlpha = 0.97;
    ctx.fillStyle = bcolor;
    const r = Math.max(4, tsize * 0.42 * k);
    ctx.beginPath();
    ctx.roundRect(0, box_top, w, boxH, r);
    ctx.fill();
    ctx.restore();
    // judul: baris hasil fit_title (sudah dipecah per kata, <=3 baris),
    // blok di tengah vertikal kotak — sama dengan baris Dialogue backend
    ctx.save();
    ctx.fillStyle = tcolor;
    ctx.font = `800 ${Math.round(tsize * k)}px "${tfont}", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lh = lineH * k;
    const y0 = box_top + boxH / 2 - (titleLines.length - 1) * lh / 2;
    titleLines.forEach((ln, i) => ctx.fillText(ln, w / 2, y0 + i * lh));
    ctx.restore();
  }

  // --- Posisi 4: nama channel samar di pojok kiri atas DI DALAM video ---
  if (name) {
    ctx.save();
    ctx.globalAlpha = 0.4;
    ctx.fillStyle = '#fff';
    ctx.font = `600 ${Math.round(42 * k)}px "Poppins", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.lineWidth = Math.max(1, 42 * k * 0.05);
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.strokeText(name, w * 0.045, vy + 1920 * 0.024 * k);
    ctx.fillText(name, w * 0.045, vy + 1920 * 0.024 * k);
    ctx.restore();
  }
}

function drawVideoFit(ctx, video, w, h, y) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const fit = Math.min(w / vw, h / vh);
  ctx.drawImage(video, (w - vw * fit) / 2, y + (h - vh * fit) / 2, vw * fit, vh * fit);
}

function gcDrawCanvases() {
  const manual = gcIsManual();
  const prev = $('ed-gaming-preview');
  prev.classList.toggle('hidden', !manual && !currentLayout);
  if (!manual) {
    if (currentLayout) drawLayoutFrame(prev, $('ed-video'));
    return;
  }
  gcEnsureBoxes();
  const v = $('ed-video');
  const hasVideo = v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0;

  // 1. Papan crop (video sumber penuh)
  const board = $('gc-board');
  const c1 = $('gc-canvas');
  const bw = Math.max(2, Math.round(board.clientWidth * (window.devicePixelRatio || 1)));
  const bh = Math.max(2, Math.round(board.clientHeight * (window.devicePixelRatio || 1)));
  if (c1.width !== bw || c1.height !== bh) { c1.width = bw; c1.height = bh; }
  const ctx1 = c1.getContext('2d');
  ctx1.clearRect(0, 0, bw, bh);
  if (hasVideo) {
    ctx1.drawImage(v, 0, 0, bw, bh);
    // sedikit redupkan keseluruhan supaya kotak crop makin jelas terbaca
    ctx1.fillStyle = 'rgba(5, 8, 15, 0.34)';
    ctx1.fillRect(0, 0, bw, bh);
    // tampilkan area crop dengan kecerahan penuh
    for (const key of ['gameplay', 'facecam']) {
      const [x, y, w, h] = ED.gamingCrop[key];
      ctx1.drawImage(v, x * v.videoWidth, y * v.videoHeight, w * v.videoWidth, h * v.videoHeight,
        x * bw, y * bh, w * bw, h * bh);
    }
  }

  // 2. Preview 9:16 langsung (atas Facecam, bawah Gameplay)
  const stage = $('ed-stage');
  const pw = Math.max(2, Math.round(stage.clientWidth * (window.devicePixelRatio || 1)));
  const ph = Math.max(2, Math.round(stage.clientHeight * (window.devicePixelRatio || 1)));
  if (prev.width !== pw || prev.height !== ph) { prev.width = pw; prev.height = ph; }
  const ctx2 = prev.getContext('2d');
  ctx2.fillStyle = '#06090f';
  ctx2.fillRect(0, 0, pw, ph);
  if (hasVideo) {
    const faceH = Math.round(ph * gcSplit());
    const gameplayH = ph - faceH;
    const faceY = ED.gamingCrop.swap ? gameplayH : 0;
    const gameplayY = ED.gamingCrop.swap ? 0 : faceH;
    for (const [key, y, h] of [['facecam', faceY, faceH], ['gameplay', gameplayY, gameplayH]]) {
      if (key === 'gameplay' && ED.gamingCrop.gameplay_fit) {
        drawVideoFit(ctx2, v, pw, h, y);
        continue;
      }
      const [x, sy, sw, sh] = ED.gamingCrop[key];
      ctx2.drawImage(v, x * v.videoWidth, sy * v.videoHeight, sw * v.videoWidth, sh * v.videoHeight, 0, y, pw, h);
    }
  }
}

function gcSetupInteractions() {
  const board = $('gc-board');
  let drag = null;
  board.addEventListener('pointerdown', (ev) => {
    const boxEl = ev.target.closest('.crop-box');
    if (!boxEl) return;
    ev.preventDefault();
    const which = boxEl.dataset.box;
    const handle = ev.target.dataset.h || 'move';
    board.querySelectorAll('.crop-box').forEach((b) => b.classList.toggle('active', b === boxEl));
    const rect = board.getBoundingClientRect();
    drag = {
      which, handle, rect,
      startX: ev.clientX, startY: ev.clientY,
      orig: [...ED.gamingCrop[which]],
      nr: gcNormRatio(which),
    };
    boxEl.setPointerCapture(ev.pointerId);
  });
  board.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const { which, handle, rect, startX, startY, orig, nr } = drag;
    const [ox, oy, ow, oh] = orig;
    const dx = (ev.clientX - startX) / Math.max(1, rect.width);
    const dy = (ev.clientY - startY) / Math.max(1, rect.height);
    if (handle === 'move') {
      const nx = Math.max(0, Math.min(1 - ow, ox + dx));
      const ny = Math.max(0, Math.min(1 - oh, oy + dy));
      ED.gamingCrop[which] = [nx, ny, ow, oh];
    } else {
      const ax = handle.includes('w') ? ox + ow : ox;
      const ay = handle.includes('n') ? oy + oh : oy;
      const maxW = handle.includes('w') ? ax : 1 - ax;
      const maxH = handle.includes('n') ? ay : 1 - ay;
      const px = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
      const py = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
      const candW = handle.includes('w') ? ax - px : px - ax;
      const candH = handle.includes('n') ? ay - py : py - ay;
      let nh = Math.max(candH, candW / nr);
      const minH = Math.max(0.08, 0.08 / nr);
      const capH = Math.min(maxH, maxW / nr);
      nh = Math.max(Math.min(minH, capH), Math.min(capH, nh));
      const nw = nh * nr;
      const nx = handle.includes('w') ? ax - nw : ax;
      const ny = handle.includes('n') ? ay - nh : ay;
      ED.gamingCrop[which] = [Math.max(0, nx), Math.max(0, ny), nw, nh];
    }
    gcRenderBoxes();
    gcDrawCanvases();
  });
  const endDrag = () => { drag = null; };
  board.addEventListener('pointerup', endDrag);
  board.addEventListener('pointercancel', endDrag);

  document.querySelectorAll('[data-fc-corner]').forEach((btn) => {
    btn.addEventListener('click', () => {
      gcEnsureBoxes();
      const [, , w, h] = ED.gamingCrop.facecam;
      const m = 0.02;
      const c = btn.dataset.fcCorner;
      const x = c.includes('r') ? Math.max(0, 1 - w - m) : m;
      const y = c.includes('b') ? Math.max(0, 1 - h - m) : m;
      ED.gamingCrop.facecam = [x, y, w, h];
      gcRenderBoxes();
      gcDrawCanvases();
    });
  });
  $('gc-reset').onclick = () => {
    const defs = gcDefaultBoxes();
    ED.gamingCrop.facecam = defs.facecam;
    ED.gamingCrop.gameplay = defs.gameplay;
    gcRenderBoxes();
    gcDrawCanvases();
  };
  $('gc-apply-all').onclick = async () => {
    if (!ED.clip) return;
    gcEnsureBoxes();
    const b = $('gc-apply-all');
    b.disabled = true;
    try {
      const r = await api(`/sessions/${ED.clip.session_id}/gaming-crop`, {
        method: 'PUT',
        body: { gaming_crop: ED.gamingCrop, gaming_split: gcSplit(), set_format: true },
      });
      toast(`Crop Gaming diterapkan ke semua ${r.updated} klip di sesi ini.`);
    } catch (e) { toast(e.message, true); }
    b.disabled = false;
  };
}
gcSetupInteractions();

function fmtDurDec(s) {
  if (!Number.isFinite(s)) return '0:00.0';
  s = Math.max(0, s);
  const whole = Math.floor(s);
  const tenths = Math.floor((s - whole) * 10 + 1e-6);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const sec = String(whole % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}.${tenths}` : `${m}:${sec}.${tenths}`;
}

function edIsCompiled() { return Array.isArray(ED.segments) && ED.segments.length > 0; }
function edSourceDur() {
  const v = $('ed-video');
  const vd = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
  return Math.max(vd, Number(ED.source.duration_s) || 0, ED.end_s || 0, 10);
}
function edTotalDur() {
  const last = ED.timeline.at(-1);
  return last ? last.offset + (last.e - last.s) : 0;
}
function edMapRelToSrc(relT) {
  const idx = ED.timeline.findIndex((sg, i) => i + 1 === ED.timeline.length || relT < ED.timeline[i + 1].offset);
  if (idx < 0) return null;
  const sg = ED.timeline[idx];
  return {srcT: Math.max(sg.s, Math.min(sg.e, sg.s + (relT - sg.offset))), segIdx: idx};
}
function edRel() {
  const sg = ED.timeline[ED.curSeg];
  return sg ? sg.offset + Math.max(0, Math.min(sg.e - sg.s, $('ed-video').currentTime - sg.s)) : 0;
}
function edSegmentIndex(idx) {
  return idx + ED.timeline.length - ED.segments.length;
}
function edSyncPeakBounds() {
  const peak = $('ed-peak');
  peak.min = 0;
  peak.max = edSourceDur();
  peak.step = 'any';
  peak.value = ED.peak ?? (ED.start_s + (ED.end_s - ED.start_s) * 0.65);
}

function edRefreshWords(segmentIndex = null, sourceTime = null) {
  clearTimeout(ED.wordsTimer);
  const version = ++ED.wordsVersion;
  const video = $('ed-video');
  video.pause();
  ED.timeline = [];
  ED.words = [];
  renderWords();
  edRenderDurUi();
  drawOverlay();
  ED.wordsTimer = setTimeout(async () => {
    try {
      const q = new URLSearchParams({
        start_s: ED.start_s, end_s: ED.end_s, segments: JSON.stringify(ED.segments),
        hook_clip_on: $('ed-hook-clip').checked,
      });
      if (ED.peak != null) q.set('peak_s', ED.peak);
      const r = await api(`/clips/${ED.clip.id}/words?${q}`);
      if (version !== ED.wordsVersion) return;
      ED.timeline = r.timeline;
      ED.words = r.words;
      ED.curSeg = segmentIndex == null ? 0 : edSegmentIndex(segmentIndex);
      const sg = ED.timeline[ED.curSeg] || ED.timeline[0];
      video.currentTime = sourceTime != null && sourceTime >= sg.s && sourceTime < sg.e ? sourceTime : sg.s;
      edRenderDurUi();
      renderWords();
      drawOverlay();
    } catch (e) { if (version === ED.wordsVersion) toast(e.message, true); }
  }, 150);
}

function edRenderDurUi() {
  if (!ED.clip) return;
  const compiled = edIsCompiled();
  $('ed-trim-box').classList.toggle('hidden', compiled);
  $('ed-segs-box').classList.toggle('hidden', !compiled);
  const tot = edTotalDur();
  const srcD = edSourceDur();
  if (!compiled) {
    $('ed-dur-badge').textContent = `${tot.toFixed(1)} dtk · sumber ${fmtDur(srcD)}`;
    $('ed-start-val').textContent = fmtDurDec(ED.start_s);
    $('ed-end-val').textContent = fmtDurDec(ED.end_s);
  } else {
    $('ed-dur-badge').textContent = `${ED.segments.length} potongan · total ${tot.toFixed(1)} dtk`;
    const box = $('ed-segs-list');
    box.innerHTML = '';
    ED.segments.forEach((sg, idx) => {
      const d = Math.max(0.5, sg.e - sg.s);
      const adjust = (edge, delta) => {
        const lim = edSourceDur();
        if (edge === 's') {
          const ns = Math.max(0, Math.min(sg.e - 0.8, sg.s + delta));
          sg.s = Math.round(ns * 100) / 100;
        } else {
          const ne = Math.min(lim, Math.max(sg.s + 0.8, sg.e + delta));
          sg.e = Math.round(ne * 100) / 100;
        }
        edOnRangeUpdated(idx, edge === 's' ? sg.s : Math.max(sg.s, sg.e - 1.5));
      };
      box.append(el('div', { class: `seg-item${edSegmentIndex(idx) === ED.curSeg ? ' now' : ''}`, 'data-seg': String(idx) },
        el('span', { class: 'seg-idx tnum' }, `#${idx + 1}`),
        el('div', { class: 'seg-meta' },
          el('span', { class: 'seg-time tnum' }, `${fmtDurDec(sg.s)} – ${fmtDurDec(sg.e)} (${d.toFixed(1)} dtk)`),
          sg.note ? el('span', { class: 'seg-note', title: sg.note }, sg.note) : null),
        el('div', { class: 'seg-acts' },
          el('button', { type: 'button', class: 'ghost xs', title: 'Putar potongan ini', onclick: () => {
            if (!ED.timeline.length) return;
            ED.curSeg = edSegmentIndex(idx);
            const v = $('ed-video');
            v.currentTime = sg.s;
            v.play().catch(() => {});
            edRenderDurUi();
          } }, '▶'),
          el('button', { type: 'button', class: 'ghost xs', title: 'Mundurkan awal 2 detik', onclick: () => adjust('s', -2) }, 'Awal −2s'),
          el('button', { type: 'button', class: 'ghost xs', title: 'Majukan awal 2 detik', onclick: () => adjust('s', 2) }, '+2s'),
          el('button', { type: 'button', class: 'ghost xs', title: 'Pendekkan akhir 2 detik', onclick: () => adjust('e', -2) }, 'Akhir −2s'),
          el('button', { type: 'button', class: 'ghost xs', title: 'Perpanjang akhir 2 detik', onclick: () => adjust('e', 2) }, '+2s'),
          el('button', { type: 'button', class: 'ghost xs', title: 'Hapus potongan ini', disabled: ED.segments.length <= 1, onclick: () => {
            if (ED.segments.length <= 1) return;
            ED.segments.splice(idx, 1);
            edOnRangeUpdated(Math.min(idx, ED.segments.length - 1));
          } }, '×'))));
    });
  }
  $('ed-seek').max = tot.toFixed(2);
  edSyncPeakBounds();
  edHookUi();
  if (typeof tlRender === 'function') tlRender(!TL.drag);
}

function edOnRangeUpdated(segmentIndex = null, sourceTime = null) {
  if (edIsCompiled()) {
    ED.start_s = Math.min(...ED.segments.map((x) => x.s));
    ED.end_s = Math.max(...ED.segments.map((x) => x.e));
  }
  refreshLayout();
  edRefreshWords(segmentIndex, sourceTime);
}

// ---------- v2.1: Visual Timeline Edit Video (Mini CapCut) ----------

const TL = {
  zoom: 1,
  winStart: 0,
  winEnd: 60,
  selSeg: 0,
  drag: null,
};

function tlCalcWindow() {
  const srcD = edSourceDur();
  let cMin = ED.start_s;
  let cMax = ED.end_s;
  if (edIsCompiled()) {
    cMin = Math.min(...ED.segments.map((x) => x.s));
    cMax = Math.max(...ED.segments.map((x) => x.e));
  }
  if ($('ed-hook-clip').checked && ED.peak != null) {
    cMin = Math.min(cMin, ED.peak);
    cMax = Math.max(cMax, Math.min(srcD, ED.peak + 5));
  }
  const span = Math.max(10, cMax - cMin);
  const pad = Math.max(15, Math.min(90, span * 0.45));
  const ws = Math.max(0, cMin - pad);
  const we = Math.min(srcD, Math.max(ws + 10, cMax + pad));
  return { ws, we };
}

function tlTimeToPct(t) {
  const span = Math.max(0.1, TL.winEnd - TL.winStart);
  return Math.max(0, Math.min(100, ((t - TL.winStart) / span) * 100));
}

function tlClientXToTime(clientX) {
  const track = $('tl-track');
  const rect = track.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  return TL.winStart + ratio * (TL.winEnd - TL.winStart);
}

function tlSeekToSource(srcT) {
  const lim = edSourceDur();
  const t = Math.max(0, Math.min(lim, srcT));
  const v = $('ed-video');
  const tlIdx = ED.timeline.findIndex((sg) => t >= sg.s - 0.02 && t <= sg.e + 0.02);
  if (tlIdx >= 0) {
    ED.curSeg = tlIdx;
    if (edIsCompiled()) {
      const base = ED.timeline.length - ED.segments.length;
      if (tlIdx >= base) TL.selSeg = tlIdx - base;
    }
  }
  if (Number.isFinite(t)) v.currentTime = t;
  tlUpdatePlayhead();
  drawOverlay();
}

function tlDrawHeatmap() {
  const cvs = $('tl-heat');
  if (!cvs) return;
  const lane = $('tl-video-lane');
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(2, Math.round(lane.clientWidth * dpr));
  const h = Math.max(2, Math.round(lane.clientHeight * dpr));
  if (cvs.width !== w || cvs.height !== h) { cvs.width = w; cvs.height = h; }
  const ctx = cvs.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  const hm = ED.heatmap;
  if (!Array.isArray(hm) || !hm.length) return;
  const span = Math.max(0.1, TL.winEnd - TL.winStart);
  const pts = [];
  for (const pt of hm) {
    const s = Number(pt.s ?? pt.start_time ?? 0);
    const e = Number(pt.e ?? pt.end_time ?? s);
    const val = Math.max(0, Math.min(1, Number(pt.v ?? pt.value ?? 0)));
    if (e < TL.winStart || s > TL.winEnd) continue;
    const mid = (s + e) * 0.5;
    const x = ((mid - TL.winStart) / span) * w;
    const y = h - val * (h * 0.78) - 2 * dpr;
    pts.push([x, y]);
  }
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], h);
  for (const [x, y] of pts) ctx.lineTo(x, y);
  ctx.lineTo(pts[pts.length - 1][0], h);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(245, 179, 1, 0.34)');
  grad.addColorStop(1, 'rgba(245, 179, 1, 0.03)');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.strokeStyle = 'rgba(245, 179, 1, 0.52)';
  ctx.lineWidth = 1.5 * dpr;
  ctx.stroke();
}

function tlRenderRuler() {
  const ruler = $('tl-ruler');
  if (!ruler) return;
  ruler.innerHTML = '';
  const span = Math.max(1, TL.winEnd - TL.winStart);
  const pxW = Math.max(300, $('tl-track').clientWidth || 600);
  const targetSteps = Math.max(4, Math.floor(pxW / 86));
  const raw = span / targetSteps;
  const nice = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const step = nice.find((n) => n >= raw) || Math.ceil(raw / 60) * 60;
  const minor = step >= 10 ? step / 2 : (step >= 2 ? 1 : 0.5);
  const first = Math.ceil(TL.winStart / minor) * minor;
  for (let t = first; t <= TL.winEnd + 0.001; t += minor) {
    const isMajor = Math.abs((t / step) - Math.round(t / step)) < 0.02;
    const pct = ((t - TL.winStart) / span) * 100;
    if (pct < 0 || pct > 99.5) continue;
    ruler.append(el('span', {
      class: isMajor ? 'tl-tick tnum' : 'tl-tick minor',
      style: `left:${pct.toFixed(3)}%`,
    }, isMajor ? fmtDur(t) : ''));
  }
}

function tlRenderCaps() {
  const lane = $('tl-cap-lane');
  if (!lane) return;
  lane.innerHTML = '';
  const active = edActiveWords();
  if (!active.length) return;
  const span = Math.max(0.1, TL.winEnd - TL.winStart);
  // Kelompokkan kata per frasa agar mudah dibaca di zoom 1x maupun 2x/4x
  const phrases = [];
  let cur = null;
  for (const w of active) {
    const ws = Number(w.src_s);
    const we = ws + Math.max(0.15, Number(w.e) - Number(w.s));
    if (!cur || cur.words.length >= 7 || (ws - cur.e > 1.25) || (we - cur.s > 6.5) || ws < cur.s) {
      cur = { s: ws, e: we, words: [w.t], seg: w.seg };
      phrases.push(cur);
    } else {
      cur.e = Math.max(cur.e, we);
      cur.words.push(w.t);
    }
  }
  for (const ph of phrases) {
    if (ph.e < TL.winStart || ph.s > TL.winEnd) continue;
    const left = Math.max(0, ((ph.s - TL.winStart) / span) * 100);
    const right = Math.min(100, ((ph.e - TL.winStart) / span) * 100);
    const width = Math.max(1.2, right - left);
    const txt = ph.words.join(' ');
    const chip = el('div', {
      class: 'tl-cap-chip',
      style: `left:${left.toFixed(3)}%;width:${width.toFixed(3)}%`,
      title: `${fmtDurDec(ph.s)} · ${txt}`,
      onclick: (ev) => {
        ev.stopPropagation();
        if (ph.seg != null) ED.curSeg = ph.seg;
        tlSeekToSource(ph.s);
      },
    }, txt);
    lane.append(chip);
  }
}

function tlRenderHook() {
  const hook = $('tl-hook');
  if (!hook) return;
  const on = $('ed-hook-clip').checked && ED.peak != null;
  hook.classList.toggle('hidden', !on);
  if (!on) return;
  const srcD = edSourceDur();
  const s = Math.max(0, Math.min(srcD, Number(ED.peak)));
  const e = Math.min(srcD, s + 5);
  const span = Math.max(0.1, TL.winEnd - TL.winStart);
  const left = ((s - TL.winStart) / span) * 100;
  const width = Math.max(2.2, ((e - s) / span) * 100);
  hook.style.left = `${Math.max(0, Math.min(97, left)).toFixed(3)}%`;
  hook.style.width = `${Math.min(100 - Math.max(0, left), width).toFixed(3)}%`;
  hook.title = `Hook 5 detik: ${fmtDurDec(s)} – ${fmtDurDec(e)} (geser untuk pindah)`;
}

function tlRenderSegs() {
  const box = $('tl-segs');
  if (!box) return;
  box.innerHTML = '';
  const compiled = edIsCompiled();
  const list = compiled
    ? ED.segments.map((sg, i) => ({ s: sg.s, e: sg.e, idx: i, label: `#${i + 1} · ${(sg.e - sg.s).toFixed(1)}d` }))
    : [{ s: ED.start_s, e: ED.end_s, idx: -1, label: `Klip · ${Math.max(0, ED.end_s - ED.start_s).toFixed(1)} dtk` }];
  const span = Math.max(0.1, TL.winEnd - TL.winStart);
  for (const item of list) {
    const left = ((item.s - TL.winStart) / span) * 100;
    const width = ((item.e - item.s) / span) * 100;
    const isActive = compiled ? item.idx === TL.selSeg : true;
    const segEl = el('div', {
      class: `tl-seg${isActive ? ' active' : ''}`,
      'data-idx': String(item.idx),
      style: `left:${left.toFixed(3)}%;width:${Math.max(1.2, width).toFixed(3)}%`,
      title: `${fmtDurDec(item.s)} – ${fmtDurDec(item.e)} (${(item.e - item.s).toFixed(1)} dtk)`,
    },
    el('span', { class: 'tl-h l', 'data-edge': 'l', title: 'Tarik tepi kiri untuk potong/perpanjang awal' }),
    el('span', { class: 'tl-seg-lbl tnum' }, item.label),
    el('span', { class: 'tl-h r', 'data-edge': 'r', title: 'Tarik tepi kanan untuk potong/perpanjang akhir' }));
    box.append(segEl);
  }
  const delBtn = $('tl-del-seg');
  const rstBtn = $('tl-reset-segs');
  if (delBtn) delBtn.classList.toggle('hidden', !compiled || ED.segments.length <= 1);
  if (rstBtn) rstBtn.classList.toggle('hidden', !compiled);
}

function tlUpdatePlayhead() {
  const ph = $('tl-playhead');
  if (!ph || !ED.clip) return;
  const v = $('ed-video');
  const fallback = (ED.timeline[ED.curSeg] && ED.timeline[ED.curSeg].s) ?? ED.start_s;
  const srcT = (v.readyState >= 1 && Number.isFinite(v.currentTime)) ? v.currentTime : fallback;
  const pct = tlTimeToPct(srcT);
  ph.style.left = `${pct.toFixed(3)}%`;
  const tc = $('tl-timecode');
  if (tc) {
    const rel = edRel();
    const tot = edTotalDur();
    tc.textContent = `${fmtDurDec(rel)} / ${fmtDurDec(tot)} · Sumber ${fmtDurDec(srcT)}`;
  }
}

function tlRender(recalcWindow = false) {
  if (!ED.clip || !$('ed-timeline')) return;
  if (recalcWindow || TL.winEnd <= TL.winStart) {
    const { ws, we } = tlCalcWindow();
    TL.winStart = ws;
    TL.winEnd = we;
  }
  const track = $('tl-track');
  track.style.width = `${TL.zoom * 100}%`;
  tlRenderRuler();
  tlRenderSegs();
  tlRenderHook();
  tlRenderCaps();
  tlDrawHeatmap();
  tlUpdatePlayhead();
}

function tlSplitAtPlayhead() {
  if (!ED.clip) return;
  const v = $('ed-video');
  const srcT = Math.round((Number(v.currentTime) || 0) * 100) / 100;
  if (!edIsCompiled()) {
    if (srcT < ED.start_s + 0.8 || srcT > ED.end_s - 0.8) {
      return toast('Pindahkan garis merah (playhead) ke dalam klip (min. 0.8 dtk dari tepi) untuk memotong.', true);
    }
    ED.segments = [
      { s: ED.start_s, e: srcT, note: 'Bagian 1' },
      { s: srcT, e: ED.end_s, note: 'Bagian 2' },
    ];
    TL.selSeg = 1;
    edOnRangeUpdated(1, srcT);
    toast('Klip dipotong menjadi 2 segmen! Klik segmen lalu "Hapus segmen" untuk membuang bagian yang tidak perlu.');
    return;
  }
  if (ED.segments.length >= 30) return toast('Maksimal 30 potongan segmen.', true);
  const idx = ED.segments.findIndex((sg) => srcT >= sg.s + 0.8 && srcT <= sg.e - 0.8);
  if (idx < 0) {
    return toast('Pindahkan garis merah (playhead) ke dalam salah satu segmen (min. 0.8 dtk dari tepi) untuk memotong.', true);
  }
  const orig = ED.segments[idx];
  const leftSeg = { s: orig.s, e: srcT, note: orig.note || `Bagian ${idx + 1}` };
  const rightSeg = { s: srcT, e: orig.e, note: `Bagian ${idx + 2}` };
  ED.segments.splice(idx, 1, leftSeg, rightSeg);
  TL.selSeg = idx + 1;
  edOnRangeUpdated(idx + 1, srcT);
  toast(`Segmen #${idx + 1} dipotong di ${fmtDurDec(srcT)}.`);
}

function tlDeleteSelectedSeg() {
  if (!ED.clip || !edIsCompiled() || ED.segments.length <= 1) return;
  const idx = Math.max(0, Math.min(ED.segments.length - 1, TL.selSeg));
  const remDur = ED.segments.reduce((acc, sg, i) => (i === idx ? acc : acc + (sg.e - sg.s)), 0);
  if (remDur < 1.5) return toast('Total durasi potongan minimal 1.5 detik.', true);
  ED.segments.splice(idx, 1);
  TL.selSeg = Math.min(idx, ED.segments.length - 1);
  edOnRangeUpdated(TL.selSeg);
  toast(`Segmen #${idx + 1} dihapus.`);
}

function tlResetSegments() {
  if (!ED.clip || !edIsCompiled()) return;
  const lim = edSourceDur();
  let s = Math.min(...ED.segments.map((x) => x.s));
  let e = Math.max(...ED.segments.map((x) => x.e));
  if (e - s < 3.0) {
    e = Math.min(lim, s + 3.0);
    if (e - s < 3.0) s = Math.max(0, e - 3.0);
  }
  ED.segments = [];
  ED.start_s = Math.round(s * 100) / 100;
  ED.end_s = Math.round(e * 100) / 100;
  TL.selSeg = 0;
  edOnRangeUpdated(null, ED.start_s);
  toast('Semua potongan digabung kembali menjadi 1 klip utuh.');
}

function tlSetupInteractions() {
  const track = $('tl-track');
  if (!track) return;

  $('tl-play').onclick = () => $('ed-play').click();
  $('tl-split').onclick = tlSplitAtPlayhead;
  $('tl-del-seg').onclick = tlDeleteSelectedSeg;
  $('tl-reset-segs').onclick = tlResetSegments;

  document.querySelectorAll('#tl-zoom button').forEach((btn) => {
    btn.addEventListener('click', () => {
      TL.zoom = Number(btn.dataset.z) || 1;
      document.querySelectorAll('#tl-zoom button').forEach((b) => b.classList.toggle('on', b === btn));
      tlRender(false);
    });
  });

  track.addEventListener('pointerdown', (ev) => {
    if (!ED.clip) return;
    const handle = ev.target.closest('.tl-h');
    const hookEl = ev.target.closest('#tl-hook');
    const segEl = ev.target.closest('.tl-seg');
    const capEl = ev.target.closest('.tl-cap-chip');
    if (capEl) return; // ditangani onclick chip caption

    ev.preventDefault();
    const v = $('ed-video');
    v.pause();

    if (handle && segEl) {
      const idx = Number(segEl.dataset.idx);
      const edge = handle.dataset.edge;
      if (idx >= 0) TL.selSeg = idx;
      handle.classList.add('dragging');
      TL.drag = { type: edge === 'l' ? 'trim-l' : 'trim-r', idx, handleEl: handle, segEl, moved: false };
      track.setPointerCapture(ev.pointerId);
      return;
    }

    if (hookEl) {
      const startT = tlClientXToTime(ev.clientX);
      TL.drag = { type: 'hook', startT, origPeak: Number(ED.peak ?? ED.start_s), moved: false };
      track.setPointerCapture(ev.pointerId);
      return;
    }

    if (segEl) {
      const idx = Number(segEl.dataset.idx);
      if (idx >= 0 && idx !== TL.selSeg) {
        TL.selSeg = idx;
        tlRenderSegs();
      }
    }

    // Scrub playhead di ruler / area video / segmen
    TL.drag = { type: 'scrub', moved: false };
    track.setPointerCapture(ev.pointerId);
    tlSeekToSource(tlClientXToTime(ev.clientX));
  });

  track.addEventListener('pointermove', (ev) => {
    if (!TL.drag || !ED.clip) return;
    const d = TL.drag;
    d.moved = true;
    const srcD = edSourceDur();
    const t = tlClientXToTime(ev.clientX);

    if (d.type === 'scrub') {
      tlSeekToSource(t);
      return;
    }

    if (d.type === 'hook') {
      const dt = t - d.startT;
      const np = Math.round(Math.max(0, Math.min(Math.max(0, srcD - 1), d.origPeak + dt)) * 100) / 100;
      ED.peak = np;
      $('ed-peak').value = np;
      $('ed-peak-val').textContent = fmtDur(np);
      tlRenderHook();
      $('ed-video').currentTime = np;
      tlUpdatePlayhead();
      return;
    }

    const r = Math.round(t * 100) / 100;
    if (d.idx < 0) {
      // Single clip trim
      if (d.type === 'trim-l') {
        ED.start_s = Math.max(0, Math.min(ED.end_s - 3.0, r));
        $('ed-video').currentTime = ED.start_s;
      } else {
        ED.end_s = Math.min(srcD, Math.max(ED.start_s + 3.0, r));
        $('ed-video').currentTime = ED.end_s;
      }
      $('ed-start-val').textContent = fmtDurDec(ED.start_s);
      $('ed-end-val').textContent = fmtDurDec(ED.end_s);
      $('ed-dur-badge').textContent = `${(ED.end_s - ED.start_s).toFixed(1)} dtk · sumber ${fmtDur(srcD)}`;
    } else {
      // Multi-segment trim
      const sg = ED.segments[d.idx];
      if (!sg) return;
      const prev = ED.segments[d.idx - 1];
      const next = ED.segments[d.idx + 1];
      const minBound = prev ? prev.e : 0;
      const maxBound = next ? next.s : srcD;
      if (d.type === 'trim-l') {
        sg.s = Math.max(minBound, Math.min(sg.e - 0.8, r));
        $('ed-video').currentTime = sg.s;
      } else {
        sg.e = Math.min(maxBound, Math.max(sg.s + 0.8, r));
        $('ed-video').currentTime = sg.e;
      }
      const tot = ED.segments.reduce((acc, x) => acc + (x.e - x.s), 0);
      $('ed-dur-badge').textContent = `${ED.segments.length} potongan · total ${tot.toFixed(1)} dtk`;
    }
    tlRenderSegs();
    tlUpdatePlayhead();
  });

  const finishDrag = () => {
    if (!TL.drag) return;
    const d = TL.drag;
    TL.drag = null;
    if (d.handleEl) d.handleEl.classList.remove('dragging');
    if (!d.moved) return;
    if (d.type === 'trim-l' || d.type === 'trim-r') {
      const edgeT = d.idx < 0
        ? (d.type === 'trim-l' ? ED.start_s : Math.max(ED.start_s, ED.end_s - 1.5))
        : (d.type === 'trim-l' ? ED.segments[d.idx].s : Math.max(ED.segments[d.idx].s, ED.segments[d.idx].e - 1.5));
      edOnRangeUpdated(d.idx >= 0 ? d.idx : null, edgeT);
      tlRender(true);
    } else if (d.type === 'hook') {
      refreshLayout();
      edRefreshWords();
      tlRender(true);
    }
  };
  track.addEventListener('pointerup', finishDrag);
  track.addEventListener('pointercancel', finishDrag);

  // Shortcut keyboard di Editor: Spasi untuk Putar/Jeda, panah kiri/kanan di timeline untuk geser ±1 dtk
  window.addEventListener('keydown', (ev) => {
    if (!$('view-editor').classList.contains('on') || !ED.clip) return;
    if (!$('welcome-modal').classList.contains('hidden')) return;
    const ae = document.activeElement;
    const isInput = ae && (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(ae.tagName) || ae.isContentEditable);
    if (ev.code === 'Space' && !isInput) {
      ev.preventDefault();
      $('ed-play').click();
    } else if ((ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && ae === $('ed-timeline')) {
      ev.preventDefault();
      const delta = ev.key === 'ArrowRight' ? 1 : -1;
      tlSeekToSource(($('ed-video').currentTime || 0) + delta);
    }
  });
}
tlSetupInteractions();

document.querySelectorAll('[data-trim]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!ED.clip || edIsCompiled()) return;
    const edge = btn.dataset.trim;
    const delta = Number(btn.dataset.delta);
    const lim = edSourceDur();
    if (edge === 'start') {
      const ns = Math.max(0, Math.min(ED.end_s - 3, ED.start_s + delta));
      if (Math.abs(ns - ED.start_s) < 0.05) return toast(delta > 0 ? 'Durasi minimal 3 detik.' : 'Sudah di awal video.', true);
      ED.start_s = Math.round(ns * 100) / 100;
      $('ed-video').currentTime = ED.start_s;
    } else {
      const ne = Math.min(lim, Math.max(ED.start_s + 3, ED.end_s + delta));
      if (Math.abs(ne - ED.end_s) < 0.05) return toast(delta < 0 ? 'Durasi minimal 3 detik.' : 'Sudah di akhir video.', true);
      ED.end_s = Math.round(ne * 100) / 100;
      $('ed-video').currentTime = Math.max(ED.start_s, ED.end_s - 2.0);
    }
    edOnRangeUpdated(null, $('ed-video').currentTime);
  });
});

$('ed-set-start').onclick = () => {
  if (!ED.clip || edIsCompiled()) return;
  const ct = $('ed-video').currentTime;
  const ns = Math.max(0, Math.min(ED.end_s - 3, ct));
  ED.start_s = Math.round(ns * 100) / 100;
  edOnRangeUpdated(null, ct);
  toast(`Awal klip diatur ke ${fmtDurDec(ED.start_s)}.`);
};
$('ed-set-end').onclick = () => {
  if (!ED.clip || edIsCompiled()) return;
  const ct = $('ed-video').currentTime;
  const lim = edSourceDur();
  const ne = Math.min(lim, Math.max(ED.start_s + 3, ct));
  ED.end_s = Math.round(ne * 100) / 100;
  edOnRangeUpdated(null, ct);
  toast(`Akhir klip diatur ke ${fmtDurDec(ED.end_s)}.`);
};
$('ed-seg-add').onclick = () => {
  if (!ED.clip || !edIsCompiled()) return;
  const lim = edSourceDur();
  const s = Math.max(0, Math.min(lim - 1.5, $('ed-video').currentTime || 0));
  const e = Math.min(lim, s + 5.0);
  if (ED.segments.length >= 30) return toast('Maksimal 30 potongan.', true);
  const added = { s: Math.round(s * 100) / 100, e: Math.round(e * 100) / 100, note: 'Potongan tambahan' };
  ED.segments.push(added);
  ED.segments.sort((a, b) => a.s - b.s);
  edOnRangeUpdated(ED.segments.indexOf(added));
  toast('Potongan 5 detik ditambahkan.');
};

async function openEditor(cid) {
  clearTimeout(ED.wordsTimer);
  const version = ++ED.wordsVersion;
  let r;
  try { r = await api(`/clips/${cid}/words`); } catch (e) { return toast(e.message, true); }
  if (version !== ED.wordsVersion) return;
  ED.timeline = r.timeline;
  ED.peak = r.clip.peak_s;
  ED.clip = r.clip;
  ED.formatOptions = JSON.parse(r.clip.format_options || '{}');
  ED.words = r.words;
  ED.overrides = JSON.parse(r.clip.caption_overrides || '{}');
  ED.styleId = r.clip.caption_style_id || (r.style && r.style.id);
  ED.source = r.source || { width: 1920, height: 1080, duration_s: r.clip.end_s };
  ED.facecam = r.facecam || null;
  ED.heatmap = Array.isArray(r.heatmap) ? r.heatmap : [];
  ED.start_s = Number(r.clip.start_s);
  ED.end_s = Number(r.clip.end_s);
  ED.segments = clipSegs(r.clip).map((x) => ({ s: Number(x.s), e: Number(x.e), note: x.note || '' }));
  ED.curSeg = 0;
  TL.zoom = 1;
  TL.selSeg = 0;
  document.querySelectorAll('#tl-zoom button').forEach((b) => b.classList.toggle('on', b.dataset.z === '1'));
  let gc = {};
  try { gc = JSON.parse(r.clip.gaming_crop || '{}'); } catch { gc = {}; }
  ED.gamingCrop = {
    ...gc,
    mode: gc.mode === 'manual' ? 'manual' : 'auto',
    facecam: Array.isArray(gc.facecam) ? gc.facecam : null,
    gameplay: Array.isArray(gc.gameplay) ? gc.gameplay : null,
  };
  ED.titles = [];
  if (!STYLES.length) await loadStyles();
  show('editor');
  const c = ED.clip;
  $('ed-head').textContent = `Edit klip #${c.rank}`;
  initExports(c);
  ED.format = c.format;
  edFmt.set(c.format);
  edGmode.set(ED.gamingCrop.mode);
  $('ed-face').checked = !!c.face_tracking;
  $('ed-split').value = Math.round((c.gaming_split || 0.4) * 100);
  $('ed-hook-clip').checked = !!c.hook_clip_on;
  edRenderDurUi();
  edFormatUi();
  $('ed-title').value = c.hook_title;
  $('ed-title-ov').checked = !!c.title_overlay;
  $('ed-subs').checked = !!c.subtitle_on;
  const edTitles = $('ed-titles');
  edTitles.innerHTML = '';
  // alternatif judul dari AI (terbaik sudah terpasang di ed-title)
  let tOpts = [];
  try { tOpts = JSON.parse(c.title_options || '[]'); } catch { tOpts = []; }
  if (!Array.isArray(tOpts)) tOpts = [];
  tOpts.filter((t) => t && t !== c.hook_title).slice(0, 2).forEach((t) =>
    edTitles.append(el('button', { class: 'sm', type: 'button',
      onclick: () => { $('ed-title').value = t; drawOverlay(); } }, t)));
  edStageShape();
  const v = $('ed-video');
  v.src = media(`/sessions/${c.session_id}/source`);
  v.onloadedmetadata = () => {
    if (Number.isFinite(v.duration) && v.duration > 0 && !ED.source.duration_s) ED.source.duration_s = v.duration;
    if (ED.timeline.length) v.currentTime = ED.timeline[0].s;
    edRenderDurUi();
    gcRenderBoxes();
    tlRender(true);
    drawOverlay();
  };
  v.onloadeddata = () => { gcRenderBoxes(); drawOverlay(); };
  v.onerror = () => toast('Video sumber tidak bisa diputar (mungkin sudah dihapus). Caption tetap bisa diedit.', true);
  renderPresets();
  renderWords();
  fillCustomForm(edStyle());
  thInit();
  tlRender(true);
  drawOverlay();
}

const edFmt = choice('ed-format', (v) => { ED.format = v; edFormatUi(); });
const edGmode = choice('ed-gmode', (v) => {
  ED.gamingCrop.mode = v === 'manual' ? 'manual' : 'auto';
  if (ED.gamingCrop.mode === 'manual') gcEnsureBoxes();
  edFormatUi();
});
function edStageShape() {
  const f = ED.format;
  $('ed-stage').className = 'stage' + (f === 'square' ? ' square' : f === 'landscape' ? ' landscape' : f === 'blurbg916' ? ' blur' : '');
}
function edHookUi() {
  const c = ED.clip;
  if (!c) return;
  const on = $('ed-hook-clip').checked;
  $('ed-peak-box').classList.toggle('hidden', !on);
  if (!on) return;
  $('ed-peak-val').textContent = fmtDur(Number($('ed-peak').value));
  $('ed-peak-info').textContent = ED.timeline.map(sg => `${fmtDurDec(sg.s)}–${fmtDurDec(sg.e)}`).join(' → ');

}
const FRAMING_FIELDS = ['mode', 'x', 'y', 'zoom', 'background', 'color', 'blur', 'dim'];

function framingSettings() {
  const background = ED.formatOptions?.[ED.format]?.background;
  return {
    mode: 'auto', x: 0.5, y: 0.5, zoom: 1, blur: 24, dim: 0.08, color: '#000000', split_screen: true,
    ...(ED.formatOptions?.[ED.format] || {}),
    background: background === 'black' ? 'solid' : background || (ED.format === 'blurbg916' ? 'blur' : 'solid'),
  };
}

function showShotFraming() {
  const shot = currentShot();
  const options = framingSettings();
  const panel = $('ed-shot-framing');
  const visible = ED.format === 'face916' && options.mode === 'auto' && shot?.e > shot?.s;
  panel.classList.toggle('hidden', !visible);
  if (!visible) { delete panel.dataset.range; return; }
  const range = `${shot.s}-${shot.e}`;
  if (panel.dataset.range === range) return;
  panel.dataset.range = range;
  const saved = options.shots?.find((item) => item.s === shot.s && item.e === shot.e);
  $('ed-shot-range').textContent = `Shot ${fmtDur(shot.s)}–${fmtDur(shot.e)}`;
  for (const key of ['x', 'y', 'zoom']) $(`ed-shot-${key}`).value = saved?.[key] ?? (key === 'zoom' ? 1 : 0.5);
}

function setShotFraming(reset) {
  const shot = currentShot();
  if (!shot || shot.e <= shot.s) return;
  const options = framingSettings();
  const shots = (options.shots || []).filter((item) => item.s !== shot.s || item.e !== shot.e);
  if (!reset && shots.length >= 150) return toast('Maksimal 150 override shot.', true);
  if (!reset) shots.push({ s: shot.s, e: shot.e, x: Number($('ed-shot-x').value),
    y: Number($('ed-shot-y').value), zoom: Number($('ed-shot-zoom').value) });
  ED.formatOptions.face916 = { ...options, shots };
  delete $('ed-shot-framing').dataset.range;
  refreshLayout();
}
$('ed-shot-apply').onclick = () => setShotFraming(false);
$('ed-shot-reset').onclick = () => setShotFraming(true);

function showFraming() {
  const blurPreset = ED.format === 'blurbg916';
  const options = framingSettings();
  const fit = blurPreset || options.mode === 'fit' || (ED.format === 'landscape' && options.mode === 'auto');
  const fill = !blurPreset && options.mode === 'fill';
  const visible = { mode: !blurPreset, x: fill, y: fill || fit, zoom: fill,
    background: fit, color: fit && options.background === 'solid', blur: fit && options.background === 'blur', dim: fit && options.background === 'blur' };
  $('ed-framing').classList.toggle('hidden', ['gaming916', 'template916'].includes(ED.format));
  for (const key of FRAMING_FIELDS) {
    $(`ed-framing-${key}`).value = options[key];
    $(`ed-framing-${key}-label`).classList.toggle('hidden', !visible[key]);
  }
}

for (const key of FRAMING_FIELDS) {
  $(`ed-framing-${key}`).addEventListener('input', (event) => {
    if (!ED.clip) return;
    const input = event.target;
    const value = input.type === 'range' ? Number(input.value) : input.value;
    ED.formatOptions[ED.format] = { ...framingSettings(), [key]: value };
    if (input.tagName === 'SELECT') showFraming();
    refreshLayout();
  });
}

function edFormatUi() {
  const f = ED.format;
  const isGaming = f === 'gaming916';
  const manual = gcIsManual();
  $('ed-split-box').classList.toggle('hidden', !isGaming);
  $('ed-gmode-box').classList.toggle('hidden', !isGaming);
  $('ed-gaming-layout').classList.toggle('hidden', !isGaming);
  $('ed-gameplay-fit').checked = !!ED.gamingCrop.gameplay_fit;
  $('ed-gaming-swap').checked = !!ED.gamingCrop.swap;
  $('ed-no-facecam').checked = ED.gamingCrop.no_facecam === 'fit';
  $('ed-no-facecam').disabled = manual;
  $('ed-crop-box').classList.toggle('hidden', !manual);
  $('ed-split-val').textContent = `${$('ed-split').value}%`;
  $('ed-template-panel').classList.toggle('hidden', f !== 'template916');
  if (f === 'template916') loadBrand();
  $('ed-face').disabled = !['face916', 'square', 'gaming916'].includes(f) || manual;
  const isFace = f === 'face916';
  $('ed-split-screen-row').classList.toggle('hidden', !isFace);
  $('ed-split-screen-hint').classList.toggle('hidden', !isFace);
  $('ed-split-screen').checked = framingSettings().split_screen !== false;
  $('ed-stage-hint').textContent = manual
    ? 'Preview langsung sesuai area Facecam (atas) dan Gameplay (bawah) yang kamu pilih.'
    : 'Preview memakai video sumber dengan crop tengah. Posisi wajah dan layout 2 orang terlihat di hasil render.';
  edStageShape();
  showFraming();
  refreshLayout();
  edHookUi();
  if (manual) gcRenderBoxes();
  drawOverlay();
}
$('ed-split').addEventListener('input', edFormatUi);
$('ed-face').addEventListener('change', edFormatUi);
$('ed-split-screen').addEventListener('change', () => {
  if (!ED.clip || ED.format !== 'face916') return;
  ED.formatOptions.face916 = { ...framingSettings(), split_screen: $('ed-split-screen').checked };
  refreshLayout();
});

// ---------- Template Frame: kontrol panel ----------

$('ed-tpl').addEventListener('change', () => {
  saveTplOpts({ template_id: $('ed-tpl').value || null });
  refreshLayout();
});
$('ed-tpl-y').addEventListener('input', () => {
  saveTplOpts({ y: Number($('ed-tpl-y').value) });
  refreshLayout();
});
$('ed-tpl-upload').onclick = async () => {
  try {
    const picked = await pickAssetPath();
    if (!picked) return;
    const r = await api('/brand/templates', { method: 'POST', body: { path: picked.path, name: picked.name } });
    ED.brand.loaded = false;
    await loadBrand();
    saveTplOpts({ template_id: r.template.id });
    refreshLayout();
    toast('Template background disimpan.');
  } catch (e) { toast(e.message, true); }
};
$('ed-tpl-del').onclick = async () => {
  const id = $('ed-tpl').value;
  if (!id) return toast('Pilih template dulu.', true);
  const row = ED.brand.templates.find((t) => t.id === id);
  if (row?.builtin) return toast('Template bawaan tidak bisa dihapus.', true);
  try {
    await api(`/brand/templates/${id}`, { method: 'DELETE' });
    ED.brand.loaded = false;
    saveTplOpts({ template_id: null });
    await loadBrand();
    refreshLayout();
    toast('Template dihapus.');
  } catch (e) { toast(e.message, true); }
};
$('ed-preset').addEventListener('change', () => {
  saveTplOpts({ preset_id: $('ed-preset').value || null });
  syncPresetForm();
  refreshLayout();
});
$('ed-preset-new').onclick = async () => {
  try {
    const r = await api('/brand/presets', { method: 'POST', body: {} });
    ED.brand.loaded = false;
    await loadBrand();
    saveTplOpts({ preset_id: r.preset.id });
    fillBrandUi();
    $('ed-preset-name').focus();
    toast('Preset baru dibuat — isi lalu Simpan Preset.');
  } catch (e) { toast(e.message, true); }
};
$('ed-preset-del').onclick = async () => {
  const id = $('ed-preset').value;
  if (!id) return toast('Pilih preset dulu.', true);
  try {
    await api(`/brand/presets/${id}`, { method: 'DELETE' });
    ED.brand.loaded = false;
    saveTplOpts({ preset_id: null });
    await loadBrand();
    refreshLayout();
    toast('Preset dihapus.');
  } catch (e) { toast(e.message, true); }
};
$('ed-preset-save').onclick = async () => {
  const id = $('ed-preset').value;
  const channel = $('ed-preset-name').value.trim();
  const cur = ED.brand.presets.find((p) => p.id === id);
  const body = { name: channel || cur?.name || '', channel_name: channel,
    source_text: $('ed-preset-source').value };
  try {
    if (!id) return toast('Buat preset dulu dengan "+ Tambah Baru".', true);
    await api(`/brand/presets/${id}`, { method: 'PUT', body });
    ED.brand.loaded = false;
    await loadBrand();
    refreshLayout();
    $('ed-preset-st').textContent = 'Preset tersimpan.';
    toast('Preset channel tersimpan.');
  } catch (e) { toast(e.message, true); }
};
$('ed-tpl-title').addEventListener('input', (e) => {
  saveTplOpts({ title: e.target.value });
  refreshLayout();
});
$('ed-tpl-source').addEventListener('input', (e) => {
  saveTplOpts({ source: e.target.value });
  refreshLayout();
});
$('ed-tpl-font').addEventListener('change', (e) => {
  saveTplOpts({ title_font: e.target.value });
  refreshLayout();
});
$('ed-tpl-tcolor').addEventListener('input', (e) => {
  saveTplOpts({ title_color: e.target.value });
  refreshLayout();
});
$('ed-tpl-bcolor').addEventListener('input', (e) => {
  const box = e.target.value;
  const tc = contrastColor(box);               // auto-kontras luminance
  $('ed-tpl-tcolor').value = tc;
  saveTplOpts({ box_color: box, title_color: tc });
  refreshLayout();
});
for (const [id, key] of [['ed-gameplay-fit', 'gameplay_fit'], ['ed-gaming-swap', 'swap'], ['ed-no-facecam', 'no_facecam']]) {
  $(id).addEventListener('change', () => {
    ED.gamingCrop[key] = $(id).checked ? (key === 'no_facecam' ? 'fit' : true) : false;
    edFormatUi();
  });
}
$('ed-hook-clip').addEventListener('change', () => { refreshLayout(); edRefreshWords(); });
$('ed-peak').addEventListener('input', () => {
  ED.peak = Number($('ed-peak').value);
  refreshLayout();
  edRefreshWords();
});

function drawOverlay() {
  if (!ED.clip || !$('view-editor').classList.contains('on')) return;
  gcDrawCanvases();
  showShotFraming();
  const st = edStyle();
  if (!st) return;
  const t = edRel();
  const dur = edTotalDur();
  const stage = $('ed-stage');
  const H = stage.clientHeight;
  const land = ED.format === 'landscape';
  const px = st.font_size * (land ? 0.75 * H / 1080 : H / 1920);
  const cap = $('ed-ov-cap');
  cap.innerHTML = '';
  let y = st.position_y;
  if (ED.format === 'template916') y = Math.max(0.45, y - 0.04);  // samakan backend: subtitle naik ±4%
  if (currentShot()?.kind === 'dual') y = 0.5;
  if (ED.format === 'gaming916') {
    const shot = currentShot();
    if (gcIsManual()) y = ED.gamingCrop.swap ? 1 - gcSplit() : gcSplit();
    else if (shot?.kind === 'gaming') y = shot.top / currentLayout.height;
  }
  cap.style.top = `${y * 100}%`;
  if ($('ed-subs').checked) {
    const groups = groupWords(edActiveWords().filter(w => w.seg === ED.curSeg),
      Math.max(3, Math.min(6, st.words_per_line || 4)), 64);
    const stageW = stage.clientWidth || 1;
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      const nxt = gi + 1 < groups.length ? groups[gi + 1][0].s : (ED.timeline[ED.curSeg + 1]?.offset ?? dur);
      const hold = Math.min(nxt, g[g.length - 1].e + 0.4);
      if (t < g[0].s || t >= hold) continue;
      let active = 0;
      for (let k = 0; k < g.length; k++) if (t >= g[k].s) active = k;
      const tpl = st.template || '';
      const texts = g.map((w) => st.uppercase ? w.t.toUpperCase() : w.t);
      const breaks = capBreaks(texts);
      // font menyusut otomatis bila baris terpanjang > 84% lebar (sama dgn backend)
      const lens = [];
      let curLen = 0;
      texts.forEach((tx, i) => {
        if (breaks.has(i)) { lens.push(curLen); curLen = 0; }
        curLen += tx.length + (curLen ? 1 : 0);
      });
      lens.push(curLen);
      const maxlen = Math.max(...lens, 1);
      const estW = maxlen * px * 0.55;
      const avail = stageW * 0.84;
      const fscale = estW <= avail ? 1 : Math.max(0.55, avail / estW);
      const effPx = px * fscale;
      const lineOf = [];
      let li = 0;
      texts.forEach((tx, i) => { if (breaks.has(i)) li++; lineOf.push(li); });
      const nLines = Math.max(...lineOf) + 1;
      const o = Math.max(0, st.outline_px * (land ? 0.75 * H / 1080 : H / 1920));
      for (let L = 0; L < nLines; L++) {
        const line = el('div');
        Object.assign(line.style, {
          fontFamily: `"${st.font_family}"`, fontSize: `${effPx}px`, fontWeight: st.bold ? '700' : '400',
          color: st.color, textAlign: 'center',
        });
        if (st.box) {
          const bg = tpl === 'berita' ? 'rgba(0,0,0,0.8)' : st.outline_color;
          Object.assign(line.style, { background: bg, padding: `${o * 0.6}px ${o}px`, boxDecorationBreak: 'clone', display: 'inline-block' });
        } else if (o > 0) {
          line.style.webkitTextStroke = `${o * 2}px ${st.outline_color}`;
          line.style.paintOrder = 'stroke fill';
        }
        g.forEach((w, k) => {
          if (lineOf[k] !== L) return;
          // karaoke: semua kata yang sudah "ternyanyi" berwarna sorotan (\k sweep)
          const sung = tpl === 'karaoke' ? k <= active : k === active;
          const sp = el('span', { style: `color:${sung ? st.highlight_color : st.color}` }, texts[k]);
          if (k === active && tpl === 'bounce') {
            Object.assign(sp.style, { display: 'inline-block', transform: 'scale(1.3)', transition: 'transform .08s' });
          } else if (k === active && tpl === 'comic') {
            Object.assign(sp.style, { display: 'inline-block', transform: 'rotate(-4deg) scale(1.12)', transition: 'transform .08s' });
          }
          line.append(sp, k < g.length - 1 && lineOf[k + 1] === L ? ' ' : '');
        });
        cap.append(line);
      }
      break;
    }
  }
  const ti = $('ed-ov-title');
  const showTitle = $('ed-title-ov').checked && t < 3 && $('ed-title').value.trim();
  ti.classList.toggle('hidden', !showTitle);
  if (showTitle) {
    ti.innerHTML = '';
    ti.style.top = `${(ED.format === 'gaming916' ? 0.06 : 0.10) * 100}%`;
    const sp = el('span', {}, $('ed-title').value.trim());
    sp.style.fontSize = `${76 * (land ? 0.75 * H / 1080 : H / 1920)}px`;
    ti.append(sp);
  }
  $('ed-seek').value = t.toFixed(2);
  $('ed-time').textContent = `${fmtDur(t)} / ${fmtDur(dur)}`;
  tlUpdatePlayhead();
  document.querySelectorAll('#ed-words input').forEach((inp) => {
    inp.classList.toggle('now', t >= Number(inp.dataset.s) && t < Number(inp.dataset.e));
  });
  if (edIsCompiled()) {
    document.querySelectorAll('#ed-segs-list .seg-item').forEach((row, i) => {
      row.classList.toggle('now', edSegmentIndex(i) === ED.curSeg);
    });
  }
}

function edLoop() {
  const v = $('ed-video');
  const sg = ED.timeline[ED.curSeg];
  if (sg && !v.seeking && v.currentTime >= sg.e) edAdvance();
  drawOverlay();
  if (!v.paused) ED.raf = requestAnimationFrame(edLoop);
}

function edAdvance() {
  const v = $('ed-video');
  const next = ED.curSeg + 1;
  const finished = next >= ED.timeline.length;
  if (finished) v.pause();
  ED.curSeg = finished ? 0 : next;
  v.currentTime = ED.timeline[ED.curSeg].s;
  if (!finished && v.paused) v.play().catch(() => {});
}

$('ed-video').addEventListener('ended', () => {
  if (ED.timeline.length && $('ed-video').ended) edAdvance();
});
$('ed-play').onclick = () => {
  const v = $('ed-video');
  const sg = ED.timeline[ED.curSeg];
  if (!sg) return;
  if (v.paused) {
    if (v.currentTime < sg.s || v.currentTime >= sg.e) v.currentTime = sg.s;
    v.play().catch(() => {});
  } else v.pause();
};
$('ed-video').addEventListener('play', () => {
  $('ed-play').textContent = 'Jeda';
  if ($('tl-play')) $('tl-play').textContent = '⏸ Jeda';
  ED.raf = requestAnimationFrame(edLoop);
});
$('ed-video').addEventListener('pause', () => {
  $('ed-play').textContent = 'Putar';
  if ($('tl-play')) $('tl-play').textContent = '▶ Putar';
  cancelAnimationFrame(ED.raf);
  drawOverlay();
});
$('ed-video').addEventListener('seeked', drawOverlay);
$('ed-seek').addEventListener('input', () => {
  const m = edMapRelToSrc(Number($('ed-seek').value));
  if (!m) return;
  ED.curSeg = m.segIdx;
  $('ed-video').currentTime = m.srcT;
});
['ed-title', 'ed-title-ov', 'ed-subs'].forEach((id) => $(id).addEventListener('input', drawOverlay));
window.addEventListener('resize', () => { gcRenderBoxes(); tlRender(false); drawOverlay(); drawUniPreview(); });

function renderWords() {
  const box = $('ed-words');
  box.innerHTML = '';
  for (const w of ED.words) {
    const val = ED.overrides[w.i] ?? w.orig;
    const inp = el('input', { value: val, placeholder: w.orig, 'data-i': w.i, 'data-s': w.s, 'data-e': w.e, 'aria-label': `Kata ${w.orig}`, title: `Asli: ${w.orig}` });
    const fit = () => { inp.style.width = `calc(${Math.max(3, (inp.value || w.orig).length + 1)}ch + 14px)`; };
    const mark = () => {
      const v = inp.value;
      inp.classList.toggle('edited', v.trim() !== '' && v !== w.orig);
      inp.classList.toggle('deleted', v.trim() === '');
    };
    inp.addEventListener('focus', () => {
      if (w.seg != null) ED.curSeg = w.seg;
      $('ed-video').currentTime = w.src_s;
    });
    inp.addEventListener('input', () => {
      if (inp.value === w.orig) delete ED.overrides[w.i];
      else ED.overrides[w.i] = inp.value;
      fit(); mark();
      for (const copy of box.querySelectorAll(`input[data-i="${w.i}"]`)) {
        copy.value = inp.value;
        copy.style.width = inp.style.width;
        copy.classList.toggle('edited', inp.classList.contains('edited'));
        copy.classList.toggle('deleted', inp.classList.contains('deleted'));
      }
      tlRenderCaps();
      drawOverlay();
    });
    fit(); mark();
    box.append(inp);
  }
  tlRenderCaps();
}
$('ed-reset').onclick = () => { ED.overrides = {}; renderWords(); drawOverlay(); };
$('ed-tr-btn').onclick = async () => {
  if (!ED.clip) return;
  const lang = $('ed-tr-lang').value;
  const langName = $('ed-tr-lang').selectedOptions[0].textContent;
  const b = $('ed-tr-btn');
  b.disabled = true;
  b.textContent = 'Menerjemahkan…';
  try {
    const body = { target_lang: lang, translate_title: true };
    if (edIsCompiled()) body.segments = ED.segments;
    else { body.start_s = ED.start_s; body.end_s = ED.end_s; }
    const r = await api(`/clips/${ED.clip.id}/translate`, { method: 'POST', body });
    const ov = r.overrides || {};
    for (const [k, v] of Object.entries(ov)) ED.overrides[k] = v;
    if (r.hook_title) $('ed-title').value = r.hook_title;
    renderWords();
    drawOverlay();
    toast(`Subtitle diterjemahkan ke ${langName}. Cek teks lalu klik Simpan & render.`);
  } catch (e) {
    toast(e.message, true);
  }
  b.disabled = false;
  b.textContent = 'Terjemahkan AI';
};

// Preview visual tiap preset subtitle (16 gaya ala CapCut Dasar)
const SUB_PREVIEW = {
  'builtin-sinema': '<span class="spv"><b class="sp-sn">The quick brown</b></span>',
  'builtin-sorotkata': '<span class="spv"><b class="sp-sk">the <i>quick</i> brown</b></span>',
  'builtin-kotak': '<span class="spv"><b class="sp-kb">The quick brown</b></span>',
  'builtin-tebalkontras': '<span class="spv"><b class="sp-tk">The quick brown</b></span>',
  'builtin-piramide': '<span class="spv"><i>THE QUICK</i><b>BROWN FOX</b></span>',
  'builtin-rounded': '<span class="spv"><b class="sp-rd">Rubah</b></span>',
  'builtin-stikerpop': '<span class="spv"><b class="sp-pop">YANG</b></span>',
  'builtin-klasik': '<span class="spv"><b class="sp-kl">BROWN FOX</b></span>',
  'builtin-kuning': '<span class="spv"><b class="sp-kn">THE QUICK BROWN</b></span>',
  'builtin-duabaris': '<span class="spv"><i>THE QUICK</i><b>BROWN FOX</b></span>',
  'builtin-narasi': '<span class="spv"><i class="sp-nr">The quick brown fox</i></span>',
  'builtin-miring': '<span class="spv"><b class="sp-mr">THE QUICK BROWN</b></span>',
  'builtin-sorot': '<span class="spv"><i class="sp-sr">the <u>quick</u> brown</i></span>',
  'builtin-miringtebal': '<span class="spv"><b class="sp-mt">THE QUICK</b></span>',
  'builtin-stikerhitam': '<span class="spv"><b class="sp-sh">QUICK</b></span>',
  'builtin-hollow': '<span class="spv"><b class="sp-ho">BROWN FOX</b></span>',
  'builtin-miringoutline': '<span class="spv"><b class="sp-mo">THE QUICK</b></span>',
  'builtin-sentence': '<span class="spv"><i class="sp-se">The quick brown fox</i></span>',
  'builtin-poster': '<span class="spv"><b class="sp-pt1">THE QUICK</b><b class="sp-pt2">BROWN FOX</b></span>',
  'builtin-kapsul': '<span class="spv"><b class="sp-kp">THE QUICK</b></span>',
};

function presetButton(st, on, onPick) {
  let sample;
  if (SUB_PREVIEW[st.id]) {
    sample = el('span', { class: 'spv-wrap' });
    sample.innerHTML = SUB_PREVIEW[st.id];
  } else {
    sample = el('span', {}, st.uppercase ? 'KATA ' : 'Kata ', el('span', { style: `color:${st.highlight_color}` }, st.uppercase ? 'AKTIF' : 'aktif'));
    Object.assign(sample.style, { fontFamily: `"${st.font_family}"`, fontSize: '17px', color: st.color });
    if (st.box) Object.assign(sample.style, { background: st.outline_color, padding: '2px 6px' });
    else { sample.style.webkitTextStroke = `3px ${st.outline_color}`; sample.style.paintOrder = 'stroke fill'; }
  }
  return el('button', { class: on ? 'on' : '', role: 'radio', 'aria-checked': String(on), onclick: onPick },
    sample, el('span', { class: 'nm' }, st.name));
}

function renderCreatePresets() {
  const box = $('create-presets');
  box.innerHTML = '';
  for (const st of STYLES.filter((x) => x.id !== '__draft')) {
    box.append(presetButton(st, st.id === createStyleId, () => { createStyleId = st.id; renderCreatePresets(); }));
  }
}

function renderPresets() {
  const box = $('ed-presets');
  box.innerHTML = '';
  for (const st of STYLES.filter((x) => x.id !== '__draft')) {
    const b = presetButton(st, st.id === ED.styleId, () => { ED.styleId = st.id; renderPresets(); fillCustomForm(st); drawOverlay(); });
    if (!st.builtin) {
      b.append(el('span', {
        class: 'del', title: 'Hapus preset', role: 'button',
        onclick: async (ev) => {
          ev.stopPropagation();
          if (!confirm(`Hapus preset "${st.name}"?`)) return;
          try { await api(`/caption-styles/${st.id}`, { method: 'DELETE' }); await loadStyles(); if (ED.styleId === st.id) ED.styleId = STYLES[0].id; renderPresets(); drawOverlay(); } catch (e) { toast(e.message, true); }
        },
      }, '×'));
    }
    box.append(b);
  }
}

function fillCustomForm(st) {
  if (!st) return;
  const f = $('cs-font');
  f.innerHTML = '';
  FONTS.forEach((n) => f.append(el('option', { value: n, selected: n === st.font_family }, n)));
  $('cs-size').value = st.font_size;
  $('cs-color').value = st.color.toLowerCase();
  $('cs-hi').value = st.highlight_color.toLowerCase();
  $('cs-outline').value = st.outline_color.toLowerCase();
  $('cs-opx').value = st.outline_px;
  $('cs-wpl').value = st.words_per_line;
  $('cs-pos').value = Math.round(st.position_y * 100);
  $('cs-upper').checked = !!st.uppercase;
  $('cs-box').checked = !!st.box;
  $('cs-name').value = '';
}

function customFromForm() {
  return {
    font_family: $('cs-font').value, font_size: Number($('cs-size').value),
    color: $('cs-color').value.toUpperCase(), highlight_color: $('cs-hi').value.toUpperCase(),
    outline_color: $('cs-outline').value.toUpperCase(), outline_px: Number($('cs-opx').value),
    words_per_line: Number($('cs-wpl').value), position_y: Number($('cs-pos').value) / 100,
    uppercase: $('cs-upper').checked ? 1 : 0, box: $('cs-box').checked ? 1 : 0, bold: 0,
    template: edStyle().template || '',
  };
}
// edit form = preview langsung (sementara, belum disimpan)
['cs-font', 'cs-size', 'cs-color', 'cs-hi', 'cs-outline', 'cs-opx', 'cs-wpl', 'cs-pos', 'cs-upper', 'cs-box'].forEach((id) =>
  $(id).addEventListener('input', () => {
    const tmp = { ...edStyle(), ...customFromForm(), id: '__draft', name: 'draft' };
    ensureFont(tmp.font_family);
    STYLES = STYLES.filter((x) => x.id !== '__draft').concat(tmp);
    ED.prevStyle = ED.styleId === '__draft' ? ED.prevStyle : ED.styleId;
    ED.styleId = '__draft';
    drawOverlay();
  }));
$('cs-save').onclick = async () => {
  const name = $('cs-name').value.trim();
  if (!name) return toast('Isi nama preset dulu.', true);
  try {
    const st = await api('/caption-styles', { method: 'POST', body: { name, ...customFromForm() } });
    await loadStyles();
    ED.styleId = st.id;
    renderPresets();
    drawOverlay();
    toast(`Preset "${name}" disimpan.`);
  } catch (e) { toast(e.message, true); }
};

$('ed-regen').onclick = async () => {
  const b = $('ed-regen');
  b.disabled = true; b.textContent = 'Membuat…';
  try {
    const r = await api(`/clips/${ED.clip.id}/regenerate-title`, { method: 'POST', body: {} });
    const box = $('ed-titles');
    box.innerHTML = '';
    r.titles.forEach((t) => box.append(el('button', { class: 'sm', onclick: () => { $('ed-title').value = t; drawOverlay(); } }, t)));
  } catch (e) { toast(e.message, true); }
  b.disabled = false; b.textContent = 'Buat ulang dengan AI';
};

let frameRevision = 0;

function closeRenderedFrame() {
  frameRevision++;
  const img = $('ed-frame');
  if (img.getAttribute('src')) URL.revokeObjectURL(img.src);
  img.removeAttribute('src');
  $('ed-frame-result').classList.add('hidden');
  $('ed-close-frame').classList.add('hidden');
}
$('ed-close-frame').onclick = closeRenderedFrame;
// Simulasi UI Reels/Shorts/TikTok — HANYA di live preview (DOM overlay,
// tidak pernah ikut ter-render ke file video FFmpeg).
const SAFE_SVG = {
  heart: '<svg viewBox="0 0 24 24"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
};
function ensureSafeUi() {
  const box = $('ed-safe-area');
  if (!box || box.dataset.built) return;
  box.dataset.built = '1';
  const item = (icon, count) =>
    `<div class="sui-item">${SAFE_SVG[icon]}<span>${count}</span></div>`;
  box.innerHTML = `
    <div class="safeui-guide safe"></div>
    <div class="safeui-guide botline"></div>
    <div class="safeui-rail">
      ${item('heart', '12,4rb')}${item('chat', '318')}${item('share', '1,2rb')}${item('save', '9,8rb')}
    </div>
    <div class="safeui-meta">
      <div class="sui-avatar">K</div>
      <div class="sui-user">@namakamu</div>
      <div class="sui-cap">Caption video kamu tampil di sini — dua baris teks abu-abu khas reels.</div>
      <div class="sui-cap2">…lagu asli · audio</div>
      <div class="sui-comment">Tambahkan komentar...</div>
    </div>`;
}
$('ed-show-safe-area').addEventListener('change', (event) => {
  if (event.target.checked) ensureSafeUi();
  $('ed-safe-area').classList.toggle('hidden', !event.target.checked);
});
$('view-editor').addEventListener('input', closeRenderedFrame);

$('ed-check-frame').onclick = async () => {
  if (!ED.clip || ED.styleId === '__draft') return toast('Pilih preset caption yang tersimpan.', true);
  closeRenderedFrame();
  const revision = frameRevision;
  const button = $('ed-check-frame');
  const draft = edPayload();
  button.disabled = true;
  try {
    const result = await fetch(B.url + `/clips/${ED.clip.id}/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Klipku-Token': B.token },
      body: JSON.stringify({ ...draft, timestamp: edRel() }),
    });
    if (!result.ok) throw new Error((await result.json()).detail);
    const image = await result.blob();
    if (revision !== frameRevision) return;
    $('ed-frame').src = URL.createObjectURL(image);
    $('ed-frame-msg').textContent = result.headers.get('X-Klipku-Provisional') === 'true'
      ? 'Framing sementara. Analisis wajah belum tersedia untuk potongan ini.'
      : 'Frame FFmpeg dengan caption dan watermark.';
    $('ed-frame-result').classList.remove('hidden');
    $('ed-close-frame').classList.remove('hidden');
  } catch (err) {
    if (revision === frameRevision) toast(err.message, true);
  } finally {
    button.disabled = false;
  }
};

function edPayload() {
  if (gcIsManual()) gcEnsureBoxes();
  return {
    hook_title: $('ed-title').value, title_overlay: $('ed-title-ov').checked, subtitle_on: $('ed-subs').checked,
    caption_style_id: ED.styleId, caption_overrides: ED.overrides,
    format: ED.format, face_tracking: $('ed-face').checked, gaming_split: gcSplit(), gaming_crop: ED.gamingCrop,
    hook_clip_on: $('ed-hook-clip').checked, peak_s: ED.peak, format_options: ED.formatOptions,
    start_s: ED.start_s, end_s: ED.end_s,
    segments: edIsCompiled() ? ED.segments : [],
  };
}

async function edSave(render) {
  if (ED.styleId === '__draft') return toast('Simpan preset baru dulu, atau pilih salah satu preset.', true);
  const payload = edPayload();
  try {
    await api(`/clips/${ED.clip.id}`, { method: 'PATCH', body: payload });
    if (render) {
      await api(`/clips/${ED.clip.id}/render`, { method: 'POST' });
      toast(`Klip #${ED.clip.rank} masuk antrian render.`);
      pollActive();
      openSession(ED.clip.session_id);
    } else if (render === false) toast('Tersimpan.');
    return true;
  } catch (e) { toast(e.message, true); }
}
$('ed-save').onclick = () => edSave(false);
$('ed-render').onclick = () => edSave(true);
$('ed-back').onclick = () => openSession(ED.clip.session_id);

// ---------- Pengaturan: transkrip offline ----------

let modelTimer = null;
function fillTranscribe(st) {
  $('tr-mode').value = ['groq', 'offline'].includes(st.transcribe_mode) ? st.transcribe_mode : 'groq';
  const sel = $('tr-model');
  sel.innerHTML = '';
  Object.entries(st.whisper).forEach(([k, m]) => sel.append(el('option', { value: k, selected: k === st.whisper_model }, m.label)));
  renderModels(st.whisper);
}

function renderModels(ws) {
  const box = $('tr-models');
  box.innerHTML = '';
  let busy = false;
  for (const [k, m] of Object.entries(ws)) {
    let right;
    if (m.installed) {
      right = el('span', { class: 'row' }, el('span', { class: 'ok' }, 'terpasang'),
        el('button', { class: 'ghost sm', onclick: async () => {
          if (!confirm(`Hapus model ${m.label}?`)) return;
          renderModels(await api(`/models/whisper/${k}`, { method: 'DELETE' }));
        } }, 'Hapus'));
    } else if (m.downloading) {
      busy = true;
      const bar = el('span', { class: 'meter' }, el('span', { style: `width:${m.pct}%` }));
      right = el('span', { class: 'row' }, bar, el('span', { class: 'hint' }, `${m.pct}%`));
    } else {
      right = el('span', { class: 'row' }, m.error ? el('span', { class: 'bad hint' }, m.error) : null,
        el('button', { class: 'ghost sm', onclick: async () => {
          renderModels(await api(`/models/whisper/${k}/download`, { method: 'POST' }));
        } }, 'Unduh'));
    }
    box.append(el('div', { class: 'model' }, el('span', { class: 'nm' }, m.label), right));
  }
  clearTimeout(modelTimer);
  if (busy) modelTimer = setTimeout(async () => renderModels(await api('/models/whisper')), 1500);
}

$('tr-mode').addEventListener('change', async () => {
  const mode = $('tr-mode').value;
  const st = await api('/settings', { method: 'PUT', body: { transcribe_mode: mode } });
  let warn = null;
  if (mode === 'offline' && !st.settings.whisper[st.settings.whisper_model].installed) {
    warn = 'Mode offline aktif. Unduh modelnya dulu sebelum Run pipeline.';
  } else if (mode === 'groq' && !st.keys.groq) {
    warn = 'API key Groq belum diisi — isi dulu di bagian API key di atas.';
  }
  toast(warn || 'Mode transkrip disimpan.');
  refreshRunNote();
});
$('tr-model').addEventListener('change', async () => {
  await api('/settings', { method: 'PUT', body: { whisper_model: $('tr-model').value } });
  toast('Model offline dipilih.');
  refreshRunNote();
});

// ---------- Font kustom (custom_fonts/) ----------

async function pickFontFiles() {
  if (isWeb) {
    const files = await pickBrowserFiles('.ttf,.otf');
    const paths = [];
    for (const f of files) paths.push((await uploadFile('font', f)).path);
    return paths;
  }
  return (await K.pickFonts()) || [];
}

async function uploadFonts(paths) {
  if (!paths.length) return;
  const r = await api('/fonts/custom', { method: 'POST', body: { paths } });
  if (r.errors?.length) toast(r.errors.join(' · '), true);
  await loadStyles();
  if ($('view-editor')?.classList.contains('on') && edStyle()) fillCustomForm(edStyle());
  renderCustomFonts();
  toast(`${r.imported.length} font ditambahkan — langsung muncul di pilihan font.`);
}

async function renderCustomFonts() {
  const box = $('set-font-list');
  if (!box) return;
  try {
    const r = await api('/fonts/custom');
    box.replaceChildren(...(r.fonts || []).map((f) => el('div', { class: 'font-row' },
      el('span', { class: 'font-name' }, f.family),
      el('span', { class: 'hint' }, f.file),
      el('button', { class: 'ghost xs', 'data-del-font': f.file, onclick: async (ev) => {
        try {
          await api(`/fonts/custom/${encodeURIComponent(ev.target.dataset.delFont)}`, { method: 'DELETE' });
          await loadStyles();
          if ($('view-editor')?.classList.contains('on') && edStyle()) fillCustomForm(edStyle());
          renderCustomFonts();
          toast('Font dihapus.');
        } catch (e) { toast(e.message, true); }
      } }, 'Hapus'))));
    if (!(r.fonts || []).length) box.replaceChildren(el('span', { class: 'hint' }, 'Belum ada font kustom.'));
  } catch (e) { box.replaceChildren(el('span', { class: 'hint' }, e.message)); }
}

$('set-font-add').onclick = async () => {
  try {
    const paths = await pickFontFiles();
    if (!paths.length) return;
    await uploadFonts(paths);
  } catch (e) { toast(e.message, true); }
};
$('cs-font-add').onclick = async () => {
  try {
    const paths = await pickFontFiles();
    if (!paths.length) return;
    await uploadFonts(paths);
  } catch (e) { toast(e.message, true); }
};

// ---------- Pengaturan: Cookies YouTube ----------

function renderCookiesFileStatus(cf) {
  const info = cf || { exists: false, entries: 0, yt_entries: 0 };
  const st = $('ck-file-st');
  const del = $('ck-del');
  if (info.exists) {
    st.textContent = info.yt_entries
      ? `Tersimpan (${info.yt_entries} cookies YouTube/Google)`
      : `Tersimpan (${info.entries} baris · belum ada youtube.com)`;
    st.className = info.yt_entries ? 'ok' : 'warn';
    del.classList.remove('hidden');
  } else {
    st.textContent = 'Belum ada file';
    st.className = 'hint';
    del.classList.add('hidden');
  }
}

function ckUi() {
  const mode = $('ck-mode').value;
  document.querySelectorAll('.ck-file').forEach((e) => e.classList.toggle('hidden', mode !== 'file'));
  document.querySelectorAll('.ck-browser').forEach((e) => e.classList.toggle('hidden', mode !== 'browser'));
}

function fillCookies(st) {
  $('ck-mode').value = st.cookies_mode || 'off';
  $('ck-browser').value = st.cookies_browser || 'firefox';
  renderCookiesFileStatus(st.cookies_file);
  $('ck-test-st').textContent = '';
  $('ck-test-st').className = 'hint';
  ckUi();
}

$('ck-mode').addEventListener('change', async () => {
  ckUi();
  const mode = $('ck-mode').value;
  try {
    await api('/settings', { method: 'PUT', body: { cookies_mode: mode } });
    $('ck-test-st').textContent = '';
    toast(mode === 'off' ? 'Cookies YouTube dimatikan.' : 'Mode Cookies YouTube disimpan.');
  } catch (e) { toast(e.message, true); }
});

$('ck-browser').addEventListener('change', async () => {
  try {
    await api('/settings', { method: 'PUT', body: { cookies_browser: $('ck-browser').value } });
    $('ck-test-st').textContent = '';
    toast(`Browser cookies diatur ke ${$('ck-browser').selectedOptions[0].textContent}.`);
  } catch (e) { toast(e.message, true); }
});

$('ck-pick').onclick = () => {
  $('ck-file-inp').value = '';
  $('ck-file-inp').click();
};

$('ck-file-inp').addEventListener('change', async (ev) => {
  const f = ev.target.files && ev.target.files[0];
  if (!f) return;
  try {
    const content = await f.text();
    const r = await api('/settings/cookies', { method: 'PUT', body: { content } });
    $('ck-mode').value = 'file';
    ckUi();
    renderCookiesFileStatus(r.cookies_file);
    $('ck-test-st').textContent = r.message || 'Tersimpan.';
    $('ck-test-st').className = r.yt_entries > 0 ? 'ok' : 'warn';
    toast(r.yt_entries > 0 ? 'cookies.txt berhasil disimpan.' : (r.message || 'cookies.txt disimpan.'), r.yt_entries === 0);
  } catch (e) {
    toast(e.message, true);
  }
});

$('ck-del').onclick = async () => {
  if (!confirm('Hapus file cookies.txt yang tersimpan?')) return;
  try {
    const r = await api('/settings/cookies', { method: 'DELETE' });
    $('ck-mode').value = 'off';
    ckUi();
    renderCookiesFileStatus(r.cookies_file);
    $('ck-test-st').textContent = '';
    toast('File cookies.txt dihapus.');
  } catch (e) { toast(e.message, true); }
};

$('ck-test').onclick = async () => {
  const b = $('ck-test');
  const st = $('ck-test-st');
  b.disabled = true;
  st.textContent = 'Mengecek…';
  st.className = 'hint';
  try {
    const r = await api('/settings/test-cookies', { method: 'POST' });
    st.textContent = r.message || (r.ok ? 'OK' : 'Gagal');
    st.className = r.ok ? 'ok' : 'bad';
  } catch (e) {
    st.textContent = e.message;
    st.className = 'bad';
  }
  b.disabled = false;
};

// ---------- Pengaturan: yt-dlp ----------

async function loadYtdlp() {
  $('yt-ver').textContent = 'Mengecek versi…';
  try {
    const r = await api('/engine/ytdlp');
    $('yt-ver').textContent = r.latest
      ? (r.active === r.latest ? `Versi ${r.active} (terbaru)` : `Versi ${r.active}, terbaru ${r.latest}`)
      : `Versi ${r.active} (tidak bisa cek versi terbaru)`;
  } catch { $('yt-ver').textContent = 'Versi tidak diketahui'; }
}
$('yt-update').onclick = async () => {
  const b = $('yt-update');
  b.disabled = true; b.textContent = 'Mengupdate…';
  try {
    const r = await api('/engine/update-ytdlp', { method: 'POST' });
    if (!r.updated) toast(`yt-dlp sudah versi terbaru (${r.latest}).`);
    else if (confirm(`yt-dlp ${r.latest} terpasang. Buka ulang Crazy Upload sekarang supaya dipakai?`)) K.relaunch();
    else toast('Update berlaku setelah Crazy Upload dibuka ulang.');
  } catch (e) { toast(e.message, true); }
  b.disabled = false; b.textContent = 'Update yt-dlp';
  loadYtdlp();
};

// ---------- v2.0: 3 Tema (Obsidian Dark · Liquid Glass · Studio Light) & Tab Studio ----------

function applyTheme(theme, persist = false) {
  let valid = ['dark', 'glass', 'midnight', 'emerald', 'cobalt', 'crimson'].includes(theme) ? theme : 'dark';
  if (theme === 'light' || theme === 'liquid') valid = 'midnight'; // migrasi tema lama → Midnight Gold
  document.documentElement.dataset.theme = valid;
  try { localStorage.setItem('klipku_theme', valid); } catch { /* abaikan */ }
  document.querySelectorAll('#theme-switcher button, #theme-cards button').forEach((b) => {
    const on = b.dataset.theme === valid;
    b.classList.toggle('on', on);
    if (b.getAttribute('role') === 'radio') b.setAttribute('aria-checked', String(on));
  });
  if (persist && B) {
    api('/settings', { method: 'PUT', body: { theme: valid } }).catch(() => {});
  }
}

(() => {
  let saved = 'dark';
  try { saved = localStorage.getItem('klipku_theme') || 'dark'; } catch { saved = 'dark'; }
  applyTheme(saved, false);
})();

document.querySelectorAll('#theme-switcher button, #theme-cards button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const t = btn.dataset.theme;
    applyTheme(t, true);
    const lbl = { dark: 'Obsidian Dark', glass: 'Glass', midnight: 'Midnight Gold', emerald: 'Emerald Slate', cobalt: 'Cyber Cobalt', crimson: 'Crimson Noir' }[t] || t;
    toast(`Tema diganti ke ${lbl}.`);
  });
});

// ---------- Generator Thumbnail ----------

const TH = { img: null, imgKey: '', seq: 0, preset: 'custom', frameT: 0 };
const TH_PRESETS = {
  podcast: { font: 'Poppins ExtraBold', size: 84, color: '#FFFFFF', hi: '#FFD400', outline: '#000000',
             opx: 7, shadow: '#000000', blur: 0, posx: 50, posy: 80, upper: 1, wpl: 4, keybox: '#E02424' },
  news: { font: 'Poppins ExtraBold', size: 76, color: '#FFFFFF', hi: '#FFD400', outline: '#000000',
          opx: 6, shadow: '#000000', blur: 8, posx: 50, posy: 80, upper: 1, wpl: 5, keybox: null },
  gaming: { font: 'Anton', size: 108, color: '#FFFFFF', hi: '#00E5FF', outline: '#140B2E',
            opx: 8, shadow: '#00E5FF', blur: 20, posx: 50, posy: 78, upper: 1, wpl: 4, keybox: null },
  minimal: { font: 'Poppins SemiBold', size: 54, color: '#F5F5F5', hi: '#FFFFFF', outline: '#000000',
             opx: 3, shadow: '#000000', blur: 0, posx: 50, posy: 68, upper: 0, wpl: 6, keybox: null },
  custom: { font: 'Poppins ExtraBold', size: 72, color: '#FFFFFF', hi: '#FFD400', outline: '#000000',
            opx: 6, shadow: '#000000', blur: 0, posx: 50, posy: 78, upper: 1, wpl: 5, keybox: null },
};
const TH_STOP = new Set(('yang dan di ke dari untuk dengan ini itu adalah pada sebagai oleh karena jika saat sudah belum tidak ada juga lebih sangat bisa akan kami kita mereka dia ia the a an to of in on for and or is are was were be been it its this that with as at by from'.split(' ')));

function thParams() {
  return {
    font: $('th-font').value || 'Poppins ExtraBold',
    size: Number($('th-size').value) || 72,
    color: ($('th-color').value || '#FFFFFF').toUpperCase(),
    hi: ($('th-hi').value || '#FFD400').toUpperCase(),
    outline: ($('th-outline').value || '#000000').toUpperCase(),
    shadow: ($('th-shadow').value || '#000000').toUpperCase(),
    opx: Number($('th-opx').value) || 0,
    blur: Number($('th-blur').value) || 0,
    posx: Number($('th-posx').value) || 50,
    posy: Number($('th-posy').value) || 78,
    upper: $('th-upper').checked,
    wpl: Number($('th-wpl').value) || 5,
    title: ($('th-title').value || '').trim(),
    keys: $('th-keys').value || '',
  };
}

function thFillFonts() {
  const f = $('th-font');
  if (!f) return;
  const cur = f.value;
  f.innerHTML = '';
  FONTS.forEach((n) => f.append(el('option', { value: n, selected: n === cur }, n)));
}

function thPresetFill(key) {
  const p = TH_PRESETS[key] || TH_PRESETS.custom;
  TH.preset = key;
  $('th-font').value = p.font;
  $('th-size').value = p.size;
  $('th-color').value = p.color.toLowerCase();
  $('th-hi').value = p.hi.toLowerCase();
  $('th-outline').value = p.outline.toLowerCase();
  $('th-shadow').value = p.shadow.toLowerCase();
  $('th-opx').value = p.opx;
  $('th-blur').value = p.blur;
  $('th-posx').value = p.posx;
  $('th-posy').value = p.posy;
  $('th-upper').checked = !!p.upper;
  $('th-wpl').value = p.wpl;
  thDraw();
}

function thClipDur() { return Math.max(0.5, edTotalDur()); }
function thClipTime() { return (Number($('th-frame').value) / 1000) * thClipDur(); }

let thFrameTimer = null;
function thFrameInput() {
  const t = thClipTime();
  $('th-frame-val').textContent = fmtDurDec(t);
  clearTimeout(thFrameTimer);
  thFrameTimer = setTimeout(thLoadFrame, 120);
}

async function thLoadFrame() {
  if (!ED.clip) return;
  const dur = thClipDur();
  const at = Math.max(0, Math.min(dur - 0.05, thClipTime()));
  const contrast = (Number($('th-contrast').value) / 100).toFixed(2);
  const sharp = (Number($('th-sharp').value) / 100).toFixed(2);
  const key = `${ED.clip.id}|${at.toFixed(2)}|${contrast}|${sharp}`;
  if (key === TH.imgKey && TH.img) { thDraw(); return; }
  const seq = ++TH.seq;
  try {
    const url = media(`/clips/${ED.clip.id}/thumb-frame?at=${at.toFixed(2)}&contrast=${contrast}&sharp=${sharp}`);
    const blob = await (await fetch(url)).blob();
    if (seq !== TH.seq) return;
    TH.img = await createImageBitmap(blob);
    TH.imgKey = key;
    thDraw();
  } catch (e) {
    if (seq === TH.seq) $('th-st').textContent = 'Frame gagal dimuat.';
  }
}

const TH_KEY_RE = /[^\p{L}\p{N}]+/gu;
function thKeywords(title, keysStr) {
  const manual = (keysStr || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (manual.length) return new Set(manual);
  // otomatis: pilih maks 2 kata terpanjang yang bukan kata umum
  const words = title.split(/\s+/).map((w) => w.replace(TH_KEY_RE, '').toLowerCase()).filter((w) => w.length >= 4 && !TH_STOP.has(w));
  const uniq = [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
  return new Set(uniq);
}

function thWrapLines(tokens, ctx, maxW, wpl) {
  const lines = [];
  let cur = [], curW = 0;
  const spW = ctx.measureText(' ').width;
  for (const tk of tokens) {
    const w = ctx.measureText(tk.text).width;
    const add = cur.length ? spW + w : w;
    if (cur.length && (curW + add > maxW || cur.length >= wpl)) {
      lines.push(cur); cur = [tk]; curW = w;
    } else { cur.push(tk); curW += add; }
  }
  if (cur.length) lines.push(cur);
  return lines;
}

function thLayout(p, ctx) {
  const W = 1280, maxW = W * 0.88;
  const title = p.upper ? p.title.toUpperCase() : p.title;
  const keys = thKeywords(title, p.keys);
  const weight = /black|bold|extrabold/i.test(p.font) ? 700 : 600;
  let size = p.size;
  let lines = null;
  const wpl = Math.max(2, p.wpl);
  for (; size >= 22; size -= 2) {
    ctx.font = `${weight} ${size}px "${p.font}"`;
    const tokens = title.split(/\s+/).filter(Boolean).map((t) => ({
      text: t, key: keys.has(t.replace(TH_KEY_RE, '').toLowerCase()),
    }));
    lines = thWrapLines(tokens, ctx, maxW, wpl);
    const widest = Math.max(...lines.map((ln) => {
      let w = 0;
      ln.forEach((tk, i) => { w += ctx.measureText(tk.text).width + (i ? ctx.measureText(' ').width : 0); });
      return w;
    }));
    if (widest <= maxW || size <= 24) break;
  }
  return { lines, size, weight };
}

// ---------- Thumbnail: rasio & layout 9:16 3-baris ----------

const TH_RATIOS = { '916': [1080, 1920], '169': [1280, 720], '11': [1080, 1080], '45': [1080, 1350] };
TH.ratio = '916';
TH.faces = { top: null, bottom: null };
TH.faceCands = [];
TH.enhance = 0;

function thSetRatio(v) {
  const dim = TH_RATIOS[v] || TH_RATIOS['916'];
  TH.ratio = TH_RATIOS[v] ? v : '916';
  const cv = $('th-canvas');
  if (cv) { cv.width = dim[0]; cv.height = dim[1]; }
  thDraw();
}

function coverDraw(ctx, img, x, y, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  const dw = img.width * s, dh = img.height * s;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function coverDrawOff(ctx, img, x, y, w, h, ox, oy) {
  const s = Math.max(w / img.width, h / img.height) * 1.12;
  const dw = img.width * s, dh = img.height * s;
  ctx.drawImage(img, x + (w - dw) / 2 + (ox || 0), y + (h - dh) / 2 + (oy || 0), dw, dh);
}

function edtDirMove(what, dx, dy, rst) {
  const clamp = (v) => Math.max(-40, Math.min(40, v));
  if (rst) {
    if (what === 'title') EDT.titlePos = { x: 0, y: 0 };
    else if (EDT.thPos[what]) EDT.thPos[what] = { x: 0, y: 0 };
  } else if (what === 'title') {
    EDT.titlePos.x = clamp(EDT.titlePos.x + dx * 4);
    EDT.titlePos.y = clamp(EDT.titlePos.y + dy * 4);
  } else if (EDT.thPos[what]) {
    EDT.thPos[what].x = clamp(EDT.thPos[what].x + dx * 4);
    EDT.thPos[what].y = clamp(EDT.thPos[what].y + dy * 4);
  } else {
    return;
  }
  edtThDraw();
  scheduleEditSave();
}

document.querySelectorAll('.ez-dirpad').forEach((pad) => {
  const what = pad.dataset.what;
  pad.querySelectorAll('button').forEach((b) => {
    const dx = Number(b.dataset.dx) || 0;
    const dy = Number(b.dataset.dy) || 0;
    const rst = b.hasAttribute('data-reset');
    let iv = null;
    const apply = () => edtDirMove(what, dx, dy, rst);
    const stop = () => { if (iv) { clearInterval(iv); iv = null; } };
    b.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      apply();
      stop();
      iv = setInterval(apply, 110);
    });
    ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach((ev) =>
      b.addEventListener(ev, stop));
    b.addEventListener('click', (ev) => { if (ev.detail === 0) apply(); });
  });
});

async function thLoadFaces() {
  if (!ED.clip) return;
  try {
    const r = await api(`/clips/${ED.clip.id}/faces`);
    TH.faceCands = r.faces || [];
    TH.faces = { top: null, bottom: null };
    if (TH.faceCands.length) {
      await thPickFaces();
    } else {
      // fallback: pakai frame tengah untuk kedua kolom
      TH.faces.top = { t: thClipDur() * 0.3, crop: null };
      TH.faces.bottom = { t: thClipDur() * 0.7, crop: null };
      await thLoadFace('top'); await thLoadFace('bottom');
    }
    thDraw();
  } catch { /* abaikan */ }
}

async function thPickFaces() {
  const c = TH.faceCands;
  if (!c.length) return;
  // pilih 2 kandidat berbeda waktu
  const i1 = Math.floor(Math.random() * c.length);
  let i2 = (i1 + 1 + Math.floor(Math.random() * Math.max(1, c.length - 1))) % c.length;
  TH.faces.top = { ...c[i1] };
  TH.faces.bottom = { ...c[i2] };
  await Promise.all([thLoadFace('top'), thLoadFace('bottom')]);
}

async function thLoadFace(which) {
  const f = TH.faces[which];
  if (!f || !ED.clip) return;
  const at = Math.max(0, Math.min(thClipDur() - 0.05, f.t));
  let url = `/clips/${ED.clip.id}/thumb-frame?at=${at.toFixed(2)}`;
  if (f.crop) url += `&crop=${f.crop.join(',')}`;
  if (TH.enhance) url += `&enhance=1`;
  try {
    const blob = await (await fetch(media(url))).blob();
    f.img = await createImageBitmap(blob);
    thDraw();
  } catch { /* abaikan */ }
}

function thDraw916(ctx, W, H) {
  const p = thParams();
  // kolom atas 38% — wajah 1
  ctx.fillStyle = '#0B0F17'; ctx.fillRect(0, 0, W, H);
  const topH = Math.round(H * 0.38), midY = topH, midH = Math.round(H * 0.24), botY = midY + midH;
  const f1 = TH.faces.top && TH.faces.top.img;
  const f2 = TH.faces.bottom && TH.faces.bottom.img;
  if (TH.img && !f1) coverDraw(ctx, TH.img, 0, 0, W, topH);
  else if (f1) coverDraw(ctx, f1, 0, 0, W, topH);
  else ctx.fillStyle = '#111827', ctx.fillRect(0, 0, W, topH);
  // kolom tengah 24% — blok judul
  const bg = ($('th-bg') && $('th-bg').value) || '#0B0F19';
  ctx.fillStyle = bg;
  ctx.fillRect(0, midY, W, midH);
  ctx.save();
  ctx.beginPath(); ctx.rect(0, midY, W, midH); ctx.clip();
  if (p.title) {
    ensureFont(p.font);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    // ukuran font proporsional terhadap lebar blok
    let size = Math.min(p.size * (W / 1280), midH * 0.62);
    const maxW = W * 0.9;
    const weight = /black|bold|extrabold/i.test(p.font) ? 700 : 600;
    const title = p.upper ? p.title.toUpperCase() : p.title;
    const keys = thKeywords(title, p.keys);
    let lines = null;
    for (; size >= 18; size -= 2) {
      ctx.font = `${weight} ${size}px "${p.font}"`;
      const tokens = title.split(/\s+/).filter(Boolean).map((t) => ({
        text: t, key: keys.has(t.replace(TH_KEY_RE, '').toLowerCase()),
      }));
      lines = thWrapLines(tokens, ctx, maxW, Math.max(2, Math.min(6, p.wpl)));
      const widest = Math.max(...lines.map((ln) => {
        let w = 0;
        ln.forEach((tk, i) => { w += ctx.measureText(tk.text).width + (i ? ctx.measureText(' ').width : 0); });
        return w;
      }));
      if (widest <= maxW || size <= 20) break;
    }
    const lineH = size * 1.15;
    const blockH = lines.length * lineH;
    let y = midY + (midH - blockH) / 2 + lineH / 2;
    ctx.shadowColor = p.shadow; ctx.shadowBlur = p.blur; ctx.shadowOffsetY = p.blur * 0.2;
    for (const ln of lines) {
      let total = 0;
      ln.forEach((tk, i) => { total += ctx.measureText(tk.text).width + (i ? ctx.measureText(' ').width : 0); });
      let x = W / 2 - total / 2;
      ln.forEach((tk, i) => {
        const tw = ctx.measureText(tk.text).width;
        if (p.opx > 0) {
          ctx.lineWidth = p.opx * 2; ctx.strokeStyle = p.outline;
          ctx.strokeText(tk.text, x, y);
        }
        ctx.fillStyle = tk.key ? p.hi : p.color;
        ctx.fillText(tk.text, x, y);
        x += tw + (i < ln.length - 1 ? ctx.measureText(' ').width : 0);
      });
      y += lineH;
    }
    ctx.shadowBlur = 0;
  }
  ctx.restore();
  // kolom bawah 38% — wajah 2
  const botH = H - botY;
  if (f2) coverDraw(ctx, f2, 0, botY, W, botH);
  else if (TH.img) coverDraw(ctx, TH.img, 0, botY, W, botH);
  else ctx.fillStyle = '#111827', ctx.fillRect(0, botY, W, botH);
}

function thDraw() {
  const cv = $('th-canvas');
  if (!cv || !ED.clip) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  if (TH.ratio === '916') { thDraw916(ctx, W, H); return; }
  ctx.fillStyle = '#0B0F17';
  ctx.fillRect(0, 0, W, H);
  if (TH.img) {
    const s = Math.max(W / TH.img.width, H / TH.img.height);
    const dw = TH.img.width * s, dh = TH.img.height * s;
    ctx.drawImage(TH.img, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }
  const p = thParams();
  if (!p.title) return;
  ensureFont(p.font);
  const { lines, size, weight } = thLayout(p, ctx);
  if (!lines || !lines.length) return;
  const lineH = size * 1.18;
  const blockH = lines.length * lineH;
  const cx = (p.posx / 100) * W;
  const top = (p.posy / 100) * H - blockH / 2;
  const keybox = TH_PRESETS[TH.preset] ? TH_PRESETS[TH.preset].keybox : null;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.shadowColor = p.shadow;
  ctx.shadowBlur = p.blur;
  ctx.shadowOffsetY = p.blur * 0.2;
  lines.forEach((ln, li) => {
    const y = top + li * lineH + lineH / 2;
    // lebar baris untuk centering
    let total = 0;
    ln.forEach((tk, i) => { total += ctx.measureText(tk.text).width + (i ? ctx.measureText(' ').width : 0); });
    let x = cx - total / 2;
    ln.forEach((tk, i) => {
      const tw = ctx.measureText(tk.text).width;
      const pad = size * 0.18;
      if (tk.key && keybox) {
        const bh = size * 1.12;
        ctx.save();
        ctx.shadowBlur = 0;
        ctx.fillStyle = keybox;
        ctx.beginPath();
        ctx.roundRect(x - pad * 0.7, y - bh / 2, tw + pad * 1.4, bh, size * 0.18);
        ctx.fill();
        ctx.restore();
      }
      ctx.font = `${weight} ${size}px "${p.font}"`;
      if (p.opx > 0) {
        ctx.lineWidth = p.opx * 2;
        ctx.strokeStyle = p.outline;
        ctx.strokeText(tk.text, x, y);
      }
      ctx.fillStyle = tk.key ? p.hi : p.color;
      ctx.fillText(tk.text, x, y);
      x += tw + (i < ln.length - 1 ? ctx.measureText(' ').width : 0);
    });
  });
  ctx.shadowBlur = 0;
}

function thDownload(ext) {
  if (!ED.clip) return;
  thDraw();
  const cv = $('th-canvas');
  cv.toBlob((b) => {
    if (!b) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = `thumbnail-${ED.clip.id.slice(0, 6)}-${Date.now()}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    $('th-st').textContent = `Thumbnail ${ext.toUpperCase()} diunduh.`;
  }, ext === 'jpg' ? 'image/jpeg' : 'image/png', 0.92);
}

function thInit() {
  if (!ED.clip || !$('th-canvas')) return;
  TH.img = null; TH.imgKey = ''; TH.seq++;
  TH.faces = { top: null, bottom: null }; TH.faceCands = []; TH.enhance = 0;
  thSetRatio('916');
  thFillFonts();
  $('th-title').value = ED.clip.hook_title || '';
  $('th-keys').value = '';
  $('th-frame').value = 500;
  TH.preset = 'custom';
  thPresetFill('custom');
  $('th-st').textContent = '';
  thFrameInput();
  thLoadFaces();
  thLoadAutoThumbs();
}

async function thLoadAutoThumbs() {
  const box = $('th-auto-alts');
  if (!box || !ED.clip) return;
  box.innerHTML = '<span class="hint">memuat…</span>';
  try {
    const r = await fetch(`${B.url}/clips/${ED.clip.id}/thumb-alts`, { headers: { 'X-Klipku-Token': B.token } });
    const d = await r.json().catch(() => ({}));
    const files = [...(d.alts || []), ...(d.best ? [d.best] : [])];
    if (!files.length) { box.innerHTML = '<span class="hint">Belum ada — klik "Buat Otomatis".</span>'; return; }
    box.innerHTML = '';
    files.forEach((p, i) => {
      const isBest = d.best && p === d.best;
      const w = document.createElement('div');
      w.style.cssText = 'width:120px;text-align:center;cursor:pointer';
      const img = document.createElement('img');
      img.src = media(`/img-file?path=${encodeURIComponent(p)}`);
      img.style.cssText = 'width:100%;border-radius:8px;border:2px solid ' + (isBest ? '#e8b64c' : '#333');
      const lb = document.createElement('div');
      lb.className = 'hint';
      lb.textContent = isBest ? 'Terbaik' : `Alternatif ${i + 1}`;
      w.appendChild(img); w.appendChild(lb);
      w.onclick = () => thUseAuto(p);
      box.appendChild(w);
    });
  } catch (e) { box.innerHTML = `<span class="hint">${e.message}</span>`; }
}

async function thUseAuto(path) {
  if (!ED.clip) return;
  try {
    const r = await fetch(media(`/img-file?path=${encodeURIComponent(path)}`));
    const b = await r.blob();
    const res = await fetch(`${B.url}/clips/${ED.clip.id}/thumbnail`, {
      method: 'PUT',
      headers: { 'X-Klipku-Token': B.token, 'Content-Type': 'image/jpeg' },
      body: b,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    toast('Thumbnail otomatis dipakai.');
    $('th-st').textContent = 'Thumbnail otomatis diterapkan ke klip.';
  } catch (e) { toast(e.message, true); }
}

$('th-preset').addEventListener('change', () => thPresetFill($('th-preset').value));
$('th-font').addEventListener('change', () => { ensureFont($('th-font').value); thDraw(); });
$('th-font-add').onclick = async () => {
  try {
    const paths = await pickFontFiles();
    if (paths && paths.length) { await uploadFonts(paths); thFillFonts(); }
  } catch (e) { toast(e.message, true); }
};
['th-size', 'th-wpl', 'th-color', 'th-hi', 'th-outline', 'th-shadow', 'th-opx', 'th-blur', 'th-posx', 'th-posy', 'th-upper']
  .forEach((id) => $(id).addEventListener('input', () => { if (id === 'th-font') return; thDraw(); }));
['th-title', 'th-keys'].forEach((id) => $(id).addEventListener('input', thDraw));
$('th-dl-jpg').onclick = () => thDownload('jpg');
$('th-dl-png').onclick = () => thDownload('png');

// rasio thumbnail
const thRatioChoice = choice('th-ratio', (v) => thSetRatio(v));
// acak frame wajah / percantik AI / simpan ke klip
$('th-shuffle') && ($('th-shuffle').onclick = async () => {
  if (TH.faceCands.length > 1) { await thPickFaces(); }
  else { TH.faces.top = { t: Math.random() * thClipDur(), crop: null }; TH.faces.bottom = { t: Math.random() * thClipDur(), crop: null }; await Promise.all([thLoadFace('top'), thLoadFace('bottom')]); }
  $('th-st').textContent = 'Frame wajah diacak.';
});
$('th-ai') && ($('th-ai').onclick = async () => {
  TH.enhance = TH.enhance ? 0 : 1;
  $('th-st').textContent = TH.enhance ? 'Mode percantik AI aktif — memuat ulang frame…' : 'Mode percantik nonaktif.';
  TH.imgKey = '';
  thLoadFrame();
  for (const k of ['top', 'bottom']) if (TH.faces[k]) { TH.faces[k].img = null; thLoadFace(k); }
});
$('th-save') && ($('th-save').onclick = async () => {
  if (!ED.clip) return;
  thDraw();
  const cv = $('th-canvas');
  cv.toBlob(async (b) => {
    if (!b) return toast('Gagal membuat gambar thumbnail.', true);
    try {
      const res = await fetch(`${B.url}/clips/${ED.clip.id}/thumbnail`, {
        method: 'PUT',
        headers: { 'X-Klipku-Token': B.token, 'Content-Type': 'application/octet-stream' },
        body: b,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      toast('Thumbnail disimpan ke klip.');
      $('th-st').textContent = 'Tersimpan sebagai thumbnail klip.';
    } catch (e) { toast(e.message, true); }
  }, 'image/jpeg', 0.92);
});
$('th-bg') && $('th-bg').addEventListener('input', thDraw);
$('th-auto-gen') && ($('th-auto-gen').onclick = async () => {
  if (!ED.clip) return;
  $('th-auto-gen').disabled = true;
  $('th-st').textContent = 'Membuat thumbnail otomatis (memilih frame terbaik)…';
  try {
    const res = await fetch(`${B.url}/clips/${ED.clip.id}/auto-thumbnail`, {
      method: 'POST', headers: { 'X-Klipku-Token': B.token },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
    toast('Thumbnail otomatis dibuat — klik salah satu untuk memakai.');
    thLoadAutoThumbs();
  } catch (e) { toast(e.message, true); $('th-st').textContent = ''; }
  $('th-auto-gen').disabled = false;
});

function setEditorTab(tab) {
  document.querySelectorAll('#ed-tabs .tab-btn').forEach((b) => {
    const on = b.dataset.edtab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('[data-edpane]').forEach((p) => {
    p.classList.toggle('on', p.dataset.edpane === tab);
  });
  if (tab === 'framing' && ED.clip) {
    gcRenderBoxes();
    drawOverlay();
  }
}
document.querySelectorAll('#ed-tabs .tab-btn').forEach((b) => {
  b.addEventListener('click', () => setEditorTab(b.dataset.edtab));
});

function setSettingsTab(tab) {
  document.querySelectorAll('#st-tabs .tab-btn').forEach((b) => {
    const on = b.dataset.sttab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('[data-stpane]').forEach((p) => {
    p.classList.toggle('on', p.dataset.stpane === tab);
  });
}
document.querySelectorAll('#st-tabs .tab-btn').forEach((b) => {
  b.addEventListener('click', () => setSettingsTab(b.dataset.sttab));
});

// ---------- Layar sambutan ----------

function openWelcome() {
  $('welcome-modal').classList.remove('hidden');
}

async function finishWelcome() {
  $('welcome-modal').classList.add('hidden');
  try { localStorage.setItem('klipku_welcome_seen', '1'); } catch { /* abaikan */ }
  try { await api('/settings', { method: 'PUT', body: { welcome_seen: true } }); } catch { /* abaikan */ }
}

$('wl-enter').onclick = finishWelcome;
$('welcome-modal').addEventListener('click', (ev) => {
  if (ev.target === $('welcome-modal')) finishWelcome();
});
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !$('welcome-modal').classList.contains('hidden')) finishWelcome();
});

async function checkWelcome() {
  let seen = false;
  try { seen = localStorage.getItem('klipku_welcome_seen') === '1'; } catch { /* abaikan */ }
  try {
    const st = settingsCache || await api('/settings');
    settingsCache = st;
    if (st.settings && st.settings.welcome_seen) seen = true;
  } catch { /* abaikan */ }
  if (!seen) openWelcome();
}

// ---------- start ----------

async function loadOutdir() {
  const box = $('outdir');
  if (!box) return;
  // isi segera dari localStorage agar tidak tampil '…', lalu konfirmasi ke server
  let p = '';
  try { p = localStorage.getItem('klipku_output_dir') || ''; } catch { /* abaikan */ }
  try {
    const st = await api('/settings');
    const eff = st && st.settings && st.settings.output_dir_effective;
    if (eff) p = eff;
  } catch { /* backend belum siap — pakai cache lokal */ }
  if (p) {
    box.textContent = p;
    box.title = p;
    try { localStorage.setItem('klipku_output_dir', p); } catch { /* abaikan */ }
  }
  // sinkronkan ulang folder hasil video secara instan
  try { await api('/api/history/resync', { method: 'POST' }); } catch { /* abaikan */ }
}

// Hanya 1 media yang boleh berbunyi: saat satu video/audio diputar,
// semua media lain langsung dijeda.
document.addEventListener('play', (e) => {
  document.querySelectorAll('video, audio').forEach((m) => {
    if (m !== e.target && !m.paused) m.pause();
  });
}, true);

async function init() {
  if (isWeb) {
    document.querySelectorAll('.desktop-only').forEach((node) => node.classList.add('hidden'));
    $('web-keys-note').classList.remove('hidden');
  }
  try { B = await K.backendInfo(); } catch (e) { toast(e.message, true); return; }
  if (!B) { toast('Mesin app gagal start. Tutup lalu buka lagi Crazy Upload.', true); return; }
  for (let i = 0; i < 60; i++) {
    try {
      const h = await api('/health');
      APP_VERSION = h.app;
      $('ver').textContent = 'Custom Edition';
      try {
        const prev = localStorage.getItem('klipku_last_seen_ver');
        if (prev && prev !== h.app) {
          toast(`Crazy Upload v${h.app} aktif.`);
        }
        localStorage.setItem('klipku_last_seen_ver', h.app);
      } catch { /* abaikan */ }
      await refreshRunNote();
      loadStyles();
      loadRecentLinks();
      loadUniversal();
      loadOutdir();
      updateMoreSummary();
      pollActive();
      checkWelcome();
      return;
    } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  toast('Mesin app tidak merespons. Buka Pengaturan > Tes mesin.', true);
}
init();


// ---------- Jadwal & Auto Upload ----------

const UP_PLATFORMS = {
  youtube: {
    label: 'YouTube Shorts',
    creds: [['client_id', 'Client ID (Google Cloud)'], ['client_secret', 'Client Secret'], ['refresh_token', 'Refresh Token OAuth2']],
    hint: 'Buat project di Google Cloud, aktifkan YouTube Data API v3, lalu buat OAuth consent + refresh token. Simpan Client ID/Secret/Refresh Token di sini.',
  },
  tiktok: {
    label: 'TikTok',
    creds: [['access_token', 'Access Token (Content Posting API)']],
    hint: 'Daftarkan app di TikTok for Developers, minta scope video.upload / video.publish, lalu simpan access token di sini.',
  },
  instagram: {
    label: 'Instagram Reels',
    creds: [['access_token', 'Access Token (long-lived Meta)'], ['ig_user_id', 'Instagram User ID']],
    hint: 'Butuh Meta app dengan Instagram Graph API (Reels butuh akun profesional). Simpan long-lived token + IG User ID.',
  },
  facebook: {
    label: 'Facebook Reels',
    creds: [['access_token', 'Page Access Token'], ['page_id', 'Facebook Page ID']],
    hint: 'Butuh Meta app dengan permission pages_manage_posts & pages_read_engagement. Simpan Page Access Token + Page ID.',
  },
};
const UP_STATUS = { scheduled: 'Menunggu Jadwal', uploading: 'Sedang Upload', done: 'Berhasil', failed: 'Gagal', cancelled: 'Dibatalkan' };
let UP = { accounts: [], clips: [], editing: null };

function upEsc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function upTd(row, html) { const td = el('td'); td.innerHTML = html; row.append(td); return td; }

async function loadSchedule() {
  await Promise.all([upLoadAccounts(), upLoadClips(), upLoadQueue(), upLoadLogs()]);
}

const UP_LS_KEY = 'crazyupload_social_accounts';
function upLsRead() { try { return JSON.parse(localStorage.getItem(UP_LS_KEY) || '[]'); } catch { return []; } }
function upLsWrite(rows) { try { localStorage.setItem(UP_LS_KEY, JSON.stringify(rows.slice(0, 200))); } catch { /* abaikan */ } }

async function upLoadAccounts() {
  // render cache lokal dulu agar akun langsung muncul walau server lambat
  const cached = upLsRead();
  if (cached.length && !UP.accounts.length) {
    UP.accounts = cached;
    renderUpAccounts(); renderUpAccPick(); renderUpQuota();
  }
  try {
    const r = await api('/api/social-accounts');
    UP.accounts = r.accounts || [];
    upLsWrite(UP.accounts);
    renderUpAccounts();
    renderUpAccPick();
    renderUpQuota();
  } catch (e) {
    if (!UP.accounts.length && cached.length) { UP.accounts = cached; renderUpAccounts(); renderUpAccPick(); renderUpQuota(); }
    else toast(e.message, true);
  }
}

function renderUpQuota() {
  const box = $('up-quota');
  box.innerHTML = '';
  for (const a of UP.accounts) {
    box.append(el('span', { class: 'quota-chip' },
      `${(UP_PLATFORMS[a.platform] || {}).label || a.platform} · ${a.name}: `,
      el('b', {}, `${a.used_today || 0}/${a.daily_quota}`), ' hari ini'));
  }
  if (!UP.accounts.length) box.append(el('span', { class: 'hint' }, 'Belum ada akun. Klik "+ Tambah Akun".'));
}

function renderUpAccounts() {
  const t = $('up-accounts');
  t.innerHTML = '';
  const head = el('tr');
  ['Platform', 'Nama', 'Kuota hari ini', 'Status', 'Aksi'].forEach((h) => head.append(el('th', {}, h)));
  t.append(head);
  if (!UP.accounts.length) {
    const tr = el('tr'); const td = el('td', { colspan: '5' });
    td.append(el('span', { class: 'hint' }, 'Belum ada akun. Klik "+ Tambah Akun" untuk menambah.'));
    tr.append(td); t.append(tr); return;
  }
  for (const a of UP.accounts) {
    const tr = el('tr');
    upTd(tr, upEsc((UP_PLATFORMS[a.platform] || {}).label || a.platform));
    upTd(tr, upEsc(a.name));
    upTd(tr, `${a.used_today || 0} / ${a.daily_quota}`);
    upTd(tr, a.enabled ? (a.connected ? 'Terhubung' : 'Belum diautentikasi') : 'Nonaktif');
    const act = upTd(tr, '');
    act.append(
      el('button', { class: 'ghost xs', onclick: () => upEditAccount(a) }, 'Edit'),
      ' ',
      el('button', { class: 'ghost xs', onclick: async () => {
        try {
          const r = await api(`/api/social-accounts/${a.id}/detect-name`, { method: 'POST', body: {} });
          if (r.ok && r.name) { toast(`Nama akun diperbarui: ${r.name}`); await upLoadAccounts(); }
          else toast('Nama asli belum terdeteksi — sesi browser mungkin belum login.', true);
        } catch (e) { toast(e.message, true); }
      } }, 'Deteksi'),
      ' ',
      el('button', { class: 'ghost xs danger', onclick: async () => {
        if (!confirm(`Hapus akun "${a.name}" beserta seluruh antreannya?`)) return;
        try { await api(`/api/social-accounts/${a.id}`, { method: 'DELETE' }); await upLoadAccounts(); await upLoadQueue(); }
        catch (e) { toast(e.message, true); }
      } }, 'Hapus'));
    t.append(tr);
  }
}

function upCredFields(platform) {
  const box = $('upa-creds');
  box.innerHTML = '';
  const spec = UP_PLATFORMS[platform] || UP_PLATFORMS.youtube;
  const isYt = platform === 'youtube';
  const isBrowser = ['tiktok', 'instagram', 'facebook'].includes(platform);
  // kredensial API hanya relevan untuk YouTube; platform lain pakai sesi browser
  const fields = isYt ? (spec.creds || []) : [];
  box.classList.toggle('hidden', fields.length === 0);
  for (const [key, label] of fields) {
    const wrap = el('div');
    wrap.append(el('label', { class: 'lbl', for: `upa-${key}` }, label));
    wrap.append(el('input', { id: `upa-${key}`, type: 'password', autocomplete: 'off', placeholder: 'kosongkan = tetap lama' }));
    box.append(wrap);
  }
  $('upa-creds-hint').textContent = isBrowser
    ? 'Cukup isi Nama akun lalu Simpan — gunakan "Login Akun di Browser" untuk menyambungkan profil.'
    : (spec.hint || '');
  $('upa-yt-oauth').classList.toggle('hidden', !isYt);
  $('upa-browser-login').classList.toggle('hidden', !isBrowser);
}

$('upa-yt-oauth').onclick = async () => {
  if (!UP.editing) { $('upa-save').click(); await new Promise((r) => setTimeout(r, 600)); }
  if (!UP.editing) return toast('Simpan akun dulu.', true);
  $('up-acc-form').classList.remove('hidden');
  const st = $('upa-connect-st');
  st.textContent = 'Membuka browser untuk login Google…';
  try {
    const cid = $('upa-client_id')?.value.trim() || '';
    const csec = $('upa-client_secret')?.value.trim() || '';
    const r = await api(`/upload/accounts/${UP.editing}/youtube-oauth`, {
      method: 'POST', body: { client_id: cid, client_secret: csec } });
    st.textContent = r.ok ? 'Refresh token tersimpan otomatis.' : 'Gagal.';
    if (r.ok) { await upLoadAccounts(); toast('YouTube terhubung via OAuth.'); }
  } catch (e) { st.textContent = ''; toast(e.message, true); }
};

$('upa-browser-login').onclick = async () => {
  if (!UP.editing) { $('upa-save').click(); await new Promise((r) => setTimeout(r, 600)); }
  if (!UP.editing) return toast('Simpan akun dulu.', true);
  $('up-acc-form').classList.remove('hidden');
  const st = $('upa-connect-st');
  st.textContent = 'Membuka browser login… (login lalu tutup browser)';
  try {
    const r = await api(`/upload/accounts/${UP.editing}/browser-login`, { method: 'POST', body: {} });
    st.textContent = r.already ? 'Browser login sedang berjalan.' : 'Browser dibuka — login lalu tutup untuk menyimpan sesi.';
  } catch (e) { st.textContent = ''; toast(e.message, true); }
};

$('upa-platform').addEventListener('change', () => upCredFields($('upa-platform').value));
function upResetForm() {
  UP.editing = null;
  $('upa-name').value = '';
  $('upa-quota').value = 20;
  $('upa-platform').value = 'youtube';
  document.querySelectorAll('#upa-creds input').forEach((i) => { i.value = ''; });
  $('upa-connect-st').textContent = '';
  $('upa-title').textContent = 'Tambah Akun Baru';
  upCredFields('youtube');
}
$('up-acc-new').onclick = () => { upCmOpen(); };
$('upa-cancel').onclick = () => {
  upResetForm();
  $('up-acc-form').classList.add('hidden');
};

function upEditAccount(a) {
  UP.editing = a.id;
  $('upa-title').textContent = 'Edit Akun: ' + (a.name || '');
  $('up-acc-form').classList.remove('hidden');
  $('upa-name').scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => $('upa-name').focus(), 80);
  $('upa-platform').value = a.platform;
  $('upa-name').value = a.name;
  $('upa-quota').value = a.daily_quota;
  upCredFields(a.platform);
}

$('upa-save').onclick = async () => {
  const platform = $('upa-platform').value;
  const spec = UP_PLATFORMS[platform];
  const name = $('upa-name').value.trim();
  if (!name) return toast('Nama akun wajib diisi.', true);
  const credentials = {};
  if (platform === 'youtube') {
    for (const [key] of (spec.creds || [])) {
      const v = $(`upa-${key}`)?.value.trim();
      if (v) credentials[key] = v;
    }
  }
  const body = {
    platform, name,
    credentials, daily_quota: Number($('upa-quota').value) || 20, enabled: true,
  };
  const prev = upLsRead();
  try {
    let r;
    if (UP.editing) r = await api(`/api/social-accounts/${UP.editing}`, { method: 'PUT', body });
    else r = await api('/api/social-accounts', { method: 'POST', body });
    // cadangan lokalStorage agar akun langsung tampil walau server lambat
    const saved = { ...(r || {}), used_today: 0, connected: !!Object.keys(credentials).length };
    const rows = prev.filter((x) => x.id !== saved.id);
    rows.push(saved);
    upLsWrite(rows);
    UP.editing = (r && r.id) || UP.editing;
    UP.accounts = rows.map((x) => ({ ...x, credentials: x.credentials || {} }));
    renderUpAccounts(); renderUpAccPick(); renderUpQuota();
    $('up-acc-form').classList.add('hidden');
    toast('Akun berhasil disimpan!', false);
    upLoadAccounts();
  } catch (e) { toast('Gagal menyimpan akun: ' + e.message, true); }
};

async function upLoadClips() {
  try {
    const r = await api('/upload/clips');
    UP.clips = r.clips || [];
    renderUpClips();
  } catch (e) { /* abaikan */ }
}

function upSelCounts() {
  const clips = document.querySelectorAll('#up-clips input[data-clip]:checked').length;
  const accs = document.querySelectorAll('#up-acc-pick input[data-acc]:checked').length;
  const cc = $('upc-count'); if (cc) cc.textContent = `${clips} klip dipilih`;
  const ac = $('upa-count'); if (ac) ac.textContent = `${accs} akun dipilih`;
  upSummaryUpdate(clips, accs);
}

function upSummaryUpdate(clips, accs) {
  const sum = $('upb-summary');
  const btn = $('upb-go');
  if (!sum || !btn) return;
  const total = clips * accs;
  btn.textContent = `Jadwalkan ${total} Upload Sekarang`;
  const start = $('upb-start')?.value;
  if (!total || !start) { sum.classList.add('hidden'); sum.innerHTML = ''; return; }
  const interval = Number($('upb-interval')?.value) || 120;
  const jitter = $('upb-jitter')?.checked ? 6.5 : 0; // rata-rata jeda acak
  const t0 = new Date(start);
  const t1 = new Date(t0.getTime() + Math.max(0, total - 1) * (interval + jitter) * 60000);
  const fmt = (d) => d.toLocaleString('id-ID', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  sum.classList.remove('hidden');
  sum.innerHTML = `Siap menjadwalkan <b>${clips} klip</b> ke <b>${accs} akun</b> ` +
    `(Total <b>${total} postingan</b>) • Tayang perdana: <b>${fmt(t0)}</b> s/d <b>${fmt(t1)}</b>`;
}

let _upStep3Bound = false;
function upBindStep3() {
  if (_upStep3Bound) {
    const ca = $('upc-all');
    if (ca && !ca._bound) { ca._bound = true; ca.onclick = () => {
      const boxes = [...document.querySelectorAll('#up-clips input[data-clip]')];
      const on = boxes.some((c) => !c.checked);
      boxes.forEach((c) => { c.checked = on; });
      upSelCounts();
    }; }
    const cr = $('upc-reset');
    if (cr && !cr._bound) { cr._bound = true; cr.onclick = () => {
      document.querySelectorAll('#up-clips input[data-clip]').forEach((c) => { c.checked = false; });
      upSelCounts();
    }; }
    const aa = $('upa-all');
    if (aa && !aa._bound) { aa._bound = true; aa.onclick = () => {
      const boxes = [...document.querySelectorAll('#up-acc-pick input[data-acc]')];
      const on = boxes.some((c) => !c.checked);
      boxes.forEach((c) => { c.checked = on; c.closest('.up-acc-card')?.classList.toggle('on', on); });
      upSelCounts();
    }; }
    return;
  }
  _upStep3Bound = true;
  const recount = () => upSummaryUpdate(
    document.querySelectorAll('#up-clips input[data-clip]:checked').length,
    document.querySelectorAll('#up-acc-pick input[data-acc]:checked').length);
  const start = $('upb-start');
  if (start) start.addEventListener('input', recount);
  const iv = $('upb-interval');
  if (iv) iv.addEventListener('change', recount);
  const jt = $('upb-jitter');
  if (jt) jt.addEventListener('change', recount);
  document.querySelectorAll('.up-presets [data-preset]').forEach((b) => {
    b.onclick = () => {
      const now = new Date();
      const d = new Date(now);
      let val = '';
      if (b.dataset.preset === '5m') {
        d.setMinutes(d.getMinutes() + 5);
        val = d;
      } else {
        const hh = b.dataset.preset === 'tm8' ? 8 : b.dataset.preset === 'tm12' ? 12 : 19;
        d.setDate(d.getDate() + 1);
        d.setHours(hh, 0, 0, 0);
        val = d;
      }
      const pad = (n) => String(n).padStart(2, '0');
      if (start) start.value = `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())}T${pad(val.getHours())}:${pad(val.getMinutes())}`;
      start?.dispatchEvent(new Event('input'));
    };
  });
  const ca = $('upc-all');
  if (ca && !ca._bound) { ca._bound = true; ca.onclick = () => {
    const boxes = [...document.querySelectorAll('#up-clips input[data-clip]')];
    const on = boxes.some((c) => !c.checked);
    boxes.forEach((c) => { c.checked = on; });
    upSelCounts();
  }; }
  const cr = $('upc-reset');
  if (cr && !cr._bound) { cr._bound = true; cr.onclick = () => {
    document.querySelectorAll('#up-clips input[data-clip]').forEach((c) => { c.checked = false; });
    upSelCounts();
  }; }
  const aa = $('upa-all');
  if (aa && !aa._bound) { aa._bound = true; aa.onclick = () => {
    const boxes = [...document.querySelectorAll('#up-acc-pick input[data-acc]')];
    const on = boxes.some((c) => !c.checked);
    boxes.forEach((c) => { c.checked = on; c.closest('.up-acc-card')?.classList.toggle('on', on); });
    upSelCounts();
  }; }
}

function renderUpClips() {
  const box = $('up-clips');
  box.innerHTML = '';
  upBindStep3();
  if (!UP.clips.length) { box.append(el('span', { class: 'hint' }, 'Belum ada klip yang sudah dirender.')); upSelCounts(); return; }
  for (const c of UP.clips.slice(0, 100)) {
    const row = el('label', { class: 'pick-row' });
    const cb = el('input', { type: 'checkbox', 'data-clip': c.id });
    cb.addEventListener('change', upSelCounts);
    row.append(cb, ' ',
      el('span', {}, `#${c.rank ?? ''} ${c.hook_title || c.session_title || 'Klipping'}`));
    if (c.format) row.append(el('span', { class: 'badge pick-badge' }, c.format));
    box.append(row);
  }
  if (UP.clips.length > 100) box.append(el('span', { class: 'hint' }, `…dan ${UP.clips.length - 100} klip lainnya.`));
  upSelCounts();
}

const UP_PLAT_ICO = { youtube: 'YT', tiktok: 'TT', instagram: 'IG', facebook: 'FB' };

function renderUpAccPick() {
  const box = $('up-acc-pick');
  box.innerHTML = '';
  upBindStep3();
  const aktif = UP.accounts.filter((a) => a.enabled);
  if (!aktif.length) { box.append(el('span', { class: 'hint' }, 'Belum ada akun aktif.')); upSelCounts(); return; }
  for (const a of aktif) {
    const card = el('div', { class: 'up-acc-card' });
    const cb = el('input', { type: 'checkbox', 'data-acc': a.id });
    cb.style.display = 'none';
    cb.addEventListener('change', () => {
      card.classList.toggle('on', cb.checked);
      upSelCounts();
    });
    const ico = el('span', { class: `up-acc-ico up-ico-${a.platform}` },
      UP_PLAT_ICO[a.platform] || '?');
    const txt = el('span', { style: 'min-width:0' });
    txt.append(
      el('div', { class: 'up-acc-name' },
        `${(UP_PLATFORMS[a.platform] || {}).label || a.platform} - ${a.name}`),
      el('div', { class: 'up-acc-sub' },
        `${a.used_today || 0}/${a.daily_quota} hari ini`));
    card.append(cb, ico, txt);
    card.onclick = () => { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); };
    box.append(card);
  }
  upSelCounts();
}

$('upb-go').onclick = async () => {
  const clipIds = [...document.querySelectorAll('#up-clips input[data-clip]:checked')].map((c) => c.dataset.clip);
  const accIds = [...document.querySelectorAll('#up-acc-pick input[data-acc]:checked')].map((c) => c.dataset.acc);
  const start = $('upb-start').value;
  if (!clipIds.length) return toast('Pilih minimal 1 klip.', true);
  if (!accIds.length) return toast('Pilih minimal 1 akun tujuan.', true);
  if (!start) return toast('Isi tanggal & jam mulai dulu.', true);
  const body = {
    clip_ids: clipIds, account_ids: accIds, start_at: start,
    interval_min: Number($('upb-interval').value) || 120,
    delay_min: $('upb-jitter')?.checked ? 3 : 0,
    delay_max: $('upb-jitter')?.checked ? 10 : 0,
    description: $('upb-desc').value.trim(),
    hashtags: $('upb-tags').value.trim(),
    title_template: $('upb-title-tpl').value.trim(),
  };
  if (body.delay_max < body.delay_min) return toast('Jeda acak maks harus >= min.', true);
  upSummaryUpdate(clipIds.length, accIds.length);
  const b = $('upb-go');
  b.disabled = true;
  try {
    const r = await api('/upload/queue/bulk', { method: 'POST', body });
    $('upb-st').textContent = `${r.created} antrean dibuat, mulai ${String(r.first_at).replace('T', ' ')}.`;
    toast(`${r.created} video dijadwalkan.`);
    await upLoadQueue();
  } catch (e) { toast(e.message, true); }
  b.disabled = false;
};

async function upLoadQueue() {
  try {
    const st = $('upq-filter').value;
    const r = await api(`/upload/queue${st ? `?status=${st}` : ''}`);
    renderUpQueue(r.jobs || []);
  } catch (e) { toast(e.message, true); }
}

function renderUpQueue(jobs) {
  const t = $('up-queue');
  t.innerHTML = '';
  const head = el('tr');
  ['Jadwal', 'Platform / Akun', 'Judul', 'Status', 'Link / Error', 'Aksi'].forEach((h) => head.append(el('th', {}, h)));
  t.append(head);
  if (!jobs.length) {
    const tr = el('tr'); const td = el('td', { colspan: '6' });
    td.append(el('span', { class: 'hint' }, 'Antrean kosong.'));
    tr.append(td); t.append(tr); return;
  }
  for (const j of jobs) {
    const tr = el('tr');
    upTd(tr, j.scheduled_at ? j.scheduled_at.replace('T', ' ').slice(0, 16) : '-');
    upTd(tr, `${(UP_PLATFORMS[j.platform] || {}).label || j.platform}<br><span class="hint">${upEsc(j.account_name)}</span>`);
    upTd(tr, upEsc(j.title));
    const st = upTd(tr, '');
    st.append(el('span', { class: `badge st-${j.status}` }, UP_STATUS[j.status] || j.status));
    if (j.attempts > 0) st.append(el('span', { class: 'hint' }, ` · ${j.attempts}x`));
    const le = upTd(tr, '');
    if (j.status === 'done' && j.video_url) {
      le.append(el('a', { href: j.video_url, target: '_blank', rel: 'noopener' }, 'Buka video ↗'));
    } else if (j.last_error) {
      le.append(el('span', { class: 'hint', title: j.last_error }, upEsc(j.last_error.slice(0, 80)) + (j.last_error.length > 80 ? '…' : '')));
    } else le.append(el('span', { class: 'hint' }, '-'));
    const act = upTd(tr, '');
    if (j.status === 'scheduled') {
      act.append(el('button', { class: 'ghost xs', onclick: async () => {
        try { await api(`/upload/queue/${j.id}/run-now`, { method: 'POST' }); await upLoadQueue(); }
        catch (e) { toast(e.message, true); }
      } }, 'Upload Sekarang'), ' ');
    }
    if (j.status === 'failed' || j.status === 'cancelled') {
      act.append(el('button', { class: 'ghost xs', onclick: async () => {
        try { await api(`/upload/queue/${j.id}/retry`, { method: 'POST' }); await upLoadQueue(); }
        catch (e) { toast(e.message, true); }
      } }, 'Retry'));
    }
    act.append(' ', el('button', { class: 'ghost xs danger', onclick: async () => {
      if (!confirm('Hapus antrean ini?')) return;
      try { await api(`/upload/queue/${j.id}`, { method: 'DELETE' }); await upLoadQueue(); }
      catch (e) { toast(e.message, true); }
    } }, 'Hapus'));
    t.append(tr);
  }
}

async function upLoadLogs() {
  try {
    const r = await api('/upload/logs?limit=100');
    const t = $('up-logs');
    t.innerHTML = '';
    const head = el('tr');
    ['Waktu', 'Level', 'Akun', 'Pesan'].forEach((h) => head.append(el('th', {}, h)));
    t.append(head);
    const logs = r.logs || [];
    if (!logs.length) {
      const tr = el('tr'); const td = el('td', { colspan: '4' });
      td.append(el('span', { class: 'hint' }, 'Belum ada log.')); tr.append(td); t.append(tr);
    }
    for (const l of logs.slice(0, 100)) {
      const tr = el('tr');
      upTd(tr, (l.created_at || '').replace('T', ' ').slice(5, 16));
      upTd(tr, `<span class="badge lv-${l.level}">${upEsc(l.level)}</span>`);
      upTd(tr, upEsc(l.account_name || '-'));
      upTd(tr, upEsc(l.message));
      t.append(tr);
    }
  } catch (e) { /* abaikan */ }
}



// ---------- Popup Hubungkan Akun (4 logo platform -> browser eksternal) ----------
const UP_CONNECT = {
  youtube: {
    label: 'YouTube',
    url: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https://studio.youtube.com',
    svg: '<svg viewBox="0 0 24 24"><path fill="#FF0000" d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>',
  },
  facebook: {
    label: 'Facebook',
    url: 'https://www.facebook.com/login',
    svg: '<svg viewBox="0 0 24 24"><path fill="#1877F2" d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>',
  },
  instagram: {
    label: 'Instagram',
    url: 'https://www.instagram.com/accounts/login/',
    svg: '<svg viewBox="0 0 24 24"><defs><linearGradient id="ig-g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#FEDA75"/><stop offset=".35" stop-color="#FA7E1E"/><stop offset=".6" stop-color="#D62976"/><stop offset=".85" stop-color="#962FBF"/><stop offset="1" stop-color="#4F5BD5"/></linearGradient></defs><rect x="2" y="2" width="20" height="20" rx="6" fill="url(#ig-g)"/><circle cx="12" cy="12" r="4.5" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="17.2" cy="6.8" r="1.3" fill="#fff"/></svg>',
  },
  tiktok: {
    label: 'TikTok',
    url: 'https://www.tiktok.com/login',
    svg: '<svg viewBox="0 0 24 24"><path fill="#25F4EE" d="M16.6 3c.4 2.3 1.9 3.8 4.4 4v3.1c-1.7 0-3.2-.5-4.4-1.4v6.6a5.9 5.9 0 1 1-5.9-5.9c.3 0 .7 0 1 .1v3.2a2.8 2.8 0 1 0 2 2.6V3h3z"/><path fill="#FE2C55" d="M16.6 3c.4 2.3 1.9 3.8 4.4 4v3.1c-1.7 0-3.2-.5-4.4-1.4v6.6a5.9 5.9 0 1 1-5.9-5.9c.3 0 .7 0 1 .1v3.2a2.8 2.8 0 1 0 2 2.6V3h3z" opacity=".85"/></svg>',
  },
};
let UP_CM = { platform: null, accountId: null, poll: null, pendingName: '' };

function upCmStopPoll() { if (UP_CM.poll) { clearInterval(UP_CM.poll); UP_CM.poll = null; } }

function upCmOpen() {
  UP_CM.platform = null;
  UP_CM.accountId = null;
  UP_CM.pendingName = '';
  UP_CM.profileDir = '';
  const nm2 = $('upcm-name2'); if (nm2) nm2.value = '';
  upCmStopPoll();
  $('upcm-stage1').classList.remove('hidden');
  $('upcm-stage2').classList.add('hidden');
  const grid = $('upcm-grid');
  grid.innerHTML = '';
  for (const [key, p] of Object.entries(UP_CONNECT)) {
    const b = el('button', { class: 'upcm-btn', type: 'button', onclick: () => upCmPick(key) });
    b.innerHTML = p.svg;
    b.append(el('span', {}, p.label), el('small', {}, 'Klik untuk login di browser'));
    grid.append(b);
  }
  $('up-connect-modal').classList.remove('hidden');
}

async function upCmPick(platform) {
  UP_CM.platform = platform;
  UP_CM.accountId = null;
  const p = UP_CONNECT[platform];
  // buka Chrome/Edge asli Windows dengan profil terisolasi — lolos keamanan Google
  UP_CM.profileDir = '';
  if (window.klipku && K.openSocialLogin) {
    try {
      const r = await K.openSocialLogin(platform, `social_${platform}`);
      UP_CM.profileDir = (r && r.profileDir) || '';
      if (r && r.error) toast(r.error, true);
    } catch (e) { toast('Gagal membuka browser: ' + e.message, true); }
  } else {
    window.open(p.url, '_blank');
  }
  $('upcm-confirm').innerHTML =
    `Browser Chrome telah dibuka untuk <b>${p.label}</b>. Silakan login ke akun/channel Anda di browser tersebut, ` +
    'lalu kembali ke sini dan klik tombol di bawah untuk menghubungkan.';
  $('upcm-confirm').innerHTML =
    `Jendela browser <b>${p.label}</b> telah dibuka. Silakan login ke akun/channel Anda di browser tersebut, ` +
    'lalu klik tombol di bawah ini untuk menghubungkan ke CRAZY UPLOAD.';
  $('upcm-stage1').classList.add('hidden');
  $('upcm-stage2').classList.remove('hidden');
}

async function upCmSave() {
  const platform = UP_CM.platform;
  const p = UP_CONNECT[platform];
  const typed = ($('upcm-name2')?.value || '').trim();
  const name = typed || `Akun ${p.label} #${Math.floor(Math.random() * 90 + 10)}`;
  try {
    const r = await api('/api/social-accounts', {
      method: 'POST',
      body: { platform, name,
              credentials: { browser_session: '1', profile_dir: UP_CM.profileDir || `social_${platform}` },
              daily_quota: 20, enabled: true },
    });
    const acc = { ...(r || {}), used_today: 0, connected: true };
    const rows = upLsRead().filter((x) => x.id !== acc.id);
    rows.push(acc);
    upLsWrite(rows);
    UP.accounts = rows;
    renderUpAccounts(); renderUpAccPick(); renderUpQuota();
    $('up-connect-modal').classList.add('hidden');
    toast('Akun berhasil dihubungkan!', false);
    upLoadAccounts();
    // deteksi nama channel/profil asli di latar belakang
    if (acc && acc.id) {
      api(`/api/social-accounts/${acc.id}/detect-name`, { method: 'POST', body: {} })
        .then((r) => { if (r && r.ok && r.name) upLoadAccounts(); })
        .catch(() => {});
    }
  } catch (e) { toast('Gagal menghubungkan akun: ' + e.message, true); }
}

// event dari BrowserWindow login Electron: banner 'Hubungkan Akun Ini'
if (window.klipku && K.onSocialConnected) {
  K.onSocialConnected((d) => {
    if (!d || !d.platform) return;
    UP_CM.platform = d.platform;
    UP_CM.pendingName = d.name || '';
    // langsung simpan akun hasil login browser
    upCmSave();
  });
}

$('upcm-save').onclick = upCmSave;
$('upcm-back').onclick = () => {
  $('upcm-stage2').classList.add('hidden');
  $('upcm-stage1').classList.remove('hidden');
};
$('upcm-close').onclick = () => { upCmStopPoll(); $('up-connect-modal').classList.add('hidden'); };
$('up-connect-modal').addEventListener('click', (e) => {
  if (e.target === $('up-connect-modal')) { upCmStopPoll(); $('up-connect-modal').classList.add('hidden'); }
});

$('upq-filter').addEventListener('change', upLoadQueue);
$('upq-refresh').onclick = () => loadSchedule();

// ---------- Klippan thumbnail: satu panel per klip momen ----------

const CP_FACES = {}; // cache wajah per clip id

function cpFaceUrl(c, f) {
  const t = Number.isFinite(+f.t) ? Math.max(0, +f.t) : 0;
  let u = `/clips/${c.id}/thumb-frame?at=${t.toFixed(2)}`;
  if (Array.isArray(f.crop) && f.crop.length === 4) u += `&crop=${f.crop.join(',')}`;
  return media(u);
}

function cpPickClip(c) {
  const v = $('edt-video'); if (v) v.pause();
  const rv = $('edt-result'); if (rv) rv.pause();
  EDT.active = c.id;
  edtHeadSync();
  renderEditStrip();
  edtLoadVideo();
  edtPreviewSync();
  edtThOnClip();
  edtFacesLoad();
}

async function cpGenerate(c, btn, aiEl) {
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '…';
  try {
    const artists = [];
    for (const f of EDT.faceCands || []) if (f.name) artists.push(f.name);
    let title = '';
    try {
      const r = await api('/edit/generate-hook-title', {
        method: 'POST',
        body: { clip_id: c.id,
                session_title: (EDT.session && EDT.session.title) || '',
                artists, previous: [] },
      });
      title = String((r && r.title) || '').trim();
    } catch { /* fallback lokal */ }
    if (!title) title = edtLocalTitle(c, artists, []);
    await api(`/clips/${c.id}`, { method: 'PATCH', body: { hook_title: title } });
    c.hook_title = title;
    c.title_pending = 0;
    if (aiEl) { aiEl.textContent = title; aiEl.title = title; }
    toast(`Judul AI baru untuk klip #${c.rank}.`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = old || '✨ AI';
  }
}

function cpPanel(c) {
  const p = el('div', {
    class: `edt-cp${EDT.active === c.id ? ' on' : ''}`, role: 'button', tabindex: '0',
    title: c.hook_title || '',
    onclick: () => cpPickClip(c),
    onkeydown: (ev) => { if (ev.key === 'Enter') cpPickClip(c); },
  });
  p.append(el('div', { class: 'cp-thumb' },
    c.thumb_path || c.status === 'done'
      ? el('img', { src: `${media(`/clips/${c.id}/thumb`)}&v=${encodeURIComponent(c.updated_at || '')}`, alt: '', loading: 'lazy' })
      : el('div', { class: 'ph' }, '…'),
    el('span', { class: 'cp-rank' }, `#${c.rank}`)));
  const face = el('img', { class: 'cp-face', alt: '' });
  p.append(face);
  if (!(c.id in CP_FACES)) {
    CP_FACES[c.id] = null;
    api(`/clips/${c.id}/faces`)
      .then((r) => {
        const f = (r.faces || [])[0];
        CP_FACES[c.id] = f || false;
        if (f && face.isConnected) face.src = cpFaceUrl(c, f);
      })
      .catch(() => { CP_FACES[c.id] = false; });
  } else if (CP_FACES[c.id]) {
    face.src = cpFaceUrl(c, CP_FACES[c.id]);
  }
  const ai = el('div', { class: 'cp-ai', title: c.hook_title || '' }, c.hook_title || '(tanpa judul)');
  const gen = el('button', { class: 'ghost sm cp-gen', type: 'button',
    onclick: (ev) => { ev.stopPropagation(); cpGenerate(c, ev.currentTarget, ai); } }, '✨ AI');
  const man = el('input', {
    class: 'cp-man', type: 'text', maxlength: '100',
    placeholder: 'Judul manual', value: c.manual_title || '',
    onclick: (ev) => ev.stopPropagation(),
  });
  man.addEventListener('change', async () => {
    const v = man.value.trim();
    c.manual_title = v || null;
    try {
      await api(`/clips/${c.id}`, { method: 'PATCH', body: { manual_title: v } });
      toast(v ? 'Judul manual disimpan.' : 'Judul manual dihapus.');
    } catch (e) { toast(e.message, true); }
  });
  p.append(ai, gen, man);
  return p;
}

function renderClipPanels() {
  const box = $('edt-clippanels');
  if (!box) return;
  box.innerHTML = '';
  const clips = (EDT.clips || []).filter(edtClipReady);
  if (!clips.length) {
    box.append(el('p', { class: 'hint' }, 'Belum ada klip siap — kerjakan klip dulu di halaman Proses.'));
    return;
  }
  for (const c of clips) box.append(cpPanel(c));
}
