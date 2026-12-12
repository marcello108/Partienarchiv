{
'use strict';
/* ================= Hilfen ================= */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const debounce = (f, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
const newId = () => 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* kein Speicher */ } };
const normName = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');
const clean = v => (v == null || /^\?+$/.test(String(v).replace(/[.\s]/g, '')) ? '' : String(v));
const today = () => { const d = new Date(); return d.getFullYear() + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getDate()).padStart(2, '0'); };

let toastT;
function toast(msg, ms) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hide'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hide'), ms || 2600); }

// Eigener Dialog (alert/confirm/prompt sind im eingebetteten Fenster gesperrt)
function dialog(title, bodyHtml, buttons) {
  return new Promise(res => {
    $('#dlgT').textContent = title; $('#dlgB').innerHTML = bodyHtml;
    const r = $('#dlgR'); r.innerHTML = '';
    for (const b of buttons) {
      const el = document.createElement('button'); el.textContent = b.label; if (b.pri) el.className = 'pri';
      el.onclick = () => { const v = b.value !== undefined ? b.value : true; const data = {}; $$('#dlgB [name]').forEach(i => data[i.name] = i.value); close(); res(v === 'form' ? data : v); };
      r.appendChild(el);
    }
    const d = $('#dlg'); d.classList.remove('hide');
    const f = $('#dlgB input,#dlgB textarea'); if (f) setTimeout(() => f.focus(), 30);
    function close() { d.classList.add('hide'); d.onkeydown = null; }
    d.onkeydown = e => { if (e.key === 'Escape') { close(); res(null); } };
  });
}
const confirmDlg = (t, b, ok) => dialog(t, '<p>' + b + '</p>', [{ label: 'Abbrechen', value: false }, { label: ok || 'OK', pri: true, value: true }]);

/* ================= Einstellungen ================= */
const S = Object.assign({ names: '', notation: 'de', depth: 18, lastEvent: '', lastSite: '', lastTc: '', myColor: 'w' }, lsGet('pa_settings', {}));
const myNames = () => S.names.split(';').map(normName).filter(x => x.length >= 3);
function isMe(player) {
  const p = normName(player); if (!p) return false;
  return myNames().some(a => p === a || (a.length >= 4 && p.startsWith(a)) || (p.length >= 4 && a.startsWith(p)));
}
const showSan = san => S.notation === 'de' ? PA.toGerman(san) : san;
const firstName = () => (S.names.split(';')[0] || '').trim();

