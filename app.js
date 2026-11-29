'use strict';
/* Onda — reproductor de música libre. Sin dependencias. */

// ---------- utilidades ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (n, cls = '') => `<svg class="${cls}"><use href="#i-${n}"/></svg>`;
const first = v => Array.isArray(v) ? v[0] : v;
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
const sleep = ms => new Promise(r => setTimeout(r, ms));
function fmtTime(s) {
  if (!isFinite(s) || s < 0) return '0:00';
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
}
function fmtTotal(tracks) {
  const s = tracks.reduce((a, t) => a + (t.duration || 0), 0);
  if (!s) return '';
  const h = Math.floor(s / 3600), m = Math.max(1, Math.round(s % 3600 / 60));
  return h ? `${h} h ${m} min` : `${m} min`;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function hashHue(str) { let h = 0; for (const c of String(str || 'onda')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
function shuffleArr(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isIOS) document.documentElement.classList.add('ios');
const canHLS = !!document.createElement('audio').canPlayType('application/vnd.apple.mpegurl');

// ---------- almacenamiento ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('onda.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('onda.' + k, JSON.stringify(v)); } catch { } },
};
const state = {
  favs: store.get('favs', []),
  playlists: store.get('playlists', []),
  albums: store.get('albums', []),
  recent: store.get('recent', []),
  searches: store.get('searches', []),
  settings: Object.assign({ theme: 'auto' }, store.get('settings', {})),
  files: [],             // registros locales (importados y descargados)
  localURL: new Map(),   // localId -> blob URL del audio
  coverURL: new Map(),   // localId -> blob URL de la portada
  dlMap: new Map(),      // id de pista remota -> localId descargado
};
const persist = k => store.set(k, state[k]);
const slim = t => ({ id: t.id, title: t.title, artist: t.artist, album: t.album, cover: t.cover, src: t.src, duration: t.duration, source: t.source, itemId: t.itemId, localId: t.localId, live: t.live });

const db = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('onda', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction('files', mode);
      const req = fn(t.objectStore('files'));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('abort'));
    });
  };
  return {
    put: rec => run('readwrite', s => s.put(rec)),
    del: id => run('readwrite', s => s.delete(id)),
    all: () => run('readonly', s => s.getAll()),
  };
})();

function localTrack(rec) {
  if (rec.kind === 'download' && rec.track) return { ...rec.track, localId: rec.id };
  return { id: 'local:' + rec.id, localId: rec.id, title: rec.title, artist: rec.artist || 'En este dispositivo', album: rec.album || '', cover: '', duration: rec.duration || 0, source: 'local' };
}
function indexLocal(rec) {
  if (!state.localURL.has(rec.id)) state.localURL.set(rec.id, URL.createObjectURL(rec.blob));
  if (rec.coverBlob && !state.coverURL.has(rec.id)) state.coverURL.set(rec.id, URL.createObjectURL(rec.coverBlob));
  if (rec.kind === 'download' && rec.track) state.dlMap.set(rec.track.id, rec.id);
}
async function loadLocal() {
  try {
    const recs = await db.all();
    recs.sort((a, b) => (b.added || 0) - (a.added || 0));
    state.files = recs;
    recs.forEach(indexLocal);
  } catch (e) { console.warn('IndexedDB', e); }
}
function coverOf(t) {
  if (!t) return '';
  const lid = t.localId || state.dlMap.get(t.id);
  if (lid && state.coverURL.has(lid)) return state.coverURL.get(lid);
  return t.cover || '';
}
function srcOf(t) {
  const lid = t.localId || state.dlMap.get(t.id);
  if (lid && state.localURL.has(lid)) return state.localURL.get(lid);
  return t.src;
}

// ---------- red ----------
const memCache = new Map();
async function fetchJSON(url, timeout = 15000) {
  const c = memCache.get(url);
  if (c && Date.now() - c.t < 6e5) return c.v;
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const v = await r.json();
    memCache.set(url, { t: Date.now(), v });
    return v;
  } finally { clearTimeout(tm); }
}

