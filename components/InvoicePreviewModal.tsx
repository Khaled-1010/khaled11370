import React, { useState } from 'react';
import Modal from './ui/Modal.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { InvoicePrintPayload } from './print/PrintableDocuments.tsx';
import { PrinterIcon, CheckCircleIcon, PencilIcon, BanknotesIcon, ArrowPathIcon, ChartBarIcon } from './icons/Icons.tsx';
import { computeVoucherAppliedByInvoice } from '../utils/erpIntegrity.ts';
import { formatArabicAmount, formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import { requestOpenReport } from '../utils/reportsCatalog.ts';
import { getDocumentPrintHistory, resolvePrintSettings } from '../utils/printService.ts';
import type {
    SalesInvoice,
    PurchaseInvoice,
    Item,
    Warehouse,
    Customer,
    Supplier,
    Transaction,
    Voucher,
    AppSettings
} from '../types.ts';

export type UnifiedInvoiceRecord =
    | { kind: 'sales'; invoice: SalesInvoice }
    | { kind: 'purchase'; invoice: PurchaseInvoice };

interface InvoicePreviewModalProps {
    record: UnifiedInvoiceRecord | null;
    onClose: () => void;
    items: Item[];
    warehouses: Warehouse[];
    customers: Customer[];
    suppliers: Supplier[];
    transactions?: Transaction[];
    vouchers?: Voucher[];
    onMarkPaid?: (record: UnifiedInvoiceRecord) => void;
    onRecordPayment?: (record: UnifiedInvoiceRecord) => void;
    onEdit?: (record: UnifiedInvoiceRecord) => void;
    onDuplicate?: (record: UnifiedInvoiceRecord) => void;
    settings?: AppSettings;
    hideReportLink?: boolean;
}

const InvoicePreviewModal: React.FC<InvoicePreviewModalProps> = ({
    record,
    onClose,
    items,
    warehouses,
    customers,
    suppliers,
    transactions = [],
    vouchers = [],
    onMarkPaid,
    onRecordPayment,
    onEdit,
    onDuplicate,
    settings,
    hideReportLink = false,
}) => {
    const [printStudioState, setPrintStudioState] = useState<{ open: boolean; autoPrint: boolean }>({
        open: false,
        autoPrint: false,
    });

    if (!record) return null;
    const currencySymbol = settings?.currencySymbol || 'ج.م';
    const printDefaults = resolvePrintSettings(settings);

    const { kind, invoice } = record;
    const isSales = kind === 'sales';
    const customerParty = isSales ? customers.find(c => c.id === (invoice as SalesInvoice).customerId) : undefined;
    const supplierParty = !isSales ? suppliers.find(s => s.id === (invoice as PurchaseInvoice).supplierId) : undefined;
    const party = isSales ? customerParty : supplierParty;
    const warehouse = warehouses.find(w => w.id === invoice.warehouseId);
    const linkedVouchers = vouchers.filter(v => v.linkedInvoiceId === invoice.id);
    const linkedTransactions = transactions.filter(t => t.reference === invoice.id);
    const voucherAppliedMap = computeVoucherAppliedByInvoice(vouchers);
    const settledViaVouchers = voucherAppliedMap.get(invoice.id) || 0;

    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const hasLineDiscounts = invoice.items.some(l => (Number(l.discountPercent) || 0) > 0 || (Number(l.discountAmount) || 0) > 0);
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
            ? `خصم على إجمالي الفاتورة (${formatArabicNumber(invoice.discountValue ?? 0, (invoice.discountValue ?? 0) % 1 === 0 ? 0 : 1)}%)`
            : 'خصم على إجمالي الفاتورة';
    const taxRate = invoice.taxRate ?? 0;
    const taxAmount = invoice.taxAmount ?? 0;
    const extraExpensesList = (invoice.extraExpenses ?? []).filter(e => Number(e.amount) > 0);
    const expensesTotal = invoice.expensesTotal ?? round2(extraExpensesList.reduce((s, e) => s + Number(e.amount), 0));
    const total = invoice.total;
    const status = invoice.status ?? 'مدفوعة';
    const paidAmount = invoice.paidAmount ?? (status === 'مدفوعة' ? total : 0);
    const remaining = Math.max(0, total - paidAmount);

    const invoiceDocKey = `invoice:${kind}:${invoice.id}`;
    const printHistory = getDocumentPrintHistory(invoiceDocKey);
    const printablePayload: InvoicePrintPayload = {
        kind: 'invoice',
        docKey: invoiceDocKey,
        title: `${isSales ? 'فاتورة مبيعات' : 'فاتورة مشتريات'} ${toArabicDigits(invoice.id)}`,
        invoiceKind: kind,
        invoice,
        items,
        party: party
            ? {
                  name: party.name,
                  contact: party.contact,
                  taxNumber: party.taxNumber,
                  address: party.address,
              }
            : undefined,
        warehouseName: warehouse?.name || 'المخزن الرئيسي',
        warehouseLocation: warehouse?.location,
        settings,
    };

    return (
        <Modal
            isOpen={!!record}
            onClose={onClose}
            size="lg"
            title={`تفاصيل الفاتورة — ${toArabicDigits(invoice.id)}`}
        >
            <div className="space-y-5">
                {/* Action Bar */}
                <div className="no-print flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-gray-700">
                    <div className="flex items-center gap-2 text-sm text-gray-300">
                        <span>{isSales ? 'فاتورة مبيعات' : 'فاتورة مشتريات'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{toArabicDigits(invoice.date)}</span>
                        <span aria-hidden="true">·</span>
                        <span className={
                            status === 'مدفوعة' ? 'text-emerald-400 font-semibold' :
                            status === 'جزئية' ? 'text-amber-400 font-semibold' :
                            'text-red-400 font-semibold'
                        }>
                            {status}
                        </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {remaining > 0.01 && onRecordPayment && (
                            <button
                                type="button"
                                onClick={() => onRecordPayment(record)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <BanknotesIcon className="w-4 h-4" />
                                تسجيل دفعة / تحصيل
                            </button>
                        )}
                        {remaining > 0.01 && !onRecordPayment && status !== 'مدفوعة' && onMarkPaid && (
                            <button
                                type="button"
                                onClick={() => onMarkPaid(record)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <CheckCircleIcon className="w-4 h-4" />
                                تأكيد السداد الكامل
                            </button>
                        )}
                        {onEdit && (
                            <button
                                type="button"
                                onClick={() => onEdit(record)}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <PencilIcon className="w-4 h-4" />
                                تعديل
                            </button>
                        )}
                        {onDuplicate && (
                            <button
                                type="button"
                                onClick={() => onDuplicate(record)}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                            >
                                <ArrowPathIcon className="w-4 h-4" />
                                تكرار
                            </button>
                        )}
                        {!hideReportLink && (
                            <button
                                type="button"
                                onClick={() => {
                                    onClose();
                                    requestOpenReport(isSales ? 'sal_invoices' : 'pur_invoices', {
                                        searchQuery: invoice.id,
                                    });
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-sky-300 border border-gray-700 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                            >
                                <ChartBarIcon className="w-4 h-4" />
                                تقرير الفاتورة
                            </button>
                        )}
                        {printHistory && printHistory.printCount > 0 && (
                            <span className="px-2 py-1 rounded bg-amber-950/60 border border-amber-500/30 text-amber-300 text-[11px] font-medium">
                                تمت طباعتها ({formatArabicNumber(printHistory.printCount)})
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={() =>
                                setPrintStudioState({
                                    open: true,
                                    autoPrint: !printDefaults.showPreviewBeforePrint,
                                })
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                        >
                            <PrinterIcon className="w-4 h-4" />
                            معاينة وطباعة / PDF
                        </button>
                        <button
                            type="button"
                            onClick={() => setPrintStudioState({ open: true, autoPrint: true })}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-indigo-500/40 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            title="طباعة مباشرة باستخدام القالب والطابعة الافتراضية"
                        >
                            <PrinterIcon className="w-4 h-4" />
                            طباعة مباشرة
                        </button>
                    </div>
                </div>

                {/* Printable Sheet */}
                <div className="invoice-print-sheet bg-white text-gray-900 rounded-lg p-8 border border-gray-200 space-y-6">
                    <div className="flex justify-between items-start border-b border-gray-200 pb-6">
                        <div>
                            <h2 className="text-2xl font-bold text-gray-900">
                                {isSales
                                    ? taxAmount > 0 || taxRate > 0
                                        ? 'فاتورة مبيعات ضريبية'
                                        : 'فاتورة مبيعات'
                                    : 'فاتورة مشتريات'}
                            </h2>
                            <p className="text-sm font-medium text-gray-700 mt-1">{settings?.companyName || 'نظام إدارة المخازن والمحاسبة'}</p>
                            {(settings?.taxNumber || settings?.companyPhone || settings?.companyAddress) && (
                                <p className="text-xs text-gray-500 mt-1">
                                    {[
                                        settings?.taxNumber ? `الرقم الضريبي: ${toArabicDigits(settings.taxNumber)}` : '',
                                        settings?.companyPhone ? `هاتف: ${toArabicDigits(settings.companyPhone)}` : '',
                                        settings?.companyAddress || '',
                                    ].filter(Boolean).join(' · ')}
                                </p>
                            )}
                        </div>
                        <div className="text-left">
                            <p className="text-xs text-gray-500">رقم الفاتورة</p>
                            <p className="text-lg font-bold font-mono tabular-nums text-gray-900">{toArabicDigits(invoice.id)}</p>
                            <p className="text-xs text-gray-500 mt-2">التاريخ</p>
                            <p className="text-sm tabular-nums text-gray-800">{toArabicDigits(invoice.date)}</p>
                        </div>
                    </div>

                    {/* Party & Warehouse Info */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 text-sm border-b border-gray-200 pb-5">
                        <div>
                            <p className="text-xs text-gray-500 mb-1">{isSales ? 'بيانات العميل' : 'بيانات المورد'}</p>
                            <p className="font-bold text-gray-900">{party?.name || (isSales ? 'عميل نقدي' : 'مورد عام')}</p>
                            {party?.contact && <p className="text-xs text-gray-600 mt-0.5 tabular-nums">{toArabicDigits(party.contact)}</p>}
                            {(party?.taxNumber) && (
                                <p className="text-xs text-gray-600 mt-0.5 font-mono tabular-nums">الرقم الضريبي: {toArabicDigits(party.taxNumber)}</p>
                            )}
                            {(party?.address) && (
                                <p className="text-xs text-gray-500 mt-0.5">{party.address}</p>
                            )}
                        </div>
                        <div>
                            <p className="text-xs text-gray-500 mb-1">المستودع</p>
                            <p className="font-semibold text-gray-900">{warehouse?.name || 'المخزن الرئيسي'}</p>
                            {warehouse?.location && <p className="text-xs text-gray-600 mt-0.5">{warehouse.location}</p>}
                        </div>
                        <div>
                            <p className="text-xs text-gray-500 mb-1">طريقة الدفع والحالة</p>
                            <p className="font-semibold text-gray-900">{invoice.paymentMethod || 'نقدي'}</p>
                            <p className="text-xs text-gray-600 mt-0.5">الحالة: {status}</p>
                        </div>
                    </div>

                    {/* Line Items */}
                    <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm border-collapse">
                            <thead>
                                <tr className="border-b-2 border-gray-300 text-gray-600 text-xs">
                                    <th className="py-2.5 px-2">#</th>
                                    <th className="py-2.5 px-2">الصنف</th>
                                    <th className="py-2.5 px-2">SKU</th>
                                    <th className="py-2.5 px-2 text-center">الكمية</th>
                                    <th className="py-2.5 px-2 text-left">سعر الوحدة</th>
                                    {hasLineDiscounts && (
                                        <th className="py-2.5 px-2 text-center">خصم %</th>
                                    )}
                                    <th className="py-2.5 px-2 text-left">صافي البند</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200">
                                {invoice.items.map((line, index) => {
                                    const itemObj = items.find(i => i.id === line.itemId);
                                    const lineGross = round2(line.quantity * line.unitPrice);
                                    const linePct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
                                    const lineDiscAmt = line.discountAmount !== undefined
                                        ? Number(line.discountAmount)
                                        : round2(lineGross * (linePct / 100));
                                    const lineNet = round2(lineGross - lineDiscAmt);
                                    return (
                                        <tr key={index}>
                                            <td className="py-3 px-2 tabular-nums text-gray-500">{formatArabicNumber(index + 1)}</td>
                                            <td className="py-3 px-2 font-semibold text-gray-900">{itemObj?.name || 'صنف غير معروف'}</td>
                                            <td className="py-3 px-2 font-mono text-xs text-gray-600">{itemObj?.sku ? toArabicDigits(itemObj.sku) : '—'}</td>
                                            <td className="py-3 px-2 text-center tabular-nums">
                                                {formatArabicNumber(line.quantity)}
                                                {line.unitName && line.unitFactor && line.unitFactor !== 1 && (
                                                    <span className="block text-[10px] text-gray-500">{line.unitName}</span>
                                                )}
                                            </td>
                                            <td className="py-3 px-2 text-left tabular-nums">{formatArabicAmount(line.unitPrice)} {currencySymbol}</td>
                                            {hasLineDiscounts && (
                                                <td className="py-3 px-2 text-center tabular-nums text-xs">
                                                    {linePct > 0 ? (
                                                        <span className="text-amber-700 font-semibold">
                                                            {formatArabicNumber(linePct, linePct % 1 === 0 ? 0 : 1)}%
                                                            <span className="block text-[10px] text-gray-500 font-normal">
                                                                (-{formatArabicAmount(lineDiscAmt)})
                                                            </span>
                                                        </span>
                                                    ) : (
                                                        <span className="text-gray-400">—</span>
                                                    )}
                                                </td>
                                            )}
                                            <td className="py-3 px-2 text-left tabular-nums font-semibold">{formatArabicAmount(lineNet)} {currencySymbol}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    {/* Totals & Notes */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4 border-t border-gray-200">
                        <div className="text-xs text-gray-600">
                            {invoice.notes ? (
                                <>
                                    <p className="font-semibold text-gray-800 mb-1">ملاحظات</p>
                                    <p className="leading-relaxed">{invoice.notes}</p>
                                </>
                            ) : (
                                <p className="text-gray-500">{settings?.invoiceFooterNote || 'شكراً لتعاملكم معنا.'}</p>
                            )}
                        </div>
                        <div className="space-y-2 text-sm">
                            {hasLineDiscounts && (
                                <>
                                    <div className="flex justify-between text-gray-600 text-xs">
                                        <span>إجمالي البنود قبل خصم الأصناف</span>
                                        <span className="tabular-nums">{formatArabicAmount(grossBeforeLineDiscounts)} {currencySymbol}</span>
                                    </div>
                                    <div className="flex justify-between text-amber-700 text-xs">
                                        <span>إجمالي خصومات الأصناف</span>
                                        <span className="tabular-nums">- {formatArabicAmount(totalLineDiscounts)} {currencySymbol}</span>
                                    </div>
                                </>
                            )}
                            <div className="flex justify-between text-gray-700">
                                <span>المجموع الفرعي</span>
                                <span className="tabular-nums">{formatArabicAmount(computedSubtotal)} {currencySymbol}</span>
                            </div>
                            {discount > 0 && (
                                <div className="flex justify-between text-amber-700">
                                    <span>{toArabicDigits(discountLabel)}</span>
                                    <span className="tabular-nums">- {formatArabicAmount(discount)} {currencySymbol}</span>
                                </div>
                            )}
                            {taxAmount > 0 && (
                                <div className="flex justify-between text-gray-700">
                                    <span>ضريبة القيمة المضافة ({formatArabicNumber(taxRate, taxRate % 1 === 0 ? 0 : 1)}%)</span>
                                    <span className="tabular-nums">{formatArabicAmount(taxAmount)} {currencySymbol}</span>
                                </div>
                            )}
                            {extraExpensesList.length > 0 ? (
                                extraExpensesList.map(exp => (
                                    <div key={exp.id} className="flex justify-between text-gray-700">
                                        <span>{exp.label || 'مصاريف إضافية'}</span>
                                        <span className="tabular-nums">+ {formatArabicAmount(Number(exp.amount))} {currencySymbol}</span>
                                    </div>
                                ))
                            ) : expensesTotal > 0 ? (
                                <div className="flex justify-between text-gray-700">
                                    <span>مصاريف الفاتورة الإضافية (الشحن وغيرها)</span>
                                    <span className="tabular-nums">+ {formatArabicAmount(expensesTotal)} {currencySymbol}</span>
                                </div>
                            ) : null}
                            <div className="flex justify-between font-bold text-gray-900 text-base pt-2 border-t border-gray-300">
                                <span>الإجمالي النهائي</span>
                                <span className="tabular-nums">{formatArabicAmount(total)} {currencySymbol}</span>
                            </div>
                            <div className="flex justify-between text-xs text-gray-600 pt-1">
                                <span>المدفوع</span>
                                <span className="tabular-nums">{formatArabicAmount(paidAmount)} {currencySymbol}</span>
                            </div>
                            {remaining > 0 && (
                                <div className="flex justify-between text-xs font-semibold text-red-600">
                                    <span>المتبقي</span>
                                    <span className="tabular-nums">{formatArabicAmount(remaining)} {currencySymbol}</span>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {linkedVouchers.length > 0 && (
                    <div className="no-print bg-gray-900/60 border border-gray-700/80 rounded-lg p-4 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400">
                            <span className="font-semibold text-gray-200">السندات والدفعات المرتبطة بالفاتورة</span>
                            <div className="flex items-center gap-3 tabular-nums">
                                {paidAmount > settledViaVouchers + 0.01 && (
                                    <span>
                                        دفع مباشر عند الفاتورة: {formatArabicAmount(paidAmount - settledViaVouchers)} {currencySymbol}
                                    </span>
                                )}
                                <span>{formatArabicNumber(linkedVouchers.length)} سند</span>
                            </div>
                        </div>
                        <div className="divide-y divide-gray-700/60 text-xs">
                            {linkedVouchers.map(v => (
                                <div key={v.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 text-gray-300">
                                        <span className="font-mono tabular-nums text-indigo-300 font-semibold">{toArabicDigits(v.voucherNumber)}</span>
                                        <span aria-hidden="true" className="text-gray-600">·</span>
                                        <span className="tabular-nums text-gray-400">{toArabicDigits(v.date)}</span>
                                        <span aria-hidden="true" className="text-gray-600">·</span>
                                        <span>{v.type} ({v.paymentMethod})</span>
                                    </div>
                                    <span className="tabular-nums font-bold text-emerald-400">
                                        {formatArabicAmount(v.amount)} {currencySymbol}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {linkedTransactions.length > 0 && (
                    <div className="no-print bg-gray-900/60 border border-gray-700/80 rounded-lg p-4 space-y-2.5">
                        <div className="flex items-center justify-between text-xs text-gray-400">
                            <span className="font-semibold text-gray-200">الحركات المخزنية المرتبطة بالفاتورة</span>
                            <span className="tabular-nums">{formatArabicNumber(linkedTransactions.length)} حركة مستودع</span>
                        </div>
                        <div className="divide-y divide-gray-700/60 text-xs">
                            {linkedTransactions.map(tx => {
                                const txItem = items.find(i => i.id === tx.itemId);
                                const txWh = warehouses.find(w => w.id === tx.warehouseId);
                                return (
                                    <div key={tx.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 text-gray-300">
                                            <span className={tx.type === 'إذن صرف' ? 'text-amber-400 font-semibold' : 'text-emerald-400 font-semibold'}>
                                                {tx.type}
                                            </span>
                                            <span aria-hidden="true" className="text-gray-600">·</span>
                                            <span className="text-white font-medium">{txItem?.name || 'صنف غير معروف'}</span>
                                            <span aria-hidden="true" className="text-gray-600">·</span>
                                            <span className="text-gray-400">{txWh?.name || 'مستودع'}</span>
                                        </div>
                                        <span className="tabular-nums text-gray-200 font-semibold">
                                            الكمية: {formatArabicNumber(tx.quantity)}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
            <PrintPreviewModal
                isOpen={printStudioState.open}
                onClose={() => setPrintStudioState({ open: false, autoPrint: false })}
                payload={printablePayload}
                settings={settings}
                autoExecutePrintOnOpen={printStudioState.autoPrint}
            />
        </Modal>
    );
};

export default InvoicePreviewModal;
