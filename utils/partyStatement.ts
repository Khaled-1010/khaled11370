import type { Item, PurchaseInvoice, SalesInvoice, Voucher } from '../types.ts';
import { formatArabicNumber, toArabicDigits } from './arabicNumbers.ts';
import { computeVoucherAppliedByInvoice, getCheckSettled } from './erpIntegrity.ts';

const round2 = (n: number) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

export type PartyStatementMovement = 'invoice' | 'payment';

export interface PartyStatementRow {
    id: string;
    date: string;
    sortOrder: number;
    docRef: string;
    typeLabel: string;
    description: string;
    debit: number;
    credit: number;
    balanceAfter: number;
    movement: PartyStatementMovement;
}

export interface PartyStatementData {
    rows: PartyStatementRow[];
    openingBeforeFilter: number;
    periodDebits: number;
    periodCredits: number;
    closingBalance: number;
}

interface BaseStatementArgs {
    partyId: string;
    items: Item[];
    vouchers: Voucher[];
    dateFrom?: string;
    dateTo?: string;
}

interface CustomerStatementArgs extends BaseStatementArgs {
    salesInvoices: SalesInvoice[];
}

interface SupplierStatementArgs extends BaseStatementArgs {
    purchaseInvoices: PurchaseInvoice[];
}

type RawStatementRow = Omit<PartyStatementRow, 'balanceAfter'>;

function finalizeStatement(
    rawEvents: RawStatementRow[],
    balanceDirection: 'debit' | 'credit',
    dateFrom?: string,
    dateTo?: string
): PartyStatementData {
    rawEvents.sort((a, b) => {
        const dateCompare = a.date.localeCompare(b.date);
        if (dateCompare !== 0) return dateCompare;
        return a.sortOrder - b.sortOrder;
    });

    const signedChange = (event: RawStatementRow) =>
        balanceDirection === 'debit'
            ? round2(event.debit - event.credit)
            : round2(event.credit - event.debit);

    let running = 0;
    let openingBeforeFilter = 0;
    let periodDebits = 0;
    let periodCredits = 0;
    const rows: PartyStatementRow[] = [];

    for (const event of rawEvents) {
        if (dateFrom && event.date < dateFrom) {
            openingBeforeFilter = round2(openingBeforeFilter + signedChange(event));
            running = openingBeforeFilter;
            continue;
        }
        if (dateTo && event.date > dateTo) continue;

        running = round2(running + signedChange(event));
        periodDebits = round2(periodDebits + event.debit);
        periodCredits = round2(periodCredits + event.credit);
        rows.push({ ...event, balanceAfter: running });
    }

    return {
        rows,
        openingBeforeFilter,
        periodDebits,
        periodCredits,
        closingBalance: running,
    };
}

