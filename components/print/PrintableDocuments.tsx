import React from 'react';
import type {
    AppSettings,
    Item,
    PrintMarginsPreset,
    PrintOrientation,
    PrintPaperSize,
    PrintTemplateId,
    PurchaseInvoice,
    SalesInvoice,
    Voucher,
} from '../../types.ts';
import {
    amountToArabicWords,
    formatArabicAmount,
    formatArabicNumber,
    toArabicDigits,
} from '../../utils/arabicNumbers.ts';
import { encodeCode128B } from '../../utils/barcodeSvg.ts';
import {
    getEffectiveMarginMm,
    getEffectivePageDimensionsMm,
    getCheckSettledSafe,
} from './printDocumentHelpers.ts';

// --- Shared Barcode Vector Renderer ---
export const Code128BarcodeSvg: React.FC<{
    code: string;
    heightPx?: number;
    showText?: boolean;
    labelText?: string;
    className?: string;
}> = ({ code, heightPx = 56, showText = true, labelText, className = '' }) => {
    const encoded = React.useMemo(() => encodeCode128B(code), [code]);
    const displayHuman = labelText ?? toArabicDigits(code || encoded.encodedText);

    return (
        <div className={`inline-flex flex-col items-center justify-center bg-white ${className}`}>
            <svg
                viewBox={`0 0 ${encoded.totalUnitsWidth} ${heightPx}`}
                preserveAspectRatio="none"
                className="w-full h-auto block"
                style={{ height: `${heightPx}px`, maxWidth: '100%' }}
                role="img"
                aria-label={`باركود ${encoded.encodedText}`}
            >
                <rect x={0} y={0} width={encoded.totalUnitsWidth} height={heightPx} fill="#ffffff" />
                {encoded.bars.map((bar, idx) => (
                    <rect
                        key={idx}
                        x={bar.x}
                        y={0}
                        width={bar.width}
                        height={heightPx}
                        fill="#000000"
                    />
                ))}
            </svg>
            {showText && (
                <div
                    className="mt-1 font-mono font-bold text-gray-900 tracking-widest text-xs tabular-nums"
                    dir="ltr"
                >
                    {displayHuman}
                </div>
            )}
        </div>
    );
};

// --- Unified Payload Union ---
export interface InvoicePrintPayload {
    kind: 'invoice';
    docKey: string;
    title: string;
    invoiceKind: 'sales' | 'purchase';
    invoice: SalesInvoice | PurchaseInvoice;
    items: Item[];
    party?: {
        name: string;
        contact?: string;
        taxNumber?: string;
        address?: string;
    };
    warehouseName: string;
    warehouseLocation?: string;
    settings?: AppSettings;
}

export interface VoucherPrintPayload {
    kind: 'voucher';
    docKey: string;
    title: string;
    voucher: Voucher;
    partyDisplay: string;
    fromAccountLabel?: string;
    toAccountLabel?: string;
    currencySymbol: string;
    companyName: string;
    taxNumber?: string;
    companyPhone?: string;
    companyAddress?: string;
}

export interface TablePrintColumn {
    key: string;
    label: string;
    align?: 'right' | 'center' | 'left';
    mono?: boolean;
}

export interface TablePrintRow {
    id: string;
    cells: Record<
        string,
        {
            display: string;
            bold?: boolean;
            tone?: 'default' | 'emerald' | 'amber' | 'rose' | 'indigo';
        }
    >;
}

export interface TablePrintPayload {
    kind: 'table';
    domain: 'statement' | 'report' | 'stocktaking' | 'stock_tx';
    docKey: string;
    title: string;
    subtitle?: string;
    docRef?: string;
    docDate?: string;
    currencySymbol: string;
    companyName: string;
    taxNumber?: string;
    companyPhone?: string;
    companyAddress?: string;
    metaPairs?: Array<{ label: string; value: string }>;
    kpis?: Array<{
        label: string;
        value: string;
        tone?: 'default' | 'emerald' | 'amber' | 'rose' | 'indigo';
    }>;
    notices?: string[];
    columns: TablePrintColumn[];
    rows: TablePrintRow[];
    totalsRow?: Record<string, { display: string }>;
    notes?: string;
    signatures?: string[];
    emptyMessage?: string;
}

export interface BarcodePrintPayload {
    kind: 'barcode';
    docKey: string;
    title: string;
    item: Item;
    currencySymbol: string;
    companyName: string;
    showPrice: boolean;
    showCategory: boolean;
    showCompany: boolean;
    labelCount: number;
}

export type PrintablePayload =
    | InvoicePrintPayload
    | VoucherPrintPayload
    | TablePrintPayload
    | BarcodePrintPayload;

interface RenderPagesProps {
    payload: PrintablePayload;
    templateId: PrintTemplateId;
    paperSize: PrintPaperSize;
    orientation: PrintOrientation;
    margins: PrintMarginsPreset;
    isReprint?: boolean;
    showCompanyBanner?: boolean;
    showReprintBadge?: boolean;
}

const PageSheet: React.FC<{
    paperSize: PrintPaperSize;
    orientation: PrintOrientation;
    margins: PrintMarginsPreset;
    pageNumber: number;
    totalPages: number;
    compactHeaderCompany?: string;
    children: React.ReactNode;
}> = ({ paperSize, orientation, margins, pageNumber, totalPages, children }) => {
    const { widthMm, heightMm } = getEffectivePageDimensionsMm(paperSize, orientation);
    const marginMm = getEffectiveMarginMm(paperSize, margins);
    const isThermal = paperSize === '80mm';

    return (
        <div
            data-print-page="true"
            dir="rtl"
            className="erp-print-page bg-white text-gray-900 border border-gray-300 shadow-lg flex flex-col justify-between"
            style={{
                width: `${widthMm}mm`,
                minHeight: isThermal ? 'auto' : `${Math.max(50, heightMm - 0.6)}mm`,
                padding: `${marginMm}mm`,
                boxSizing: 'border-box',
                fontFamily: 'system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif',
            }}
        >
            <div className="flex-1 flex flex-col">{children}</div>

            {!isThermal && (
                <div className="mt-4 pt-2 border-t border-gray-200 flex items-center justify-between text-[10px] text-gray-500 tabular-nums">
                    <span>تمت الطباعة بواسطة نظام إدارة المخازن والمحاسبة</span>
                    <span>
                        الصفحة {formatArabicNumber(pageNumber)} من {formatArabicNumber(totalPages)}
                    </span>
                </div>
            )}
        </div>
    );
};

