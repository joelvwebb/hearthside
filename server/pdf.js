// Quotes and invoices as PDF. A small writer for text and rules on A4 pages, using the standard
// Helvetica fonts, so there are no dependencies and no images (the logo is not printed yet).
const W = 595, H = 842;

// Latin-1 text only: characters outside it become "?", so the file always stays valid.
const clean = v => String(v ?? '').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const esc = v => clean(v).replace(/[\\()]/g, '\\$&');
const money = c => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Helvetica is proportional; this estimate is close enough to right-align figures.
const width = (text, size, bold) => clean(text).length * size * (bold ? 0.56 : 0.5);

function makePdf(ops) {
  const parts = [];
  for (const op of ops) {
    if (op.kind === 'rule') parts.push(`${op.w} w ${op.x1} ${op.y} m ${op.x2} ${op.y} l S`);
    else {
      const x = op.align === 'right' ? op.x - width(op.text, op.size, op.bold) : op.x;
      parts.push(`BT /${op.bold ? 'F2' : 'F1'} ${op.size} Tf ${x.toFixed(1)} ${op.y} Td (${esc(op.text)}) Tj ET`);
    }
  }
  const content = parts.join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>`,
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets[i + 1] = Buffer.byteLength(out, 'latin1');
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// d: { title, number, issueDate, dueLabel, due, biz, contact, lines, totals, paidCents, notes }
// shortcut: one page holds about 25 lines; longer quotes need page breaks, add when a real one overflows.
function documentPdf(d) {
  const ops = [];
  const text = (x, y, size, t, opts = {}) => ops.push({ kind: 'text', x, y, size, text: t, ...opts });
  const rule = (y, x1 = 40, x2 = 555, w = 0.6) => ops.push({ kind: 'rule', x1, x2, y, w });
  const biz = d.biz || {};

  // Business block (top left)
  text(40, 800, 18, biz.businessName || '', { bold: true });
  let y = 782;
  for (const line of [biz.address, biz.phone, biz.email, biz.website, biz.taxId ? `Tax no. ${biz.taxId}` : '']
    .filter(Boolean).join('\n').split('\n')) { text(40, y, 9, line); y -= 12; }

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
  rule(top - 6, 40, 555, 0.6);
  let ry = top - 22;
  for (const l of d.lines) {
    text(40, ry, 10, String(l.description).slice(0, 60));
    text(380, ry, 10, String(l.qty), { align: 'right' });
    text(470, ry, 10, money(l.unitCents), { align: 'right' });
    text(555, ry, 10, money(Math.round(l.qty * l.unitCents)), { align: 'right' });
    ry -= 18;
  }
  rule(ry + 10, 40, 555, 0.6);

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

  return makePdf(ops);
}

module.exports = { documentPdf, money, makePdf };
