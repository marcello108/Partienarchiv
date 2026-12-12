/* Partienarchiv – Kernlogik: PGN-Baum, Parser, Serializer, fehlertolerante Zugerkennung.
   Läuft im Browser (globales Objekt PA) und in Node (module.exports). Benötigt chess.js 0.10.x. */
(function (root) {
  'use strict';
  const ChessLib = (typeof module !== 'undefined' && module.exports) ? require('chess.js').Chess : root.Chess;
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  /* ---------- Spielbaum ---------- */
  let nid = 0;
  const mkNode = (parent, fen, san, extra) => Object.assign(
    { id: ++nid, parent, fen, san: san || null, comment: '', pre: '', nags: [], children: [] }, extra || {});

  function newGame(fen) {
    return { headers: {}, root: mkNode(null, fen || START), errors: [] };
  }

  // Zug an Knoten anhängen (oder vorhandenes Kind zurückgeben). move = SAN oder {from,to,promotion}
  function playMove(node, move) {
    const c = new ChessLib(node.fen);
    const m = c.move(move, { sloppy: true });
    if (!m) return null;
    const hit = node.children.find(ch => ch.san === m.san);
    if (hit) return hit;
    const ch = mkNode(node, c.fen(), m.san, { from: m.from, to: m.to });
    node.children.push(ch);
    return ch;
  }

  const mainline = g => { const out = []; let n = g.root; while (n.children.length) { n = n.children[0]; out.push(n); } return out; };
  const plyOf = n => { let k = 0; while (n.parent) { k++; n = n.parent; } return k; };
  const startPly = fen => { const p = fen.split(' '); return (parseInt(p[5], 10) - 1) * 2 + (p[1] === 'b' ? 1 : 0); };

  /* ---------- PGN lesen ---------- */
  const NAG_SYM = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6, '□': 7, '=': 10, '∞': 13, '⩲': 14, '⩱': 15, '±': 16, '∓': 17, '+-': 18, '-+': 19 };
  const NAG_OUT = { 1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!' };
  const NAG_TXT = Object.assign({}, NAG_OUT, { 7: '□', 10: '=', 13: '∞', 14: '⩲', 15: '⩱', 16: '±', 17: '∓', 18: '+−', 19: '−+', 22: '⨀', 32: '⟳', 36: '→', 40: '↑', 132: '⇆', 138: '⊕', 140: '∆', 146: 'N' });
  const RESULTS = ['1-0', '0-1', '1/2-1/2', '*'];

  // Mehrere Partien aus einer Datei trennen
  function splitGames(text) {
    text = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const games = []; let cur = []; let hasMoves = false; let inComment = false;
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!inComment && t.startsWith('[') && /^\[\w+\s+"/.test(t) && hasMoves) {
        games.push(cur.join('\n')); cur = []; hasMoves = false;
      }
      cur.push(line);
      if (!inComment && !t.startsWith('[') && !t.startsWith('%') && t) hasMoves = true;
      // offene Kommentare über Zeilen hinweg berücksichtigen
      for (const ch of line) { if (ch === '{') inComment = true; else if (ch === '}') inComment = false; }
    }
    if (cur.join('').trim()) games.push(cur.join('\n'));
    return games.filter(g => g.trim());
  }

  function tokenizeMovetext(s) {
    const toks = []; let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '{') { const j = s.indexOf('}', i); const e = j < 0 ? s.length : j; toks.push({ t: 'com', v: s.slice(i + 1, e) }); i = e + 1; continue; }
      if (c === ';') { const j = s.indexOf('\n', i); const e = j < 0 ? s.length : j; toks.push({ t: 'com', v: s.slice(i + 1, e) }); i = e; continue; }
      if (c === '%' && (i === 0 || s[i - 1] === '\n')) { const j = s.indexOf('\n', i); i = j < 0 ? s.length : j; continue; }
      if (c === '(' || c === ')') { toks.push({ t: c }); i++; continue; }
      if (c === '$') { const m = /^\$(\d+)/.exec(s.slice(i)); if (m) { toks.push({ t: 'nag', v: +m[1] }); i += m[0].length; continue; } i++; continue; }
      const m = /^[^\s{}();$]+/.exec(s.slice(i)); let w = m[0]; i += w.length;
      w = w.replace(/½-½|1\/2-½/g, '1/2-1/2');
      if (RESULTS.includes(w)) { toks.push({ t: 'res', v: w }); continue; }
      w = w.replace(/^\d+\s*\.+/, ''); // Zugnummer, auch "12.e4"
      if (!w) continue;
      if (/^\d+$/.test(w)) continue;
      if (NAG_SYM[w] !== undefined) { toks.push({ t: 'nag', v: NAG_SYM[w] }); continue; }
      const sm = /^(.*?)([!?]{1,2})$/.exec(w);
      if (sm && sm[1]) { toks.push({ t: 'san', v: sm[1] }); toks.push({ t: 'nag', v: NAG_SYM[sm[2]] || 0 }); continue; }
      toks.push({ t: 'san', v: w });
    }
    return toks;
  }

  function parseGame(text) {
    text = String(text).replace(/\r\n?/g, '\n');
    const headers = {}; const hre = /^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\s*\]\s*$/;
    const lines = text.split('\n'); let k = 0;
    for (; k < lines.length; k++) {
      const t = lines[k].trim();
      if (!t) continue;
      const m = hre.exec(lines[k]);
      if (!m) break;
      headers[m[1]] = m[2].replace(/\\(["\\])/g, '$1');
    }
    let fen = START;
    if (headers.FEN) {
      try { const c = new ChessLib(); if (c.load(headers.FEN)) fen = c.fen(); } catch (e) { /* ungültige FEN -> Grundstellung */ }
    }
    const g = newGame(fen); g.headers = headers;
    const toks = tokenizeMovetext(lines.slice(k).join('\n'));
    let cur = g.root; const stack = []; let dead = 0; // dead>0: Rest einer kaputten Variante überspringen
    for (const tk of toks) {
      if (tk.t === '(') {
        if (dead) { dead++; continue; }
        stack.push(cur); cur = cur.parent || cur; cur._var = true; continue;
      }
      if (tk.t === ')') {
        if (dead > 1) { dead--; continue; }
        if (dead === 1) { dead = 0; }
        if (stack.length) cur = stack.pop();
        continue;
      }
      if (dead) continue;
      if (tk.t === 'com') {
        const v = tk.v.trim(); if (!v) continue;
        if (cur._var) { // Kommentar direkt nach "(" gehört vor den ersten Zug der Variante
          cur._pendingPre = (cur._pendingPre ? cur._pendingPre + ' ' : '') + v;
        } else cur.comment = (cur.comment ? cur.comment + ' ' : '') + v;
        continue;
      }
      if (tk.t === 'nag') { if (cur.parent && tk.v) cur.nags.push(tk.v); continue; }
      if (tk.t === 'res') { if (!headers.Result || headers.Result === '*') headers.Result = tk.v; continue; }
      if (tk.t === 'san') {
        const before = cur; const isVar = cur._var;
        let next = playLenient(cur, tk.v);
        if (!next) {
          g.errors.push('Zug „' + tk.v + '" nach ' + (plyOf(cur) ? moveLabel(cur) : 'Partiebeginn') + ' nicht spielbar');
          if (stack.length) { dead = 1; } else { break; }
          continue;
        }
        if (isVar) {
          if (before._pendingPre) { next.pre = before._pendingPre; delete before._pendingPre; }
          delete before._var;
        }
        cur = next;
      }
    }
    (function clean(n) { delete n._var; delete n._pendingPre; n.children.forEach(clean); })(g.root);
    if (!g.headers.Result) g.headers.Result = '*';
    return g;
  }

  // Mit deutscher Notation und kleinen Schreibfehlern spielbar machen (nur eindeutige Treffer)
  function playLenient(node, san) {
    let n = playMove(node, san);
    if (n) return n;
    const norm = normalizeToken(san);
    if (norm.kind !== 'move') return null;
    const ranked = rankMoves(node.fen, norm.v);
    if (ranked.length && ranked[0].cost <= 0.35 && (!ranked[1] || ranked[1].cost - ranked[0].cost >= 0.3)) return playMove(node, ranked[0].san);
    return null;
  }

  function moveLabel(n) {
    const ply = startPly(rootOf(n).fen) + plyOf(n) - 1;
    const num = Math.floor(ply / 2) + 1;
    return num + (ply % 2 ? '...' : '.') + n.san;
  }
  const rootOf = n => { while (n.parent) n = n.parent; return n; };

  /* ---------- PGN schreiben ---------- */
  const HEADER_ORDER = ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result'];

  function writeGame(g) {
    const h = Object.assign({}, g.headers);
    if (g.root.fen !== START) { delete h.FEN; h.SetUp = '1'; h.FEN = g.root.fen; } else { delete h.FEN; delete h.SetUp; }
    const keys = HEADER_ORDER.concat(Object.keys(h).filter(k => !HEADER_ORDER.includes(k)));
    const head = keys.map(k => '[' + k + ' "' + String(h[k] == null ? (k === 'Result' ? '*' : '?') : h[k]).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]').join('\n');
    const out = [];
    const sp = startPly(g.root.fen);
    if (g.root.comment) out.push('{' + cleanCom(g.root.comment) + '}');
    writeLine(g.root, sp, true, out);
    out.push(h.Result || '*');
    return head + '\n\n' + wrap(out.join(' ')) + '\n';
  }
  const cleanCom = s => s.replace(/[{}]/g, '');

  // Schreibt die Fortsetzung ab node (Hauptzug + Varianten)
  function writeLine(node, ply, needNum, out) {
    while (node.children.length) {
      const main = node.children[0];
      writeMove(main, ply, needNum, out);
      needNum = false;
      for (const v of node.children.slice(1)) {
        out.push('(');
        writeMove(v, ply, true, out);
        writeLine(v, ply + 1, false, out);
        out[out.length - 1] += ')';
        needNum = true;
      }
      if (main.comment) needNum = true;
      node = main; ply++;
    }
  }
  function writeMove(n, ply, needNum, out) {
    if (n.pre) out.push('{' + cleanCom(n.pre) + '}');
    const num = Math.floor(ply / 2) + 1;
    let s = ply % 2 === 0 ? num + '. ' : (needNum || n.pre ? num + '... ' : '');
    s += n.san;
    out.push(s);
    for (const a of n.nags) out.push('$' + a);
    if (n.comment) out.push('{' + cleanCom(n.comment) + '}');
  }
  function wrap(s) {
    const words = s.replace(/\( /g, '(').split(' '); const lines = []; let line = '';
    for (const w of words) {
      if (line && (line + ' ' + w).length > 80) { lines.push(line); line = w; } else line = line ? line + ' ' + w : w;
    }
    if (line) lines.push(line);
    return lines.join('\n');
  }

  /* ---------- Fehlertolerante Zugerkennung ---------- */
  // Zeichen, die Handschrift/OCR häufig verwechselt
  const CONF = [['0', 'O', 'o', 'D', 'Q'], ['1', 'l', 'I', 'i', '7', '|', 't'], ['5', 'S', 's'], ['6', 'b', 'G'], ['8', 'B', '3'],
    ['2', 'Z', 'z'], ['9', 'g', 'q'], ['4', 'A', 'h'], ['c', 'e', 'C'], ['a', 'd', 'o'], ['h', 'b', 'n'], ['f', 't', 'F', 'T'],
    ['x', 'X', 'k', '*'], ['K', 'k', 'R'], ['N', 'H', 'M'], ['L', 'C', 'Z']];
  const confMap = {};
  for (const grp of CONF) for (const a of grp) for (const b of grp) if (a !== b) confMap[a + b] = 1;
  const OPTIONAL = 'x+#=:-';

  function subCost(a, b) {
    if (a === b) return 0;
    if (a.toLowerCase() === b.toLowerCase()) return 0.15;
    if (confMap[a + b]) return 0.4;
    return 1;
  }
  // gewichtete Editierdistanz: Token (Handschrift) -> Kandidat (legaler Zug)
  function wed(a, b) {
    const n = a.length, m = b.length; const d = new Array((n + 1) * (m + 1));
    const W = m + 1;
    d[0] = 0;
    for (let i = 1; i <= n; i++) d[i * W] = d[(i - 1) * W] + (OPTIONAL.includes(a[i - 1]) ? 0.1 : 0.9);
    for (let j = 1; j <= m; j++) d[j] = d[j - 1] + (OPTIONAL.includes(b[j - 1]) ? 0.1 : 1);
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
      d[i * W + j] = Math.min(
        d[(i - 1) * W + j - 1] + subCost(a[i - 1], b[j - 1]),
        d[(i - 1) * W + j] + (OPTIONAL.includes(a[i - 1]) ? 0.1 : 0.9),
        d[i * W + j - 1] + (OPTIONAL.includes(b[j - 1]) ? 0.1 : 1));
    }
    return d[n * W + m];
  }

  const DE = { N: 'S', B: 'L', R: 'T', Q: 'D', K: 'K' };
  const toGerman = san => san.replace(/^[NBRQK]/, p => DE[p]).replace(/=([NBRQ])/, (_, p) => '=' + DE[p]);
  const fromGerman = s => s.replace(/^[SLTD]/, p => ({ S: 'N', L: 'B', T: 'R', D: 'Q' })[p]).replace(/=?([SLTD])$/, (_, p) => '=' + ({ S: 'N', L: 'B', T: 'R', D: 'Q' })[p]);

  function renderings(m) {
    const san = m.san; const r = [san, toGerman(san)];
    if (m.san.startsWith('O-O')) { r.push(san.replace(/O/g, '0')); return r; }
    const p = m.piece === 'p' ? '' : m.piece.toUpperCase();
    const promo = m.promotion ? '=' + m.promotion.toUpperCase() : '';
    const sep = m.captured ? 'x' : '-';
    r.push(p + m.from + sep + m.to + promo);            // lange Notation
    if (p) r.push(DE[p] + m.from + sep + m.to + (m.promotion ? '=' + DE[m.promotion.toUpperCase()] : ''));
    if (!p && m.captured) r.push(m.from[0] + m.to[0]);  // Kurzform "ed" für exd5
    return r;
  }

  function normalizeToken(raw) {
    let t = String(raw).trim().replace(/[†]/g, '+').replace(/[‡]/g, '#').replace(/[–—]/g, '-').replace(/e\.?p\.?$/i, '');
    if (/^(1-0|0-1|1\/2-1\/2|½-½|½|\*)$/.test(t)) return { kind: 'result', v: t.replace(/½-½|½/, '1/2-1/2') };
    t = t.replace(/^\d+\s*\.+\s*/, '');
    let nag = 0;
    const nm = /^(.*?)([!?]{1,2})$/.exec(t); if (nm && nm[1]) { t = nm[1]; nag = NAG_SYM[nm[2]] || 0; }
    t = t.replace(/:/g, 'x').replace(/[.,;]+$/, '');
    if (!t) return { kind: 'empty' };
    if (/^[0oO]-?[0oO](-?[0oO])?[+#]?$/.test(t)) t = (t.replace(/[^0oO]/g, '').length === 3 ? 'O-O-O' : 'O-O') + (/[+#]$/.test(t) ? t.slice(-1) : '');
    if (/^\d+$/.test(t)) return { kind: 'number', v: +t };
    return { kind: 'move', v: t, nag };
  }

  // Alle legalen Züge nach Ähnlichkeit zum Token sortieren
  function rankMoves(fen, token) {
    const c = new ChessLib(fen);
    const res = c.moves({ verbose: true }).map(m => {
      let best = Infinity;
      for (const r of renderings(m)) best = Math.min(best, wed(token, r));
      return { san: m.san, cost: Math.round(best * 100) / 100, from: m.from, to: m.to };
    });
    res.sort((a, b) => a.cost - b.cost || a.san.localeCompare(b.san));
    return res;
  }

  // Freitext (getippt oder OCR) in Züge zerlegen. Stoppt beim ersten Token, das nicht sicher zuzuordnen ist.
  function tokenizeFree(text) {
    const out = []; const re = /\S+/g; let m;
    const s = String(text).replace(/\{[^}]*\}/g, ' ');
    while ((m = re.exec(s))) {
      // "12.e4" und "12...Sf6" an der Nummer trennen, "1.e4e5" nicht weiter zerlegen
      const w = m[0]; const nm = /^(\d+\s*\.+)(.+)$/.exec(w);
      if (nm) { out.push({ text: nm[1], start: m.index, end: m.index + nm[1].length }); out.push({ text: nm[2], start: m.index + nm[1].length, end: m.index + w.length }); }
      else out.push({ text: w, start: m.index, end: m.index + w.length });
    }
    return out;
  }

  const ACCEPT = 0.9, GAP = 0.3;
  function decodeText(text, fen, opts) {
    opts = opts || {};
    fen = fen || START;
    const toks = tokenizeFree(opts.ocr ? ocrNormalize(text) : text); const moves = []; let result = null; let stop = null;
    let pos = fen;
    for (let i = 0; i < toks.length; i++) {
      const tk = toks[i]; const n = normalizeToken(tk.text);
      if (n.kind === 'empty') continue;
      if (n.kind === 'result') { result = n.v; continue; }
      if (n.kind === 'number' && /\.$/.test(tk.text.trim())) continue;
      if (n.kind === 'number') {
        const full = +pos.split(' ')[5];
        if (Math.abs(n.v - full) <= 1) continue; // Zugnummer ohne Punkt
      }
      const t = n.kind === 'number' ? String(n.v) : n.v;
      const ranked = rankMoves(pos, t);
      if (!ranked.length) { stop = { tok: tk, index: i, reason: 'Partie ist bereits beendet', alts: [] }; break; }
      const b = ranked[0], s2 = ranked[1];
      const sure = b.cost <= ACCEPT && (!s2 || s2.cost - b.cost >= GAP || b.cost === 0);
      if (!sure && opts.ocr) {
        const sp = trySplit(pos, t);
        if (sp) {
          const off = tk.start + (tk.text.length - t.length);
          toks.splice(i, 1, { text: sp[0], start: off, end: off + sp[0].length }, { text: sp[1], start: off + sp[0].length, end: tk.end });
          i--; continue;
        }
      }
      if (!sure) {
        const exactIllegal = isWellFormed(t);
        stop = { tok: tk, index: i, alts: suggest(ranked, t),
          reason: exactIllegal ? '„' + tk.text + '" ist in dieser Stellung nicht legal' : '„' + tk.text + '" nicht eindeutig lesbar' };
        break;
      }
      const c = new ChessLib(pos); c.move(b.san);
      moves.push({ san: b.san, token: tk.text, start: tk.start, end: tk.end, cost: b.cost, fixed: b.cost > 0.2 && !sameMove(t, b.san), nag: n.nag || 0, alts: ranked.slice(0, 6), fenBefore: pos });
      pos = c.fen();
    }
    return { moves, stop, result, fen: pos };
  }
  // Vorschläge: ähnlich geschriebene Züge, Züge aufs selbe Zielfeld und mit derselben Figur bevorzugen
  function suggest(ranked, t) {
    const dm = t.match(/[a-h][1-8]/g); const dest = dm ? dm[dm.length - 1] : null;
    const pc = /^[KQRBNSLTD]/.test(t) ? fromGerman(t[0]) : (/^[a-h]/.test(t) ? '' : null);
    return ranked.map(r => {
      let s = r.cost;
      if (dest && r.to === dest) s -= 1.2;
      if (pc !== null && (/^[KQRBN]/.test(r.san) ? r.san[0] : (/^O/.test(r.san) ? 'K' : '')) === pc) s -= 0.5;
      return Object.assign({}, r, { score: s });
    }).sort((a, b) => a.score - b.score).slice(0, 6);
  }
  // OCR: zusammengeklebte Wörter wie "5Sc3g6" an der plausibelsten Stelle trennen
  function trySplit(fen, t) {
    const num = fen.split(' ')[5];
    if (t.length > num.length + 1 && t.startsWith(num)) return [num, t.slice(num.length)];
    const lead = /^(\d+)(\D.+)$/.exec(t);
    if (lead && Math.abs(+lead[1] - +num) <= 1) return [lead[1], lead[2]];
    let best = null;
    for (let k = 2; k <= t.length - 2; k++) {
      const L = t.slice(0, k), R = t.slice(k);
      const rl = rankMoves(fen, L); if (!rl.length) continue;
      const ok = rl[0].cost <= 0.5 && (!rl[1] || rl[1].cost - rl[0].cost >= GAP);
      if (!ok) continue;
      const c = new ChessLib(fen); c.move(rl[0].san);
      const nn = c.fen().split(' ')[5];
      const rN = R.startsWith(nn) ? 0 : Math.min(...[2, 3, 4, 5].filter(n => n <= R.length).map(n => (rankMoves(c.fen(), R.slice(0, n))[0] || { cost: 9 }).cost));
      const tot = rl[0].cost + rN;
      if (!best || tot < best.tot) best = { tot, parts: [L, R] };
    }
    return best && best.parts;
  }
  const ocrNormalize = s => String(s).replace(/[éèê]/g, '6').replace(/[£€]/g, 'f').replace(/[«»"“”'‘’|]/g, ' ').replace(/[—–]/g, '-');
  const isWellFormed = t => /^([KQRBNSLTD]?[a-h]?[1-8]?x?[a-h][1-8](=?[QRBNSLTD])?|O-O(-O)?)[+#]?$/.test(t);
  const sameMove = (t, san) => { const k = s => fromGerman(s.replace(/[x+#:]/g, '')); return k(t) === k(san) || k(t) === san.replace(/[x+#]/g, ''); };

  const api = { START, newGame, playMove, mainline, plyOf, startPly, moveLabel, splitGames, parseGame, writeGame,
    tokenizeMovetext, normalizeToken, rankMoves, decodeText, toGerman, fromGerman, wed, NAG_TXT, Chess: ChessLib };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PA = api;
})(typeof self !== 'undefined' ? self : this);