// Internet Archive: música con licencias libres y grabaciones de dominio público
const IA = {
  COLL: 'collection:(netlabels OR etree OR georgeblood OR opensource_audio OR audio_music)',
  cover: id => `https://archive.org/services/img/${encodeURIComponent(id)}`,
  async search(q, { rows = 24, page = 1, sort = 'downloads desc' } = {}) {
    const p = new URLSearchParams({ q, rows, page, output: 'json' });
    ['identifier', 'title', 'creator', 'year', 'date'].forEach(f => p.append('fl[]', f));
    if (sort) p.append('sort[]', sort);
    const r = await fetchJSON('https://archive.org/advancedsearch.php?' + p);
    return (r.response?.docs || []).map(d => ({
      id: d.identifier,
      title: clean(first(d.title)) || d.identifier,
      artist: clean(first(d.creator)) || 'Artista desconocido',
      year: String(first(d.year) || first(d.date) || '').slice(0, 4),
      cover: IA.cover(d.identifier),
    }));
  },
  async find(term, opts) {
    const t = term.replace(/[():"\\]/g, ' ').trim();
    let res = await IA.search(`(${t}) AND mediatype:(audio) AND ${IA.COLL}`, opts);
    if (!res.length) res = await IA.search(`(${t}) AND mediatype:(audio)`, opts);
    return res;
  },
  async album(id) {
    const r = await fetchJSON(`https://archive.org/metadata/${encodeURIComponent(id)}`);
    if (!r || !r.files) throw new Error('No encontrado');
    const md = r.metadata || {};
    const rank = f => {
      const fm = f.format || '';
      if (fm === 'VBR MP3') return 250;
      const k = fm.match(/^(\d+)Kbps MP3$/i);
      if (k) return Math.min(+k[1], 320);
      if (/MP3/i.test(fm) || /\.mp3$/i.test(f.name)) return 200;
      return 0;
    };
    const byName = new Map(r.files.map(f => [f.name, f]));
    const groups = new Map();
    for (const f of r.files) {
      const rk = rank(f);
      if (!rk) continue;
      const key = f.source === 'derivative' && f.original ? f.original : f.name;
      const cur = groups.get(key);
      if (!cur || rk > cur.rk) groups.set(key, { f, rk, key });
    }
    const albumTitle = clean(first(md.title)) || id;
    const albumArtist = clean(first(md.creator)) || 'Artista desconocido';
    let tracks = [...groups.values()].map(({ f, key }) => {
      const info = byName.get(key) || f;
      return {
        id: `ia:${id}/${f.name}`,
        title: clean(info.title || f.title) || prettify(f.name),
        artist: clean(first(info.creator || info.artist || f.creator)) || albumArtist,
        album: albumTitle,
        itemId: id,
        cover: IA.cover(id),
        src: `https://archive.org/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
        duration: parseLen(info.length || f.length),
        source: 'ia',
        _n: parseInt(info.track || f.track, 10),
        _k: key,
      };
    });
    tracks.sort((a, b) => (isNaN(a._n) ? 1e4 : a._n) - (isNaN(b._n) ? 1e4 : b._n) || a._k.localeCompare(b._k, undefined, { numeric: true }));
    tracks = tracks.slice(0, 200).map(({ _n, _k, ...t }) => t);
    return {
      id, title: albumTitle, artist: albumArtist,
      year: String(first(md.year) || first(md.date) || '').slice(0, 4),
      description: stripHTML(first(md.description) || '').slice(0, 1200),
      license: first(md.licenseurl) || '',
      cover: IA.cover(id), tracks,
    };
  },
};
function clean(s) { return s ? String(s).replace(/\s+/g, ' ').trim() : ''; }
function prettify(name) { return name.split('/').pop().replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').replace(/^\d{1,3}[\s.-]+/, '').trim(); }
function parseLen(v) {
  if (!v) return 0;
  const s = String(v);
  if (s.includes(':')) return s.split(':').reduce((a, x) => a * 60 + parseFloat(x || 0), 0);
  return parseFloat(s) || 0;
}
function stripHTML(h) {
  const d = document.createElement('div');
  d.innerHTML = String(h).replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n');
  return (d.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

// Radio Browser: emisoras de radio por internet de todo el mundo (gratis)
const RB = {
  hosts: shuffleArr(['de1', 'nl1', 'at1', 'de2', 'fi1'].map(h => `https://${h}.api.radio-browser.info`)),
  async get(path) {
    let err;
    for (const h of RB.hosts) {
      try { return await fetchJSON(h + path, 9000); } catch (e) { err = e; }
    }
    throw err || new Error('radio');
  },
  async search(params = {}) {
    const p = new URLSearchParams({ hidebroken: 'true', limit: '60', order: 'clickcount', reverse: 'true', ...params });
    const list = await RB.get('/json/stations/search?' + p);
    const seen = new Set();
    return list.filter(s => {
      const u = s.url_resolved || s.url || '';
      const k = s.name.trim().toLowerCase();
      if (!/^https:/.test(u) || seen.has(k)) return false;
      if (!canHLS && (s.hls == 1 || /\.m3u8(\?|$)/i.test(u))) return false;
      seen.add(k); return true;
    }).slice(0, 40).map(s => ({
      id: 'radio:' + s.stationuuid,
      title: clean(s.name),
      artist: [s.country, (s.tags || '').split(',').filter(Boolean).slice(0, 2).join(', ')].filter(Boolean).join(' · ') || 'Radio en directo',
      cover: /^https:/.test(s.favicon || '') ? s.favicon : '',
      src: s.url_resolved || s.url,
      source: 'radio', live: true, uuid: s.stationuuid,
    }));
  },
  click(t) { if (t.uuid) fetch(RB.hosts[0] + '/json/url/' + t.uuid).catch(() => { }); },
};

const GENRES = [
  { id: 'lofi', name: 'Lo‑fi y chill', h: 262, q: 'subject:(chillout OR lofi OR "lo-fi" OR downtempo OR chill) AND collection:netlabels', k: 'chillout' },
  { id: 'electro', name: 'Electrónica', h: 200, q: 'subject:(electronic OR electronica OR techno OR house) AND collection:netlabels', k: 'electronic' },
  { id: 'rock', name: 'Rock e indie', h: 4, q: 'subject:(rock OR indie OR punk OR "post-rock") AND collection:netlabels', k: 'rock' },
  { id: 'jazz', name: 'Jazz de época', h: 32, q: 'subject:(jazz) AND collection:(georgeblood OR 78rpm)', k: 'jazz' },
  { id: 'ambient', name: 'Ambient', h: 172, q: 'subject:(ambient OR drone) AND collection:netlabels', k: 'ambient' },
  { id: 'hiphop', name: 'Hip hop', h: 322, q: 'subject:("hip hop" OR hiphop OR rap OR beats) AND collection:netlabels', k: 'hip hop' },
  { id: 'clasica', name: 'Clásica', h: 46, q: 'subject:(classical OR orchestra OR piano) AND collection:(georgeblood OR opensource_audio OR audio_music OR 78rpm)', k: 'classical' },
  { id: 'blues', name: 'Blues y soul', h: 228, q: 'subject:(blues OR soul OR gospel) AND collection:(georgeblood OR 78rpm)', k: 'blues' },
  { id: 'directo', name: 'Conciertos en directo', h: 140, q: 'collection:etree', k: 'live' },
  { id: 'experimental', name: 'Experimental', h: 290, q: 'subject:(experimental OR idm OR noise OR glitch) AND collection:netlabels', k: 'experimental' },
];
async function genreAlbums(g, rows = 30, page = 1) {
  let res = await IA.search(`${g.q} AND mediatype:(audio)`, { rows, page });
  if (!res.length) res = await IA.find(g.k, { rows, page });
  return res;
}

const RADIO_FILTERS = [
  { id: 'top', name: 'Populares', p: {} },
  { id: 'es', name: 'España', p: { countrycode: 'ES' } },
  { id: 'mx', name: 'México', p: { countrycode: 'MX' } },
  { id: 'ar', name: 'Argentina', p: { countrycode: 'AR' } },
  { id: 'pop', name: 'Pop', p: { tag: 'pop' } },
  { id: 'rock', name: 'Rock', p: { tag: 'rock' } },
  { id: 'latin', name: 'Latina', p: { tag: 'latin' } },
  { id: 'dance', name: 'Dance', p: { tag: 'dance' } },
  { id: 'jazz', name: 'Jazz', p: { tag: 'jazz' } },
  { id: 'classical', name: 'Clásica', p: { tag: 'classical' } },
  { id: 'lofi', name: 'Lo‑fi', p: { tag: 'lofi' } },
  { id: 'news', name: 'Noticias', p: { tag: 'news' } },
];

// ---------- listas registradas (para acciones delegadas) ----------
const lists = new Map();
let listN = 0;
function reg(tracks, from = '', ref = '', extra = {}) {
  const k = 'c' + (++listN);
  lists.set(k, { tracks, from, ref, ...extra });
  if (lists.size > 300) lists.delete(lists.keys().next().value);
  return k;
}
const ctxOf = el => lists.get(el.dataset.ctx);
const trackOf = el => { const c = ctxOf(el); return c && c.tracks[+el.dataset.i]; };

// ---------- componentes ----------
function coverHTML(t, cls = '', opts = {}) {
  const src = opts.src ?? coverOf(t);
  const h = opts.h ?? hashHue(t?.album || t?.title);
  const eq = opts.eq ? '<span class="eq"><i></i><i></i><i></i></span>' : '';
  const phIcon = t?.source === 'radio' ? 'radio' : 'note';
  return `<span class="cover ${cls}" style="--h:${h}">${ic(phIcon, 'ph-ic')}${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ''}${eq}</span>`;
}
function mosaicHTML(tracks, cls = '') {
  const covers = [...new Set(tracks.map(coverOf).filter(Boolean))].slice(0, 4);
  if (covers.length < 4) return coverHTML(tracks[0] || { title: 'lista' }, cls, { src: covers[0] || '', h: hashHue(tracks[0]?.title || 'lista') });
  return `<span class="cover mosaic ${cls}">${covers.map((c, i) => `<span style="--h:${(i * 70) % 360}"><img src="${esc(c)}" alt="" loading="lazy" onerror="this.remove()"></span>`).join('')}</span>`;
}
function trackRow(t, ctx, i, { numbered = false } = {}) {
  const lead = numbered
    ? `<span class="tr-num">${i + 1}</span><span class="eq"><i></i><i></i><i></i></span>`
    : coverHTML(t, t.source === 'radio' ? 'round' : '', { eq: true });
  const badges = [
    t.live ? '<span class="badge live">En directo</span>' : '',
    (t.source === 'local') ? `<span class="badge">${ic('phone')}Móvil</span>` : '',
    state.dlMap.has(t.id) ? `<span class="badge">${ic('download')}</span>` : '',
  ].join('');
  return `<li class="tr" data-tid="${esc(t.id)}">
    <button class="tr-main" data-action="play" data-ctx="${ctx}" data-i="${i}">${lead}
      <span class="tr-text"><span class="tr-title">${esc(t.title)}</span><span class="tr-sub">${badges}<span>${esc(t.artist || '')}</span></span></span>
      <span class="tr-dur">${t.live || !t.duration ? '' : fmtTime(t.duration)}</span>
    </button>
    <button class="icon-btn tr-more" data-action="more" data-ctx="${ctx}" data-i="${i}" aria-label="Más opciones de ${esc(t.title)}">${ic('more')}</button>
  </li>`;
}
const trackList = (tracks, ctx, opts) => `<ol class="tracks">${tracks.map((t, i) => trackRow(t, ctx, i, opts)).join('')}</ol>`;
function albumCard(a) {
  return `<article class="card">
    <div class="cover-wrap">${coverHTML({ title: a.title }, '', { src: a.cover })}
      <button class="card-play" data-action="play-album" data-id="${esc(a.id)}" aria-label="Reproducir ${esc(a.title)}">${ic('play')}</button></div>
    <button class="card-open" data-action="open-album" data-id="${esc(a.id)}" aria-label="Abrir ${esc(a.title)}"></button>
    <span class="card-title">${esc(a.title)}</span>
    <span class="card-sub">${esc(a.artist)}${a.year ? ' · ' + esc(a.year) : ''}</span>
  </article>`;
}
function radioCard(t, ctx, i) {
  const initial = esc((t.title || '?').trim()[0]?.toUpperCase() || '?');
  return `<button class="rcard" data-action="play" data-ctx="${ctx}" data-i="${i}" data-tid="${esc(t.id)}">
    <span class="cover ${t.cover ? '' : 'noimg'}" data-initial="${initial}" style="--h:${hashHue(t.title)}">${t.cover ? `<img src="${esc(t.cover)}" alt="" loading="lazy" onerror="this.parentNode.classList.add('noimg');this.remove()">` : ''}</span>
    <span class="card-title">${esc(t.title)}</span>
    <span class="card-sub">${esc(t.artist)}</span>
  </button>`;
}
const skCards = n => `<div class="rail">${'<div class="sk-card"><div class="sk"></div><div class="sk sk-line"></div><div class="sk sk-line" style="width:60%"></div></div>'.repeat(n)}</div>`;
const skGrid = n => `<div class="grid-cards">${'<div class="sk-card"><div class="sk"></div><div class="sk sk-line"></div><div class="sk sk-line" style="width:60%"></div></div>'.repeat(n)}</div>`;
const skRows = n => `<div>${'<div class="sk-row"><div class="sk"></div><div style="flex:1;display:flex;flex-direction:column;gap:8px"><div class="sk sk-line" style="width:70%"></div><div class="sk sk-line" style="width:40%"></div></div></div>'.repeat(n)}</div>`;
const errorBox = (msg = 'Comprueba tu conexión a internet e inténtalo de nuevo.') => `<div class="empty">${ic('radio')}<h3>No se ha podido cargar</h3><p>${esc(msg)}</p><button class="btn ghost" data-action="retry">Reintentar</button></div>`;
const emptyBox = (icon, title, text, btn = '') => `<div class="empty">${ic(icon)}<h3>${esc(title)}</h3><p>${text}</p>${btn}</div>`;
function topbar(title) {
  return `<div class="topbar"><button class="icon-btn" data-action="back" aria-label="Atrás">${ic('back')}</button><span class="topbar-title">${esc(title)}</span></div>`;
}
function playBtn(ctx, ref) {
  const on = P.ref === ref && !audio.paused;
  return `<button class="big-play" data-action="play-ctx" data-ctx="${ctx}" data-ref="${esc(ref)}" aria-label="Reproducir">${ic(on ? 'pause' : 'play')}</button>`;
}
const shuffleBtn = ctx => `<button class="icon-btn" data-action="play-ctx" data-ctx="${ctx}" data-shuffle="1" aria-label="Reproducir en aleatorio">${ic('shuffle')}</button>`;

// ---------- navegación ----------
const viewEl = $('#view');
const nav = { tab: 'home', stack: [{ name: 'home', params: {} }] };
let renderId = 0;
async function render(dir = 'none') {
  const id = ++renderId;
  const e = nav.stack[nav.stack.length - 1];
  const root = document.createElement('div');
  root.className = 'page anim-' + dir;
  viewEl.replaceChildren(root);
  document.body.classList.remove('scrolled');
  window.scrollTo(0, 0);
  $$('.tab').forEach(b => b.classList.toggle('is-active', b.dataset.tab === nav.tab));
  const alive = () => id === renderId;
  try { await views[e.name](root, e.params, alive, e); }
  catch (err) { console.error(err); if (alive()) root.insertAdjacentHTML('beforeend', errorBox()); }
  if (alive()) {
    if (dir === 'back' && e.scroll) requestAnimationFrame(() => window.scrollTo(0, e.scroll));
    markPlaying();
  }
}
function go(name, params = {}) {
  nav.stack[nav.stack.length - 1].scroll = window.scrollY;
  nav.stack.push({ name, params });
  render('fwd');
}
function back() { if (nav.stack.length > 1) { nav.stack.pop(); render('back'); } }
function setTab(tab) {
  if (nav.tab === tab && nav.stack.length === 1) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (tab === 'search') $('#q')?.focus();
    return;
  }
  nav.tab = tab;
  nav.stack = [{ name: tab, params: {} }];
  render('none');
}
window.addEventListener('scroll', () => document.body.classList.toggle('scrolled', window.scrollY > 180), { passive: true });

// ---------- vistas ----------
const views = {
  async home(root, params, alive) {
    const h = new Date().getHours();
    const hello = h < 6 ? 'Buenas noches' : h < 13 ? 'Buenos días' : h < 21 ? 'Buenas tardes' : 'Buenas noches';
    const recent = state.recent.slice(0, 6);
    const recentCtx = reg(recent, 'Escuchado recientemente', 'recent');
    const quick = [
      `<button class="quick-item" data-action="open-collection" data-kind="favs">${coverHTML(null, 'likes', { src: '' }).replace(ic('note', 'ph-ic'), ic('heart-fill', 'ph-ic'))}<span>Me gusta</span></button>`,
      ...state.playlists.slice(0, 3).map(p => `<button class="quick-item" data-action="open-playlist" data-id="${p.id}">${mosaicHTML(p.tracks)}<span>${esc(p.name)}</span></button>`),
      ...state.albums.slice(0, 2).map(a => `<button class="quick-item" data-action="open-album" data-id="${esc(a.id)}">${coverHTML({ title: a.title }, '', { src: a.cover })}<span>${esc(a.title)}</span></button>`),
    ].slice(0, 6);
    const featured = GENRES[(new Date().getDate()) % GENRES.length];
    root.innerHTML = `
      <header class="hello">
        <div class="hello-text"><h1>${hello}</h1><p>Música libre y radio de todo el mundo, sin pagar nada.</p></div>
        <button class="icon-btn" data-action="settings" aria-label="Ajustes">${ic('tune')}</button>
      </header>
      ${navigator.onLine ? '' : `<div class="offline-bar">${ic('offline')}Sin conexión. Puedes escuchar tus canciones guardadas en el móvil.</div>`}
      ${quick.length > 1 ? `<div class="quick">${quick.join('')}</div>` : ''}
      ${recent.length ? `<section class="section"><div class="section-h"><h2>Escuchado hace poco</h2><button data-action="open-collection" data-kind="recent">Ver todo</button></div>
        <div class="rail">${recent.map((t, i) => t.source === 'radio' ? radioCard(t, recentCtx, i) : `<article class="card" data-tid="${esc(t.id)}">${coverHTML(t)}<button class="card-open" data-action="play" data-ctx="${recentCtx}" data-i="${i}" aria-label="Reproducir ${esc(t.title)}"></button><span class="card-title">${esc(t.title)}</span><span class="card-sub">${esc(t.artist)}</span></article>`).join('')}</div></section>` : ''}
      <section class="section" id="h-feat"><div class="section-h"><h2>Hoy: ${esc(featured.name)}</h2><button data-action="open-genre" data-id="${featured.id}">Ver todo</button></div>${skCards(5)}</section>
      <section class="section"><div class="section-h"><h2>Explora por estilo</h2></div><div class="genres">${GENRES.map(genreTile).join('')}</div></section>
      <section class="section" id="h-radio"><div class="section-h"><h2>Radio en directo</h2><button data-action="tab" data-tab="radio">Ver todo</button></div>${skCards(5)}</section>
      <section class="section" id="h-new"><div class="section-h"><h2>Recién llegado a netlabels</h2></div>${skCards(5)}</section>`;
    const fill = async (sel, fn) => {
      try { const html = await fn(); if (alive()) $(sel, root).lastElementChild.outerHTML = html; }
      catch (e) { if (alive()) $(sel, root).lastElementChild.outerHTML = `<p class="note">No se ha podido cargar. ${navigator.onLine ? 'Inténtalo más tarde.' : 'Estás sin conexión.'}</p>`; }
    };
    await Promise.all([
      fill('#h-feat', async () => `<div class="rail">${(await genreAlbums(featured, 12)).map(albumCard).join('')}</div>`),
      fill('#h-radio', async () => { const r = await RB.search({ limit: '30' }); const c = reg(r, 'Radio en directo'); return `<div class="rail">${r.slice(0, 14).map((t, i) => radioCard(t, c, i)).join('')}</div>`; }),
      fill('#h-new', async () => `<div class="rail">${(await IA.search('collection:netlabels AND mediatype:(audio)', { rows: 12, sort: 'publicdate desc' })).map(albumCard).join('')}</div>`),
    ]);
  },

  async search(root, params, alive, entry) {
    root.innerHTML = `
      <header class="ph"><h1>Buscar</h1></header>
      <label class="searchbox">${ic('search')}<input id="q" type="search" placeholder="Artistas, álbumes, estilos, radios…" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(params.q || '')}">
        <button class="icon-btn" data-action="clear-search" aria-label="Borrar" ${params.q ? '' : 'hidden'}>${ic('close')}</button></label>
      <div id="results"></div>`;
    const input = $('#q', root), results = $('#results', root);
    let t;
    const run = async (q, save) => {
      params.q = q;
      $('[data-action="clear-search"]', root).hidden = !q;
      if (!q.trim()) { results.innerHTML = searchIdle(); return; }
      if (save) addSearch(q.trim());
      results.innerHTML = `<div class="section">${skRows(6)}</div>`;
      const mine = ++searchSeq;
      const [albums, radios] = await Promise.allSettled([IA.find(q, { rows: 30 }), RB.search({ name: q, limit: '30' })]);
      if (mine !== searchSeq || !alive()) return;
      results.innerHTML = searchResults(q, albums, radios);
      markPlaying();
    };
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => run(input.value), 500); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(t); input.blur(); run(input.value, true); } });
    root.addEventListener('click', e => {
      const chip = e.target.closest('[data-q]');
      if (chip) { input.value = chip.dataset.q; run(chip.dataset.q, true); }
      if (e.target.closest('[data-action="clear-search"]')) { input.value = ''; run(''); input.focus(); }
      if (e.target.closest('[data-action="open-album"],[data-action="play"]') && input.value.trim()) addSearch(input.value.trim());
    });
    await run(params.q || '');
  },

  async radio(root, params, alive) {
    const f = RADIO_FILTERS.find(x => x.id === params.f) || RADIO_FILTERS[0];
    const favR = state.favs.filter(t => t.source === 'radio');
    const favCtx = reg(favR, 'Tus emisoras');
    root.innerHTML = `
      <header class="ph"><h1>Radio</h1></header>
      <p class="ph-sub">Miles de emisoras en directo, gratis y legales.</p>
      ${favR.length ? `<section class="section"><div class="section-h"><h2>Tus emisoras</h2></div><div class="rail">${favR.map((t, i) => radioCard(t, favCtx, i)).join('')}</div></section>` : ''}
      <section class="section">
        <div class="chips">${RADIO_FILTERS.map(x => `<button class="chip ${x.id === f.id ? 'is-on' : ''}" data-action="radio-filter" data-f="${x.id}">${esc(x.name)}</button>`).join('')}</div>
        <div id="r-list">${skRows(8)}</div>
      </section>`;
    try {
      const r = await RB.search(f.p);
      if (!alive()) return;
      const c = reg(r, 'Radio · ' + f.name);
      $('#r-list', root).innerHTML = r.length ? trackList(r, c) : emptyBox('radio', 'Sin emisoras', 'Prueba con otro filtro.');
    } catch { if (alive()) $('#r-list', root).innerHTML = errorBox(); }
  },

  async library(root, params) {
    const f = params.f || 'all';
    const songs = state.favs.filter(t => t.source !== 'radio');
    const radios = state.favs.filter(t => t.source === 'radio');
    const items = [];
    if (f === 'all' || f === 'lists') {
      items.push(`<button class="lrow" data-action="open-collection" data-kind="favs"><span class="cover likes">${ic('heart-fill', 'ph-ic')}</span><span class="lrow-text"><span class="lrow-title">Me gusta</span><span class="lrow-sub">Lista · ${plural(songs.length, 'canción', 'canciones')}</span></span></button>`);
      items.push(`<button class="lrow" data-action="open-collection" data-kind="local"><span class="cover device">${ic('phone', 'ph-ic')}</span><span class="lrow-text"><span class="lrow-title">En este móvil</span><span class="lrow-sub">Importadas y descargadas · ${plural(state.files.length, 'canción', 'canciones')}</span></span></button>`);
      state.playlists.forEach(p => items.push(`<button class="lrow" data-action="open-playlist" data-id="${p.id}">${mosaicHTML(p.tracks)}<span class="lrow-text"><span class="lrow-title">${esc(p.name)}</span><span class="lrow-sub">Lista · ${plural(p.tracks.length, 'canción', 'canciones')}</span></span></button>`));
    }
    if (f === 'all' || f === 'albums') state.albums.forEach(a => items.push(`<button class="lrow" data-action="open-album" data-id="${esc(a.id)}">${coverHTML({ title: a.title }, '', { src: a.cover })}<span class="lrow-text"><span class="lrow-title">${esc(a.title)}</span><span class="lrow-sub">Álbum · ${esc(a.artist)}</span></span></button>`));
    let radioCtx = '';
    if (f === 'all' || f === 'radios') { radioCtx = reg(radios, 'Tus emisoras'); radios.forEach((t, i) => items.push(`<button class="lrow" data-action="play" data-ctx="${radioCtx}" data-i="${i}" data-tid="${esc(t.id)}">${coverHTML(t, 'round')}<span class="lrow-text"><span class="lrow-title">${esc(t.title)}</span><span class="lrow-sub">Radio · ${esc(t.artist)}</span></span></button>`)); }
    if (f === 'all' || f === 'lists') items.push(`<button class="lrow" data-action="create-playlist"><span class="add-ic">${ic('plus')}</span><span class="lrow-text"><span class="lrow-title">Crear lista</span><span class="lrow-sub">Junta tus canciones favoritas</span></span></button>`);
    const chips = [['all', 'Todo'], ['lists', 'Listas'], ['albums', 'Álbumes'], ['radios', 'Radios']];
    root.innerHTML = `
      <header class="ph"><h1>Biblioteca</h1><div class="ph-actions">
        <button class="icon-btn" data-action="import" aria-label="Importar canciones">${ic('upload')}</button>
        <button class="icon-btn" data-action="create-playlist" aria-label="Crear lista">${ic('plus')}</button></div></header>
      <div class="chips">${chips.map(([k, n]) => `<button class="chip ${k === f ? 'is-on' : ''}" data-action="lib-filter" data-f="${k}">${n}</button>`).join('')}</div>
      <section class="section">${items.length ? items.join('') : emptyBox(f === 'albums' ? 'album' : 'radio', f === 'albums' ? 'Aún no has guardado álbumes' : 'Aún no tienes emisoras', f === 'albums' ? 'Abre un álbum y pulsa el corazón para guardarlo aquí.' : 'Pulsa ⋯ en una emisora y elige «Me gusta».')}</section>`;
  },

  async album(root, { id }, alive) {
    root.innerHTML = topbar('') + `<div style="height:60px"></div>${skRows(8)}`;
    const a = await IA.album(id);
    if (!alive()) return;
    const ctx = reg(a.tracks, a.title, 'album:' + id);
    const saved = state.albums.some(x => x.id === id);
    root.innerHTML = topbar(a.title) + `
      <section class="hero" style="--tint:${hashHue(a.title)} 60% 50%">
        ${coverHTML({ title: a.title }, '', { src: a.cover })}
        <div class="hero-text">
          <span class="eyebrow">Álbum</span>
          <h1>${esc(a.title)}</h1>
          <div class="hero-sub"><button class="link" data-action="search-for" data-q="${esc(a.artist)}">${esc(a.artist)}</button>${a.year ? `<span>${esc(a.year)}</span>` : ''}<span>${plural(a.tracks.length, 'canción', 'canciones')}${fmtTotal(a.tracks) ? ', ' + fmtTotal(a.tracks) : ''}</span></div>
          <div class="hero-actions">
            <button class="icon-btn ${saved ? 'on' : ''}" data-action="save-album" data-id="${esc(id)}" aria-label="Guardar álbum">${ic(saved ? 'heart-fill' : 'heart')}</button>
            <button class="icon-btn" data-action="album-more" data-ctx="${ctx}" aria-label="Más opciones">${ic('more')}</button>
            <span class="spacer"></span>${shuffleBtn(ctx)}${playBtn(ctx, 'album:' + id)}
          </div>
        </div>
      </section>
      ${a.tracks.length ? trackList(a.tracks, ctx, { numbered: true }) : emptyBox('note', 'Sin canciones reproducibles', 'Este álbum no tiene archivos de audio compatibles.')}
      <details class="about"><summary>Sobre este álbum</summary>
        ${a.description ? `<p>${esc(a.description)}</p>` : '<p>Publicado en Internet Archive.</p>'}
        <div class="links">${a.license ? `<a href="${esc(a.license)}" target="_blank" rel="noopener">Ver licencia</a>` : ''}<a href="https://archive.org/details/${encodeURIComponent(id)}" target="_blank" rel="noopener">Ver en Internet Archive</a></div>
      </details>`;
    tintFrom(a.cover, a.title).then(t => { if (alive()) $('.hero', root)?.style.setProperty('--tint', t); });
  },

  async genre(root, { id }, alive) {
    const g = GENRES.find(x => x.id === id) || GENRES[0];
    root.innerHTML = topbar(g.name) + `
      <section class="hero" style="--tint:${g.h} 70% 50%"><div class="hero-text"><span class="eyebrow">Estilo</span><h1>${esc(g.name)}</h1><div class="hero-sub"><span>Álbumes con licencia libre, ordenados por popularidad</span></div></div></section>
      <div id="g-list">${skGrid(8)}</div>`;
    const res = await genreAlbums(g, 40);
    if (!alive()) return;
    $('#g-list', root).innerHTML = res.length ? `<div class="grid-cards">${res.map(albumCard).join('')}</div>` : emptyBox('album', 'Nada por aquí', 'Prueba con otro estilo.');
  },

  async playlist(root, { id }) {
    const p = state.playlists.find(x => x.id === id);
    if (!p) { root.innerHTML = topbar('') + emptyBox('note', 'Lista eliminada', 'Esta lista ya no existe.'); return; }
    const ctx = reg(p.tracks, p.name, 'pl:' + id, { playlist: id });
    root.innerHTML = topbar(p.name) + `
      <section class="hero" style="--tint:${hashHue(p.name)} 60% 50%">
        ${mosaicHTML(p.tracks)}
        <div class="hero-text"><span class="eyebrow">Lista</span><h1>${esc(p.name)}</h1>
          <div class="hero-sub"><span>${plural(p.tracks.length, 'canción', 'canciones')}${fmtTotal(p.tracks) ? ', ' + fmtTotal(p.tracks) : ''}</span></div>
          <div class="hero-actions"><button class="icon-btn" data-action="playlist-more" data-id="${id}" aria-label="Opciones de la lista">${ic('more')}</button><span class="spacer"></span>${p.tracks.length ? shuffleBtn(ctx) + playBtn(ctx, 'pl:' + id) : ''}</div>
        </div>
      </section>
      ${p.tracks.length ? trackList(p.tracks, ctx) : emptyBox('listadd', 'Tu lista está vacía', 'Busca canciones y pulsa ⋯ › «Añadir a una lista».', `<button class="btn accent" data-action="tab" data-tab="search">${ic('search')}Buscar música</button>`)}`;
  },

  async collection(root, { kind }) {
    const conf = {
      favs: { name: 'Me gusta', cls: 'likes', icon: 'heart-fill', tracks: state.favs.filter(t => t.source !== 'radio'), empty: ['heart', 'Aún no tienes favoritas', 'Pulsa el corazón en cualquier canción para guardarla aquí.'] },
      local: { name: 'En este móvil', cls: 'device', icon: 'phone', tracks: state.files.map(localTrack), empty: ['upload', 'Añade tu propia música', 'Importa canciones desde la app Archivos o guarda canciones de Onda para escucharlas sin conexión.'] },
      recent: { name: 'Escuchado recientemente', cls: 'recent', icon: 'clock', tracks: state.recent, empty: ['clock', 'Nada todavía', 'Lo que escuches aparecerá aquí.'] },
    }[kind];
    const ctx = reg(conf.tracks, conf.name, 'col:' + kind, { kind });
    root.innerHTML = topbar(conf.name) + `
      <section class="hero" style="--tint:${kind === 'favs' ? '262 70% 55%' : kind === 'local' ? '160 60% 40%' : '20 70% 50%'}">
        <span class="cover ${conf.cls}">${ic(conf.icon, 'ph-ic')}</span>
        <div class="hero-text"><span class="eyebrow">Colección</span><h1>${conf.name}</h1>
          <div class="hero-sub"><span>${plural(conf.tracks.length, 'elemento', 'elementos')}${fmtTotal(conf.tracks) ? ', ' + fmtTotal(conf.tracks) : ''}</span></div>
          <div class="hero-actions">${kind === 'local' ? `<button class="btn ghost" data-action="import">${ic('upload')}Importar</button>` : ''}${kind === 'recent' && conf.tracks.length ? `<button class="btn ghost" data-action="clear-recent">Borrar historial</button>` : ''}<span class="spacer"></span>${conf.tracks.length ? shuffleBtn(ctx) + playBtn(ctx, 'col:' + kind) : ''}</div>
        </div>
      </section>
      ${conf.tracks.length ? trackList(conf.tracks, ctx) : emptyBox(...conf.empty, kind === 'local' ? `<button class="btn accent" data-action="import">${ic('upload')}Importar canciones</button>` : '')}
      ${kind === 'local' ? '<p class="note">Las canciones importadas se guardan solo en este móvil y funcionan sin internet.</p>' : ''}`;
  },
};
let searchSeq = 0;
function genreTile(g) { return `<button class="genre" style="--h:${g.h}" data-action="open-genre" data-id="${g.id}"><span>${esc(g.name)}</span></button>`; }
function searchIdle() {
  return `${state.searches.length ? `<section class="section"><div class="section-h"><h2>Búsquedas recientes</h2><button data-action="clear-searches">Borrar</button></div><div class="chips">${state.searches.map(s => `<button class="chip" data-q="${esc(s)}">${ic('clock')}${esc(s)}</button>`).join('')}</div></section>` : ''}
    <section class="section"><div class="section-h"><h2>Ideas para buscar</h2></div><div class="chips">${['piano', 'synthwave', 'bossa nova', 'guitarra', 'Duke Ellington', 'chiptune', 'flamenco', 'reggae'].map(s => `<button class="chip" data-q="${s}">${s}</button>`).join('')}</div></section>
    <section class="section"><div class="section-h"><h2>Todos los estilos</h2></div><div class="genres">${GENRES.map(genreTile).join('')}</div></section>`;
}
function searchResults(q, albums, radios) {
  const al = albums.status === 'fulfilled' ? albums.value : [];
  const ra = radios.status === 'fulfilled' ? radios.value : [];
  if (!al.length && !ra.length) {
    if (albums.status === 'rejected' && radios.status === 'rejected') return errorBox();
    return emptyBox('search', `Sin resultados para «${q}»`, 'Revisa la ortografía o prueba con un estilo, como «jazz» o «ambient».');
  }
  const rc = reg(ra, 'Búsqueda: ' + q);
  const best = al[0];
  return `
    ${best ? `<section class="section"><div class="section-h"><h2>Mejor resultado</h2></div>
      <div class="best">${coverHTML({ title: best.title }, '', { src: best.cover })}<div class="best-text"><span class="eyebrow">Álbum</span><h3>${esc(best.title)}</h3><p>${esc(best.artist)}</p></div>
      <button class="card-open" data-action="open-album" data-id="${esc(best.id)}" aria-label="Abrir ${esc(best.title)}"></button>
      <button class="big-play" style="position:relative;z-index:3" data-action="play-album" data-id="${esc(best.id)}" aria-label="Reproducir">${ic('play')}</button></div></section>` : ''}
    ${al.length > 1 ? `<section class="section"><div class="section-h"><h2>Álbumes</h2></div><div class="grid-cards">${al.slice(1, 19).map(albumCard).join('')}</div></section>` : ''}
    ${ra.length ? `<section class="section"><div class="section-h"><h2>Radios</h2></div>${trackList(ra.slice(0, 12), rc)}</section>` : ''}`;
}
function addSearch(q) {
  state.searches = [q, ...state.searches.filter(s => s.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  persist('searches');
}

// ---------- reproductor ----------
const audio = $('#audio');
const P = { queue: [], order: [], pos: 0, shuffle: false, repeat: 'off', current: null, from: '', ref: '', errors: 0, sleepAt: 0, sleepEnd: false };
Object.assign(P, store.get('mode', {}));

function buildOrder(start) {
  const n = P.queue.length;
  const o = [...Array(n).keys()];
  if (P.shuffle) { o.splice(start, 1); shuffleArr(o); o.unshift(start); P.pos = 0; }
  else P.pos = start;
  P.order = o;
}
function playList(tracks, i = 0, { shuffle, from = '', ref = '' } = {}) {
  if (!tracks.length) return;
  P.queue = tracks.map(slim);
  if (shuffle !== undefined) P.shuffle = shuffle;
  if (shuffle) i = Math.floor(Math.random() * tracks.length);
  P.from = from; P.ref = ref;
  buildOrder(i);
  loadCurrent(true);
}
function loadCurrent(autoplay, startAt = 0) {
  const t = P.queue[P.order[P.pos]];
  if (!t) return;
  P.current = t;
  audio.src = srcOf(t);
  if (startAt) audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = startAt; } catch { } }, { once: true });
  if (autoplay) {
    setLoading(true);
    const p = audio.play();
    if (p) p.catch(err => { setLoading(false); if (err.name === 'NotAllowedError') updatePlayUI(); });
    addRecent(t);
    if (t.source === 'radio') RB.click(t);
  }
  updateNowPlaying();
  saveQueue();
}
function togglePlay() {
  if (!P.current) { toast('Elige algo para escuchar'); return; }
  if (audio.paused) {
    if (!audio.src) { loadCurrent(true); return; }
    if (P.current.live) { audio.src = srcOf(P.current); } // la radio vuelve al directo
    setLoading(true);
    audio.play().catch(() => setLoading(false));
  } else audio.pause();
}
function next(auto = false) {
  if (!P.queue.length) return;
  if (P.pos < P.order.length - 1) P.pos++;
  else if (P.repeat === 'all' || !auto) {
    if (P.repeat !== 'all' && !auto) { P.pos = 0; } else P.pos = 0;
  } else { audio.pause(); audio.currentTime = 0; updatePlayUI(); return; }
  loadCurrent(true);
}
function prev() {
  if (!P.queue.length) return;
  if (audio.currentTime > 3 && !P.current?.live) { audio.currentTime = 0; return; }
  if (P.pos > 0) P.pos--; else if (P.repeat === 'all') P.pos = P.order.length - 1; else { audio.currentTime = 0; return; }
  loadCurrent(true);
}
function addNext(t) {
  if (!P.current) { playList([t], 0, { from: 'Cola' }); return; }
  P.queue.push(slim(t)); P.order.splice(P.pos + 1, 0, P.queue.length - 1); saveQueue();
}
function addToQueue(t) {
  if (!P.current) { playList([t], 0, { from: 'Cola' }); return; }
  P.queue.push(slim(t)); P.order.push(P.queue.length - 1); saveQueue();
}
function toggleShuffle() {
  P.shuffle = !P.shuffle;
  const cur = P.order[P.pos];
  if (P.queue.length) buildOrder(cur ?? 0);
  saveMode(); updateModeUI();
  toast(P.shuffle ? 'Aleatorio activado' : 'Aleatorio desactivado');
}
function cycleRepeat() {
  P.repeat = { off: 'all', all: 'one', one: 'off' }[P.repeat];
  saveMode(); updateModeUI();
  toast({ off: 'Repetir desactivado', all: 'Repetir toda la cola', one: 'Repetir esta canción' }[P.repeat]);
}
const saveMode = () => store.set('mode', { shuffle: P.shuffle, repeat: P.repeat });
let lastSave = 0;
function saveQueue(force) {
  if (!force && Date.now() - lastSave < 4000) return;
  lastSave = Date.now();
  store.set('queue', { queue: P.queue.slice(0, 300), order: P.order.filter(i => i < 300), pos: P.pos, time: audio.currentTime || 0, from: P.from, ref: P.ref });
}
function restoreQueue() {
  const q = store.get('queue', null);
  if (!q || !q.queue?.length) return;
  P.queue = q.queue; P.order = q.order?.length ? q.order : q.queue.map((_, i) => i);
  P.pos = Math.min(q.pos || 0, P.order.length - 1); P.from = q.from || ''; P.ref = q.ref || '';
  const t = P.queue[P.order[P.pos]];
  if (!t) return;
  P.current = t;
  if (t.localId && !state.localURL.has(t.localId)) return; // archivo borrado
  audio.preload = 'metadata';
  audio.src = srcOf(t);
  if (!t.live && q.time > 2) audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = q.time; } catch { } }, { once: true });
  updateNowPlaying();
}
function addRecent(t) {
  state.recent = [slim(t), ...state.recent.filter(x => x.id !== t.id)].slice(0, 50);
  persist('recent');
}

