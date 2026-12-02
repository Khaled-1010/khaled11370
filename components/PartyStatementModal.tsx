import React, { useMemo, useState } from 'react';
import Modal from './ui/Modal.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { TablePrintPayload } from './print/PrintableDocuments.tsx';
import { DocumentTextIcon, PrinterIcon } from './icons/Icons.tsx';
import { formatArabicAmount, formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import { buildCustomerStatement, buildSupplierStatement } from '../utils/partyStatement.ts';
import type { PartyLedgerSummary } from '../utils/erpIntegrity.ts';
import { resolvePrintSettings } from '../utils/printService.ts';
import type {
    AppSettings,
    Customer,
    Item,
    PurchaseInvoice,
    SalesInvoice,
    Supplier,
    Voucher,
} from '../types.ts';

type PartyKind = 'sales' | 'purchase';

interface PartyStatementModalProps {
    isOpen: boolean;
    onClose: () => void;
    kind: PartyKind;
    party: Customer | Supplier | null;
    balanceSummary?: PartyLedgerSummary | null;
    items: Item[];
    vouchers: Voucher[];
    salesInvoices?: SalesInvoice[];
    purchaseInvoices?: PurchaseInvoice[];
    settings?: AppSettings;
}

const formatAmount = (n: number) => formatArabicAmount(n);

const PartyStatementModal: React.FC<PartyStatementModalProps> = ({
    isOpen,
    onClose,
    kind,
    party,
    balanceSummary,
    items,
    vouchers,
    salesInvoices = [],
    purchaseInvoices = [],
    settings,
}) => {
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [printOpen, setPrintOpen] = useState(false);
    const [printAutoStart, setPrintAutoStart] = useState(false);

    const isCustomer = kind === 'sales';
    const currencySymbol = settings?.currencySymbol || 'ج.م';
    const partyName = party?.name || '';
    const partyContact = party && 'contact' in party ? party.contact : '';
    const partyTaxNumber = party && 'taxNumber' in party ? party.taxNumber : '';

    const statementData = useMemo(() => {
        if (!party) return null;
        if (isCustomer) {
            return buildCustomerStatement({
                partyId: party.id,
                salesInvoices,
                items,
                vouchers,
                dateFrom: dateFrom || undefined,
                dateTo: dateTo || undefined,
            });
        }
        return buildSupplierStatement({
            partyId: party.id,
            purchaseInvoices,
            items,
            vouchers,
            dateFrom: dateFrom || undefined,
            dateTo: dateTo || undefined,
        });
    }, [party, isCustomer, salesInvoices, purchaseInvoices, items, vouchers, dateFrom, dateTo]);

    const printPayload = useMemo<TablePrintPayload | null>(() => {
        if (!party || !statementData) return null;
        const balanceLabel = isCustomer ? 'الرصيد الختامي المستحق على العميل' : 'الرصيد الختامي المستحق للمورد';
        const openChecksLabel = isCustomer ? 'شيكات واردة تحت التحصيل' : 'شيكات صادرة قيد السداد';

        return {
            kind: 'table',
            domain: 'statement',
            docKey: `${isCustomer ? 'cust' : 'supp'}_stmt:${party.id}`,
            title: `${isCustomer ? 'كشف حساب العميل' : 'كشف حساب المورد'} — ${party.name}`,
            subtitle: `تسلسل زمني مطابق للفواتير والمدفوعات والسندات${
                dateFrom || dateTo
                    ? ` (${toArabicDigits(dateFrom || 'البداية')} إلى ${toArabicDigits(dateTo || 'الآن')})`
                    : ''
            }`,
            docRef: partyTaxNumber || party.id,
            currencySymbol,
            companyName: settings?.companyName || 'نظام إدارة المخازن والمحاسبة',
            taxNumber: settings?.taxNumber,
            companyPhone: settings?.companyPhone,
            companyAddress: settings?.companyAddress,
            metaPairs: [
                { label: isCustomer ? 'العميل' : 'المورد', value: party.name },
                { label: 'بيانات التواصل', value: partyContact ? toArabicDigits(partyContact) : '—' },
                { label: 'الفترة من', value: dateFrom ? toArabicDigits(dateFrom) : 'بداية التعامل' },
                { label: 'الفترة إلى', value: dateTo ? toArabicDigits(dateTo) : 'حتى تاريخه' },
            ],
            kpis: [
                {
                    label: isCustomer ? 'فواتير الفترة (مدين)' : 'مشتريات الفترة (دائن)',
                    value: `${formatAmount(
                        isCustomer ? statementData.periodDebits : statementData.periodCredits
                    )} ${currencySymbol}`,
                },
                {
                    label: isCustomer ? 'تحصيلات الفترة (دائن)' : 'مدفوعات الفترة (مدين)',
                    value: `${formatAmount(
                        isCustomer ? statementData.periodCredits : statementData.periodDebits
                    )} ${currencySymbol}`,
                    tone: 'emerald',
                },
                {
                    label: openChecksLabel,
                    value: `${formatAmount(balanceSummary?.openChecksRemaining ?? 0)} ${currencySymbol}`,
                    tone: 'indigo',
                },
                {
                    label: balanceLabel,
                    value: `${formatAmount(statementData.closingBalance)} ${currencySymbol}`,
                    tone: statementData.closingBalance > 0.01 ? 'amber' : 'emerald',
                },
            ],
            columns: [
                { key: 'date', label: 'التاريخ', mono: true },
                { key: 'docRef', label: 'المرجع', mono: true },
                { key: 'typeLabel', label: 'النوع' },
                { key: 'description', label: 'البيان' },
                { key: 'debit', label: isCustomer ? 'على العميل (فاتورة)' : 'مسدد للمورد', align: 'left', mono: true },
                { key: 'credit', label: isCustomer ? 'محصل من العميل' : 'على المورد (فاتورة)', align: 'left', mono: true },
                { key: 'balance', label: 'الرصيد', align: 'left', mono: true },
            ],
            rows: [
                ...(dateFrom
                    ? [
                          {
                              id: 'opening_row',
                              cells: {
                                  date: { display: toArabicDigits(dateFrom) },
                                  docRef: { display: '—' },
                                  typeLabel: { display: 'رصيد سابق', bold: true },
                                  description: { display: 'رصيد مرحل قبل بداية الفترة' },
                                  debit: { display: '—' },
                                  credit: { display: '—' },
                                  balance: {
                                      display: formatAmount(statementData.openingBeforeFilter),
                                      bold: true,
                                  },
                              },
                          },
                      ]
                    : []),
                ...statementData.rows.map(row => ({
                    id: row.id,
                    cells: {
                        date: { display: toArabicDigits(row.date) },
                        docRef: { display: toArabicDigits(row.docRef) },
                        typeLabel: { display: row.typeLabel, bold: true },
                        description: { display: row.description },
                        debit: { display: row.debit > 0 ? formatAmount(row.debit) : '—' },
                        credit: {
                            display: row.credit > 0 ? formatAmount(row.credit) : '—',
                            tone: 'emerald' as const,
                        },
                        balance: {
                            display: formatAmount(row.balanceAfter),
                            bold: true,
                            tone:
                                row.balanceAfter > 0.01
                                    ? ('amber' as const)
                                    : row.balanceAfter < -0.01
                                    ? ('indigo' as const)
                                    : ('emerald' as const),
                        },
                    },
                })),
            ],
            totalsRow: {
                date: { display: 'الإجمالي' },
                docRef: { display: '' },
                typeLabel: { display: '' },
                description: { display: `${formatArabicNumber(statementData.rows.length)} حركة` },
                debit: { display: formatAmount(statementData.periodDebits) },
                credit: { display: formatAmount(statementData.periodCredits) },
                balance: { display: `${formatAmount(statementData.closingBalance)} ${currencySymbol}` },
            },
            signatures: isCustomer
                ? ['إعداد الحسابات', 'مراجعة المبيعات', 'مصادقة العميل']
                : ['إعداد الحسابات', 'مراجعة المشتريات', 'مصادقة المورد'],
        };
    }, [
        party,
        statementData,
        isCustomer,
        dateFrom,
        dateTo,
        partyContact,
        partyTaxNumber,
        currencySymbol,
        settings,
        balanceSummary,
    ]);

    const openPrintPreview = (autoPrint: boolean) => {
        setPrintAutoStart(autoPrint);
        setPrintOpen(true);
    };

    return (
        <>
            <Modal
                isOpen={isOpen}
                onClose={onClose}
                size="xl"
                title={`${isCustomer ? 'كشف حساب العميل' : 'كشف حساب المورد'} — ${partyName}`}
                subtitle={
                    isCustomer
                        ? 'تسلسل زمني مطابق لفواتير المبيعات والتحصيلات المباشرة وسندات القبض وأقساط الشيكات الواردة'
                        : 'تسلسل زمني مطابق لفواتير المشتريات والمدفوعات المباشرة وسندات الصرف وأقساط الشيكات الصادرة'
                }
                footer={
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="text-xs text-gray-400">
                            تُحدَّث الأرصدة تلقائياً من الفواتير والسندات والمدفوعات، ولا تُخزَّن داخل الفاتورة.
                        </span>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => openPrintPreview(true)}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 border border-indigo-500/40 text-indigo-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <PrinterIcon className="w-4 h-4" />
                                طباعة مباشرة
                            </button>
                            <button
                                type="button"
                                onClick={() => openPrintPreview(false)}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <PrinterIcon className="w-4 h-4" />
                                معاينة وطباعة / PDF
                            </button>
                            <button
                                type="button"
                                onClick={onClose}
                                className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                إغلاق
                            </button>
                        </div>
                    </div>
                }
            >
                {party && statementData && (
                    <div className="space-y-5">
                        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-gray-700">
                            <div className="flex flex-wrap items-center gap-2.5 text-xs">
                                <span className="text-gray-400">الفترة من</span>
                                <input
                                    type="date"
                                    value={dateFrom}
                                    onChange={e => setDateFrom(e.target.value)}
                                    className="bg-gray-900 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 font-mono tabular-nums"
                                />
                                <span className="text-gray-400">إلى</span>
                                <input
                                    type="date"
                                    value={dateTo}
                                    onChange={e => setDateTo(e.target.value)}
                                    className="bg-gray-900 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 font-mono tabular-nums"
                                />
                                {(dateFrom || dateTo) && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setDateFrom('');
                                            setDateTo('');
                                        }}
                                        className="px-2.5 py-1.5 rounded-lg bg-gray-700 text-gray-200 hover:bg-gray-600"
                                    >
                                        الكل
                                    </button>
                                )}
                            </div>
                            <div className="inline-flex items-center gap-1.5 text-xs text-gray-400">
                                <DocumentTextIcon className="w-4 h-4" />
                                {formatArabicNumber(statementData.rows.length)} حركة في الفترة
                            </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                <p className="text-xs text-gray-400">
                                    {isCustomer ? 'مبيعات الفترة (مدين على العميل)' : 'مشتريات الفترة (دائن للمورد)'}
                                </p>
                                <p className="text-lg font-bold text-white font-mono tabular-nums mt-1">
                                    {formatAmount(
                                        isCustomer ? statementData.periodDebits : statementData.periodCredits
                                    )}{' '}
                                    {currencySymbol}
                                </p>
                            </div>
                            <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                <p className="text-xs text-gray-400">
                                    {isCustomer ? 'تحصيلات الفترة (دائن محصل)' : 'مدفوعات الفترة (مدين مسدد)'}
                                </p>
                                <p className="text-lg font-bold text-emerald-400 font-mono tabular-nums mt-1">
                                    {formatAmount(
                                        isCustomer ? statementData.periodCredits : statementData.periodDebits
                                    )}{' '}
                                    {currencySymbol}
                                </p>
                            </div>
                            <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                <p className="text-xs text-gray-400">
                                    {isCustomer ? 'شيكات واردة تحت التحصيل' : 'شيكات صادرة قيد السداد'} (
                                    {formatArabicNumber(balanceSummary?.openChecksCount ?? 0)})
                                </p>
                                <p className="text-lg font-bold text-indigo-400 font-mono tabular-nums mt-1">
                                    {formatAmount(balanceSummary?.openChecksRemaining ?? 0)} {currencySymbol}
                                </p>
                            </div>
                            <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                <p className="text-xs text-gray-400">
                                    {isCustomer ? 'الرصيد الختامي المستحق على العميل' : 'الرصيد الختامي المستحق للمورد'}
                                </p>
                                <p
                                    className={`text-lg font-bold font-mono tabular-nums mt-1 ${
                                        statementData.closingBalance > 0.01
                                            ? 'text-amber-400'
                                            : statementData.closingBalance < -0.01
                                            ? 'text-sky-400'
                                            : 'text-emerald-400'
                                    }`}
                                >
                                    {formatAmount(statementData.closingBalance)} {currencySymbol}
                                </p>
                            </div>
                        </div>

                        <div className="border border-gray-700 rounded-lg overflow-hidden">
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-xs sm:text-sm">
                                    <thead className="bg-gray-900/70 border-b border-gray-700 text-gray-400 text-xs">
                                        <tr>
                                            <th className="p-3 whitespace-nowrap">التاريخ</th>
                                            <th className="p-3 whitespace-nowrap">المرجع</th>
                                            <th className="p-3 whitespace-nowrap">النوع</th>
                                            <th className="p-3 min-w-[220px]">البيان</th>
                                            <th className="p-3 text-left whitespace-nowrap">
                                                {isCustomer ? 'على العميل (فاتورة)' : 'مسدد للمورد'}
                                            </th>
                                            <th className="p-3 text-left whitespace-nowrap">
                                                {isCustomer ? 'محصل من العميل' : 'على المورد (فاتورة)'}
                                            </th>
                                            <th className="p-3 text-left whitespace-nowrap">الرصيد</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {dateFrom && (
                                            <tr className="bg-gray-900/40">
                                                <td className="p-3 font-mono tabular-nums">{toArabicDigits(dateFrom)}</td>
                                                <td className="p-3 text-gray-500">—</td>
                                                <td className="p-3 font-semibold text-gray-200">رصيد سابق</td>
                                                <td className="p-3 text-gray-400">رصيد مرحل قبل بداية الفترة</td>
                                                <td className="p-3 text-left text-gray-500">—</td>
                                                <td className="p-3 text-left text-gray-500">—</td>
                                                <td className="p-3 text-left font-mono tabular-nums font-bold text-white">
                                                    {formatAmount(statementData.openingBeforeFilter)}
                                                </td>
                                            </tr>
                                        )}
                                        {statementData.rows.length === 0 && (
                                            <tr>
                                                <td colSpan={7} className="p-8 text-center text-sm text-gray-400">
                                                    لا توجد حركات مالية مسجلة {isCustomer ? 'للعميل' : 'للمورد'} خلال
                                                    الفترة المحددة.
                                                </td>
                                            </tr>
                                        )}
                                        {statementData.rows.map(row => (
                                            <tr key={row.id} className="hover:bg-gray-900/35 transition-colors">
                                                <td className="p-3 font-mono tabular-nums text-gray-300 whitespace-nowrap">
                                                    {toArabicDigits(row.date)}
                                                </td>
                                                <td className="p-3 font-mono tabular-nums text-gray-400 whitespace-nowrap">
                                                    {toArabicDigits(row.docRef)}
                                                </td>
                                                <td className="p-3 font-semibold text-white whitespace-nowrap">
                                                    {row.typeLabel}
                                                </td>
                                                <td className="p-3 text-gray-300 min-w-[220px]">{row.description}</td>
                                                <td className="p-3 text-left font-mono tabular-nums text-gray-200">
                                                    {row.debit > 0 ? formatAmount(row.debit) : '—'}
                                                </td>
                                                <td className="p-3 text-left font-mono tabular-nums text-emerald-400">
                                                    {row.credit > 0 ? formatAmount(row.credit) : '—'}
                                                </td>
                                                <td
                                                    className={`p-3 text-left font-mono tabular-nums font-bold ${
                                                        row.balanceAfter > 0.01
                                                            ? 'text-amber-400'
                                                            : row.balanceAfter < -0.01
                                                            ? 'text-sky-400'
                                                            : 'text-emerald-400'
                                                    }`}
                                                >
                                                    {formatAmount(row.balanceAfter)}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                    <tfoot className="bg-gray-900/80 border-t border-gray-700 font-bold text-white">
                                        <tr>
                                            <td className="p-3" colSpan={4}>
                                                الإجمالي — {formatArabicNumber(statementData.rows.length)} حركة
                                            </td>
                                            <td className="p-3 text-left font-mono tabular-nums">
                                                {formatAmount(statementData.periodDebits)}
                                            </td>
                                            <td className="p-3 text-left font-mono tabular-nums text-emerald-400">
                                                {formatAmount(statementData.periodCredits)}
                                            </td>
                                            <td className="p-3 text-left font-mono tabular-nums text-amber-400">
                                                {formatAmount(statementData.closingBalance)} {currencySymbol}
                                            </td>
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>
                        </div>
                    </div>
                )}
            </Modal>

            <PrintPreviewModal
                isOpen={printOpen && !!printPayload}
                onClose={() => {
                    setPrintOpen(false);
                    setPrintAutoStart(false);
                }}
                payload={printPayload}
                settings={settings}
                autoExecutePrintOnOpen={printAutoStart && !resolvePrintSettings(settings).showPreviewBeforePrint}
            />
        </>
    );
};

export default PartyStatementModal;