/** كشف حركة العميل: الفواتير مدينة، والتحصيلات والسندات والشيكات دائنة. */
export function buildCustomerStatement({
    partyId,
    salesInvoices,
    items,
    vouchers,
    dateFrom,
    dateTo,
}: CustomerStatementArgs): PartyStatementData {
    const itemMap = new Map(items.map(item => [item.id, item]));
    const rawEvents: RawStatementRow[] = [];
    const appliedByInvoice = computeVoucherAppliedByInvoice(vouchers);
    const customerInvoices = salesInvoices.filter(invoice => invoice.customerId === partyId);

    for (const invoice of customerInvoices) {
        const itemNames = invoice.items
            .map(
                line =>
                    `${itemMap.get(line.itemId)?.name || 'صنف'} ×${formatArabicNumber(line.quantity)}${
                        line.unitName && line.unitFactor && line.unitFactor !== 1 ? ` ${line.unitName}` : ''
                    }`
            )
            .join('، ');
        const totalPaidOnInvoice = round2(
            Math.min(
                invoice.paidAmount ?? (invoice.status === 'مدفوعة' ? invoice.total : 0),
                invoice.total
            )
        );

        rawEvents.push({
            id: `inv_${invoice.id}`,
            date: invoice.date,
            sortOrder: 1,
            docRef: toArabicDigits(invoice.id),
            typeLabel: 'فاتورة مبيعات',
            description: itemNames || 'بنود مبيعات',
            debit: round2(invoice.total),
            credit: 0,
            movement: 'invoice',
        });

        const appliedViaVouchers = round2(appliedByInvoice.get(invoice.id) || 0);
        const directCollectedAtInvoice = round2(Math.max(0, totalPaidOnInvoice - appliedViaVouchers));
        if (directCollectedAtInvoice > 0.01) {
            rawEvents.push({
                id: `dir_${invoice.id}`,
                date: invoice.date,
                sortOrder: 2,
                docRef: toArabicDigits(invoice.id),
                typeLabel: 'تحصيل مباشر بالفاتورة',
                description: `تحصيل (${invoice.paymentMethod || 'نقدي'}) عند إصدار الفاتورة ${toArabicDigits(invoice.id)}`,
                debit: 0,
                credit: directCollectedAtInvoice,
                movement: 'payment',
            });
        }
    }

    for (const voucher of vouchers.filter(v => v.customerId === partyId)) {
        if (voucher.type === 'قبض شيك') {
            const installments = voucher.checkInstallments ?? [];
            if (installments.length > 0) {
                installments.forEach((installment, index) => {
                    rawEvents.push({
                        id: `chk_inst_${voucher.id}_${installment.id}`,
                        date: installment.date,
                        sortOrder: 3,
                        docRef: toArabicDigits(
                            installment.reference || `${voucher.voucherNumber}/${index + 1}`
                        ),
                        typeLabel: 'تحصيل قسط شيك',
                        description: `شيك رقم ${voucher.checkNumber ? toArabicDigits(voucher.checkNumber) : '—'} (${installment.method})${
                            voucher.linkedInvoiceId
                                ? ` · فاتورة ${toArabicDigits(voucher.linkedInvoiceId)}`
                                : ''
                        }`,
                        debit: 0,
                        credit: round2(installment.amount),
                        movement: 'payment',
                    });
                });
            } else {
                const settled = getCheckSettled(voucher);
                if (settled > 0.01) {
                    rawEvents.push({
                        id: `chk_set_${voucher.id}`,
                        date: voucher.date,
                        sortOrder: 3,
                        docRef: toArabicDigits(voucher.voucherNumber),
                        typeLabel: 'تحصيل شيك وارد',
                        description: `شيك رقم ${voucher.checkNumber ? toArabicDigits(voucher.checkNumber) : '—'} (${voucher.checkStatus || 'تحت التحصيل'})${
                            voucher.linkedInvoiceId
                                ? ` · فاتورة ${toArabicDigits(voucher.linkedInvoiceId)}`
                                : ''
                        }`,
                        debit: 0,
                        credit: settled,
                        movement: 'payment',
                    });
                }
            }
        } else if (voucher.type === 'دفعة عميل' || voucher.type === 'قبض نقدي') {
            rawEvents.push({
                id: `vch_${voucher.id}`,
                date: voucher.date,
                sortOrder: 3,
                docRef: toArabicDigits(voucher.voucherNumber),
                typeLabel: voucher.type,
                description: `${voucher.paymentMethod}${
                    voucher.linkedInvoiceId
                        ? ` · سداد فاتورة ${toArabicDigits(voucher.linkedInvoiceId)}`
                        : ' · دفعة على الحساب'
                }${voucher.notes ? ` — ${toArabicDigits(voucher.notes)}` : ''}`,
                debit: 0,
                credit: round2(voucher.amount),
                movement: 'payment',
            });
        }
    }

    return finalizeStatement(rawEvents, 'debit', dateFrom, dateTo);
}

