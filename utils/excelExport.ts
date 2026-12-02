import * as XLSX from 'xlsx';

export interface ExcelFormattedNumberCell {
    v: number;
    z?: string;
}

export type ExcelCellInput = string | number | boolean | null | undefined | ExcelFormattedNumberCell;

export interface ExcelSheetDefinition {
    name: string;
    title?: string;
    subtitle?: string;
    headers: string[];
    rows: ExcelCellInput[][];
    totalsRow?: ExcelCellInput[];
}

export interface ExportWorkbookOptions {
    fileName: string;
    sheets: ExcelSheetDefinition[];
}

const INVALID_SHEET_NAME_CHARS = /[\\/?*[\]:]/g;
const FORMULA_TRIGGER_REGEX = /^[=+\-@\t\r]/;

export function sanitizeSheetName(raw: string, fallback = 'البيانات'): string {
    const cleaned = String(raw || '')
        .replace(INVALID_SHEET_NAME_CHARS, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const base = cleaned || fallback;
    return base.slice(0, 31);
}

function makeUniqueSheetName(raw: string, usedNames: Set<string>, index: number): string {
    const base = sanitizeSheetName(raw, `ورقة_${index + 1}`);
    if (!usedNames.has(base)) {
        usedNames.add(base);
        return base;
    }
    let counter = 2;
    while (counter < 100) {
        const suffix = ` (${counter})`;
        const candidate = `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
        if (!usedNames.has(candidate)) {
            usedNames.add(candidate);
            return candidate;
        }
        counter += 1;
    }
    const fallback = `Sheet_${index + 1}`.slice(0, 31);
    usedNames.add(fallback);
    return fallback;
}

function isFormattedNumberCell(val: ExcelCellInput): val is ExcelFormattedNumberCell {
    return Boolean(
        val &&
            typeof val === 'object' &&
            'v' in val &&
            typeof (val as ExcelFormattedNumberCell).v === 'number'
    );
}

function toSafeText(raw: string): string {
    if (FORMULA_TRIGGER_REGEX.test(raw)) {
        return `'${raw}`;
    }
    return raw;
}

function toXlsxCell(val: ExcelCellInput): XLSX.CellObject {
    if (val === null || val === undefined || val === '') {
        return { t: 's', v: '' };
    }
    if (isFormattedNumberCell(val)) {
        const safeNum = Number.isFinite(val.v) ? val.v : 0;
        const cell: XLSX.CellObject = { t: 'n', v: safeNum };
        if (val.z) {
            cell.z = val.z;
        }
        return cell;
    }
    if (typeof val === 'number') {
        if (!Number.isFinite(val)) {
            return { t: 's', v: '' };
        }
        return { t: 'n', v: val };
    }
    if (typeof val === 'boolean') {
        return { t: 'b', v: val };
    }
    return { t: 's', v: toSafeText(String(val)) };
}

function cellDisplayLength(val: ExcelCellInput): number {
    if (val === null || val === undefined) return 0;
    if (isFormattedNumberCell(val)) {
        return val.v.toFixed(2).length + (val.z ? 2 : 0);
    }
    if (typeof val === 'number') {
        return Number.isFinite(val) ? String(val).length : 0;
    }
    return String(val).length;
}

function buildWorksheet(sheet: ExcelSheetDefinition): XLSX.WorkSheet {
    const aoa: XLSX.CellObject[][] = [];
    const merges: XLSX.Range[] = [];
    const colCount = Math.max(
        1,
        sheet.headers.length,
        ...sheet.rows.map(r => r.length),
        sheet.totalsRow ? sheet.totalsRow.length : 0
    );

    if (sheet.title) {
        const titleRow: XLSX.CellObject[] = [toXlsxCell(sheet.title)];
        for (let c = 1; c < colCount; c += 1) titleRow.push({ t: 's', v: '' });
        const rowIndex = aoa.length;
        aoa.push(titleRow);
        if (colCount > 1) {
            merges.push({ s: { r: rowIndex, c: 0 }, e: { r: rowIndex, c: colCount - 1 } });
        }
    }

    if (sheet.subtitle) {
        const subRow: XLSX.CellObject[] = [toXlsxCell(sheet.subtitle)];
        for (let c = 1; c < colCount; c += 1) subRow.push({ t: 's', v: '' });
        const rowIndex = aoa.length;
        aoa.push(subRow);
        if (colCount > 1) {
            merges.push({ s: { r: rowIndex, c: 0 }, e: { r: rowIndex, c: colCount - 1 } });
        }
    }

    if (sheet.title || sheet.subtitle) {
        aoa.push([]);
    }

    const colWidths = new Array<number>(colCount).fill(10);

    const headerCells = sheet.headers.map((h, colIdx) => {
        colWidths[colIdx] = Math.max(colWidths[colIdx], String(h).length + 4);
        return toXlsxCell(h);
    });
    aoa.push(headerCells);

    for (const row of sheet.rows) {
        const rowCells: XLSX.CellObject[] = [];
        for (let c = 0; c < colCount; c += 1) {
            const rawVal = row[c];
            colWidths[c] = Math.max(colWidths[c], Math.min(48, cellDisplayLength(rawVal) + 3));
            rowCells.push(toXlsxCell(rawVal));
        }
        aoa.push(rowCells);
    }

    if (sheet.totalsRow && sheet.totalsRow.length > 0) {
        const totalCells: XLSX.CellObject[] = [];
        for (let c = 0; c < colCount; c += 1) {
            const rawVal = sheet.totalsRow[c];
            colWidths[c] = Math.max(colWidths[c], Math.min(48, cellDisplayLength(rawVal) + 3));
            totalCells.push(toXlsxCell(rawVal));
        }
        aoa.push(totalCells);
    }

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = colWidths.map(w => ({ wch: Math.max(12, Math.min(50, w)) }));
    ws['!views'] = [{ rightToLeft: true }];
    if (merges.length > 0) {
        ws['!merges'] = merges;
    }
    return ws;
}

export function buildXlsxWorkbook(sheets: ExcelSheetDefinition[]): XLSX.WorkBook {
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };

    const usedNames = new Set<string>();
    sheets.forEach((sheet, idx) => {
        const safeName = makeUniqueSheetName(sheet.name, usedNames, idx);
        const ws = buildWorksheet(sheet);
        XLSX.utils.book_append_sheet(wb, ws, safeName);
    });

    return wb;
}

export function createXlsxArrayBuffer(sheets: ExcelSheetDefinition[]): ArrayBuffer {
    const wb = buildXlsxWorkbook(sheets);
    return XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
}

export function exportWorkbookToXlsx({ fileName, sheets }: ExportWorkbookOptions): void {
    const cleanFileBase = String(fileName || 'export')
        .replace(/\.xlsx$/i, '')
        .replace(/[\\/:*?"<>|]/g, '_');

    const wbArray = createXlsxArrayBuffer(sheets);
    const blob = new Blob([wbArray], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${cleanFileBase}.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

export function exportTableToXlsx(params: {
    fileName: string;
    sheetName: string;
    title?: string;
    subtitle?: string;
    headers: string[];
    rows: ExcelCellInput[][];
    totalsRow?: ExcelCellInput[];
}): void {
    exportWorkbookToXlsx({
        fileName: params.fileName,
        sheets: [
            {
                name: params.sheetName,
                title: params.title,
                subtitle: params.subtitle,
                headers: params.headers,
                rows: params.rows,
                totalsRow: params.totalsRow,
            },
        ],
    });
}
