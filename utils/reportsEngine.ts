import type { ReportFilterPreset } from '../types.ts';
import type { ReportDefinition } from './reportsCatalog.ts';
import type { GeneratedReportResult, ReportCell, ReportDataContext, ReportRow } from './reportTypes.ts';
import { generateFinancialReport } from './reportsFinancial.ts';
import { generateOperationsReport } from './reportsOperations.ts';
import { exportWorkbookToXlsx, type ExcelCellInput } from './excelExport.ts';

export type SortDirection = 'asc' | 'desc';

export function generateReport(
    reportId: string,
    ctx: ReportDataContext,
    filters: ReportFilterPreset,
    canViewCosts: boolean,
    sort?: { key: string; dir: SortDirection } | null
): GeneratedReportResult {
    const fin = generateFinancialReport(reportId, ctx, filters, canViewCosts);
    const result =
        fin ??
        generateOperationsReport(reportId, ctx, filters, canViewCosts) ?? {
            reportId,
            generatedAtIso: new Date().toISOString(),
            columns: [],
            rows: [],
            kpis: [],
            emptyReason: 'هذا التقرير غير مسجل في محرك التقارير.',
        };

    if (sort && sort.key && result.rows.length > 1) {
        const sortedRows = [...result.rows].sort((a, b) => compareRows(a, b, sort.key, sort.dir));
        return { ...result, rows: sortedRows };
    }

    return result;
}

function compareRows(a: ReportRow, b: ReportRow, key: string, dir: SortDirection): number {
    const va = a.cells[key]?.sortValue ?? '';
    const vb = b.cells[key]?.sortValue ?? '';
    const factor = dir === 'asc' ? 1 : -1;

    if (typeof va === 'number' && typeof vb === 'number') {
        return (va - vb) * factor;
    }
    return String(va).localeCompare(String(vb), 'ar', { numeric: true }) * factor;
}

function reportCellToExcelValue(cell: ReportCell | undefined): ExcelCellInput {
    if (!cell) return '';
    if (typeof cell.sortValue === 'number' && Number.isFinite(cell.sortValue)) {
        if (cell.csvValue.trim().endsWith('%')) {
            return { v: cell.sortValue / 100, z: '0.0%' };
        }
        return cell.sortValue;
    }
    return cell.csvValue ?? '';
}

export function exportReportToCsv(def: ReportDefinition, result: GeneratedReportResult): void {
    const escape = (raw: string) => {
        const s = String(raw ?? '').replace(/"/g, '""');
        return `"${s}"`;
    };

    const headers = result.columns.map(c => escape(c.label)).join(',');
    const lines = result.rows.map(row =>
        result.columns.map(c => escape(row.cells[c.key]?.csvValue ?? '')).join(',')
    );
    if (result.totalsRow) {
        lines.push(result.columns.map(c => escape(result.totalsRow?.[c.key]?.csvValue ?? '')).join(','));
    }

    const csv = '\uFEFF' + [headers, ...lines].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${def.id}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

export function exportReportToXlsx(
    def: ReportDefinition,
    result: GeneratedReportResult,
    criteriaSummary?: string
): void {
    const headers = result.columns.map(c => c.label);
    const rows: ExcelCellInput[][] = result.rows.map(row =>
        result.columns.map(c => reportCellToExcelValue(row.cells[c.key]))
    );
    const totalsRow = result.totalsRow
        ? result.columns.map(c => reportCellToExcelValue(result.totalsRow?.[c.key]))
        : undefined;

    const sheets = [
        {
            name: def.title,
            title: def.title,
            subtitle: criteriaSummary ? `${def.dataSource} · ${criteriaSummary}` : def.dataSource,
            headers,
            rows,
            totalsRow,
        },
    ];

    if (result.kpis.length > 0) {
        sheets.push({
            name: 'ملخص المؤشرات',
            title: `ملخص مؤشرات: ${def.title}`,
            subtitle: `تاريخ الإنشاء: ${result.generatedAtIso.slice(0, 16).replace('T', ' ')}`,
            headers: ['المؤشر', 'القيمة', 'تفاصيل إضافية'],
            rows: result.kpis.map(k => [k.label, k.value, k.subtext || '']),
            totalsRow: undefined,
        });
    }

    exportWorkbookToXlsx({
        fileName: `${def.id}_${new Date().toISOString().slice(0, 10)}`,
        sheets,
    });
}
