'use strict';
const PDFDocument = require('pdfkit');

const ugx = v => (v > 0 ? '+' : v < 0 ? '-' : '') + 'UGX ' + Math.abs(Math.round(v)).toLocaleString('en-US');
const signed = n => (n > 0 ? '+' : '') + n;
const day = d => (d ? new Date(d).toLocaleDateString('en-GB', { timeZone: 'Africa/Kampala' }) : '-');

// count: session row with pharmacy and user names. lines: items with diff, value_diff and batches.
function generateCountReport(count, lines) {
  const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
  const counted = lines.filter(l => l.diff !== undefined);
  const differs = counted.filter(l => l.diff !== 0 || l.batches.some(b => b.counted_qty !== b.system_qty))
    .sort((a, b) => a.value_diff - b.value_diff);
  const total = list => list.reduce((t, l) => t + l.value_diff, 0);
  const shortage = total(counted.filter(l => l.diff < 0));
  const surplus = total(counted.filter(l => l.diff > 0));

  doc.font('Helvetica-Bold').fontSize(15).text(count.pharmacy_name || 'Pharmacy');
  doc.fontSize(12).text(`Stock count difference report - #${count.id} ${count.title}`);
  doc.moveDown(0.5).font('Helvetica').fontSize(9);
  doc.text(`Status: ${count.status === 'accepted' ? 'Accepted' : 'Waiting for manager (stock not yet changed)'}`);
  doc.text(`Started: ${day(count.created_at)} by ${count.created_by_name || '-'}`);
  doc.text(`Submitted: ${day(count.submitted_at)} by ${count.submitted_by_name || '-'}`);
  if (count.status === 'accepted') doc.text(`Accepted: ${day(count.closed_at)} by ${count.accepted_by_name || '-'}`);
  doc.moveDown(0.5).font('Helvetica-Bold').fontSize(10);
  doc.text(`Items counted: ${counted.length} of ${lines.length}    With differences: ${differs.length}`);
  doc.text(`Shortage: ${ugx(shortage)}    Surplus: ${ugx(surplus)}    Net: ${ugx(shortage + surplus)}`);
  doc.font('Helvetica').fontSize(8).text('Values are at cost price.');
  doc.moveDown();

  const widths = [235, 60, 60, 60, 100];
  const row = (cells, bold, size = 9) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    const height = Math.max(...cells.map((c, i) => doc.heightOfString(String(c), { width: widths[i] - 6 }))) + 4;
    if (doc.y + height > doc.page.height - 60) {
      doc.addPage();
      if (cells[0] !== 'Item') row(['Item', 'System', 'Counted', 'Diff', 'Value'], true);
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    }
    const y = doc.y;
    let x = 40;
    cells.forEach((c, i) => { doc.text(String(c), x, y, { width: widths[i] - 6, align: i ? 'right' : 'left' }); x += widths[i]; });
    doc.x = 40;
    doc.y = y + height;
  };

  if (!differs.length) doc.font('Helvetica').fontSize(10).text('No differences found.');
  else {
    row(['Item', 'System', 'Counted', 'Diff', 'Value'], true);
    for (const l of differs) {
      row([l.name, l.system_qty, l.counted_qty, signed(l.diff), ugx(l.value_diff)], true);
      for (const b of l.batches) {
        const expiry = !b.expiry_date || b.expiry_date >= '2099-01-01' ? 'no expiry' : 'exp ' + b.expiry_date;
        row([`   Batch ${b.batch_number} (${expiry})`, b.system_qty, b.counted_qty, signed(b.counted_qty - b.system_qty), ''], false, 8);
      }
    }
  }

  if (doc.y > doc.page.height - 130) doc.addPage();
  doc.moveDown(2).font('Helvetica').fontSize(10);
  doc.text('Counted by: ______________________      Signature: ______________', 40);
  doc.moveDown(1.5).text('Approved by: ______________________      Signature: ______________');
  return doc;
}

module.exports = { generateCountReport };