// favoritos
const isFav = id => state.favs.some(t => t.id === id);
function toggleFav(t) {
  if (!t) return;
  if (isFav(t.id)) { state.favs = state.favs.filter(x => x.id !== t.id); toast('Quitado de Me gusta'); }
  else { state.favs.unshift(slim(t)); toast(t.source === 'radio' ? 'Emisora guardada en tus favoritas' : 'Añadido a Me gusta'); }
  persist('favs');
  updateFavUI();
}

// UI del reproductor
const mini = $('#mini'), player = $('#player'), seek = $('#pl-seek');
function setLoading(on) { $('#pl-play').classList.toggle('loading', on); }
function updateNowPlaying() {
  const t = P.current;
  mini.hidden = !t;
  if (!t) return;
  $('#mini-cover').innerHTML = coverHTML(t, t.source === 'radio' ? 'round' : '');
  $('#mini-title').textContent = t.title;
  $('#mini-artist').textContent = t.artist || '';
  $('#pl-art').innerHTML = coverHTML(t);
  $('#pl-title').textContent = t.title;
  $('#pl-artist').textContent = [t.artist, t.album && t.album !== t.title ? t.album : ''].filter(Boolean).join(' · ');
  $('#pl-from').textContent = P.from || (t.source === 'radio' ? 'Radio' : 'Onda');
  $('#seek').classList.toggle('live', !!t.live);
  $('#pl-dur').textContent = t.live ? 'EN DIRECTO' : fmtTime(t.duration);
  $('#pl-cur').textContent = '0:00';
  seek.value = 0; seek.style.setProperty('--p', '0%');
  $('#mini-bar').style.width = t.live ? '100%' : '0%';
  updateFavUI(); updateModeUI(); updatePlayUI(); markPlaying(); updateMediaSession();
  tintFrom(coverOf(t), t.album || t.title).then(c => { if (P.current === t) { player.style.setProperty('--tint', c); mini.style.setProperty('--tint', c); } });
}
function updatePlayUI() {
  const playing = !audio.paused;
  document.body.classList.toggle('is-playing', playing);
  player.classList.toggle('playing', playing);
  $('#pl-play use').setAttribute('href', playing ? '#i-pause' : '#i-play');
  $('#mini-play use').setAttribute('href', playing ? '#i-pause' : '#i-play');
  $('#pl-play').setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
  $$('.big-play[data-ref]').forEach(b => b.querySelector('use').setAttribute('href', playing && b.dataset.ref === P.ref ? '#i-pause' : '#i-play'));
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}
function updateFavUI() {
  const on = P.current && isFav(P.current.id);
  for (const b of [$('#pl-fav'), $('#mini-fav')]) {
    b.querySelector('use').setAttribute('href', on ? '#i-heart-fill' : '#i-heart');
    b.classList.toggle('fav-on', !!on);
  }
}
function updateModeUI() {
  $('#pl-shuffle').classList.toggle('on', P.shuffle);
  $('#pl-repeat').classList.toggle('on', P.repeat !== 'off');
  $('#pl-repeat use').setAttribute('href', P.repeat === 'one' ? '#i-repeat1' : '#i-repeat');
}
function markPlaying() {
  const id = P.current?.id;
  $$('[data-tid]').forEach(el => el.classList.toggle('is-current', el.dataset.tid === id));
  updatePlayUI();
}
let seeking = false;
function updateProgress() {
  const t = P.current;
  if (!t || t.live) return;
  const d = isFinite(audio.duration) ? audio.duration : t.duration || 0;
  const c = audio.currentTime || 0;
  const pct = d ? Math.min(100, c / d * 100) : 0;
  $('#mini-bar').style.width = pct + '%';
  if (!seeking) {
    seek.value = Math.round(pct * 10);
    seek.style.setProperty('--p', pct + '%');
    $('#pl-cur').textContent = fmtTime(c);
  }
  $('#pl-dur').textContent = fmtTime(d);
}
seek.addEventListener('input', () => {
  seeking = true;
  const d = isFinite(audio.duration) ? audio.duration : P.current?.duration || 0;
  seek.style.setProperty('--p', seek.value / 10 + '%');
  $('#pl-cur').textContent = fmtTime(d * seek.value / 1000);
});
seek.addEventListener('change', () => {
  const d = isFinite(audio.duration) ? audio.duration : 0;
  if (d) audio.currentTime = d * seek.value / 1000;
  seeking = false;
});
const vol = $('#pl-vol');
vol.addEventListener('input', () => { audio.volume = vol.value / 100; vol.style.setProperty('--p', vol.value + '%'); });
vol.style.setProperty('--p', '100%');

