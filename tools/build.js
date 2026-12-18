// Reads every new PDF in /pdfs, turns it into the app's data in /site/data.
// Run by GitHub automatically. Locally: cd tools && npm install && cd .. && node tools/build.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
const RegParser = require('./parser.js');

const ROOT = path.join(__dirname, '..');
const PDFS = path.join(ROOT, 'pdfs');
const DATA = path.join(ROOT, 'site', 'data');
const INDEX = path.join(DATA, 'books.json');

const vidOf = v => { const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(v || ''); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };

(async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const idx = fs.existsSync(INDEX) ? JSON.parse(fs.readFileSync(INDEX, 'utf8')) : { books: {}, processed: {} };
  idx.processed = idx.processed || {};

  const files = fs.existsSync(PDFS) ? fs.readdirSync(PDFS).filter(f => /\.pdf$/i.test(f)) : [];
  const fresh = [];
  for (const f of files) {
    const buf = fs.readFileSync(path.join(PDFS, f));
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (idx.processed[sha]) continue;
    console.log(`Reading ${f} ...`);
    let book;
    try {
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf), verbosity: 0 }).promise;
      book = await RegParser.parse(pdf, null, pdfjs.OPS);
    } catch (e) { fail(`${f}: could not open this PDF (${e.message})`); }
    const n = book.articles.filter(a => a.n).length;
    if (book.part === '?' || n < 20) fail(`${f}: does not look like a UCI regulations PDF (part ${book.part}, ${n} articles found). Nothing was published. Remove or replace this file.`);
    const vid = vidOf(book.version);
    if (!vid) fail(`${f}: could not find the "Version on dd.mm.yyyy" date on the first page. Nothing was published.`);
    console.log(`  Part ${book.part} ${book.title}, version ${book.version}, ${book.chapters.length} chapters, ${n} articles, fines table: ${book.penalties ? 'yes' : 'no'}`);
    fresh.push({ f, sha, buf, book, vid });
  }
  if (!fresh.length) { console.log('No new PDFs. Nothing to do.'); return; }

  fresh.sort((a, b) => a.vid.localeCompare(b.vid));
  for (const { f, sha, buf, book, vid } of fresh) {
    const key = 'part-' + String(book.part).toLowerCase();
    const meta = idx.books[key] || (idx.books[key] = { part: book.part, title: book.title, current: null, versions: [] });
    // compare with the newest older version, if there is one
    const older = meta.versions.filter(v => v.vid < vid).sort((a, b) => b.vid.localeCompare(a.vid))[0];
    if (older) {
      const prev = JSON.parse(fs.readFileSync(path.join(ROOT, 'site', older.json), 'utf8'));
      book.diff = RegParser.diff(prev, book);
      console.log(`  Compared with ${older.version}: ${book.diff.changed.length} edited, ${book.diff.added.length} new, ${book.diff.removed.length} removed`);
    }
    const dir = path.join(DATA, key);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, vid + '.json'), JSON.stringify(book));
    fs.writeFileSync(path.join(dir, vid + '.pdf'), buf);
    const entry = { vid, version: book.version, at: Date.now(), json: `data/${key}/${vid}.json`, pdf: `data/${key}/${vid}.pdf`, articles: book.articles.filter(a => a.n).length, file: f };
    meta.versions = meta.versions.filter(v => v.vid !== vid).concat(entry).sort((a, b) => b.vid.localeCompare(a.vid));
    meta.current = meta.versions[0].vid;           // newest date is always the current one
    if (meta.current === vid) meta.title = book.title;
    idx.processed[sha] = `${key}/${vid}`;
    console.log(`  Saved as ${key} ${vid}${meta.current === vid ? ' (now current)' : ' (older version, kept in history)'}`);
  }
  fs.writeFileSync(INDEX, JSON.stringify(idx, null, 1));
  console.log('Done.');
})().catch(e => fail(e.stack || String(e)));

function fail(msg) { console.error('\nERROR: ' + msg + '\n'); process.exit(1); }
