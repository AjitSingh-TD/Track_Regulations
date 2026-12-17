/* UCI regulations PDF parser. Works in browser (pdf.js 3.x) and node (pdfjs-dist legacy). */
var RegParser = (function () {
  const ART = /^(\d{1,2}\.\d{1,2}\.\d{3})(\s?(?:bis|ter|quater|[a-d]))?(?:\s+(.*))?$/;
  const CHAP = /^Chapter\s+([IVXL]+)\b\.?\s*(.*)$/;
  const SECT = /^§\s*(\d+)\s*(.*)$/;
  const APPX = /^Appendix\s+(\d+)\s*$/i;
  const MOD = /^\((?:text|article|paragraph|chapter|§|table|section|title|new|provision|articles)[^)]*?(?:modified|introduced|amended|added|renumbered|deleted|moved)/i;

  function cleanText(s) {
    return s.replace(/\u00a0/g, ' ').replace(/[\u2018\u2019\u2032]/g, "'").replace(/''|[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim();
  }

  // Build lines from a page's text items
  function pageLines(items, pageH) {
    const its = items.filter(i => i.str && i.str.trim()).map(i => ({
      s: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || i.height || 10
    }));
    its.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of its) {
      let L = lines.find(l => Math.abs(l.y - it.y) < Math.max(2.2, it.h * 0.3));
      if (!L) { L = { y: it.y, items: [] }; lines.push(L); }
      L.items.push(it);
    }
    lines.sort((a, b) => b.y - a.y);
    for (const L of lines) {
      L.items.sort((a, b) => a.x - b.x);
      // merge items that touch into words/cells
      const cells = [];
      for (const it of L.items) {
        const c = cells[cells.length - 1];
        const gap = c ? it.x - (c.x + c.w) : 99;
        if (c && gap < 9) {
          c.s += (gap > 0.8 && !c.s.endsWith(' ') && !it.s.startsWith(' ') ? ' ' : '') + it.s;
          c.w = it.x + it.w - c.x;
        } else cells.push({ s: it.s, x: it.x, w: it.w });
      }
      cells.forEach(c => c.s = cleanText(c.s));
      L.cells = cells.filter(c => c.s);
      L.x = L.cells.length ? L.cells[0].x : 0;
      L.text = cleanText(L.cells.map(c => c.s).join(' '));
      L.h = Math.max(...L.items.map(i => i.h));
    }
    // drop running header/footer
    return lines.filter(L => L.text && !(L.h < 7 && L.text.length < 8) && !/^UCI CYCLING REGULATIONS$/i.test(L.text) && !/^E\d{3,4}\b.*\d+$/.test(L.text) && !(L.y < 60 && /^\d+$/.test(L.text)));
  }

  function bigGaps(L) {
    let n = 0;
    for (let i = 1; i < L.cells.length; i++) {
      const p = L.cells[i - 1], g = L.cells[i].x - (p.x + p.w);
      if (g > 14 && !(i === 1 && p.s.length <= 3)) n++;
    }
    return n;
  }

  async function parse(pdf, onProgress) {
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const lines = pageLines(tc.items, vp.height);
      const hist = {};
      lines.forEach(l => { const k = Math.round(l.x / 4) * 4; hist[k] = (hist[k] || 0) + 1; });
      const textX = +Object.keys(hist).sort((a, b) => hist[b] - hist[a])[0] || 0;
      lines.forEach(l => { l.page = p; l.margin = l.x < textX - 22; l.textX = textX; });
      pages.push(lines);
      if (onProgress) onProgress(p, pdf.numPages);
      page.cleanup && page.cleanup();
    }
    return build(pages, pdf.numPages);
  }

  function build(pages, numPages) {
    const all = [].concat(...pages);
    const first = all.slice(0, 40).map(l => l.text).join(' ');
    const pm = first.match(/PART\s+(\d+[A-Z]?)\s+([A-Z][A-Z ,&'-]+?)(?=\s+Version|\s+TABLE|\s+Chapter|$)/i);
    const vm = first.match(/Version\s+(?:on\s+)?(\d{2})\.(\d{2})\.(\d{4})/i);
    const book = {
      schema: 1,
      part: pm ? pm[1] : '?',
      title: pm ? titleCase(pm[2].trim()) : 'UCI Regulations',
      version: vm ? `${vm[1]}.${vm[2]}.${vm[3]}` : '',
      versionShort: vm ? `${vm[1]}.${vm[2]}.${vm[3].slice(2)}` : '',
      pages: numPages,
      chapters: [], articles: [], penalties: null
    };
    let chap = null, sect = null, art = null, pendingHead = null, inMod = false, prev = null;
    let lineStep = 13;
    let tbl = null; // penalty table state
    let started = false;

    const newArt = (n, line, extra) => {
      art = { y0: line.y, n, c: book.chapters.length - 1, s: sect ? chap.sections.length - 1 : -1, h: pendingHead, p: line.page, b: [], m: '' };
      pendingHead = null;
      book.articles.push(art);
      if (extra) addText(extra, line, true);
    };
    const ensureArt = (line) => {
      if (!art || art.c !== book.chapters.length - 1 || (sect && art.s !== chap.sections.length - 1)) {
        art = { n: '', c: book.chapters.length - 1, s: sect ? chap.sections.length - 1 : -1, h: pendingHead, p: line.page, b: [], m: '' };
        pendingHead = null;
        book.articles.push(art);
      }
    };
    const addText = (t, line, newPara) => {
      const isLi = /^([-–•▪]|[a-z]\)|\d{1,2}\)|[ivx]+\))\s/.test(t) || /^[-–•▪]$/.test(line.cells[0] && line.cells[0].s);
      const last = art.b[art.b.length - 1];
      if (!newPara && !isLi && last && (last.k === 'p' || last.k === 'li') ) {
        last.x = last.x.endsWith('-') && /^[a-z]/.test(t) ? last.x.slice(0, -1) + t : last.x + ' ' + t;
      } else art.b.push({ k: isLi ? 'li' : 'p', x: isLi ? t.replace(/^[-–•▪]\s*/, '') : t });
    };
    const flushHead = (line) => {
      if (pendingHead && art) { addText(pendingHead, line, true); }
      pendingHead = null;
    };

    for (let pi = 0; pi < pages.length; pi++) {
      const lines = pages[pi];
      // typical line step on this page
      const steps = [];
      for (let i = 1; i < lines.length; i++) { const d = lines[i - 1].y - lines[i].y; if (d > 6 && d < 20) steps.push(d); }
      steps.sort((a, b) => a - b);
      lineStep = steps.length ? steps[Math.floor(steps.length / 2)] : 13;
      prev = null;
      for (const line of lines) {
        let t = line.text;
        const sx = line.cells[0] && art && art.y0 && art.b.length <= 1 && (art.p === line.page ? art.y0 - line.y < 30 : (line.page === art.p + 1 && prev === null)) && line.cells[0].s.match(/^(bis|ter|quater|quarter|quinquies|sexies|septies|octies|nonies|decies)$/i);
        if (sx && line.margin && art && art.n && !/\s/.test(art.n)) {
          art.n += ' ' + sx[1].toLowerCase().replace('quarter', 'quater');
          line.cells.shift();
          if (!line.cells.length) { prev = line; continue; }
          line.x = line.cells[0].x; t = line.text = cleanText(line.cells.map(c => c.s).join(' '));
        }
        const gap = prev ? prev.y - line.y : 99;
        const newPara = gap > lineStep * 1.45;
        prev = line;

        // structural headings
        let m;
        if ((m = t.match(CHAP)) && !/\d+$/.test(t)) {
          started = true; tbl = null;
          chap = { num: m[1], title: titleCase(m[2] || ''), p: line.page, sections: [] };
          book.chapters.push(chap); sect = null; art = null; pendingHead = null; inMod = false;
          continue;
        }
        if (!started) continue;
        if ((m = t.match(APPX)) && line.page > 2) {
          tbl = null;
          chap = { num: 'A' + m[1], title: 'Appendix ' + m[1], p: line.page, sections: [], appendix: true };
          book.chapters.push(chap); sect = null; art = null; pendingHead = null; inMod = false;
          continue;
        }
        if (chap && chap.title === '' && !book.articles.some(a => a.c === book.chapters.length - 1) && /^[A-Z][A-Z ,&'-]+$/.test(t)) {
          chap.title = titleCase(t); continue;
        }
        if ((m = t.match(SECT)) && !/\s\d+$/.test(t) && line.cells.length <= 3) {
          tbl = null;
          sect = { num: m[1], title: m[2] || '', p: line.page };
          chap.sections.push(sect); art = null; pendingHead = null; inMod = false;
          continue;
        }
        if (sect && !art && !pendingHead && /^[a-z]/.test(t) && !newPara && chap.sections[chap.sections.length - 1] === sect) { sect.title += ' ' + t; continue; }
        if (chap && chap.appendix) { ensureArt(line); art.b.push({ k: 'pre', x: line.cells.map(c => c.s).join('   ') }); continue; }

        // modification notes
        if (inMod || MOD.test(t)) {
          if (art) art.m = (art.m ? art.m + ' ' : '') + t;
          inMod = (art ? art.m : t).split('(').length > (art ? art.m : t).split(')').length;
          continue;
        }

        // penalty table
        if (tbl) {
          if (handleTable(tbl, line, newPara)) continue;
          tbl = null;
        }
        if (/^Column\s+1\b/.test(t) && line.cells.length >= 3) {
          const cols = line.cells.filter(c => /^Column\s+\d/.test(c.s));
          if (cols.length >= 2) {
            tbl = { xs: cols.map(c => c.x), cols: cols.map(() => ''), groups: [], notes: [], row: null, started: false, art: art ? art.n : '' };
            book.penalties = tbl; continue;
          }
        }

        // article start
        m = t.match(ART);
        if (m && line.margin) {
          let num = m[1] + (m[2] ? ' ' + m[2].trim() : '');
          let rest = m[3] || '';
          if (chap && book.articles.length) {
            const cn = num.split('.')[1];
            const expect = chap.num.startsWith('A') ? null : String(romanToInt(chap.num));
            if (!expect || cn === expect) {
              const sc = line.cells.slice(1).find(c => c.x < line.textX - 15 && /^(bis|ter|quater|quarter|quinquies|sexies|septies|octies|nonies|decies)$/i.test(c.s));
              if (sc && !m[2]) { num += ' ' + sc.s.toLowerCase().replace('quarter', 'quater'); rest = cleanText(line.cells.slice(1).filter(c => c !== sc).map(c => c.s).join(' ')); }
              newArt(num, line, rest);
              inMod = false;
              continue;
            }
          } else if (chap) { newArt(num, line, rest); continue; }
        }

        // subheading candidate: short, gap before, no end punctuation, at text column
        if ((newPara || !art) && t.length < 70 && !/[.;:,]$/.test(t) && /^[A-Z]/.test(t) && bigGaps(line) === 0 && !/^\d/.test(t)) {
          flushHead(line);
          pendingHead = t; continue;
        }
        if (pendingHead) { // not followed by an article: was ordinary text
          const ph = pendingHead; pendingHead = null; ensureArt(line); addText(ph, line, true);
          addText(t, line, true); continue;
        }
        ensureArt(line);
        if (bigGaps(line) >= 2) { art.b.push({ k: 'tr', x: line.cells.map(c => c.s) }); continue; }
        addText(t, line, newPara);
      }
    }
    if (pendingHead && art) art.b.push({ k: 'p', x: pendingHead });

    // finish penalty table
    if (book.penalties) {
      const T = book.penalties;
      book.penalties = {
        art: T.art, cols: T.cols.map(s => s.trim()),
        groups: T.groups.map(g => ({ n: g.n, t: g.t.trim(), rows: g.rows.map(r => ({ n: r.n, t: r.t.trim(), c: r.c.map(x => x.trim()), note: r.note.trim() })) })),
        notes: T.notes
      };
    }
    // ids, mod dates
    book.articles.forEach((a, i) => {
      a.id = a.n ? 'a' + a.n.replace(/[^0-9a-z]+/gi, '-') : 'x' + i;
      delete a.y0; a.d = (a.m.match(/\d{2}\.\d{2}\.\d{2,4}/g) || []).map(normDate);
    });
    // drop empty pseudo-articles
    book.articles = book.articles.filter(a => a.n || a.b.length);
    book.changedThisEdition = book.articles.filter(a => a.d.includes(normDate(book.versionShort))).map(a => a.id);
    return book;
  }

  function handleTable(T, line, newPara) {
    const t = line.text;
    if (ART.test(t) && line.margin) return false;
    if (/^\*/.test(t) || (T.notesMode)) {
      T.notesMode = true;
      if (/^[-–]/.test(t) && T.notes.length) T.notes.push('• ' + t.replace(/^[-–]\s*/, ''));
      else if (/^\*/.test(t) || newPara || !T.notes.length) T.notes.push(t);
      else T.notes[T.notes.length - 1] += ' ' + t;
      return true;
    }
    if (ART.test(t) && line.margin) return false;
    const xs = T.xs;
    const colOf = (x) => { let k = -1; for (let i = 0; i < xs.length; i++) if (x >= xs[i] - 12) k = i; return k + 1; };
    const parts = xs.map(() => '').concat(['']);
    let wide = '';
    for (const c of line.cells) {
      const k = colOf(c.x);
      if (k >= 1 && c.x + c.w > xs[Math.min(k, xs.length - 1)] + (xs[1] - xs[0]) * 1.35 && k < xs.length) wide += (wide ? ' ' : '') + c.s;
      else parts[k] += (parts[k] ? ' ' : '') + c.s;
    }
    if (T.lastWide && !wide && parts.filter(Boolean).length === 1 && parts[1] && T.row) { T.row.note += ' ' + parts[1]; return true; }
    T.lastWide = !!wide;
    const c0 = parts[0];
    let m;
    if (!T.started) {
      if ((m = c0.match(/^(\d+)\.\s+(.+)$/)) && !parts.slice(1).some(Boolean)) { T.started = true; }
      else { parts.slice(1).forEach((s, i) => { if (s && i < T.cols.length) T.cols[i] += ' ' + s; }); return true; }
    }
    if ((m = c0.match(/^(\d+)\.\s+(.+)$/)) && !parts.slice(1).some(Boolean)) {
      T.groups.push({ n: m[1], t: m[2], rows: [] }); T.row = null; return true;
    }
    if ((m = c0.match(/^(\d+\.\d+(?:\.\d+)?)\s*(.*)$/))) {
      const g = T.groups[T.groups.length - 1] || (T.groups.push({ n: '', t: '', rows: [] }), T.groups[0]);
      T.row = { n: m[1], t: m[2], c: T.cols.map(() => ''), note: '' };
      g.rows.push(T.row);
    } else if (!T.row) return true;
    else if (c0) T.row.t += ' ' + c0;
    if (T.row) {
      parts.slice(1, T.cols.length + 1).forEach((s, i) => { if (s) T.row.c[i] += (T.row.c[i] ? ' ' : '') + s; });
      if (wide) T.row.note += (T.row.note ? ' ' : '') + wide;
    }
    return true;
  }

  function normDate(s) { const p = s.split('.'); return p[0] + '.' + p[1] + '.' + (p[2].length === 4 ? p[2].slice(2) : p[2]); }
  function romanToInt(r) { const v = { I: 1, V: 5, X: 10, L: 50 }; let n = 0; for (let i = 0; i < r.length; i++) { const a = v[r[i]], b = v[r[i + 1]] || 0; n += a < b ? -a : a; } return n; }
  function titleCase(s) {
    const small = /^(and|of|the|for|in|on|to|a|an|or)$/i;
    return s.toLowerCase().split(' ').map((w, i) => (i && small.test(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ').replace(/\bUci\b/g, 'UCI');
  }

  // compare two parsed books -> {added:[ids], removed:[ids], changed:[ids]}
  function diff(oldB, newB) {
    const key = a => a.n || null;
    const norm = a => a.b.map(b => Array.isArray(b.x) ? b.x.join('|') : b.x).join('\n').replace(/\s+/g, ' ').trim();
    const om = new Map(oldB.articles.filter(key).map(a => [a.n, norm(a)]));
    const nm = new Map(newB.articles.filter(key).map(a => [a.n, a]));
    const out = { from: oldB.version, added: [], removed: [], changed: [] };
    for (const [n, a] of nm) { if (!om.has(n)) out.added.push(a.id); else if (om.get(n) !== norm(a)) out.changed.push(a.id); }
    for (const n of om.keys()) if (!nm.has(n)) out.removed.push(n);
    return out;
  }

  return { parse, diff };
})();
if (typeof module !== 'undefined') module.exports = RegParser;
