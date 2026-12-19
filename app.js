/* Waymark — plan running routes, track runs. No build step, no account; data stays in this browser. */
(() => {
  'use strict';

  const ACCENT = '#D63A12', INK = '#111113', ME = '#0A7AFF';
  const ROUTER = 'https://routing.openstreetmap.de/';
  // What differs between running and cycling. Icons are 24-unit stroke drawings, used on screen and on the poster.
  const SPORTS = {
    run: {
      noun: 'run', Noun: 'Run', start: 'Start run', follow: 'Run this route', profile: 'routed-foot/route/v1/foot/', gpx: 'running',
      pace: true, usual: 360 / 1000, maxSpeed: 12, tokenGap: 400, reach: 25, soon: 90, now: 20,
      icon: 'M13.200 4.500a1.800 1.800 0 1 0 3.600 0a1.800 1.800 0 1 0-3.600 0M12 8.500 9.500 14l4 2.500.5 5M9.500 14 8 18l-3.500.5M7.500 10.500l4.500-2 3 2.500 3.500.5',
    },
    ride: {
      noun: 'ride', Noun: 'Ride', start: 'Start ride', follow: 'Ride this route', profile: 'routed-bike/route/v1/bike/', gpx: 'cycling',
      pace: false, usual: 1 / 5.5, maxSpeed: 28, tokenGap: 1000, reach: 40, soon: 160, now: 35,
      icon: 'M2.500 16.500a3.500 3.500 0 1 0 7 0a3.500 3.500 0 1 0-7 0M14.500 16.500a3.500 3.500 0 1 0 7 0a3.500 3.500 0 1 0-7 0M6 16.500l3.500-7h6l2.500 7M9.500 9.500l3.500 7h5M13.500 6.500h3l-1 3',
    },
  };
  const sportKey = item => item?.sport === 'ride' ? 'ride' : 'run'; // records from before cycling are runs
  const sportIcon = (key, cls = 'sport') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${SPORTS[key].icon}"/></svg>`;
  const ELEVATION = 'https://api.open-meteo.com/v1/elevation';
  const ICON_ROUTE = '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7"/>';

  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };

  /* ---------- Storage (IndexedDB) ---------- */
  const db = (() => {
    let opening;
    const open = () => opening ||= new Promise((res, rej) => {
      const r = indexedDB.open('waymark', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('routes', { keyPath: 'id' });
        r.result.createObjectStore('runs', { keyPath: 'id' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const tx = async (name, mode, fn) => {
      const d = await open();
      return new Promise((res, rej) => {
        const t = d.transaction(name, mode);
        const rq = fn(t.objectStore(name));
        t.oncomplete = () => res(rq.result);
        t.onerror = t.onabort = () => rej(t.error);
      });
    };
    return {
      all: s => tx(s, 'readonly', o => o.getAll()),
      put: (s, v) => tx(s, 'readwrite', o => o.put(v)),
      del: (s, id) => tx(s, 'readwrite', o => o.delete(id)),
    };
  })();

  /* ---------- State ---------- */
  const draft = store.get('plan', null);
  const state = {
    tab: 'plan',
    sport: store.get('sport', 'run'), // run | ride: what you're planning or about to track
    units: store.get('units', /^en-(US|GB|LR|MM)$/.test(navigator.language) ? 'mi' : 'km'),
    plan: { wps: draft?.wps || [], legs: draft?.legs || [], snap: draft?.snap ?? true, editId: draft?.editId || null, undo: [] },
    follow: null,   // { name, line, distance } — the route shown while running
    run: null,      // the run in progress
    seg: 'runs',    // History segment
    detail: null,   // { kind: 'runs' | 'routes', id }
    replay: null,   // side-by-side playback of one or two runs
    headingUp: store.get('headingUp', true), // turn the map to face the way you're going while on the Run tab
    voiceOn: store.get('voice', true),       // spoken turn cues
    tokensOn: store.get('tokens', true),   // checkpoint tokens while following a route
    loopDist: store.get('loopDist', null), // loop generator target, in the current units
    me: null,       // last GPS fix
    geo: 'idle',    // idle | finding | ready | denied | unsupported
    theme: store.get('theme', 'auto'), // auto | light | dark
  };
  const data = { routes: [], runs: [] };

  /* ---------- Theme ---------- */
  const darkMq = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => state.theme === 'dark' || (state.theme === 'auto' && darkMq.matches);
  let restyleMap = () => {}; // set once the map exists
  function applyTheme() {
    document.documentElement.dataset.theme = isDark() ? 'dark' : 'light';
    $('meta[name="theme-color"]').content = isDark() ? '#1C1C1E' : '#ffffff';
    restyleMap();
  }
  applyTheme();
  darkMq.addEventListener('change', () => { applyTheme(); render(); });

  /* ---------- Geometry and formatting ---------- */
  const rad = d => d * Math.PI / 180;
  function dist(a, b) {
    const dLat = rad(b[0] - a[0]), dLng = rad(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(h));
  }
  const lineLength = pts => pts.reduce((sum, p, i) => i ? sum + dist(pts[i - 1], p) : 0, 0);
  const unit = () => state.units === 'mi' ? { m: 1609.344, label: 'mi' } : { m: 1000, label: 'km' };
  const NBSP = ' ';

  const fmtDist = m => (m / unit().m).toFixed(2);
  const distText = m => `${fmtDist(m)}${NBSP}${unit().label}`;
  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  function fmtPace(secPerMetre) {
    const s = secPerMetre * unit().m;
    return Number.isFinite(s) && s > 0 && s < 3600 ? `${fmtDur(s)}${NBSP}/${unit().label}` : '—';
  }
  function durWords(sec) {
    const min = Math.max(1, Math.round(sec / 60));
    return min < 60 ? `${min}${NBSP}min` : `${Math.floor(min / 60)}${NBSP}h ${min % 60}${NBSP}min`;
  }
  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const fmtDay = t => dayFmt.format(t);
  const fmtTime = t => timeFmt.format(t);

  /** Runners read pace (time per mile); riders read speed. Both come from seconds per metre. */
  function fmtRate(secPerMetre, sport) {
    if (SPORTS[sport].pace) return fmtPace(secPerMetre);
    const v = (state.units === 'mi' ? 2.236936 : 3.6) / secPerMetre;
    return Number.isFinite(v) && v > 0 && v < 200 ? `${v.toFixed(1)}${NBSP}${state.units === 'mi' ? 'mph' : 'km/h'}` : '—';
  }
  const rateLabel = sport => SPORTS[sport].pace ? 'Average pace' : 'Average speed';
  function usualPace(sport) {
    const runs = data.runs.filter(r => r.distance > 500 && sportKey(r) === sport);
    const d = runs.reduce((s, r) => s + r.distance, 0), t = runs.reduce((s, r) => s + r.duration, 0);
    return d ? { pace: t / d, yours: true } : { pace: SPORTS[sport].usual, yours: false };
  }
  function estimate(m, sport = state.sport) {
    const { pace, yours } = usualPace(sport);
    return `About ${durWords(m * pace)} at ${yours ? 'your usual ' : ''}${fmtRate(pace, sport)}`;
  }

  /* ---------- Loading skeletons ---------- */
  /** A shimmering stand-in the size of what's coming. It only fades in if the wait passes a quarter of a second. */
  const skel = (w, h, extra = '') => `<span class="skel ${extra}" style="width:${w};height:${h}px" aria-hidden="true"></span>`;

  /* ---------- Elevation ---------- */
  const fmtElev = m => state.units === 'mi' ? `${Math.round(m * 3.28084)}${NBSP}ft` : `${Math.round(m)}${NBSP}m`;

  /** Up to `max` points spaced evenly along a line, ends included. */
  function sampleLine(pts, max) {
    const total = lineLength(pts);
    if (!total) return [];
    const n = Math.min(max, Math.max(2, Math.round(total / 40) + 1)), step = total / (n - 1);
    const out = [[pts[0][0], pts[0][1]]];
    let acc = 0, next = step;
    for (let i = 1; i < pts.length && out.length < n - 1; i++) {
      const a = pts[i - 1], b = pts[i], d = dist(a, b);
      while (d > 0 && acc + d >= next && out.length < n - 1) {
        const f = (next - acc) / d;
        out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
        next += step;
      }
      acc += d;
    }
    out.push([pts.at(-1)[0], pts.at(-1)[1]]);
    return out;
  }
  /** Climb and descent from a series of heights, ignoring wobble smaller than `threshold` metres. */
  function summarise(heights, threshold = 3) {
    let gain = 0, loss = 0, ref = heights[0];
    for (const h of heights) {
      const d = h - ref;
      if (d >= threshold) { gain += d; ref = h; } else if (d <= -threshold) { loss -= d; ref = h; }
    }
    return { gain, loss, min: Math.min(...heights), max: Math.max(...heights), profile: heights.map(Math.round) };
  }
  /** Ground height along a line, from a terrain model (works for planned routes and recorded runs alike). */
  async function fetchElevation(pts) {
    const sample = sampleLine(pts, 300), heights = [];
    if (sample.length < 2) throw new Error('Too short');
    for (let i = 0; i < sample.length; i += 100) {
      const part = sample.slice(i, i + 100);
      const url = `${ELEVATION}?latitude=${part.map(p => p[0].toFixed(5)).join(',')}&longitude=${part.map(p => p[1].toFixed(5)).join(',')}`;
      const json = await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json();
      if (!Array.isArray(json.elevation)) throw new Error('No elevation');
      heights.push(...json.elevation);
    }
    // The terrain model sees rooftops and treetops, so smooth it before adding up climbs.
    const smooth = heights.map((_, i) => { const w = heights.slice(Math.max(0, i - 2), i + 3); return w.reduce((a, b) => a + b, 0) / w.length; });
    return summarise(smooth, 4);
  }
  /** Fallback for a run when the terrain lookup can't be reached: the phone's own (noisier) GPS altitude. */
  function gpsElevation(run) {
    const alt = run.points.map(p => p[5]).filter(v => v != null);
    if (alt.length < 10) return null;
    const smooth = alt.map((_, i) => { const w = alt.slice(Math.max(0, i - 4), i + 5); return w.reduce((a, b) => a + b, 0) / w.length; });
    return summarise(smooth, 5);
  }
  const elevBusy = new Set(), elevFailed = new Set();
  /** Look up elevation for the open run or route once, and keep it with the record. */
  async function ensureElevation() {
    const kind = state.detail?.kind, item = currentDetail();
    if (!item || item.elev || elevBusy.has(item.id) || !navigator.onLine) return;
    elevBusy.add(item.id); elevFailed.delete(item.id);
    try {
      const elev = await fetchElevation(kind === 'routes' ? item.legs.flat() : item.points);
      const fresh = data[kind].find(x => x.id === item.id);
      if (fresh) await putItem(kind, { ...fresh, elev });
    } catch { elevFailed.add(item.id); }
    elevBusy.delete(item.id);
    if (state.tab === 'history' && state.detail?.id === item.id && !document.activeElement?.matches('.name-input, .note') && !voice?.on) render();
  }
  let planElevTimer, planElevToken = 0;
  function schedulePlanElev() {
    plan.elev = null; planElevToken++;
    clearTimeout(planElevTimer);
    planElevWaiting = plan.legs.length > 0 && navigator.onLine;
    if (plan.legs.length) planElevTimer = setTimeout(async () => {
      const token = planElevToken;
      try {
        const elev = await fetchElevation(planLine());
        if (token !== planElevToken) return;
        plan.elev = elev;
      } catch { /* offline or unreachable: the plan still works without it */ }
      if (token !== planElevToken) return;
      planElevWaiting = false;
      const el = $('#planElev'); if (el) el.innerHTML = planElevText();
    }, 900);
  }
  let planElevWaiting = false;
  /** The climb and descent cells of the plan's facts row (filled in when the heights arrive). */
  const planElevText = () => {
    const cell = (v, label) => `<div><b>${v}</b><span>${label}</span></div>`;
    const v = k => plan.elev ? fmtElev(plan.elev[k]) : planElevWaiting ? skel('44px', 18) : '—';
    return cell(v('gain'), 'Climb') + cell(v('loss'), 'Descent');
  };
  function profileSvg(e) {
    const h = e.profile, lo = Math.min(...h), range = Math.max(...h) - lo;
    const span = Math.max(20, range), pad = (span - range) / 2; // a flat route should look flat, and sit mid-chart
    const pts = h.map((v, i) => `${(i / (h.length - 1) * 300).toFixed(1)},${(60 - (v - lo + pad) / span * 52).toFixed(1)}`);
    return `<figure class="profile-wrap">
      <svg class="profile" viewBox="0 0 300 64" preserveAspectRatio="none" role="img" aria-label="Elevation along the route">
        <path class="area" d="M0,64 L${pts.join(' L')} L300,64 Z"/><path class="line" d="M${pts.join(' L')}"/></svg>
      <figcaption class="foot"><span>Low ${fmtElev(e.min)}</span><span>High ${fmtElev(e.max)}</span></figcaption></figure>`;
  }
  function elevBlock(item) {
    const noLookup = elevFailed.has(item.id) || !navigator.onLine;
    const e = item.elev || (noLookup && state.detail.kind === 'runs' ? gpsElevation(item) : null);
    return `
      <div class="row"><span class="muted">Climb</span><span class="value">${e ? fmtElev(e.gain) : noLookup ? '—' : skel('52px', 18)}</span></div>
      <div class="row"><span class="muted">Descent</span><span class="value">${e ? fmtElev(e.loss) : noLookup ? '—' : skel('52px', 18)}</span></div>
      ${e ? profileSvg(e) : noLookup ? '' : `<div class="profile-wrap" aria-label="Loading elevation">${skel('100%', 64, 'skel-block')}<div class="skel-caption">${skel('64px', 14)}${skel('64px', 14)}</div></div>`}`;
  }

  /* ---------- Map ----------
     A vector map (MapLibre) in Waymark's own style (mapstyle.js). The app keeps points as [lat, lng];
     the map wants [lng, lat], so everything crosses through ll2(). Routes and dots live in the map's
     own style as data, which is why they survive a theme change; anything with a face (tokens, your
     position, distance markers, draggable points) is an HTML marker. */
  const ll2 = p => [p[1], p[0]];
  const pair = p => [p[0], p[1]];
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wrapEl = $('.mapwrap');
  const phone = matchMedia('(max-width: 899px)');
  const fc = features => ({ type: 'FeatureCollection', features });
  // The last view is remembered. (An older version stored zoom on a different scale, one level higher.)
  const oldView = store.get('view', null);
  const startView = store.get('view2', null) || (oldView ? { c: oldView.c, z: oldView.z - 1 } : { c: [25, 0], z: 1 });

  /** A set of drawings that belong to one tab: lines and dots as map data, plus HTML markers. */
  class Group {
    constructor(name, shown = false) { this.name = name; this.shown = shown; this.lines = []; this.dots = []; this.markers = []; this.queued = false; }
    clear() { this.lines = []; this.dots = []; for (const m of this.markers) m.remove(); this.markers = []; this.sync(); }
    clearLayers() { this.clear(); }
    line(pts, kind) {
      const h = { kind, coords: pts.map(ll2), upTo: null, group: this, addLatLng: p => { h.coords.push(ll2(p)); this.sync(); } };
      this.lines.push(h); this.sync();
      return h;
    }
    dot(ll, style) { this.dots.push({ at: ll2(ll), ...style }); this.sync(); }
    marker(ll, html, o = {}) {
      const el = document.createElement('div');
      el.className = `pin ${o.className || ''}`; el.innerHTML = html;
      if (o.size) { el.style.width = `${o.size[0]}px`; el.style.height = `${o.size[1]}px`; }
      if (!o.draggable) el.style.pointerEvents = 'none';   // taps go through to the map
      const m = new maplibregl.Marker({ element: el, draggable: !!o.draggable }).setLngLat(ll2(ll));
      if (o.z != null) el.style.zIndex = o.z;
      if (this.shown) m.addTo(map);
      this.markers.push(m);
      return m;
    }
    show(on) { if (on === this.shown) return; this.shown = on; for (const m of this.markers) on ? m.addTo(map) : m.remove(); this.sync(); }
    /** What this group puts in the map's data right now (nothing while its tab is hidden). */
    entries() {
      const lines = this.shown ? this.lines.filter(h => h.coords.length > 1).map(h => ({ type: 'Feature', properties: { kind: h.kind }, geometry: { type: 'LineString', coordinates: h.upTo ? h.coords.slice(0, h.upTo) : h.coords } })) : [];
      const dots = this.shown ? this.dots.map(d => ({ type: 'Feature', properties: { r: d.r, c: d.c, s: d.s, sw: d.sw }, geometry: { type: 'Point', coordinates: d.at } })) : [];
      return [[`${this.name}-lines`, fc(lines)], [`${this.name}-dots`, fc(dots)]];
    }
    push() { for (const [id, data] of this.entries()) map.getSource(id)?.setData(data); }
    sync() { if (this.queued) return; this.queued = true; queueMicrotask(() => { this.queued = false; this.push(); }); } // many changes, one redraw
  }
  const layers = { plan: new Group('plan'), run: new Group('run'), history: new Group('history') };
  const waitLayer = new Group('wait', true); // a tapped point while its path is being found

  // You: a dot with a wedge showing the way you're moving, and a soft disc for how sure the GPS is.
  const meEl = Object.assign(document.createElement('div'), { className: 'me', innerHTML: '<i hidden></i><b></b>' });
  let meAt = null, meOnMap = false, meRaf = 0;
  const meData = () => fc(meAt && state.me ? [{ type: 'Feature', properties: { k: state.me.acc / (78271.517 * Math.cos(rad(meAt[0]))) }, geometry: { type: 'Point', coordinates: ll2(meAt) } }] : []);

  const map = new maplibregl.Map({
    container: 'map', style: waymarkStyle(isDark()), center: ll2(startView.c), zoom: startView.z,
    attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0, fadeDuration: 150,
  });
  map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation();   // the map only turns for heading-up
  if (!phone.matches) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  const meMarker = new maplibregl.Marker({ element: meEl, rotationAlignment: 'map' });
  const allData = () => ({ ...Object.fromEntries([...Object.values(layers), waitLayer].flatMap(g => g.entries())), me: meData() });
  restyleMap = () => map.setStyle(waymarkStyle(isDark(), allData()));
  // The map credit is a quiet line of text in the corner (#credit); a tap anywhere else closes its details.
  document.addEventListener('pointerdown', e => { const c = $('#credit'); if (c.open && !c.contains(e.target)) c.open = false; });
  map.on('load', () => { $('.mapwrap').classList.remove('map-loading'); for (const g of [...Object.values(layers), waitLayer]) g.push(); pushMe(); });
  map.on('moveend', () => { const c = map.getCenter(); store.set('view2', { c: [c.lat, c.lng], z: map.getZoom() }); });
  map.on('error', e => console.error('Map:', e.error?.message || e.error || e));
  let followMe = false;
  map.on('dragstart', () => { followMe = false; }); // dragging hands the map back to you; it stays as it is until you tap locate

  function pushMe() {
    if (!meAt) return;
    meMarker.setLngLat(ll2(meAt));
    if (!meOnMap) { meMarker.addTo(map); meOnMap = true; }
    map.getSource('me')?.setData(meData());
  }
  /** Glide your dot from the last fix to this one, so it travels instead of hopping. */
  function moveMe(ll) {
    cancelAnimationFrame(meRaf);
    if (!meAt || calm() || dist(meAt, ll) > 300) { meAt = ll; return pushMe(); }
    const from = meAt, began = performance.now();
    const step = now => {
      const t = Math.min(1, (now - began) / 950);
      meAt = [from[0] + (ll[0] - from[0]) * t, from[1] + (ll[1] - from[1]) * t];
      pushMe();
      if (t < 1) meRaf = requestAnimationFrame(step);
    };
    meRaf = requestAnimationFrame(step);
  }

  /** A route line. "under" is a route shown beneath your own line; anything else is your line, gold to orange. */
  function drawLine(group, pts, o = {}) {
    if (pts.length < 2) return [];
    return [group.line(pts, o.dash ? 'dash' : o.under ? 'under' : 'route')];
  }
  /** Make freshly drawn lines sweep in from their start. */
  function drawIn(lines) {
    if (calm() || !lines.length) return lines;
    const began = performance.now();
    for (const h of lines) h.upTo = 2;
    const step = now => {
      const t = Math.min(1, (now - began) / 850), eased = 1 - (1 - t) ** 3;
      for (const h of lines) { h.upTo = t < 1 ? Math.max(2, Math.ceil(h.coords.length * eased)) : null; h.group.sync(); }
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return lines;
  }
  function dot(group, ll, kind) {
    group.dot(ll, {
      start: { r: 7, c: INK, s: '#fff', sw: 3 },
      end: { r: 7, c: '#fff', s: ACCENT, sw: 4 },
      mid: { r: 4, c: '#fff', s: INK, sw: 2 },
    }[kind]);
  }
  function unitMarks(group, pts) {
    const step = unit().m;
    let acc = 0, next = step, n = 1;
    for (let i = 1; i < pts.length && n <= 200; i++) {
      const d = dist(pts[i - 1], pts[i]);
      while (d > 0 && acc + d >= next) {
        const f = (next - acc) / d, a = pts[i - 1], b = pts[i];
        group.marker([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], `<span class="mark dist">${n}<i>${unit().label}</i></span>`); // a small distance tag, so it can't be mistaken for a point or a token
        n++; next += step;
      }
      acc += d;
    }
  }
  const segments = points => {
    const out = [];
    for (const p of points) (out[p[3]] ||= []).push(p);
    return out.filter(Boolean);
  };

  /* ---------- Camera: the panel, heading-up ---------- */
  const bearingTo = (a, b) => {
    const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
    const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  };
  const turnBetween = (from, to) => ((to - from + 540) % 360) - 180; // signed change of direction, -180..180
  let heading = null, headAnchor = null;

  /** The way you're moving: the phone's GPS course when it has one, else the line from where you were 10 m ago. */
  function updateHeading(pos, ll) {
    let h = null;
    if (Number.isFinite(pos.coords.heading) && pos.coords.speed > 0.8) h = pos.coords.heading;
    else if (headAnchor && dist(headAnchor, ll) >= 10) h = bearingTo(headAnchor, ll);
    if (!headAnchor || dist(headAnchor, ll) >= 10) headAnchor = ll;
    if (h != null) heading = heading == null ? h : (heading + turnBetween(heading, h) * 0.6 + 360) % 360;
  }
  const rotating = () => state.headingUp && state.tab === 'run' && heading != null && followMe;

  /* On a phone the panel covers the bottom of the map. The map is told about it as padding, so "centre"
     means the middle of what you can see; in heading-up there is extra padding on top, which puts you
     below the middle with more of what's ahead in view. */
  let sheetTarget = 0; // the panel's height once any resize animation has finished
  const coveredBy = () => phone.matches ? (sheetTarget || $('.sheet').offsetHeight) : 0;
  function padding() {
    const covered = coveredBy();
    return { top: rotating() ? Math.round((wrapEl.clientHeight - covered) * 0.36) : 0, bottom: covered, left: 0, right: 0 };
  }
  /** Which way is up: your heading in heading-up, north otherwise. A map you dragged mid-run keeps its angle. */
  const bearingWanted = () => rotating() ? heading : state.headingUp && state.tab === 'run' && state.run && heading != null ? map.getBearing() : 0;
  /** Move the camera, always with the right padding and bearing for the moment. */
  function camera(extra = {}, duration = 460) {
    map.easeTo({ padding: padding(), bearing: bearingWanted(), duration: calm() ? 0 : duration, ...extra });
  }
  let cameraKey = '', fitWanted = null, fitTimer = 0;
  const cameraState = () => JSON.stringify([padding(), rotating() ? Math.round(heading / 3) : Math.round(bearingWanted())]);
  /** Re-apply padding and bearing when the panel or the mode changed (and only then, so it never fights a gesture). */
  function layoutMap() {
    document.body.classList.toggle('heading-up', rotating());
    $('#compass')?.setAttribute('aria-pressed', state.headingUp);
    if (fitWanted) return;                 // a fit is about to place the camera; don't cut across it
    const key = cameraState();
    if (key === cameraKey) return;
    cameraKey = key;
    camera();
  }
  /** Go to a point, zooming in to at least `zoom` if given. */
  function goTo(ll, zoom, duration = 600) {
    fitWanted = null; clearTimeout(fitTimer);
    camera({ center: ll2(ll), ...(zoom ? { zoom: Math.max(map.getZoom(), zoom) } : {}) }, duration);
    cameraKey = cameraState();
  }
  /**
   * Show all of these points. It waits a beat, so that when a screen change both resizes the panel and asks
   * for a fit, the fit is measured against the panel's new height and nothing interrupts it.
   */
  function fitTo(pts) {
    if (!pts.length) return;
    fitWanted = pts.map(pair);
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => {
      const points = fitWanted; fitWanted = null;
      if (!points) return;
      if (points.length === 1) return goTo(points[0], 14);
      const box = new maplibregl.LngLatBounds();
      for (const p of points) box.extend(ll2(p));
      // The map already knows the panel covers its bottom (its padding); this adds room for the top buttons
      // and the chips above the panel. The padding is set first so the fit is measured against it.
      map.setPadding(padding());
      map.fitBounds(box, { padding: { top: 84, bottom: 96, left: 44, right: 44 }, maxZoom: 16, bearing: 0, duration: calm() ? 0 : 650 });
      cameraKey = cameraState();
    }, 40);
  }
  const inView = ll => map.getBounds().contains(ll2(ll));

  /* ---------- Turn cues ---------- */
  let guide = null;
  /** The followed route as points every 10 m, with the places where it changes direction by 40° or more. */
  function buildGuide(line) {
    const pts = [{ ll: [line[0][0], line[0][1]], d: 0 }];
    let acc = 0, next = 10;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], d = dist(a, b);
      while (d > 0 && acc + d >= next) {
        const f = (next - acc) / d;
        pts.push({ ll: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], d: next });
        next += 10;
      }
      acc += d;
    }
    const turns = [], ang = i => Math.abs(pts[i].ang || 0);
    for (let i = 3; i < pts.length - 3; i++) pts[i].ang = turnBetween(bearingTo(pts[i - 3].ll, pts[i].ll), bearingTo(pts[i].ll, pts[i + 3].ll));
    for (let i = 3; i < pts.length - 3; i++) {
      if (ang(i) < 40 || ang(i) < ang(i - 1) || ang(i) <= ang(i + 1)) continue; // keep the sharpest point of each bend
      const prev = turns.at(-1);
      if (prev && pts[i].d - prev.d < 30) { if (ang(i) > Math.abs(prev.ang)) turns[turns.length - 1] = { d: pts[i].d, ang: pts[i].ang }; }
      else turns.push({ d: pts[i].d, ang: pts[i].ang });
    }
    return { pts, turns, total: acc, prog: 0, off: false, said: new Set() };
  }
  /** Find how far along the route you are. Looks just ahead first, so loops and out-and-backs don't jump. */
  function advanceGuide(g, ll) {
    let best = null;
    const scan = (lo, hi) => { for (const p of g.pts) { if (p.d < lo || p.d > hi) continue; const dd = dist(p.ll, ll); if (!best || dd < best.dd) best = { dd, d: p.d }; } };
    scan(g.prog - 30, g.prog + 200);
    if (!best || best.dd > 40) { best = null; scan(0, g.total); }
    g.off = !best || best.dd > 40;
    if (!g.off) g.prog = best.d;
  }
  const turnName = a => Math.abs(a) > 165 ? 'Turn around' : `${Math.abs(a) < 65 ? 'Bear' : Math.abs(a) < 125 ? 'Turn' : 'Sharp'} ${a < 0 ? 'left' : 'right'}`;
  function cueDist(m, spoken) {
    if (state.units === 'mi') {
      if (m < 300) { const ft = Math.max(50, Math.round(m * 3.28084 / 50) * 50); return spoken ? `${ft} feet` : `${ft}${NBSP}ft`; }
      const mi = (m / 1609.344).toFixed(1); return spoken ? `${mi} miles` : `${mi}${NBSP}mi`;
    }
    if (m < 1000) { const r = Math.max(10, Math.round(m / 10) * 10); return spoken ? `${r} metres` : `${r}${NBSP}m`; }
    const km = (m / 1000).toFixed(1); return spoken ? `${km} kilometres` : `${km}${NBSP}km`;
  }
  function speak(text) {
    if (!state.voiceOn || !('speechSynthesis' in window)) return;
    try { speechSynthesis.cancel(); speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(text), { rate: 1.05 })); } catch { /* no voice */ }
  }
  const sayOnce = (g, key, text, buzz) => { if (g.said.has(key)) return; g.said.add(key); speak(text); if (buzz) navigator.vibrate?.(buzz); };
  /** What to do next, as words and an arrow, and speak it at the right moments. */
  function updateCue() {
    const el = $('#cue'), r = state.run, g = guide;
    const show = r && !r.paused && g && state.tab === 'run';
    let text = '', angle = null;
    if (show) {
      const left = g.total - g.prog, turn = g.turns.find(t => t.d > g.prog - 5);
      if (g.off) { text = 'Off route'; sayOnce(g, 'off', 'Off route', [300]); }
      else {
        if (g.said.delete('off')) speak('Back on route');
        if (!turn) {
          text = left <= 20 ? 'Finish' : `Finish in ${cueDist(left)}`;
          if (left <= 20) sayOnce(g, 'end', 'Route complete', [120, 80, 120]);
        } else {
          const gap = turn.d - g.prog, name = turnName(turn.ang);
          angle = turn.ang;
          const sp = SPORTS[sportKey(r)]; // riders get their warnings earlier
          text = gap <= sp.now ? name : `${name} in ${cueDist(gap)}`;
          if (gap <= sp.now) sayOnce(g, `${turn.d}:now`, name, turn.ang < 0 ? [80, 60, 80] : [220]);   // two buzzes left, one long right
          else if (gap <= sp.soon && gap > sp.now + 15) sayOnce(g, `${turn.d}:soon`, `In ${cueDist(gap, true)}, ${name.toLowerCase()}`);
        }
      }
    }
    el.hidden = !text;
    el.classList.toggle('now', /^(Turn|Bear|Sharp)[^0-9]*$/.test(text)); // at the turn itself, the banner pulses
    $('#cueText').textContent = text;
    $('#cueArrow').style.display = angle == null ? 'none' : '';
    if (angle != null) $('#cueArrow').style.rotate = `${Math.max(-150, Math.min(150, angle))}deg`;
    $('#pCue').textContent = text;
    const toks = r?.tokens, nextTok = toks?.find(t => !t.got);
    $('#pTok').textContent = !toks ? '' : nextTok && state.me
      ? `${tokenCount(r)} tokens · next in ${cueDist(dist(nextTok.ll, [state.me.lat, state.me.lng]))}` : `${tokenCount(r)} tokens`;
    pocketMap();
  }
  /**
   * Pocket mode's mini-map: the route for the next 160 m or so, drawn in grey on black with "ahead" at the
   * top, you at the bottom and the next turn ringed. No map tiles, so the screen stays almost all black.
   */
  function pocketMap() {
    const el = $('#pMap'), g = guide;
    if ($('#pocket').hidden || !g || !state.me || !state.run) { el.innerHTML = ''; el.setAttribute('hidden', ''); return; }
    el.removeAttribute('hidden'); // an SVG element has no .hidden property
    const h = rad(heading ?? 0), k = 0.85, lat0 = state.me.lat, lng0 = state.me.lng, east = 111320 * Math.cos(rad(lat0));
    const place = ll => {
      const dx = (ll[1] - lng0) * east, dy = (ll[0] - lat0) * 111320;
      return [100 + (dx * Math.cos(h) - dy * Math.sin(h)) * k, 160 - (dx * Math.sin(h) + dy * Math.cos(h)) * k];
    };
    const near = g.pts.filter(p => p.d >= g.prog - 40 && p.d <= g.prog + 230).map(p => place(p.ll).map(v => v.toFixed(1)).join(','));
    const turn = g.off ? null : g.turns.find(t => t.d > g.prog - 5 && t.d <= g.prog + 230);
    const tp = turn && place(g.pts.reduce((best, p) => Math.abs(p.d - turn.d) < Math.abs(best.d - turn.d) ? p : best).ll);
    el.innerHTML = `
      ${near.length > 1 ? `<polyline points="${near.join(' ')}" fill="none" stroke="#8E8E93" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
      ${tp ? `<circle cx="${tp[0].toFixed(1)}" cy="${tp[1].toFixed(1)}" r="9" fill="#000" stroke="#F5B301" stroke-width="3"/>` : ''}
      ${(state.run.tokens || []).filter(t => !t.got).map(t => [t, place(t.ll)]).filter(([, q]) => Math.hypot(q[0] - 100, q[1] - 100) < 98)
        .map(([t, q]) => `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="${t.kind === 'coin' || t.kind === 'finish' ? 6 : 8}" fill="#F5B301" stroke="#000" stroke-width="2"/>`).join('')}
      <path d="M100 148 109 170 100 165 91 170Z" fill="#fff"/>`;
  }

  /* ---------- Location ---------- */
  let watchId = null, centreOnFix = false;
  function startGeo() {
    if (!('geolocation' in navigator)) { state.geo = 'unsupported'; return; }
    if (watchId != null) return;
    if (state.geo !== 'ready') state.geo = 'finding';
    watchId = navigator.geolocation.watchPosition(onFix, onGeoError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  }
  function onFix(pos) {
    const first = !state.me;
    state.me = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy };
    state.geo = 'ready';
    const ll = [state.me.lat, state.me.lng];
    updateHeading(pos, ll);
    moveMe(ll);
    if (heading != null) { meEl.firstChild.hidden = false; meMarker.setRotation(heading); }
    if (centreOnFix || (first && map.getZoom() < 4)) { goTo(ll, 15, 0); centreOnFix = false; }
    else if (followMe && state.tab === 'run') {
      document.body.classList.toggle('heading-up', rotating());
      camera({ center: ll2(ll), easing: t => t }, 950); // one steady move per fix, in step with the dot
      cameraKey = '';
    }
    trackFix(pos);
    if (guide && state.run && !state.run.paused) advanceGuide(guide, ll);
    updateCue();
    if (first) render(); else updateGpsLine();
  }
  function onGeoError(err) {
    if (err.code !== 1) return; // unavailable or timed out: the watch keeps trying
    navigator.geolocation.clearWatch(watchId); watchId = null;
    state.geo = 'denied';
    if (state.tab === 'run') render();
    else toast('Location is off. Allow it in browser settings.');
  }
  function locate() {
    followMe = true; cameraKey = '';
    if (state.me) goTo([state.me.lat, state.me.lng], 15);
    else { centreOnFix = true; if (state.geo === 'denied') state.geo = 'idle'; startGeo(); }
    if (state.geo === 'unsupported') toast('This browser can’t share your location.');
  }
  function gpsText() {
    if (state.geo === 'ready') {
      const acc = Math.round(state.me.acc);
      return acc > 35 ? `Weak GPS signal, accurate to ${acc}${NBSP}m` : `GPS ready, accurate to ${acc}${NBSP}m`;
    }
    return 'Finding GPS…';
  }
  /** Mid-run the GPS line only shows when there's something to say: no fix yet, or a weak one. */
  const gpsQuiet = () => !!state.run && state.geo === 'ready' && state.me.acc <= 35;
  function updateGpsLine() { const el = $('#gpsLine'); if (el) { el.textContent = gpsText(); el.classList.toggle('finding', state.geo !== 'ready'); el.hidden = gpsQuiet(); } }

  /* ---------- Planner ---------- */
  const plan = state.plan;
  const planLine = () => plan.legs.flat();
  const planClosed = () => plan.wps.length > 1 && dist(plan.wps[0], plan.wps.at(-1)) < 15;
  let planQueue = Promise.resolve(), offlineNoted = false;

  function snapshot() {
    plan.undo.push({ wps: plan.wps.slice(), legs: plan.legs.slice() });
    if (plan.undo.length > 100) plan.undo.shift();
  }
  function planChanged() {
    store.set('plan', { wps: plan.wps, legs: plan.legs, snap: plan.snap, editId: plan.editId });
    plan.loop = null; // a hand edit ends "Another loop"
    schedulePlanElev();
    drawPlan();
    if (state.tab === 'plan') render();
  }
  async function routeLeg(a, b) {
    const res = await fetch(`${ROUTER}${SPORTS[state.sport].profile}${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`, { signal: AbortSignal.timeout(8000) });
    const json = await res.json();
    if (json.code !== 'Ok' || !json.routes?.length) throw new Error('No path found');
    return json.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]);
  }
  /** The line between two points: along paths when "Follow paths" is on and reachable, else straight. */
  async function legBetween(a, b) {
    if (!plan.snap) return [a, b];
    if (!navigator.onLine) {
      if (!offlineNoted) { toast('Offline: straight lines only.'); offlineNoted = true; }
      return [a, b];
    }
    try { return await routeLeg(a, b); }
    catch { toast('No path there. Used a straight line.'); return [a, b]; }
  }
  async function addPoint(ll) {
    snapshot();
    if (!plan.wps.length) { plan.wps.push(ll); return planChanged(); }
    drawLine(waitLayer, [plan.wps.at(-1), ll], { dash: true });
    waitLayer.marker(ll, '', { className: 'wp wp-wait', size: [36, 36] });
    const leg = await legBetween(plan.wps.at(-1), ll);
    waitLayer.clear();
    if (plan.wps.length === 1) plan.wps[0] = leg[0]; // the first point moves onto the path
    plan.legs.push(leg);
    plan.wps.push(leg.at(-1));
    planChanged();
  }
  /** Move point i and redraw the legs on either side of it. */
  async function moveWaypoint(i, ll) {
    const last = plan.wps.length - 1;
    if (i > last) return;
    snapshot();
    const wps = plan.wps.slice(), legs = plan.legs.slice();
    let p = ll;
    if (i > 0) { legs[i - 1] = await legBetween(wps[i - 1], p); p = legs[i - 1].at(-1); }
    if (i < last) { legs[i] = await legBetween(p, wps[i + 1]); if (i === 0) p = legs[i][0]; }
    wps[i] = p;
    plan.wps = wps; plan.legs = legs;
    planChanged();
  }
  function wpMarker(group, i, kind, fresh) {
    const m = group.marker(plan.wps[i], '', { className: `wp wp-${kind} ${fresh ? 'wp-new' : ''}`, size: [36, 36], draggable: true, z: { start: 3, end: 2, mid: 1 }[kind] });
    m.on('dragend', () => {
      const at = m.getLngLat();
      planQueue = planQueue.then(() => moveWaypoint(i, [at.lat, at.lng])).catch(() => {});
    });
  }
  const queuePoint = ll => { planQueue = planQueue.then(() => addPoint(ll)).catch(() => {}); };
  map.on('click', e => {
    if (state.tab !== 'plan' || e.originalEvent.target.closest?.('.maplibregl-marker')) return; // a tap on a point is not a new point
    queuePoint([e.lngLat.lat, e.lngLat.lng]);
  });

  function undoPlan() {
    const prev = plan.undo.pop();
    if (!prev) return;
    plan.wps = prev.wps; plan.legs = prev.legs;
    planChanged();
  }
  function outAndBack() {
    if (!plan.legs.length || planClosed()) return; // a route that already ends at its start has nothing to go back along
    snapshot();
    const back = plan.legs.slice().reverse().map(leg => leg.slice().reverse());
    plan.wps = plan.wps.concat(plan.wps.slice(0, -1).reverse());
    plan.legs = plan.legs.concat(back);
    planChanged();
  }
  function clearPlan() {
    if (!plan.wps.length) return;
    snapshot();
    plan.wps = []; plan.legs = []; plan.editId = null;
    planChanged();
    toast('Route cleared', { label: 'Undo', fn: undoPlan });
  }
  let wpCount = 0;
  function drawPlan() {
    const g = layers.plan; g.clearLayers();
    const line = planLine();
    drawLine(g, line);
    unitMarks(g, line);
    const last = plan.wps.length - 1, grew = plan.wps.length > wpCount; // only a point just added pops in
    wpCount = plan.wps.length;
    plan.wps.forEach((p, i) => wpMarker(g, i, i === 0 ? 'start' : i === last ? 'end' : 'mid', grew && i === last));
  }
  async function saveRoute() {
    if (plan.legs.length < 1) return;
    const d = lineLength(planLine());
    const old = plan.editId && data.routes.find(r => r.id === plan.editId);
    const route = {
      id: old?.id || uid(), created: old?.created || Date.now(),
      name: old?.name || `${distText(d)} route`, sport: state.sport,
      wps: plan.wps, legs: plan.legs, distance: d, elev: plan.elev || null,
    };
    await putItem('routes', route);
    plan.editId = route.id;
    store.set('plan', { wps: plan.wps, legs: plan.legs, snap: plan.snap, editId: plan.editId });
    toast('Route saved');
  }

  /* ---------- Run tracking ---------- */
  let ticker = null, wakeLock = null, lastDraft = 0, trackLines = [];
  const elapsedMs = r => r.before + (r.paused ? 0 : Date.now() - r.resumedAt);

  async function holdScreen(on) {
    try {
      if (on && 'wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch { /* the browser refused; tracking still works while the screen is on */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveRunDraft(true);
    else if (state.run && !state.run.paused) holdScreen(true);
  });

  function startRun() {
    state.run = { sport: state.sport, started: Date.now(), before: 0, resumedAt: Date.now(), paused: false, seg: 0, points: [], distance: 0, routeName: state.follow?.name || null,
      routeId: state.follow?.id || null, ghostId: bestOf(effortsOf(state.follow?.id, state.sport))?.id || null,
      tokens: state.follow && state.tokensOn ? tokensAlong() : null, streak: 0, bestStreak: 0, score: 0 };
    armSound(); speak(`${SPORTS[state.sport].Noun} started`); // also unlocks the voice on phones, which need a tap first
    beginRunUi();
    followMe = true;
    if (state.me) goTo([state.me.lat, state.me.lng], SPORTS[state.sport].pace ? 15.5 : 15); // closer on foot than on a bike
  }
  function beginRunUi() {
    document.body.classList.add('running');
    guide = state.follow ? buildGuide(state.follow.line) : null;
    clearInterval(ticker);
    ticker = setInterval(updateRunStats, 1000);
    holdScreen(!state.run.paused);
    drawRun(); render();
  }
  function pauseRun() {
    const r = state.run;
    r.before = elapsedMs(r); r.paused = true;
    holdScreen(false); saveRunDraft(true); render(); updateCue();
  }
  function resumeRun() {
    const r = state.run;
    r.paused = false; r.resumedAt = Date.now(); r.seg++;
    followMe = true; armSound();
    holdScreen(true); render(); layoutMap(); updateCue();
  }
  function trackFix(pos) {
    const r = state.run;
    if (!r || r.paused || pos.coords.accuracy > 35) return;
    const p = [pos.coords.latitude, pos.coords.longitude, Date.now(), r.seg, elapsedMs(r), pos.coords.altitude ?? null];
    collectTokens(r, p);
    const last = r.points.at(-1);
    if (last && last[3] === r.seg) {
      const d = dist(last, p), dt = (p[2] - last[2]) / 1000;
      if (d < 4) return;                      // standing still, or GPS jitter
      if (dt > 0 && d / dt > SPORTS[sportKey(r)].maxSpeed) return; // faster than anyone runs or rides: a bad fix
      r.distance += d;
    }
    r.points.push(p);
    const lines = trackLines[r.seg];
    if (lines?.length) lines.forEach(l => l.addLatLng(pair(p)));
    else drawRun();
    updateRunStats();
    saveRunDraft();
  }
  function saveRunDraft(force) {
    if (!state.run) return;
    if (!force && Date.now() - lastDraft < 5000) return;
    lastDraft = Date.now();
    const r = state.run;
    store.set('run', { ...r, before: elapsedMs(r), follow: state.follow });
  }
  async function finishRun() {
    const r = state.run;
    const record = { id: uid(), sport: sportKey(r), started: r.started, duration: elapsedMs(r) / 1000, distance: r.distance, points: r.points, routeName: r.routeName, routeId: r.routeId || null,
      tokens: r.tokens ? { got: r.tokens.filter(t => t.got).length, of: r.tokens.length, score: r.score || 0, bestStreak: r.bestStreak || 0 } : null };
    const route = data.routes.find(x => x.id === r.routeId), before = bestOf(effortsOf(r.routeId, sportKey(r)));
    const newBest = !!(route && before && record.distance >= route.distance * 0.9 && record.duration < before.duration);
    state.run = null; state.follow = null; trackLines = []; guide = null;
    try { speechSynthesis.cancel(); } catch { /* no voice */ }
    clearInterval(ticker); holdScreen(false); store.del('run');
    document.body.classList.remove('running');
    if (record.points.length < 2) {
      drawRun(); render();
      return toast('Not saved: no GPS points.');
    }
    const tokensBefore = data.runs.reduce((sum, x) => sum + (x.tokens?.got || 0), 0), tokensNow = tokensBefore + (record.tokens?.got || 0);
    if (Math.floor(tokensNow / 20) > Math.floor(tokensBefore / 20)) levelUp = { from: 1 + Math.floor(tokensBefore / 20), to: 1 + Math.floor(tokensNow / 20), total: tokensNow };
    await putItem('runs', record);
    state.tab = 'history'; state.seg = 'runs'; state.detail = { kind: 'runs', id: record.id };
    showTab(); updateCue(); celebrate(record, newBest);
  }
  function drawRun() {
    const g = layers.run; g.clearLayers(); trackLines = [];
    if (state.follow) {
      const under = drawLine(g, state.follow.line, { under: true });
      if (!state.run && shownFollow !== state.follow.line) drawIn(under);
      shownFollow = state.follow.line;
      dot(g, state.follow.line[0], 'start');
    }
    if (state.run?.tokens) drawTokens(g, state.run.tokens);
    else if (state.follow && state.tokensOn && !state.run) drawTokens(g, tokensAlong());
    if (state.run) segments(state.run.points).forEach(seg => {
      trackLines[seg[0][3]] = seg.length > 1 ? drawLine(g, seg) : [];
    });
    const ghost = ghostRun();
    ghostMarker = ghost ? g.marker(ghost.points[0], '', { className: 'runner runner-ghost', size: [22, 22], z: 4 }) : null;
  }
  /** Your best earlier run on the route being followed: it moves on the map at the pace you ran then. */
  let ghostMarker = null;
  const ghostRun = () => state.run?.ghostId ? data.runs.find(x => x.id === state.run.ghostId) : null;
  function ghostText(r, ms) {
    const ghost = ghostRun(); if (!ghost) return '';
    const tl = effort(ghost).tl;
    ghostMarker?.setLngLat(ll2(at(tl, 'e', ms).ll));
    if (r.distance < 20) return `Racing your best, ${fmtDur(ghost.duration)}`;
    if (r.distance >= tl.at(-1).d) return 'Past the end of your best run';
    const delta = (at(tl, 'd', r.distance).e - ms) / 1000; // when the ghost was here, minus now
    return Math.abs(delta) < 1 ? 'Level with your best' : `${fmtDur(Math.abs(delta))} ${delta > 0 ? 'ahead of' : 'behind'} your best`;
  }
  function updateRunStats() {
    const r = state.run; if (!r || !$('#rDist')) return;
    const sec = elapsedMs(r) / 1000;
    $('#rDist').textContent = fmtDist(r.distance);
    $('#rTime').textContent = fmtDur(sec);
    $('#rPace').textContent = r.distance > 20 ? fmtRate(sec / r.distance, sportKey(r)) : '—';
    $('#pDist').textContent = fmtDist(r.distance);
    $('#pUnit').textContent = unit().label;
    $('#pTime').textContent = fmtDur(sec);
    if ($('#rTok')) $('#rTok').textContent = tokenCount(r);
    $('#mini').textContent = miniText();
    const g = ghostText(r, sec * 1000);
    if ($('#ghostLine')) $('#ghostLine').textContent = g;
    $('#pGhost').textContent = g;
  }

  /* Pocket mode: the screen has to stay on for GPS, so black it out and ignore touches until a deliberate hold. */
  const pocket = $('#pocket'), unlockBtn = $('#unlock');
  let holdTimer = null;
  function lockScreen() {
    pocket.hidden = false;
    $('.sheet').inert = $('.mapwrap').inert = true;
    updateRunStats(); pocketMap(); unlockBtn.focus();
  }
  function unlockScreen() {
    endHold();
    pocket.hidden = true;
    $('.sheet').inert = $('.mapwrap').inert = false;
    clickGuard = Date.now() + 600;
  }
  function endHold() {
    clearTimeout(holdTimer); holdDone = false;
    unlockBtn.classList.remove('holding', 'ready');
    $('span', unlockBtn).textContent = 'Hold to unlock';
  }
  // The screen only unlocks once the finger lifts, and stays covered a moment longer, so the release
  // can't land on Pause or Lock screen underneath.
  let holdDone = false, clickGuard = 0;
  unlockBtn.addEventListener('pointerdown', e => {
    e.preventDefault();
    try { unlockBtn.setPointerCapture(e.pointerId); } catch { /* not supported */ }
    unlockBtn.classList.add('holding');
    holdTimer = setTimeout(() => {
      holdDone = true;
      unlockBtn.classList.add('ready');
      $('span', unlockBtn).textContent = 'Release';
      navigator.vibrate?.(40);
    }, 900);
  });
  unlockBtn.addEventListener('pointerup', () => { if (holdDone) setTimeout(unlockScreen, 400); else endHold(); });
  unlockBtn.addEventListener('pointercancel', endHold);
  unlockBtn.addEventListener('click', e => { if (e.detail === 0) unlockScreen(); }); // keyboard and screen readers
  pocket.addEventListener('contextmenu', e => e.preventDefault());
  function restoreRun() {
    const saved = store.get('run', null);
    if (!saved?.started) return;
    state.follow = saved.follow || null;
    state.run = { ...saved, paused: true, resumedAt: Date.now() };
    state.sport = sportKey(saved);
    delete state.run.follow;
    state.tab = 'run';
    beginRunUi(); showTab();
    fitTo(state.run.points);
    toast(`${SPORTS[state.sport].Noun} restored`);
  }

  /* ---------- Loop generator ---------- */
  const offset = (ll, bearing, metres) => [
    ll[0] + metres * Math.cos(rad(bearing)) / 111320,
    ll[1] + metres * Math.sin(rad(bearing)) / (111320 * Math.cos(rad(ll[0]))),
  ];
  const loopTarget = () => state.loopDist ?? (state.units === 'mi' ? 3 : 5);
  let loopTry = 0, loopBusy = false;
  /**
   * A round trip of about the asked distance: a triangle of paths from the start, resized until its
   * length is close. Each "Another loop" turns the triangle and flips its direction.
   */
  /**
   * Resize the shape you pinned to a distance you choose. Your points mark out the area; this joins them
   * into a loop along real paths, measures it, then grows or shrinks the shape away from the start point
   * and tries again until the length is within about 6 % of the target. The start stays where you put it.
   */
  let fitBusy = false;
  async function resizePlan() {
    if (fitBusy || plan.wps.length < 2) return;
    const v = parseFloat(String($('#fitDist')?.value).replace(',', '.'));
    if (v > 0) state.fitDist = v;
    if (!(v >= 0.5 && v <= 100)) return toast('Enter 0.5 to 100.');
    if (!navigator.onLine) return toast('Resizing needs a connection.');
    const pins = plan.wps.slice();
    if (planClosed()) pins[pins.length - 1] = pins[0]; else pins.push(pins[0]);       // always a loop back to the start
    if (pins.length > 10) return toast('Resize takes up to 9 points.');
    const target = v * unit().m, origin = pins[0];
    const scaled = k => pins.map(p => [origin[0] + (p[0] - origin[0]) * k, origin[1] + (p[1] - origin[1]) * k]);
    fitBusy = true; render();
    try {
      let scale = 1, best = null;
      for (let i = 0; i < 4; i++) {
        const pts = scaled(scale), legs = [];
        let from = pts[0];
        for (let j = 1; j < pts.length; j++) {
          const leg = await routeLeg(from, j === pts.length - 1 ? legs[0][0] : pts[j]);  // the last leg returns to the snapped start
          legs.push(leg); from = leg.at(-1);
        }
        const len = lineLength(legs.flat());
        if (!best || Math.abs(len - target) < Math.abs(best.len - target)) best = { legs, len };
        if (Math.abs(len - target) / target < 0.06) break;
        scale *= Math.min(2, Math.max(0.4, target / len));
      }
      snapshot();
      plan.legs = best.legs; plan.wps = [best.legs[0][0], ...best.legs.map(leg => leg.at(-1))];
      fitBusy = false;
      planChanged();
      fitTo(planLine());
      toast(`Resized to ${distText(best.len)}`);
    } catch {
      fitBusy = false; render();
      toast('No fit at that size. Try another distance.');
    }
  }
  // What each planning tool does, shown from the ? button on the map.
  const PLAN_HELP = [
    ['Tap the map', 'Adds a point.'],
    ['Drag a point', 'Moves it.'],
    ['Undo', 'Takes back the last change.'],
    ['Out and back', 'Returns the same way.'],
    ['Close loop', 'Returns a different way.'],
    ['Get a loop', 'A round trip of the distance you pick, from here.'],
    ['Resize to', 'Stretches or shrinks your shape to the distance you set.'],
    ['Follow paths', 'Off: straight lines.'],
    ['Run or Ride', 'Footpaths, or roads and cycleways.'],
  ];

  async function suggestLoop(again) {
    if (loopBusy) return;
    const field = $('#loopDist');
    if (field) { const v = parseFloat(String(field.value).replace(',', '.')); if (v >= 0.5 && v <= 60) { state.loopDist = v; store.set('loopDist', v); } }
    if (!navigator.onLine) return toast('Finding a loop needs a connection.');
    const target = loopTarget() * unit().m;
    let start = again && plan.loop ? plan.loop.start : null;
    if (!start) {
      const c = map.getCenter();
      start = state.me && inView([state.me.lat, state.me.lng]) ? [state.me.lat, state.me.lng] : [c.lat, c.lng];
    }
    const bearing = (loopTry * 100 + 20) % 360, turn = loopTry % 2 ? -1 : 1; loopTry++;
    loopBusy = true; render();
    try {
      let radius = target / 6.75, best = null;
      for (let i = 0; i < 3; i++) {
        const centre = offset(start, bearing, radius);
        const l1 = await routeLeg(start, offset(centre, bearing + 180 + turn * 120, radius));
        const l2 = await routeLeg(l1.at(-1), offset(centre, bearing + 180 + turn * 240, radius));
        const l3 = await routeLeg(l2.at(-1), l1[0]);
        const len = lineLength([l1, l2, l3].flat());
        if (!best || Math.abs(len - target) < Math.abs(best.len - target)) best = { legs: [l1, l2, l3], len };
        if (Math.abs(len - target) / target < 0.08) break;
        radius *= Math.min(1.6, Math.max(0.5, target / len));
      }
      snapshot();
      plan.legs = best.legs; plan.wps = [best.legs[0][0], best.legs[0].at(-1), best.legs[1].at(-1), best.legs[2].at(-1)];
      plan.editId = null;
      loopBusy = false;
      planChanged();
      plan.loop = { start }; render();
      fitTo(planLine());
      toast(`Found a ${distText(best.len)} loop`);
    } catch {
      loopBusy = false; render();
      toast('No loop found here. Try where there are more paths.');
    }
  }

  /* ---------- Checkpoint tokens ---------- */
  /**
   * Where the tokens go on a followed route. The number is the same as one every 400 m (1 km on a ride),
   * about 2.5 per km, but they are not spread evenly: they sit where an effort usually gets hard, so there
   * is always something just ahead to reach for.
   *   - thinner over the easy first 40 %, thicker through 60–92 %, where most people fade;
   *   - "summit" tokens at the top of each real climb (8 m or more), when the route's elevation is known;
   *   - "push" tokens 60 m past each place you stopped on an earlier effort on this route.
   * Summit and push tokens are worth double.
   */
  function tokensAlong(follow = state.follow, sport = state.sport) {
    const g = buildGuide(follow.line), total = g.total, gap = SPORTS[sport].tokenGap;
    const llAt = d => g.pts.reduce((best, p) => Math.abs(p.d - d) < Math.abs(best.d - d) ? p : best).ll;
    const weight = t => t < 0.4 ? 0.7 : t < 0.6 ? 1 : t < 0.92 ? 1.5 : 0.8;
    const count = Math.max(1, Math.round(total / gap)), steps = 400;
    let sum = 0; const cum = [0];
    for (let i = 0; i < steps; i++) { sum += weight((i + 0.5) / steps); cum.push(sum); }
    const spots = [];
    for (let k = 1; k < count; k++) {
      const target = sum * k / count, i = cum.findIndex(c => c >= target);
      spots.push({ d: total * i / steps, kind: 'coin' });
    }
    // Pull the nearest ordinary token onto each special spot, or add one if none is close.
    const special = (d, kind) => {
      if (d < 120 || d > total - 80 || spots.some(s => s.kind !== 'coin' && Math.abs(s.d - d) < 120)) return;
      const near = spots.filter(s => s.kind === 'coin').sort((a, b) => Math.abs(a.d - d) - Math.abs(b.d - d))[0];
      if (near && Math.abs(near.d - d) < gap * 0.6) { near.d = d; near.kind = kind; } else spots.push({ d, kind });
    };
    const h = follow.elev?.profile;
    if (h?.length > 4) {
      let low = h[0];
      for (let i = 1; i < h.length - 1; i++) {
        low = Math.min(low, h[i]);
        const crest = h[i] >= h[i - 1] && h[i] > h[i + 1] && h[i] - low >= 8 && h.slice(i + 1, i + 4).every(v => v <= h[i]);
        if (crest) { special(total * i / (h.length - 1), 'summit'); low = h[i]; }
      }
    }
    for (const run of effortsOf(follow.id, sport)) {
      const e = effort(run);
      e.rests.forEach(rest => special(at(e.tl, 'w', rest.w).d + 60, 'push'));
    }
    spots.sort((a, b) => a.d - b.d);
    const kept = spots.filter((s, i) => s.kind !== 'coin' || !spots.some((o, j) => j !== i && o.kind !== 'coin' && Math.abs(o.d - s.d) < 80));
    kept.push({ d: total, kind: 'finish' });
    return kept.map(s => ({ ll: llAt(s.d), kind: s.kind, got: false }));
  }
  const tokenCount = r => r.tokens ? `${r.tokens.filter(t => t.got).length}/${r.tokens.length}` : '';
  let audio;
  function tones(notes, gap, wave = 'triangle') {
    try {
      const t = audio.currentTime;
      notes.forEach((freq, i) => {
        const osc = audio.createOscillator(), gain = audio.createGain(), t0 = t + i * gap;
        osc.type = wave; osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.3, t0 + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + gap * 2.4);
        osc.connect(gain).connect(audio.destination);
        osc.start(t0); osc.stop(t0 + gap * 2.5);
      });
    } catch { /* no sound available */ }
  }
  /** Three rising notes; each step of a streak starts them a tone higher. */
  const chime = streak => { const base = 660 * 2 ** (Math.min(streak - 1, 6) / 6); tones([base, base * 1.26, base * 1.5], 0.075); };
  const fanfare = () => tones([523, 659, 784, 1047, 784, 1047], 0.13);
  /** Sound has to be switched on from a tap, so do it when a run starts or resumes. */
  function armSound() { try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { /* ignore */ } }
  /** Pick up tokens within reach. Only the next few count, so a loop's far side isn't collected early. */
  function collectTokens(r, p) {
    if (!r.tokens) return;
    const first = r.tokens.findIndex(t => !t.got);
    if (first < 0) return;
    let n = 0, points = 0, where = null, kind = 'coin';
    for (let i = first; i < Math.min(r.tokens.length, first + 3); i++) {
      if (r.tokens[i].got || dist(r.tokens[i].ll, p) > SPORTS[sportKey(r)].reach) continue;
      // a streak is tokens taken in a row; skipping one starts it again
      r.streak = r.tokens.slice(0, i).every(t => t.got) || r.tokens[i - 1]?.got ? (r.streak || 0) + 1 : 1;
      r.bestStreak = Math.max(r.bestStreak || 0, r.streak);
      const bonus = r.tokens[i].kind === 'summit' || r.tokens[i].kind === 'push';
      const gained = 10 * Math.min(r.streak, 5) * (bonus ? 2 : 1);
      r.score = (r.score || 0) + gained; points += gained;
      r.tokens[i].got = true; where = r.tokens[i].ll; kind = r.tokens[i].kind; n++;
    }
    if (!n) return;
    navigator.vibrate?.(n === 1 ? [50, 40, 90] : [50, 40, 50, 40, 120]);
    chime(r.streak); drawRun(); updateRunStats();
    burst(where, points);
    const all = r.tokens.every(t => t.got);
    gamePop(`+${points}`, all ? 'All tokens!' : kind === 'summit' ? 'Summit! Double' : kind === 'push' ? 'Past your last stop! Double' : r.streak > 1 ? `Streak ×${r.streak}` : 'Checkpoint');
    const el = $('#rTok'); if (el) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
  }
  /** Sparks flying out of a token as it's collected. */
  function burst(ll, points) {
    const sparks = Array.from({ length: 12 }, (_, i) => `<i style="--a:${i * 30}deg"></i>`).join('');
    const el = Object.assign(document.createElement('div'), { className: 'burst', innerHTML: `${sparks}<b>+${points}</b>` });
    el.style.pointerEvents = 'none'; el.style.zIndex = 9;
    const m = new maplibregl.Marker({ element: el }).setLngLat(ll2(ll)).addTo(map);
    setTimeout(() => m.remove(), 1200);
  }
  let popTimer;
  function gamePop(big, small) {
    const el = $('#pop');
    el.innerHTML = `<b>${esc(big)}</b><span>${esc(small)}</span>`;
    el.hidden = false; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    clearTimeout(popTimer); popTimer = setTimeout(() => { el.hidden = true; }, 1700);
  }
  /* ---------- Run poster ----------
     The finish screen is a poster drawn from the run itself: the route sits in rings that spread out
     from it like contour lines, coloured from gold at the start to orange at the finish, above the
     figures. It is a real image, so it can be shared or saved. */
  const POSTER_W = 1080, POSTER_H = 1350;
  /** The run's line, thinned to about 500 points and fitted into the poster's upper area. */
  function posterPath(run) {
    const pts = run.points, step = Math.max(1, Math.ceil(pts.length / 500));
    const raw = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const squash = Math.cos(rad(raw[0][0])), xs = raw.map(p => p[1] * squash), ys = raw.map(p => -p[0]);
    const minX = Math.min(...xs), minY = Math.min(...ys), w = (Math.max(...xs) - minX) || 1e-9, h = (Math.max(...ys) - minY) || 1e-9;
    const box = { x: 170, y: 250, w: 740, h: 500 }, k = Math.min(box.w / w, box.h / h);
    const ox = box.x + (box.w - w * k) / 2, oy = box.y + (box.h - h * k) / 2;
    return raw.map((p, i) => ({ x: ox + (xs[i] - minX) * k, y: oy + (ys[i] - minY) * k, seg: p[3] }));
  }
  function drawPoster(canvas, run, o, progress) {
    const c = canvas.getContext('2d'), W = POSTER_W, H = POSTER_H, path = o.path;
    const shown = Math.max(2, Math.round(path.length * progress));
    const trace = n => { c.beginPath(); for (let i = 0; i < n; i++) { const p = path[i]; if (i && path[i - 1].seg === p.seg) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y); } };
    c.lineJoin = c.lineCap = 'round';
    c.fillStyle = '#0D0D0F'; c.fillRect(0, 0, W, H);

    // Contour rings: each is the whole route stroked very wide in a line colour, then again a little
    // narrower in a fill, which leaves a thin outline. Fills warm up towards the route.
    const rings = 11;
    for (let k = rings; k >= 1; k--) {
      const t = 1 - k / rings, width = 26 + k * 46;
      trace(path.length);
      c.strokeStyle = `rgba(255, 138, 92, ${(0.10 + t * 0.34).toFixed(3)})`; c.lineWidth = width; c.stroke();
      c.strokeStyle = `rgb(${Math.round(13 + t * 44)}, ${Math.round(13 + t * 13)}, ${Math.round(15 + t * 4)})`; c.lineWidth = width - 3; c.stroke();
    }
    // Fade the rings out towards the figures.
    const fade = c.createLinearGradient(0, 760, 0, 1010);
    fade.addColorStop(0, 'rgba(13, 13, 15, 0)'); fade.addColorStop(1, '#0D0D0F');
    c.fillStyle = fade; c.fillRect(0, 760, W, H - 760);

    // The route: a glow, then the line itself running from gold to orange.
    trace(shown);
    c.shadowColor = 'rgba(255, 90, 46, .9)'; c.shadowBlur = 44; c.strokeStyle = '#FF5A2E'; c.lineWidth = 15; c.stroke();
    c.shadowBlur = 0;
    for (let i = 1; i < shown; i++) {
      if (path[i - 1].seg !== path[i].seg) continue;
      const t = i / path.length;
      c.strokeStyle = `rgb(255, ${Math.round(196 - t * 112)}, ${Math.round(20 + t * 30)})`; c.lineWidth = 15;
      c.beginPath(); c.moveTo(path[i - 1].x, path[i - 1].y); c.lineTo(path[i].x, path[i].y); c.stroke();
    }
    const dot = (p, r, fill, ring) => { c.beginPath(); c.arc(p.x, p.y, r, 0, Math.PI * 2); c.fillStyle = fill; c.fill(); c.lineWidth = 7; c.strokeStyle = ring; c.stroke(); };
    dot(path[0], 15, '#0D0D0F', '#FFFFFF');
    c.shadowColor = '#FFFFFF'; c.shadowBlur = progress < 1 ? 40 : 18; dot(path[shown - 1], 17, '#FFFFFF', '#FF5A2E'); c.shadowBlur = 0;

    // Words and figures
    const text = (str, x, y, font, fill, align = 'left', spacing = '0px') => { c.font = font; c.fillStyle = fill; c.textAlign = align; c.letterSpacing = spacing; c.fillText(str, x, y); return c.measureText(str).width; };
    const num = '"Barlow Condensed", "Barlow", sans-serif', txt = '"Barlow", sans-serif', pad = 84;
    const sport = sportKey(run);
    c.save(); c.translate(pad - 4, 76); c.scale(2.6, 2.6);   // the run or ride symbol, in a ring, ahead of the name
    c.beginPath(); c.arc(12, 12, 15, 0, Math.PI * 2); c.strokeStyle = '#FF7A50'; c.lineWidth = 1.2; c.stroke();
    c.strokeStyle = '#FFFFFF'; c.lineWidth = 1.7; c.stroke(new Path2D(SPORTS[sport].icon));
    c.restore();
    text('WAYMARK', pad + 96, 122, `600 34px ${txt}`, '#FFFFFF', 'left', '10px');
    text(fmtDay(run.started).toUpperCase(), W - pad, 122, `500 30px ${txt}`, '#A1A1A8', 'right', '4px');
    // One line: tokens on the right, then the activity and route name on the left, shortened to whatever room is left.
    const tokensWidth = run.tokens ? text(`${run.tokens.got}/${run.tokens.of} TOKENS  ·  ${run.tokens.score || 0} PTS`, W - pad, 833, `600 32px ${txt}`, '#F5B301', 'right', '3px') : 0;
    const named = run.routeName && run.routeName !== 'your planned route' ? `  ·  ${run.routeName.replace(/\u00A0/g, ' ')}` : '';
    let label = `${SPORTS[sport].noun}${named}`.toUpperCase();
    c.font = `600 32px ${txt}`; c.letterSpacing = '4px';
    const room = W - pad * 2 - tokensWidth - (tokensWidth ? 48 : 0);
    while (label.length > 4 && c.measureText(label).width > room) label = `${label.slice(0, -2).trimEnd()}…`;
    text(label, pad, 833, `600 32px ${txt}`, '#A1A1A8', 'left', '4px');
    if (o.newBest) { // a gold band along the bottom edge, like a medal ribbon
      c.fillStyle = '#F5B301'; c.fillRect(0, 1278, W, H - 1278);
      text('NEW BEST ON THIS ROUTE', W / 2, 1326, `600 32px ${txt}`, '#111113', 'center', '7px');
    }
    /** The largest size, from `start` down, at which `str` is no wider than `max`. */
    const fit = (str, max, start, font) => { let size = start; for (; size > 40; size -= 6) { c.font = font(size); c.letterSpacing = '0px'; if (c.measureText(str).width <= max) break; } return size; };
    const unitLabel = unit().label.toUpperCase();
    c.font = `600 72px ${txt}`; c.letterSpacing = '2px';
    const unitWidth = c.measureText(unitLabel).width;
    const distSize = fit(fmtDist(run.distance), W - pad * 2 - unitWidth - 30, 290, px => `italic 700 ${px}px ${num}`);
    const dw = text(fmtDist(run.distance), pad - 8, 1086, `italic 700 ${distSize}px ${num}`, '#FFFFFF');
    text(unitLabel, pad + dw + 22, 1086, `600 72px ${txt}`, '#FF7A50', 'left', '2px');
    const third = run.elev ? ['CLIMB', fmtElev(run.elev.gain)] : effort(run).rests.length ? ['RESTED', fmtDur(effort(run).rested / 1000)] : ['RESTS', 'None'];
    [['TIME', fmtDur(run.duration)], [SPORTS[sport].pace ? 'PACE' : 'SPEED', fmtRate(run.duration / run.distance, sport)], third].forEach(([label, value], i) => {
      const x = pad + i * 330;
      const shown = value.replace(/\u00A0/g, ' ');
      text(shown, x, 1190, `italic 600 ${fit(shown, 300, 82, px => `italic 600 ${px}px ${num}`)}px ${num}`, '#FFFFFF');
      text(label, x, 1234, `600 26px ${txt}`, '#A1A1A8', 'left', '5px');
    });
    c.letterSpacing = '0px';
  }
  /* ---------- Activity log ----------
     Asked on the finish screen, when people are tired: one tap for how hard it was, and a note they can
     speak instead of type. Nothing has to be filled in and nothing needs a Save button; each part is kept
     the moment it changes. The same block sits on a past activity so it can be added or changed later. */
  const EFFORT = ['Easy', 'Steady', 'Hard', 'Tough', 'All out'];
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const RAMP = ['#F5B301', '#F79A0B', '#F97D14', '#F4601A', '#E8421A']; // the poster's gold running to orange
  const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.500a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3zM6 11.500a6 6 0 0 0 12 0M12 17.500v3"/></svg>';
  /**
   * Effort is one ramp of five rising bars: tap a bar or slide a thumb across, and it fills up to there
   * with the chosen word shown beside the question. The note is one wide button to speak, which becomes
   * a listening state; the words appear underneath and can be edited by hand.
   */
  function logBlock(run) {
    const log = run.log || {}, feel = log.feel || 0, note = log.note || '';
    return `
      <div class="log" data-run="${run.id}">
        <div class="log-head"><span id="logQ-${run.id}">How hard was it?</span><b class="log-word">${feel ? EFFORT[feel - 1] : ''}</b></div>
        <div class="ramp" role="radiogroup" aria-labelledby="logQ-${run.id}">
          ${EFFORT.map((label, i) => `<button role="radio" aria-checked="${feel === i + 1}" aria-label="${label}" data-feel="${i + 1}" class="${i < feel ? 'lit' : ''}" style="--h:${0.36 + i * 0.16};--c:${RAMP[i]}"><i></i></button>`).join('')}
        </div>
        <div class="ramp-ends" aria-hidden="true"><span>Easy</span><span>All out</span></div>
        <div class="voice">
          ${Recognition ? `<button class="talk" data-act="dictate" aria-pressed="false">
            <span class="talk-mic">${MIC}</span><span class="talk-label">${note ? 'Add to your note' : 'Say how it went'}</span>
            <span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span></button>
          <button class="type-note" data-act="typeNote" ${note ? 'hidden' : ''}>or type it</button>` : ''}
        </div>
        <textarea class="note" rows="1" data-change="note" aria-label="Note" placeholder="Legs, weather, anything" ${note || !Recognition ? '' : 'hidden'}>${esc(note)}</textarea>
        <p class="foot log-hint" role="status"></p>
      </div>`;
  }
  /** Fill the ramp up to bar n (0 clears it) and keep the choice. */
  function setEffort(block, n) {
    block.querySelectorAll('.ramp button').forEach((b, i) => { b.classList.toggle('lit', i < n); b.setAttribute('aria-checked', i + 1 === n); });
    $('.log-word', block).textContent = n ? EFFORT[n - 1] : '';
    saveLog(block.dataset.run, { feel: n || null });
  }
  // Sliding a thumb along the ramp picks as it goes.
  let rampAt = 0, rampSlid = false;
  document.addEventListener('pointerdown', e => {
    const ramp = e.target.closest?.('.ramp'); if (!ramp) return;
    rampAt = [...ramp.children].findIndex(b => b.getAttribute('aria-checked') === 'true') + 1; rampSlid = false;
  });
  document.addEventListener('pointermove', e => {
    if (!e.buttons && e.pointerType === 'mouse') return;
    const bar = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.ramp button');
    if (!bar || !e.target.closest?.('.ramp')) return;
    const n = Number(bar.dataset.feel);
    if (n !== rampAt) { rampAt = n; rampSlid = true; setEffort(bar.closest('.log'), n); navigator.vibrate?.(8); }
  });
  /** Merge a change into the log at once, then store it, so two quick changes can't overwrite each other. */
  function saveLog(id, patch) {
    const run = data.runs.find(x => x.id === id);
    if (!run) return;
    run.log = { ...run.log, ...patch };
    return db.put('runs', run);
  }
  /** Size the note box to its text: at least three lines, up to five on the finish card and nine on an activity. */
  const growNote = el => { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight + 2, el.closest('#finish') ? 132 : 220)}px`; fitFinish(); };
  /**
   * Size the finish card to the screen that is actually visible (which shrinks when the keyboard opens).
   * Everything except the poster keeps its size; the poster takes what is left, and steps aside
   * completely when there is not enough room for it, so the note and the buttons stay in view.
   */
  function fitFinish() {
    const el = $('#finish'), canvas = $('#poster'), card = $('.finish-card');
    if (el.hidden || !canvas || !card) return;
    const vv = window.visualViewport, screenH = vv ? vv.height : innerHeight;
    el.style.height = `${screenH}px`; el.style.top = `${vv ? vv.offsetTop : 0}px`;
    const others = [...card.children].filter(x => x !== canvas).reduce((sum, x) => sum + x.offsetHeight + 12, 0); // all but the poster
    const room = screenH - 32 - 24 - others, widthLimit = card.clientWidth - 24;
    const cap = el.classList.contains('with-log') ? screenH * 0.46 : screenH * 0.7;
    const h = Math.max(0, Math.min(room, cap, widthLimit * 1.25));
    const show = h >= 110;
    canvas.style.height = `${show ? h : 0}px`; canvas.style.width = `${show ? h * 0.8 : 0}px`;
    canvas.classList.toggle('gone', !show);
  }
  window.visualViewport?.addEventListener('resize', fitFinish);
  window.addEventListener('resize', fitFinish);

  /* Voice to text, using the browser's own speech recognition. It listens in short sessions and restarts
     itself until you tap the mic again, which avoids the repeated words some phones produce in one long session. */
  let voice = null; // { rec, box, id, base, on }
  function stopDictation() {
    if (!voice) return;
    voice.on = false;
    try { voice.rec.stop(); } catch { /* already stopped */ }
  }
  function dictate(btn) {
    if (voice?.on) return stopDictation();
    const block = btn.closest('.log'), box = $('.note', block), hint = $('.log-hint', block), id = block.dataset.run;
    const rec = new Recognition();
    voice = { rec, box, id, base: box.value.trim(), on: true };
    rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = false;
    const label = $('.talk-label', btn), typeBtn = $('.type-note', block);
    const show = heard => { box.hidden = false; box.value = [voice.base, heard.trim()].filter(Boolean).join(' '); growNote(box); box.scrollTop = box.scrollHeight; };
    rec.onresult = e => show(Array.from(e.results).map(r => r[0].transcript).join(' '));
    rec.onerror = e => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;        // silence: keep listening
      voice.on = false;
      hint.textContent = e.error === 'not-allowed' || e.error === 'service-not-allowed'
        ? 'Mic is off. Allow it in browser settings, or type.'
        : e.error === 'network' ? 'Speech needs a connection. Type it instead.'
        : 'Didn’t catch that. Try again or type.';
    };
    rec.onend = () => {
      voice.base = box.value.trim();                                         // keep what was heard so far
      if (voice.on && box.isConnected) { try { rec.start(); return; } catch { /* fall through and stop */ } }
      voice.on = false;
      btn.setAttribute('aria-pressed', 'false');
      label.textContent = box.value ? 'Add to your note' : 'Say how it went';
      if (typeBtn) typeBtn.hidden = !!box.value;
      if (!box.value) box.hidden = true;
      fitFinish();
      if (hint.textContent === 'Tap again to stop.') hint.textContent = '';
      saveLog(id, { note: box.value.trim() });
    };
    try { rec.start(); } catch { hint.textContent = 'Couldn’t listen. Type it instead.'; voice = null; return; }
    btn.setAttribute('aria-pressed', 'true');
    label.textContent = 'Listening…';
    hint.textContent = 'Tap again to stop.';
    navigator.vibrate?.(20);
  }

  let poster = null; // what the finish screen is showing: { run, o }
  let levelUp = null; // set when a finished run crosses a level: { from, to, total }
  /** The level-up moment: the medal's rim sweeps full, the number rolls over, gold flies out. */
  function showLevelUp() {
    const { from, to, total } = levelUp, el = $('#finish');
    levelUp = null; poster = null;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const sparks = calm ? '' : Array.from({ length: 16 }, (_, i) => `<i style="--a:${i * 22.5}deg;--d:${(0.9 + (i % 4) * 0.05).toFixed(2)}s"></i>`).join('');
    el.innerHTML = `
      <div class="levelup">
        <div class="levelup-stage">
          <div class="rays" aria-hidden="true"></div>
          <div class="sparks" aria-hidden="true">${sparks}</div>
          <div class="medal medal-big"><b class="was">${from}</b><b class="now">${to}</b></div>
        </div>
        <p class="levelup-kicker">Level up</p>
        <p class="levelup-title">Level ${to}</p>
        <p class="levelup-note">${total} tokens collected so far. A fresh trail of 20 starts now.</p>
        <button class="btn btn-primary" data-act="closeFinish">Keep going</button>
      </div>`;
    el.setAttribute('aria-label', `Level up. You reached level ${to}.`);
    $('button', el).focus();
    setTimeout(() => { tones([523, 659, 784, 1047, 1319], 0.11); navigator.vibrate?.([60, 50, 60, 50, 60, 50, 260]); }, calm ? 0 : 850); // lands with the number
  }
  const posterFile = () => new Promise(res => $('#poster').toBlob(blob => res(new File([blob], 'waymark-run.png', { type: 'image/png' })), 'image/png'));
  const canShareImage = () => { try { return !!navigator.canShare?.({ files: [new File([''], 'a.png', { type: 'image/png' })] }); } catch { return false; } };
  /** The end-of-run screen. `quiet` opens it later from History, without the fanfare. */
  async function celebrate(run, newBest, quiet) {
    const el = $('#finish'), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const colours = ['#D63A12', '#F5B301', '#FFFFFF', '#FF7A50'];
    const confetti = calm || quiet ? '' : Array.from({ length: 70 }, (_, i) =>
      `<i style="--x:${(Math.random() * 100).toFixed(1)}vw;--r:${Math.round(Math.random() * 720 - 360)}deg;--d:${(Math.random() * 0.9).toFixed(2)}s;--t:${(2.2 + Math.random() * 1.6).toFixed(2)}s;background:${colours[i % 4]}"></i>`).join('');
    const t = run.tokens;
    const summary = `${newBest ? 'New best on this route. ' : ''}${SPORTS[sportKey(run)].Noun}: ${distText(run.distance)} in ${fmtDur(run.duration)}, ${fmtRate(run.duration / run.distance, sportKey(run))}${t ? `, ${t.got} of ${t.of} tokens` : ''}.`;
    el.innerHTML = `
      <div class="finish-card">
        <canvas id="poster" width="${POSTER_W}" height="${POSTER_H}" role="img" aria-label="${esc(summary)}"></canvas>
        ${quiet ? '' : logBlock(run)}
        <div class="actions">
          <button class="btn" data-act="closeFinish">Done</button>
          <button class="btn btn-primary" data-act="sharePoster">${canShareImage() ? 'Share' : 'Save image'}</button>
        </div>
      </div>
      <div class="confetti" aria-hidden="true">${confetti}</div>`;
    el.hidden = false; el.classList.toggle('with-log', !quiet); el.scrollTop = 0;
    fitFinish();
    $('.sheet').inert = $('.mapwrap').inert = true;
    $('.btn-primary', el).focus({ preventScroll: true });
    if (!quiet) { fanfare(); navigator.vibrate?.([80, 60, 80, 60, 240]); }
    try { await Promise.all([document.fonts.load('italic 700 100px "Barlow Condensed"'), document.fonts.load('italic 600 80px "Barlow Condensed"'), document.fonts.load('600 30px Barlow')]); } catch { /* falls back to system fonts */ }
    poster = { run, o: { path: posterPath(run), newBest } };
    const canvas = $('#poster'), began = performance.now();
    const frame = now => {
      if (!canvas.isConnected) return;
      const p = calm ? 1 : Math.min(1, (now - began) / 2000);
      drawPoster(canvas, run, poster.o, 1 - (1 - p) ** 3); // the route draws itself, easing out
      canvas.classList.add('ready');
      if (p < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  async function sharePoster() {
    if (!poster) return;
    drawPoster($('#poster'), poster.run, poster.o, 1);
    const file = await posterFile(), run = poster.run;
    if (canShareImage()) {
      try { await navigator.share({ files: [file], title: `My ${SPORTS[sportKey(run)].noun}`, text: `${distText(run.distance)} in ${fmtDur(run.duration)}` }); } catch { /* closed without sharing */ }
    } else {
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('Image saved');
    }
  }
  const TOKEN_STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 5 2.1 4.400 4.800.6-3.500 3.300.9 4.700L12 15.700 7.700 18l.9-4.700L5.100 10l4.800-.6z"/></svg>';
  const TOKEN_GLYPH = {
    summit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.500 18.500 9.500 7l3.500 6 2-3 5.500 8.500z"/></svg>',   // a peak
    push: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.500 3 6 13.500h5l-1 7.500 8-11h-5.500z"/></svg>',            // a bolt
  };
  function drawTokens(group, tokens) {
    const next = tokens.findIndex(t => !t.got);
    // the marker itself only holds the position; the coin inside it is what grows and glows
    tokens.forEach((t, i) => group.marker(t.ll, `<span class="token ${t.got ? 'got' : ''} ${i === next ? 'next' : ''} ${TOKEN_GLYPH[t.kind] ? 'bonus' : ''}">${t.got ? '' : TOKEN_GLYPH[t.kind] || TOKEN_STAR}</span>`, { size: [26, 26], z: t.got ? 0 : i === next ? 3 : 2 }));
  }

  /* ---------- GPX import ---------- */
  function parseGpx(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Not XML');
    const name = doc.querySelector('trk > name, rte > name, metadata > name')?.textContent.trim() || '';
    const type = (doc.querySelector('trk > type, rte > type')?.textContent || '').toLowerCase();
    let groups = [...doc.querySelectorAll('trkseg')].map(seg => [...seg.querySelectorAll('trkpt')]);
    if (!groups.flat().length) groups = [...doc.querySelectorAll('rte')].map(rte => [...rte.querySelectorAll('rtept')]);
    const segs = groups.map(group => group.map(pt => ({
      lat: parseFloat(pt.getAttribute('lat')), lng: parseFloat(pt.getAttribute('lon')),
      t: Date.parse(pt.querySelector('time')?.textContent || ''), ele: parseFloat(pt.querySelector('ele')?.textContent),
    })).filter(p => Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180)).filter(seg => seg.length);
    return { name, segs, ride: /cycl|bik|ride/.test(type) };
  }
  /** A file with timestamps becomes a run; one without becomes a route. */
  async function importGpx(file, quiet) {
    try {
      if (file.size > 30e6) throw new Error('Too large');
      const { name, segs, ride } = parseGpx(await file.text()), all = segs.flat();
      if (all.length < 2) throw new Error('No points');
      const title = (name || file.name.replace(/\.gpx$/i, '')).slice(0, 60);
      const timed = all.every(p => Number.isFinite(p.t)) && all.at(-1).t > all[0].t;
      if (timed) {
        const t0 = all[0].t, points = [];
        let distance = 0;
        segs.forEach((seg, si) => seg.forEach((p, i) => {
          if (i) distance += dist([seg[i - 1].lat, seg[i - 1].lng], [p.lat, p.lng]);
          points.push([p.lat, p.lng, p.t, si, p.t - t0, Number.isFinite(p.ele) ? p.ele : null]);
        }));
        const secs = (all.at(-1).t - t0) / 1000;
        const run = { id: uid(), sport: ride || distance / secs > 5 ? 'ride' : 'run', started: t0, duration: secs, distance, points, routeName: null, routeId: null, imported: title };
        await putItem('runs', run);
        stopReplay(); state.tab = 'history'; state.seg = 'runs'; state.detail = { kind: 'runs', id: run.id };
        if (!quiet) { showTab(); toast(`${SPORTS[run.sport].Noun} imported`); }
      } else {
        const line = all.map(p => [p.lat, p.lng]);
        const route = { id: uid(), sport: ride ? 'ride' : 'run', created: Date.now(), name: title || 'Imported route', wps: [line[0], line.at(-1)], legs: [line], distance: lineLength(line), elev: null };
        await putItem('routes', route);
        stopReplay(); state.tab = 'history'; state.seg = 'routes'; state.detail = { kind: 'routes', id: route.id };
        if (!quiet) { showTab(); toast('Route imported'); }
      }
    } catch { toast(`Couldn’t read ${file.name ? `“${file.name.slice(0, 30)}”` : 'that file'}. It needs a GPX track or route.`); }
  }
  // The file picker. Two things matter on iPhone, above all in the home-screen app:
  //  - no "accept" filter: iOS has no file type for .gpx, so a filter leaves every GPX file greyed out;
  //  - the input must be in the page and not display:none, and is opened by a <label>, which iOS always honours.
  const gpxPicker = Object.assign(document.createElement('input'), { type: 'file', id: 'gpxFile', className: 'file-input', multiple: true });
  gpxPicker.setAttribute('aria-hidden', 'true'); gpxPicker.tabIndex = -1;
  gpxPicker.addEventListener('change', async () => {
    const files = [...gpxPicker.files];
    gpxPicker.value = '';
    for (const file of files) await importGpx(file, files.length > 1);
    if (files.length > 1) { state.detail = null; showTab(); toast(`${files.length} files imported`); }
  });
  document.body.append(gpxPicker);

  /* ---------- Efforts, rests and ghosts ---------- */
  /** A run as a timeline: distance covered (d), moving time (e) and clock time since the start (w), in ms. */
  function timeline(run) {
    const pts = run.points, t0 = pts[0][2], tl = [];
    let d = 0;
    pts.forEach((p, i) => {
      if (i && pts[i - 1][3] === p[3]) d += dist(pts[i - 1], p);
      tl.push({ ll: [p[0], p[1]], d, e: p[4], w: p[2] - t0 });
    });
    return tl;
  }
  /** Where a timeline is when `key` (w, e or d) reaches v. */
  function at(tl, key, v) {
    if (v <= tl[0][key]) return tl[0];
    if (v >= tl.at(-1)[key]) return { ...tl.at(-1), done: true };
    let lo = 0, hi = tl.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (tl[mid][key] <= v) lo = mid; else hi = mid; }
    const a = tl[lo], b = tl[hi], f = (v - a[key]) / ((b[key] - a[key]) || 1), mix = k => a[k] + (b[k] - a[k]) * f;
    return { ll: [a.ll[0] + (b.ll[0] - a.ll[0]) * f, a.ll[1] + (b.ll[1] - a.ll[1]) * f], d: mix('d'), e: mix('e'), w: mix('w') };
  }
  const effortCache = new Map();
  /** Timeline plus rests: any stretch of 15 s or more spent paused or standing (under 0.7 m/s). */
  function effort(run) {
    if (effortCache.has(run.id)) return effortCache.get(run.id);
    const tl = timeline(run), rests = [];
    for (let i = 1; i < tl.length; i++) {
      const dw = tl[i].w - tl[i - 1].w, dd = tl[i].d - tl[i - 1].d;
      if (dw >= 15000 && dd / (dw / 1000) < 0.7) rests.push({ ll: tl[i - 1].ll, w: tl[i - 1].w, dur: dw });
    }
    const total = tl.at(-1).w, rested = rests.reduce((sum, r) => sum + r.dur, 0);
    const out = { tl, rests, total, rested, moving: total - rested };
    effortCache.set(run.id, out);
    return out;
  }
  const restText = e => e.rests.length ? `Rested ${fmtDur(e.rested / 1000)} in ${e.rests.length} ${e.rests.length === 1 ? 'stop' : 'stops'}` : 'No rests';
  const effortsOf = (routeId, sport) => routeId ? data.runs.filter(r => r.routeId === routeId && (!sport || sportKey(r) === sport)) : [];
  const bestOf = runs => runs.reduce((best, r) => !best || r.duration < best.duration ? r : best, null);

  /* Replay: one run, or two on the same route, played back on the clock so rests show as the dot standing still. */
  function startReplay(run, other) {
    const runs = other ? [run, other] : [run];
    const efforts = runs.map(effort), total = Math.max(...efforts.map(e => e.total), 1000);
    state.replay = { runs, efforts, total, t: 0, rate: Math.max(1, total / 40000), playing: !matchMedia('(prefers-reduced-motion: reduce)').matches, last: 0, markers: [], raf: 0 };
    state.tab = 'history';
    showTab();
    if (state.replay.playing) state.replay.raf = requestAnimationFrame(replayTick);
  }
  function stopReplay() {
    if (!state.replay) return;
    cancelAnimationFrame(state.replay.raf);
    state.replay = null;
  }
  function drawReplay() {
    const g = layers.history, r = state.replay; g.clearLayers(); r.markers = [];
    [...r.runs.keys()].reverse().forEach(k => {       // the ghost goes underneath
      segments(r.runs[k].points).forEach(seg => drawLine(g, seg, k ? { under: true } : {}));
      r.efforts[k].rests.forEach(rest => g.marker(rest.ll, `<span class="mark rest ${k ? 'rest-ghost' : ''}">${fmtDur(rest.dur / 1000)}</span>`, { size: [44, 22], z: 2 }));
    });
    r.runs.forEach((run, k) => {
      r.markers[k] = g.marker(run.points[0], '', { className: `runner ${k ? 'runner-ghost' : ''}`, size: [22, 22], z: k ? 4 : 5 });
    });
    fitTo(r.runs.flatMap(run => run.points));
  }
  function replayTick(now) {
    const r = state.replay; if (!r) return;
    if (r.last) r.t = Math.min(r.total, r.t + (now - r.last) * r.rate);
    r.last = now;
    if (r.t >= r.total) r.playing = false;
    paintReplay();
    if (r.playing) r.raf = requestAnimationFrame(replayTick); else r.last = 0;
  }
  function paintReplay() {
    const r = state.replay; if (!r || !$('#rpClock')) return;
    const pos = r.efforts.map(e => at(e.tl, 'w', r.t));
    pos.forEach((p, k) => { r.markers[k]?.setLngLat(ll2(p.ll)); $(`#rpD${k}`).textContent = distText(p.d); });
    $('#rpClock').textContent = fmtDur(r.t / 1000);
    $('#rpSeek').value = Math.round(r.t / r.total * 1000);
    $('#playBtn').textContent = r.playing ? 'Pause' : r.t >= r.total ? 'Replay' : 'Play';
    const resting = r.efforts[0].rests.some(x => r.t >= x.w && r.t < x.w + x.dur);
    let gap = '';
    if (pos[1] && Math.abs(pos[0].d - pos[1].d) > 5) {
      // how long ago the one in front was where the one behind is now
      const ahead = pos[0].d > pos[1].d, lead = r.efforts[ahead ? 0 : 1].tl, behind = pos[ahead ? 1 : 0];
      gap = `${fmtDur((r.t - at(lead, 'd', behind.d).w) / 1000)} ${ahead ? 'ahead' : 'behind'}`;
    } else if (pos[1]) gap = 'Level';
    $('#rpGap').textContent = [pos[0].done ? 'Finished' : resting ? 'Resting' : '', gap].filter(Boolean).join(' · ') || NBSP;
  }
  function viewReplay() {
    const r = state.replay, two = r.runs.length > 1;
    const head = (run, k) => `<th><span class="sw ${k ? 'sw-ghost' : ''}"></span>${fmtDay(run.started)}<br><span class="foot">${fmtTime(run.started)}</span></th>`;
    const line = (label, fn) => `<tr><td>${label}</td>${r.efforts.map((e, k) => `<td>${fn(e, r.runs[k], k)}</td>`).join('')}</tr>`;
    return `
      <button class="back" data-act="endReplay">${svg('left')}Back</button>
      <div class="replay-bar">
        <button class="btn btn-auto" id="playBtn" data-act="togglePlay">Pause</button>
        <p class="title" id="rpClock">0:00</p>
        <input type="range" id="rpSeek" min="0" max="1000" value="0" aria-label="Position in the replay">
      </div>
      <p class="muted" id="rpGap">${NBSP}</p>
      <table class="compare">
        <thead><tr><th></th>${r.runs.map(head).join('')}</tr></thead>
        <tbody>
          ${line('Distance', (e, run, k) => `<span id="rpD${k}">${distText(0)}</span>`)}
          ${line('Total time', e => fmtDur(e.total / 1000))}
          ${line('Moving', e => fmtDur(e.moving / 1000))}
          ${line('Rested', e => fmtDur(e.rested / 1000))}
          ${line('Stops', e => e.rests.length)}
        </tbody>
      </table>
      ${two ? '' : '<p class="foot">Run a route twice to compare efforts.</p>'}`;
  }

  /* ---------- History ---------- */
  const byNewest = { runs: (a, b) => b.started - a.started, routes: (a, b) => b.created - a.created };
  async function putItem(kind, item) {
    await db.put(kind, item);
    const i = data[kind].findIndex(x => x.id === item.id);
    if (i >= 0) data[kind][i] = item; else data[kind].push(item);
    data[kind].sort(byNewest[kind]);
  }
  const currentDetail = () => state.detail && data[state.detail.kind].find(x => x.id === state.detail.id);

  async function deleteDetail() {
    const kind = state.detail.kind, item = currentDetail();
    await db.del(kind, item.id);
    data[kind] = data[kind].filter(x => x.id !== item.id);
    state.detail = null; showTab();
    toast(kind === 'runs' ? `${SPORTS[sportKey(item)].Noun} deleted` : 'Route deleted', { label: 'Undo', fn: async () => { await putItem(kind, item); render(); } });
  }
  let shownDetail = null, shownFollow = null;
  function drawDetail() {
    const g = layers.history; g.clearLayers();
    const item = currentDetail(); if (!item) { shownDetail = null; return; }
    const sweep = shownDetail !== item.id ? drawIn : x => x; // sweep the line in once, not on every redraw
    shownDetail = item.id;
    ensureElevation();
    if (state.detail.kind === 'routes') {
      const line = item.legs.flat();
      sweep(drawLine(g, line)); unitMarks(g, line);
      dot(g, line.at(-1), 'end'); dot(g, line[0], 'start');
      fitTo(line);
    } else {
      segments(item.points).forEach(seg => sweep(drawLine(g, seg)));
      dot(g, item.points.at(-1), 'end'); dot(g, item.points[0], 'start');
      fitTo(item.points);
    }
  }
  function splits(run) {
    const step = unit().m, out = [];
    let acc = 0, next = step, lastT = 0;
    for (const seg of segments(run.points)) {
      for (let i = 1; i < seg.length; i++) {
        const d = dist(seg[i - 1], seg[i]);
        while (d > 0 && acc + d >= next) {
          const t = seg[i - 1][4] + (seg[i][4] - seg[i - 1][4]) * ((next - acc) / d);
          out.push((t - lastT) / 1000); lastT = t; next += step;
        }
        acc += d;
      }
    }
    return out;
  }
  function exportGpx() {
    const item = currentDetail(), isRun = state.detail.kind === 'runs';
    const name = isRun ? `${SPORTS[sportKey(item)].Noun} ${fmtDay(item.started)}` : item.name;
    const segs = isRun ? segments(item.points) : [item.legs.flat()];
    const body = segs.map(seg => '<trkseg>' + seg.map(p =>
      `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}">${isRun ? `<time>${new Date(p[2]).toISOString()}</time>` : ''}</trkpt>`).join('') + '</trkseg>').join('');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Waymark" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(name)}</name><type>${SPORTS[sportKey(item)].gpx}</type>${body}</trk></gpx>`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([xml], { type: 'application/gpx+xml' }));
    a.download = `${name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'waymark'}.gpx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------- Views ---------- */
  const GLYPH = {
    route: ICON_ROUTE,
    watch: '<circle cx="12" cy="13" r="7"/><path d="M12 13V9M10 3h4"/>',
    pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.800-7 11-7 11z"/><path d="m4 4 16 16"/>',
    right: '<path d="m9 6 6 6-6 6"/>',
    left: '<path d="m15 6-6 6 6 6"/>',
  };
  const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${GLYPH[name]}</svg>`;
  const stateView = ({ glyph, title, body, action }) => `
    <div class="state">${svg(glyph)}<h2>${title}</h2><p>${body}</p>
    ${action ? `<button class="btn btn-auto" data-act="${action.act}">${action.label}</button>` : ''}</div>`;
  const hero = (m, id = '') => `<p class="hero"><span ${id && `id="${id}"`}>${fmtDist(m)}</span> <button class="unit" data-act="toggleUnits" aria-label="Distances in ${state.units === 'mi' ? 'miles' : 'kilometres'}. Switch to ${state.units === 'mi' ? 'kilometres' : 'miles'}">${unit().label}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 9 4-4 4 4M8 15l4 4 4-4"/></svg></button></p>`;

  /** Run or ride: decides which paths routes follow, pace or speed, and how tokens and turn warnings are spaced. */
  const sportSeg = () => `
    <div class="seg seg-sport" role="group" aria-label="Activity">
      ${['run', 'ride'].map(k => `<button data-sport="${k}" aria-pressed="${state.sport === k}">${sportIcon(k)}${SPORTS[k].Noun}</button>`).join('')}
    </div>`;
  const LOOP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 3l3 3-3 3"/><path d="M4 12V9a3 3 0 0 1 3-3h13"/><path d="M7 21l-3-3 3-3"/><path d="M20 12v3a3 3 0 0 1-3 3H4"/></svg>';
  const STEP_ICON = { less: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12"/></svg>', more: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12M12 6v12"/></svg>' };
  /** Make the loop a step shorter or longer (whole units; halves under 2). */
  function stepLoop(dir) {
    const typed = parseFloat(String($('#loopDist')?.value).replace(',', '.')), now = typed > 0 ? typed : loopTarget();
    const step = (dir < 0 ? now <= 2 : now < 2) ? 0.5 : 1;
    state.loopDist = Math.min(60, Math.max(0.5, Math.round((now + dir * step) * 2) / 2)); store.set('loopDist', state.loopDist);
    const field = $('#loopDist'); if (field) field.value = state.loopDist;
  }
  function stepFit(dir) {
    const field = $('#fitDist'), typed = parseFloat(String(field?.value).replace(',', '.')), now = typed > 0 ? typed : loopTarget();
    const step = (dir < 0 ? now <= 2 : now < 2) ? 0.5 : 1;
    state.fitDist = Math.min(100, Math.max(0.5, Math.round((now + dir * step) * 2) / 2));
    if (field) field.value = state.fitDist;
  }
  function viewPlan() {
    if (state.planHelp) return `
      <div class="head head-mid"><h2 class="title">Planning a route</h2><button class="link" data-act="planHelp">Done</button></div>
      <dl class="help">${PLAN_HELP.map(([term, what]) => `<div><dt>${term}</dt><dd>${what}</dd></div>`).join('')}</dl>`;
    if (loopBusy && !plan.wps.length) return `
      <div class="head"><div>${skel('150px', 54)}<p>${skel('210px', 16)}</p><p>${skel('170px', 16)}</p></div></div>
      <p class="muted" role="status">Finding a ${loopTarget()}${NBSP}${unit().label} loop…</p>
      <div class="actions">${skel('100%', 48, 'skel-pill')}</div>`;
    // Nothing drawn yet: the two ways to start, the one with a button last (nearest the thumb).
    if (!plan.wps.length) return sportSeg() + `
      <h2 class="start-title">New ${SPORTS[state.sport].noun} route</h2>
      <div class="start-way">
        <span class="start-icon">${svg('route')}</span>
        <p><b>Draw it</b><br><span class="muted">Tap the map to start.</span></p>
      </div>
      <div class="start-way start-loop">
        <span class="start-icon">${LOOP_ICON}</span>
        <p><b>Or get a loop</b><br><span class="muted">A round trip from here.</span></p>
        <div class="start-go">
        <div class="stepper" role="group" aria-label="Loop distance">
          <button data-act="loopLess" aria-label="Shorter">${STEP_ICON.less}</button>
          <span class="loop-field"><input class="num-input" id="loopDist" type="text" inputmode="decimal" enterkeyhint="go" autocomplete="off" maxlength="5" aria-label="Loop distance in ${unit().label}" value="${loopTarget()}"> <span class="muted">${unit().label}</span></span>
          <button data-act="loopMore" aria-label="Longer">${STEP_ICON.more}</button>
        </div>
        <button class="btn btn-primary" data-act="suggestLoop" ${loopBusy ? 'disabled data-busy' : ''}>${loopBusy ? 'Finding…' : 'Find a loop'}</button>
        </div>
      </div>`;
    const d = lineLength(planLine()), ready = plan.legs.length > 0, { pace } = usualPace(state.sport);
    // What the route is (distance, then three facts), then what to do with it. The editing tools take one row.
    return `
      <div class="head plan-head">
        ${hero(d)}
        <button class="link" data-act="clear">Clear</button>
      </div>
      ${ready ? `<div class="facts">
        <div><b>${durWords(d * pace)}</b><span>at ${fmtRate(pace, state.sport)}</span></div>
        <div class="facts-elev" id="planElev">${planElevText()}</div>
      </div>` : '<p class="muted plan-next">Tap the next point.</p>'}
      ${sportSeg()}
      ${plan.wps.length > 1 && state.resizing ? `<div class="resize-row">
        <div class="stepper" role="group" aria-label="New distance">
          <button data-act="fitLess" aria-label="Shorter">${STEP_ICON.less}</button>
          <span class="loop-field"><input class="num-input" id="fitDist" type="text" inputmode="decimal" enterkeyhint="go" autocomplete="off" maxlength="5" data-change="fitDist" aria-label="New distance in ${unit().label}" value="${state.fitDist ?? loopTarget()}"> <span class="muted">${unit().label}</span></span>
          <button data-act="fitMore" aria-label="Longer">${STEP_ICON.more}</button>
        </div>
        <button class="btn" data-act="resizePlan" ${fitBusy ? 'disabled data-busy' : ''}>${fitBusy ? 'Resizing…' : 'Resize'}</button>
        <button class="resize-close" data-act="toggleResize" aria-label="Close resize"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>` : `<div class="plan-tools">
        <label class="tool-switch"><input class="switch" type="checkbox" role="switch" data-change="snap" ${plan.snap ? 'checked' : ''}><span>Follow ${state.sport === 'ride' ? 'roads' : 'paths'}</span></label>
        ${plan.wps.length > 1 ? '<button class="btn btn-auto btn-small" data-act="toggleResize">Resize</button>' : ''}
      </div>`}
      <div class="actions">
        <button class="btn" data-act="runPlan" ${ready ? '' : 'disabled'}>${SPORTS[state.sport].follow}</button>
        <button class="btn btn-primary" data-act="save" ${ready ? '' : 'disabled'}>Save route</button>
      </div>`;
  }

  function viewRun() {
    const r = state.run;
    if (!r && state.geo === 'denied') return stateView({
      glyph: 'pin', title: 'Location is off',
      body: 'Allow it in browser settings.',
      action: { act: 'retryGeo', label: 'Try again' },
    });
    if (!r && state.geo === 'unsupported') return stateView({
      glyph: 'pin', title: 'No location on this browser', body: 'You can still plan and export routes.',
    });
    // Before the start there is nothing to measure, so the panel says what you are about to do instead of showing zeros.
    if (!r) {
      const f = state.follow, S = SPORTS[state.sport], best = f && bestOf(effortsOf(f.id, state.sport));
      return `
      ${sportSeg()}
      <div class="ready">
        <p class="ready-kicker">${f ? 'Following' : 'No route'}</p>
        <h2 class="ready-title">${f ? esc(f.name) : `Free ${S.noun}`}</h2>
        <p class="muted">${f ? `${distText(f.distance)}${best ? ` · Your best ${fmtDur(best.duration)}` : ''}` : 'Measured as you go.'}</p>
        <p class="foot center ${state.geo !== 'ready' ? 'finding' : ''}" id="gpsLine" ${gpsQuiet() ? 'hidden' : ''}>${gpsText()}</p>
        <button class="link" data-act="${f ? 'unfollow' : 'goPlan'}">${f ? 'Remove route' : 'Pick a route'}</button>
      </div>
      <p class="foot center ready-note">Keep the screen on. Lock it for your pocket.</p>
      <div class="actions"><button class="btn btn-primary" data-act="start">${S.start}</button></div>`;
    }
    const sec = r ? elapsedMs(r) / 1000 : 0;
    const following = state.follow && !r ? `
      <div class="following"><p class="muted">Following ${esc(state.follow.name)}, ${distText(state.follow.distance)}</p>
      ${r ? '' : '<button class="link" data-act="unfollow">Remove</button>'}</div>` : '';
    const best = !r && bestOf(effortsOf(state.follow?.id, state.sport));
    const ghostLine = r?.ghostId ? `<p class="foot center" id="ghostLine">${ghostText(r, sec * 1000)}</p>`
      : best ? `<p class="foot center">You’ll race your best here, ${fmtDur(best.duration)}.</p>` : '';
    const sport = r ? sportKey(r) : state.sport;
    const buttons = !r ? `<button class="btn btn-primary" data-act="start">${SPORTS[sport].start}</button>`
      : r.paused ? '<button class="btn" data-act="finish">Finish</button><button class="btn btn-primary" data-act="resume">Resume</button>'
      : '<button class="btn" data-act="lock">Lock screen</button><button class="btn btn-primary" data-act="pause">Pause</button>';
    return `
      ${r ? '' : sportSeg()}
      <div class="stats">
        ${hero(r ? r.distance : 0, 'rDist')}
        <dl class="pair">
          <div><dd id="rTime">${fmtDur(sec)}</dd><dt>${r?.paused ? 'Paused' : 'Time'}</dt></div>
          <div><dd id="rPace">${r && r.distance > 20 ? fmtRate(sec / r.distance, sport) : '—'}</dd><dt>${r?.tokens ? rateLabel(sport).replace('Average', 'Avg') : rateLabel(sport)}</dt></div>
          ${r?.tokens ? `<div><dd id="rTok">${tokenCount(r)}</dd><dt>Tokens</dt></div>` : ''}
        </dl>
      </div>
      ${following}
      ${ghostLine}
      <p class="foot center ${state.geo !== 'ready' ? 'finding' : ''}" id="gpsLine" ${gpsQuiet() ? 'hidden' : ''}>${gpsText()}</p>
      ${r ? '' : '<p class="foot center">Keep this screen open while you’re out. Browsers stop GPS when the phone locks.</p>'}
      <div class="actions">${buttons}</div>`;
  }

  /**
   * Tokens add up across runs: every 20 is a level. Shown as a medal whose rim fills as you go, beside
   * a trail of 20 markers, one per token, so progress is counted rather than estimated from a bar.
   */
  function levelCard() {
    const total = data.runs.reduce((sum, x) => sum + (x.tokens?.got || 0), 0), level = 1 + Math.floor(total / 20), into = total % 20;
    const pips = [0, 5, 10, 15].map(g => `<span>${[0, 1, 2, 3, 4].map(j => `<i class="${g + j < into ? 'on' : ''}" style="--k:${g + j}"></i>`).join('')}</span>`).join(''); // in fives, like a tally
    return `<div class="level" role="img" aria-label="Level ${level}. ${into} of 20 tokens towards level ${level + 1}.">
      <div class="medal" style="--p:${into / 20}"><b>${level}</b></div>
      <div class="level-body">
        <div class="level-head"><span class="level-name">Level ${level}</span><span class="level-count"><b>${into}</b> / 20</span></div>
        <div class="trail">${pips}</div>
        <p class="foot">${total ? `${20 - into} ${20 - into === 1 ? 'token' : 'tokens'} to level ${level + 1}` : 'Follow a saved route to collect tokens'}</p>
      </div>
    </div>`;
  }
  function viewHistory() {
    if (state.replay) return viewReplay();
    if (state.detail && currentDetail()) return viewDetail();
    state.detail = null;
    const runs = state.seg === 'runs', items = data[state.seg];
    const rows = items.map(x => runs ? `
      <li><button class="item" data-open="${x.id}" aria-label="${SPORTS[sportKey(x)].Noun}, ${fmtDay(x.started)}, ${distText(x.distance)}">${sportIcon(sportKey(x))}
        <span class="lead"><span class="name">${fmtDay(x.started)}</span><br><span class="foot">${fmtTime(x.started)} · ${fmtDur(x.duration)} · ${fmtRate(x.duration / x.distance, sportKey(x))}</span></span>
        <span class="value">${distText(x.distance)}</span>${svg('right')}</button></li>` : `
      <li><button class="item" data-open="${x.id}">${sportIcon(sportKey(x))}
        <span class="lead"><span class="name">${esc(x.name)}</span><br><span class="foot">Saved ${fmtDay(x.created)}</span></span>
        <span class="value">${distText(x.distance)}</span>${svg('right')}</button></li>`).join('');
    const empty = runs
      ? stateView({ glyph: 'watch', title: 'No activities yet', body: 'Your runs and rides show up here.', action: { act: 'goRun', label: 'Start tracking' } })
      : stateView({ glyph: 'route', title: 'No routes yet', body: 'Saved routes show up here.', action: { act: 'goPlan', label: 'Plan a route' } });
    // The level and the switch stay put; only the list below them changes.
    return `
      ${levelCard()}
      <div class="hist-bar">
        <div class="seg" role="group" aria-label="Show">
          <button data-seg="runs" aria-pressed="${runs}">Activities</button>
          <button data-seg="routes" aria-pressed="${!runs}">Routes</button>
        </div>
        <label class="btn btn-auto" for="gpxFile" role="button" tabindex="0" aria-label="Import GPX files">Import</label>
      </div>
      <div class="hist-list">${items.length ? `<ul class="list">${rows}</ul>` : empty}</div>`;
  }

  /* ---------- Updates ----------
     The app can't see a new release unless it looks. It takes a fingerprint of its own files when it
     starts, then looks again whenever you come back to it, when a connection returns, and every half
     hour. A different fingerprint means a newer version is on the server (the look itself also saves
     that version for offline). Nothing reloads by itself: you get a notice, a dot on Settings, and a
     Reload button, and none of it interrupts a run. */
  const APP_FILES = ['index.html', 'app.js', 'mapstyle.js', 'styles.css', 'sw.js'];
  const update = { mine: null, latest: null, status: 'checking', checkedAt: 0, told: false };
  /** A short id for the app's files: the saved copy this launch is running from, or (fresh) what the server has now. */
  async function fingerprint(fresh = true) {
    const parts = await Promise.all(APP_FILES.map(async f => {
      const res = await fetch(f, fresh ? { cache: 'no-cache' } : {});
      if (!res.ok) throw new Error('unreachable');
      return { text: await res.text(), when: Date.parse(res.headers.get('last-modified')) || 0 };
    }));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.map(p => p.text).join('\n')));
    return { id: [...new Uint8Array(hash)].slice(0, 3).map(b => b.toString(16).padStart(2, '0')).join(''), when: Math.max(...parts.map(p => p.when)) };
  }
  const busyWithRun = () => !!state.run || !$('#finish').hidden || !$('#pocket').hidden;
  function updateChanged() {
    $('.tab[data-tab="settings"]').classList.toggle('has-update', update.status === 'ready');
    $('.tab[data-tab="settings"]').setAttribute('aria-label', update.status === 'ready' ? 'Settings, update ready' : 'Settings');
    if (state.tab === 'settings') render(); // the block moves to the top of Settings when an update is waiting
    if (update.status === 'ready' && !update.told && !busyWithRun()) {
      update.told = true;
      toast('Update ready', { label: 'Reload', fn: reloadApp });
    }
  }
  async function checkForUpdate(manual) {
    if (!navigator.onLine) { update.status = update.status === 'ready' ? 'ready' : 'offline'; return updateChanged(); }
    if (manual) { update.status = 'checking'; updateChanged(); }
    const began = Date.now();
    try {
      // The app opens from its saved copy without waiting for the network, so read that copy first: it is
      // the version running. Asking the server afterwards also saves the newer files for the next open.
      if (!update.mine) update.mine = await fingerprint(false);
      const seen = await fingerprint();
      update.latest = seen; update.checkedAt = Date.now();
      update.status = seen.id !== update.mine.id ? 'ready' : 'current';
    } catch { update.status = update.status === 'ready' ? 'ready' : 'offline'; }
    if (manual) await new Promise(done => setTimeout(done, Math.max(0, 600 - (Date.now() - began)))); // let "Checking…" be seen
    updateChanged();
  }
  function reloadApp() {
    if (state.run) return toast('Finish your run first.');
    location.reload();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - update.checkedAt > 5 * 60000) checkForUpdate(); });
  window.addEventListener('online', () => checkForUpdate());
  setInterval(() => { if (!document.hidden) checkForUpdate(); }, 30 * 60000);

  const MARK = '<svg viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="aboutGrad" gradientUnits="userSpaceOnUse" x1="36" y1="86" x2="84" y2="34"><stop offset="0" stop-color="#F5B301"/><stop offset="1" stop-color="#FF5A2E"/></linearGradient></defs><path d="M36 86h31a13 13 0 0 0 0-26H53a13 13 0 0 1 0-26h31"/><circle cx="36" cy="86" r="8"/><circle cx="84" cy="34" r="8"/></svg>';
  const versionFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  /** Which version this is, whether a newer one is waiting, and the button to take it. */
  function aboutBlock() {
    const v = update.mine, ready = update.status === 'ready';
    const status = {
      checking: `<span class="about-status">${skel('92px', 14)}</span>`,
      current: '<span class="about-status ok"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>Up to date</span>',
      ready: '<span class="about-status new"><i></i>Update ready</span>',
      offline: '<span class="about-status">Offline, using the saved copy</span>',
    }[update.status];
    return `
      <div class="about ${ready ? 'is-ready' : ''}" id="about">
        <div class="about-main">
          <span class="about-tile">${MARK}</span>
          <div class="about-text">
            <b>Waymark</b>
            <span role="status">${status}</span>
            <span class="about-version">${v ? `<span>Version ${v.id}</span>${v.when ? ` <span>${versionFmt.format(v.when)}</span>` : ''}` : skel('150px', 12)}</span>
          </div>
          ${ready || update.status === 'checking' ? '' : '<button class="link about-check" data-act="checkUpdate">Check</button>'}
        </div>
        ${ready ? `<div class="about-new">
          <button class="btn btn-primary" data-act="reloadApp">Reload to update</button>
          <p class="foot">Your runs, routes and settings stay.</p>
        </div>` : ''}
      </div>`;
  }

  function viewSettings() {
    const toggle = (label, key, on) => `<label class="row"><span>${label}</span><input class="switch" type="checkbox" role="switch" data-change="${key}" ${on ? 'checked' : ''}></label>`;
    return `
      <h2 class="title">Settings</h2>
      ${update.status === 'ready' ? aboutBlock() : ''}
      <div class="settings">
        <div class="row"><span>Distance units</span>
          <div class="seg seg-small" role="group" aria-label="Distance units">
            <button data-units="km" aria-pressed="${state.units === 'km'}">km</button>
            <button data-units="mi" aria-pressed="${state.units === 'mi'}">mi</button>
          </div></div>
        <div class="row"><span>Appearance</span>
          <div class="seg seg-small" role="group" aria-label="Appearance">
            ${['auto', 'light', 'dark'].map(t => `<button data-theme-set="${t}" aria-pressed="${state.theme === t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}
          </div></div>
        ${toggle('Map faces ahead', 'headingUp', state.headingUp)}
        ${toggle('Spoken turn cues', 'voice', state.voiceOn)}
        ${toggle('Checkpoint tokens', 'tokens', state.tokensOn)}
      </div>
      <div class="settings"><div class="row"><span>How Waymark works</span><button class="btn btn-auto btn-small" data-act="showIntro">Show intro</button></div></div>
      ${update.status === 'ready' ? '' : aboutBlock()}
      <p class="foot">Map © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors, drawn from <a href="https://openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> data served by <a href="https://openfreemap.org/" target="_blank" rel="noopener">OpenFreeMap</a>.</p>
      <p class="foot">Everything is stored on this device only. Export what you want to keep.</p>`;
  }
  function viewDetail() {
    const item = currentDetail(), back = `<button class="back" data-act="back">${svg('left')}History</button>`;
    if (state.detail.kind === 'routes') {
      const runs = effortsOf(item.id), best = bestOf(runs);
      const efforts = runs.length ? `
        <div>
          <div class="head head-mid"><h3 class="title">Efforts</h3><button class="btn btn-auto btn-small" data-act="replayRoute">Replay</button></div>
          <ul class="list">${runs.map(x => `
            <li><button class="item" data-open-run="${x.id}">${sportIcon(sportKey(x))}
              <span class="lead"><span class="name">${fmtDay(x.started)}</span><br><span class="foot">${x === best && runs.length > 1 ? 'Best · ' : ''}${restText(effort(x))}</span></span>
              <span class="value">${fmtDur(x.duration)}</span>${svg('right')}</button></li>`).join('')}</ul>
        </div>` : '';
      return `
      ${back}
      <input class="name-input" value="${esc(item.name)}" data-change="rename" aria-label="Route name" maxlength="60" enterkeyhint="done">
      <div>${hero(item.distance)}<p class="muted">${estimate(item.distance, sportKey(item))}</p></div>
      <div>${elevBlock(item)}</div>
      <div class="actions">
        <button class="btn" data-act="editRoute">Edit</button>
        <button class="btn" data-act="gpx">Export GPX</button>
      </div>
      ${efforts}
      <p class="center"><button class="link" data-act="delete">Delete route</button></p>
      <div class="actions"><button class="btn btn-primary" data-act="runRoute">${sportIcon(sportKey(item), 'sport inline')}${SPORTS[sportKey(item)].follow}</button></div>`; // last, so it stays pinned in reach
    }
    const sp = splits(item), linked = data.routes.some(x => x.id === item.routeId);
    return `
      ${back}
      <div><h2 class="title title-sport">${sportIcon(sportKey(item))}${SPORTS[sportKey(item)].Noun} · ${fmtDay(item.started)}, ${fmtTime(item.started)}</h2>
      ${item.routeName ? `<p class="muted">Followed ${esc(item.routeName)}</p>` : item.imported ? `<p class="muted">${esc(item.imported)}</p>` : ''}</div>
      ${hero(item.distance)}
      <div>
        <div class="row"><span class="muted">Time</span><span class="value">${fmtDur(item.duration)}</span></div>
        <div class="row"><span class="muted">${rateLabel(sportKey(item))}</span><span class="value">${fmtRate(item.duration / item.distance, sportKey(item))}</span></div>
        <div class="row"><span class="muted">Rests</span><span class="value">${effort(item).rests.length ? `${fmtDur(effort(item).rested / 1000)} in ${effort(item).rests.length}` : 'None'}</span></div>
        ${item.tokens ? `<div class="row"><span class="muted">Tokens</span><span class="value">${item.tokens.got === item.tokens.of ? `All ${item.tokens.of}` : `${item.tokens.got} of ${item.tokens.of}`}</span></div>` : ''}
        ${elevBlock(item)}
      </div>
      <div><h3 class="title">Log</h3>${logBlock(item)}</div>
      ${sp.length ? `<div class="splits"><h3 class="title">Splits</h3>${sp.map((s, i) =>
        `<div class="row"><span class="muted">${i + 1}${NBSP}${unit().label}</span><span class="value">${fmtDur(s)}</span></div>`).join('')}</div>` : ''}
      <div class="actions">
        ${linked ? '' : '<button class="btn btn-primary" data-act="runToRoute">Save as route</button>'}
        <button class="btn" data-act="shareRun">Share</button>
        <button class="btn" data-act="replayRun">Replay</button>
        <button class="btn" data-act="gpx">Export GPX</button>
      </div>
      <p class="center"><button class="link" data-act="delete">Delete ${SPORTS[sportKey(item)].noun}</button></p>`;
  }

  /* The panel can be pulled down to a slim bar with one line of figures, leaving the map most of the screen. */
  const grab = $('#grab');
  let sheetMin = false, grabY = null, grabDragged = false;
  function miniText() {
    const r = state.run;
    if (state.tab === 'run') return r ? `${distText(r.distance)} · ${fmtDur(elapsedMs(r) / 1000)}` : 'Run';
    if (state.tab === 'plan') return plan.legs.length ? distText(lineLength(planLine())) : 'Plan a route';
    return state.tab === 'settings' ? 'Settings' : 'History';
  }
  function setSheet(min) {
    const heightBefore = $('.sheet').offsetHeight;
    sheetMin = min;
    document.body.classList.toggle('sheet-min', min);
    grab.setAttribute('aria-expanded', !min);
    grab.setAttribute('aria-label', min ? 'Show the panel' : 'Shrink the panel for a bigger map');
    $('#mini').textContent = miniText();
    glideSheet(heightBefore);
  }
  grab.addEventListener('pointerdown', e => { grabY = e.clientY; grabDragged = false; try { grab.setPointerCapture(e.pointerId); } catch { /* not supported */ } });
  grab.addEventListener('pointerup', e => {
    if (grabY == null) return;
    const dy = e.clientY - grabY; grabY = null;
    if (Math.abs(dy) > 12) { grabDragged = true; setSheet(dy > 0); } // a drag sets it by direction; a tap toggles
  });
  grab.addEventListener('click', () => { if (grabDragged) grabDragged = false; else setSheet(!sheetMin); });

  let viewKey = '', lastFigure = null, sizeTimer;
  const sheetEl = $('.sheet');
  /** Glide the panel from the height it had to the height its new content needs. */
  function glideSheet(from) {
    sheetEl.style.transition = 'none'; sheetEl.style.height = '';
    const to = sheetEl.offsetHeight;
    sheetTarget = to; layoutMap();
    if (!phone.matches || !from || Math.abs(to - from) < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) { sheetEl.style.transition = ''; return; }
    sheetEl.classList.add('sizing');
    sheetEl.style.height = `${from}px`;
    void sheetEl.offsetHeight;
    sheetEl.style.transition = `height ${SLIDE_MS}ms ${EASE}`; // the same curve as the screens, so they move as one
    sheetEl.style.height = `${to}px`;
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => { sheetEl.style.transition = sheetEl.style.height = ''; sheetEl.classList.remove('sizing'); }, SLIDE_MS + 40);
  }
  new ResizeObserver(() => document.documentElement.style.setProperty('--sheet-h', `${sheetEl.offsetHeight}px`)).observe(sheetEl);
  const TAB_ORDER = ['plan', 'run', 'history', 'settings'];
  const EASE = 'cubic-bezier(.22, 1, .36, 1)', SLIDE_MS = 460; // one curve and one length for every slide
  let shown = null, segAt = {};
  /**
   * Which way the new screen comes from: right when moving to a later tab or deeper in, left when going
   * back, and 0 (a plain cross-fade) when the same screen just changes state.
   */
  function slideDirection(now) {
    if (!shown) return null;
    if (shown.tab !== now.tab) return Math.sign(TAB_ORDER.indexOf(now.tab) - TAB_ORDER.indexOf(shown.tab));
    if (shown.replay !== now.replay) return now.replay ? 1 : -1;
    if (shown.detail !== now.detail) return now.detail ? 1 : -1;
    return 0;
  }
  function render() {
    const heightBefore = sheetEl.offsetHeight;
    document.body.dataset.tab = state.tab;
    $('#mini').textContent = miniText();
    const view = $('#view');
    const now = { tab: state.tab, seg: state.seg, detail: state.detail?.id || '', replay: !!state.replay };
    const key = [now.tab, now.detail, now.replay, state.tab === 'plan' ? `${!!plan.wps.length}${state.planHelp ? 'help' : ''}` : '', state.tab === 'run' ? !!state.run : ''].join('|');
    const changed = key !== viewKey, dir = changed ? slideDirection(now) : null;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    // The outgoing screen is kept as a still copy so it can slide away while the new one slides in.
    let ghost = null;
    if (changed && dir != null && !calm) {
      ghost = view.cloneNode(true);
      ghost.removeAttribute('id'); ghost.classList.remove('enter'); ghost.classList.add('view-ghost'); ghost.inert = true;
      ghost.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
      Object.assign(ghost.style, { top: `${view.offsetTop}px`, height: `${view.offsetHeight}px` });
    }
    view.innerHTML = { plan: viewPlan, run: viewRun, history: viewHistory, settings: viewSettings }[state.tab]();
    if (changed) {
      viewKey = key; segAt = {};
      view.scrollTop = 0;
      view.classList.add('enter'); setTimeout(() => view.classList.remove('enter'), 1000); // lets charts and bars play once
      if (ghost) {
        sheetEl.insertBefore(ghost, view);
        const timing = { duration: SLIDE_MS, easing: EASE, fill: 'both' };
        ghost.animate([{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${-dir * 30}%)`, opacity: 0 }], timing).onfinish = () => ghost.remove();
        view.animate([{ transform: `translateX(${dir * 100}%)`, opacity: dir ? 1 : 0 }, { transform: 'translateX(0)', opacity: 1 }], { duration: SLIDE_MS, easing: EASE }); // no fill: it ends at rest
      }
    }
    else if (shown && shown.seg !== now.seg && !calm) {
      const list = $('.hist-list', view), from = now.seg === 'routes' ? 24 : -24; // the list eases in from the side its tab is on
      list?.animate([{ opacity: 0, transform: `translateX(${from}px)` }, { opacity: 1, transform: 'translateX(0)' }], { duration: 320, easing: EASE });
    }
    shown = now;
    // Segmented controls: the dark thumb slides from the old choice to the new one.
    view.querySelectorAll('.seg').forEach(seg => {
      const buttons = [...seg.children], i = buttons.findIndex(b => b.getAttribute('aria-pressed') === 'true'), name = seg.getAttribute('aria-label'), was = segAt[name];
      seg.style.setProperty('--n', buttons.length);
      seg.style.setProperty('--i', was ?? i);
      if (was != null && was !== i) { void seg.offsetWidth; seg.classList.add('slide'); seg.style.setProperty('--i', i); }
      segAt[name] = i;
    });
    for (const note of view.querySelectorAll('.note:not([hidden])')) growNote(note); // a saved note opens at its full height
    $('.tabs').style.setProperty('--tab-i', TAB_ORDER.indexOf(state.tab));
    const figure = $('.hero > span', view)?.textContent;
    if (state.tab === 'plan' && figure && lastFigure && figure !== lastFigure) $('.hero > span', view).classList.add('bump'); // the distance nudges when it changes
    lastFigure = state.tab === 'plan' ? figure : null;
    document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', t.dataset.tab === state.tab));
    const goSport = state.run ? sportKey(state.run) : state.sport; // the middle tab is named for what you're doing
    $('.tab[data-tab="run"] span').textContent = SPORTS[goSport].Noun;
    $('.tab[data-tab="run"] path').setAttribute('d', SPORTS[goSport].icon);
    const chips = $('#chips');
    chips.hidden = state.tab !== 'plan';
    for (const c of chips.querySelectorAll('[data-act="undo"], [data-act="outback"], [data-act="loop"]')) c.hidden = !plan.wps.length; // the ? stays
    // A tool that can't act right now stays tappable and says why, instead of going dead without a reason.
    const few = 'Add two points first.', closed = planClosed() ? 'Already ends at the start.' : '';
    const why = { undo: plan.undo.length ? '' : 'Nothing to undo yet.', outback: plan.legs.length ? closed : few, loop: plan.wps.length > 1 ? closed : few };
    for (const [act, reason] of Object.entries(why)) {
      const chip = $(`[data-act="${act}"]`, chips);
      chip.disabled = false; chip.dataset.why = reason; chip.setAttribute('aria-disabled', !!reason);
    }
    const another = $('[data-act="anotherLoop"]', chips);
    another.hidden = !plan.loop; another.disabled = loopBusy; another.textContent = loopBusy ? 'Finding…' : 'Another loop';
    drawCoach();
    glideSheet(heightBefore);
  }
  /** Switch what the map shows to match the tab, then render the sheet. */
  function showTab() {
    for (const [name, group] of Object.entries(layers)) group.show(name === state.tab);
    if (state.tab === 'plan') drawPlan();
    if (state.tab === 'run') { drawRun(); startGeo(); if (state.follow && !state.run) fitTo(state.follow.line); }
    if (state.tab === 'history') { if (state.replay) drawReplay(); else drawDetail(); }
    render(); layoutMap(); updateCue();
  }
  function go(tab) { stopReplay(); state.tab = tab; if (tab !== 'history') state.detail = null; showTab(); }

  /* ---------- Toast ---------- */
  let toastTimer;
  function toast(text, action) {
    const el = $('#toast');
    const hide = () => { el.classList.add('out'); setTimeout(() => { el.hidden = true; el.classList.remove('out'); }, 260); };
    el.classList.remove('out');
    el.innerHTML = `<span>${esc(text)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
    el.hidden = false;
    if (action) $('button', el).onclick = () => { hide(); action.fn(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, action ? 10000 : 4000);
  }

  /* ---------- Events ---------- */
  const actions = {
    showIntro: () => openWelcome(),
    endCoach() { state.coach = null; drawCoach(); },
    locate,
    undo: undoPlan, outback: outAndBack, clear: clearPlan, save: saveRoute,
    loop: () => { if (plan.wps.length > 1 && !planClosed()) queuePoint(plan.wps[0]); },
    runPlan() { state.follow = { name: 'your planned route', line: planLine(), distance: lineLength(planLine()), elev: plan.elev }; go('run'); },
    start: startRun, lock: lockScreen, pause: pauseRun, resume: resumeRun, finish: finishRun,
    unfollow() { state.follow = null; drawRun(); render(); },
    headingUp() {
      state.headingUp = !state.headingUp; store.set('headingUp', state.headingUp);
      if (state.headingUp) followMe = true;
      cameraKey = '';
      if (state.headingUp && state.me) goTo([state.me.lat, state.me.lng]); else layoutMap();
      toast(state.headingUp ? 'Map faces ahead' : 'North up');
    },
    toggleUnits() {
      state.units = state.units === 'mi' ? 'km' : 'mi'; store.set('units', state.units);
      showTab(); if (state.tab === 'plan' && plan.elev && $('#planElev')) $('#planElev').innerHTML = planElevText();
      toast(`Distances in ${state.units === 'mi' ? 'miles' : 'kilometres'}`);
    },
    sharePoster,
    shareRun() { const run = currentDetail(), runs = effortsOf(run.routeId); celebrate(run, runs.length > 1 && bestOf(runs) === run, true); },
    checkUpdate: () => checkForUpdate(true), reloadApp,
    closeFinish() {
      stopDictation();
      if (levelUp) return showLevelUp(); // the poster is followed by the level-up moment when one was earned
      stopDictation();
      poster = null; $('#finish').hidden = true; $('#finish').innerHTML = ''; $('.sheet').inert = $('.mapwrap').inert = false;
      render(); // the activity underneath picks up the log that was just filled in
      updateChanged(); // and an update notice held back during the run can show now
    },
    resizePlan,
    planHelp() { state.planHelp = !state.planHelp; render(); },
    loopLess: () => stepLoop(-1), loopMore: () => stepLoop(1),
    toggleResize() { state.resizing = !state.resizing; render(); },
    fitLess: () => stepFit(-1), fitMore: () => stepFit(1),
    suggestLoop: () => suggestLoop(false), anotherLoop: () => suggestLoop(true),
    retryGeo() { state.geo = 'idle'; startGeo(); render(); },
    goRun: () => go('run'), goPlan: () => go('plan'),
    back() { state.detail = null; showTab(); },
    dictate,
    typeNote(btn) { const box = $('.note', btn.closest('.log')); box.hidden = false; btn.hidden = true; fitFinish(); box.focus(); },
    replayRun() { const run = currentDetail(); startReplay(run, bestOf(effortsOf(run.routeId).filter(x => x.id !== run.id))); },
    replayRoute() { const runs = effortsOf(currentDetail().id); startReplay(runs[0], bestOf(runs.slice(1))); },
    endReplay() { stopReplay(); showTab(); },
    togglePlay() {
      const r = state.replay;
      if (r.t >= r.total) r.t = 0;
      r.playing = !r.playing; r.last = 0;
      cancelAnimationFrame(r.raf);
      if (r.playing) r.raf = requestAnimationFrame(replayTick); else paintReplay();
    },
    gpx: exportGpx, delete: deleteDetail,
    runRoute() { const r = currentDetail(); state.sport = sportKey(r); store.set('sport', state.sport); state.follow = { id: r.id, name: r.name, line: r.legs.flat(), distance: r.distance, elev: r.elev }; go('run'); },
    editRoute() {
      const r = currentDetail();
      plan.wps = r.wps.slice(); plan.legs = r.legs.slice(); plan.editId = r.id; plan.undo = [];
      clearTimeout(planElevTimer); planElevToken++; plan.elev = r.elev || null;
      store.set('plan', { wps: plan.wps, legs: plan.legs, snap: plan.snap, editId: plan.editId });
      go('plan'); fitTo(planLine());
    },
    /** Turn a run you just recorded into a route you can name, follow and export. */
    async runToRoute() {
      const run = currentDetail(), line = run.points.map(p => [p[0], p[1]]);
      const route = { id: uid(), sport: sportKey(run), created: Date.now(), name: `${fmtDay(run.started)} ${SPORTS[sportKey(run)].noun}`, wps: [line[0], line.at(-1)], legs: [line], distance: run.distance, elev: run.elev || null };
      await putItem('routes', route);
      await putItem('runs', { ...run, routeId: route.id, routeName: route.name }); // this run is the route's first effort
      state.seg = 'routes'; state.detail = { kind: 'routes', id: route.id };
      showTab(); toast('Route saved');
    },
  };
  document.addEventListener('click', e => {
    if (Date.now() < clickGuard) return;
    const el = e.target.closest('button'); if (!el || el.disabled) return;
    if (el.dataset.why) return toast(el.dataset.why);
    if (el.classList.contains('tab') || el.closest('.seg') || el.dataset.act === 'toggleUnits') navigator.vibrate?.(8); // a tick you can feel
    if (el.dataset.feel) { // effort: a tap fills the ramp to that bar; tapping the chosen bar again clears it
      const n = Number(el.dataset.feel), block = el.closest('.log');
      if (rampSlid) { rampSlid = false; return; } // the slide already chose; this is just the finger lifting
      rampAt = el.getAttribute('aria-checked') === 'true' ? 0 : n;
      navigator.vibrate?.(10);
      return setEffort(block, rampAt);
    }
    if (el.dataset.act) return actions[el.dataset.act]?.(el);
    if (el.classList.contains('tab')) return go(el.dataset.tab);
    if (el.dataset.seg) { state.seg = el.dataset.seg; return render(); }
    if (el.dataset.units) { state.units = el.dataset.units; store.set('units', state.units); return render(); }
    if (el.dataset.sport) {
      state.sport = el.dataset.sport; store.set('sport', state.sport);
      if (state.tab === 'run') drawRun(); // token spacing differs
      return render();
    }
    if (el.dataset.themeSet) { state.theme = el.dataset.themeSet; store.set('theme', state.theme); applyTheme(); return render(); }
    if (el.dataset.openRun) { state.seg = 'runs'; state.detail = { kind: 'runs', id: el.dataset.openRun }; return showTab(); }
    if (el.dataset.open) { state.detail = { kind: state.seg, id: el.dataset.open }; return showTab(); }
  });
  document.addEventListener('change', async e => {
    const what = e.target.dataset.change;
    if (e.target.matches('.switch')) navigator.vibrate?.(8);
    if (what === 'fitDist') { const v = parseFloat(String(e.target.value).replace(',', '.')); if (v > 0) state.fitDist = v; }
    if (what === 'headingUp') { state.headingUp = e.target.checked; store.set('headingUp', state.headingUp); cameraKey = ''; layoutMap(); }
    if (what === 'voice') { state.voiceOn = e.target.checked; store.set('voice', state.voiceOn); if (state.voiceOn) speak('Voice cues on'); }
    if (what === 'tokens') { state.tokensOn = e.target.checked; store.set('tokens', state.tokensOn); drawRun(); }
    if (what === 'snap') { plan.snap = e.target.checked; store.set('plan', { wps: plan.wps, legs: plan.legs, snap: plan.snap, editId: plan.editId }); }
    if (what === 'note') await saveLog(e.target.closest('.log').dataset.run, { note: e.target.value.trim() });
    if (what === 'rename') {
      const item = currentDetail(), name = e.target.value.trim();
      if (name) await putItem('routes', { ...item, name }); else e.target.value = item.name;
    }
  });
  document.addEventListener('input', e => {
    if (e.target.matches('.note')) return growNote(e.target);
    if (e.target.id !== 'rpSeek' || !state.replay) return;
    state.replay.t = e.target.value / 1000 * state.replay.total; state.replay.last = 0;
    paintReplay();
  });
  // Distance fields: tapping in puts the cursor after the number, ready to edit or clear; Enter presses the button beside it.
  document.addEventListener('focusin', e => {
    const el = e.target;
    if (el.matches?.('.num-input')) setTimeout(() => { try { el.setSelectionRange(el.value.length, el.value.length); } catch { /* not a text field */ } }, 0);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches('.num-input')) { e.preventDefault(); e.target.blur(); e.target.closest('.row')?.querySelector('button')?.click(); }
    if (e.key === 'Enter' && e.target.matches('.name-input')) e.target.blur();
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('label[for="gpxFile"]')) { e.preventDefault(); gpxPicker.click(); } // the Import label, from a keyboard
  });
  window.addEventListener('beforeunload', () => saveRunDraft(true));

  /* ---------- Launch screen ----------
     Opened from the home screen, the app shows a dark screen with the mark drawing itself. Two layers:
     the phone's own splash (shown before any code runs) and #launch in the page, which matches it and
     then lifts away once the app is ready. */
  function endLaunch() {
    const el = $('#launch'); if (!el) return;
    const wait = Math.max(0, 1250 - (performance.now() - (window.launchShownAt ?? performance.now()))); // timed from when it first appeared, long enough to see the mark finish drawing
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 520); }, wait);
  }
  /** The same picture as #launch, as a still image for the phone's own splash. */
  function drawSplash(w, h) {
    const cv = Object.assign(document.createElement('canvas'), { width: w, height: h }), c = cv.getContext('2d');
    const u = Math.min(w, h) / 390, cx = w / 2, cy = h * 0.46;                    // u: one CSS pixel on a 390-wide phone
    c.fillStyle = '#0D0D0F'; c.fillRect(0, 0, w, h);
    for (let r = 22; r < Math.hypot(w, h) / u; r += 22) {                          // faint contour rings
      c.beginPath(); c.arc(cx, cy, r * u, 0, Math.PI * 2);
      c.strokeStyle = `rgba(255, 138, 92, ${Math.max(0, 0.11 - r / 5200).toFixed(3)})`; c.lineWidth = u; c.stroke();
    }
    const k = 1.25 * u, at = (x, y) => [cx + (x - 60) * k, cy - 12 * u + (y - 60) * k];   // the mark, drawn in a 120-unit box
    const grad = c.createLinearGradient(...at(36, 86), ...at(84, 34)); grad.addColorStop(0, '#F5B301'); grad.addColorStop(1, '#FF5A2E');
    c.lineCap = c.lineJoin = 'round'; c.lineWidth = 9 * k; c.strokeStyle = grad;
    c.beginPath(); c.moveTo(...at(36, 86)); c.lineTo(...at(67, 86));
    c.arc(...at(67, 73), 13 * k, Math.PI / 2, -Math.PI / 2, true); c.lineTo(...at(53, 60));
    c.arc(...at(53, 47), 13 * k, Math.PI / 2, -Math.PI / 2, false); c.lineTo(...at(84, 34)); c.stroke();
    for (const [x, y] of [[36, 86], [84, 34]]) { c.beginPath(); c.arc(...at(x, y), 7.5 * k, 0, Math.PI * 2); c.fillStyle = '#fff'; c.fill(); }
    c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = `600 ${18 * u}px "Barlow", system-ui, sans-serif`; c.letterSpacing = `${6 * u}px`;
    c.fillText('WAYMARK', cx + 3 * u, cy + 86 * u); // placed to line up with #launch, so the hand-over doesn't jump
    return cv.toDataURL('image/png');
  }
  /** iPhones only show a splash for an image that matches the screen exactly, so make one for this phone. */
  async function iosSplash() {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!ios && !/[?&]launch\b/.test(location.search)) return; // ?launch previews it on any device
    try { await document.fonts.load('600 18px Barlow'); } catch { /* falls back to the system font */ }
    const dpr = devicePixelRatio || 1, w = Math.round(screen.width * dpr), h = Math.round(screen.height * dpr);
    for (const [cw, ch, way] of [[Math.min(w, h), Math.max(w, h), 'portrait'], [Math.max(w, h), Math.min(w, h), 'landscape']]) {
      const link = Object.assign(document.createElement('link'), { rel: 'apple-touch-startup-image', media: `(orientation: ${way})`, href: drawSplash(cw, ch) });
      document.head.append(link);
    }
  }
  iosSplash();


  /* ---------- First open: pick an activity, see the ways to make a route, see how a run goes ---------- */
  const WAYS = [
    ['draw', 'route', 'Draw it', 'Tap points on the map.', 'Draw my first route'],
    ['loop', 'loop', 'Get a loop', 'A round trip of any distance.', 'Find me a loop'],
    ['gpx', 'file', 'Bring a GPX file', 'From another app or watch.', 'Choose a file'],
    ['free', 'go', 'Just go', 'No route. It measures as you move.', 'Take me to Start'],
  ];
  const WAY_ICONS = {
    route: ICON_ROUTE,
    loop: '<path d="M17 3l3 3-3 3"/><path d="M4 12V9a3 3 0 0 1 3-3h13"/><path d="M7 21l-3-3 3-3"/><path d="M20 12v3a3 3 0 0 1-3 3H4"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 12v6M9 15l3 3 3-3"/>',
    go: '<path d="M6 4l14 8-14 8z"/>',
  };
  const wIcon = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${WAY_ICONS[k]}</svg>`;
  let welcome = null; // { step, way } while the welcome is open
  function openWelcome() { welcome = { step: 0, way: 'draw' }; $('#welcome').hidden = false; drawWelcome(); }
  function drawWelcome(dir = 1) {
    const el = $('#welcome'), verb = state.sport === 'ride' ? 'ride' : 'run';
    const pick = (attr, value, on, inner, cls = 'w-pick') => `<button class="${cls}" ${attr}="${value}" aria-pressed="${on}">${inner}</button>`;
    const steps = [
      { title: 'What are you here to do?', body: '',
        main: `<div class="w-two">${['run', 'ride'].map(k => pick('data-wsport', k, state.sport === k, `${sportIcon(k)}<span>${SPORTS[k].Noun}</span>`, 'w-pick w-big')).join('')}</div>
          <div class="w-line"><span>Distances in</span><div class="w-units">${['km', 'mi'].map(u => pick('data-wunits', u, state.units === u, u === 'km' ? 'Kilometres' : 'Miles', 'w-unit')).join('')}</div></div>` },
      { title: 'How do you want to make a route?', body: '',
        main: `<div class="w-ways">${WAYS.map(([k, ic, name, what]) => pick('data-way', k, welcome.way === k, `${wIcon(ic)}<span><b>${name}</b><br>${what}</span>`)).join('')}</div>` },
      { title: `How a ${verb} goes`, body: '',
        main: `<ol class="w-flow">
          <li><b>Follow it</b><span>Turn cues, on screen and spoken.</span></li>
          <li><b>Collect tokens</b><span>Grab gold tokens along the route.</span></li>
          <li><b>Lock it</b><span>Pocket-safe. Hold to unlock.</span></li>
          <li><b>Finish</b><span>Share a card, log it, race your best next time.</span></li>
        </ol>` },
    ];
    const st = steps[welcome.step], last = welcome.step === steps.length - 1;
    el.innerHTML = `
      <div class="w-card" style="--from:${dir * 28}px">
        <div class="w-top"><span class="w-dots" role="img" aria-label="Step ${welcome.step + 1} of ${steps.length}">${steps.map((_, i) => `<i ${i === welcome.step ? 'class="on"' : ''}></i>`).join('')}</span>
          <button class="link" data-w="skip">Skip</button></div>
        <h2 class="w-title" id="wTitle">${st.title}</h2>
        <div class="w-main">${st.body ? `<p class="muted">${st.body}</p>` : ''}${st.main}</div>
        <div class="actions">
          ${welcome.step ? '<button class="btn" data-w="back">Back</button>' : ''}
          <button class="btn btn-primary" data-w="next">${last ? WAYS.find(w => w[0] === welcome.way)[4] : 'Continue'}</button>
        </div>
      </div>`;
    if (!dir) el.firstElementChild.style.animation = 'none'; // a choice inside a step: no re-entry
  }
  function closeWelcome(way) {
    const el = $('#welcome');
    store.set('onboarded', 1); welcome = null;
    el.classList.add('out'); setTimeout(() => { el.hidden = true; el.classList.remove('out'); el.innerHTML = ''; }, 320);
    if (!way) return render();
    state.coach = way === 'draw' || way === 'loop' ? way : null;
    if (way === 'free') return go('run');
    if (way === 'gpx') { gpxPicker.click(); state.seg = 'routes'; return go('history'); }
    if (state.tab === 'plan') render(); else go('plan');
    if (!state.me) locate();
  }
  $('#welcome').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !welcome) return;
    e.stopPropagation();
    navigator.vibrate?.(8);
    if (b.dataset.wsport) { state.sport = b.dataset.wsport; store.set('sport', state.sport); return drawWelcome(0); }
    if (b.dataset.wunits) { state.units = b.dataset.wunits; store.set('units', state.units); return drawWelcome(0); }
    if (b.dataset.way) { welcome.way = b.dataset.way; return drawWelcome(0); }
    if (b.dataset.w === 'skip') return closeWelcome();
    if (b.dataset.w === 'back') { welcome.step--; return drawWelcome(-1); }
    if (welcome.step < 2) { welcome.step++; return drawWelcome(1); }
    closeWelcome(welcome.way);
  });
  /** After the welcome: one line over the map that says what to do next, until the first route exists. */
  function drawCoach() {
    const el = $('#coach'); let text = '';
    if (state.coach && state.tab === 'plan' && !state.planHelp) {
      const n = plan.wps.length;
      if (state.coach === 'loop') text = n ? 'Save it, run it, or try Another loop.' : loopBusy ? '' : 'Pick a distance, then Find a loop.';
      else text = n === 0 ? 'Tap your start on the map.'
        : n === 1 ? 'Tap the next point.'
        : planClosed() ? 'Done. Save it or run it.'
        : n === 2 ? 'Keep tapping. Drag a point to move it.'
        : 'Finish with Close loop or Out and back.';
    } else if (state.coach && state.tab !== 'plan' && plan.wps.length > 1) state.coach = null; // they moved on with a route: done
    el.hidden = !text;
    if (text && $('#coachText').textContent !== text) { $('#coachText').textContent = text; el.classList.remove('in'); void el.offsetWidth; el.classList.add('in'); }
  }

  /* ---------- Start ---------- */
  (async () => {
    try {
      [data.routes, data.runs] = await Promise.all([db.all('routes'), db.all('runs')]);
      data.routes.sort(byNewest.routes); data.runs.sort(byNewest.runs);
    } catch { toast('Couldn’t open saved data. Storage may be blocked.'); }
    showTab();
    if (plan.wps.length) fitTo(planLine().length ? planLine() : plan.wps);
    schedulePlanElev();
    restoreRun();
    endLaunch();
    // New here (nothing saved, nothing drawn): show the welcome once.
    if (!store.get('onboarded') && !data.routes.length && !data.runs.length && !plan.wps.length && !state.run) openWelcome();
    else store.set('onboarded', 1);
    checkForUpdate();
    // Show where you are straight away if this site already has permission; otherwise wait to be asked.
    try { if ((await navigator.permissions.query({ name: 'geolocation' })).state === 'granted') startGeo(); } catch { /* not supported */ }
  })();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
