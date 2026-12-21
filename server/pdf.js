// Quotes and invoices as PDF. A small writer for text, rules and images on A4 pages, using the standard
// Helvetica fonts, so there are no dependencies. Logos: PNG and JPEG only.
const zlib = require('zlib');

const W = 595, H = 842;

// Latin-1 text only: characters outside it become "?", so the file always stays valid.
const clean = v => String(v ?? '').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const esc = v => clean(v).replace(/[\\()]/g, '\\$&');
const money = c => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Helvetica is proportional; this estimate is close enough to right-align figures.
const width = (text, size, bold) => clean(text).length * size * (bold ? 0.56 : 0.5);

// ---------- images ----------

// Reads a PNG (8-bit, RGB, grey or RGBA, not interlaced) into raw pixels so the PDF can embed it.
function pngImage(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let p = 8, w, h, depth, ctype, interlace = 0;
  const idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  if (!w || depth !== 8 || interlace !== 0 || ![0, 2, 6].includes(ctype)) return null;
  const ch = { 0: 1, 2: 3, 6: 4 }[ctype];
  const stride = w * ch;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
    prev = cur;
  }
  if (ctype === 6) {
    const color = Buffer.alloc(w * h * 3), alpha = Buffer.alloc(w * h);
    for (let i = 0; i < w * h; i++) {
      px.copy(color, i * 3, i * 4, i * 4 + 3);
      alpha[i] = px[i * 4 + 3];
    }
    return { w, h, space: 'DeviceRGB', data: zlib.deflateSync(color), alpha: zlib.deflateSync(alpha) };
  }
  return { w, h, space: ctype === 0 ? 'DeviceGray' : 'DeviceRGB', data: zlib.deflateSync(px), alpha: null };
}

// JPEG is embedded as it is. Only 1-component (grey) and 3-component (colour) files.
function jpegImage(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let p = 2;
  while (p + 4 <= buf.length) {
    if (buf[p] !== 0xff) return null;
    const m = buf[p + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const comps = buf[p + 9];
      if (comps !== 1 && comps !== 3) return null;
      return { w: buf.readUInt16BE(p + 7), h: buf.readUInt16BE(p + 5), space: comps === 1 ? 'DeviceGray' : 'DeviceRGB', filter: 'DCTDecode', data: buf, alpha: null };
    }
    p += 2 + buf.readUInt16BE(p + 2);
  }
  return null;
}

// Accepts a data URL (as stored in Settings) or a file's bytes. Returns null for anything unsupported.
function parseImage(src) {
  let buf = src;
  if (typeof src === 'string') {
    const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(src);
    if (!m) return null;
    buf = Buffer.from(m[2], 'base64');
  }
  try { return pngImage(buf) || jpegImage(buf); } catch { return null; }
}

// ---------- the PDF file ----------

function stream(dict, data) {
  return Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]);
}