audio.addEventListener('playing', () => { setLoading(false); P.errors = 0; updatePlayUI(); });
audio.addEventListener('pause', () => { updatePlayUI(); saveQueue(true); });
audio.addEventListener('play', updatePlayUI);
audio.addEventListener('waiting', () => setLoading(true));
audio.addEventListener('canplay', () => setLoading(false));
audio.addEventListener('timeupdate', () => {
  updateProgress(); saveQueue();
  if (P.sleepAt && Date.now() >= P.sleepAt) { P.sleepAt = 0; audio.pause(); updateSleepUI(); toast('Temporizador: música pausada'); }
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && isFinite(audio.duration) && audio.duration > 0 && !P.current?.live) {
    if (Date.now() - (updateProgress.ms || 0) > 4000) {
      updateProgress.ms = Date.now();
      try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate || 1 }); } catch { }
    }
  }
});
audio.addEventListener('loadedmetadata', () => {
  const t = P.current;
  if (t && !t.live && isFinite(audio.duration) && audio.duration > 0) t.duration = audio.duration;
  updateProgress();
});
audio.addEventListener('ended', () => {
  if (P.sleepEnd) { P.sleepEnd = false; updateSleepUI(); toast('Temporizador: música pausada'); updatePlayUI(); return; }
  if (P.repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  next(true);
});
audio.addEventListener('error', () => {
  if (!audio.src || !P.current) return;
  setLoading(false);
  P.errors++;
  if (!navigator.onLine && !(P.current.localId || state.dlMap.has(P.current.id))) { toast('Sin conexión. Esta canción necesita internet.'); updatePlayUI(); return; }
  if (P.errors >= 3 || P.queue.length < 2) { toast('No se ha podido reproducir. Prueba otra canción.'); updatePlayUI(); return; }
  toast(P.current.live ? 'Esta emisora no responde. Pasando a la siguiente.' : 'No se ha podido reproducir. Pasando a la siguiente.');
  setTimeout(() => next(true), 900);
});

// Pantalla de bloqueo y centro de control
function updateMediaSession() {
  if (!('mediaSession' in navigator) || !P.current) return;
  const t = P.current, art = coverOf(t);
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist || '', album: t.album || (t.live ? 'Radio en directo' : 'Onda'),
      artwork: art ? [{ src: art, sizes: '512x512' }] : [{ src: new URL('icons/icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }],
    });
  } catch { }
}
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch { } };
  set('play', () => { if (P.current?.live) audio.src = srcOf(P.current); audio.play(); });
  set('pause', () => audio.pause());
  set('stop', () => audio.pause());
  set('previoustrack', prev);
  set('nexttrack', () => next(false));
  set('seekto', d => { if (!P.current?.live && d.seekTime != null) audio.currentTime = d.seekTime; });
}

