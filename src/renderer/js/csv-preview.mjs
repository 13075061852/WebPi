/* Lightweight RFC-4180 CSV/TSV parser and table renderer for center preview. */

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function parseDelimited(text, delimiter = ',', { maxRows = 2000 } = {}) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  if (!input.trim()) return { rows, truncatedRows: false };

  let row = [];
  let field = '';
  let inQuotes = false;
  let truncatedRows = false;

  const pushRow = () => {
    row.push(field);
    field = '';
    if (rows.length < maxRows) {
      rows.push(row);
    } else {
      truncatedRows = true;
    }
    row = [];
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++;
      pushRow();
      if (truncatedRows) break;
    } else if (ch === '\n') {
      pushRow();
      if (truncatedRows) break;
    } else {
      field += ch;
    }
  }

  if (!truncatedRows && (field !== '' || row.length > 0)) {
    pushRow();
  }

  // Drop trailing single empty row caused by a final newline.
  while (rows.length && rows.at(-1).length === 1 && rows.at(-1)[0] === '') {
    rows.pop();
  }

  return { rows, truncatedRows };
}

export function renderDelimitedTable(text, { ext = 'csv', truncated = false, maxRows = 2000 } = {}) {
  const delimiter = String(ext).toLowerCase() === 'tsv' ? '\t' : ',';
  const { rows, truncatedRows } = parseDelimited(text, delimiter, { maxRows });
  if (!rows.length) {
    return '<div class="csv-view"><div class="fv-note">表格为空</div></div>';
  }

  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const header = rows[0];
  const bodyRows = rows.slice(1);
  const metaNotes = [`共 ${bodyRows.length} 行 · ${colCount} 列`];
  if (truncated || truncatedRows) {
    metaNotes.push(truncatedRows ? `仅显示前 ${maxRows} 行` : '文件较大，内容已截断');
  }

  const headCells = ['<th class="csv-rn" scope="col">#</th>'];
  for (let c = 0; c < colCount; c++) {
    headCells.push(`<th scope="col">${escHtml(header[c] ?? '')}</th>`);
  }

  const bodyHtml = bodyRows.map((cells, rIdx) => {
    const tds = [`<td class="csv-rn">${rIdx + 1}</td>`];
    for (let c = 0; c < colCount; c++) {
      tds.push(`<td>${escHtml(cells[c] ?? '')}</td>`);
    }
    return `<tr>${tds.join('')}</tr>`;
  }).join('');

  return (
    `<div class="csv-view">` +
    `<div class="csv-meta">${escHtml(metaNotes.join(' · '))}</div>` +
    `<div class="csv-table-wrap"><table class="csv-table">` +
    `<thead><tr>${headCells.join('')}</tr></thead>` +
    `<tbody>${bodyHtml}</tbody>` +
    `</table></div>` +
    `</div>`
  );
}
