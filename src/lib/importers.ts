import ExcelJS from 'exceljs';
import type { TollTagOperator } from '../types';

export interface ParsedSpreadsheet {
  headers: string[];
  rows: Record<string, string>[];
}

export function normalizeHeaderKey(header: string): string {
  return header
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export function parseBrazilianMoney(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Number(raw.toFixed(2)) : 0;
  }
  if (typeof raw !== 'string') return 0;
  let cleaned = raw.replace(/R\$/gi, '').replace(/\s+/g, '').trim();
  if (!cleaned) return 0;
  // Detect Brazilian format "1.234,56" vs standard "1234.56"
  if (cleaned.includes(',')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

export function normalizeBrazilianDate(raw: unknown, fallbackIso: string): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw ?? '').trim();
  if (!s) return fallbackIso;

  // YYYY-MM-DD (optionally with time)
  const isoMatch = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const brMatch = s.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (brMatch) {
    const day = brMatch[1].padStart(2, '0');
    const month = brMatch[2].padStart(2, '0');
    const year = brMatch[3].length === 2 ? `20${brMatch[3]}` : brMatch[3];
    return `${year}-${month}-${day}`;
  }

  return fallbackIso;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseCsvText(text: string): ParsedSpreadsheet {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = clean
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return { headers: [], rows: [] };

  // Auto-detect delimiter (semicolon is standard in Brazilian CSVs)
  const firstLine = lines[0];
  const semiCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const delimiter = tabCount > semiCount && tabCount > commaCount ? '\t' : semiCount >= commaCount ? ';' : ',';

  const rawHeaders = splitCsvLine(lines[0], delimiter);
  const headers = rawHeaders.map((h) => normalizeHeaderKey(h));
  const rows: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delimiter);
    if (cols.every((c) => !c)) continue;
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) {
        row[h] = (cols[idx] ?? '').trim();
      }
    });
    rows.push(row);
  }

  return { headers, rows };
}

export async function parseSpreadsheetFile(file: File): Promise<ParsedSpreadsheet> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.xlsx')) {
    const buffer = await file.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    if (!ws) return { headers: [], rows: [] };

    const headers: string[] = [];
    const rows: Record<string, string>[] = [];

    ws.eachRow((row, rowNumber) => {
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      if (rowNumber === 1) {
        for (const cell of vals) {
          headers.push(normalizeHeaderKey(String(cell ?? '')));
        }
        return;
      }
      const record: Record<string, string> = {};
      let hasContent = false;
      headers.forEach((h, idx) => {
        if (!h) return;
        const cellVal = vals[idx];
        let str = '';
        if (cellVal instanceof Date) {
          str = cellVal.toISOString().slice(0, 10);
        } else if (cellVal && typeof cellVal === 'object' && 'text' in cellVal) {
          str = String((cellVal as { text?: unknown }).text ?? '');
        } else if (cellVal !== null && cellVal !== undefined) {
          str = String(cellVal);
        }
        str = str.trim();
        if (str) hasContent = true;
        record[h] = str;
      });
      if (hasContent) rows.push(record);
    });

    return { headers, rows };
  }

  const text = await file.text();
  return parseCsvText(text);
}

export function pickRowField(row: Record<string, string>, aliases: string[]): string {
  for (const alias of aliases) {
    const norm = normalizeHeaderKey(alias);
    if (row[norm]) return row[norm];
  }
  return '';
}

export interface LocalTollExtractItem {
  amount: number;
  tollDate: string;
  highway: string;
  plaza: string;
  tagOperator: TollTagOperator;
  vehiclePlate: string;
  receiptRef: string;
}

export function extractLocalTollCsvRows(
  rows: Record<string, string>[],
  fallbackDate: string
): LocalTollExtractItem[] {
  const items: LocalTollExtractItem[] = [];
  for (const row of rows) {
    const amountStr = pickRowField(row, [
      'valor',
      'amount',
      'vl_pedagio',
      'valor_pedagio',
      'tarifa',
      'debito',
      'valor_rs',
    ]);
    const amount = parseBrazilianMoney(amountStr);
    if (amount <= 0) continue;

    const dateRaw = pickRowField(row, [
      'data',
      'date',
      'data_passagem',
      'data_transacao',
      'dt_passagem',
      'data_pedagio',
    ]);
    const highway = pickRowField(row, ['rodovia', 'concessionaria', 'highway', 'via']);
    const plaza = pickRowField(row, ['praca', 'praca_pedagio', 'plaza', 'local', 'estabelecimento', 'cabine']);
    const plate = pickRowField(row, ['placa', 'veiculo', 'plate', 'placa_veiculo'])
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const opRaw = pickRowField(row, ['operadora', 'tag', 'tag_operator', 'meio', 'fornecedor']).toLowerCase();
    const receiptRef = pickRowField(row, ['comprovante', 'nsu', 'codigo', 'documento', 'id_transacao', 'cupom', 'recibo']);

    let tagOperator: TollTagOperator = 'Sem Parar';
    if (opRaw.includes('conect')) tagOperator = 'ConectCar';
    else if (opRaw.includes('veloe')) tagOperator = 'Veloe';
    else if (opRaw.includes('pagbem') || opRaw.includes('outr')) tagOperator = 'Outras';
    else if (opRaw.includes('nenhum') || opRaw.includes('dinheiro')) tagOperator = 'Nenhum';

    items.push({
      amount,
      tollDate: normalizeBrazilianDate(dateRaw, fallbackDate),
      highway,
      plaza,
      tagOperator,
      vehiclePlate: plate,
      receiptRef,
    });
  }
  return items;
}

export function downloadCsvTemplate(filename: string, headers: string[], sampleRows: string[][]): void {
  const escape = (cell: string) => `"${cell.replace(/"/g, '""')}"`;
  const lines = [
    headers.map(escape).join(';'),
    ...sampleRows.map((row) => row.map(escape).join(';')),
  ];
  const bom = '\uFEFF';
  const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
