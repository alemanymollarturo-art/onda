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

// ---------- almacenamiento ----------
const BUILTIN_YT_KEY = '';
const store = {
  get(k, d) { try { const v = localStorage.getItem('onda.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('onda.' + k, JSON.stringify(v)); } catch { } },
};
const now = () => Date.now();
const state = {
  favs: store.get('favs', []).filter(t => t.source !== 'radio'),
  playlists: store.get('playlists', []),
  albums: store.get('albums', []),
  pods: store.get('pods', []),
  epPos: store.get('eppos', {}),
  yt: store.get('ytcache', {}),
  del: store.get('del', {}),          // borrados recientes, para sincronizar
  recent: store.get('recent', []).filter(t => t.source !== 'radio'),
  searches: store.get('searches', []),
  settings: Object.assign({ theme: 'dark', ytKey: '', syncId: '', lastSync: 0 }, store.get('settings', {})),
  files: [], localURL: new Map(), coverURL: new Map(), dlMap: new Map(),
};
if (!store.get('v2', false)) { state.settings.theme = 'dark'; store.set('settings', state.settings); store.set('v2', true); }
const KEYS = { favs: 'favs', playlists: 'playlists', albums: 'albums', pods: 'pods', epPos: 'eppos', yt: 'ytcache', del: 'del', recent: 'recent', searches: 'searches', settings: 'settings' };
const SYNCED = ['favs', 'playlists', 'albums', 'pods', 'epPos', 'yt', 'del'];
function persist(k) {
  store.set(KEYS[k] || k, state[k]);
  if (SYNCED.includes(k)) Sync.soon();
}
const slim = t => {
  const o = {};
  for (const k of ['id', 'title', 'artist', 'artistId', 'album', 'albumId', 'cover', 'src', 'preview', 'duration', 'source', 'itemId', 'localId', 'podId', 'date', 'amId']) if (t[k] != null && t[k] !== '') o[k] = t[k];
  return o;
};
const ytKey = () => state.settings.ytKey || BUILTIN_YT_KEY;
function markDeleted(kind, id) { state.del[kind + ':' + id] = now(); persist('del'); }

// ---------- sincronización entre dispositivos (Pantry, gratuito) ----------
const Sync = {
  t: 0, busy: false,
  url: () => `https://getpantry.cloud/apiv1/pantry/${encodeURIComponent(state.settings.syncId)}/basket/onda`,
  soon() { if (!state.settings.syncId) return; clearTimeout(Sync.t); Sync.t = setTimeout(() => Sync.run(), 2500); },
  pack() { return { v: 2, at: now(), favs: state.favs, playlists: state.playlists, albums: state.albums, pods: state.pods, epPos: state.epPos, yt: state.yt, del: state.del }; },
  mergeList(a = [], b = [], kind) {
    const m = new Map();
    for (const x of [...a, ...b]) {
      if (!x || !x.id) continue;
      const cur = m.get(x.id);
      if (!cur || (x._at || 0) > (cur._at || 0)) m.set(x.id, x);
    }
    return [...m.values()].filter(x => !((state.del[kind + ':' + x.id] || 0) > (x._at || 0)))
      .sort((p, q) => (q._at || 0) - (p._at || 0));
  },
  mergeMap(a = {}, b = {}) {
    const o = { ...a };
    for (const [k, v] of Object.entries(b)) if (!o[k] || (v?.at || 0) > (o[k]?.at || 0)) o[k] = v;
    return o;
  },
  apply(remote) {
    const snap = () => JSON.stringify([state.favs, state.playlists, state.albums, state.pods]);
    const before = snap();
    for (const [k, v] of Object.entries(remote.del || {})) if ((state.del[k] || 0) < v) state.del[k] = v;
    const cut = now() - 90 * 864e5;
    for (const k of Object.keys(state.del)) if (state.del[k] < cut) delete state.del[k];
    state.favs = Sync.mergeList(state.favs, remote.favs, 'fav');
    state.playlists = Sync.mergeList(state.playlists, remote.playlists, 'pl');
    state.albums = Sync.mergeList(state.albums, remote.albums, 'al');
    state.pods = Sync.mergeList(state.pods, remote.pods, 'pod');
    state.epPos = Sync.mergeMap(state.epPos, remote.epPos);
    state.yt = Sync.mergeMap(state.yt, remote.yt);
    for (const k of SYNCED) store.set(KEYS[k], state[k]);
    return before !== snap();
  },
  async run(manual) {
    if (!state.settings.syncId || Sync.busy || !navigator.onLine) return;
    Sync.busy = true;
    try {
      let remote = null;
      const r = await fetch(Sync.url(), { cache: 'no-store' });
      if (r.ok) remote = await r.json();
      else if (r.status !== 400 && r.status !== 404) throw new Error('HTTP ' + r.status);
      let changed = false;
      if (remote && remote.v) changed = Sync.apply(remote);
      const w = await fetch(Sync.url(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Sync.pack()) });
      if (!w.ok) throw new Error('HTTP ' + w.status);
      state.settings.lastSync = now(); store.set('settings', state.settings);
      if (changed) refresh();
      if (manual) toast('Sincronizado');
      Sync.error = '';
    } catch (e) {
      console.warn('sync', e);
      Sync.error = String(e.message || e);
      if (manual) toast('No se ha podido sincronizar. Revisa el código y tu conexión.');
    } finally { Sync.busy = false; }
  },
};
setInterval(() => { if (!document.hidden) Sync.run(); }, 90000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) Sync.run(); });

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
function localSrc(t) {
  const lid = t.localId || state.dlMap.get(t.id);
  return lid && state.localURL.has(lid) ? state.localURL.get(lid) : '';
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
function clean(s) { return s ? String(s).replace(/\s+/g, ' ').trim() : ''; }
function stripHTML(h) {
  const d = document.createElement('div');
  d.innerHTML = String(h).replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n');
  return (d.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}
const big = u => String(u || '').replace(/^http:/, 'https:').replace(/\/(\d+)x(\d+)(bb|cc)?(-\d+)?\.(jpg|png|webp)$/i, '/600x600bb.jpg');

// ---------- catálogo musical (Apple Music / iTunes Search API, gratis) ----------
const COUNTRY = 'ES';
const AM = {
  song(r) {
    return {
      id: 'am:' + r.trackId, amId: r.trackId, title: clean(r.trackName), artist: clean(r.artistName), artistId: r.artistId,
      album: clean(r.collectionName), albumId: r.collectionId, cover: big(r.artworkUrl100 || r.artworkUrl60),
      preview: r.previewUrl || '', duration: (r.trackTimeMillis || 0) / 1000, source: 'am',
    };
  },
  album(r) { return { id: String(r.collectionId), title: clean(r.collectionName), artist: clean(r.artistName), artistId: r.artistId, cover: big(r.artworkUrl100), year: (r.releaseDate || '').slice(0, 4), count: r.trackCount || 0 }; },
  artist(r) { return { id: String(r.artistId), name: clean(r.artistName), genre: r.primaryGenreName || '' }; },
  async search(term, entity, limit) {
    const p = new URLSearchParams({ term, media: 'music', entity, limit, country: COUNTRY, lang: 'es_es' });
    const r = await fetchJSON('https://itunes.apple.com/search?' + p);
    return r.results || [];
  },
  async songs(term, limit = 30) { return (await AM.search(term, 'song', limit)).filter(x => x.kind === 'song').map(AM.song); },
  async albums(term, limit = 24) { return (await AM.search(term, 'album', limit)).filter(x => x.collectionId).map(AM.album); },
  async artists(term, limit = 10) { return (await AM.search(term, 'musicArtist', limit)).filter(x => x.artistId).map(AM.artist); },
  async lookup(params) {
    const p = new URLSearchParams({ country: COUNTRY, ...params });
    const r = await fetchJSON('https://itunes.apple.com/lookup?' + p);
    return r.results || [];
  },
  async albumFull(id) {
    const res = await AM.lookup({ id, entity: 'song', limit: 200 });
    const a = res.find(x => x.wrapperType === 'collection');
    if (!a) throw new Error('No encontrado');
    const tracks = res.filter(x => x.kind === 'song').sort((p, q) => (p.discNumber - q.discNumber) || (p.trackNumber - q.trackNumber)).map(AM.song);
    return { ...AM.album(a), copyright: a.copyright || '', genre: a.primaryGenreName || '', tracks };
  },
  async artistFull(id) {
    const [al, so] = await Promise.all([AM.lookup({ id, entity: 'album', limit: 60 }), AM.lookup({ id, entity: 'song', limit: 30 })]);
    const info = al.find(x => x.wrapperType === 'artist') || so.find(x => x.wrapperType === 'artist');
    if (!info) throw new Error('No encontrado');
    const albums = al.filter(x => x.wrapperType === 'collection').map(AM.album)
      .sort((p, q) => (q.year || '').localeCompare(p.year || ''));
    const seen = new Set();
    const songs = so.filter(x => x.kind === 'song').map(AM.song).filter(s => { const k = s.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    return { ...AM.artist(info), cover: albums[0]?.cover || songs[0]?.cover || '', albums, songs };
  },
  async chart(kind = 'topsongs', genre = '', limit = 50) {
    const g = genre ? `/genre=${genre}` : '';
    const r = await fetchJSON(`https://itunes.apple.com/${COUNTRY.toLowerCase()}/rss/${kind}/limit=${limit}${g}/json`);
    const ids = (r.feed?.entry || []).map(e => e.id?.attributes?.['im:id']).filter(Boolean);
    if (!ids.length) return [];
    const res = await AM.lookup({ id: ids.join(',') });
    const by = new Map(res.map(x => [String(kind === 'topsongs' ? x.trackId : x.collectionId), x]));
    const list = ids.map(i => by.get(String(i))).filter(Boolean);
    return kind === 'topsongs' ? list.filter(x => x.kind === 'song').map(AM.song) : list.map(AM.album);
  },
};
const GENRES = [
  { id: '14', name: 'Pop', h: 330 }, { id: '12', name: 'Latina', h: 18 }, { id: '18', name: 'Hip hop y rap', h: 270 },
  { id: '21', name: 'Rock', h: 0 }, { id: '20', name: 'Alternativa', h: 190 }, { id: '7', name: 'Electrónica', h: 220 },
  { id: '17', name: 'Dance', h: 300 }, { id: '15', name: 'R&B y soul', h: 30 }, { id: '11', name: 'Jazz', h: 40 },
  { id: '5', name: 'Clásica', h: 50 }, { id: '24', name: 'Reggae', h: 120 }, { id: '1153', name: 'Metal', h: 240 },
];

// ---------- vídeo oficial de YouTube para la canción completa ----------
const YTS = {
  quotaOut: 0,
  async find(t) {
    const hit = state.yt[t.id];
    if (hit && hit.v) return hit.v;
    const key = ytKey();
    if (!key || Date.now() < YTS.quotaOut) return null;
    const q = `${t.artist} ${t.title}`.replace(/\(.*?\)|\[.*?\]/g, ' ').trim() + ' audio';
    const p = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: '5', videoEmbeddable: 'true', videoSyndicated: 'true', q, key, regionCode: COUNTRY });
    const r = await fetch('https://www.googleapis.com/youtube/v3/search?' + p);
    if (r.status === 403) { YTS.quotaOut = Date.now() + 36e5; throw new Error('quota'); }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const ids = (j.items || []).map(i => i.id?.videoId).filter(Boolean);
    if (!ids.length) return null;
    state.yt[t.id] = { v: ids[0], alt: ids.slice(1, 4), at: now() };
    persist('yt');
    return ids[0];
  },
  nextAlt(t) {
    const hit = state.yt[t.id];
    if (!hit || !hit.alt?.length) return null;
    hit.v = hit.alt.shift(); hit.at = now(); persist('yt');
    return hit.v;
  },
};

// ---------- podcasts (directorio de Apple Podcasts, gratis) ----------
const POD = {
  https: u => String(u || '').replace(/^http:\/\//i, 'https://'),
  show(r) { return { id: String(r.collectionId || r.trackId), title: clean(r.collectionName || r.trackName), author: clean(r.artistName), cover: big(r.artworkUrl600 || r.artworkUrl100 || ''), genre: r.primaryGenreName || '' }; },
  async search(term, limit = 30) {
    const p = new URLSearchParams({ media: 'podcast', entity: 'podcast', term, country: COUNTRY, limit, lang: 'es_es' });
    const r = await fetchJSON('https://itunes.apple.com/search?' + p);
    return (r.results || []).filter(x => x.collectionId).map(POD.show);
  },
  async top(genre = '', limit = 30) {
    const g = genre ? `/genre=${genre}` : '';
    const r = await fetchJSON(`https://itunes.apple.com/${COUNTRY.toLowerCase()}/rss/toppodcasts/limit=${limit}${g}/json`);
    return (r.feed?.entry || []).map(e => ({
      id: e.id?.attributes?.['im:id'], title: clean(e['im:name']?.label), author: clean(e['im:artist']?.label),
      cover: big(e['im:image']?.slice(-1)[0]?.label || ''), genre: e.category?.attributes?.label || '',
    })).filter(x => x.id);
  },
  async full(id, limit = 150) {
    const res = await AM.lookup({ id, media: 'podcast', entity: 'podcastEpisode', limit });
    const s = res.find(x => x.wrapperType === 'track' && x.kind === 'podcast') || res.find(x => x.wrapperType !== 'podcastEpisode');
    if (!s) throw new Error('No encontrado');
    const show = POD.show(s);
    show.episodes = res.filter(x => x.wrapperType === 'podcastEpisode' && x.episodeUrl).map(e => ({
      id: 'pod:' + e.trackId, title: clean(e.trackName), artist: show.title, album: show.title,
      cover: big(e.artworkUrl600 || e.artworkUrl160 || '') || show.cover, src: POD.https(e.episodeUrl),
      duration: (e.trackTimeMillis || 0) / 1000, date: e.releaseDate || '',
      desc: stripHTML(e.description || e.shortDescription || '').slice(0, 3000), source: 'podcast', podId: show.id,
    })).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return show;
  },
};
const POD_GENRES = [
  { id: '', name: 'Top' }, { id: '1489', name: 'Noticias' }, { id: '1303', name: 'Humor' }, { id: '1324', name: 'Sociedad y cultura' },
  { id: '1487', name: 'Historia' }, { id: '1488', name: 'Crímenes reales' }, { id: '1545', name: 'Deportes' }, { id: '1533', name: 'Ciencia' },
  { id: '1318', name: 'Tecnología' }, { id: '1321', name: 'Negocios' }, { id: '1512', name: 'Salud' }, { id: '1304', name: 'Educación' },
  { id: '1310', name: 'Música' }, { id: '1483', name: 'Ficción' }, { id: '1305', name: 'Niños y familia' },
];
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso), n = new Date();
  const days = Math.floor((n - d) / 864e5);
  if (days < 1) return 'Hoy';
  if (days < 2) return 'Ayer';
  if (days < 7) return `Hace ${days} días`;
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', ...(d.getFullYear() !== n.getFullYear() ? { year: 'numeric' } : {}) });
}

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
  const phIcon = opts.icon || (t?.source === 'podcast' || t?.kind === 'show' ? 'mic' : t?.kind === 'artist' ? 'person' : 'note');
  return `<span class="cover ${cls}" style="--h:${h}">${ic(phIcon, 'ph-ic')}${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ''}${eq}</span>`;
}
function mosaicHTML(tracks, cls = '') {
  const covers = [...new Set(tracks.map(coverOf).filter(Boolean))].slice(0, 4);
  if (covers.length < 4) return coverHTML(tracks[0] || { title: 'lista' }, cls, { src: covers[0] || '', h: hashHue(tracks[0]?.title || 'lista') });
  return `<span class="cover mosaic ${cls}">${covers.map((c, i) => `<span style="--h:${(i * 70) % 360}"><img src="${esc(c)}" alt="" loading="lazy" onerror="this.remove()"></span>`).join('')}</span>`;
}
function epBadge(t) {
  const e = state.epPos[t.id];
  if (!e) return '';
  if (e.d) return `<span class="badge">${ic('check')}Escuchado</span>`;
  if (t.duration && e.p > 5) return `<span class="badge prog">Quedan ${Math.max(1, Math.round((t.duration - e.p) / 60))} min</span>`;
  return '';
}
function trackRow(t, ctx, i, opts = {}) {
  const lead = opts.numbered
    ? `<span class="tr-num">${i + 1}</span><span class="eq"><i></i><i></i><i></i></span>`
    : coverHTML(t, '', { eq: true });
  const badges = [
    t.source === 'podcast' ? epBadge(t) : '',
    t.source === 'local' ? `<span class="badge">${ic('phone')}Móvil</span>` : '',
    state.dlMap.has(t.id) ? `<span class="badge">${ic('download')}</span>` : '',
  ].join('');
  const sub = t.source === 'podcast' ? [fmtDate(t.date), opts.noShow ? '' : t.artist].filter(Boolean).join(' · ') : (opts.noArtist ? '' : t.artist || '');
  return `<li class="tr" data-tid="${esc(t.id)}">
    <button class="tr-main" data-action="play" data-ctx="${ctx}" data-i="${i}">${lead}
      <span class="tr-text"><span class="tr-title">${esc(t.title)}</span><span class="tr-sub">${badges}<span>${esc(sub)}</span></span></span>
      <span class="tr-dur">${!t.duration ? '' : fmtTime(t.duration)}</span>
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
function artistCard(a) {
  return `<article class="card acard">
    ${coverHTML({ title: a.name, kind: 'artist' }, 'round', { src: a.cover || '', h: hashHue(a.name) })}
    <button class="card-open" data-action="open-artist" data-id="${esc(a.id)}" aria-label="Abrir ${esc(a.name)}"></button>
    <span class="card-title">${esc(a.name)}</span>
    <span class="card-sub">Artista${a.genre ? ' · ' + esc(a.genre) : ''}</span>
  </article>`;
}
function podCard(sh) {
  return `<article class="card">
    ${coverHTML({ title: sh.title, kind: 'show' }, '', { src: sh.cover })}
    <button class="card-open" data-action="open-podcast" data-id="${esc(sh.id)}" aria-label="Abrir ${esc(sh.title)}"></button>
    <span class="card-title">${esc(sh.title)}</span>
    <span class="card-sub">${esc(sh.author || '')}</span>
  </article>`;
}
const skCard = '<div class="sk-card"><div class="sk"></div><div class="sk sk-line"></div><div class="sk sk-line" style="width:60%"></div></div>';
const skCards = n => `<div class="rail">${skCard.repeat(n)}</div>`;
const skGrid = n => `<div class="grid-cards">${skCard.repeat(n)}</div>`;
const skRows = n => `<div>${'<div class="sk-row"><div class="sk"></div><div style="flex:1;display:flex;flex-direction:column;gap:8px"><div class="sk sk-line" style="width:70%"></div><div class="sk sk-line" style="width:40%"></div></div></div>'.repeat(n)}</div>`;
const errorBox = (msg = 'Comprueba tu conexión a internet e inténtalo de nuevo.') => `<div class="empty">${ic('offline')}<h3>No se ha podido cargar</h3><p>${esc(msg)}</p><button class="btn ghost" data-action="retry">Reintentar</button></div>`;
const emptyBox = (icon, title, text, btn = '') => `<div class="empty">${ic(icon)}<h3>${esc(title)}</h3><p>${text}</p>${btn}</div>`;
const topbar = title => `<div class="topbar"><button class="icon-btn" data-action="back" aria-label="Atrás">${ic('back')}</button><span class="topbar-title">${esc(title)}</span></div>`;
function playBtn(ctx, ref) {
  const on = P.ref === ref && !M.paused;
  return `<button class="big-play" data-action="play-ctx" data-ctx="${ctx}" data-ref="${esc(ref)}" aria-label="Reproducir">${ic(on ? 'pause' : 'play')}</button>`;
}
const shuffleBtn = ctx => `<button class="icon-btn" data-action="play-ctx" data-ctx="${ctx}" data-shuffle="1" aria-label="Reproducir en aleatorio">${ic('shuffle')}</button>`;
const genreTile = g => `<button class="genre" style="--h:${g.h}" data-action="open-genre" data-id="${g.id}"><span>${esc(g.name)}</span></button>`;
const section = (id, title, more = '') => `<section class="section" id="${id}"><div class="section-h"><h2>${title}</h2>${more}</div>${skCards(5)}</section>`;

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
function refresh() {
  const e = nav.stack[nav.stack.length - 1];
  if (['library', 'playlist', 'collection', 'home', 'album', 'podcasts', 'podcast', 'artist'].includes(e.name)) {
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
async function fillInto(root, sel, fn) {
  const box = $(sel, root);
  if (!box) return;
  try { const html = await fn(); box.lastElementChild.outerHTML = html || '<p class="note">No hay nada que mostrar ahora mismo.</p>'; }
  catch (e) { console.warn(e); box.lastElementChild.outerHTML = `<p class="note">No se ha podido cargar. ${navigator.onLine ? 'Inténtalo más tarde.' : 'Estás sin conexión.'}</p>`; }
}

// ---------- vistas ----------
let searchSeq = 0;
const views = {
  async home(root, params, alive) {
    const h = new Date().getHours();
    const hello = h < 6 ? 'Buenas noches' : h < 13 ? 'Buenos días' : h < 21 ? 'Buenas tardes' : 'Buenas noches';
    const recent = state.recent.slice(0, 10);
    const recentCtx = reg(recent, 'Escuchado recientemente', 'recent');
    const quick = [
      `<button class="quick-item" data-action="open-collection" data-kind="favs"><span class="cover likes">${ic('heart-fill', 'ph-ic')}</span><span>Me gusta</span></button>`,
      ...state.playlists.slice(0, 3).map(p => `<button class="quick-item" data-action="open-playlist" data-id="${p.id}">${mosaicHTML(p.tracks)}<span>${esc(p.name)}</span></button>`),
      ...state.albums.slice(0, 2).map(a => `<button class="quick-item" data-action="open-album" data-id="${esc(a.id)}">${coverHTML({ title: a.title }, '', { src: a.cover })}<span>${esc(a.title)}</span></button>`),
    ].slice(0, 6);
    root.innerHTML = `
      <header class="hello">
        <div class="hello-text"><h1>${hello}</h1></div>
        <button class="icon-btn" data-action="settings" aria-label="Ajustes">${ic('tune')}</button>
      </header>
      ${navigator.onLine ? '' : `<div class="offline-bar">${ic('offline')}Sin conexión. Puedes escuchar tus canciones guardadas en el móvil.</div>`}
      ${!ytKey() ? `<button class="notice" data-action="settings">${ic('note')}<span><strong>Escuchando muestras de 30 segundos.</strong> Activa las canciones completas en Ajustes.</span></button>` : ''}
      ${quick.length > 1 ? `<div class="quick">${quick.join('')}</div>` : ''}
      ${recent.length ? `<section class="section"><div class="section-h"><h2>Escuchado hace poco</h2><button data-action="open-collection" data-kind="recent">Ver todo</button></div>
        <div class="rail">${recent.map((t, i) => `<article class="card" data-tid="${esc(t.id)}">${coverHTML(t)}<button class="card-open" data-action="play" data-ctx="${recentCtx}" data-i="${i}" aria-label="Reproducir ${esc(t.title)}"></button><span class="card-title">${esc(t.title)}</span><span class="card-sub">${esc(t.artist)}</span></article>`).join('')}</div></section>` : ''}
      ${section('h-top', 'Canciones del momento', '<button data-action="open-chart">Ver las 50</button>')}
      ${section('h-alb', 'Álbumes más escuchados')}
      <section class="section"><div class="section-h"><h2>Explora por género</h2></div><div class="genres">${GENRES.map(genreTile).join('')}</div></section>
      ${state.pods.length ? `<section class="section"><div class="section-h"><h2>Tus podcasts</h2><button data-action="tab" data-tab="podcasts">Ver todo</button></div><div class="rail">${state.pods.slice(0, 12).map(podCard).join('')}</div></section>` : ''}
      ${section('h-pods', 'Podcasts populares', '<button data-action="tab" data-tab="podcasts">Ver todo</button>')}`;
    await Promise.all([
      fillInto(root, '#h-top', async () => { const s = await AM.chart('topsongs', '', 50); const c = reg(s, 'Canciones del momento', 'chart:'); return trackList(s.slice(0, 8), c, { numbered: false }); }),
      fillInto(root, '#h-alb', async () => `<div class="rail">${(await AM.chart('topalbums', '', 20)).map(albumCard).join('')}</div>`),
      fillInto(root, '#h-pods', async () => `<div class="rail">${(await POD.top('', 15)).map(podCard).join('')}</div>`),
    ]);
  },

  async chart(root, { genre = '', name = 'Canciones del momento' }, alive) {
    const g = GENRES.find(x => x.id === genre);
    root.innerHTML = topbar(g ? g.name : name) + `
      <section class="hero" style="--tint:${g ? g.h + ' 55% 45%' : '0 0% 35%'}"><div class="hero-text"><span class="eyebrow">${g ? 'Género' : 'Lista'}</span><h1>${esc(g ? g.name : name)}</h1>
        <div class="hero-sub"><span>Lo más escuchado ahora en España</span></div><div class="hero-actions" id="c-act"><span class="spacer"></span></div></div></section>
      <div id="c-songs">${skRows(10)}</div>
      ${g ? section('c-alb', 'Álbumes destacados') : ''}`;
    const songs = await AM.chart('topsongs', genre, 50);
    if (!alive()) return;
    const c = reg(songs, g ? g.name : name, 'chart:' + genre);
    $('#c-act', root).insertAdjacentHTML('beforeend', songs.length ? shuffleBtn(c) + playBtn(c, 'chart:' + genre) : '');
    $('#c-songs', root).innerHTML = songs.length ? trackList(songs, c, { numbered: true }) : emptyBox('note', 'Nada por aquí', 'Prueba con otro género.');
    if (g) await fillInto(root, '#c-alb', async () => `<div class="rail">${(await AM.chart('topalbums', genre, 20)).map(albumCard).join('')}</div>`);
  },

  async search(root, params, alive) {
    root.innerHTML = `
      <header class="ph"><h1>Buscar</h1></header>
      <label class="searchbox">${ic('search')}<input id="q" type="search" placeholder="Canciones, artistas, álbumes, podcasts…" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(params.q || '')}">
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
      const [songs, artists, albums, pods] = await Promise.allSettled([AM.songs(q, 30), AM.artists(q, 8), AM.albums(q, 24), POD.search(q, 12)]);
      if (mine !== searchSeq || !alive()) return;
      results.innerHTML = await searchResults(q, songs, artists, albums, pods, () => mine === searchSeq && alive());
      markPlaying();
    };
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => run(input.value), 450); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(t); input.blur(); run(input.value, true); } });
    root.addEventListener('click', e => {
      const chip = e.target.closest('[data-q]');
      if (chip) { input.value = chip.dataset.q; run(chip.dataset.q, true); }
      if (e.target.closest('[data-action="clear-search"]')) { input.value = ''; run(''); input.focus(); }
      if (e.target.closest('[data-action^="open-"],[data-action="play"]') && input.value.trim()) addSearch(input.value.trim());
    }, true);
    await run(params.q || '');
  },

  async artist(root, { id }, alive) {
    root.innerHTML = topbar('') + `<div style="height:60px"></div>${skRows(8)}`;
    const a = await AM.artistFull(id);
    if (!alive()) return;
    const ctx = reg(a.songs, a.name, 'artist:' + id);
    root.innerHTML = topbar(a.name) + `
      <section class="hero" style="--tint:${hashHue(a.name)} 40% 40%">
        ${coverHTML({ title: a.name, kind: 'artist' }, 'round', { src: a.cover })}
        <div class="hero-text"><span class="eyebrow">Artista${a.genre ? ' · ' + esc(a.genre) : ''}</span><h1>${esc(a.name)}</h1>
          <div class="hero-sub"><span>${plural(a.albums.length, 'álbum', 'álbumes')}</span></div>
          <div class="hero-actions"><span class="spacer"></span>${a.songs.length ? shuffleBtn(ctx) + playBtn(ctx, 'artist:' + id) : ''}</div></div>
      </section>
      ${a.songs.length ? `<section class="section"><div class="section-h"><h2>Populares</h2></div>${trackList(a.songs.slice(0, 10), ctx, { noArtist: true })}</section>` : ''}
      ${a.albums.length ? `<section class="section"><div class="section-h"><h2>Discografía</h2></div><div class="grid-cards">${a.albums.map(albumCard).join('')}</div></section>` : ''}`;
    tintFrom(a.cover, a.name).then(t => { if (alive()) $('.hero', root)?.style.setProperty('--tint', t); });
  },

  async album(root, { id }, alive) {
    root.innerHTML = topbar('') + `<div style="height:60px"></div>${skRows(8)}`;
    const a = await AM.albumFull(id);
    if (!alive()) return;
    const ctx = reg(a.tracks, a.title, 'album:' + id);
    const saved = state.albums.some(x => x.id === String(id));
    root.innerHTML = topbar(a.title) + `
      <section class="hero" style="--tint:${hashHue(a.title)} 40% 40%">
        ${coverHTML({ title: a.title }, '', { src: a.cover })}
        <div class="hero-text">
          <span class="eyebrow">Álbum${a.genre ? ' · ' + esc(a.genre) : ''}</span>
          <h1>${esc(a.title)}</h1>
          <div class="hero-sub"><button class="link" data-action="open-artist" data-id="${esc(a.artistId)}">${esc(a.artist)}</button>${a.year ? `<span>${esc(a.year)}</span>` : ''}<span>${plural(a.tracks.length, 'canción', 'canciones')}${fmtTotal(a.tracks) ? ', ' + fmtTotal(a.tracks) : ''}</span></div>
          <div class="hero-actions">
            <button class="icon-btn ${saved ? 'on' : ''}" data-action="save-album" data-id="${esc(id)}" aria-label="Guardar álbum">${ic(saved ? 'heart-fill' : 'heart')}</button>
            <button class="icon-btn" data-action="album-more" data-ctx="${ctx}" aria-label="Más opciones">${ic('more')}</button>
            <span class="spacer"></span>${a.tracks.length ? shuffleBtn(ctx) + playBtn(ctx, 'album:' + id) : ''}
          </div>
        </div>
      </section>
      ${a.tracks.length ? trackList(a.tracks, ctx, { numbered: true }) : emptyBox('note', 'Sin canciones', 'Este álbum no tiene canciones disponibles.')}
      ${a.copyright ? `<p class="note">${esc(a.copyright)}</p>` : ''}`;
    tintFrom(a.cover, a.title).then(t => { if (alive()) $('.hero', root)?.style.setProperty('--tint', t); });
  },

  async podcasts(root, params, alive) {
    const g = POD_GENRES.find(x => x.id === (params.g || '')) || POD_GENRES[0];
    root.innerHTML = `
      <header class="ph"><h1>Podcasts</h1></header>
      <p class="ph-sub">Suscríbete y sigue escuchando por donde lo dejaste, también en el PC.</p>
      ${state.pods.length ? `<section class="section"><div class="section-h"><h2>Nuevos episodios</h2></div><div id="p-new">${skRows(3)}</div></section>
        <section class="section"><div class="section-h"><h2>Tus suscripciones</h2></div><div class="rail">${state.pods.map(podCard).join('')}</div></section>` : ''}
      <section class="section">
        <div class="section-h"><h2>Descubre</h2></div>
        <div class="chips">${POD_GENRES.map(x => `<button class="chip ${x.id === g.id ? 'is-on' : ''}" data-action="pod-genre" data-g="${x.id}">${esc(x.name)}</button>`).join('')}</div>
        <div id="p-top">${skGrid(6)}</div>
      </section>`;
    const jobs = [(async () => {
      try {
        const list = await POD.top(g.id, 40);
        if (alive()) $('#p-top', root).innerHTML = list.length ? `<div class="grid-cards">${list.map(podCard).join('')}</div>` : emptyBox('mic', 'Nada por aquí', 'Prueba con otra categoría.');
      } catch { if (alive()) $('#p-top', root).innerHTML = errorBox(); }
    })()];
    if (state.pods.length) jobs.push((async () => {
      const res = await Promise.allSettled(state.pods.slice(0, 12).map(p => POD.full(p.id, 6)));
      const eps = res.flatMap(r => r.status === 'fulfilled' ? r.value.episodes.slice(0, 3) : [])
        .filter(e => !state.epPos[e.id]?.d).sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 8);
      if (!alive()) return;
      const c = reg(eps, 'Nuevos episodios', 'pod:new');
      $('#p-new', root).innerHTML = eps.length ? trackList(eps, c) : '<p class="note">Estás al día. No hay episodios nuevos.</p>';
      markPlaying();
    })());
    await Promise.all(jobs);
  },

  async podcast(root, { id }, alive) {
    root.innerHTML = topbar('') + `<div style="height:60px"></div>${skRows(8)}`;
    const sh = await POD.full(id);
    if (!alive()) return;
    const ctx = reg(sh.episodes, sh.title, 'pod:' + id);
    const subbed = state.pods.some(x => x.id === String(id));
    root.innerHTML = topbar(sh.title) + `
      <section class="hero" style="--tint:0 0% 35%">
        ${coverHTML({ title: sh.title, kind: 'show' }, '', { src: sh.cover })}
        <div class="hero-text">
          <span class="eyebrow">Podcast${sh.genre ? ' · ' + esc(sh.genre) : ''}</span>
          <h1>${esc(sh.title)}</h1>
          <div class="hero-sub"><span>${esc(sh.author)}</span><span>${plural(sh.episodes.length, 'episodio', 'episodios')}</span></div>
          <div class="hero-actions">
            <button class="btn ${subbed ? 'ghost' : 'accent'}" data-action="subscribe" data-id="${esc(id)}">${subbed ? ic('check') + 'Suscrito' : ic('plus') + 'Suscribirme'}</button>
            <span class="spacer"></span>${sh.episodes.length ? playBtn(ctx, 'pod:' + id) : ''}
          </div>
        </div>
      </section>
      ${sh.episodes.length ? `<section class="section"><div class="section-h"><h2>Episodios</h2></div>${trackList(sh.episodes, ctx, { noShow: true })}</section>` : emptyBox('mic', 'Sin episodios', 'Este podcast no tiene episodios disponibles.')}`;
    tintFrom(sh.cover, sh.title).then(t => { if (alive()) $('.hero', root)?.style.setProperty('--tint', t); });
  },

  async library(root, params) {
    const f = params.f || 'all';
    const items = [];
    if (f === 'all' || f === 'lists') {
      items.push(`<button class="lrow" data-action="open-collection" data-kind="favs"><span class="cover likes">${ic('heart-fill', 'ph-ic')}</span><span class="lrow-text"><span class="lrow-title">Me gusta</span><span class="lrow-sub">Lista · ${plural(state.favs.length, 'canción', 'canciones')}</span></span></button>`);
      items.push(`<button class="lrow" data-action="open-collection" data-kind="local"><span class="cover device">${ic('phone', 'ph-ic')}</span><span class="lrow-text"><span class="lrow-title">En este dispositivo</span><span class="lrow-sub">Tus archivos y descargas · ${plural(state.files.length, 'elemento', 'elementos')}</span></span></button>`);
      state.playlists.forEach(p => items.push(`<button class="lrow" data-action="open-playlist" data-id="${p.id}">${mosaicHTML(p.tracks)}<span class="lrow-text"><span class="lrow-title">${esc(p.name)}</span><span class="lrow-sub">Lista · ${plural(p.tracks.length, 'canción', 'canciones')}</span></span></button>`));
    }
    if (f === 'all' || f === 'albums') state.albums.forEach(a => items.push(`<button class="lrow" data-action="open-album" data-id="${esc(a.id)}">${coverHTML({ title: a.title }, '', { src: a.cover })}<span class="lrow-text"><span class="lrow-title">${esc(a.title)}</span><span class="lrow-sub">Álbum · ${esc(a.artist)}</span></span></button>`));
    if (f === 'all' || f === 'pods') state.pods.forEach(sh => items.push(`<button class="lrow" data-action="open-podcast" data-id="${esc(sh.id)}">${coverHTML({ title: sh.title, kind: 'show' }, '', { src: sh.cover })}<span class="lrow-text"><span class="lrow-title">${esc(sh.title)}</span><span class="lrow-sub">Podcast · ${esc(sh.author || '')}</span></span></button>`));
    if (f === 'all' || f === 'lists') items.push(`<button class="lrow" data-action="create-playlist"><span class="add-ic">${ic('plus')}</span><span class="lrow-text"><span class="lrow-title">Crear lista</span><span class="lrow-sub">Junta tus canciones favoritas</span></span></button>`);
    const chips = [['all', 'Todo'], ['lists', 'Listas'], ['albums', 'Álbumes'], ['pods', 'Podcasts']];
    root.innerHTML = `
      <header class="ph"><h1>Biblioteca</h1><div class="ph-actions">
        <button class="icon-btn" data-action="sync-sheet" aria-label="Sincronizar">${ic('sync')}</button>
        <button class="icon-btn" data-action="import" aria-label="Importar canciones">${ic('upload')}</button>
        <button class="icon-btn" data-action="create-playlist" aria-label="Crear lista">${ic('plus')}</button></div></header>
      ${!state.settings.syncId ? `<button class="notice" data-action="sync-sheet">${ic('sync')}<span><strong>¿Quieres las mismas listas en el PC y en el móvil?</strong> Activa la sincronización.</span></button>` : ''}
      <div class="chips">${chips.map(([k, n]) => `<button class="chip ${k === f ? 'is-on' : ''}" data-action="lib-filter" data-f="${k}">${n}</button>`).join('')}</div>
      <section class="section">${items.length ? items.join('') : emptyBox(f === 'albums' ? 'album' : 'mic', f === 'albums' ? 'Aún no has guardado álbumes' : 'Aún no sigues ningún podcast', f === 'albums' ? 'Abre un álbum y pulsa el corazón para guardarlo aquí.' : 'Abre un podcast y pulsa «Suscribirme».')}</section>`;
  },

  async playlist(root, { id }) {
    const p = state.playlists.find(x => x.id === id);
    if (!p) { root.innerHTML = topbar('') + emptyBox('note', 'Lista eliminada', 'Esta lista ya no existe.'); return; }
    const ctx = reg(p.tracks, p.name, 'pl:' + id, { playlist: id });
    root.innerHTML = topbar(p.name) + `
      <section class="hero" style="--tint:0 0% 35%">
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
      favs: { name: 'Me gusta', cls: 'likes', icon: 'heart-fill', tracks: state.favs, empty: ['heart', 'Aún no tienes favoritas', 'Pulsa el corazón en cualquier canción para guardarla aquí.'] },
      local: { name: 'En este dispositivo', cls: 'device', icon: 'phone', tracks: state.files.map(localTrack), empty: ['upload', 'Añade tu propia música', 'Importa canciones desde la app Archivos o guarda episodios de podcast para escucharlos sin conexión.'] },
      recent: { name: 'Escuchado recientemente', cls: 'recent', icon: 'clock', tracks: state.recent, empty: ['clock', 'Nada todavía', 'Lo que escuches aparecerá aquí.'] },
    }[kind];
    const ctx = reg(conf.tracks, conf.name, 'col:' + kind, { kind });
    root.innerHTML = topbar(conf.name) + `
      <section class="hero" style="--tint:0 0% 35%">
        <span class="cover ${conf.cls}">${ic(conf.icon, 'ph-ic')}</span>
        <div class="hero-text"><span class="eyebrow">Colección</span><h1>${conf.name}</h1>
          <div class="hero-sub"><span>${plural(conf.tracks.length, 'elemento', 'elementos')}${fmtTotal(conf.tracks) ? ', ' + fmtTotal(conf.tracks) : ''}</span></div>
          <div class="hero-actions">${kind === 'local' ? `<button class="btn ghost" data-action="import">${ic('upload')}Importar</button>` : ''}${kind === 'recent' && conf.tracks.length ? `<button class="btn ghost" data-action="clear-recent">Borrar historial</button>` : ''}<span class="spacer"></span>${conf.tracks.length ? shuffleBtn(ctx) + playBtn(ctx, 'col:' + kind) : ''}</div>
        </div>
      </section>
      ${conf.tracks.length ? trackList(conf.tracks, ctx) : emptyBox(...conf.empty, kind === 'local' ? `<button class="btn accent" data-action="import">${ic('upload')}Importar canciones</button>` : '')}
      ${kind === 'local' ? '<p class="note">Lo que importas se guarda solo en este dispositivo y funciona sin internet.</p>' : ''}`;
  },
};
function searchIdle() {
  return `${state.searches.length ? `<section class="section"><div class="section-h"><h2>Búsquedas recientes</h2><button data-action="clear-searches">Borrar</button></div><div class="chips">${state.searches.map(s => `<button class="chip" data-q="${esc(s)}">${ic('clock')}${esc(s)}</button>`).join('')}</div></section>` : ''}
    <section class="section"><div class="section-h"><h2>Todos los géneros</h2></div><div class="genres">${GENRES.map(genreTile).join('')}</div></section>`;
}
async function searchResults(q, songs, artists, albums, pods, alive) {
  const so = songs.status === 'fulfilled' ? songs.value : [];
  const ar = artists.status === 'fulfilled' ? artists.value : [];
  const al = albums.status === 'fulfilled' ? albums.value : [];
  const pd = pods.status === 'fulfilled' ? pods.value : [];
  if (!so.length && !ar.length && !al.length && !pd.length) {
    if ([songs, artists, albums, pods].every(r => r.status === 'rejected')) return errorBox();
    return emptyBox('search', `Sin resultados para «${q}»`, 'Revisa cómo está escrito o prueba con otro nombre.');
  }
  // portada de cada artista: la de su primer álbum en los resultados
  const coverBy = new Map();
  for (const a of [...al, ...so.map(s => ({ artistId: s.artistId, cover: s.cover }))]) if (a.artistId && !coverBy.has(String(a.artistId))) coverBy.set(String(a.artistId), a.cover);
  ar.forEach(a => { a.cover = coverBy.get(a.id) || ''; });
  const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  const bestArtist = ar.find(a => norm(a.name) === norm(q));
  const c = reg(so, 'Búsqueda: ' + q, 'search:' + q);
  const best = bestArtist
    ? `<div class="best">${coverHTML({ title: bestArtist.name, kind: 'artist' }, 'round', { src: bestArtist.cover })}<div class="best-text"><span class="eyebrow">Artista</span><h3>${esc(bestArtist.name)}</h3><p>${esc(bestArtist.genre)}</p></div><button class="card-open" data-action="open-artist" data-id="${esc(bestArtist.id)}" aria-label="Abrir ${esc(bestArtist.name)}"></button></div>`
    : so[0] ? `<div class="best" data-tid="${esc(so[0].id)}">${coverHTML(so[0])}<div class="best-text"><span class="eyebrow">Canción</span><h3>${esc(so[0].title)}</h3><p>${esc(so[0].artist)}</p></div><button class="card-open" data-action="play" data-ctx="${c}" data-i="0" aria-label="Reproducir ${esc(so[0].title)}"></button><button class="big-play" style="position:relative;z-index:3" data-action="play" data-ctx="${c}" data-i="0" aria-label="Reproducir">${ic('play')}</button></div>` : '';
  return `
    ${best ? `<section class="section"><div class="section-h"><h2>Mejor resultado</h2></div>${best}</section>` : ''}
    ${so.length ? `<section class="section"><div class="section-h"><h2>Canciones</h2></div>${trackList(so.slice(0, 10), c)}</section>` : ''}
    ${ar.length ? `<section class="section"><div class="section-h"><h2>Artistas</h2></div><div class="rail">${ar.map(artistCard).join('')}</div></section>` : ''}
    ${al.length ? `<section class="section"><div class="section-h"><h2>Álbumes</h2></div><div class="rail">${al.map(albumCard).join('')}</div></section>` : ''}
    ${so.length > 10 ? `<section class="section"><div class="section-h"><h2>Más canciones</h2></div>${trackList(so.slice(10), c).replace(/data-i="(\d+)"/g, (m, n) => `data-i="${+n + 10}"`)}</section>` : ''}
    ${pd.length ? `<section class="section"><div class="section-h"><h2>Podcasts</h2></div><div class="rail">${pd.map(podCard).join('')}</div></section>` : ''}`;
}
function addSearch(q) {
  state.searches = [q, ...state.searches.filter(s => s.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  persist('searches');
}

// ---------- motor de reproducción: <audio> o reproductor oficial de YouTube ----------
const audio = $('#audio');
const M = new EventTarget();
M.mode = 'a';
['play', 'playing', 'pause', 'waiting', 'canplay', 'timeupdate', 'loadedmetadata', 'ended', 'error'].forEach(ev =>
  audio.addEventListener(ev, () => { if (M.mode === 'a') M.dispatchEvent(new Event(ev)); }));
Object.defineProperties(M, {
  paused: { get: () => M.mode === 'yt' ? YTP.paused : audio.paused },
  currentTime: { get: () => M.mode === 'yt' ? YTP.time() : audio.currentTime, set: v => { if (M.mode === 'yt') YTP.seek(v); else audio.currentTime = v; } },
  duration: { get: () => M.mode === 'yt' ? YTP.dur() : audio.duration },
});
M.play = () => M.mode === 'yt' ? YTP.play() : audio.play();
M.pause = () => M.mode === 'yt' ? YTP.pause() : audio.pause();
M.on = (ev, fn) => M.addEventListener(ev, fn);

const ytBox = $('#yt-box');
const YTP = {
  player: null, ready: null, paused: true, timer: 0, metaSent: false,
  load() {
    if (YTP.ready) return YTP.ready;
    YTP.ready = new Promise((res, rej) => {
      const to = setTimeout(() => { YTP.ready = null; rej(new Error('timeout')); }, 15000);
      window.onYouTubeIframeAPIReady = () => {
        YTP.player = new YT.Player('yt-player', {
          width: '100%', height: '100%',
          playerVars: { playsinline: 1, rel: 0, modestbranding: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, origin: location.origin },
          events: { onReady: () => { clearTimeout(to); res(); }, onStateChange: YTP.onState, onError: e => { YTP.lastErr = e.data; YTP.emit('error'); } },
        });
      };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { clearTimeout(to); YTP.ready = null; rej(new Error('yt')); };
      document.head.appendChild(s);
    });
    return YTP.ready;
  },
  emit(ev) { if (M.mode === 'yt') M.dispatchEvent(new Event(ev)); },
  onState(e) {
    const s = e.data;
    if (s === 1) {
      YTP.paused = false; YTP.started = true;
      if (!YTP.metaSent && YTP.dur() > 0) { YTP.metaSent = true; YTP.emit('loadedmetadata'); }
      YTP.emit('play'); YTP.emit('playing');
      clearInterval(YTP.timer); YTP.timer = setInterval(() => { if (!YTP.paused) YTP.emit('timeupdate'); }, 500);
    } else if (s === 2) { YTP.paused = true; YTP.emit('pause'); }
    else if (s === 0) { YTP.paused = true; YTP.emit('ended'); }
    else if (s === 3) YTP.emit('waiting');
    else if (s === 5) { YTP.paused = true; YTP.emit('canplay'); YTP.emit('pause'); }
  },
  async start(videoId, at = 0, autoplay = true) {
    await YTP.load();
    YTP.paused = true; YTP.metaSent = false; YTP.started = false;
    if (autoplay) YTP.player.loadVideoById({ videoId, startSeconds: at || 0 });
    else YTP.player.cueVideoById({ videoId, startSeconds: at || 0 });
    if (autoplay) setTimeout(() => {
      if (M.mode === 'yt' && !YTP.started && P.current) {
        setLoading(false);
        if (!player.classList.contains('open')) openPlayer();
        toast('Si no empieza, toca el vídeo. Puede salir antes un anuncio de YouTube.', 5000);
      }
    }, 3000);
  },
  play() { try { YTP.player?.playVideo(); } catch { } return Promise.resolve(); },
  pause() { try { YTP.player?.pauseVideo(); } catch { } },
  seek(v) { try { YTP.player?.seekTo(v, true); } catch { } },
  time() { try { return YTP.player?.getCurrentTime() || 0; } catch { return 0; } },
  dur() { try { return YTP.player?.getDuration() || 0; } catch { return 0; } },
  stop() { try { YTP.player?.stopVideo(); } catch { } YTP.paused = true; clearInterval(YTP.timer); },
};
function switchMode(m) {
  if (M.mode === m) return;
  if (M.mode === 'yt') YTP.stop(); else audio.pause();
  M.mode = m;
  placeYT();
}
// coloca el vídeo encima de la portada del reproductor (abierto) o de la miniatura (cerrado)
function placeYT() {
  const show = M.mode === 'yt' && P.current;
  ytBox.hidden = !show;
  if (!show) return;
  const open = player.classList.contains('open');
  const target = open ? $('#pl-art') : $('#mini-cover');
  if (!target || (!open && mini.hidden)) { ytBox.style.width = '1px'; ytBox.style.height = '1px'; ytBox.style.left = '-10px'; return; }
  const r = target.getBoundingClientRect();
  Object.assign(ytBox.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  ytBox.classList.toggle('big', open);
}
function followYT(ms = 600) {
  const end = performance.now() + ms;
  const step = () => { placeYT(); if (performance.now() < end) requestAnimationFrame(step); };
  requestAnimationFrame(step);
  [100, 300, 550, 800].forEach(d => setTimeout(placeYT, d));
}
window.addEventListener('resize', () => placeYT());
$('#player').addEventListener('transitionend', e => { if (e.target.id === 'player') placeYT(); });
window.addEventListener('scroll', () => { if (player.classList.contains('open')) placeYT(); }, { passive: true });

// ---------- cola y reproducción ----------
const P = { queue: [], order: [], pos: 0, shuffle: false, repeat: 'off', current: null, from: '', ref: '', errors: 0, sleepAt: 0, sleepEnd: false, rate: 1, preview: false, token: 0, needsLoad: false };
Object.assign(P, store.get('mode', {}));
const saveMode = () => store.set('mode', { shuffle: P.shuffle, repeat: P.repeat, rate: P.rate });

function buildOrder(start) {
  const o = [...Array(P.queue.length).keys()];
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
function resumePoint(t) {
  const e = state.epPos[t.id];
  if (t.source === 'podcast' && e && !e.d && e.p > 5 && (!t.duration || e.p < t.duration - 15)) return e.p;
  return 0;
}
async function loadCurrent(autoplay, startAt = 0) {
  const t = P.queue[P.order[P.pos]];
  if (!t) return;
  const token = ++P.token;
  P.current = t; P.preview = false; P.needsLoad = false;
  startAt = startAt || resumePoint(t);
  const local = localSrc(t);
  if (autoplay) { addRecent(t); setLoading(true); }
  if (t.source === 'am' && !local) {
    let vid = null;
    if (ytKey()) {
      updateNowPlaying();
      try { vid = await YTS.find(t); }
      catch (e) { if (e.message === 'quota') toast('Has llegado al límite diario de YouTube. Hasta mañana sonarán muestras de 30 s.', 5000); }
      if (token !== P.token) return;
    }
    if (vid) {
      switchMode('yt');
      updateNowPlaying();
      try { await YTP.start(vid, startAt, autoplay); }
      catch { toast('No se ha podido cargar YouTube. Suena una muestra.'); playPreview(t, autoplay); }
      saveQueue(true);
      return;
    }
    playPreview(t, autoplay);
  } else {
    switchMode('a');
    audio.src = local || t.src;
    audio.playbackRate = t.source === 'podcast' ? P.rate : 1;
    if (startAt) audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = startAt; } catch { } }, { once: true });
    updateNowPlaying();
    if (autoplay) audio.play().catch(err => { setLoading(false); updatePlayUI(); });
  }
  saveQueue(true);
}
function playPreview(t, autoplay) {
  switchMode('a');
  P.preview = true;
  if (!t.preview) { toast('Esta canción no tiene muestra disponible.'); setLoading(false); updateNowPlaying(); return; }
  audio.src = t.preview; audio.playbackRate = 1;
  updateNowPlaying();
  if (autoplay) audio.play().catch(() => { setLoading(false); updatePlayUI(); });
}
function togglePlay() {
  if (!P.current) { toast('Elige algo para escuchar'); return; }
  if (P.needsLoad) { loadCurrent(true, P.restoreAt || 0); return; }
  if (M.paused) { setLoading(true); Promise.resolve(M.play()).catch(() => setLoading(false)); }
  else M.pause();
}
function next(auto = false) {
  if (!P.queue.length) return;
  if (P.pos < P.order.length - 1) P.pos++;
  else if (P.repeat === 'all' || !auto) P.pos = 0;
  else { M.pause(); updatePlayUI(); return; }
  loadCurrent(true);
}
function prev() {
  if (!P.queue.length) return;
  if (M.currentTime > 3) { M.currentTime = 0; return; }
  if (P.pos > 0) P.pos--; else if (P.repeat === 'all') P.pos = P.order.length - 1; else { M.currentTime = 0; return; }
  loadCurrent(true);
}
function skip(sec) { const d = M.duration || 0; M.currentTime = Math.max(0, Math.min(d ? d - 1 : 1e9, (M.currentTime || 0) + sec)); }
function addNext(t) {
  if (!P.current) { playList([t], 0, { from: 'Cola' }); return; }
  P.queue.push(slim(t)); P.order.splice(P.pos + 1, 0, P.queue.length - 1); saveQueue(true);
}
function addToQueue(t) {
  if (!P.current) { playList([t], 0, { from: 'Cola' }); return; }
  P.queue.push(slim(t)); P.order.push(P.queue.length - 1); saveQueue(true);
}
function toggleShuffle() {
  P.shuffle = !P.shuffle;
  if (P.queue.length) buildOrder(P.order[P.pos] ?? 0);
  saveMode(); updateModeUI();
  toast(P.shuffle ? 'Aleatorio activado' : 'Aleatorio desactivado');
}
function cycleRepeat() {
  P.repeat = { off: 'all', all: 'one', one: 'off' }[P.repeat];
  saveMode(); updateModeUI();
  toast({ off: 'Repetir desactivado', all: 'Repetir toda la cola', one: 'Repetir esta canción' }[P.repeat]);
}
function cycleRate() {
  const rates = [1, 1.25, 1.5, 1.75, 2, 0.75];
  P.rate = rates[(rates.indexOf(P.rate) + 1) % rates.length];
  if (M.mode === 'a' && P.current?.source === 'podcast') audio.playbackRate = P.rate;
  saveMode(); updateModeUI();
}
let lastSave = 0, lastEp = 0;
function saveQueue(force) {
  if (!force && Date.now() - lastSave < 4000) return;
  lastSave = Date.now();
  store.set('queue', { queue: P.queue.slice(0, 300), order: P.order.filter(i => i < 300), pos: P.pos, time: M.currentTime || 0, from: P.from, ref: P.ref });
}
function saveEpisode(done) {
  const t = P.current;
  if (!t || t.source !== 'podcast') return;
  if (!done && Date.now() - lastEp < 10000) return;
  lastEp = Date.now();
  state.epPos[t.id] = { p: done ? 0 : Math.floor(M.currentTime || 0), d: done ? 1 : 0, at: now() };
  persist('epPos');
}
function restoreQueue() {
  const q = store.get('queue', null);
  if (!q || !q.queue?.length) return;
  P.queue = q.queue.filter(t => t.source !== 'radio');
  if (!P.queue.length) return;
  P.order = q.order?.length ? q.order.filter(i => i < P.queue.length) : P.queue.map((_, i) => i);
  P.pos = Math.min(q.pos || 0, P.order.length - 1); P.from = q.from || ''; P.ref = q.ref || '';
  const t = P.queue[P.order[P.pos]];
  if (!t) return;
  P.current = t; P.needsLoad = true; P.restoreAt = t.source === 'podcast' ? 0 : (q.time > 2 ? q.time : 0);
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
  if (isFav(t.id)) { state.favs = state.favs.filter(x => x.id !== t.id); markDeleted('fav', t.id); toast('Quitado de Me gusta'); }
  else { delete state.del['fav:' + t.id]; state.favs.unshift({ ...slim(t), _at: now() }); toast('Añadido a Me gusta'); }
  persist('favs');
  updateFavUI();
}

// ---------- interfaz del reproductor ----------
const mini = $('#mini'), player = $('#player'), seek = $('#pl-seek');
function setLoading(on) { $('#pl-play').classList.toggle('loading', on); mini.classList.toggle('loading', on); }
function updateNowPlaying() {
  const t = P.current;
  mini.hidden = !t;
  if (!t) { placeYT(); return; }
  const yt = M.mode === 'yt';
  $('#mini-cover').innerHTML = coverHTML(t);
  $('#mini-cover').classList.toggle('video', yt);
  $('#mini-title').textContent = t.title;
  $('#mini-artist').textContent = (P.preview ? 'Muestra · ' : '') + (t.artist || '');
  $('#pl-art').innerHTML = coverHTML(t);
  $('#pl-art').classList.toggle('video', yt);
  $('#pl-title').textContent = t.title;
  $('#pl-artist').innerHTML = t.artistId ? `<button class="link" data-action="open-artist" data-id="${esc(t.artistId)}">${esc(t.artist)}</button>` : esc(t.artist || '');
  $('#pl-from').textContent = P.from || 'Onda';
  $('#pl-badge').hidden = !P.preview;
  $('#pl-dur').textContent = fmtTime(P.preview ? 30 : t.duration);
  $('#pl-cur').textContent = '0:00';
  seek.value = 0; seek.style.setProperty('--p', '0%');
  $('#mini-bar').style.width = '0%';
  updateFavUI(); updateModeUI(); updatePlayUI(); markPlaying(); updateMediaSession();
  placeYT();
  tintFrom(coverOf(t), t.album || t.title).then(c => { if (P.current === t) { player.style.setProperty('--tint', c); mini.style.setProperty('--tint', c); } });
}
function updatePlayUI() {
  const playing = !M.paused;
  document.body.classList.toggle('is-playing', playing);
  player.classList.toggle('playing', playing);
  $('#pl-play use').setAttribute('href', playing ? '#i-pause' : '#i-play');
  $('#mini-play use').setAttribute('href', playing ? '#i-pause' : '#i-play');
  $('#pl-play').setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
  $$('.big-play[data-ref]').forEach(b => b.querySelector('use').setAttribute('href', playing && b.dataset.ref === P.ref ? '#i-pause' : '#i-play'));
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  if (M.mode === 'yt') placeYT();
}
function updateFavUI() {
  const on = P.current && isFav(P.current.id);
  for (const b of [$('#pl-fav'), $('#mini-fav')]) {
    b.querySelector('use').setAttribute('href', on ? '#i-heart-fill' : '#i-heart');
    b.classList.toggle('fav-on', !!on);
  }
}
function updateModeUI() {
  const pod = P.current?.source === 'podcast';
  const sh = $('#pl-shuffle'), rp = $('#pl-repeat');
  sh.dataset.action = pod ? 'skip-back' : 'shuffle';
  rp.dataset.action = pod ? 'skip-fwd' : 'repeat';
  sh.querySelector('use').setAttribute('href', pod ? '#i-back15' : '#i-shuffle');
  rp.querySelector('use').setAttribute('href', pod ? '#i-fwd30' : (P.repeat === 'one' ? '#i-repeat1' : '#i-repeat'));
  sh.setAttribute('aria-label', pod ? 'Retroceder 15 segundos' : 'Aleatorio');
  rp.setAttribute('aria-label', pod ? 'Avanzar 30 segundos' : 'Repetir');
  sh.classList.toggle('on', !pod && P.shuffle);
  rp.classList.toggle('on', !pod && P.repeat !== 'off');
  $('#pl-rate').hidden = !pod;
  $('#pl-rate span').textContent = String(P.rate).replace('.', ',') + '×';
  setSessionHandlers(pod);
}
function markPlaying() {
  const id = P.current?.id;
  $$('[data-tid]').forEach(el => el.classList.toggle('is-current', el.dataset.tid === id));
  updatePlayUI();
}
let seeking = false;
function curDur() { const d = M.duration; return isFinite(d) && d > 0 ? d : (P.preview ? 30 : P.current?.duration || 0); }
function updateProgress() {
  if (!P.current) return;
  const d = curDur(), c = M.currentTime || 0;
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
  seek.style.setProperty('--p', seek.value / 10 + '%');
  $('#pl-cur').textContent = fmtTime(curDur() * seek.value / 1000);
});
seek.addEventListener('change', () => { const d = curDur(); if (d) M.currentTime = d * seek.value / 1000; seeking = false; });
const vol = $('#pl-vol');
vol.addEventListener('input', () => { audio.volume = vol.value / 100; try { YTP.player?.setVolume(+vol.value); } catch { } vol.style.setProperty('--p', vol.value + '%'); });
vol.style.setProperty('--p', '100%');

M.on('playing', () => { setLoading(false); P.errors = 0; updatePlayUI(); });
M.on('pause', () => { updatePlayUI(); saveQueue(true); saveEpisode(); });
M.on('play', updatePlayUI);
M.on('waiting', () => setLoading(true));
M.on('canplay', () => setLoading(false));
M.on('timeupdate', () => {
  updateProgress(); saveQueue(); saveEpisode();
  if (P.sleepAt && Date.now() >= P.sleepAt) { P.sleepAt = 0; M.pause(); updateSleepUI(); toast('Temporizador: música pausada'); }
  if (M.mode === 'a' && 'mediaSession' in navigator && navigator.mediaSession.setPositionState && isFinite(audio.duration) && audio.duration > 0) {
    if (Date.now() - (updateProgress.ms || 0) > 4000) {
      updateProgress.ms = Date.now();
      try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate || 1 }); } catch { }
    }
  }
});
M.on('loadedmetadata', updateProgress);
M.on('ended', () => {
  saveEpisode(true);
  if (P.sleepEnd) { P.sleepEnd = false; updateSleepUI(); toast('Temporizador: música pausada'); updatePlayUI(); return; }
  if (P.repeat === 'one' && P.current?.source !== 'podcast') { M.currentTime = 0; M.play(); return; }
  next(true);
});
M.on('error', () => {
  if (!P.current) return;
  if (M.mode === 'a' && !audio.src) return;
  setLoading(false);
  if (M.mode === 'yt') {
    const alt = YTS.nextAlt(P.current);
    if (alt) { YTP.start(alt, 0, true); return; }
    toast('Este vídeo no se puede reproducir aquí. Suena una muestra.');
    playPreview(P.current, true);
    return;
  }
  P.errors++;
  if (!navigator.onLine && !localSrc(P.current)) { toast('Sin conexión. Esto necesita internet.'); updatePlayUI(); return; }
  if (P.errors >= 3 || P.queue.length < 2) { toast('No se ha podido reproducir. Prueba otra.'); updatePlayUI(); return; }
  toast('No se ha podido reproducir. Pasando a la siguiente.');
  setTimeout(() => next(true), 900);
});

// Pantalla de bloqueo y centro de control
function updateMediaSession() {
  if (!('mediaSession' in navigator) || !P.current) return;
  const t = P.current, art = coverOf(t);
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist || '', album: t.album || 'Onda',
      artwork: art ? [{ src: art, sizes: '600x600' }] : [{ src: new URL('icons/icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }],
    });
  } catch { }
}
let sessionPod = null;
function setSessionHandlers(pod) {
  if (!('mediaSession' in navigator) || sessionPod === pod) return;
  sessionPod = pod;
  const ms = navigator.mediaSession;
  const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch { } };
  set('play', () => M.play());
  set('pause', () => M.pause());
  set('stop', () => M.pause());
  set('seekto', d => { if (d.seekTime != null) M.currentTime = d.seekTime; });
  if (pod) {
    set('previoustrack', null); set('nexttrack', null);
    set('seekbackward', () => skip(-15)); set('seekforward', () => skip(30));
  } else {
    set('seekbackward', null); set('seekforward', null);
    set('previoustrack', prev); set('nexttrack', () => next(false));
  }
}
setSessionHandlers(false);

function openPlayer() {
  if (!P.current) return;
  player.classList.add('open'); player.setAttribute('aria-hidden', 'false');
  document.body.classList.add('lock');
  followYT(650);
}
function closePlayer() {
  player.classList.remove('open'); player.setAttribute('aria-hidden', 'true');
  player.style.transform = '';
  document.body.classList.remove('lock');
  followYT(650);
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
// temporizador
function updateSleepUI() {
  const on = P.sleepAt || P.sleepEnd;
  const b = $('#pl-sleep');
  b.classList.toggle('on', !!on);
  b.querySelector('span').textContent = P.sleepEnd ? 'Al acabar' : P.sleepAt ? fmtTime((P.sleepAt - Date.now()) / 1000) : 'Temporizador';
}
setInterval(() => { if (P.sleepAt) updateSleepUI(); }, 1000);

const sheetHead = t => `<div class="sheet-head">${coverHTML(t)}<div><strong>${esc(t.title)}</strong><span>${esc(t.artist || '')}</span></div></div>`;
function trackMenu(t, ctx = {}) {
  const fav = isFav(t.id);
  const dl = state.dlMap.get(t.id);
  const pod = t.source === 'podcast';
  const ep = state.epPos[t.id];
  menuSheet(sheetHead(t), [
    { icon: fav ? 'heart-fill' : 'heart', label: fav ? 'Quitar de Me gusta' : 'Me gusta', run: () => { toggleFav(t); refresh(); } },
    { icon: 'listadd', label: 'Añadir a una lista', run: () => addToPlaylistSheet([t]) },
    { icon: 'queue', label: 'Reproducir a continuación', run: () => { addNext(t); toast('Sonará a continuación'); } },
    { icon: 'plus', label: 'Añadir a la cola', run: () => { addToQueue(t); toast('Añadido a la cola'); } },
    t.artistId && { icon: 'person', label: 'Ver artista', run: () => { closePlayer(); go('artist', { id: t.artistId }); } },
    t.albumId && ctx.ref !== 'album:' + t.albumId && { icon: 'album', label: 'Ver álbum', run: () => { closePlayer(); go('album', { id: t.albumId }); } },
    pod && ctx.ref !== 'pod:' + t.podId && { icon: 'mic', label: 'Ver podcast', run: () => { closePlayer(); go('podcast', { id: t.podId }); } },
    pod && t.desc && { icon: 'note', label: 'Descripción del episodio', run: () => openSheet(`<h3>${esc(t.title)}</h3><p class="note" style="white-space:pre-line">${esc(t.desc)}</p>`) },
    pod && { icon: ep?.d ? 'close' : 'check', label: ep?.d ? 'Marcar como no escuchado' : 'Marcar como escuchado', run: () => { state.epPos[t.id] = { p: 0, d: ep?.d ? 0 : 1, at: now() }; persist('epPos'); refresh(); } },
    pod && !dl && { icon: 'download', label: 'Guardar sin conexión', run: () => download(t) },
    dl && { icon: 'trash', label: 'Quitar descarga', run: () => removeLocal(dl) },
    t.source === 'am' && { icon: 'link', label: 'Abrir en Apple Music', run: () => window.open(`https://music.apple.com/es/song/${t.amId}`, '_blank', 'noopener') },
    ctx.playlist && { icon: 'close', label: 'Quitar de esta lista', run: () => removeFromPlaylist(ctx.playlist, t.id) },
    t.source === 'local' && { icon: 'trash', label: 'Eliminar del dispositivo', danger: true, run: () => removeLocal(t.localId) },
  ]);
}
function addToPlaylistSheet(tracks) {
  menuSheet('<h3>Añadir a una lista</h3>', [
    { icon: 'plus', label: 'Nueva lista', run: async () => { const p = await createPlaylist(); if (p) addTracksTo(p, tracks); } },
    ...state.playlists.map(p => ({ icon: 'listadd', label: p.name, sub: plural(p.tracks.length, 'canción', 'canciones'), run: () => addTracksTo(p, tracks) })),
  ]);
}
function addTracksTo(p, tracks) {
  const ids = new Set(p.tracks.map(t => t.id));
  const add = tracks.filter(t => !ids.has(t.id)).map(slim);
  p.tracks.push(...add); p._at = now();
  persist('playlists');
  toast(add.length ? `Añadido a «${p.name}»` : `Ya estaba en «${p.name}»`);
  refresh();
}
async function createPlaylist() {
  const name = await askText({ title: 'Nueva lista', placeholder: 'Mi lista nº ' + (state.playlists.length + 1), ok: 'Crear' });
  if (!name) return null;
  const p = { id: uid(), name, tracks: [], created: now(), _at: now() };
  state.playlists.unshift(p);
  persist('playlists');
  refresh();
  return p;
}
function removeFromPlaylist(id, tid) {
  const p = state.playlists.find(x => x.id === id);
  if (!p) return;
  p.tracks = p.tracks.filter(t => t.id !== tid); p._at = now();
  persist('playlists'); toast('Quitada de la lista'); refresh();
}
function playlistMenu(id) {
  const p = state.playlists.find(x => x.id === id);
  if (!p) return;
  menuSheet(`<h3>${esc(p.name)}</h3>`, [
    { icon: 'edit', label: 'Cambiar nombre', run: async () => { const n = await askText({ title: 'Cambiar nombre', value: p.name }); if (n) { p.name = n; p._at = now(); persist('playlists'); refresh(); } } },
    p.tracks.length && { icon: 'queue', label: 'Añadir a la cola', run: () => { p.tracks.forEach(addToQueue); toast('Lista añadida a la cola'); } },
    { icon: 'trash', label: 'Eliminar lista', danger: true, run: async () => { if (await confirmSheet('¿Eliminar la lista?', `«${p.name}» se borrará en todos tus dispositivos. Las canciones no se borran.`)) { state.playlists = state.playlists.filter(x => x.id !== id); markDeleted('pl', id); persist('playlists'); toast('Lista eliminada'); back(); } } },
  ]);
}
function queueSheet() {
  const up = P.order.slice(P.pos + 1).map(i => P.queue[i]).filter(Boolean);
  const cur = P.current;
  const c = reg(up, P.from);
  const s = openSheet(`<h3>Ahora suena</h3>${cur ? `<ol class="tracks">${trackRow(cur, reg([cur], P.from), 0)}</ol>` : ''}
    <div class="section-h" style="margin-top:14px"><h3>A continuación</h3>${up.length ? '<button class="chip" id="q-clear">Vaciar</button>' : ''}</div>
    ${up.length ? `<ol class="tracks">${up.slice(0, 100).map((t, i) => trackRow(t, c, i).replace('data-action="play"', `data-action="q-jump" data-k="${i}"`).replace('data-action="more"', `data-action="q-remove" data-k="${i}"`).replace('#i-more', '#i-close')).join('')}</ol>` : '<p class="note">No hay nada más en la cola.</p>'}`);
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
    toast(min ? `Se pausará en ${min} minutos` : end ? 'Se pausará al terminar' : 'Temporizador desactivado');
  };
  menuSheet('<h3>Temporizador</h3>', [
    { icon: 'moon', label: '15 minutos', run: () => set(15) },
    { icon: 'moon', label: '30 minutos', run: () => set(30) },
    { icon: 'moon', label: '45 minutos', run: () => set(45) },
    { icon: 'moon', label: '1 hora', run: () => set(60) },
    { icon: 'note', label: 'Al terminar lo que suena', run: () => set(0, true) },
    (P.sleepAt || P.sleepEnd) && { icon: 'close', label: 'Desactivar', run: () => set(0) },
  ]);
}