// --- Invoice Multi-Template Renderer ---
const InvoicePages: React.FC<RenderPagesProps & { payload: InvoicePrintPayload }> = ({
    payload,
    templateId,
    paperSize,
    orientation,
    margins,
    isReprint,
    showCompanyBanner = true,
    showReprintBadge = true,
}) => {
    const { invoiceKind, invoice, items, party, warehouseName, warehouseLocation, settings } = payload;
    const isSales = invoiceKind === 'sales';
    const currencySymbol = settings?.currencySymbol || 'ج.م';
    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

    // Immutable financial calculations matching InvoicePreviewModal 1-to-1
    const hasLineDiscounts = invoice.items.some(
        l => (Number(l.discountPercent) || 0) > 0 || (Number(l.discountAmount) || 0) > 0
    );
    const grossBeforeLineDiscounts = round2(invoice.items.reduce((s, l) => s + l.quantity * l.unitPrice, 0));
    const totalLineDiscounts = round2(
        invoice.items.reduce((s, l) => {
            const g = round2(l.quantity * l.unitPrice);
            const pct = Math.min(100, Math.max(0, Number(l.discountPercent) || 0));
            const disc = l.discountAmount !== undefined ? Number(l.discountAmount) : round2(g * (pct / 100));
            return s + disc;
        }, 0)
    );
    const computedSubtotal = invoice.subtotal ?? round2(grossBeforeLineDiscounts - totalLineDiscounts);
    const discount = invoice.discount ?? 0;
    const discountLabel =
        invoice.discountType === 'percent' && (invoice.discountValue ?? 0) > 0
            ? `خصم على إجمالي الفاتورة (${formatArabicNumber(
                  invoice.discountValue ?? 0,
                  (invoice.discountValue ?? 0) % 1 === 0 ? 0 : 1
              )}%)`
            : 'خصم على إجمالي الفاتورة';
    const taxRate = invoice.taxRate ?? 0;
    const taxAmount = invoice.taxAmount ?? 0;
    const extraExpensesList = (invoice.extraExpenses ?? []).filter(e => Number(e.amount) > 0);
    const expensesTotal = invoice.expensesTotal ?? round2(extraExpensesList.reduce((s, e) => s + Number(e.amount), 0));
    const total = invoice.total;
    const status = invoice.status ?? 'مدفوعة';
    const paidAmount = invoice.paidAmount ?? (status === 'مدفوعة' ? total : 0);
    const remaining = Math.max(0, round2(total - paidAmount));

    const itemMap = new Map<string, Item>(items.map((i): [string, Item] => [i.id, i]));
    const isThermal = paperSize === '80mm' || templateId === 'inv_thermal_80';

    // Thermal 80mm receipt template
    if (isThermal) {
        return (
            <PageSheet
                paperSize="80mm"
                orientation="portrait"
                margins={margins}
                pageNumber={1}
                totalPages={1}
            >
                <div className="text-center border-b border-dashed border-gray-400 pb-3 space-y-1">
                    {showCompanyBanner && (
                        <>
                            <h2 className="text-sm font-bold text-gray-900">
                                {settings?.companyName || 'نظام إدارة المخازن والمحاسبة'}
                            </h2>
                            {settings?.taxNumber && (
                                <p className="text-[10px] text-gray-600 font-mono">
                                    ر.ض: {toArabicDigits(settings.taxNumber)}
                                </p>
                            )}
                            {settings?.companyPhone && (
                                <p className="text-[10px] text-gray-600 font-mono">
                                    هاتف: {toArabicDigits(settings.companyPhone)}
                                </p>
                            )}
                        </>
                    )}
                    <div className="pt-1 text-xs font-bold text-gray-900">
                        {isSales
                            ? taxAmount > 0 || taxRate > 0
                                ? 'فاتورة مبيعات ضريبية'
                                : 'إيصال مبيعات'
                            : 'فاتورة مشتريات'}
                        {isReprint && showReprintBadge && (
                            <span className="mr-1.5 text-[10px] border border-gray-400 px-1 rounded">
                                نسخة معاد طباعتها
                            </span>
                        )}
                    </div>
                </div>

                <div className="py-2 border-b border-dashed border-gray-400 text-[10px] space-y-0.5">
                    <div className="flex justify-between">
                        <span className="text-gray-600">رقم المستند:</span>
                        <span className="font-mono font-bold tabular-nums">{toArabicDigits(invoice.id)}</span>
                    </div>
                    <div className="flex justify-between">
                        <span className="text-gray-600">التاريخ:</span>
                        <span className="font-mono tabular-nums">{toArabicDigits(invoice.date)}</span>
                    </div>
                    <div className="flex justify-between">
                        <span className="text-gray-600">{isSales ? 'العميل:' : 'المورد:'}</span>
                        <span className="font-semibold">{party?.name || (isSales ? 'عميل نقدي' : 'مورد عام')}</span>
                    </div>
                    <div className="flex justify-between">
                        <span className="text-gray-600">الدفع:</span>
                        <span>{invoice.paymentMethod || 'نقدي'} ({status})</span>
                    </div>
                </div>

                <table className="w-full text-[10px] my-2 border-collapse">
                    <thead>
                        <tr className="border-b border-gray-400 text-gray-700">
                            <th className="py-1 text-right">الصنف</th>
                            <th className="py-1 text-center">ك</th>
                            <th className="py-1 text-left">السعر</th>
                            <th className="py-1 text-left">الإجمالي</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                        {invoice.items.map((line, idx) => {
                            const itemObj = itemMap.get(line.itemId);
                            const lineGross = round2(line.quantity * line.unitPrice);
                            const linePct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
                            const lineDiscAmt =
                                line.discountAmount !== undefined
                                    ? Number(line.discountAmount)
                                    : round2(lineGross * (linePct / 100));
                            const lineNet = round2(lineGross - lineDiscAmt);
                            return (
                                <tr key={idx}>
                                    <td className="py-1 pr-0.5 font-medium break-words">
                                        {itemObj?.name || 'صنف'}
                                        {lineDiscAmt > 0 && (
                                            <div className="text-[9px] text-gray-600">
                                                خصم: -{formatArabicAmount(lineDiscAmt)}
                                            </div>
                                        )}
                                    </td>
                                    <td className="py-1 text-center tabular-nums">
                                        {formatArabicNumber(line.quantity)}
                                        {line.unitName && (
                                            <span className="block text-[9px] text-gray-600">{line.unitName}</span>
                                        )}
                                    </td>
                                    <td className="py-1 text-left tabular-nums">{formatArabicAmount(line.unitPrice)}</td>
                                    <td className="py-1 text-left tabular-nums font-semibold">
                                        {formatArabicAmount(lineNet)}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>

                <div className="border-t border-dashed border-gray-400 pt-2 text-[11px] space-y-1">
                    <div className="flex justify-between">
                        <span>المجموع الفرعي:</span>
                        <span className="tabular-nums">{formatArabicAmount(computedSubtotal)} {currencySymbol}</span>
                    </div>
                    {discount > 0 && (
                        <div className="flex justify-between">
                            <span>خصم الفاتورة:</span>
                            <span className="tabular-nums">- {formatArabicAmount(discount)} {currencySymbol}</span>
                        </div>
                    )}
                    {taxAmount > 0 && (
                        <div className="flex justify-between">
                            <span>الضريبة ({formatArabicNumber(taxRate)}%):</span>
                            <span className="tabular-nums">{formatArabicAmount(taxAmount)} {currencySymbol}</span>
                        </div>
                    )}
                    {expensesTotal > 0 && (
                        <div className="flex justify-between">
                            <span>مصاريف إضافية:</span>
                            <span className="tabular-nums">+ {formatArabicAmount(expensesTotal)} {currencySymbol}</span>
                        </div>
                    )}
                    <div className="flex justify-between font-bold text-sm border-t border-gray-900 pt-1.5">
                        <span>الإجمالي النهائي:</span>
                        <span className="tabular-nums">{formatArabicAmount(total)} {currencySymbol}</span>
                    </div>
                    <div className="flex justify-between text-[10px]">
                        <span>المدفوع:</span>
                        <span className="tabular-nums">{formatArabicAmount(paidAmount)} {currencySymbol}</span>
                    </div>
                    {remaining > 0 && (
                        <div className="flex justify-between text-[10px] font-bold">
                            <span>المتبقي:</span>
                            <span className="tabular-nums">{formatArabicAmount(remaining)} {currencySymbol}</span>
                        </div>
                    )}
                </div>

                <div className="mt-3 pt-2 border-t border-dashed border-gray-400 text-center space-y-2">
                    <div className="max-w-[46mm] mx-auto">
                        <Code128BarcodeSvg code={invoice.id} heightPx={32} showText={false} />
                    </div>
                    <p className="text-[9px] text-gray-600 leading-relaxed">
                        {invoice.notes || settings?.invoiceFooterNote || 'شكراً لتعاملكم معنا.'}
                    </p>
                </div>
            </PageSheet>
        );
    }

    // Standard multi-page pagination for A4/A5/Letter
    const rowsPerPage =
        templateId === 'inv_compact_a5' || paperSize === 'A5'
            ? 9
            : orientation === 'landscape'
            ? 10
            : templateId === 'inv_detailed_a4'
            ? 14
            : 16;

    const lineChunks: Array<typeof invoice.items> = [];
    for (let i = 0; i < invoice.items.length; i += rowsPerPage) {
        lineChunks.push(invoice.items.slice(i, i + rowsPerPage));
    }
    if (lineChunks.length === 0) lineChunks.push([]);

    const showSku = templateId !== 'inv_compact_a5';
    const isDetailed = templateId === 'inv_detailed_a4';

    return (
        <>
            {lineChunks.map((chunk, chunkIdx) => {
                const startIdx = chunkIdx * rowsPerPage;
                const isLastPage = chunkIdx === lineChunks.length - 1;
                return (
                    <PageSheet
                        key={chunkIdx}
                        paperSize={paperSize}
                        orientation={orientation}
                        margins={margins}
                        pageNumber={chunkIdx + 1}
                        totalPages={lineChunks.length}
                    >
                        <div className="space-y-4">
                            {/* Document Header */}
                            <div className="flex justify-between items-start border-b-2 border-gray-300 pb-4">
                                <div>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <h2 className="text-xl font-bold text-gray-900">
                                            {isSales
                                                ? taxAmount > 0 || taxRate > 0
                                                    ? 'فاتورة مبيعات ضريبية'
                                                    : 'فاتورة مبيعات'
                                                : 'فاتورة مشتريات'}
                                        </h2>
                                        {isReprint && showReprintBadge && (
                                            <span className="px-2 py-0.5 rounded border border-gray-400 text-[10px] font-bold text-gray-700 bg-gray-100">
                                                إعادة طباعة
                                            </span>
                                        )}
                                    </div>
                                    {showCompanyBanner && (
                                        <>
                                            <p className="text-sm font-semibold text-gray-800 mt-1">
                                                {settings?.companyName || 'نظام إدارة المخازن والمحاسبة'}
                                            </p>
                                            {(settings?.taxNumber || settings?.companyPhone || settings?.companyAddress) && (
                                                <p className="text-[11px] text-gray-600 mt-0.5 tabular-nums">
                                                    {[
                                                        settings?.taxNumber ? `الرقم الضريبي: ${toArabicDigits(settings.taxNumber)}` : '',
                                                        settings?.companyPhone ? `هاتف: ${toArabicDigits(settings.companyPhone)}` : '',
                                                        settings?.companyAddress || '',
                                                    ]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </p>
                                            )}
                                        </>
                                    )}
                                </div>

                                <div className="text-left space-y-1">
                                    <p className="text-[11px] text-gray-500">رقم الفاتورة</p>
                                    <p className="text-base font-bold font-mono tabular-nums text-gray-900">
                                        {toArabicDigits(invoice.id)}
                                    </p>
                                    <p className="text-[11px] text-gray-500">التاريخ</p>
                                    <p className="text-xs font-mono tabular-nums text-gray-800">
                                        {toArabicDigits(invoice.date)}
                                    </p>
                                </div>
                            </div>

                            {/* Party & Meta grid shown on page 1 */}
                            {chunkIdx === 0 && (
                                <div className="grid grid-cols-3 gap-4 text-xs border-b border-gray-200 pb-3.5 bg-gray-50/70 p-3 rounded-lg">
                                    <div>
                                        <p className="text-[11px] text-gray-500 mb-0.5">
                                            {isSales ? 'بيانات العميل' : 'بيانات المورد'}
                                        </p>
                                        <p className="font-bold text-gray-900">
                                            {party?.name || (isSales ? 'عميل نقدي' : 'مورد عام')}
                                        </p>
                                        {party?.contact && (
                                            <p className="text-[11px] text-gray-600 mt-0.5 tabular-nums">
                                                {toArabicDigits(party.contact)}
                                            </p>
                                        )}
                                        {party?.taxNumber && (
                                            <p className="text-[11px] text-gray-600 font-mono tabular-nums">
                                                ر.ض: {toArabicDigits(party.taxNumber)}
                                            </p>
                                        )}
                                        {party?.address && (
                                            <p className="text-[11px] text-gray-500 mt-0.5">{party.address}</p>
                                        )}
                                    </div>
                                    <div>
                                        <p className="text-[11px] text-gray-500 mb-0.5">المستودع</p>
                                        <p className="font-semibold text-gray-900">{warehouseName}</p>
                                        {warehouseLocation && (
                                            <p className="text-[11px] text-gray-600 mt-0.5">{warehouseLocation}</p>
                                        )}
                                    </div>
                                    <div>
                                        <p className="text-[11px] text-gray-500 mb-0.5">طريقة الدفع والحالة</p>
                                        <p className="font-semibold text-gray-900">{invoice.paymentMethod || 'نقدي'}</p>
                                        <p className="text-[11px] text-gray-600 mt-0.5">الحالة: {status}</p>
                                    </div>
                                </div>
                            )}

                            {/* Line Items Table */}
                            <table className="erp-print-table w-full text-right text-xs border-collapse border border-gray-300">
                                <thead className="bg-gray-100 text-gray-700 border-b-2 border-gray-300">
                                    <tr>
                                        <th className="py-2 px-2 border-l border-gray-200 text-center w-8">#</th>
                                        <th className="py-2 px-2 border-l border-gray-200">الصنف</th>
                                        {showSku && <th className="py-2 px-2 border-l border-gray-200">SKU</th>}
                                        <th className="py-2 px-2 border-l border-gray-200 text-center">الكمية</th>
                                        <th className="py-2 px-2 border-l border-gray-200 text-left">سعر الوحدة</th>
                                        {(hasLineDiscounts || isDetailed) && (
                                            <th className="py-2 px-2 border-l border-gray-200 text-center">الخصم</th>
                                        )}
                                        <th className="py-2 px-2 text-left">صافي البند</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-200">
                                    {chunk.map((line, idx) => {
                                        const itemObj = itemMap.get(line.itemId);
                                        const lineGross = round2(line.quantity * line.unitPrice);
                                        const linePct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
                                        const lineDiscAmt =
                                            line.discountAmount !== undefined
                                                ? Number(line.discountAmount)
                                                : round2(lineGross * (linePct / 100));
                                        const lineNet = round2(lineGross - lineDiscAmt);
                                        return (
                                            <tr key={startIdx + idx}>
                                                <td className="py-2 px-2 border-l border-gray-200 text-center tabular-nums text-gray-600">
                                                    {formatArabicNumber(startIdx + idx + 1)}
                                                </td>
                                                <td className="py-2 px-2 border-l border-gray-200 font-semibold text-gray-900 break-words">
                                                    {itemObj?.name || 'صنف غير معروف'}
                                                    {isDetailed && itemObj?.category && (
                                                        <span className="block text-[10px] font-normal text-gray-500">
                                                            التصنيف: {itemObj.category}
                                                        </span>
                                                    )}
                                                </td>
                                                {showSku && (
                                                    <td className="py-2 px-2 border-l border-gray-200 font-mono text-[11px] text-gray-600 tabular-nums">
                                                        {itemObj?.sku ? toArabicDigits(itemObj.sku) : '—'}
                                                    </td>
                                                )}
                                                <td className="py-2 px-2 border-l border-gray-200 text-center tabular-nums font-medium">
                                                    {formatArabicNumber(line.quantity)}
                                                    {line.unitName && line.unitFactor && line.unitFactor !== 1 && (
                                                        <span className="block text-[10px] font-normal text-gray-500">
                                                            {line.unitName}
                                                        </span>
                                                    )}
                                                </td>
                                                <td className="py-2 px-2 border-l border-gray-200 text-left tabular-nums">
                                                    {formatArabicAmount(line.unitPrice)} {currencySymbol}
                                                </td>
                                                {(hasLineDiscounts || isDetailed) && (
                                                    <td className="py-2 px-2 border-l border-gray-200 text-center tabular-nums text-[11px]">
                                                        {linePct > 0 || lineDiscAmt > 0 ? (
                                                            <span>
                                                                {formatArabicNumber(linePct, linePct % 1 === 0 ? 0 : 1)}% (-
                                                                {formatArabicAmount(lineDiscAmt)})
                                                            </span>
                                                        ) : (
                                                            '—'
                                                        )}
                                                    </td>
                                                )}
                                                <td className="py-2 px-2 text-left tabular-nums font-bold text-gray-900">
                                                    {formatArabicAmount(lineNet)} {currencySymbol}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>

                            {/* Totals, Tafqeet & Notes shown cleanly on Last Page */}
                            {isLastPage && (
                                <div className="space-y-4 pt-3 border-t border-gray-300">
                                    <div className="grid grid-cols-2 gap-6">
                                        <div className="space-y-2 text-xs text-gray-700">
                                            <div className="p-2.5 rounded bg-gray-50 border border-gray-200">
                                                <p className="text-[10px] text-gray-500">الإجمالي بالأحرف (التفقيط)</p>
                                                <p className="font-semibold text-gray-900 mt-0.5">
                                                    {amountToArabicWords(total, currencySymbol)}
                                                </p>
                                            </div>
                                            {invoice.notes ? (
                                                <div>
                                                    <p className="font-semibold text-gray-900">ملاحظات:</p>
                                                    <p className="leading-relaxed text-gray-700">{invoice.notes}</p>
                                                </div>
                                            ) : (
                                                <p className="text-gray-600">
                                                    {settings?.invoiceFooterNote || 'شكراً لتعاملكم معنا.'}
                                                </p>
                                            )}
                                        </div>

                                        <div className="space-y-1.5 text-xs bg-gray-50 p-3 rounded-lg border border-gray-200">
                                            {(hasLineDiscounts || isDetailed) && totalLineDiscounts > 0 && (
                                                <>
                                                    <div className="flex justify-between text-gray-600">
                                                        <span>إجمالي البنود قبل خصم الأصناف</span>
                                                        <span className="tabular-nums">
                                                            {formatArabicAmount(grossBeforeLineDiscounts)} {currencySymbol}
                                                        </span>
                                                    </div>
                                                    <div className="flex justify-between text-gray-700">
                                                        <span>إجمالي خصومات الأصناف</span>
                                                        <span className="tabular-nums">
                                                            - {formatArabicAmount(totalLineDiscounts)} {currencySymbol}
                                                        </span>
                                                    </div>
                                                </>
                                            )}
                                            <div className="flex justify-between text-gray-800">
                                                <span>المجموع الفرعي</span>
                                                <span className="tabular-nums font-medium">
                                                    {formatArabicAmount(computedSubtotal)} {currencySymbol}
                                                </span>
                                            </div>
                                            {discount > 0 && (
                                                <div className="flex justify-between text-gray-800">
                                                    <span>{toArabicDigits(discountLabel)}</span>
                                                    <span className="tabular-nums">
                                                        - {formatArabicAmount(discount)} {currencySymbol}
                                                    </span>
                                                </div>
                                            )}
                                            {taxAmount > 0 && (
                                                <div className="flex justify-between text-gray-800">
                                                    <span>
                                                        ضريبة القيمة المضافة ({formatArabicNumber(taxRate, taxRate % 1 === 0 ? 0 : 1)}%)
                                                    </span>
                                                    <span className="tabular-nums">
                                                        {formatArabicAmount(taxAmount)} {currencySymbol}
                                                    </span>
                                                </div>
                                            )}
                                            {extraExpensesList.length > 0 ? (
                                                extraExpensesList.map(exp => (
                                                    <div key={exp.id} className="flex justify-between text-gray-800">
                                                        <span>{exp.label || 'مصاريف إضافية'}</span>
                                                        <span className="tabular-nums">
                                                            + {formatArabicAmount(Number(exp.amount))} {currencySymbol}
                                                        </span>
                                                    </div>
                                                ))
                                            ) : expensesTotal > 0 ? (
                                                <div className="flex justify-between text-gray-800">
                                                    <span>مصاريف الفاتورة الإضافية</span>
                                                    <span className="tabular-nums">
                                                        + {formatArabicAmount(expensesTotal)} {currencySymbol}
                                                    </span>
                                                </div>
                                            ) : null}

                                            <div className="flex justify-between font-bold text-gray-900 text-sm pt-2 border-t border-gray-300">
                                                <span>الإجمالي النهائي</span>
                                                <span className="tabular-nums">
                                                    {formatArabicAmount(total)} {currencySymbol}
                                                </span>
                                            </div>
                                            <div className="flex justify-between text-gray-700 pt-1">
                                                <span>المدفوع</span>
                                                <span className="tabular-nums">
                                                    {formatArabicAmount(paidAmount)} {currencySymbol}
                                                </span>
                                            </div>
                                            {remaining > 0 && (
                                                <div className="flex justify-between font-bold text-red-700">
                                                    <span>المتبقي</span>
                                                    <span className="tabular-nums">
                                                        {formatArabicAmount(remaining)} {currencySymbol}
                                                    </span>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {isDetailed && (
                                        <div className="grid grid-cols-3 gap-8 pt-8 text-[11px] text-gray-700">
                                            <div className="border-t border-gray-400 pt-1.5 text-center">إعداد المبيعات/المشتريات</div>
                                            <div className="border-t border-gray-400 pt-1.5 text-center">أمين المخزن</div>
                                            <div className="border-t border-gray-400 pt-1.5 text-center">توقيع المستلم</div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </PageSheet>
                );
            })}
        </>
    );
};

// --- Voucher Multi-Template Renderer ---
const VoucherBodyBlock: React.FC<{
    payload: VoucherPrintPayload;
    copyBadge?: string;
    compact?: boolean;
    isReprint?: boolean;
    showCompanyBanner?: boolean;
    showReprintBadge?: boolean;
}> = ({ payload, copyBadge, compact = false, isReprint, showCompanyBanner = true, showReprintBadge = true }) => {
    const {
        voucher,
        partyDisplay,
        fromAccountLabel,
        toAccountLabel,
        currencySymbol,
        companyName,
        taxNumber,
        companyPhone,
        companyAddress,
    } = payload;

    const isCheck = voucher.type === 'قبض شيك' || voucher.type === 'صرف شيك';
    const settled = isCheck ? getCheckSettledSafe(voucher) : voucher.amount;
    const remaining = isCheck ? Math.max(0, Math.round((voucher.amount - settled + Number.EPSILON) * 100) / 100) : 0;
    const installments = voucher.checkInstallments || [];

    return (
        <div className={compact ? 'space-y-2.5 text-[11px]' : 'space-y-4 text-xs'}>
            <div className="flex justify-between items-start border-b-2 border-gray-300 pb-3">
                <div>
                    {showCompanyBanner && (
                        <>
                            <p className="text-[11px] font-semibold text-gray-600">{companyName}</p>
                            {(taxNumber || companyPhone || companyAddress) && !compact && (
                                <p className="text-[10px] text-gray-500 font-mono mt-0.5">
                                    {[
                                        taxNumber ? `الرقم الضريبي: ${toArabicDigits(taxNumber)}` : '',
                                        companyPhone ? `هاتف: ${toArabicDigits(companyPhone)}` : '',
                                        companyAddress || '',
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </p>
                            )}
                        </>
                    )}
                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                        <h3 className={`${compact ? 'text-base' : 'text-xl'} font-bold text-gray-900`}>
                            {voucher.type}
                        </h3>
                        {copyBadge && (
                            <span className="px-2 py-0.5 text-[10px] font-bold border border-gray-400 rounded bg-gray-100 text-gray-800">
                                {copyBadge}
                            </span>
                        )}
                        {isReprint && showReprintBadge && (
                            <span className="px-2 py-0.5 text-[10px] font-bold border border-gray-400 rounded bg-gray-100 text-gray-700">
                                إعادة طباعة
                            </span>
                        )}
                    </div>
                </div>
                <div className="text-left space-y-0.5 text-gray-800">
                    <div className="font-mono font-bold text-sm tabular-nums text-gray-900">
                        {toArabicDigits(voucher.voucherNumber)}
                    </div>
                    <div className="font-mono tabular-nums">التاريخ: {toArabicDigits(voucher.date)}</div>
                    <div>الوسيلة: {voucher.paymentMethod}</div>
                    {voucher.journalEntryId && (
                        <div className="font-mono text-[10px] text-gray-600">
                            القيد: {toArabicDigits(voucher.journalEntryId)}
                        </div>
                    )}
                </div>
            </div>

            <div className="p-3 rounded-lg bg-gray-100 border border-gray-300 flex items-center justify-between gap-4">
                <div>
                    <span className="text-[10px] text-gray-600 block">مبلغ وقدره بالأحرف</span>
                    <span className="font-bold text-gray-900 block mt-0.5">
                        {amountToArabicWords(voucher.amount, currencySymbol)}
                    </span>
                </div>
                <div className="text-left shrink-0">
                    <span className="text-[10px] text-gray-600 block">القيمة</span>
                    <span className={`${compact ? 'text-base' : 'text-xl'} font-bold font-mono tabular-nums text-gray-900`}>
                        {formatArabicAmount(voucher.amount)} {currencySymbol}
                    </span>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
                <div>
                    <span className="text-[10px] text-gray-500 block">الجهة / المستفيد</span>
                    <span className="font-bold text-gray-900">{partyDisplay}</span>
                </div>
                {voucher.performedBy && (
                    <div>
                        <span className="text-[10px] text-gray-500 block">القائم بالعملية</span>
                        <span className="font-medium text-gray-900">{voucher.performedBy}</span>
                    </div>
                )}
                {fromAccountLabel && (
                    <div>
                        <span className="text-[10px] text-gray-500 block">من حساب (دائن)</span>
                        <span className="text-gray-800">{toArabicDigits(fromAccountLabel)}</span>
                    </div>
                )}
                {toAccountLabel && (
                    <div>
                        <span className="text-[10px] text-gray-500 block">إلى حساب (مدين)</span>
                        <span className="text-gray-800">{toArabicDigits(toAccountLabel)}</span>
                    </div>
                )}
                {voucher.linkedInvoiceId && (
                    <div>
                        <span className="text-[10px] text-gray-500 block">الفاتورة المرتبطة</span>
                        <span className="font-mono font-semibold text-gray-900">
                            {toArabicDigits(voucher.linkedInvoiceId)}
                        </span>
                    </div>
                )}
                {voucher.checkNumber && (
                    <div className="col-span-2 bg-gray-50 p-2 rounded border border-gray-200">
                        <span className="text-[10px] text-gray-500 block">بيانات الشيك</span>
                        <span className="font-mono text-gray-900">
                            شيك #{toArabicDigits(voucher.checkNumber)} · {voucher.bankName || 'بنك غير محدد'} · استحقاق{' '}
                            {voucher.dueDate ? toArabicDigits(voucher.dueDate) : '—'} · الحالة:{' '}
                            {voucher.checkStatus || 'شيك'}
                            {isCheck
                                ? ` · المسدد: ${formatArabicAmount(settled)} / المتبقي: ${formatArabicAmount(remaining)}`
                                : ''}
                        </span>
                    </div>
                )}
            </div>

            {!compact && installments.length > 0 && (
                <div>
                    <p className="text-[11px] font-bold text-gray-800 mb-1">
                        سجل دفعات الشيك ({formatArabicNumber(installments.length)})
                    </p>
                    <table className="erp-print-table w-full text-right text-[11px] border border-gray-300">
                        <thead className="bg-gray-100 text-gray-700">
                            <tr>
                                <th className="py-1.5 px-2 border-b border-gray-300">التاريخ</th>
                                <th className="py-1.5 px-2 border-b border-gray-300">المرجع</th>
                                <th className="py-1.5 px-2 border-b border-gray-300">الوسيلة</th>
                                <th className="py-1.5 px-2 border-b border-gray-300 text-left">المبلغ</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                            {installments.map(inst => (
                                <tr key={inst.id}>
                                    <td className="py-1 px-2 font-mono">{toArabicDigits(inst.date)}</td>
                                    <td className="py-1 px-2 font-mono">
                                        {inst.reference ? toArabicDigits(inst.reference) : '—'}
                                    </td>
                                    <td className="py-1 px-2">{inst.method}</td>
                                    <td className="py-1 px-2 text-left font-mono font-bold">
                                        {formatArabicAmount(inst.amount)} {currencySymbol}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {!compact && voucher.checkImageUrl && (
                <div>
                    <p className="text-[11px] font-bold text-gray-800 mb-1">صورة الشيك المرفقة</p>
                    <img
                        src={voucher.checkImageUrl}
                        alt={`صورة الشيك #${voucher.checkNumber || voucher.voucherNumber}`}
                        className="w-full max-h-44 object-contain rounded border border-gray-300 bg-white"
                    />
                </div>
            )}

            {voucher.notes && (
                <div className="text-gray-700 pt-1">
                    <span className="font-semibold text-gray-900">البيان: </span>
                    {voucher.notes}
                </div>
            )}

            <div className={`grid grid-cols-3 gap-6 ${compact ? 'pt-5' : 'pt-8'} text-[10px] text-gray-700`}>
                <div className="border-t border-gray-400 pt-1.5 text-center">إعداد المحاسب</div>
                <div className="border-t border-gray-400 pt-1.5 text-center">توقيع المستلم / المسدد</div>
                <div className="border-t border-gray-400 pt-1.5 text-center">اعتماد الإدارة</div>
            </div>
        </div>
    );
};

const VoucherPages: React.FC<RenderPagesProps & { payload: VoucherPrintPayload }> = ({
    payload,
    templateId,
    paperSize,
    orientation,
    margins,
    isReprint,
    showCompanyBanner = true,
    showReprintBadge = true,
}) => {
    const isThermal = paperSize === '80mm' || templateId === 'vch_thermal_80';

    if (isThermal) {
        const { voucher, partyDisplay, currencySymbol, companyName } = payload;
        return (
            <PageSheet
                paperSize="80mm"
                orientation="portrait"
                margins={margins}
                pageNumber={1}
                totalPages={1}
            >
                <div className="space-y-2.5 text-[11px] text-gray-900">
                    <div className="text-center border-b border-dashed border-gray-400 pb-2">
                        {showCompanyBanner && <p className="font-bold text-xs">{companyName}</p>}
                        <p className="font-bold text-sm mt-1">{voucher.type}</p>
                        <p className="font-mono text-[10px] text-gray-700">
                            {toArabicDigits(voucher.voucherNumber)} · {toArabicDigits(voucher.date)}
                        </p>
                    </div>
                    <div className="space-y-1">
                        <div className="flex justify-between">
                            <span className="text-gray-600">الجهة:</span>
                            <span className="font-bold">{partyDisplay}</span>
                        </div>
                        <div className="flex justify-between">
                            <span className="text-gray-600">الوسيلة:</span>
                            <span>{voucher.paymentMethod}</span>
                        </div>
                        <div className="flex justify-between font-bold text-sm border-y border-gray-300 py-1.5">
                            <span>المبلغ:</span>
                            <span className="tabular-nums">
                                {formatArabicAmount(voucher.amount)} {currencySymbol}
                            </span>
                        </div>
                        <p className="text-[10px] text-gray-700 text-center">
                            {amountToArabicWords(voucher.amount, currencySymbol)}
                        </p>
                    </div>
                    {voucher.notes && (
                        <p className="text-[10px] text-gray-700 border-t border-dashed border-gray-300 pt-1.5">
                            البيان: {voucher.notes}
                        </p>
                    )}
                    <div className="pt-4 border-t border-dashed border-gray-400 text-center text-[10px]">
                        توقيع المستلم: ..............................
                    </div>
                </div>
            </PageSheet>
        );
    }

    if (templateId === 'vch_dual_a4') {
        return (
            <PageSheet
                paperSize={paperSize}
                orientation={orientation}
                margins={margins}
                pageNumber={1}
                totalPages={1}
            >
                <div className="space-y-5">
                    <VoucherBodyBlock
                        payload={payload}
                        copyBadge="النسخة الأولى — أصل للجهة"
                        compact
                        isReprint={isReprint}
                        showCompanyBanner={showCompanyBanner}
                        showReprintBadge={showReprintBadge}
                    />
                    <div className="border-t-2 border-dashed border-gray-400 my-2 text-center">
                        <span className="bg-white px-3 text-[10px] text-gray-500 -mt-2 inline-block">
                            قص من هنا
                        </span>
                    </div>
                    <VoucherBodyBlock
                        payload={payload}
                        copyBadge="النسخة الثانية — للملف المحاسبي"
                        compact
                        isReprint={isReprint}
                        showCompanyBanner={showCompanyBanner}
                        showReprintBadge={showReprintBadge}
                    />
                </div>
            </PageSheet>
        );
    }

    return (
        <PageSheet
            paperSize={paperSize}
            orientation={orientation}
            margins={margins}
            pageNumber={1}
            totalPages={1}
        >
            <VoucherBodyBlock
                payload={payload}
                isReprint={isReprint}
                showCompanyBanner={showCompanyBanner}
                showReprintBadge={showReprintBadge}
            />
        </PageSheet>
    );
};

// --- Tabular Reports, Statements, Ledgers, Stocktaking & Stock Vouchers Renderer ---
const TablePages: React.FC<RenderPagesProps & { payload: TablePrintPayload }> = ({
    payload,
    templateId,
    paperSize,
    orientation,
    margins,
    isReprint,
    showCompanyBanner = true,
    showReprintBadge = true,
}) => {
    const isCompact = templateId === 'tbl_compact_summary';
    const rowsPerPage =
        paperSize === 'A5'
            ? 12
            : orientation === 'landscape'
            ? isCompact
                ? 22
                : 15
            : isCompact
            ? 28
            : 21;

    const rowChunks: TablePrintRow[][] = [];
    for (let i = 0; i < payload.rows.length; i += rowsPerPage) {
        rowChunks.push(payload.rows.slice(i, i + rowsPerPage));
    }
    if (rowChunks.length === 0) rowChunks.push([]);

    const toneClass = (tone?: 'default' | 'emerald' | 'amber' | 'rose' | 'indigo') => {
        switch (tone) {
            case 'emerald':
                return 'text-emerald-800';
            case 'amber':
                return 'text-amber-800';
            case 'rose':
                return 'text-red-700';
            case 'indigo':
                return 'text-indigo-800';
            default:
                return 'text-gray-900';
        }
    };

    return (
        <>
            {rowChunks.map((chunk, chunkIdx) => {
                const isFirstPage = chunkIdx === 0;
                const isLastPage = chunkIdx === rowChunks.length - 1;
                return (
                    <PageSheet
                        key={chunkIdx}
                        paperSize={paperSize}
                        orientation={orientation}
                        margins={margins}
                        pageNumber={chunkIdx + 1}
                        totalPages={rowChunks.length}
                    >
                        <div className="space-y-3">
                            {/* Page Banner */}
                            <div className="flex justify-between items-start border-b-2 border-gray-300 pb-3">
                                <div>
                                    {showCompanyBanner && (
                                        <p className="text-[11px] font-bold text-gray-700">
                                            {payload.companyName}
                                            {payload.taxNumber ? ` · ر.ض ${toArabicDigits(payload.taxNumber)}` : ''}
                                        </p>
                                    )}
                                    <div className="flex items-center gap-2 flex-wrap mt-0.5">
                                        <h2 className="text-lg font-bold text-gray-900">{payload.title}</h2>
                                        {isReprint && showReprintBadge && (
                                            <span className="px-2 py-0.5 rounded border border-gray-400 text-[10px] font-bold text-gray-700 bg-gray-100">
                                                إعادة طباعة
                                            </span>
                                        )}
                                    </div>
                                    {payload.subtitle && (
                                        <p className="text-[11px] text-gray-600 mt-0.5">{payload.subtitle}</p>
                                    )}
                                </div>
                                <div className="text-left text-[11px] text-gray-700 space-y-0.5 tabular-nums shrink-0">
                                    {payload.docRef && (
                                        <div className="font-mono font-bold text-gray-900">
                                            المرجع: {toArabicDigits(payload.docRef)}
                                        </div>
                                    )}
                                    <div>
                                        تاريخ الطباعة:{' '}
                                        {toArabicDigits(
                                            payload.docDate || new Date().toLocaleDateString('ar-EG-u-nu-arab')
                                        )}
                                    </div>
                                    <div>عدد السجلات: {formatArabicNumber(payload.rows.length)}</div>
                                </div>
                            </div>

                            {/* Meta Pairs & KPIs on First Page */}
                            {isFirstPage && payload.metaPairs && payload.metaPairs.length > 0 && (
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[11px] bg-gray-50 p-2.5 rounded border border-gray-200">
                                    {payload.metaPairs.map((m, idx) => (
                                        <div key={idx}>
                                            <span className="text-gray-500 block">{m.label}</span>
                                            <span className="font-semibold text-gray-900">{m.value}</span>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {isFirstPage && payload.kpis && payload.kpis.length > 0 && (
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                                    {payload.kpis.map((kpi, idx) => (
                                        <div key={idx} className="p-2.5 rounded border border-gray-300 bg-gray-50">
                                            <div className="text-[10px] text-gray-600">{kpi.label}</div>
                                            <div
                                                className={`text-sm font-bold font-mono tabular-nums mt-0.5 ${toneClass(
                                                    kpi.tone
                                                )}`}
                                            >
                                                {kpi.value}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {isFirstPage && payload.notices && payload.notices.length > 0 && (
                                <div className="p-2.5 rounded border border-gray-300 bg-gray-50 text-[10px] text-gray-700 space-y-0.5">
                                    {payload.notices.map((n, i) => (
                                        <div key={i}>• {n}</div>
                                    ))}
                                </div>
                            )}

                            {/* Table */}
                            {payload.rows.length === 0 ? (
                                <div className="py-10 text-center border border-dashed border-gray-300 rounded text-xs text-gray-600">
                                    {payload.emptyMessage || 'لا توجد سجلات لعرضها.'}
                                </div>
                            ) : (
                                <table
                                    className={`erp-print-table w-full text-right border-collapse border border-gray-300 ${
                                        isCompact ? 'text-[10px]' : 'text-[11px]'
                                    }`}
                                >
                                    <thead className="bg-gray-100 text-gray-800 border-b-2 border-gray-300">
                                        <tr>
                                            {payload.columns.map(col => {
                                                const alignCls =
                                                    col.align === 'left'
                                                        ? 'text-left'
                                                        : col.align === 'center'
                                                        ? 'text-center'
                                                        : 'text-right';
                                                return (
                                                    <th
                                                        key={col.key}
                                                        className={`${isCompact ? 'py-1.5 px-1.5' : 'py-2 px-2'} border-l border-gray-200 font-bold ${alignCls}`}
                                                    >
                                                        {col.label}
                                                    </th>
                                                );
                                            })}
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-200">
                                        {chunk.map(row => (
                                            <tr key={row.id}>
                                                {payload.columns.map(col => {
                                                    const cell = row.cells[col.key];
                                                    const alignCls =
                                                        col.align === 'left'
                                                            ? 'text-left'
                                                            : col.align === 'center'
                                                            ? 'text-center'
                                                            : 'text-right';
                                                    return (
                                                        <td
                                                            key={col.key}
                                                            className={`${
                                                                isCompact ? 'py-1 px-1.5' : 'py-1.5 px-2'
                                                            } border-l border-gray-200 break-words tabular-nums ${
                                                                col.mono ? 'font-mono' : ''
                                                            } ${cell?.bold ? 'font-bold' : ''} ${toneClass(
                                                                cell?.tone
                                                            )} ${alignCls}`}
                                                        >
                                                            {cell?.display ?? '—'}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        ))}
                                    </tbody>
                                    {isLastPage && payload.totalsRow && (
                                        <tfoot className="bg-gray-100 border-t-2 border-gray-400 font-bold text-gray-900">
                                            <tr>
                                                {payload.columns.map(col => {
                                                    const cell = payload.totalsRow?.[col.key];
                                                    const alignCls =
                                                        col.align === 'left'
                                                            ? 'text-left'
                                                            : col.align === 'center'
                                                            ? 'text-center'
                                                            : 'text-right';
                                                    return (
                                                        <td
                                                            key={col.key}
                                                            className={`${
                                                                isCompact ? 'py-1.5 px-1.5' : 'py-2 px-2'
                                                            } border-l border-gray-300 tabular-nums ${alignCls}`}
                                                        >
                                                            {cell?.display ?? ''}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        </tfoot>
                                    )}
                                </table>
                            )}

                            {/* Notes & Signatures on Last Page */}
                            {isLastPage && payload.notes && (
                                <div className="text-[11px] text-gray-700 pt-1">
                                    <span className="font-bold text-gray-900">ملاحظات: </span>
                                    {payload.notes}
                                </div>
                            )}

                            {isLastPage && payload.signatures && payload.signatures.length > 0 && (
                                <div
                                    className="grid gap-6 pt-8 text-[11px] text-gray-700"
                                    style={{
                                        gridTemplateColumns: `repeat(${payload.signatures.length}, minmax(0, 1fr))`,
                                    }}
                                >
                                    {payload.signatures.map((sig, sIdx) => (
                                        <div key={sIdx} className="border-t border-gray-400 pt-1.5 text-center">
                                            {sig}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </PageSheet>
                );
            })}
        </>
    );
};

// --- Barcode Stickers Renderer ---
const BarcodePages: React.FC<RenderPagesProps & { payload: BarcodePrintPayload }> = ({
    payload,
    templateId,
    paperSize,
    orientation,
    margins,
}) => {
    const totalLabels = Math.max(1, Math.min(210, Math.round(payload.labelCount || 1)));
    const isGrid = templateId === 'brc_grid_a4';

    const renderSingleStickerCard = (idx: number, compactGrid = false) => (
        <div
            key={idx}
            className={`bg-white text-gray-900 border border-gray-300 rounded-md text-center flex flex-col items-center justify-between ${
                compactGrid ? 'p-2.5 min-h-[34mm]' : 'p-6 max-w-[90mm] w-full mx-auto'
            }`}
        >
            <div className="w-full space-y-0.5">
                {payload.showCompany && (
                    <div className={`${compactGrid ? 'text-[9px]' : 'text-xs'} text-gray-500 font-medium truncate`}>
                        {payload.companyName}
                    </div>
                )}
                <div className={`${compactGrid ? 'text-xs' : 'text-lg'} font-bold text-gray-900 leading-tight`}>
                    {payload.item.name}
                </div>
                {payload.showCategory && payload.item.category && (
                    <div className={`${compactGrid ? 'text-[9px]' : 'text-xs'} text-gray-600`}>
                        {payload.item.category}
                    </div>
                )}
            </div>

            <div className="w-full my-1.5 px-1">
                <Code128BarcodeSvg
                    code={payload.item.sku}
                    heightPx={compactGrid ? 36 : 64}
                    showText
                />
            </div>

            {payload.showPrice && (
                <div className={`${compactGrid ? 'text-xs' : 'text-lg'} font-bold text-gray-900 tabular-nums`}>
                    {formatArabicAmount(payload.item.salePrice)} {payload.currencySymbol}
                </div>
            )}
        </div>
    );

    if (!isGrid) {
        const stickerPages = Array.from({ length: totalLabels }, (_, i) => i);
        return (
            <>
                {stickerPages.map(idx => (
                    <PageSheet
                        key={idx}
                        paperSize={paperSize}
                        orientation={orientation}
                        margins={margins}
                        pageNumber={idx + 1}
                        totalPages={stickerPages.length}
                    >
                        <div className="flex-1 flex flex-col items-center justify-center py-6">
                            {renderSingleStickerCard(idx, false)}
                        </div>
                    </PageSheet>
                ))}
            </>
        );
    }

    const isNarrowThermal = paperSize === '80mm';
    const perPage = isNarrowThermal ? 1 : paperSize === 'A5' ? 9 : orientation === 'landscape' ? 18 : 21;
    const chunks: number[][] = [];
    for (let i = 0; i < totalLabels; i += perPage) {
        const len = Math.min(perPage, totalLabels - i);
        chunks.push(Array.from({ length: len }, (_, k) => i + k));
    }

    return (
        <>
            {chunks.map((indices, pageIdx) => (
                <PageSheet
                    key={pageIdx}
                    paperSize={paperSize}
                    orientation={orientation}
                    margins={margins}
                    pageNumber={pageIdx + 1}
                    totalPages={chunks.length}
                >
                    <div className="space-y-3">
                        <div className="flex items-center justify-between border-b border-gray-300 pb-2 text-xs text-gray-700">
                            <span className="font-bold text-gray-900">
                                ملصقات باركود: {payload.item.name} ({toArabicDigits(payload.item.sku)})
                            </span>
                            <span className="tabular-nums">
                                إجمالي الملصقات: {formatArabicNumber(totalLabels)}
                            </span>
                        </div>
                        <div
                            className={`grid gap-2.5 ${
                                isNarrowThermal
                                    ? 'grid-cols-1'
                                    : paperSize === 'A5'
                                    ? 'grid-cols-2'
                                    : orientation === 'landscape'
                                    ? 'grid-cols-4'
                                    : 'grid-cols-3'
                            }`}
                        >
                            {indices.map(i => renderSingleStickerCard(i, !isNarrowThermal))}
                        </div>
                    </div>
                </PageSheet>
            ))}
        </>
    );
};

// --- Main Unified Document Dispatcher ---
export const PrintableDocumentPages: React.FC<RenderPagesProps> = props => {
    const { payload } = props;
    switch (payload.kind) {
        case 'invoice':
            return <InvoicePages {...props} payload={payload} />;
        case 'voucher':
            return <VoucherPages {...props} payload={payload} />;
        case 'table':
            return <TablePages {...props} payload={payload} />;
        case 'barcode':
            return <BarcodePages {...props} payload={payload} />;
    }
};