/** كشف حركة المورد: المشتريات دائنة، والمدفوعات والسندات والشيكات مدينة. */
export function buildSupplierStatement({
    partyId,
    purchaseInvoices,
    items,
    vouchers,
    dateFrom,
    dateTo,
}: SupplierStatementArgs): PartyStatementData {
    const itemMap = new Map(items.map(item => [item.id, item]));
    const rawEvents: RawStatementRow[] = [];
    const appliedByInvoice = computeVoucherAppliedByInvoice(vouchers);
    const supplierInvoices = purchaseInvoices.filter(invoice => invoice.supplierId === partyId);

    for (const invoice of supplierInvoices) {
        const itemNames = invoice.items
            .map(
                line =>
                    `${itemMap.get(line.itemId)?.name || 'صنف'} ×${formatArabicNumber(line.quantity)}${
                        line.unitName && line.unitFactor && line.unitFactor !== 1 ? ` ${line.unitName}` : ''
                    }`
            )
            .join('، ');
        const totalPaidOnInvoice = round2(
            Math.min(
                invoice.paidAmount ?? (invoice.status === 'مدفوعة' ? invoice.total : 0),
                invoice.total
            )
        );

        rawEvents.push({
            id: `inv_${invoice.id}`,
            date: invoice.date,
            sortOrder: 1,
            docRef: toArabicDigits(invoice.id),
            typeLabel: 'فاتورة مشتريات',
            description: itemNames || 'بنود مشتريات',
            debit: 0,
            credit: round2(invoice.total),
            movement: 'invoice',
        });

        const appliedViaVouchers = round2(appliedByInvoice.get(invoice.id) || 0);
        const directPaidAtInvoice = round2(Math.max(0, totalPaidOnInvoice - appliedViaVouchers));
        if (directPaidAtInvoice > 0.01) {
            rawEvents.push({
                id: `dir_${invoice.id}`,
                date: invoice.date,
                sortOrder: 2,
                docRef: toArabicDigits(invoice.id),
                typeLabel: 'سداد مباشر بالفاتورة',
                description: `دفع (${invoice.paymentMethod || 'نقدي'}) عند إصدار الفاتورة ${toArabicDigits(invoice.id)}`,
                debit: directPaidAtInvoice,
                credit: 0,
                movement: 'payment',
            });
        }
    }

    for (const voucher of vouchers.filter(v => v.supplierId === partyId)) {
        if (voucher.type === 'صرف شيك') {
            const installments = voucher.checkInstallments ?? [];
            if (installments.length > 0) {
                installments.forEach((installment, index) => {
                    rawEvents.push({
                        id: `chk_inst_${voucher.id}_${installment.id}`,
                        date: installment.date,
                        sortOrder: 3,
                        docRef: toArabicDigits(
                            installment.reference || `${voucher.voucherNumber}/${index + 1}`
                        ),
                        typeLabel: 'سداد قسط شيك',
                        description: `شيك رقم ${voucher.checkNumber ? toArabicDigits(voucher.checkNumber) : '—'} (${installment.method})${
                            voucher.linkedInvoiceId
                                ? ` · فاتورة ${toArabicDigits(voucher.linkedInvoiceId)}`
                                : ''
                        }`,
                        debit: round2(installment.amount),
                        credit: 0,
                        movement: 'payment',
                    });
                });
            } else {
                const settled = getCheckSettled(voucher);
                if (settled > 0.01) {
                    rawEvents.push({
                        id: `chk_set_${voucher.id}`,
                        date: voucher.date,
                        sortOrder: 3,
                        docRef: toArabicDigits(voucher.voucherNumber),
                        typeLabel: 'تسوية شيك صادر',
                        description: `شيك رقم ${voucher.checkNumber ? toArabicDigits(voucher.checkNumber) : '—'} (${voucher.checkStatus || 'قيد السداد'})${
                            voucher.linkedInvoiceId
                                ? ` · فاتورة ${toArabicDigits(voucher.linkedInvoiceId)}`
                                : ''
                        }`,
                        debit: settled,
                        credit: 0,
                        movement: 'payment',
                    });
                }
            }
        } else if (voucher.type === 'دفعة مورد' || voucher.type === 'صرف نقدي') {
            rawEvents.push({
                id: `vch_${voucher.id}`,
                date: voucher.date,
                sortOrder: 3,
                docRef: toArabicDigits(voucher.voucherNumber),
                typeLabel: voucher.type,
                description: `${voucher.paymentMethod}${
                    voucher.linkedInvoiceId
                        ? ` · سداد فاتورة ${toArabicDigits(voucher.linkedInvoiceId)}`
                        : ' · دفعة على الحساب'
                }${voucher.notes ? ` — ${toArabicDigits(voucher.notes)}` : ''}`,
                debit: round2(voucher.amount),
                credit: 0,
                movement: 'payment',
            });
        }
    }

    return finalizeStatement(rawEvents, 'credit', dateFrom, dateTo);
}