/* ================= Speicher: Cloud (db) + IndexedDB ================= */
const IDB = {
  db: null,
  open() {
    return new Promise(res => {
      try {
        const r = indexedDB.open('partienarchiv', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('games', { keyPath: 'id' });
        r.onsuccess = () => { this.db = r.result; res(true); };
        r.onerror = () => res(false);
      } catch (e) { res(false); }
    });
  },
  tx(mode, f) {
    return new Promise(res => {
      if (!this.db) return res(null);
      try { const t = this.db.transaction('games', mode); const st = t.objectStore('games'); const out = f(st); t.oncomplete = () => res(out && out.result !== undefined ? out.result : true); t.onerror = () => res(null); }
      catch (e) { res(null); }
    });
  },
  all() { return this.tx('readonly', st => st.getAll()); },
  put(rec) { return this.tx('readwrite', st => st.put(rec)); },
  putMany(recs) { return this.tx('readwrite', st => { recs.forEach(r => st.put(r)); }); },
  del(id) { return this.tx('readwrite', st => st.delete(id)); },
};

const Store = {
  games: new Map(), mode: 'local', coll: null, ready: false, subs: [],
  on(f) { this.subs.push(f); },
  emit() { this.subs.forEach(f => f()); if (this.ready && !this.connecting) this.syncText(); },
  setSync(txt) { $('#sync').textContent = txt; },
  syncText() {
    if (this.mode === 'cloud') this.setSync('Cloud-Sync aktiv · ' + this.games.size + ' Partien · auf allen Geräten gleich');
    else if (IDB.db) this.setSync('Gespeichert auf diesem Gerät · ' + this.games.size + ' Partien');
  },
  async init() {
    await IDB.open();
    const loc = (await IDB.all()) || [];
    loc.forEach(r => this.games.set(r.id, r));
    this.ready = true; this.emit();
    this.setSync(IDB.db ? 'Gespeichert auf diesem Gerät · ' + this.games.size + ' Partien' : 'Achtung: kein dauerhafter Speicher verfügbar – Partien bitte exportieren');
    this.tryCloud();
  },
  async tryCloud() {
    if (!window.claude || !window.claude.use) return;
    let db, user;
    try { [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]); } catch (e) { return; }
    if (!db || !user) return;
    let uid; try { uid = await user.id(); } catch (e) { return; }
    if (!uid) return;
    this.coll = db.collection('data/users/' + uid);
    this.setSync('Verbinde mit Cloud-Speicher …'); this.connecting = true;
    const timer = setTimeout(() => { this.connecting = false; this.setSync('Cloud-Speicher noch nicht erreichbar – Partien liegen vorerst auf diesem Gerät'); }, 10000);
    let first = true;
    this.coll.onSnapshot(async snap => {
      if (snap.metadata.fromCache && first) return;
      clearTimeout(timer);
      if (first) { first = false; await this.merge(snap); }
      else {
        for (const ch of snap.docChanges()) {
          const id = ch.doc.id; if (id === 'settings') { applyCloudSettings(ch.doc.data()); continue; }
          if (ch.type === 'removed') { this.games.delete(id); IDB.del(id); }
          else { const r = Object.assign({}, ch.doc.data()); delete r.dirty; this.games.set(id, r); IDB.put(r); }
        }
        this.emit();
      }
      this.mode = 'cloud'; this.connecting = false; this.syncText();
    }, err => { clearTimeout(timer); this.mode = 'local'; this.connecting = false; this.setSync('Cloud-Speicher nicht verfügbar (' + err.code + ') – Partien liegen auf diesem Gerät'); });
  },
  // Erster Abgleich: Cloud ist maßgeblich, lokal ungesyncte Änderungen werden hochgeladen
  async merge(snap) {
    const cloud = new Map();
    for (const d of snap.docs) { if (d.id === 'settings') { applyCloudSettings(d.data()); continue; } cloud.set(d.id, Object.assign({}, d.data())); }
    const tomb = lsGet('pa_tomb', []);
    const up = [];
    for (const r of this.games.values()) {
      const c = cloud.get(r.id);
      if (r.dirty && (!c || (c.updated || 0) < (r.updated || 0))) { const x = Object.assign({}, r); delete x.dirty; cloud.set(r.id, x); up.push(x); }
    }
    for (const id of tomb) { if (cloud.has(id)) { cloud.delete(id); try { await this.coll.doc(id).delete(); } catch (e) { /* später erneut */ } } }
    lsSet('pa_tomb', []);
    this.games = cloud;
    if (IDB.db) { await IDB.tx('readwrite', st => st.clear()); await IDB.putMany([...cloud.values()]); }
    this.emit();
    if (up.length) { this.setSync('Lade ' + up.length + ' lokale Partien in die Cloud …'); await this.pushMany(up); }
  },
  async pushMany(recs, onProg) {
    let i = 0, done = 0, failed = 0;
    const worker = async () => {
      while (i < recs.length) {
        const r = recs[i++];
        try { await this.coll.doc(r.id).set(r); }
        catch (e) {
          if (e && e.code === 'unavailable') { await new Promise(z => setTimeout(z, 500 + Math.random() * 800)); try { await this.coll.doc(r.id).set(r); } catch (e2) { failed++; } }
          else { failed++; if (e && e.code === 'quota_exceeded') toast('Cloud-Speicher voll: ' + (e.message || '')); }
        }
        done++; if (onProg) onProg(done, recs.length);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return failed;
  },
  async save(rec) {
    rec.updated = Date.now(); if (!rec.created) rec.created = rec.updated;
    const isCloud = this.mode === 'cloud';
    this.games.set(rec.id, rec);
    await IDB.put(Object.assign({}, rec, { dirty: !isCloud }));
    this.emit();
    if (isCloud) {
      try { await this.coll.doc(rec.id).set(rec); }
      catch (e) { await IDB.put(Object.assign({}, rec, { dirty: true })); toast('Cloud-Speichern fehlgeschlagen – lokal gesichert'); }
    }
  },
  async saveMany(recs, onProg) {
    const now = Date.now();
    recs.forEach((r, k) => { r.created = r.created || now + k; r.updated = now; this.games.set(r.id, r); });
    const isCloud = this.mode === 'cloud';
    await IDB.putMany(recs.map(r => Object.assign({}, r, { dirty: !isCloud })));
    this.emit();
    if (isCloud) return this.pushMany(recs, onProg);
    if (onProg) onProg(recs.length, recs.length);
    return 0;
  },
  async remove(id) {
    this.games.delete(id); await IDB.del(id); this.emit();
    if (this.mode === 'cloud') { try { await this.coll.doc(id).delete(); } catch (e) { const t = lsGet('pa_tomb', []); t.push(id); lsSet('pa_tomb', t); } }
    else { const t = lsGet('pa_tomb', []); t.push(id); lsSet('pa_tomb', t); }
  },
  saveSettings() {
    lsSet('pa_settings', S);
    if (this.mode === 'cloud') this.coll.doc('settings').set({ names: S.names, notation: S.notation, depth: S.depth }).catch(() => {});
  },
};
function applyCloudSettings(d) {
  if (!d) return; let ch = false;
  for (const k of ['names', 'notation', 'depth']) if (d[k] !== undefined && d[k] !== S[k]) { S[k] = d[k]; ch = true; }
  if (ch) { lsSet('pa_settings', S); renderList(); }
}

/* ================= Partie <-> Datensatz ================= */
function dupKey(h, ml) {
  const date = clean(h.Date).replace(/\.\?\?/g, '');
  return [normName(h.White), normName(h.Black), date, ml.slice(0, 40).map(n => n.san).join(' ')].join('|');
}
function makeRecord(game, pgn, old) {
  const h = game.headers; const ml = PA.mainline(game);
  return Object.assign({}, old || {}, {
    id: (old && old.id) || newId(), pgn,
    white: clean(h.White), black: clean(h.Black), event: clean(h.Event), site: clean(h.Site), date: clean(h.Date) ? h.Date : '',
    round: clean(h.Round), result: h.Result || '*', welo: clean(h.WhiteElo), belo: clean(h.BlackElo), eco: clean(h.ECO),
    plies: ml.length, line: ml.slice(0, 14).map(n => n.san).join(' '), key: dupKey(h, ml), err: game.errors[0] || '',
  });
}
const outcome = r => {
  const w = isMe(r.white), b = isMe(r.black); if (!w && !b) return null;
  const col = w ? 'w' : 'b';
  const res = r.result === '1/2-1/2' ? 'd' : r.result === '1-0' ? (col === 'w' ? 'w' : 'l') : r.result === '0-1' ? (col === 'b' ? 'w' : 'l') : null;
  return { col, res };
};

/* ================= Brett ================= */
class Board {
  constructor(el, opts) {
    this.el = el; this.opts = opts || {}; this.fen = PA.START; this.flip = false; this.last = null; this.sel = null;
    this.sqs = {};
    for (let i = 0; i < 64; i++) { const d = document.createElement('div'); d.className = 'sq'; el.appendChild(d); }
    el.addEventListener('pointerdown', e => this.down(e));
    el.addEventListener('pointermove', e => this.move(e));
    el.addEventListener('pointerup', e => this.up(e));
    el.addEventListener('pointercancel', () => this.cancelDrag());
  }
  set(fen, last, flip) { this.fen = fen; this.last = last || null; if (flip !== undefined) this.flip = flip; this.sel = null; this.render(); }
  sqAt(i) { const r = Math.floor(i / 8), f = i % 8; return this.flip ? 'hgfedcba'[f] + (r + 1) : 'abcdefgh'[f] + (8 - r); }
  render() {
    const c = new Chess(this.fen); const kids = this.el.children;
    let targets = [];
    if (this.sel) targets = c.moves({ square: this.sel, verbose: true });
    const inCheck = c.in_check(); const turn = c.turn();
    for (let i = 0; i < 64; i++) {
      const sq = this.sqAt(i); const d = kids[i]; const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
      d.className = 'sq' + ((f + r) % 2 === 0 ? ' dk' : '') + (this.last && (this.last[0] === sq || this.last[1] === sq) ? ' lm' : '') + (this.sel === sq ? ' sel' : '');
      d.dataset.sq = sq;
      const p = c.get(sq); let h = '';
      if (p && p.type === 'k' && p.color === turn && inCheck) d.classList.add('chk');
      if (i % 8 === 0) h += '<span class="co r">' + sq[1] + '</span>';
      if (i >= 56) h += '<span class="co f">' + sq[0] + '</span>';
      if (p) h += '<div class="pc ' + p.color + p.type + '"></div>';
      const t = targets.find(m => m.to === sq);
      if (t) h += p ? '<div class="ring"></div>' : '<div class="dot"></div>';
      d.innerHTML = h;
    }
  }
  idxFromPoint(x, y) {
    const r = this.el.getBoundingClientRect(); const f = Math.floor((x - r.left) / r.width * 8), k = Math.floor((y - r.top) / r.height * 8);
    if (f < 0 || f > 7 || k < 0 || k > 7) return null; return this.sqAt(k * 8 + f);
  }
  canMove() { return !this.opts.movable || this.opts.movable(); }
  down(e) {
    if (e.button > 0 || !this.canMove() || this.el.querySelector('.promo')) return;
    const sq = this.idxFromPoint(e.clientX, e.clientY); if (!sq) return;
    const c = new Chess(this.fen); const p = c.get(sq);
    if (this.sel && this.sel !== sq && !(p && p.color === c.turn())) { this.tryMove(this.sel, sq); return; }
    if (p && p.color === c.turn()) {
      const again = this.sel === sq;
      this.sel = sq; this.render();
      const pc = this.el.querySelector('[data-sq="' + sq + '"] .pc');
      if (pc) {
        const sz = this.el.getBoundingClientRect().width / 8;
        const g = pc.cloneNode(); g.classList.add('drag'); g.style.width = g.style.height = sz + 'px'; g.style.inset = 'auto';
        g.style.left = (e.clientX - sz / 2) + 'px'; g.style.top = (e.clientY - sz / 2) + 'px';
        document.body.appendChild(g); pc.style.opacity = '.3';
        this.drag = { g, from: sq, again, sz };
        try { this.el.setPointerCapture(e.pointerId); } catch (x) { /* egal */ }
      }
      e.preventDefault();
    } else { this.sel = null; this.render(); }
  }
  move(e) { if (!this.drag) return; const { g, sz } = this.drag; g.style.left = (e.clientX - sz / 2) + 'px'; g.style.top = (e.clientY - sz / 2) + 'px'; }
  up(e) {
    if (!this.drag) return; const { from, again } = this.drag; this.cancelDrag();
    const to = this.idxFromPoint(e.clientX, e.clientY);
    if (to && to !== from) this.tryMove(from, to);
    else if (again) { this.sel = null; this.render(); }
    else this.render();
  }
  cancelDrag() { if (this.drag) { this.drag.g.remove(); this.drag = null; } }
  tryMove(from, to) {
    const c = new Chess(this.fen);
    const ms = c.moves({ square: from, verbose: true }).filter(m => m.to === to);
    if (!ms.length) { this.sel = null; this.render(); return; }
    if (ms.length > 1 && ms[0].promotion) return this.promo(from, to, c.turn());
    this.sel = null; this.opts.onMove && this.opts.onMove({ from, to, promotion: ms[0].promotion });
  }
  promo(from, to, col) {
    const o = document.createElement('div'); o.className = 'promo';
    o.innerHTML = ['q', 'r', 'b', 'n'].map(p => '<div data-p="' + p + '"><div class="pc ' + col + p + '"></div></div>').join('');
    o.addEventListener('pointerdown', e => {
      e.stopPropagation(); const t = e.target.closest('[data-p]'); o.remove(); this.sel = null;
      if (t) this.opts.onMove({ from, to, promotion: t.dataset.p }); else this.render();
    });
    this.el.appendChild(o);
  }
}

/* ================= Engine ================= */
const Engine = {
  w: null, on: false, cb: null, fen: null,
  start() {
    if (this.w) return true;
    try { this.w = new Worker('vendor/stockfish.asm.js'); }
    catch (e) {
      try { const url = new URL('vendor/stockfish.asm.js', location.href).href; this.w = new Worker(URL.createObjectURL(new Blob(['importScripts(' + JSON.stringify(url) + ')'], { type: 'text/javascript' }))); }
      catch (e2) { toast('Engine konnte nicht gestartet werden'); return false; }
    }
    this.w.onmessage = e => this.msg(String(e.data));
    this.w.onerror = () => { toast('Engine-Fehler – Engine wird neu gestartet'); this.w = null; this.searching = false; this.skip = 0; };
    ['uci', 'setoption name Hash value 32', 'isready'].forEach(c => this.w.postMessage(c));
    return true;
  },
  analyse(fen, cb) {
    if (!this.start()) return;
    this.cb = cb; this.fen = fen;
    const c = new Chess(fen);
    if (this.searching) { this.w.postMessage('stop'); this.skip++; }
    if (c.game_over()) { this.searching = false; cb({ over: true, text: c.in_checkmate() ? 'Matt' : 'Remis' }); return; }
    this.w.postMessage('position fen ' + fen); this.w.postMessage('go depth ' + S.depth); this.searching = true;
  },
  searching: false, skip: 0,
  stop() { if (this.w && this.searching) { this.w.postMessage('stop'); this.skip++; this.searching = false; } this.cb = null; },
  msg(l) {
    // Ausgaben einer abgebrochenen Suche bis zu ihrem "bestmove" ignorieren
    if (l.startsWith('bestmove')) { if (this.skip) this.skip--; else this.searching = false; return; }
    if (this.skip || !this.cb || !l.startsWith('info') || l.indexOf(' pv ') < 0) return;
    const d = /depth (\d+)/.exec(l), cp = /score cp (-?\d+)/.exec(l), mt = /score mate (-?\d+)/.exec(l), pv = / pv (.+)$/.exec(l);
    const white = this.fen.split(' ')[1] === 'w' ? 1 : -1;
    const c = new Chess(this.fen); const san = [];
    for (const u of pv[1].split(' ').slice(0, 10)) { const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); if (!m) break; san.push(m.san); }
    this.cb({ depth: +(d && d[1]), cp: cp ? +cp[1] * white : null, mate: mt ? +mt[1] * white : null, san, fen: this.fen });
  },
};

/* ================= Liste ================= */
let sortKey = 'date', sortDir = -1, listLimit = 300;
function filtered() {
  const q = $('#q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fF = $('#fFarbe').value, fE = $('#fErg').value, fJ = $('#fJahr').value, fT = $('#fTurnier').value;
  return [...Store.games.values()].filter(r => {
    const o = outcome(r);
    if (fF && (!o || o.col !== fF)) return false;
    if (fE && (!o || o.res !== fE)) return false;
    if (fJ && !(r.date || '').startsWith(fJ)) return false;
    if (fT && r.event !== fT) return false;
    if (q.length) {
      const hay = [r.white, r.black, r.event, r.site, r.date, r.round, r.eco, r.line, PA.toGerman ? r.line.split(' ').map(PA.toGerman).join(' ') : ''].join(' ').toLowerCase();
      if (!q.every(w => hay.includes(w))) return false;
    }
    return true;
  });
}
function sorted(rows) {
  const k = sortKey, d = sortDir;
  return rows.sort((a, b) => {
    let x = a[k] == null ? '' : a[k], y = b[k] == null ? '' : b[k];
    if (k === 'plies' || k === 'welo' || k === 'belo') { x = +x || 0; y = +y || 0; }
    if (k === 'date') { x = (a.date || '') + String(a.round || '').padStart(4, '0') + (a.created || 0); y = (b.date || '') + String(b.round || '').padStart(4, '0') + (b.created || 0); }
    return x < y ? -d : x > y ? d : 0;
  });
}
function pct(w, d, n) { return n ? Math.round((w + d / 2) / n * 100) : 0; }
function statCard(title, rows) {
  let w = 0, d = 0, l = 0; rows.forEach(o => { if (o.res === 'w') w++; else if (o.res === 'd') d++; else if (o.res === 'l') l++; });
  const n = w + d + l;
  return '<div class="stat"><span class="mute small">' + esc(title) + '</span><b>' + (n ? (w + d / 2).toLocaleString('de-DE') + ' / ' + n : '–') + '</b>' +
    '<div class="wdl">' + (n ? '<span class="w" style="width:' + w / n * 100 + '%"></span><span class="d" style="width:' + d / n * 100 + '%"></span><span class="l" style="width:' + l / n * 100 + '%"></span>' : '') + '</div>' +
    '<span class="small mute">' + (n ? w + ' S · ' + d + ' R · ' + l + ' N · ' + pct(w, d, n) + ' %' : 'keine gewerteten Partien') + '</span></div>';
}
function renderList() {
  if (!Store.ready) return;
  const all = [...Store.games.values()];
  // Filteroptionen
  const years = [...new Set(all.map(r => (r.date || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y)))].sort().reverse();
  const evs = [...new Set(all.map(r => r.event).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de'));
  fillSelect('#fJahr', 'Alle Jahre', years); fillSelect('#fTurnier', 'Alle Turniere', evs);
  const rows = sorted(filtered());
  // Statistik über gefilterte Partien
  const outs = rows.map(outcome).filter(o => o && o.res);
  $('#stats').innerHTML = myNames().length
    ? statCard('Gesamt (gefiltert)', outs) + statCard('Mit Weiß', outs.filter(o => o.col === 'w')) + statCard('Mit Schwarz', outs.filter(o => o.col === 'b'))
    : '<div class="stat"><b>' + all.length + '</b><span class="small mute">Partien. Für Statistiken unter <a href="#einst">Einstellungen</a> deinen Namen eintragen.</span></div>';
  if (!all.length) {
    $('#tableWrap').innerHTML = '<div class="empty"><h3>Noch keine Partien</h3><p class="mute">Leg mit <b>+ Neue Partie</b> los oder hol deine bisherigen Partien über <b>Import / Export</b> rein.</p></div>';
    return;
  }
  const cols = [['date', 'Datum'], ['white', 'Weiß'], ['welo', 'Elo', 'opt'], ['black', 'Schwarz'], ['belo', 'Elo', 'opt'], ['result', 'Erg.'], ['event', 'Turnier', 'opt'], ['round', 'Rd', 'opt'], ['plies', 'Züge', 'opt']];
  const head = '<tr>' + cols.map(c => '<th data-k="' + c[0] + '"' + (c[2] ? ' class="opt"' : '') + '>' + c[1] + (sortKey === c[0] ? (sortDir < 0 ? ' ▾' : ' ▴') : '') + '</th>').join('') + '</tr>';
  const body = rows.slice(0, listLimit).map(r => {
    const o = outcome(r);
    const res = r.result === '1/2-1/2' ? '½–½' : r.result.replace('-', '–');
    return '<tr data-id="' + esc(r.id) + '"><td>' + esc(fmtDate(r.date)) + '</td>' +
      '<td class="' + (isMe(r.white) ? 'me' : '') + '">' + esc(r.white || '?') + '</td><td class="opt">' + esc(r.welo) + '</td>' +
      '<td class="' + (isMe(r.black) ? 'me' : '') + '">' + esc(r.black || '?') + '</td><td class="opt">' + esc(r.belo) + '</td>' +
      '<td class="res">' + (o && o.res ? '<span class="tag ' + o.res + '">' + esc(res) + '</span>' : esc(res)) + (r.err ? ' <span title="' + esc(r.err) + '">⚠</span>' : '') + '</td>' +
      '<td class="opt">' + esc(r.event) + '</td><td class="opt">' + esc(r.round) + '</td><td class="opt">' + Math.ceil(r.plies / 2) + '</td></tr>';
  }).join('');
  $('#tableWrap').innerHTML = '<div class="scroll"><table><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
    (rows.length > listLimit ? '<p style="text-align:center"><button id="more">Weitere ' + Math.min(300, rows.length - listLimit) + ' von ' + (rows.length - listLimit) + ' anzeigen</button></p>' : '') +
    '<p class="small mute">' + rows.length + ' von ' + all.length + ' Partien</p>';
}
function fillSelect(sel, label, vals) {
  const el = $(sel); const cur = el.value;
  el.innerHTML = '<option value="">' + label + '</option>' + vals.map(v => '<option>' + esc(v) + '</option>').join('');
  if (vals.includes(cur)) el.value = cur;
}
const fmtDate = d => { if (!d) return ''; const m = /^(\d{4})\.(\d\d|\?\?)\.(\d\d|\?\?)$/.exec(d); if (!m) return d; if (m[2] === '??') return m[1]; if (m[3] === '??') return m[2] + '.' + m[1]; return m[3] + '.' + m[2] + '.' + m[1]; };

$('#tableWrap').addEventListener('click', e => {
  if (e.target.id === 'more') { listLimit += 300; renderList(); return; }
  const th = e.target.closest('th'); if (th) { const k = th.dataset.k; if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = k === 'date' || k === 'plies' ? -1 : 1; } renderList(); return; }
  const tr = e.target.closest('tr[data-id]'); if (tr) location.hash = 'partie-' + tr.dataset.id;
});
['#q', '#fFarbe', '#fErg', '#fJahr', '#fTurnier'].forEach(s => $(s).addEventListener('input', debounce(() => { listLimit = 300; renderList(); }, 120)));

/* ================= Partieansicht ================= */
const V = { rec: null, game: null, node: null, flip: false, map: {} };
const board1 = new Board($('#board1'), { onMove: mv => viewerMove(mv) });
const saveViewer = debounce(async () => {
  if (!V.rec) return;
  const pgn = PA.writeGame(V.game); V.rec = makeRecord(V.game, pgn, V.rec);
  await Store.save(V.rec); $('#gStatus').textContent = 'Gespeichert';
}, 900);
async function changed() {
  if (V.rec && V.rec.err && !V.errOk) {
    const ok = await confirmDlg('Partie war fehlerhaft importiert', 'Diese Partie enthält einen nicht spielbaren Zug (' + esc(V.rec.err) + '). Wenn du sie hier änderst, wird sie neu gespeichert und alles nach der Fehlerstelle geht verloren. Fortfahren?', 'Ja, ändern');
    if (!ok) { const id = V.rec.id; V.rec = null; V.game = null; openGame(id); return; }
    V.errOk = true;
  }
  $('#gStatus').textContent = 'Änderung wird gespeichert …'; saveViewer();
}

function openGame(id) {
  const r = Store.games.get(id);
  if (!r) return false;
  if (V.rec && V.rec.id === id && V.game) return true;
  V.rec = r; V.game = PA.parseGame(r.pgn); V.node = V.game.root; V.errOk = false;
  const o = outcome(r); V.flip = !!(o && o.col === 'b');
  renderViewer(); $('#gStatus').textContent = r.err ? '⚠ Beim Import: ' + r.err : '';
  return true;
}
function renderViewer() {
  const h = V.game.headers;
  const elo = x => clean(x) ? ' (' + x + ')' : '';
  $('#gTitle').textContent = (clean(h.White) || '?') + elo(h.WhiteElo) + ' – ' + (clean(h.Black) || '?') + elo(h.BlackElo) + '  ' + (h.Result === '1/2-1/2' ? '½–½' : (h.Result || '*'));
  $('#gEvent').textContent = [clean(h.Event), clean(h.Round) ? 'Runde ' + h.Round : '', clean(h.Site), fmtDate(clean(h.Date) ? h.Date : '')].filter(Boolean).join(' · ');
  renderMoves(); showNode();
}
function comText(s) { return s.replace(/\[%[^\]]*\]/g, '').trim(); }
function renderMoves() {
  V.map = {}; const sp = PA.startPly(V.game.root.fen); const out = [];
  if (V.game.root.comment) out.push('<span class="com">' + esc(comText(V.game.root.comment)) + '</span>');
  const mvHtml = (n, ply, num) => {
    V.map[n.id] = n;
    let s = '';
    if (n.pre) s += '<span class="com">' + esc(comText(n.pre)) + '</span>';
    if (ply % 2 === 0) s += '<span class="mn">' + (Math.floor(ply / 2) + 1) + '.</span>';
    else if (num) s += '<span class="mn">' + (Math.floor(ply / 2) + 1) + '…</span>';
    s += '<span class="mv" data-id="' + n.id + '">' + esc(showSan(n.san)) + esc(n.nags.map(a => PA.NAG_TXT[a] || '').join('')) + '</span> ';
    const c = comText(n.comment); if (c) s += '<span class="com">' + esc(c) + '</span> ';
    return s;
  };
  const line = (node, ply, num) => {
    let s = '';
    while (node.children.length) {
      const main = node.children[0];
      s += mvHtml(main, ply, num); num = false;
      for (const v of node.children.slice(1)) { s += '<span class="var">' + mvHtml(v, ply, true) + line(v, ply + 1, false) + '</span>'; num = true; }
      if (comText(main.comment)) num = true;
      node = main; ply++;
    }
    return s;
  };
  out.push(line(V.game.root, sp, true));
  if (!V.game.root.children.length) out.push('<p class="mute">Noch keine Züge. Einfach auf dem Brett ziehen.</p>');
  else out.push('<b>' + esc(V.game.headers.Result || '*') + '</b>');
  $('#moves').innerHTML = out.join('');
}
function showNode() {
  const n = V.node;
  board1.set(n.fen, n.from ? [n.from, n.to] : null, V.flip);
  $$('#moves .mv.cur').forEach(e => e.classList.remove('cur'));
  const el = $('#moves .mv[data-id="' + n.id + '"]');
  if (el) { el.classList.add('cur'); const box = $('#moves'); const r = el.getBoundingClientRect(), b = box.getBoundingClientRect(); if (r.top < b.top || r.bottom > b.bottom) box.scrollTop += r.top - b.top - b.height / 2; }
  if (Engine.on) runEngine();
}
function viewerMove(mv) {
  const before = V.node.children.length;
  const n = PA.playMove(V.node, mv); if (!n) return;
  V.node = n;
  if (V.node.parent.children.length !== before) { renderMoves(); changed(); }
  showNode();
}
function step(d) {
  if (!V.game) return;
  if (d === 1 && V.node.children.length) V.node = V.node.children[0];
  else if (d === -1 && V.node.parent) V.node = V.node.parent;
  else if (d === -9) V.node = V.game.root;
  else if (d === 9) while (V.node.children.length) V.node = V.node.children[0];
  showNode();
}
$('#moves').addEventListener('click', e => { const m = e.target.closest('.mv'); if (m) { V.node = V.map[m.dataset.id]; showNode(); } });
$('#bFirst').onclick = () => step(-9); $('#bPrev').onclick = () => step(-1); $('#bNext').onclick = () => step(1); $('#bLast').onclick = () => step(9);
$('#bFlip').onclick = () => { V.flip = !V.flip; showNode(); };
$('#bEng').onclick = () => toggleEngine();
document.addEventListener('keydown', e => {
  if ($('#v-partie').classList.contains('hide') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || !$('#dlg').classList.contains('hide')) return;
  const k = { ArrowRight: 1, ArrowLeft: -1, Home: -9, End: 9, ArrowUp: -9, ArrowDown: 9 }[e.key];
  if (k) { step(k); e.preventDefault(); } else if (e.key === 'f') $('#bFlip').click(); else if (e.key === 'e') toggleEngine();
});
function toggleEngine() {
  Engine.on = !Engine.on; $('#bEng').classList.toggle('pri', Engine.on);
  $('#engOut').classList.toggle('hide', !Engine.on); $('#evbar').classList.toggle('hide', !Engine.on);
  if (Engine.on) runEngine(); else Engine.stop();
}
function runEngine() {
  $('#engOut').innerHTML = '<span class="mute">Engine rechnet …</span>';
  Engine.analyse(V.node.fen, r => {
    if (r.over) { $('#engOut').textContent = r.text; return; }
    if (r.fen !== V.node.fen) return;
    const ev = r.mate != null ? (r.mate > 0 ? '+M' : '−M') + Math.abs(r.mate) : (r.cp > 0 ? '+' : r.cp < 0 ? '−' : '') + (Math.abs(r.cp) / 100).toFixed(2);
    const ply = PA.startPly(r.fen); let pv = '';
    r.san.forEach((s, i) => { const p = ply + i; if (p % 2 === 0) pv += (Math.floor(p / 2) + 1) + '. '; else if (i === 0) pv += (Math.floor(p / 2) + 1) + '… '; pv += showSan(s) + ' '; });
    $('#engOut').innerHTML = '<b>' + esc(ev) + '</b><span class="mute small">Tiefe ' + r.depth + ' · Stockfish</span><div class="pv">' + esc(pv) + '</div>';
    const wp = r.mate != null ? (r.mate > 0 ? 100 : 0) : 50 + 50 * (2 / (1 + Math.exp(-0.004 * r.cp)) - 1);
    const bar = $('#evbar'); bar.firstElementChild.style.height = (V.flip ? 100 - wp : wp) + '%'; bar.style.transform = V.flip ? 'rotate(180deg)' : '';
  });
}
$$('[data-nag]').forEach(b => b.onclick = () => {
  if (!V.node.parent) return; const a = +b.dataset.nag;
  V.node.nags = V.node.nags.includes(a) ? V.node.nags.filter(x => x !== a) : [a].concat(V.node.nags.filter(x => x > 6));
  renderMoves(); showNode(); changed();
});
$('#tCom').onclick = async () => {
  const n = V.node;
  const v = await dialog(n.parent ? 'Kommentar zu ' + PA.moveLabel(n) : 'Kommentar zur Partie', '<textarea name="c" rows="5">' + esc(n.comment) + '</textarea>', [{ label: 'Abbrechen', value: null }, { label: 'Übernehmen', pri: true, value: 'form' }]);
  if (!v) return; n.comment = v.c.trim(); renderMoves(); showNode(); changed();
};
$('#tPromote').onclick = () => {
  let n = V.node; let moved = false;
  while (n.parent) { const p = n.parent; const i = p.children.indexOf(n); if (i > 0) { p.children.splice(i, 1); p.children.unshift(n); moved = true; break; } n = p; }
  if (moved) { renderMoves(); showNode(); changed(); } else toast('Das ist schon die Hauptvariante');
};
$('#tCut').onclick = async () => {
  const n = V.node; if (!n.parent) return;
  let cnt = 0; (function c(x) { cnt++; x.children.forEach(c); })(n);
  if (cnt > 3 && !(await confirmDlg('Züge löschen?', esc(PA.moveLabel(n)) + ' und ' + (cnt - 1) + ' folgende Halbzüge (inkl. Varianten) werden gelöscht.', 'Löschen'))) return;
  const p = n.parent; p.children.splice(p.children.indexOf(n), 1); V.node = p; renderMoves(); showNode(); changed();
};
const HDR = [['White', 'Weiß'], ['Black', 'Schwarz'], ['WhiteElo', 'Weiß-Elo/DWZ'], ['BlackElo', 'Schwarz-Elo/DWZ'], ['Result', 'Ergebnis'], ['Date', 'Datum (JJJJ.MM.TT)'], ['Event', 'Turnier'], ['Site', 'Ort'], ['Round', 'Runde'], ['TimeControl', 'Bedenkzeit'], ['ECO', 'ECO'], ['Annotator', 'Kommentator']];
const resultSelect = (name, v) => '<select name="' + name + '">' + ['1-0', '1/2-1/2', '0-1', '*'].map(x => '<option' + (x === v ? ' selected' : '') + ' value="' + x + '">' + (x === '1/2-1/2' ? '½–½' : x === '*' ? 'offen (*)' : x) + '</option>').join('') + '</select>';
$('#tHead').onclick = async () => {
  const h = V.game.headers;
  const body = '<div class="grid2">' + HDR.map(([k, l]) => '<label>' + l + (k === 'Result' ? resultSelect(k, h[k]) : '<input name="' + k + '" value="' + esc(clean(h[k])) + '">') + '</label>').join('') + '</div>';
  const v = await dialog('Partiedaten', body, [{ label: 'Abbrechen', value: null }, { label: 'Übernehmen', pri: true, value: 'form' }]);
  if (!v) return;
  for (const [k] of HDR) { const x = (v[k] || '').trim(); if (x) h[k] = x; else if (['Event', 'Site', 'Date', 'Round', 'White', 'Black'].includes(k)) h[k] = k === 'Date' ? '????.??.??' : '?'; else delete h[k]; }
  renderViewer(); changed();
};
$('#tCopy').onclick = () => copyText(PA.writeGame(V.game), 'PGN kopiert');
$('#tDl').onclick = () => shareFile(fileName(V.rec), PA.writeGame(V.game));
// iPhone/Android: Teilen-Menü (AirDrop, Mail, Dateien, WhatsApp); sonst Datei speichern
async function shareFile(name, text) {
  if (!window.claude && navigator.share) {
    try {
      const f = new File([text], name, { type: 'text/plain' });
      if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: name }); return; }
      await navigator.share({ title: name, text }); return;
    } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  return saveFile(name, text);
}
$('#tDel').onclick = async () => {
  if (!(await confirmDlg('Partie löschen?', esc((V.rec.white || '?') + ' – ' + (V.rec.black || '?')) + ' wird endgültig gelöscht.', 'Löschen'))) return;
  await Store.remove(V.rec.id); V.rec = null; V.game = null; location.hash = 'liste'; toast('Partie gelöscht');
};
const fileName = r => ((r.white || 'Weiss') + '_' + (r.black || 'Schwarz') + '_' + (r.date || '').slice(0, 10)).replace(/[^\p{L}\p{N}._ -]/gu, '').replace(/\s+/g, '_') + '.pgn';