// ops: text, rules and images in page coordinates. images: parsed images referenced by ops as idx.
function makePdf(ops, images = []) {
  const objs = [null, null, null, null, null, null]; // 1..6: catalog, pages, page, content, two fonts
  const put = body => { objs.push(body); return objs.length; };
  const xobj = images.map((im, i) => {
    const smask = im.alpha
      ? put(stream(`/Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, im.alpha))
      : null;
    const filter = im.filter ? `/Filter /${im.filter}` : '/Filter /FlateDecode';
    const dict = `/Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /${im.space} /BitsPerComponent 8 ${filter}` +
      (smask ? ` /SMask ${smask} 0 R` : '');
    return { name: `Im${i + 1}`, num: put(stream(dict, im.data)) };
  });

  const parts = [];
  for (const op of ops) {
    if (op.kind === 'rule') parts.push(`${op.w} w ${op.x1} ${op.y} m ${op.x2} ${op.y} l S`);
    else if (op.kind === 'image') parts.push(`q ${op.w} 0 0 ${op.h} ${op.x} ${op.y} cm /Im${op.idx + 1} Do Q`);
    else {
      const x = op.align === 'right' ? op.x - width(op.text, op.size, op.bold) : op.x;
      parts.push(`BT /${op.bold ? 'F2' : 'F1'} ${op.size} Tf ${x.toFixed(1)} ${op.y} Td (${esc(op.text)}) Tj ET`);
    }
  }
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[1] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  const xres = xobj.length ? ` /XObject << ${xobj.map(x => `/${x.name} ${x.num} 0 R`).join(' ')} >>` : '';
  objs[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >>${xres} >> >>`;
  objs[3] = stream('', Buffer.from(parts.join('\n'), 'latin1'));
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';

  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let len = chunks[0].length;
  const offsets = [];
  objs.forEach((body, i) => {
    const b = Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1');
    offsets.push(len);
    const piece = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), b, Buffer.from('\nendobj\n', 'latin1')]);
    chunks.push(piece);
    len += piece.length;
  });
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  tail += offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  chunks.push(Buffer.from(tail, 'latin1'));
  return Buffer.concat(chunks);
}

// d: { title, number, issueDate, dueLabel, due, biz, contact, lines, totals, taxRate, paidCents, notes, logo }
// logo: a parsed image from parseImage, or null. shortcut: one page holds about 25 lines; longer quotes
// need page breaks, add when a real one overflows.
function documentPdf(d) {
  const ops = [];
  const text = (x, y, size, t, opts = {}) => ops.push({ kind: 'text', x, y, size, text: t, ...opts });
  const rule = (y, x1 = 40, x2 = 555, w = 0.6) => ops.push({ kind: 'rule', x1, x2, y, w });
  const biz = d.biz || {};

  // Business block (top left), with the logo beside it when there is one
  const logo = d.logo;
  const images = logo ? [logo] : [];
  const bx = logo ? 106 : 40;
  if (logo) {
    const lw = 56, lh = 56 * logo.h / logo.w;
    ops.push({ kind: "image", idx: 0, x: 40, y: 812 - lh, w: lw, h: lh });
  }
  text(bx, 800, 18, biz.businessName || '', { bold: true });
  let y = 782;
  for (const line of [biz.address, biz.phone, biz.email, biz.website, biz.taxId ? `Tax no. ${biz.taxId}` : '']
    .filter(Boolean).join('\n').split('\n')) { text(bx, y, 9, line); y -= 12; }

  // Document block (top right)
  text(555, 800, 22, d.title, { bold: true, align: 'right' });
  text(555, 782, 9, `No. ${d.number}`, { align: 'right' });
  text(555, 770, 9, `Date ${d.issueDate}`, { align: 'right' });
  if (d.due) text(555, 758, 9, `${d.dueLabel} ${d.due}`, { align: 'right' });
  rule(732, 40, 555, 1);

  // Customer
  const c = d.contact || {};
  text(40, 712, 9, 'Bill to');
  text(40, 698, 11, c.name || 'Customer', { bold: true });
  let cy = 684;
  for (const line of [c.company, c.email, c.phone, c.address].filter(Boolean).join('\n').split('\n')) {
    text(40, cy, 9, line); cy -= 12;
  }

  // Lines table
  const top = 600;
  rule(top + 10);
  text(40, top, 9, 'Description', { bold: true });
  text(380, top, 9, 'Qty', { bold: true, align: 'right' });
  text(470, top, 9, 'Unit price', { bold: true, align: 'right' });
  text(555, top, 9, 'Amount', { bold: true, align: 'right' });
  rule(top - 6);
  let ry = top - 22;
  for (const l of d.lines) {
    text(40, ry, 10, String(l.description).slice(0, 60));
    text(380, ry, 10, String(l.qty), { align: 'right' });
    text(470, ry, 10, money(l.unitCents), { align: 'right' });
    text(555, ry, 10, money(Math.round(l.qty * l.unitCents)), { align: 'right' });
    ry -= 18;
  }
  rule(ry + 10);

  // Totals
  const t = d.totals;
  let ty = ry - 10;
  const total = (label, value, bold = false) => {
    text(470, ty, bold ? 11 : 10, label, { bold, align: 'right' });
    text(555, ty, bold ? 11 : 10, value, { bold, align: 'right' });
    ty -= 16;
  };
  total('Subtotal', money(t.subtotalCents));
  if (t.taxCents) total(`Tax (${d.taxRate}%)`, money(t.taxCents));
  total('Total', money(t.totalCents), true);
  if (d.paidCents !== undefined) {
    total('Paid', money(d.paidCents));
    total('Balance due', money(Math.max(0, t.totalCents - d.paidCents)), true);
  }

  // Notes and the footer line
  let ny = Math.min(ty - 24, 200);
  for (const line of String(d.notes || '').split('\n').filter(Boolean)) { text(40, ny, 9, line); ny -= 12; }
  if (biz.footer) text(40, 60, 9, biz.footer);

  // Signature block: a drawn signature above a line once signed, or a blank line to sign on.
  // shortcut: sits at a fixed height, so a very long quote's notes can run into it; add page breaks with the one-page limit.
  const sig = d.signature;
  if (sig || d.signLine) {
    rule(150, 40, 300);
    text(40, 136, 9, 'Client signature');
    if (sig) {
      const img = sig.image;
      const scale = Math.min(200 / img.w, 50 / img.h);
      images.push(img);
      ops.push({ kind: 'image', idx: images.length - 1, x: 40, y: 156, w: img.w * scale, h: img.h * scale });
      text(40, 122, 9, `Signed by ${sig.name} on ${sig.date}`);
    } else {
      rule(150, 330, 555);
      text(330, 136, 9, 'Date');
    }
  }

  return makePdf(ops, images);
}

module.exports = { documentPdf, parseImage, money, makePdf };
