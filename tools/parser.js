/* UCI regulations PDF parser. Works in browser (pdf.js 3.x) and node (pdfjs-dist legacy). */
var RegParser = (function () {
  const ART = /^(\d{1,2}\.\d{1,2}\.\d{3})(\s?(?:bis|ter|quater|[a-d]))?(?:\s+(.*))?$/;
  const CHAP = /^Chapter\s+([IVXL]+)\b\.?\s*(.*)$/;
  const SECT = /^§\s*(\d+)\s*(.*)$/;
  const APPX = /^(Appendix|Annex)\s+(\d+)\s*(?:[-–:]\s*(.*))?$/i;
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
    const hs = its.map(i => i.h).sort((a, b) => a - b), med = hs[Math.floor(hs.length / 2)] || 10;
    const small = its.filter(i => i.h < med * 0.72 && i.s.trim().length <= 3);
    const lines = [];
    for (const it of its) {
      if (small.includes(it)) continue;
      let L = lines.find(l => Math.abs(l.y - it.y) < Math.max(2.2, it.h * 0.3));
      if (!L) { L = { y: it.y, items: [] }; lines.push(L); }
      L.items.push(it);
    }
    // superscripts (1st, 2nd) sit slightly higher in smaller type: put them back in their line
    for (const it of small) {
      let best = null, bd = med * 0.9;
      for (const L of lines) { const d = Math.abs(L.y - it.y); if (d < bd && L.items.some(o => Math.abs(o.x + o.w - it.x) < 3)) { bd = d; best = L; } }
      if (best) best.items.push(it); else { const L = { y: it.y, items: [it] }; lines.push(L); }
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
    return lines.filter(L => L.text && !(L.h < 7 && L.text.length < 8) && !/^CLARIFICATION GUIDE OF THE UCI TECHNICAL REGULATION$/i.test(L.text) && !(L.y > pageH - 70 && /^\d+$/.test(L.text)) && !(L.y < 60 && /^\d+$/.test(L.text)) && !/^UCI CYCLING REGULATIONS$/i.test(L.text) && !/^E\d{3,4}\b.*\d+$/.test(L.text) && !(L.y < 60 && /^\d+$/.test(L.text)));
  }

  // ---- drawings and images: where they sit on the page ----
  function mul(m, n) { return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]; }
  function tbox(m, x0, y0, x1, y1) { const P = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]); const xs = P.map(q => q[0]), ys = P.map(q => q[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; }
  async function graphics(page, OPS) {
    const ol = await page.getOperatorList(); let m = [1, 0, 0, 1, 0, 0]; const st = [], out = [];
    for (let i = 0; i < ol.fnArray.length; i++) {
      const f = ol.fnArray[i], a = ol.argsArray[i];
      if (f === OPS.save) st.push(m); else if (f === OPS.restore) m = st.pop() || m;
      else if (f === OPS.transform) m = mul(m, a);
      else if (f === OPS.paintFormXObjectBegin) { st.push(m); if (a && a[0]) m = mul(m, a[0]); }
      else if (f === OPS.paintFormXObjectEnd) m = st.pop() || m;
      else if (f === OPS.paintImageXObject || f === OPS.paintInlineImageXObject || f === OPS.paintImageMaskXObject || f === OPS.paintImageXObjectRepeat) out.push({ img: true, b: tbox(m, 0, 0, 1, 1) });
      else if (f === OPS.constructPath) { const mm = a && a[2]; if (mm && mm.length === 4 && isFinite(mm[0]) && isFinite(mm[2])) out.push({ img: false, b: tbox(m, mm[0], mm[2], mm[1], mm[3]) }); }
    }
    return out;
  }
  function gfxRegions(boxes, W, H) {
    const bs = boxes.filter(x => { const w = x.b[2] - x.b[0], h = x.b[3] - x.b[1];
      if (!isFinite(w) || !isFinite(h)) return false;
      if (w > W * 0.85 && h > H * 0.8) return false;
      if (x.b[3] < 45 || x.b[1] > H - 60) return false;
      return w > 0.5 || h > 0.5; }).sort((a, b) => b.b[3] - a.b[3]);
    const R = [];
    const near = (a, b) => b[1] <= a[3] + 8 && b[3] >= a[1] - 8;
    const join = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
    for (const x of bs) { const r = R.find(r => near(r.b, x.b)); if (r) { r.b = join(r.b, x.b); r.img = r.img || x.img; } else R.push({ b: x.b.slice(), img: x.img }); }
    for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) if (near(R[i].b, R[j].b)) { R[i].b = join(R[i].b, R[j].b); R[i].img = R[i].img || R[j].img; R.splice(j, 1); j = i; }
    return R.filter(r => (r.b[3] - r.b[1]) >= 18 && (r.b[2] - r.b[0]) >= 60);
  }
  // lines laid out in columns with no borders: find runs of them
  function colGaps(L) {
    const cs = L.cells.filter(c => c.x >= L.textX - 8); let n = 0;
    for (let i = 1; i < cs.length; i++) { const p = cs[i - 1], g = cs[i].x - (p.x + p.w); if (g > 14 && !(i === 1 && p.s.length <= 3)) n++; }
    return n;
  }
  function textRegions(lines, step) {
    const out = []; let run = null;
    const close = () => { if (run && run.n >= 2) out.push({ b: run.b, img: false, text: true }); run = null; };
    for (const L of lines) {
      if (L.inReg) { close(); continue; }
      const tl = colGaps(L) >= 1 && !/^[-–•▪]/.test(L.text);
      const bx = [Math.min(...L.cells.map(c => c.x)), L.y - 3, Math.max(...L.cells.map(c => c.x + c.w)), L.y + L.h + 1];
      if (tl) {
        if (run && run.last - L.y < step * 2.6) { run.b = [Math.min(run.b[0], bx[0]), bx[1], Math.max(run.b[2], bx[2]), run.b[3]]; run.n++; run.last = L.y; run.lines.push(L); }
        else { close(); run = { b: bx, n: 1, last: L.y, lines: [L] }; }
      } else if (run && run.last - L.y < step * 1.6 && L.x >= L.textX - 8 && !ART.test(L.text)) { run.b[1] = bx[1]; run.b[0] = Math.min(run.b[0], bx[0]); run.b[2] = Math.max(run.b[2], bx[2]); run.last = L.y; run.lines.push(L); }
      else close();
    }
    close();
    return out;
  }

  function bigGaps(L) {
    let n = 0;
    for (let i = 1; i < L.cells.length; i++) {
      const p = L.cells[i - 1], g = L.cells[i].x - (p.x + p.w);
      if (g > 14 && !(i === 1 && p.s.length <= 3)) n++;
    }
    return n;
  }

  async function parse(pdf, onProgress, OPS) {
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
      lines.W = vp.width; lines.H = vp.height; lines.rot = page.rotate || 0;
      lines.regions = [];
      if (OPS) { try { lines.regions = gfxRegions(await graphics(page, OPS), vp.width, vp.height); } catch (e) { lines.regions = []; } }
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
    const vm = first.match(/(?:Version\s+(?:on\s+)?|As from\s+)(\d{2})\.(\d{2})\.(\d{4})/i);
    const G = /CLARIFICATION GUIDE/i.test(first);
    const book = {
      schema: 1,
      part: pm ? pm[1] : '?',
      title: pm ? titleCase(pm[2].trim()) : 'UCI Regulations',
      version: vm ? `${vm[1]}.${vm[2]}.${vm[3]}` : '',
      versionShort: vm ? `${vm[1]}.${vm[2]}.${vm[3].slice(2)}` : '',
      pages: numPages,
      chapters: [], articles: [], penalties: null
    };
    if (G) { book.part = 'EQ'; book.key = 'equipment'; book.title = 'Equipment Clarification Guide'; book.kind = 'guide'; }
    let gQuote = false, gStop = false; const gChanged = [];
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
      // pictures: drawings/images, plus tables laid out without borders
      const inside = (L, r) => L.y + 2 >= r.b[1] - 3 && L.y <= r.b[3] + 3 && L.cells.some(c => c.x + c.w > r.b[0] - 3 && c.x < r.b[2] + 3);
      let regs = (lines.regions || []).slice();
      // in the guide, boxes drawn around plain paragraphs (quoted rules) stay as text
      if (G) regs = regs.filter(r => { if (r.img) return true; const inl = lines.filter(L => inside(L, r)); return !(inl.length >= 2 && inl.every(L => colGaps(L) === 0)); });
      lines.forEach(L => { L.inReg = regs.find(r => inside(L, r)) || null; });
      for (const r of textRegions(lines, lineStep)) { regs.push(r); lines.forEach(L => { if (!L.inReg && inside(L, r)) L.inReg = r; }); }
      if (regs.length) {
        regs.forEach(r => { r.p = pi + 1; r.fig = true; r.y = r.b[3] + 0.01; r.text = '' ; r.cells = []; });
        lines.push(...regs.map(r => ({ fig: r, y: r.y, page: pi + 1, text: '', cells: [] })));
        lines.sort((a, b) => b.y - a.y);
      }
      // table of contents pages: dotted leaders on many lines
      if (!started && lines.filter(l => /\.{6,}/.test(l.text)).length >= 4) continue;
      for (const line of lines) {
        if (line.fig) {
          if (!started || !chap) continue;
          const r = line.fig, W = lines.W, H = lines.H;
          const pad = 6, b = [Math.max(0, r.b[0] - pad), Math.max(0, r.b[1] - pad), Math.min(W, r.b[2] + pad), Math.min(H, r.b[3] + pad)].map(v => Math.round(v));
          if (tbl) { const pa = book.articles.find(a => a.n === tbl.art); if (pa) pa.b.push({ k: 'img', p: line.page, r: b, w: W, h: H, t: 1 }); continue; }
          ensureArt(line); art.b.push({ k: 'img', p: line.page, r: b, w: W, h: H, t: r.img ? 0 : 1 });
          continue;
        }
        if (G) {
          const t0 = line.text;
          if (/^\d{1,3}$/.test(t0) || /^(CLARIFICATION GUIDE|OF THE UCI TECHNICAL REGULATION)$/i.test(t0)) continue;
          if (gStop) { const mm = t0.match(/(\d{2}\.\d{2}\.\d{4})\s+(\d\.\d+\.\d{3}(?:\s*(?:bis|ter|quater))?)/i); if (mm) gChanged.push(mm[2].replace(/\s+/g, ' ').toLowerCase()); continue; }
          if (/^TRACKING MODIFICATIONS/i.test(t0)) { gStop = true; continue; }
          if (!started) {
            if (/^DEFINITIONS$/i.test(t0)) { started = true; chap = { num: 'D', title: 'Definitions', p: line.page, sections: [] }; book.chapters.push(chap); sect = null; art = null; }
            else { if (!chap) { chap = { num: 'I', title: 'Introduction', p: line.page, sections: [] }; book.chapters.push(chap); } ensureArt(line); addText(t0, line, true); }
            continue;
          }
          let mg;
          if ((mg = t0.match(/^Section\s+(\d+)\s*:\s*(.+)$/i))) { chap = { num: mg[1], title: titleCase(mg[2]), p: line.page, sections: [] }; book.chapters.push(chap); sect = null; art = null; gQuote = false; prev = line; continue; }
          if ((mg = t0.match(SECT)) && t0.length < 60) { sect = { num: mg[1], title: mg[2] || '', p: line.page }; chap.sections.push(sect); art = null; gQuote = false; prev = line; continue; }
          if ((mg = t0.match(/^ARTICLE\s+(\d\.\d+\.\d{3})\s*(BIS|TER|QUATER|QUARTER)?\s*$/i))) {
            art = null; newArt(mg[1] + (mg[2] ? ' ' + mg[2].toLowerCase().replace('quarter', 'quater') : ''), line, ''); gQuote = false; prev = line; continue;
          }
          if (/^[A-Z]$/.test(t0)) { prev = line; continue; }               // A, B, C… letters in the definitions
          if (line.inReg) { if (art) art.st = (art.st ? art.st + ' ' : '') + t0; prev = line; continue; }
          const firstOnPage = !prev;
          const gap = prev ? prev.y - line.y : 99; prev = line;
          ensureArt(line);
          const lb = art.b[art.b.length - 1];
          const np = firstOnPage ? !(lb && (lb.k === 'p' || lb.k === 'q' || lb.k === 'li') && !/[.:;!?”"]$/.test(lb.x) && /^[a-z(]/.test(t0)) : gap > lineStep * 1.45;
          if (t0.length < 80 && isCaps(t0) && /[A-Z]{3}/.test(t0) && !/[“"”]/.test(t0) && !/^•/.test(t0) && np) { art.b.push({ k: 'h', x: titleCase(t0) }); gQuote = false; continue; }
          if (/^Figure\s+\d+/i.test(t0) && np) { art.b.push({ k: 'cap', x: t0 }); continue; }
          if (/^\(?(text|article)\s+(modified|introduced)/i.test(t0)) { art.m = (art.m ? art.m + ' ' : '') + t0; continue; }
          const last = art.b[art.b.length - 1];
          if (/^[“"]/.test(t0) && np) { gQuote = true; art.b.push({ k: 'q', x: t0 }); if (/[”"]\s*$/.test(t0) && t0.length > 2) gQuote = false; continue; }
          if (gQuote) { if (last && last.k === 'q' && !np) last.x += ' ' + t0; else art.b.push({ k: 'q', x: t0 }); if (/[”"]\s*\)?\s*$/.test(t0)) gQuote = false; continue; }
          if (last && last.k === 'cap' && !np) { last.x += ' ' + t0; continue; }
          addText(t0, line, np);
          continue;
        }
        if (!started && /\.{8,}\s*\d*$/.test(line.text)) continue;
        let t = line.text;
        const SUF = /^((?:bis|ter|quater|quarter|quinquies|sexies|septies|octies|nonies|decies)|[a-h])$/i;
        const sc0 = art && art.n && !/\s/.test(art.n) && art.y0 && (art.p === line.page ? art.y0 - line.y < 45 : (line.page === art.p + 1 && prev === null))
          && art.b.map(b => b.x).join(' ').length < 500 && line.cells.find(c => c.x < line.textX - 15 && SUF.test(c.s) && (c.s.length > 1 || /[a-h]/.test(c.s)));
        const sx = sc0 && sc0.s.match(SUF);
        if (sx) {
          art.n += ' ' + sx[1].toLowerCase().replace('quarter', 'quater');
          line.cells.splice(line.cells.indexOf(sc0), 1);
          if (!line.cells.length) { prev = line; continue; }
          line.x = line.cells[0].x; t = line.text = cleanText(line.cells.map(c => c.s).join(' '));
        }
        const gap = prev ? prev.y - line.y : 99;
        const newPara = gap > lineStep * 1.45;
        prev = line;

        // structural headings
        let m;
        if ((m = t.match(CHAP)) && !/\d+$/.test(t) && isCaps(m[2]) && (!book.chapters.length || chap.appendix || romanToInt(m[1]) > romanToInt(book.chapters[book.chapters.length - 1].num))) {
          started = true; tbl = null;
          chap = { num: m[1], title: titleCase(m[2] || ''), p: line.page, sections: [] };
          book.chapters.push(chap); sect = null; art = null; pendingHead = null; inMod = false;
          continue;
        }
        if (!started) continue;
        if ((m = t.match(APPX)) && line.page > 2) {
          tbl = null;
          chap = { num: 'A' + m[2], title: titleCase(m[1]) + ' ' + m[2] + (m[3] ? ': ' + m[3] : ''), p: line.page, sections: [], appendix: true };
          book.chapters.push(chap); sect = null; art = null; pendingHead = null; inMod = false;
          continue;
        }
        if (chap && !chap.appendix && chap.title && !chap.sections.length && !book.articles.some(a => a.c === book.chapters.length - 1) && !newPara && /^[A-Z][A-Z ,&'’()-]+$/.test(t) && t.length < 60) {
          chap.title += ' ' + titleCase(t); continue;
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

        // text inside a picture: kept for search, not shown as text
        if (line.inReg && !tbl && !(ART.test(t) && line.margin) && !MOD.test(t) && !inMod && !/^Column\s+1\b/.test(t)) {
          if (art) art.st = (art.st ? art.st + ' ' : '') + t;
          continue;
        }

        // modification notes
        if (inMod || MOD.test(t)) {
          tbl = null;
          if (art) art.m = (art.m ? art.m + ' ' : '') + t;
          inMod = (art ? art.m : t).split('(').length > (art ? art.m : t).split(')').length;
          continue;
        }

        // penalty table
        if (tbl) {
          if (handleTable(tbl, line, newPara)) continue;
          tbl = null;
        }
        if (/^Column\s+1\b/.test(t) && line.cells.length >= 2) {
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
              const sc = line.cells.slice(1).find(c => c.x < line.textX - 15 && /^(bis|ter|quater|quarter|quinquies|sexies|septies|octies|nonies|decies|[a-h])$/.test(c.s));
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
        groups: T.groups.map(g => ({ n: g.n, t: g.t.trim(), rows: mergeOffences(g.rows.map(r => ({ n: r.n, t: r.t.trim(), c: r.c.map(x => x.trim()), note: r.note.trim(), p: r.p }))) })),
        notes: T.notes
      };
    }
    // ids, mod dates
    const seen = {};
    book.articles.forEach((a, i) => {
      a.id = a.n ? 'a' + a.n.replace(/[^0-9a-z]+/gi, '-') : 'x' + i;
      if (seen[a.id]) a.id += '-' + (++seen[a.id]); else seen[a.id] = 1;
      delete a.y0; a.d = (a.m.match(/\d{2}\.\d{2}\.\d{2,4}/g) || []).map(normDate);
    });
    // drop empty pseudo-articles
    book.articles = book.articles.filter(a => a.n || a.b.length);
    book.changedThisEdition = book.articles.filter(a => a.d.includes(normDate(book.versionShort))).map(a => a.id);
    if (G) book.changedThisEdition = book.articles.filter(a => gChanged.includes(a.n)).map(a => a.id);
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
    let c0 = parts[0];
    let m;
    if (!T.started) {
      if ((m = c0.match(/^(\d+)\.(?!\d)\s*(.+)$/)) && !parts.slice(1).some(Boolean)) { T.started = true; }
      else { parts.slice(1).forEach((s, i) => { if (s && i < T.cols.length) T.cols[i] += ' ' + s; }); return true; }
    }
    const hasCells = parts.slice(1).some(Boolean);
    if ((m = c0.match(/^(\d+)\.(?!\d)\s*(.+)$/)) || (m = c0.match(/^(\d+)\s+([A-Z].+)$/))) {
      T.groups.push({ n: m[1], t: m[2], rows: [] }); T.row = null; T.label = null;
      if (!hasCells) return true;
      // a numbered item with no sub-rows: it is its own row
      T.row = { n: m[1], t: m[2], c: T.cols.map(() => ''), note: '', p: line.page };
      T.groups[T.groups.length - 1].rows.push(T.row);
      c0 = '';
    } else if ((m = c0.match(/^(\d+\.\d+(?:\.\d+)?)\.?(?:\s+(.*))?$/))) {
      const g = T.groups[T.groups.length - 1] || (T.groups.push({ n: '', t: '', rows: [] }), T.groups[0]);
      T.row = { n: m[1], t: m[2] || '', c: T.cols.map(() => ''), note: '', p: line.page };
      g.rows.push(T.row); T.label = null;
      c0 = '';
    } else if (!T.row) {
      // text under a group heading before its first row: a group with its own cells
      const g = T.groups[T.groups.length - 1];
      if (!g) return true;
      if (!hasCells) { if (/^[A-Z][A-Z \-'’]+$/.test(c0)) { T.pendLabel = c0; return true; } g.t += ' ' + c0; return true; }
      T.row = { n: g.n, t: g.t, c: T.cols.map(() => ''), note: '', p: line.page }; g.rows.push(T.row); g.self = true;
    }
    if (T.row && c0) {
      if (/^[A-Z][A-Z \-'’]{3,}$/.test(c0) || (hasCells && T.row.t && /^[A-Z][A-Za-z\-’' ]{2,24}$/.test(c0) && c0.split(' ').length <= 3)) { T.label = c0; T.labelUsed = {}; }
      else T.row.t += (T.row.t ? ' ' : '') + c0;
    }
    if (T.row && T.pendLabel) { T.label = T.pendLabel; T.labelUsed = {}; T.pendLabel = null; }
    if (T.row) {
      parts.slice(1, T.cols.length + 1).forEach((s, i) => {
        if (!s) return;
        if (T.label && !T.labelUsed[i]) { T.labelUsed[i] = 1; T.row.c[i] += (T.row.c[i] ? '\n' : '') + T.label + ': ' + s; }
        else T.row.c[i] += (T.row.c[i] ? ' ' : '') + s;
      });
      if (wide) T.row.note += (T.row.note ? ' ' : '') + wide;
    }
    return true;
  }

  // "2nd offence" printed beside the next row continues the cell above
  function mergeOffences(rows) {
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i];
      b.c.forEach((x, k) => {
        if (/^2(nd)?\s+offen[cs]e/i.test(x) && /\b1(st)?\s+offen[cs]e/i.test(a.c[k]) && !/\b2(nd)?\s+offen[cs]e/i.test(a.c[k])) { a.c[k] += ' ' + x; b.c[k] = ''; b.cont = true; }
      });
    }
    let last = null;
    rows.forEach(r => { if (r.c.every(x => !x) && last && !/abrogat/i.test(r.t) && !rows.some(o => o.n.startsWith(r.n + '.'))) r.same = last.n; if (r.c.some(Boolean)) last = r; });
    return rows;
  }
  function isCaps(s) { const L = (s || '').replace(/[^A-Za-z]/g, ''); if (!L) return true; return L.replace(/[^A-Z]/g, '').length / L.length > 0.7; }
  function normDate(s) { const p = s.split('.'); return p[0] + '.' + p[1] + '.' + (p[2].length === 4 ? p[2].slice(2) : p[2]); }
  function romanToInt(r) { const v = { I: 1, V: 5, X: 10, L: 50 }; let n = 0; for (let i = 0; i < r.length; i++) { const a = v[r[i]], b = v[r[i + 1]] || 0; n += a < b ? -a : a; } return n; }
  function titleCase(s) {
    const small = /^(and|of|the|for|in|on|to|a|an|or)$/i;
    return s.toLowerCase().split(' ').map((w, i) => (i && small.test(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ').replace(/\bUci\b/g, 'UCI').replace(/\((n)\)/g, '(N)').replace(/\bMtb\b/g, 'MTB').replace(/\bWorldtour\b/g, 'WorldTour').replace(/\bProteams\b/g, 'ProTeams').replace(/\bProseries\b/g, 'ProSeries');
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