/* ================= Kopieren / Datei ================= */
async function copyText(t, msg) {
  try { await navigator.clipboard.writeText(t); toast(msg || 'Kopiert'); }
  catch (e) { await dialog('Zum Kopieren markieren', '<textarea rows="12" style="font-family:monospace;font-size:13px" readonly>' + esc(t) + '</textarea>', [{ label: 'Schließen', pri: true }]); }
}
async function saveFile(name, text) {
  if (window.claude && window.claude.use) {
    let dl = null; try { dl = await window.claude.use('downloads'); } catch (e) { dl = null; }
    if (dl) { try { await dl.save({ filename: name, data: text }); toast('Datei angeboten: ' + name); return; } catch (e) { if (e && e.code && /cancel|declin|denied/i.test(e.code)) return; } }
    return copyText(text, 'Download hier nicht möglich – PGN stattdessen kopiert');
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/x-chess-pgn' })); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ================= Neue Partie ================= */
const N = { decoded: null, viewIdx: null, flip: false };
const board2 = new Board($('#board2'), { movable: () => N.viewIdx === null && !(N.decoded && N.decoded.stop), onMove: mv => entryBoardMove(mv) });
const HF = [['White', 'Weiß'], ['Black', 'Schwarz'], ['Result', 'Ergebnis'], ['Date', 'Datum'], ['Event', 'Turnier'], ['Round', 'Runde'], ['Site', 'Ort'], ['TimeControl', 'Bedenkzeit'], ['WhiteElo', 'Elo/DWZ Weiß'], ['BlackElo', 'Elo/DWZ Schwarz']];
function buildHeaderForm() {
  const ev = [...new Set([...Store.games.values()].map(r => r.event).filter(Boolean))];
  const pl = [...new Set([...Store.games.values()].flatMap(r => [r.white, r.black]).filter(Boolean))];
  $('#hdrForm').innerHTML = HF.map(([k, l]) => '<label>' + l +
    (k === 'Result' ? resultSelect('h_Result', '*').replace('name=', 'id="h_Result" name=')
      : k === 'Date' ? '<input type="date" id="h_Date">'
        : '<input id="h_' + k + '"' + (k === 'Event' ? ' list="dlEv"' : k === 'White' || k === 'Black' ? ' list="dlPl"' : '') + (/Elo|Round/.test(k) ? ' inputmode="numeric"' : '') + '>') + '</label>').join('') +
    '<datalist id="dlEv">' + ev.map(x => '<option value="' + esc(x) + '">').join('') + '</datalist><datalist id="dlPl">' + pl.map(x => '<option value="' + esc(x) + '">').join('') + '</datalist>';
  const d = lsGet('pa_draft', null);
  if (d) { for (const [k] of HF) { const el = $('#h_' + k); if (el && d.h[k] != null) el.value = d.h[k]; } $('#entry').value = d.text || ''; setMyColor(d.my != null ? d.my : S.myColor, true); }
  else resetHeaders();
  $$('#hdrForm input,#hdrForm select').forEach(i => i.addEventListener('input', saveDraft));
}
function resetHeaders() {
  for (const [k] of HF) { const el = $('#h_' + k); if (el) el.value = ''; }
  $('#h_Result').value = '*'; const d = new Date(); $('#h_Date').value = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  $('#h_Event').value = S.lastEvent || ''; $('#h_Site').value = S.lastSite || ''; $('#h_TimeControl').value = S.lastTc || '';
  setMyColor(S.myColor, true);
}
function setMyColor(c, keep) {
  $$('#myColor button').forEach(b => b.classList.toggle('on', b.dataset.c === c));
  N.my = c; N.flip = c === 'b'; const me = firstName();
  if (me) {
    const w = $('#h_White'), b = $('#h_Black');
    if (c === 'w') { if (!keep || !w.value) w.value = me; if (b.value === me) b.value = ''; }
    if (c === 'b') { if (!keep || !b.value) b.value = me; if (w.value === me) w.value = ''; }
  }
  updateEntryBoard();
}
$('#myColor').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { setMyColor(b.dataset.c); S.myColor = b.dataset.c; lsSet('pa_settings', S); saveDraft(); } });
function saveDraft() {
  const h = {}; for (const [k] of HF) { const el = $('#h_' + k); if (el) h[k] = el.value; }
  lsSet('pa_draft', { h, text: $('#entry').value, my: N.my });
}
function decodeEntry() {
  N.decoded = PA.decodeText($('#entry').value);
  const d = N.decoded;
  if (N.viewIdx !== null && N.viewIdx >= d.moves.length) N.viewIdx = null;
  const chips = d.moves.map((m, i) => {
    const num = i % 2 === 0 ? '<span class="mn">' + (i / 2 + 1) + '.</span>' : '';
    return num + '<span class="chip ' + (m.fixed ? 'fix' : 'ok') + (N.viewIdx === i ? ' cur' : '') + '" data-i="' + i + '" title="' + (m.fixed ? 'gelesen als „' + esc(m.token) + '"' : '') + '">' + esc(showSan(m.san)) + '</span>';
  }).join(' ');
  const bad = d.stop ? ' ' + (d.moves.length % 2 === 0 ? '<span class="mn">' + (d.moves.length / 2 + 1) + '.</span>' : '') + '<span class="chip bad" title="nicht erkannt">' + esc(d.stop.tok.text) + ' ?</span>' : '';
  $('#chips').innerHTML = (chips + bad) || '<span class="mute small">Noch keine Züge erkannt.</span>';
  let msg = '';
  const fixes = d.moves.filter(m => m.fixed).length;
  if (d.stop) {
    const n = d.moves.length; const label = Math.floor(n / 2) + 1 + (n % 2 ? '…' : '.');
    msg = '<div class="alert"><b>Zug ' + label + ' ' + esc(d.stop.reason) + '.</b> ' + (d.stop.alts.length ? 'Meintest du:' : '') +
      '<div class="alts">' + d.stop.alts.map(a => '<button data-alt="' + esc(a.san) + '">' + esc(showSan(a.san)) + '</button>').join('') +
      '<button data-skip="1" title="Dieses Wort aus dem Text entfernen">„' + esc(d.stop.tok.text) + '" löschen</button></div>' +
      '<div class="small mute" style="margin-top:6px">Oder den passenden Zug auf dem Brett ziehen – er ersetzt das markierte Wort. Alles danach wird erst geprüft, wenn diese Stelle stimmt.</div></div>';
  } else if (fixes) msg = '<div class="alert info">' + fixes + ' Zug/Züge automatisch korrigiert (gelb markiert, Maus darüber zeigt das Original).</div>';
  $('#entryMsg').innerHTML = msg;
  if (d.result && $('#h_Result').value === '*') $('#h_Result').value = d.result;
  updateEntryBoard();
}
function updateEntryBoard() {
  const d = N.decoded; if (!d) { board2.set(PA.START, null, N.flip); return; }
  let fen = d.fen, last = null;
  if (N.viewIdx !== null) { const m = d.moves[N.viewIdx]; const c = new Chess(m.fenBefore); const x = c.move(m.san); fen = c.fen(); last = [x.from, x.to]; }
  else if (d.moves.length) { const m = d.moves[d.moves.length - 1]; const c = new Chess(m.fenBefore); const x = c.move(m.san); last = [x.from, x.to]; }
  board2.set(fen, last, N.flip);
  // Bei Fehler darf auf dem Brett der richtige Zug für das markierte Wort gezogen werden
  board2.opts.movable = () => N.viewIdx === null;
}
const decodeSoon = debounce(() => { decodeEntry(); saveDraft(); }, 160);
$('#entry').addEventListener('input', () => { N.viewIdx = null; decodeSoon(); });
$('#entry').addEventListener('paste', e => {
  const t = e.clipboardData && e.clipboardData.getData('text');
  if (t && looksLikePgn(t)) { e.preventDefault(); takePgn(t); }
});
function replaceRange(start, end, txt) {
  const ta = $('#entry'); const v = ta.value;
  ta.value = v.slice(0, start) + txt + v.slice(end); N.viewIdx = null; decodeEntry(); saveDraft();
}
$('#entryMsg').addEventListener('click', e => {
  const d = N.decoded; if (!d || !d.stop) return;
  const a = e.target.closest('[data-alt]'); const sk = e.target.closest('[data-skip]');
  if (a) replaceRange(d.stop.tok.start, d.stop.tok.end, showSan(a.dataset.alt));
  else if (sk) { const v = $('#entry').value; let end = d.stop.tok.end; while (v[end] === ' ') end++; replaceRange(d.stop.tok.start, end, ''); }
});
$('#chips').addEventListener('click', e => {
  const c = e.target.closest('.chip'); if (!c) return; const i = +c.dataset.i;
  N.viewIdx = N.viewIdx === i || i === N.decoded.moves.length - 1 ? null : i; decodeEntry();
});
function entryBoardMove(mv) {
  const d = N.decoded || PA.decodeText('');
  const c = new Chess(d.fen); const m = c.move(mv); if (!m) return;
  const san = showSan(m.san);
  if (d.stop) { replaceRange(d.stop.tok.start, d.stop.tok.end, san); return; }
  const ta = $('#entry'); const ply = d.moves.length; let v = ta.value.replace(/\s+$/, '');
  const pre = ply % 2 === 0 ? (Math.floor(ply / 2) + 1) + '.' : '';
  ta.value = (v ? v + ' ' : '') + pre + san + ' ';
  decodeEntry(); saveDraft();
}
$('#nUndo').onclick = () => {
  const d = N.decoded; if (!d || !d.moves.length) return;
  const m = d.moves[d.moves.length - 1]; const ta = $('#entry');
  ta.value = ta.value.slice(0, m.start).replace(/\s*\d+\s*\.+\s*$/, '').replace(/\s+$/, '') + (ta.value.slice(m.start).trim() ? '' : ' ');
  if (!ta.value.trim()) ta.value = '';
  N.viewIdx = null; decodeEntry(); saveDraft();
};
$('#nFlip').onclick = () => { N.flip = !N.flip; updateEntryBoard(); };
$('#nClear').onclick = async () => {
  if (($('#entry').value.trim()) && !(await confirmDlg('Eingabe leeren?', 'Züge und Partiedaten dieser Eingabe werden verworfen.', 'Leeren'))) return;
  $('#entry').value = ''; lsSet('pa_draft', null); resetHeaders(); N.viewIdx = null; decodeEntry();
};
$('#nSave').onclick = async () => {
  decodeEntry(); const d = N.decoded;
  if (!d.moves.length && !(await confirmDlg('Partie ohne Züge speichern?', 'Es wurden keine Züge erkannt. Trotzdem nur die Partiedaten speichern?', 'Speichern'))) return;
  if (d.stop && !(await confirmDlg('Nicht alle Züge erkannt', 'Ab Zug ' + (Math.floor(d.moves.length / 2) + 1) + ' ist etwas unklar. Nur die ' + d.moves.length + ' erkannten Halbzüge speichern? (Den Rest kannst du später auf dem Brett ergänzen.)', 'Trotzdem speichern'))) return;
  const g = PA.newGame(); let n = g.root;
  for (const m of d.moves) { n = PA.playMove(n, m.san); if (m.nag) n.nags.push(m.nag); }
  const val = k => ($('#h_' + k).value || '').trim();
  const dt = val('Date'); const date = dt ? dt.replace(/-/g, '.') : '????.??.??';
  g.headers = { Event: val('Event') || '?', Site: val('Site') || '?', Date: date, Round: val('Round') || '?', White: val('White') || '?', Black: val('Black') || '?', Result: $('#h_Result').value || '*' };
  for (const k of ['WhiteElo', 'BlackElo', 'TimeControl']) if (val(k)) g.headers[k] = val(k);
  const rec = makeRecord(g, PA.writeGame(g));
  const dup = [...Store.games.values()].find(r => r.key === rec.key && rec.plies > 0);
  if (dup && !(await confirmDlg('Partie schon vorhanden?', 'Eine Partie mit denselben Spielern, Datum und Zügen ist schon gespeichert. Trotzdem als neue Partie speichern?', 'Trotzdem speichern'))) return;
  await Store.save(rec);
  S.lastEvent = val('Event'); S.lastSite = val('Site'); S.lastTc = val('TimeControl'); lsSet('pa_settings', S);
  lsSet('pa_draft', null); $('#entry').value = ''; resetHeaders(); decodeEntry();
  toast('Partie gespeichert'); location.hash = 'partie-' + rec.id;
};

/* ---------- Formular-Scan (Tesseract, lokal) ---------- */
let ocrWorker = null;
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Laden fehlgeschlagen: ' + src)); document.head.appendChild(s); }); }
async function getOcr(prog) {
  if (ocrWorker) return ocrWorker;
  if (!window.Tesseract) await loadScript('vendor/tesseract/tesseract.min.js');
  // Sprachdaten liegen als JS-Datei bei (kein Nachladen aus dem Netz nötig)
  if (!window.PA_ENG_TRAINEDDATA) await loadScript('vendor/tesseract/eng-data.js');
  const bin = atob(window.PA_ENG_TRAINEDDATA); const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const base = new URL('vendor/tesseract/', location.href).href;
  ocrWorker = await Tesseract.createWorker([{ code: 'eng', data }], 1, {
    workerPath: base + 'worker.min.js', corePath: base, workerBlobURL: false, cacheMethod: 'none',
    logger: m => prog(m),
  });
  await ocrWorker.setParameters({ tessedit_char_whitelist: '0123456789abcdefghKQRBNSLTDOox+#=-.:/ ', preserve_interword_spaces: '1', tessedit_pageseg_mode: '4' });
  return ocrWorker;
}
function preprocess(img) {
  const scale = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const cx = cv.getContext('2d');
  cx.drawImage(img, 0, 0, w, h);
  const id = cx.getImageData(0, 0, w, h); const p = id.data; const hist = new Array(256).fill(0); const g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { const v = (p[i * 4] * 0.3 + p[i * 4 + 1] * 0.59 + p[i * 4 + 2] * 0.11) | 0; g[i] = v; hist[v]++; }
  // Otsu-Schwelle: Schrift schwarz, Papier weiß; Formular-Linien bleiben, stören Tesseract aber wenig
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 128;
  for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = w * h - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF; const v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = t; } }
  const blk = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) blk[i] = g[i] <= th ? 1 : 0;
  // Formularlinien entfernen: lange schwarze Läufe in Zeilen und Spalten
  const clr = [];
  for (let y = 0; y < h; y++) { let x = 0; while (x < w) { if (blk[y * w + x]) { let e = x; while (e < w && blk[y * w + e]) e++; if (e - x > w * 0.12) clr.push([y * w + x, e - x, 1]); x = e; } else x++; } }
  for (let x = 0; x < w; x++) { let y = 0; while (y < h) { if (blk[y * w + x]) { let e = y; while (e < h && blk[e * w + x]) e++; if (e - y > h * 0.12) clr.push([y * w + x, e - y, w]); y = e; } else y++; } }
  for (const [s0, n, st] of clr) for (let k = 0; k < n; k++) blk[s0 + k * st] = 0;
  for (let i = 0; i < w * h; i++) { const v = blk[i] ? 0 : 255; p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v; }
  cx.putImageData(id, 0, 0); return cv;
}
$('#ocrFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  const img = $('#ocrImg'); img.src = URL.createObjectURL(f); img.classList.remove('hide');
  await new Promise(r => { img.onload = r; img.onerror = r; });
  const pr = $('#ocrProg'); pr.classList.remove('hide'); const bar = pr.firstElementChild; const msg = $('#ocrMsg');
  msg.textContent = 'Texterkennung wird geladen (einmalig ca. 7 MB) …';
  try {
    const w = await getOcr(m => { if (m.status === 'recognizing text') { bar.style.width = Math.round(m.progress * 100) + '%'; msg.textContent = 'Lese Formular … ' + Math.round(m.progress * 100) + ' %'; } else if (m.status) msg.textContent = 'Vorbereitung: ' + m.status; });
    const { data } = await w.recognize(preprocess(img));
    const raw = data.text.replace(/\s+/g, ' ').trim();
    bar.style.width = '100%';
    if (!raw) { msg.textContent = 'Nichts Lesbares gefunden. Tipp: Formular gerade und hell fotografieren, nur die Zugspalten im Bild.'; return; }
    // Gelesenes mit Regelwissen aufräumen: erkannte Züge sauber notieren, Unlesbares ab der Fehlerstelle roh anhängen
    const dec = PA.decodeText(raw, null, { ocr: true });
    let text = dec.moves.map((m, i) => (i % 2 === 0 ? (i / 2 + 1) + '.' : '') + showSan(m.san)).join(' ');
    if (dec.stop) text += (text ? ' ' : '') + rawFrom(raw, dec);
    const ta = $('#entry');
    let mode = 'replace';
    if (ta.value.trim()) mode = await dialog('Scan-Ergebnis übernehmen', '<p>Im Zugfeld steht schon etwas.</p>', [{ label: 'Abbrechen', value: null }, { label: 'Anhängen', value: 'append' }, { label: 'Ersetzen', pri: true, value: 'replace' }]);
    if (!mode) return;
    ta.value = mode === 'append' ? ta.value.replace(/\s+$/, '') + ' ' + text : text;
    N.viewIdx = null; decodeEntry(); saveDraft();
    msg.textContent = 'Gelesen: ' + raw.split(' ').length + ' Wörter, davon ' + dec.moves.length + ' Halbzüge sicher erkannt.' + (dec.stop ? ' Ab der rot markierten Stelle bitte korrigieren – das Foto bleibt zum Abgleich hier stehen.' : '') + ' Rohtext: „' + raw.slice(0, 300) + '"';
  } catch (err) {
    msg.textContent = 'Texterkennung nicht verfügbar: ' + (err && err.message ? err.message : err) + '. Die Eingabe per Tippen oder Brett funktioniert trotzdem.';
  }
});