// ---------- ajustes ----------
function settingsSheet() {
  const key = state.settings.ytKey;
  const s = openSheet(`<h3>Ajustes</h3>
    <div class="setting"><label>Apariencia</label><div class="seg" id="theme-seg">${[['dark', 'Oscuro'], ['light', 'Claro'], ['auto', 'Automático']].map(([k, n]) => `<button data-t="${k}" class="${state.settings.theme === k ? 'is-on' : ''}">${n}</button>`).join('')}</div></div>
    <div class="setting"><label for="yt-in">Canciones completas (YouTube)</label>
      <p class="note">${ytKey() ? `${ic('check')} Activado. Las canciones suenan completas con el reproductor oficial de YouTube.` : 'Ahora suenan muestras de 30 segundos. Pega aquí tu clave gratuita de YouTube para escuchar las canciones completas.'}</p>
      <input class="field" id="yt-in" placeholder="Clave de YouTube (AIza…)" value="${esc(key)}" autocomplete="off" autocapitalize="off" spellcheck="false">
      <div><button class="btn ghost" id="yt-save">Guardar clave</button></div></div>
    <div class="setting"><label>Sincronizar con otros dispositivos</label>
      <p class="note">${state.settings.syncId ? `Activado. Última vez: ${state.settings.lastSync ? new Date(state.settings.lastSync).toLocaleString('es-ES') : 'todavía no'}.` : 'Desactivado.'}</p>
      <div><button class="btn ghost" id="st-sync">${state.settings.syncId ? 'Ver o cambiar' : 'Activar'}</button></div></div>
    <div class="setting"><label>De dónde sale todo</label>
      <p class="note">El catálogo de canciones, álbumes y podcasts es el de Apple (iTunes Search). Las canciones completas suenan con el reproductor oficial de YouTube y, sin clave, con las muestras oficiales de 30 s. Tus listas se guardan en tu dispositivo y, si activas la sincronización, en tu espacio de Pantry.</p></div>
    <div class="setting"><label>Datos</label><div><button class="btn ghost" id="st-clear">Borrar historial y búsquedas</button></div></div>
    <p class="note">Onda 2.0</p>`);
  s.querySelector('#theme-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    state.settings.theme = b.dataset.t; persist('settings'); applyTheme();
    $$('#theme-seg button', s).forEach(x => x.classList.toggle('is-on', x === b));
  });
  s.querySelector('#yt-save').onclick = () => {
    const v = s.querySelector('#yt-in').value.trim();
    if (v && !/^AIza[\w-]{30,}$/.test(v)) { toast('Esa clave no parece correcta. Debe empezar por «AIza».'); return; }
    state.settings.ytKey = v; persist('settings');
    if (ytKey()) YTP.load().catch(() => { });
    toast(v ? 'Clave guardada. Ya puedes escuchar canciones completas.' : 'Clave borrada');
    s.close(); refresh();
  };
  s.querySelector('#st-sync').onclick = () => { s.close().then(syncSheet); };
  s.querySelector('#st-clear').onclick = () => { state.recent = []; state.searches = []; persist('recent'); persist('searches'); toast('Historial borrado'); s.close(); refresh(); };
}
function syncSheet() {
  const id = state.settings.syncId;
  const s = openSheet(`<h3>Sincronizar</h3>
    <p class="note">Tus listas, Me gusta, álbumes, podcasts y por dónde vas en cada episodio se copian entre el PC y el móvil. Usa el mismo código en todos tus dispositivos.</p>
    ${id ? '' : `<ol class="steps">
      <li>Abre <a href="https://getpantry.cloud" target="_blank" rel="noopener">getpantry.cloud</a>, escribe tu nombre y tu email y pulsa <strong>Create</strong>. Es gratis.</li>
      <li>Copia el <strong>PantryID</strong> que te aparece (también te llega por email).</li>
      <li>Pégalo aquí abajo y pulsa <strong>Conectar</strong>. Haz lo mismo en tu otro dispositivo.</li></ol>`}
    <input class="field" id="sync-in" placeholder="Tu código (PantryID)" value="${esc(id)}" autocomplete="off" autocapitalize="off" spellcheck="false">
    <div class="sheet-actions">${id ? '<button class="btn ghost" id="sync-off">Desconectar</button><button class="btn ghost" id="sync-now">Sincronizar ahora</button>' : ''}<button class="btn accent" id="sync-go">Conectar</button></div>`);
  s.querySelector('#sync-go').onclick = async () => {
    const v = s.querySelector('#sync-in').value.trim();
    if (!/^[0-9a-f-]{30,40}$/i.test(v)) { toast('Ese código no parece correcto. Cópialo tal cual de Pantry.'); return; }
    state.settings.syncId = v; persist('settings');
    s.close();
    toast('Conectando…', 8000);
    try {
      const r = await fetch(Sync.url().replace(/\/basket\/onda$/, ''), { cache: 'no-store' });
      if (!r.ok) throw new Error();
      await Sync.run();
      toast(Sync.error ? 'No se ha podido sincronizar. Inténtalo más tarde.' : 'Sincronización activada');
      refresh();
    } catch { state.settings.syncId = ''; persist('settings'); toast('No encuentro ese código en Pantry. Revísalo.'); }
  };
  s.querySelector('#sync-now')?.addEventListener('click', () => { s.close(); Sync.run(true); });
  s.querySelector('#sync-off')?.addEventListener('click', () => { state.settings.syncId = ''; persist('settings'); s.close(); toast('Este dispositivo ya no se sincroniza'); refresh(); });
}
function applyTheme() {
  const t = state.settings.theme;
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $$('meta[name="theme-color"]').forEach(m => { m.setAttribute('content', dark ? '#000000' : '#F3F3F3'); m.removeAttribute('media'); });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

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
  toast(ok ? plural(ok, 'canción importada', 'canciones importadas') : 'No se han podido importar los archivos');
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

async function download(t) {
  if (!navigator.onLine) { toast('Necesitas conexión para guardar'); return; }
  toast('Guardando en el dispositivo…', 120000);
  try {
    const r = await fetch(t.src);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    let coverBlob = null;
    try { const c = await fetch(t.cover); if (c.ok) coverBlob = await c.blob(); } catch { }
    const rec = { id: uid(), kind: 'download', blob, coverBlob, added: Date.now(), title: t.title, artist: t.artist, album: t.album, duration: t.duration, track: slim(t) };
    await db.put(rec);
    state.files.unshift(rec); indexLocal(rec);
    toast('Guardado. Ya puedes escucharlo sin conexión.');
    refresh();
  } catch (e) {
    console.warn(e);
    toast('Este podcast no permite guardar episodios. Puedes escucharlo con conexión.');
  }
}
async function removeLocal(localId) {
  const rec = state.files.find(r => r.id === localId);
  if (!rec) return;
  if (rec.kind === 'import' && !(await confirmSheet('¿Eliminar del dispositivo?', `«${rec.title}» se borrará de Onda.`))) return;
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

// ---------- acciones ----------
async function playAlbum(id, shuffle = false) {
  toast('Cargando álbum…', 8000);
  try {
    const a = await AM.albumFull(id);
    if (!a.tracks.length) { toast('Este álbum no tiene canciones disponibles'); return; }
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
    if (P.current && t && P.current.id === t.id && !P.needsLoad) { togglePlay(); return; }
    playList(c.tracks, +el.dataset.i, { from: c.from, ref: c.ref });
  },
  'play-ctx': el => {
    const c = ctxOf(el); if (!c || !c.tracks.length) return;
    if (el.dataset.shuffle) { playList(c.tracks, 0, { shuffle: true, from: c.from, ref: c.ref }); return; }
    if (P.ref && P.ref === c.ref && P.current) { togglePlay(); return; }
    playList(c.tracks, 0, { shuffle: false, from: c.from, ref: c.ref });
  },
  'more': el => { const c = ctxOf(el); const t = trackOf(el); if (t) trackMenu(t, c); },
  'open-album': el => { closePlayer(); go('album', { id: el.dataset.id }); },
  'open-artist': el => { if (!el.dataset.id || el.dataset.id === 'undefined') return; closePlayer(); go('artist', { id: el.dataset.id }); },
  'open-podcast': el => go('podcast', { id: el.dataset.id }),
  'play-album': el => playAlbum(el.dataset.id),
  'open-genre': el => go('chart', { genre: el.dataset.id }),
  'open-chart': () => go('chart', {}),
  'open-playlist': el => go('playlist', { id: el.dataset.id }),
  'open-collection': el => go('collection', { kind: el.dataset.kind }),
  'playlist-more': el => playlistMenu(el.dataset.id),
  'album-more': el => {
    const c = ctxOf(el); if (!c) return;
    menuSheet(`<h3>${esc(c.from)}</h3>`, [
      { icon: 'listadd', label: 'Añadir todo a una lista', run: () => addToPlaylistSheet(c.tracks) },
      { icon: 'queue', label: 'Añadir a la cola', run: () => { c.tracks.forEach(addToQueue); toast('Álbum añadido a la cola'); } },
    ]);
  },
  'save-album': async el => {
    const id = String(el.dataset.id);
    if (state.albums.some(a => a.id === id)) { state.albums = state.albums.filter(a => a.id !== id); markDeleted('al', id); toast('Álbum quitado de tu biblioteca'); }
    else { const a = await AM.albumFull(id); delete state.del['al:' + id]; state.albums.unshift({ id, title: a.title, artist: a.artist, cover: a.cover, year: a.year, _at: now() }); toast('Álbum guardado en tu biblioteca'); }
    persist('albums'); refresh();
  },
  'subscribe': async el => {
    const id = String(el.dataset.id);
    if (state.pods.some(p => p.id === id)) { state.pods = state.pods.filter(p => p.id !== id); markDeleted('pod', id); toast('Ya no estás suscrito'); }
    else { const sh = await POD.full(id, 1); delete state.del['pod:' + id]; state.pods.unshift({ id, title: sh.title, author: sh.author, cover: sh.cover, _at: now() }); toast('Suscrito. Verás sus episodios nuevos en Podcasts.'); }
    persist('pods'); refresh();
  },
  'pod-genre': el => { nav.stack[nav.stack.length - 1].params.g = el.dataset.g; refresh(); },
  'lib-filter': el => { nav.stack[nav.stack.length - 1].params.f = el.dataset.f; refresh(); },
  'create-playlist': async () => { const p = await createPlaylist(); if (p) { toast(`Lista «${p.name}» creada`); go('playlist', { id: p.id }); } },
  'import': () => $('#file-input').click(),
  'settings': settingsSheet,
  'sync-sheet': syncSheet,
  'clear-searches': () => { state.searches = []; persist('searches'); render('none'); },
  'clear-recent': () => { state.recent = []; persist('recent'); refresh(); },
  'open-player': openPlayer,
  'close-player': closePlayer,
  'toggle-play': togglePlay,
  'next': () => next(false),
  'prev': prev,
  'shuffle': toggleShuffle,
  'repeat': cycleRepeat,
  'skip-back': () => skip(-15),
  'skip-fwd': () => skip(30),
  'rate': cycleRate,
  'queue': queueSheet,
  'sleep': sleepSheet,
  'fav-current': () => { toggleFav(P.current); refresh(); },
  'current-more': () => { if (P.current) trackMenu(P.current, { ref: P.ref }); },
};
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
window.addEventListener('pagehide', () => { saveQueue(true); lastEp = 0; saveEpisode(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) saveQueue(true); });
window.addEventListener('online', () => { toast('Conexión recuperada'); Sync.run(); });
window.addEventListener('offline', () => toast('Sin conexión. Lo guardado en tu dispositivo sigue disponible.', 4000));

// ---------- arranque ----------
applyTheme();
(async () => {
  render('none');
  await loadLocal();
  restoreQueue();
  if (ytKey()) setTimeout(() => YTP.load().catch(() => { }), 1500);
  Sync.run();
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
