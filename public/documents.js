// Draws receipts, invoices and reports on a canvas, then saves them as picture or PDF, or prints them.
'use strict';
const Docs = (() => {
  function render(width, rows) {
    const pad = 36, scale = 2;
    const probe = document.createElement('canvas').getContext('2d');
    const font = r => `${r.bold ? '700' : '400'} ${r.size || 20}px system-ui, Arial, sans-serif`;
    function wrap(str, max, f) {
      probe.font = f; const out = []; let cur = '';
      for (const word of String(str).split(/\s+/)) {
        let w = word;
        const next = cur ? cur + ' ' + w : w;
        if (probe.measureText(next).width <= max) { cur = next; continue; }
        if (cur) out.push(cur);
        while (probe.measureText(w).width > max && w.length > 1) {
          let n = w.length; while (n > 1 && probe.measureText(w.slice(0, n)).width > max) n--;
          out.push(w.slice(0, n)); w = w.slice(n);
        }
        cur = w;
      }
      out.push(cur); return out;
    }
    const ops = [], boxes = {}; let y = pad;
    for (const r of rows) {
      if (r.rule) { const at = y + 8; ops.push(c => { c.fillStyle = '#999'; c.fillRect(pad, at, width - pad * 2, 1); }); y += 20; continue; }
      if (r.signatureBox) {
        const height = r.height || 96;
        boxes[r.signatureBox] = { x: pad, y, width: width - pad * 2, height };
        ops.push(c => { c.strokeStyle = '#778'; c.lineWidth = 1; c.strokeRect(pad, y, width - pad * 2, height); });
        y += height + 8; continue;
      }
      if (r.gapBefore) y += r.gapBefore;
      const f = font(r), h = Math.round((r.size || 20) * 1.4), left = pad + (r.indent || 0), available = width - pad - left;
      probe.font = f;
      const rw = r.right ? probe.measureText(r.right).width : 0;
      // A very long amount goes on its own line so it never overlaps the label.
      const stacked = r.right && rw > available * .6;
      const lines = wrap(r.text || '', available - (r.right && !stacked ? rw + 18 : 0), f);
      lines.forEach((line, i) => {
        const at = y + i * h;
        ops.push(c => { c.font = f; c.fillStyle = '#000'; c.textAlign = r.center ? 'center' : 'left'; c.fillText(line, r.center ? width / 2 : left, at); });
      });
      if (r.right) {
        const at = y + (stacked ? lines.length * h : 0);
        ops.push(c => { c.font = f; c.fillStyle = '#000'; c.textAlign = 'right'; c.fillText(r.right, width - pad, at, available); });
      }
      y += (lines.length + (stacked ? 1 : 0)) * h;
    }
    const canvas = document.createElement('canvas');
    canvas.width = width * scale; canvas.height = (y + pad) * scale;
    const c = canvas.getContext('2d');
    c.scale(scale, scale); c.fillStyle = '#fff'; c.fillRect(0, 0, width, y + pad); c.textBaseline = 'top';
    ops.forEach(op => op(c));
    canvas.documentBoxes = boxes;
    return canvas;
  }

  const fmt = (shop, cents) => `${shop.currency} ${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const when = (shop, ts) => new Date(ts).toLocaleString('en-GB', { timeZone: shop.timezone, dateStyle: 'medium', timeStyle: 'short' });
  const head = shop => [
    { text: shop.name, size: 32, bold: true, center: true },
    ...[shop.address, shop.phone, shop.email].filter(Boolean).map(text => ({ text, size: 17, center: true })), { rule: true }
  ];
  function watermark(canvas, label) {
    const c = canvas.getContext('2d');
    const name = String(label || 'MAT RECORDS').toUpperCase();
    // render() draws at 2x resolution; draw the watermark at the same scale so
    // the business name remains clearly visible in print, PDF, and image files.
    let size = Math.min(112, Math.max(52, canvas.width / 9));
    c.save(); c.translate(canvas.width / 2, canvas.height / 2); c.rotate(-Math.PI / 5);
    do { c.font = `800 ${size}px system-ui, Arial, sans-serif`; size -= 2; } while (size > 34 && c.measureText(name).width > canvas.width * .78);
    c.fillStyle = 'rgba(22,82,217,.16)'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(name, 0, 0, canvas.width * .78);
    c.font = '700 24px system-ui, Arial, sans-serif'; c.fillStyle = 'rgba(22,82,217,.20)';
    c.fillText('OFFICIAL BUSINESS DOCUMENT', 0, Math.max(58, size * .72), canvas.width * .75); c.restore();
    return canvas;
  }

  function transaction(shop, t) {
    const invoice = t.type === 'invoice';
    const title = { sale: 'RECEIPT', invoice: 'INVOICE', process: 'ORDER SLIP (not paid)', check: 'PRICE QUOTE' }[t.type];
    const rows = [...head(shop), { text: title, size: 26, bold: true, center: true },
      { text: 'No.', right: t.no }, { text: 'Date', right: when(shop, t.at) }, { text: 'Served by', right: t.by }];
    if (t.customer) rows.push({ text: 'Customer', right: t.customer });
    if (t.customerContact) rows.push({ text: 'Contact', right: t.customerContact });
    if (t.due) rows.push({ text: 'Payment due', right: t.due });
    rows.push({ rule: true });
    t.items.forEach(i => {
      rows.push({ text: i.name, bold: true });
      rows.push({ text: `${i.qty} × ${fmt(shop, i.price)}`, right: fmt(shop, i.price * i.qty) });
    });
    rows.push({ rule: true }, { text: 'Subtotal', right: fmt(shop, t.subtotal) });
    if (t.discount) rows.push({ text: 'Discount', right: '- ' + fmt(shop, t.discount) });
    if (t.tax) rows.push({ text: `Tax (${t.taxRate}%)`, right: fmt(shop, t.tax) });
    rows.push({ text: invoice ? 'AMOUNT DUE' : 'TOTAL', right: fmt(shop, t.total), size: 26, bold: true });
    if (t.payment) rows.push({ text: 'Paid by', right: t.payment });
    if (t.status === 'voided') rows.push({ text: `VOIDED: ${t.voidReason}`, bold: true, center: true });
    if (invoice && t.status !== 'unpaid') rows.push({ text: t.status.toUpperCase(), bold: true, center: true });
    if (t.note) rows.push({ text: 'Note: ' + t.note });
    rows.push({ rule: true }, { text: 'Customer signature: ______________________________', size: 17 },
      { text: `For ${shop.name}: digitally authorized by ${t.by}`, size: 17 },
      { text: 'Company signature: ______________________________', size: 17 },
      { text: shop.footer || 'Thank you for your business!', center: true });
    return watermark(render(invoice ? 794 : 520, rows), shop.name);
  }

  function report(shop, r) {
    const rows = [...head(shop), { text: 'SALES REPORT', size: 26, bold: true, center: true },
      { text: r.from === r.to ? r.from : `${r.from} to ${r.to}`, center: true }, { rule: true },
      { text: 'Money from sales', right: fmt(shop, r.total), bold: true },
      { text: 'Number of sales', right: String(r.saleCount) }, { text: 'Items sold', right: String(r.itemCount) },
      { text: 'Discounts given', right: fmt(shop, r.discounts) }, { text: 'Tax collected', right: fmt(shop, r.tax) },
      { text: 'Voided sales', right: String(r.voided) }, { text: 'Price checks', right: String(r.checks) }];
    [['By staff', r.byStaff], ['By payment type', r.byPayment], ['Products sold', r.byProduct]].forEach(([name, list]) => {
      if (!list.length) return;
      rows.push({ rule: true }, { text: name, bold: true });
      list.forEach(x => rows.push({ text: `${x.name} (${x.count})`, right: fmt(shop, x.total) }));
    });
    if (r.txns.length) {
      rows.push({ rule: true }, { text: 'All entries', bold: true });
      r.txns.slice().reverse().forEach(t => {
        rows.push({ text: `${t.no} · ${t.by} · ${t.status}`, right: fmt(shop, t.total), size: 17 });
        rows.push({ text: `${when(shop, t.at)}: ${t.items.map(i => i.qty + '× ' + i.name).join(', ')}`, size: 15 });
      });
    }
    // Browsers cannot draw extremely tall pictures; the CSV export holds every row.
    if (rows.length > 600) rows.splice(600, rows.length, { text: 'List shortened. Use the spreadsheet (CSV) export for every entry.', bold: true });
    return render(794, rows);
  }

  // This card is intentionally created only from the password just typed by the boss.
  // Passwords are never stored in a form that can be printed again later.
  function staffAccessCard(shop, staff) {
    const hasPassword = Boolean(staff.password);
    const rows = [...head(shop), { text: 'MAT RECORDS', size: 25, bold: true, center: true },
      { text: 'STAFF ACCESS CARD', size: 28, bold: true, center: true }, { rule: true },
      { text: 'Staff member', right: staff.name }, { text: 'Role', right: staff.role },
      { text: 'Shop registration code', right: shop.code, bold: true },
      { text: 'Username', right: staff.username, bold: true },
      { text: hasPassword ? 'Temporary password' : 'Password', right: hasPassword ? staff.password : 'Not shown for security', bold: true }, { rule: true },
      { text: 'HOW TO SIGN IN', size: 19, bold: true },
      { text: `1. Open: ${staff.loginUrl}`, size: 16 },
      { text: `2. Enter shop code: ${shop.code}`, size: 16 },
      { text: `3. Enter username: ${staff.username}`, size: 16 },
      { text: hasPassword ? '4. Enter the password shown above.' : '4. Use the password given by the boss. Reset sign-in to issue a new credential card.', size: 16 }, { rule: true },
      { text: 'WARNING — KEEP THIS CARD PRIVATE', size: 20, bold: true, center: true },
      { text: 'Do not misplace this card. It contains sign-in details. If it is lost or seen by someone else, tell the boss immediately so the password can be reset.', size: 16, center: true },
      { text: `Issued ${when(shop, Date.now())}`, size: 14, center: true }];
    return watermark(render(700, rows), shop.name);
  }
  function agreement(shop, a, signatureImage) {
    const date = new Date(a.at).toLocaleDateString('en-GB', { timeZone: shop.timezone, dateStyle: 'long' });
    const clauseRows = String(a.terms).split(/\n+/).map(line => line.trim()).filter(Boolean).map(line => {
      const heading = /^(\d+)\.\s+(.+)$/.exec(line);
      const subclause = /^\d+\.\d+\s+/.test(line);
      if (heading && !subclause) return { text: `${heading[1]}.    ${heading[2].toUpperCase()}`, size: 17, bold: true, gapBefore: 13 };
      return { text: line, size: 16, indent: subclause ? 28 : 18, gapBefore: 3 };
    });
    const rows = [
      { text: 'CREDIT SALE AGREEMENT', size: 28, bold: true, center: true, gapBefore: 8 },
      { text: a.no, size: 14, center: true }, { rule: true },
      { text: `This Credit Sale Agreement (the Agreement) is made on ${date}.`, size: 16, gapBefore: 10 },
      { text: 'BETWEEN:', size: 16, bold: true, gapBefore: 18 },
      { text: `${shop.name} (the Business), with contact details ${[shop.address, shop.phone, shop.email].filter(Boolean).join(', ') || 'recorded in the business records'}.`, size: 16, indent: 112 },
      { text: 'AND:', size: 16, bold: true, gapBefore: 16 },
      { text: `${a.customer} (the Customer), who is receiving the item or service described in this Agreement.`, size: 16, indent: 112 },
      { text: 'The Business and the Customer are together referred to as the Parties.', size: 16, gapBefore: 18 },
      { text: `WHEREAS, the Customer has requested to receive ${a.item} from the Business on credit; and`, size: 16, gapBefore: 12 },
      { text: `WHEREAS, the Parties wish to record the amount due and the payment terms in writing.`, size: 16, gapBefore: 8 },
      { text: 'NOW, THEREFORE, the Parties agree as follows:', size: 16, bold: true, gapBefore: 18 },
      { text: 'AGREED SALE DETAILS', size: 18, bold: true, gapBefore: 18 },
      { text: 'Item or service', right: a.item, size: 16 }, { text: 'Credit amount', right: fmt(shop, a.amount), size: 16 }, { text: 'Payment due date', right: a.due, size: 16 },
      { rule: true }, ...clauseRows, { rule: true },
      { text: 'SIGNATURES', size: 18, bold: true, gapBefore: 8 },
      { text: 'Customer signature', size: 16, bold: true, gapBefore: 8 }, { signatureBox: 'customer', height: 100 },
      { text: `For ${a.companySigner || shop.name}`, size: 16, bold: true, gapBefore: 12 },
      { text: `Company signature: digitally authorized by ${a.companySigner || shop.name}`, size: 16 },
      { text: `Agreement created ${when(shop, a.at)}`, size: 14, center: true, gapBefore: 18 }
    ];
    const canvas = render(794, rows), box = canvas.documentBoxes.customer;
    if (signatureImage && box) {
      const c = canvas.getContext('2d'), scale = 2;
      c.save();
      // render() leaves this context scaled. Reset it before drawing in
      // physical pixels, otherwise the signature is pushed outside its box.
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(signatureImage, (box.x + 10) * scale, (box.y + 8) * scale, (box.width - 20) * scale, (box.height - 16) * scale);
      c.restore();
    }
    if (a.status === 'met') {
      const c = canvas.getContext('2d'), scale = 2;
      c.save();
      // Draw at physical canvas pixels: render() leaves its context scaled.
      c.setTransform(1, 0, 0, 1, 0, 0);
      const x = canvas.width - 300 * scale, y = 118 * scale, w = 230 * scale, h = 68 * scale;
      c.translate(x + w / 2, y + h / 2); c.rotate(-0.08);
      c.strokeStyle = '#a10f0f'; c.fillStyle = 'rgba(255,255,255,.82)'; c.lineWidth = 3 * scale;
      c.fillRect(-w / 2, -h / 2, w, h); c.strokeRect(-w / 2, -h / 2, w, h);
      c.fillStyle = '#a10f0f'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = `800 ${21 * scale}px system-ui, Arial, sans-serif`; c.fillText('AGREEMENT MET', 0, -10 * scale);
      c.font = `700 ${10 * scale}px system-ui, Arial, sans-serif`;
      c.fillText(`Marked ${new Date(a.metAt || Date.now()).toLocaleDateString('en-GB', { timeZone: shop.timezone })}`, 0, 15 * scale);
      c.restore();
    }
    return watermark(canvas, shop.name);
  }

  // A one-page PDF holding the picture, written by hand so no outside library is needed.
  function pdfBlob(canvas) {
    const jpg = Uint8Array.from(atob(canvas.toDataURL('image/jpeg', .92).split(',')[1]), c => c.charCodeAt(0));
    const w = canvas.width * .375, h = canvas.height * .375;
    const enc = new TextEncoder(), parts = [], offsets = []; let size = 0;
    const add = d => { const b = typeof d === 'string' ? enc.encode(d) : d; parts.push(b); size += b.length; };
    const obj = (n, body, stream) => {
      offsets[n] = size; add(`${n} 0 obj\n${body}\n`);
      if (stream) { add('stream\n'); add(stream); add('\nendstream\n'); }
      add('endobj\n');
    };
    const draw = `q ${w} 0 0 ${h} 0 0 cm /I Do Q`;
    add('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /I 4 0 R >> >> /Contents 5 0 R >>`);
    obj(4, `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>`, jpg);
    obj(5, `<< /Length ${draw.length} >>`, draw);
    const xref = size;
    add('xref\n0 6\n0000000000 65535 f \n');
    for (let n = 1; n <= 5; n++) add(String(offsets[n]).padStart(10, '0') + ' 00000 n \n');
    add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function qrSvg(text) {
    const q = qrcode(0, 'M'); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  }

  return { transaction, report, staffAccessCard, agreement, pdfBlob, download, qrSvg, fmt, when };
})();
