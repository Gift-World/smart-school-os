/**
 * Reads the first sheet of an Excel .xlsx file into tab-separated text, in the browser,
 * with no library: an .xlsx is a zip of XML files. Date cells become YYYY-MM-DD.
 * Old binary .xls files are not supported (the caller asks for .xlsx or CSV instead).
 */
export async function xlsxToTsv(file: Blob): Promise<string> {
  const files = await unzip(new Uint8Array(await file.arrayBuffer()));
  const xml = (name: string) => (files.has(name) ? new DOMParser().parseFromString(files.get(name)!, 'application/xml') : null);

  const shared = [...(xml('xl/sharedStrings.xml')?.getElementsByTagName('si') ?? [])].map((si) =>
    [...si.getElementsByTagName('t')].map((t) => t.textContent ?? '').join(''),
  );

  // Which cell styles are dates (built-in date formats, or custom formats with d/m/y).
  const styles = xml('xl/styles.xml');
  const customDate = new Set<number>();
  for (const f of styles?.getElementsByTagName('numFmt') ?? []) {
    const code = (f.getAttribute('formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, '');
    if (/[dmy]/i.test(code) && !/0\.0/.test(code)) customDate.add(Number(f.getAttribute('numFmtId')));
  }
  const xfs = styles?.getElementsByTagName('cellXfs')[0]?.getElementsByTagName('xf') ?? [];
  const dateStyle = [...xfs].map((xf) => {
    const id = Number(xf.getAttribute('numFmtId') ?? 0);
    return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || customDate.has(id);
  });

  const sheetName = firstSheet(files, xml);
  const sheet = sheetName ? xml(sheetName) : null;
  if (!sheet) throw new Error('No sheet found in this Excel file.');

  const rows: string[][] = [];
  for (const row of sheet.getElementsByTagName('row')) {
    const out: string[] = [];
    for (const c of row.getElementsByTagName('c')) {
      const col = colIndex(c.getAttribute('r') ?? '') ?? out.length;
      const type = c.getAttribute('t');
      const v = c.getElementsByTagName('v')[0]?.textContent ?? '';
      let text: string;
      if (type === 's') text = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') text = [...c.getElementsByTagName('t')].map((t) => t.textContent ?? '').join('');
      else if (type === 'b') text = v === '1' ? 'TRUE' : 'FALSE';
      else if (!type || type === 'n') text = v !== '' && dateStyle[Number(c.getAttribute('s') ?? 0)] ? serialToDate(Number(v)) : v;
      else text = v;
      while (out.length < col) out.push('');
      out[col] = text.replace(/[\t\r\n]+/g, ' ').trim();
    }
    rows.push(out);
  }
  return rows.map((r) => r.join('\t')).join('\n');
}

function firstSheet(files: Map<string, string>, xml: (n: string) => Document | null): string | null {
  const wb = xml('xl/workbook.xml');
  const rels = xml('xl/_rels/workbook.xml.rels');
  const first = wb?.getElementsByTagName('sheet')[0];
  const rid = first?.getAttribute('r:id') ?? first?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
  if (rid && rels) {
    for (const r of rels.getElementsByTagName('Relationship')) {
      if (r.getAttribute('Id') !== rid) continue;
      const target = (r.getAttribute('Target') ?? '').replace(/^\//, '');
      const path = target.startsWith('xl/') ? target : `xl/${target}`;
      if (files.has(path)) return path;
    }
  }
  return [...files.keys()].filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort()[0] ?? null;
}

function colIndex(ref: string): number | null {
  const m = /^([A-Z]+)/.exec(ref);
  if (!m) return null;
  return [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
}

/** Excel serial day (1900 system) to YYYY-MM-DD. */
function serialToDate(n: number): string {
  const d = new Date(Math.round((n - 25569) * 86400000));
  return d.toISOString().slice(0, 10);
}

async function unzip(buf: Uint8Array): Promise<Map<string, string>> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This is not an .xlsx file.');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = new Map<string, string>();
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!/^xl\/(sharedStrings|styles|workbook)\.xml$|^xl\/_rels\/workbook\.xml\.rels$|^xl\/worksheets\/[^/]+\.xml$/.test(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = buf.subarray(start, start + size);
    if (method === 0) out.set(name, dec.decode(raw));
    else if (method === 8) out.set(name, await new Response(new Blob([raw.slice()]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
  }
  return out;
}