function openPlayer() {
  if (!P.current) return;
  player.classList.add('open'); player.setAttribute('aria-hidden', 'false');
  document.body.classList.add('lock');
}
function closePlayer() {
  player.classList.remove('open'); player.setAttribute('aria-hidden', 'true');
  player.style.transform = '';
  document.body.classList.remove('lock');
}
// deslizar hacia abajo para cerrar
(() => {
  let y0 = null, dy = 0;
  const inner = $('#player-inner');
  inner.addEventListener('touchstart', e => {
    if (e.target.closest('input,.controls,.player-bottom')) return;
    y0 = e.touches[0].clientY; dy = 0;
  }, { passive: true });
  inner.addEventListener('touchmove', e => {
    if (y0 == null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    player.classList.add('dragging');
    player.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  inner.addEventListener('touchend', () => {
    if (y0 == null) return;
    player.classList.remove('dragging');
    if (dy > 110) closePlayer(); else player.style.transform = '';
    y0 = null;
  });
})();

// temporizador
function updateSleepUI() {
  const on = P.sleepAt || P.sleepEnd;
  const b = $('#pl-sleep');
  b.classList.toggle('on', !!on);
  b.querySelector('span').textContent = P.sleepEnd ? 'Al acabar' : P.sleepAt ? fmtTime((P.sleepAt - Date.now()) / 1000) : 'Temporizador';
}
setInterval(() => { if (P.sleepAt) updateSleepUI(); }, 1000);

// color dominante de la portada
const tintCache = new Map();
function tintFrom(url, seed) {
  const fallback = `${hashHue(seed)} 55% 50%`;
  if (!url) return Promise.resolve(fallback);
  if (tintCache.has(url)) return Promise.resolve(tintCache.get(url));
  return new Promise(res => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const done = v => { tintCache.set(url, v); res(v); };
    const tm = setTimeout(() => done(fallback), 5000);
    img.onload = () => {
      clearTimeout(tm);
      try {
        const c = document.createElement('canvas'); c.width = c.height = 24;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(img, 0, 0, 24, 24);
        const d = x.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
          const w = 1 + (mx - mn) / 32;
          r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; n += w;
        }
        done(rgbToHsl(r / n, g / n, b / n));
      } catch { done(fallback); }
    };
    img.onerror = () => { clearTimeout(tm); done(fallback); };
    img.src = url;
  });
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0, s = 0; const l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return `${Math.round(h)} ${Math.round(Math.min(80, Math.max(30, s * 100)))}% ${Math.round(Math.min(58, Math.max(38, l * 100)))}%`;
}

// ---------- hojas (menús inferiores) ----------
function openSheet(html, { onOpen } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="sheet-backdrop"></div><div class="sheet" role="dialog" aria-modal="true"><div class="sheet-handle"></div>${html}</div>`;
  $('#sheets').appendChild(wrap);
  const close = () => new Promise(r => {
    if (wrap.classList.contains('closing')) return r();
    wrap.classList.add('closing');
    setTimeout(() => { wrap.remove(); r(); }, 240);
  });
  wrap.querySelector('.sheet-backdrop').addEventListener('click', close);
  wrap.close = close;
  onOpen && onOpen(wrap);
  return wrap;
}
function menu(items) {
  return `<div class="menu">${items.filter(Boolean).map((it, i) => `<button data-m="${i}" class="${it.danger ? 'danger' : ''}">${ic(it.icon)}<span>${esc(it.label)}</span>${it.sub ? `<span class="menu-sub">${esc(it.sub)}</span>` : ''}</button>`).join('')}</div>`;
}
function menuSheet(head, items) {
  items = items.filter(Boolean);
  const s = openSheet(head + menu(items));
  s.querySelector('.menu').addEventListener('click', async e => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    await s.close();
    items[+b.dataset.m].run();
  });
  return s;
}
function askText({ title, value = '', placeholder = '', ok = 'Guardar' }) {
  return new Promise(res => {
    let done = false;
    const s = openSheet(`<h3>${esc(title)}</h3><form id="ask"><input class="field" id="ask-in" maxlength="60" placeholder="${esc(placeholder)}" value="${esc(value)}" autocomplete="off"><div class="sheet-actions"><button type="button" class="btn ghost" id="ask-no">Cancelar</button><button class="btn accent">${esc(ok)}</button></div></form>`);
    const input = s.querySelector('#ask-in');
    setTimeout(() => input.focus(), 60);
    const finish = v => { if (done) return; done = true; s.close(); res(v); };
    s.querySelector('#ask').addEventListener('submit', e => { e.preventDefault(); finish(input.value.trim() || null); });
    s.querySelector('#ask-no').addEventListener('click', () => finish(null));
    s.querySelector('.sheet-backdrop').addEventListener('click', () => finish(null));
  });
}
function confirmSheet(title, text, ok = 'Eliminar') {
  return new Promise(res => {
    let done = false;
    const s = openSheet(`<h3>${esc(title)}</h3><p class="note">${esc(text)}</p><div class="sheet-actions"><button class="btn ghost" id="c-no">Cancelar</button><button class="btn accent" id="c-yes">${esc(ok)}</button></div>`);
    const finish = v => { if (done) return; done = true; s.close(); res(v); };
    s.querySelector('#c-yes').onclick = () => finish(true);
    s.querySelector('#c-no').onclick = () => finish(false);
    s.querySelector('.sheet-backdrop').addEventListener('click', () => finish(false));
  });
}
const sheetHead = t => `<div class="sheet-head">${coverHTML(t, t.source === 'radio' ? 'round' : '')}<div><strong>${esc(t.title)}</strong><span>${esc(t.artist || '')}</span></div></div>`;

function trackMenu(t, ctx = {}) {
  const fav = isFav(t.id);
  const dl = state.dlMap.get(t.id);
  menuSheet(sheetHead(t), [
    { icon: fav ? 'heart-fill' : 'heart', label: fav ? 'Quitar de Me gusta' : 'Me gusta', run: () => { toggleFav(t); refresh(); } },
    t.source !== 'radio' && { icon: 'listadd', label: 'Añadir a una lista', run: () => addToPlaylistSheet([t]) },
    { icon: 'queue', label: 'Reproducir a continuación', run: () => { addNext(t); toast('Sonará a continuación'); } },
    { icon: 'plus', label: 'Añadir a la cola', run: () => { addToQueue(t); toast('Añadido a la cola'); } },
    t.itemId && ctx.ref !== 'album:' + t.itemId && { icon: 'album', label: 'Ver álbum', run: () => { closePlayer(); go('album', { id: t.itemId }); } },
    t.source === 'ia' && !dl && { icon: 'download', label: 'Guardar sin conexión', run: () => download(t) },
    t.source === 'ia' && dl && { icon: 'trash', label: 'Quitar descarga', run: () => removeLocal(dl) },
    ctx.playlist && { icon: 'close', label: 'Quitar de esta lista', run: () => removeFromPlaylist(ctx.playlist, t.id) },
    t.source === 'local' && { icon: 'trash', label: 'Eliminar del móvil', danger: true, run: () => removeLocal(t.localId) },
  ]);
}
function addToPlaylistSheet(tracks) {
  const items = [
    { icon: 'plus', label: 'Nueva lista', run: async () => { const p = await createPlaylist(); if (p) addTracksTo(p, tracks); } },
    ...state.playlists.map(p => ({ icon: 'listadd', label: p.name, sub: plural(p.tracks.length, 'canción', 'canciones'), run: () => addTracksTo(p, tracks) })),
  ];
  menuSheet('<h3>Añadir a una lista</h3>', items);
}
function addTracksTo(p, tracks) {
  const ids = new Set(p.tracks.map(t => t.id));
  const add = tracks.filter(t => !ids.has(t.id)).map(slim);
  p.tracks.push(...add);
  persist('playlists');
  toast(add.length ? `Añadido a «${p.name}»` : `Ya estaba en «${p.name}»`);
  refresh();
}
async function createPlaylist() {
  const name = await askText({ title: 'Nueva lista', placeholder: 'Mi lista nº ' + (state.playlists.length + 1), ok: 'Crear' });
  const final = name || null;
  if (!final) return null;
  const p = { id: uid(), name: final, tracks: [], created: Date.now() };
  state.playlists.unshift(p);
  persist('playlists');
  refresh();
  return p;
}
function removeFromPlaylist(id, tid) {
  const p = state.playlists.find(x => x.id === id);
  if (!p) return;
  p.tracks = p.tracks.filter(t => t.id !== tid);
  persist('playlists'); toast('Quitada de la lista'); refresh();
}
function playlistMenu(id) {
  const p = state.playlists.find(x => x.id === id);
  if (!p) return;
  menuSheet(`<h3>${esc(p.name)}</h3>`, [
    { icon: 'edit', label: 'Cambiar nombre', run: async () => { const n = await askText({ title: 'Cambiar nombre', value: p.name }); if (n) { p.name = n; persist('playlists'); refresh(); } } },
    p.tracks.length && { icon: 'queue', label: 'Añadir a la cola', run: () => { p.tracks.forEach(addToQueue); toast('Lista añadida a la cola'); } },
    { icon: 'trash', label: 'Eliminar lista', danger: true, run: async () => { if (await confirmSheet('¿Eliminar la lista?', `«${p.name}» se borrará. Las canciones no se borran.`)) { state.playlists = state.playlists.filter(x => x.id !== id); persist('playlists'); toast('Lista eliminada'); back(); } } },
  ]);
}
function queueSheet() {
  const up = P.order.slice(P.pos + 1).map(i => P.queue[i]).filter(Boolean);
  const cur = P.current;
  const c = reg(up, P.from);
  const s = openSheet(`<h3>Ahora suena</h3>${cur ? `<ol class="tracks">${trackRow(cur, reg([cur], P.from), 0)}</ol>` : ''}
    <div class="section-h" style="margin-top:14px"><h3>A continuación</h3>${up.length ? '<button class="chip" id="q-clear">Vaciar</button>' : ''}</div>
    ${up.length ? `<ol class="tracks" id="q-list">${up.slice(0, 100).map((t, i) => trackRow(t, c, i).replace('data-action="play"', `data-action="q-jump" data-k="${i}"`).replace('data-action="more"', `data-action="q-remove" data-k="${i}"`).replace('#i-more', '#i-close')).join('')}</ol>` : '<p class="note">No hay más canciones en la cola.</p>'}`);
  s.addEventListener('click', e => {
    const j = e.target.closest('[data-action="q-jump"]'), r = e.target.closest('[data-action="q-remove"]');
    if (j) { e.stopPropagation(); P.pos += +j.dataset.k + 1; loadCurrent(true); s.close(); }
    if (r) { e.stopPropagation(); P.order.splice(P.pos + 1 + +r.dataset.k, 1); saveQueue(true); s.close().then(queueSheet); }
    if (e.target.closest('#q-clear')) { P.order = P.order.slice(0, P.pos + 1); saveQueue(true); s.close(); toast('Cola vaciada'); }
  }, true);
  markPlaying();
}
function sleepSheet() {
  const set = (min, end) => {
    P.sleepAt = min ? Date.now() + min * 60000 : 0; P.sleepEnd = !!end; updateSleepUI();
    toast(min ? `La música se pausará en ${min} minutos` : end ? 'Se pausará al terminar la canción' : 'Temporizador desactivado');
  };
  menuSheet('<h3>Temporizador</h3>', [
    { icon: 'moon', label: '15 minutos', run: () => set(15) },
    { icon: 'moon', label: '30 minutos', run: () => set(30) },
    { icon: 'moon', label: '45 minutos', run: () => set(45) },
    { icon: 'moon', label: '1 hora', run: () => set(60) },
    !P.current?.live && { icon: 'note', label: 'Al terminar la canción', run: () => set(0, true) },
    (P.sleepAt || P.sleepEnd) && { icon: 'close', label: 'Desactivar', run: () => set(0) },
  ]);
}
function settingsSheet() {
  const s = openSheet(`<h3>Ajustes</h3>
    <div class="setting"><label>Apariencia</label><div class="seg" id="theme-seg">${[['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Oscuro']].map(([k, n]) => `<button data-t="${k}" class="${state.settings.theme === k ? 'is-on' : ''}">${n}</button>`).join('')}</div></div>
    <div class="setting"><label>De dónde sale la música</label>
      <p class="note">Los álbumes vienen de <a href="https://archive.org/details/netlabels" target="_blank" rel="noopener">Internet Archive</a> (sellos con licencias Creative Commons, conciertos con permiso de los artistas y grabaciones antiguas de dominio público). Las radios vienen de <a href="https://www.radio-browser.info" target="_blank" rel="noopener">Radio Browser</a>. Todo es gratuito y legal.</p></div>
    <div class="setting"><label>Tus datos</label><p class="note">Tus listas, favoritos y canciones se guardan solo en este móvil.</p>
      <div><button class="btn ghost" id="st-clear">Borrar historial y búsquedas</button></div></div>
    <p class="note">Onda 1.0</p>`);
  s.querySelector('#theme-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    state.settings.theme = b.dataset.t; persist('settings'); applyTheme();
    $$('#theme-seg button', s).forEach(x => x.classList.toggle('is-on', x === b));
  });
  s.querySelector('#st-clear').onclick = () => { state.recent = []; state.searches = []; persist('recent'); persist('searches'); toast('Historial borrado'); s.close(); refresh(); };
}
function applyTheme() {
  const t = state.settings.theme;
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $$('meta[name="theme-color"]').forEach(m => { m.setAttribute('content', dark ? '#0E0D14' : '#F6F5FA'); m.removeAttribute('media'); });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

// refresca la vista actual sin animación (tras cambios en la biblioteca)
function refresh() {
  const e = nav.stack[nav.stack.length - 1];
  if (['library', 'playlist', 'collection', 'home', 'album', 'radio'].includes(e.name)) {
    const y = window.scrollY;
    const id = ++renderId;
    const root = document.createElement('div'); root.className = 'page';
    Promise.resolve(views[e.name](root, e.params, () => id === renderId, e)).then(() => {
      if (id !== renderId) return;
      viewEl.replaceChildren(root); window.scrollTo(0, y); markPlaying();
    }).catch(() => { });
  }
  updateFavUI();
}

// ---------- archivos locales ----------
async function importFiles(files) {
  files = [...files].filter(f => f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|flac|ogg|opus)$/i.test(f.name));
  if (!files.length) { toast('No se han encontrado archivos de audio'); return; }
  toast(`Importando ${plural(files.length, 'canción', 'canciones')}…`, 60000);
  let ok = 0;
  for (const f of files) {
    try {
      const tags = await readTags(f);
      const base = f.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
      const parts = base.split(' - ');
      const rec = {
        id: uid(), kind: 'import', blob: f, added: Date.now(),
        title: tags.title || (parts.length > 1 ? parts.slice(1).join(' - ') : base).trim(),
        artist: tags.artist || (parts.length > 1 ? parts[0].trim() : ''),
        album: tags.album || '', coverBlob: tags.cover || null,
        duration: await getDuration(f),
      };
      await db.put(rec);
      state.files.unshift(rec); indexLocal(rec); ok++;
    } catch (e) { console.warn(e); }
  }
  toast(ok ? `${plural(ok, 'canción importada', 'canciones importadas')}` : 'No se han podido importar los archivos');
  refresh();
}
function getDuration(blob) {
  return new Promise(res => {
    const a = new Audio(); const u = URL.createObjectURL(blob);
    let done = false;
    const fin = v => { if (done) return; done = true; URL.revokeObjectURL(u); res(v); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => fin(isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => fin(0);
    setTimeout(() => fin(0), 5000);
    a.src = u;
  });
}
async function readTags(file) {
  const out = {};
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return out;
    const ver = head[3];
    if (ver < 3) return out;
    const ss = (b, i) => ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);
    const be = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
    const size = ss(head, 6);
    const buf = new Uint8Array(await file.slice(10, 10 + size).arrayBuffer());
    let p = 0;
    if (head[5] & 0x40) p = ver === 4 ? ss(buf, 0) : be(buf, 0) + 4;
    const dec = d => {
      const enc = d[0]; const b = d.subarray(1);
      const label = enc === 0 ? 'iso-8859-1' : enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : 'utf-8';
      return new TextDecoder(label).decode(b).replace(/\0+$/g, '').replace(/\0/g, ' / ').trim();
    };
    while (p + 10 <= buf.length) {
      const id = String.fromCharCode(buf[p], buf[p + 1], buf[p + 2], buf[p + 3]);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const fsz = ver === 4 ? ss(buf, p + 4) : be(buf, p + 4);
      if (fsz <= 0 || p + 10 + fsz > buf.length) break;
      const d = buf.subarray(p + 10, p + 10 + fsz);
      if (id === 'TIT2') out.title = dec(d);
      else if (id === 'TPE1') out.artist = dec(d);
      else if (id === 'TALB') out.album = dec(d);
      else if (id === 'APIC' && !out.cover) {
        const enc = d[0]; let i = 1;
        let mime = '';
        while (i < d.length && d[i] !== 0) mime += String.fromCharCode(d[i++]);
        i += 2; // fin mime + tipo de imagen
        if (enc === 1 || enc === 2) { while (i + 1 < d.length && !(d[i] === 0 && d[i + 1] === 0)) i += 2; i += 2; }
        else { while (i < d.length && d[i] !== 0) i++; i++; }
        if (i < d.length) out.cover = new Blob([d.slice(i)], { type: mime.includes('/') ? mime : 'image/jpeg' });
      }
      p += 10 + fsz;
    }
  } catch (e) { console.warn('tags', e); }
  return out;
}
async function download(t) {
  if (!navigator.onLine) { toast('Necesitas conexión para guardar canciones'); return; }
  toast('Guardando en el móvil…', 120000);
  try {
    const r = await fetch(t.src);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    let coverBlob = null;
    try { const c = await fetch(t.cover); if (c.ok) coverBlob = await c.blob(); } catch { }
    const rec = { id: uid(), kind: 'download', blob, coverBlob, added: Date.now(), title: t.title, artist: t.artist, album: t.album, duration: t.duration, track: slim(t) };
    await db.put(rec);
    state.files.unshift(rec); indexLocal(rec);
    toast('Guardada. Ya puedes escucharla sin conexión.');
    refresh();
  } catch (e) {
    console.warn(e);
    toast('No se ha podido guardar esta canción. Inténtalo más tarde.');
  }
}
async function removeLocal(localId) {
  const rec = state.files.find(r => r.id === localId);
  if (!rec) return;
  if (rec.kind === 'import' && !(await confirmSheet('¿Eliminar del móvil?', `«${rec.title}» se borrará de Onda.`))) return;
  await db.del(localId).catch(() => { });
  state.files = state.files.filter(r => r.id !== localId);
  if (rec.track) state.dlMap.delete(rec.track.id);
  const u = state.localURL.get(localId); if (u && audio.src !== u) URL.revokeObjectURL(u);
  state.localURL.delete(localId);
  if (rec.kind === 'import') {
    const tid = 'local:' + localId;
    state.favs = state.favs.filter(t => t.id !== tid); persist('favs');
    state.playlists.forEach(p => p.tracks = p.tracks.filter(t => t.id !== tid)); persist('playlists');
    state.recent = state.recent.filter(t => t.id !== tid); persist('recent');
  }
  toast(rec.kind === 'import' ? 'Canción eliminada' : 'Descarga eliminada');
  refresh();
}

// ---------- toast ----------
let toastT;
function toast(msg, ms = 2600, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { el.classList.remove('show'); action.run(); };
  el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- acciones ----------
async function playAlbum(id, shuffle = false) {
  toast('Cargando álbum…', 8000);
  try {
    const a = await IA.album(id);
    if (!a.tracks.length) { toast('Este álbum no tiene canciones reproducibles'); return; }
    $('#toast').classList.remove('show');
    playList(a.tracks, 0, { shuffle, from: a.title, ref: 'album:' + id });
  } catch { toast('No se ha podido cargar el álbum'); }
}
const actions = {
  'back': back,
  'tab': el => setTab(el.dataset.tab),
  'retry': () => render('none'),
  'play': el => {
    const c = ctxOf(el); if (!c) return;
    const t = c.tracks[+el.dataset.i];
    if (P.current && t && P.current.id === t.id) { togglePlay(); return; }
    playList(c.tracks, +el.dataset.i, { from: c.from, ref: c.ref });
  },
  'play-ctx': el => {
    const c = ctxOf(el); if (!c || !c.tracks.length) return;
    if (el.dataset.shuffle) { playList(c.tracks, 0, { shuffle: true, from: c.from, ref: c.ref }); return; }
    if (P.ref && P.ref === c.ref && P.current) { togglePlay(); return; }
    playList(c.tracks, 0, { shuffle: false, from: c.from, ref: c.ref });
  },
  'more': el => { const c = ctxOf(el); const t = trackOf(el); if (t) trackMenu(t, c); },
  'open-album': el => go('album', { id: el.dataset.id }),
  'play-album': el => playAlbum(el.dataset.id),
  'open-genre': el => go('genre', { id: el.dataset.id }),
  'open-playlist': el => go('playlist', { id: el.dataset.id }),
  'open-collection': el => go('collection', { kind: el.dataset.kind }),
  'playlist-more': el => playlistMenu(el.dataset.id),
  'album-more': el => {
    const c = ctxOf(el); if (!c) return;
    menuSheet(`<h3>${esc(c.from)}</h3>`, [
      { icon: 'listadd', label: 'Añadir todo a una lista', run: () => addToPlaylistSheet(c.tracks) },
      { icon: 'queue', label: 'Añadir a la cola', run: () => { c.tracks.forEach(addToQueue); toast('Álbum añadido a la cola'); } },
      { icon: 'link', label: 'Ver en Internet Archive', run: () => window.open('https://archive.org/details/' + encodeURIComponent(c.ref.slice(6)), '_blank', 'noopener') },
    ]);
  },
  'save-album': async el => {
    const id = el.dataset.id;
    if (state.albums.some(a => a.id === id)) { state.albums = state.albums.filter(a => a.id !== id); toast('Álbum quitado de tu biblioteca'); }
    else { const a = await IA.album(id); state.albums.unshift({ id, title: a.title, artist: a.artist, cover: a.cover, year: a.year }); toast('Álbum guardado en tu biblioteca'); }
    persist('albums'); refresh();
  },
  'search-for': el => { nav.tab = 'search'; nav.stack = [{ name: 'search', params: { q: el.dataset.q } }]; render('fwd'); },
  'radio-filter': el => { nav.stack[nav.stack.length - 1].params.f = el.dataset.f; refreshRadio(el.dataset.f); },
  'lib-filter': el => { nav.stack[nav.stack.length - 1].params.f = el.dataset.f; refresh(); },
  'create-playlist': async () => { const p = await createPlaylist(); if (p) { toast(`Lista «${p.name}» creada`); go('playlist', { id: p.id }); } },
  'import': () => $('#file-input').click(),
  'settings': settingsSheet,
  'clear-searches': () => { state.searches = []; persist('searches'); render('none'); },
  'clear-recent': () => { state.recent = []; persist('recent'); refresh(); },
  'open-player': openPlayer,
  'close-player': closePlayer,
  'toggle-play': togglePlay,
  'next': () => next(false),
  'prev': prev,
  'shuffle': toggleShuffle,
  'repeat': cycleRepeat,
  'queue': queueSheet,
  'sleep': sleepSheet,
  'fav-current': () => { toggleFav(P.current); refresh(); },
  'current-more': () => { if (P.current) trackMenu(P.current, { ref: P.ref }); },
};
function refreshRadio(f) {
  $$('.chip[data-action="radio-filter"]').forEach(c => c.classList.toggle('is-on', c.dataset.f === f));
  refresh();
}
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  e.preventDefault();
  e.stopPropagation();
  fn(el, e);
});
$('#file-input').addEventListener('change', e => { importFiles(e.target.files); e.target.value = ''; });
document.addEventListener('keydown', e => {
  if (e.target.closest('input,textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'Escape') { const s = $('#sheets .sheet-wrap:last-child'); if (s) s.close(); else closePlayer(); }
  else if (e.key === 'ArrowRight' && e.shiftKey) next(false);
  else if (e.key === 'ArrowLeft' && e.shiftKey) prev();
});
window.addEventListener('pagehide', () => saveQueue(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) saveQueue(true); });
window.addEventListener('online', () => toast('Conexión recuperada'));
window.addEventListener('offline', () => toast('Sin conexión. Tus canciones del móvil siguen disponibles.', 4000));

// ---------- arranque ----------
applyTheme();
(async () => {
  render('none');
  await loadLocal();
  restoreQueue();
  if (nav.stack.length === 1 && nav.tab === 'home') markPlaying();
})();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w && w.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) {
          toast('Hay una versión nueva de Onda', 10000, { label: 'Actualizar', run: () => location.reload() });
        }
      });
    });
  }).catch(() => { });
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => { });
