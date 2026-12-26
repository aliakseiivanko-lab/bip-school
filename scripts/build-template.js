'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'template');
const OUT_ZIP = path.join(OUT_DIR, 'school-of-robot-bip-template.zip');
const ZIP_ROOT_FOLDER = 'school-of-robot-bip';

const EXCLUDE_DIRS = new Set([
  'node_modules',
  '.git',
  '.aistudio',
  'public',
  'template',
  'scripts',
  'dist',
  '.github',
]);

const EXCLUDE_FILES = new Set([
  'AGENTS.md',
  'bip/AGENTS.md',
  'algo/7_old.html',
  'algo/8_old.html',
  'docs/test — копия.html',
  'bun.lock',
  'metadata.json',
  'package-lock.json',
  '.env',
  '.env.local',
]);

const FORBIDDEN_PATTERNS = [
  /punkivanko/i,
  /aliakseiivanko/i,
  /cucaserega/i,
  /workers\.dev/i,
];

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // DOS time/date for reproducible valid archives (2026-01-01 00:00:00)
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name.replace(/\\/g, '/'), 'utf8');
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const useStore = comp.length >= data.length;
    const method = useStore ? 0 : 8;
    const payload = useStore ? data : comp;
    const crc = crc32(data);

    // Local file header
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);      // version needed
    lh.writeUInt16LE(0x0800, 6);  // UTF-8 flag
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, payload);

    // Central directory header
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);      // version made by
    ch.writeUInt16LE(20, 6);      // version needed
    ch.writeUInt16LE(0x0800, 8);  // UTF-8 flag
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);      // extra len
    ch.writeUInt16LE(0, 32);      // comment len
    ch.writeUInt16LE(0, 34);      // disk start
    ch.writeUInt16LE(0, 36);      // internal attrs
    ch.writeUInt32LE(0, 38);      // external attrs
    ch.writeUInt32LE(offset, 42);

    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function collectFiles(dir, relPrefix = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (EXCLUDE_DIRS.has(ent.name) || EXCLUDE_DIRS.has(rel)) continue;
      out.push(...collectFiles(full, rel));
    } else if (ent.isFile()) {
      if (EXCLUDE_FILES.has(rel) || EXCLUDE_FILES.has(ent.name)) continue;
      if (/_old\.html$/i.test(ent.name) || /копия/i.test(ent.name)) continue;
      out.push({ rel, full });
    }
  }
  return out;
}

function sanitizeText(rel, text) {
  let out = text;

  // Clear RESULTS_URL in Bip lessons so nobody accidentally sends data to the author
  if (/^bip\/\d+\.html$/.test(rel)) {
    out = out.replace(/const\s+RESULTS_URL\s*=\s*(['"])[^'"]*\1\s*;/g, "const RESULTS_URL='';");
  }

  // Replace hardcoded author site link in tests admin with relative path
  if (rel === 'docs/admin/index.html') {
    out = out.replace(
      /href="https:\/\/aliakseiivanko-lab\.github\.io\/test\/docs\/test\.html"/g,
      'href="../test.html"'
    );
  }

  // Remove the template download button from the exported template's own footer note if desired,
  // or keep it pointing to SETUP.md so a forked repo doesn't have a stale self-ZIP link.
  if (rel === 'index.html') {
    out = out.replace(
      /<a class="tpl-dl"[^>]*>.*?<\/a>/,
      '<a class="tpl-dl" href="SETUP.md" target="_blank" rel="noopener">Инструкция по настройке</a>'
    );
  }

  // Remove self-referencing template ZIP link from exported README.md
  if (rel === 'README.md') {
    out = out.replace(
      /^> \*\*Скачать чистую версию для себя.*\n/m,
      '> **Это чистая версия без личных ссылок и `RESULTS_URL`.**\n'
    );
  }

  // Update SETUP.md note inside the clean copy so it says RESULTS_URL is already empty
  // and doesn't leave a broken link to template/*.zip or maintainer-only export note
  if (rel === 'SETUP.md') {
    out = out.replace(
      'Сейчас в них указан URL автора — **обязательно замените его на свой**',
      'В этой чистой копии он уже пустой (`\'\'`) — при желании укажите свой адрес'
    );
    out = out.replace(
      '[`template/school-of-robot-bip-template.zip`](./template/school-of-robot-bip-template.zip)',
      'архив шаблона (вы уже используете чистую копию)'
    );
    out = out.replace(
      /\n> Для владельца основного репозитория:[^\n]*\n/,
      '\n'
    );
  }

  // Remove maintainer-only export script from exported package.json (scripts/ is excluded)
  if (rel === 'package.json') {
    try {
      const pkg = JSON.parse(out);
      if (pkg.scripts && 'export:template' in pkg.scripts) {
        delete pkg.scripts['export:template'];
        out = JSON.stringify(pkg, null, 2) + '\n';
      }
    } catch {
      // Keep original if unparseable
    }
  }

  // Strip any accidental author URLs/names check (allow generic doc placeholder <имя>.workers.dev)
  const checkText = rel === 'SETUP.md'
    ? out.replace(/<имя>\.workers\.dev/g, '')
    : out;
  for (const re of FORBIDDEN_PATTERNS) {
    if (re.test(checkText)) {
      throw new Error(`Personal data match (${re}) remained in exported file: ${rel}`);
    }
  }

  return out;
}

function main() {
  const files = collectFiles(ROOT);
  const entries = [];
  const textExt = new Set(['.html', '.js', '.css', '.json', '.md', '.ps1', '.bat', '.svg', '.txt']);
  let sanitizedCount = 0;

  for (const { rel, full } of files) {
    const ext = path.extname(rel).toLowerCase();
    let data = fs.readFileSync(full);
    if (textExt.has(ext) && rel !== 'algo/skulpt.min.js' && rel !== 'algo/skulpt-stdlib.js') {
      const orig = data.toString('utf8');
      const cleaned = sanitizeText(rel, orig);
      if (cleaned !== orig) sanitizedCount++;
      data = Buffer.from(cleaned, 'utf8');
    }
    entries.push({ name: `${ZIP_ROOT_FOLDER}/${rel}`, data });
  }

  // Add clean .gitignore into the exported template repository
  entries.push({
    name: `${ZIP_ROOT_FOLDER}/.gitignore`,
    data: Buffer.from('node_modules/\n.DS_Store\nThumbs.db\n*.log\n.env\n.env.local\n', 'utf8'),
  });

  // Sort deterministically
  entries.sort((a, b) => a.name.localeCompare(b.name));

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const zipBuf = buildZip(entries);
  fs.writeFileSync(OUT_ZIP, zipBuf);

  console.log(
    `Exported clean template: ${path.relative(ROOT, OUT_ZIP)} ` +
    `(${entries.length} files, ${(zipBuf.length / 1024 / 1024).toFixed(2)} MB, sanitized: ${sanitizedCount})`
  );
}

main();
