/*
 * PDF export: turns the print view (#print-view, built by the app) into an A4 PDF file directly, without the
 * print dialog. Charts stay vector graphics (svg2pdf.js), tables use jsPDF-AutoTable, text the Chart Sans font
 * (js/vendor/pdf-fonts.js). The layout follows the print style sheet: header, chart(s), point and process
 * tables, footer with page numbers. Loaded on demand with the libraries in js/vendor/.
 */
(function (root) {
  'use strict';

  const PT = 25.4 / 72;            // 1 pt in mm
  const FONT = 'ChartSans';
  const M = { t: 15, l: 15, r: 15, b: 18 };   // page margins [mm], as @page in the print style sheet

  function addFonts(doc) {
    doc.addFileToVFS('ChartSans-Regular.ttf', root.PdfFonts.regular);
    doc.addFont('ChartSans-Regular.ttf', FONT, 'normal');
    doc.addFileToVFS('ChartSans-Bold.ttf', root.PdfFonts.bold);
    doc.addFont('ChartSans-Bold.ttf', FONT, 'bold');
    doc.setFont(FONT, 'normal');
  }

  /** Any image (data URL, also SVG/GIF/WebP) as a PNG data URL with its pixel size, drawn through a canvas. */
  function toPng(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || 300, h = img.naturalHeight || 150;
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve({ url: c.toDataURL('image/png'), w, h });
      };
      img.onerror = () => reject(new Error('logo'));
      img.src = src;
    });
  }

  /** Lines of an element's text, <br> and block children as line breaks. */
  function linesOf(el) {
    const html = el.innerHTML.replace(/<br\s*\/?>/gi, '\n');
    const d = document.createElement('div');
    d.innerHTML = html;
    return d.textContent.split('\n').map(s => s.trim()).filter(Boolean);
  }

  /**
   * A copy of a chart SVG that svg2pdf draws like the browser: text in the embedded font, text halos
   * (paint-order: stroke) as a separate copy behind the text, no invisible mouse targets.
   * k = mm per SVG unit: svg2pdf takes the stroke width of text in mm, without the chart's scaling.
   */
  function prepareSvg(svg, host, k) {
    const c = svg.cloneNode(true);
    c.removeAttribute('id');
    c.querySelectorAll('.pt-hit, .seg-hit, #preview-layer, #kb-cursor, [id$="preview-layer"], [id$="kb-cursor"]').forEach(n => n.remove());
    host.appendChild(c);   // attached and visible: the computed styles below are real
    for (const t of Array.from(c.querySelectorAll('text'))) {
      const cs = getComputedStyle(t);
      const sw = parseFloat(cs.strokeWidth) || 0;
      if (/^stroke/.test(cs.paintOrder || '') && cs.stroke && cs.stroke !== 'none' && sw > 0) {
        const halo = t.cloneNode(true);
        halo.setAttribute('style', `fill:${cs.stroke};stroke:${cs.stroke};stroke-width:${sw * k};stroke-linejoin:round;paint-order:normal`);
        t.parentNode.insertBefore(halo, t);
        t.setAttribute('style', (t.getAttribute('style') || '') + ';stroke:none');
      }
    }
    // one font with two weights: 600 and more are bold (svg2pdf knows only "normal" and "bold")
    for (const st of c.querySelectorAll('style')) {
      st.textContent = st.textContent.replace(/font-family:[^;}]*/g, `font-family:${FONT}`)
        .replace(/font-weight:\s*([5-9]00|bolder)/g, 'font-weight:bold').replace(/font-weight:\s*([1-4]00|lighter)/g, 'font-weight:normal');
    }
    c.querySelectorAll('[font-family]').forEach(n => n.setAttribute('font-family', FONT));
    c.querySelectorAll('[font-weight]').forEach(n => n.setAttribute('font-weight', +n.getAttribute('font-weight') >= 500 || n.getAttribute('font-weight') === 'bold' ? 'bold' : 'normal'));
    return c;
  }

  /**
   * Create the PDF from the print view.
   * o = { view (element), orient ('landscape'|'portrait'), title, footer: {left, center, right (text before "n / N")},
   *       fileName, author }
   */
  async function create(o) {
    const { jsPDF } = root.jspdf;
    const autoTable = root.autoTable || (root.jspdfAutoTable && root.jspdfAutoTable.autoTable);
    const doc = new jsPDF({ orientation: o.orient === 'portrait' ? 'portrait' : 'landscape', unit: 'mm', format: 'a4', compress: true });
    addFonts(doc);
    doc.setProperties({ title: o.title || '', creator: o.author || '', subject: o.title || '' });
    doc.setLineHeightFactor(1.3);
    const PW = doc.internal.pageSize.getWidth(), PH = doc.internal.pageSize.getHeight();
    const CW = PW - M.l - M.r, bottom = PH - M.b;
    const portrait = o.orient === 'portrait';
    const view = o.view;
    const hasCo = !!view.querySelector('.pv-co');
    const lh = pt => pt * PT * 1.3;   // line height [mm] for a font size [pt]
    const text = (s, x, y, pt, bold, color, align) => {
      doc.setFont(FONT, bold ? 'bold' : 'normal');
      doc.setFontSize(pt);
      doc.setTextColor(color || '#000000');
      doc.text(String(s).replace(/ṁ|m\u0307/g, 'm'), x, y, { baseline: 'top', align: align || 'left' });   // the embedded font has no ṁ
    };
    let y = M.t;

    /* ---------- header ---------- */
    let yl = M.t, yr = M.t;
    const co = view.querySelector('.pv-co');
    if (co) {
      let x = M.l;
      const logo = co.querySelector('img.pv-logo');
      if (logo && logo.getAttribute('src')) {
        try {
          const im = await toPng(logo.getAttribute('src'));
          const k = Math.min(45 / im.w, 16 / im.h);
          doc.addImage(im.url, 'PNG', x, M.t, im.w * k, im.h * k);
          x += im.w * k + 4;
          yl = Math.max(yl, M.t + im.h * k);
        } catch (e) { /* a logo that cannot be drawn is left out */ }
      }
      let yy = M.t;
      const blk = co.querySelector('.pv-logo') ? co.children[1] : co.children[0];
      for (const d of blk ? Array.from(blk.children) : []) {
        const name = d.classList.contains('pv-coname');
        for (const ln of linesOf(d)) { text(ln, x, yy, name ? 11 : 8, name); yy += lh(name ? 11 : 8); }
      }
      yl = Math.max(yl, yy);
    }
    const proj = view.querySelector('.pv-proj');
    if (proj) {
      const right = hasCo, x = right ? PW - M.r : M.l, al = right ? 'right' : 'left';
      const h1 = proj.querySelector('h1');
      if (h1) { text(h1.textContent, x, yr, 14, true, '#000000', al); yr += lh(14); }
      yr += 1;
      const rows = Array.from(proj.querySelectorAll('.pv-kv tr')).map(tr => [tr.cells[0].textContent, tr.cells[1].textContent]);
      doc.setFontSize(8);
      doc.setFont(FONT, 'normal');
      const wl = Math.max(0, ...rows.map(r => doc.getTextWidth(r[0]))), wv = Math.max(0, ...rows.map(r => doc.getTextWidth(r[1])));
      for (const [k, v] of rows) {
        const x0 = right ? PW - M.r - wv - 3 - wl : M.l;
        text(k, x0, yr, 8, false, '#555555');
        text(v, x0 + wl + 3, yr, 8);
        yr += lh(8);
      }
    }
    y = Math.max(yl, yr) + 1;
    const meta = view.querySelector('.pv-meta');
    if (meta) {
      doc.setFontSize(8);
      for (const ln of doc.splitTextToSize(meta.textContent, CW)) { text(ln, M.l, y, 8, false, '#333333'); y += lh(8); }
    }
    y += 1.5;
    doc.setDrawColor('#999999'); doc.setLineWidth(0.25);
    doc.line(M.l, y, PW - M.r, y);
    y += 3;

    /* ---------- charts ---------- */
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-20000px;top:0;width:1100px;height:760px;overflow:hidden;visibility:visible';
    document.body.appendChild(host);
    try {
      const charts = Array.from(view.querySelectorAll('.pv-chart svg')), charts0Y = y;
      for (let k = 0; k < charts.length; k++) {
        const svg = charts[k], vb = (svg.getAttribute('viewBox') || '0 0 1100 760').split(/[\s,]+/).map(Number);
        const ar = vb[2] / vb[3];
        // portrait: both charts share the first page, so each gets half of the space left below the header
        let maxH = portrait ? Math.min(120, charts.length > 1 ? (bottom - charts0Y - 4) / 2 : 120) : (k === 0 ? (hasCo ? 141 : 151) : 163);
        if (!portrait && k > 0) { doc.addPage(); y = M.t; }
        let w = CW, h = w / ar;
        if (h > maxH) { h = maxH; w = h * ar; }
        if (y + h > bottom) {
          if (portrait) { doc.addPage(); y = M.t; }
          if (y + h > bottom) { h = bottom - y; w = h * ar; }
        }
        const el = prepareSvg(svg, host, w / vb[2]);
        await doc.svg(el, { x: M.l + (CW - w) / 2, y, width: w, height: h });
        host.innerHTML = '';
        y += h + 2;
      }
    } finally { host.remove(); }

    /* ---------- tables ---------- */
    const tableOpts = (tbl, startY) => ({
      html: tbl, startY, theme: 'grid',
      margin: { top: M.t, left: M.l, right: M.r, bottom: M.b },
      styles: { font: FONT, fontStyle: 'normal', fontSize: 8, textColor: [0, 0, 0], lineColor: [187, 187, 187], lineWidth: 0.2,
        cellPadding: { top: 1, bottom: 1, left: 1.5, right: 1.5 }, halign: 'right', valign: 'middle', fillColor: false, overflow: 'linebreak' },
      headStyles: { fontStyle: 'bold', fillColor: false, textColor: [0, 0, 0] },
      bodyStyles: { fillColor: false }, alternateRowStyles: { fillColor: false },
      columnStyles: { 0: { halign: 'left' }, 1: { halign: 'left' } },
      didParseCell: d => {
        const tr = d.row.raw && d.row.raw.closest ? d.row.raw : (d.cell.raw && d.cell.raw.closest ? d.cell.raw.closest('tr') : null);
        if (tr && tr.classList && tr.classList.contains('total')) d.cell.styles.fontStyle = 'bold';
        if (d.column.index < 2) d.cell.styles.halign = 'left';
      },
    });
    const rowsOf = tbl => tbl.querySelectorAll('tr').length;
    const estH = tbl => rowsOf(tbl) * (lh(8) + 2.2) + 1;
    const h2 = (s, before) => {
      y += before;
      text(s, M.l, y, 11, true);
      y += lh(11) + 1;
    };

    for (const el of Array.from(view.children)) {
      if (el.matches('h2')) {
        // the point table: on its own page in landscape (as printed), below the charts in portrait
        const tbl = el.nextElementSibling && el.nextElementSibling.matches('table') ? el.nextElementSibling : null;
        if (!portrait && el.classList.contains('pv-break')) { doc.addPage(); y = M.t; }
        else if (y + 12 + (tbl ? Math.min(estH(tbl), 40) : 0) > bottom) { doc.addPage(); y = M.t; }
        h2(el.textContent, y === M.t ? 0 : 4);
        if (tbl) { autoTable(doc, tableOpts(tbl, y)); y = doc.lastAutoTable.finalY + 2; }
      } else if (el.matches('.pv-seq')) {
        // a sequence block is kept together on one page when it fits on one
        const head = el.querySelector('h2'), para = el.querySelector('p'), tbl = el.querySelector('table'), note = el.querySelector('.q-note');
        doc.setFontSize(9);
        const plines = para ? doc.splitTextToSize(para.textContent, CW) : [];
        doc.setFontSize(8);
        const nlines = note ? doc.splitTextToSize(note.textContent, CW) : [];   // energy balance convention, under the table
        const need = 4 + lh(11) + 1 + plines.length * lh(9) + 2 + (tbl ? estH(tbl) : 0) + (nlines.length ? 2 + nlines.length * lh(8) : 0);
        if (y + need > bottom && need < bottom - M.t) { doc.addPage(); y = M.t; }
        if (head) h2(head.textContent, y === M.t ? 0 : 4);
        for (const ln of plines) { text(ln, M.l, y, 9); y += lh(9); }
        y += 2;
        if (tbl) { autoTable(doc, tableOpts(tbl, y)); y = doc.lastAutoTable.finalY + 2; }
        for (const ln of nlines) {
          if (y + lh(8) > bottom) { doc.addPage(); y = M.t; }
          text(ln, M.l, y, 8, false, '#444444'); y += lh(8);
        }
      }
    }

    /* ---------- footer on every page ---------- */
    const n = doc.getNumberOfPages(), f = o.footer || {};
    for (let i = 1; i <= n; i++) {
      doc.setPage(i);
      const fy = PH - M.b / 2 - 8 * PT / 2;
      if (f.left) text(f.left, M.l, fy, 8, false, '#444444');
      if (f.center) text(f.center, PW / 2, fy, 8, false, '#444444', 'center');
      text(`${f.right || ''}${i} / ${n}`, PW - M.r, fy, 8, false, '#444444', 'right');
    }
    doc.save(o.fileName || 'chart.pdf');
  }

  root.PdfExport = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