// Rohtext ab dem ersten nicht erkannten Wort (die OCR-Normalisierung lässt Positionen unverändert)
function rawFrom(raw, dec) { return raw.slice(Math.max(0, dec.stop.tok.start)).trim(); }

/* ---------- PGN per Copy & Paste ---------- */
const looksLikePgn = t => /^\s*\[\w+\s+"/m.test(t);
// Eine Partie: direkt speichern und öffnen. Mehrere: in den Import mit Duplikatprüfung.
async function takePgn(text) {
  const parts = PA.splitGames(text);
  if (!parts.length) { toast('Darin wurde keine Partie gefunden'); return; }
  if (parts.length > 1) { location.hash = 'import'; $('#impText').value = text; impCheck(text, 'eingefügter Text'); return; }
  const g = PA.parseGame(parts[0]); const rec = makeRecord(g, parts[0].trim() + '\n');
  const dup = [...Store.games.values()].find(r => r.key === rec.key);
  if (dup) {
    const v = await dialog('Partie schon vorhanden', '<p>' + esc((rec.white || '?') + ' – ' + (rec.black || '?')) + ' ist bereits gespeichert.</p>', [{ label: 'Abbrechen', value: null }, { label: 'Vorhandene öffnen', value: 'open' }, { label: 'Trotzdem neu speichern', pri: true, value: 'save' }]);
    if (v === 'open') { location.hash = 'partie-' + dup.id; return; }
    if (v !== 'save') return;
  }
  await Store.save(rec);
  toast('Partie übernommen' + (g.errors.length ? ' – Achtung: ' + g.errors[0] : ''), 4000);
  location.hash = 'partie-' + rec.id;
}
$('#pasteBtn').onclick = async () => {
  const v = await dialog('PGN einfügen', '<p class="small mute">Lange in das Feld tippen → Einfügen. Eine oder mehrere Partien.</p><textarea name="p" rows="8" style="font-family:monospace;font-size:14px" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>', [{ label: 'Abbrechen', value: null }, { label: 'Übernehmen', pri: true, value: 'form' }]);
  if (!v || !v.p.trim()) return;
  if (looksLikePgn(v.p)) takePgn(v.p);
  else { location.hash = 'neu'; setTimeout(() => { $('#entry').value = v.p; decodeEntry(); saveDraft(); }, 50); }
};

/* ================= Import / Export ================= */
let impPending = null;
$('#impFile').addEventListener('change', async e => {
  const files = [...e.target.files]; if (!files.length) return;
  let txt = '';
  for (const f of files) txt += await readText(f) + '\n\n';
  $('#impText').value = txt.length > 200000 ? '' : txt; impCheck(txt, files.map(f => f.name).join(', '));
});
async function readText(f) {
  const buf = await f.arrayBuffer();
  let t = new TextDecoder('utf-8').decode(buf);
  if (t.includes('�')) t = new TextDecoder('windows-1252').decode(buf); // ältere ChessBase-Exporte
  return t;
}
$('#impCheck').onclick = () => impCheck($('#impText').value, 'eingefügter Text');
$('#impText').addEventListener('paste', () => setTimeout(() => { if ($('#impText').value.trim()) impCheck($('#impText').value, 'eingefügter Text'); }, 50));
function impCheck(text, src) {
  const out = $('#impOut');
  const parts = PA.splitGames(text);
  if (!parts.length) { out.innerHTML = '<div class="alert">Keine Partie gefunden. Ist es wirklich PGN?</div>'; return; }
  out.innerHTML = '<p class="mute">Prüfe ' + parts.length + ' Partien …</p>';
  setTimeout(() => {
    const keys = new Set([...Store.games.values()].map(r => r.key)); const seen = new Set();
    const recs = []; let dups = 0; const errs = [];
    parts.forEach((p, i) => {
      const g = PA.parseGame(p); const rec = makeRecord(g, p.trim() + '\n');
      rec.dup = keys.has(rec.key) || seen.has(rec.key); seen.add(rec.key); if (rec.dup) dups++;
      if (g.errors.length) errs.push((i + 1) + '. ' + (rec.white || '?') + ' – ' + (rec.black || '?') + ': ' + g.errors[0]);
      recs.push(rec);
    });
    impPending = recs;
    out.innerHTML = '<div class="alert info" style="margin-top:12px"><b>' + recs.length + ' Partien</b> in ' + esc(src) + ' · ' + dups + ' davon schon vorhanden · ' + errs.length + ' mit Fehlern' +
      (errs.length ? '<details><summary>Fehler anzeigen</summary><ul class="small">' + errs.slice(0, 100).map(x => '<li>' + esc(x) + '</li>').join('') + '</ul><p class="small">Diese Partien werden trotzdem vollständig als Original-PGN gespeichert; nur die Brett-Anzeige endet am fehlerhaften Zug.</p></details>' : '') +
      '<div style="margin-top:10px"><button class="pri" id="impGo">Importieren</button></div><div class="prog hide" id="impProg"><div></div></div></div>';
    $('#impGo').onclick = impGo;
  }, 30);
}
async function impGo() {
  const skip = $('#impSkip').checked;
  const recs = impPending.filter(r => !(skip && r.dup)).map(r => { const x = Object.assign({}, r); delete x.dup; return x; });
  if (!recs.length) { toast('Nichts Neues zu importieren'); return; }
  $('#impGo').disabled = true; const pr = $('#impProg'); pr.classList.remove('hide');
  const failed = await Store.saveMany(recs, (d, n) => { pr.firstElementChild.style.width = Math.round(d / n * 100) + '%'; });
  impPending = null;
  $('#impOut').innerHTML = '<div class="alert info" style="margin-top:12px"><b>' + (recs.length - failed) + ' Partien importiert.</b>' + (failed ? ' ' + failed + ' konnten nicht in die Cloud geschrieben werden (lokal gesichert, werden beim nächsten Start erneut versucht).' : '') + ' <a href="#liste">Zur Liste</a></div>';
  $('#impText').value = ''; $('#impFile').value = '';
}
const exportText = rows => sorted(rows).map(r => r.pgn.trim()).join('\n\n') + '\n';
$('#expAll').onclick = () => { const rows = [...Store.games.values()]; if (!rows.length) return toast('Keine Partien vorhanden'); saveFile('Turnierpartien_' + today().replace(/\./g, '-') + '.pgn', exportText(rows)); };
$('#expFilt').onclick = () => { const rows = filtered(); if (!rows.length) return toast('Filter ergibt keine Partien'); saveFile('Partien_Auswahl_' + today().replace(/\./g, '-') + '.pgn', exportText(rows)); };
$('#expCopy').onclick = () => copyText(exportText([...Store.games.values()]), Store.games.size + ' Partien kopiert');

/* ================= Einstellungen ================= */
function fillSettings() {
  $('#sNames').value = S.names; $('#sNot').value = S.notation; $('#sDepth').value = String(S.depth);
  $('#sInfo').textContent = Store.mode === 'cloud'
    ? 'Speicher: Cloud – deine Partien liegen privat in deinem Claude-Konto und sind auf allen Geräten gleich, auf denen du die App öffnest. Zusätzlich hält jedes Gerät eine Kopie.'
    : 'Speicher: nur dieses Gerät (Browser-Speicher). Regelmäßig über Import / Export sichern.';
}
$('#sSave').onclick = () => { S.names = $('#sNames').value.trim(); S.notation = $('#sNot').value; S.depth = +$('#sDepth').value; Store.saveSettings(); toast('Gespeichert'); renderList(); };

/* ================= Desktop-App ================= */
async function setupDesktop() {
  if (!window.claude || !window.claude.use) return;
  let dt = null; try { dt = await window.claude.use('desktop'); } catch (e) { return; }
  if (!dt) return;
  if (dt.app && dt.app.dock) { // läuft als installierte App: eigenes Icon
    const img = new Image(); img.src = getComputedStyle(document.querySelector('#home i')).backgroundImage.slice(5, -2);
    img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d'); x.fillStyle = '#b58863'; x.fillRect(0, 0, 256, 256); x.fillStyle = '#f0d9b5'; x.fillRect(0, 0, 128, 128); x.fillRect(128, 128, 128, 128); x.drawImage(img, 28, 28, 200, 200); dt.app.dock.setIcon(c.toDataURL('image/png')).catch(() => {}); };
    return;
  }
  const show = st => {
    const card = $('#instCard'), b = $('#instBtn');
    if (st === 'available') { card.classList.remove('hide'); b.textContent = 'Als App installieren'; b.onclick = () => dt.install.request().then(show, () => {}); }
    else if (st === 'installed' && dt.install.open) { card.classList.remove('hide'); b.textContent = 'App öffnen'; b.onclick = () => dt.install.open().then(() => {}, () => {}); }
    else if (st !== 'cancelled' && st !== 'opened') card.classList.add('hide');
  };
  try { show(await dt.install.state()); } catch (e) { /* nicht verfügbar */ }
}

/* ================= Navigation ================= */
function route() {
  const h = (location.hash || '#liste').slice(1);
  let view = h.startsWith('partie-') ? 'partie' : (['liste', 'neu', 'import', 'einst'].includes(h) ? h : 'liste');
  let view2 = view;
  if (view === 'partie' && !openGame(h.slice(7))) {
    if (Store.mode === 'cloud') { location.hash = 'liste'; return; }
    view2 = 'liste'; // Partie evtl. noch nicht geladen (Cloud verbindet) – Liste zeigen, bis sie da ist
  }
  view = view2;
  $$('main>section').forEach(s => s.classList.toggle('hide', s.id !== 'v-' + view));
  $$('header nav button').forEach(b => b.classList.toggle('on', b.dataset.go === view));
  if (view !== 'partie' && Engine.on) toggleEngine();
  if (view !== 'partie') { V.rec = null; V.game = null; }
  if (view === 'liste') renderList();
  if (view === 'neu') { buildHeaderForm(); decodeEntry(); }
  if (view === 'einst') fillSettings();
  window.scrollTo(0, 0);
}
$$('header nav button').forEach(b => b.onclick = () => { location.hash = b.dataset.go; });
$('#home').onclick = () => { location.hash = 'liste'; };
window.addEventListener('hashchange', route);
Store.on(() => {
  if (!$('#v-liste').classList.contains('hide')) renderList();
  const h = location.hash.slice(1);
  if (h.startsWith('partie-') && !V.game) route();
});
Store.init().then(route);
setupDesktop();
// Eigenständige Version (z. B. GitHub Pages): offline-fähig machen und Speicher vor dem Aufräumen durch iOS schützen
if (!window.claude && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}
}
