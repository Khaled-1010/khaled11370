import React, { useState, useMemo } from 'react';
import type {
    Account,
    AppSettings,
    Customer,
    InvoiceStatus,
    Item,
    JournalEntry,
    PaymentMethod,
    PurchaseInvoice,
    SalesInvoice,
    Supplier,
    Transaction,
    Voucher,
    Warehouse,
} from '../types.ts';
import {
    auditSystemIntegrity,
    buildInvoiceSettlementRecords,
    computeVoucherAppliedByInvoice,
    repairSystemIntegrity,
    resolveCoreAccountIds,
} from '../utils/erpIntegrity.ts';
import { getAllowedWarehousesForUser } from '../utils/rbac.ts';
import { getLineBaseQuantity } from '../utils/units.ts';
import {
    getInvoiceDeleteBlockReason,
    getInvoicePaidAmount,
    getInvoiceRemaining,
    getInvoiceWarehouseId,
    validateUnifiedInvoicePayment,
} from '../utils/invoices.ts';
import { exportWorkbookToXlsx, type ExcelCellInput } from '../utils/excelExport.ts';
import InvoiceBuilderModal, { type EditableInvoiceRecord } from './InvoiceBuilderModal.tsx';
import InvoicePreviewModal, { type UnifiedInvoiceRecord } from './InvoicePreviewModal.tsx';
import Modal from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import {
    formatArabicAmount,
    formatArabicNumber,
    formatArabicPercent,
    toArabicDigits,
} from '../utils/arabicNumbers.ts';
import {
    PlusIcon,
    EyeIcon,
    PencilIcon,
    TrashIcon,
    CheckCircleIcon,
    BanknotesIcon,
    ArrowDownTrayIcon,
    ArrowPathIcon,
    MagnifyingGlassIcon,
    DocumentTextIcon,
} from './icons/Icons.tsx';

interface InvoicesProps {
    salesInvoices: SalesInvoice[];
    setSalesInvoices: React.Dispatch<React.SetStateAction<SalesInvoice[]>>;
    purchaseInvoices: PurchaseInvoice[];
    setPurchaseInvoices: React.Dispatch<React.SetStateAction<PurchaseInvoice[]>>;
    items: Item[];
    setItems: React.Dispatch<React.SetStateAction<Item[]>>;
    warehouses: Warehouse[];
    customers: Customer[];
    suppliers: Supplier[];
    transactions?: Transaction[];
    setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
    vouchers?: Voucher[];
    setVouchers?: React.Dispatch<React.SetStateAction<Voucher[]>>;
    accounts?: Account[];
    journalEntries?: JournalEntry[];
    setJournalEntries?: React.Dispatch<React.SetStateAction<JournalEntry[]>>;
    settings?: AppSettings;
    allowedWarehouseIds?: string[];
    canAccessSales?: boolean;
    canAccessPurchases?: boolean;
    canViewCosts?: boolean;
    currentUserName?: string;
}

type TypeFilter = 'all' | 'sales' | 'purchase';
type StatusFilter = 'all' | InvoiceStatus;
type PaymentFilter = 'all' | PaymentMethod;

const round2 = (n: number) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

const formatMoney = (n: number) => formatArabicAmount(n);

const Invoices: React.FC<InvoicesProps> = ({
    salesInvoices,
    setSalesInvoices,
    purchaseInvoices,
    setPurchaseInvoices,
    items,
    setItems,
    warehouses,
    customers,
    suppliers,
    transactions = [],
    setTransactions,
    vouchers = [],
    setVouchers,
    accounts = [],
    journalEntries = [],
    setJournalEntries,
    settings,
    allowedWarehouseIds,
    canAccessSales = true,
    canAccessPurchases = true,
    canViewCosts = true,
    currentUserName,
}) => {
    const currencySymbol = settings?.currencySymbol || 'ج.م';
    const permittedWarehouses = useMemo(
        () =>
            getAllowedWarehousesForUser(
                { id: '', name: '', roleId: '', allowedWarehouseIds },
                warehouses
            ),
        [allowedWarehouseIds, warehouses]
    );
    const hasWarehouseScope = Boolean(allowedWarehouseIds && allowedWarehouseIds.length > 0);
    const permittedWarehouseIdsSet = useMemo(
        () => new Set(permittedWarehouses.map(w => w.id)),
        [permittedWarehouses]
    );

    const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
    const [warehouseFilter, setWarehouseFilter] = useState<string>('all');
    const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');

    // Builder Modal state (Create / Edit / Duplicate)
    const [isBuilderOpen, setIsBuilderOpen] = useState(false);
    const [builderMode, setBuilderMode] = useState<'sales' | 'purchase'>('sales');
    const [editingRecord, setEditingRecord] = useState<EditableInvoiceRecord | null>(null);
    const [duplicateRecord, setDuplicateRecord] = useState<EditableInvoiceRecord | null>(null);

    // Preview Modal state
    const [previewRecord, setPreviewRecord] = useState<UnifiedInvoiceRecord | null>(null);

    // Partial/Full Settlement Modal state
    const [paymentTarget, setPaymentTarget] = useState<UnifiedInvoiceRecord | null>(null);
    const [payAmount, setPayAmount] = useState<string>('');
    const [payMethod, setPayMethod] = useState<'نقدي' | 'تحويل بنكي'>('نقدي');
    const [payAccountId, setPayAccountId] = useState<string>('');
    const [payDate, setPayDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
    const [payNotes, setPayNotes] = useState<string>('');
    const [payError, setPayError] = useState<string>('');

    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    const showStatus = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 5500);
    };

    const itemMap = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
    const warehouseMap = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);
    const customerMap = useMemo(() => new Map(customers.map(c => [c.id, c])), [customers]);
    const supplierMap = useMemo(() => new Map(suppliers.map(s => [s.id, s])), [suppliers]);

    const coreAccounts = useMemo(() => resolveCoreAccountIds(accounts), [accounts]);
    const treasuryAccounts = useMemo(
        () =>
            accounts.filter(
                a =>
                    a.type === 'أصل' &&
                    (a.code === '1101' ||
                        a.code === '1102' ||
                        a.id === coreAccounts.cashId ||
                        a.id === coreAccounts.bankId ||
                        /صندوق|خزينة|بنك|مصرف/.test(a.name))
            ),
        [accounts, coreAccounts]
    );

    const voucherAppliedByInvoice = useMemo(() => computeVoucherAppliedByInvoice(vouchers), [vouchers]);

    const txCountByRef = useMemo(() => {
        const map = new Map<string, number>();
        for (const tx of transactions) {
            if (!tx.reference) continue;
            map.set(tx.reference, (map.get(tx.reference) || 0) + 1);
        }
        return map;
    }, [transactions]);

    const voucherCountByInv = useMemo(() => {
        const map = new Map<string, number>();
        for (const v of vouchers) {
            if (!v.linkedInvoiceId) continue;
            map.set(v.linkedInvoiceId, (map.get(v.linkedInvoiceId) || 0) + 1);
        }
        return map;
    }, [vouchers]);

    // Check cross-module integrity specifically relevant to Invoices & Stock/Vouchers linkage
    const fallbackSettings = useMemo<AppSettings>(
        () =>
            settings ?? {
                companyName: 'النظام',
                companyPhone: '',
                companyAddress: '',
                taxNumber: '',
                currencyCode: 'EGP',
                currencySymbol: 'ج.م',
                taxRate: 14,
                invoicePrefixSales: 'SINV',
                invoicePrefixPurchase: 'PINV',
                invoiceFooterNote: '',
                lowStockAlertEnabled: true,
                defaultWarehouseId: warehouses[0]?.id || '',
            },
        [settings, warehouses]
    );

    const integrityReport = useMemo(
        () =>
            auditSystemIntegrity({
                items,
                warehouses,
                transactions,
                suppliers,
                customers,
                purchaseInvoices,
                salesInvoices,
                accounts,
                journalEntries,
                vouchers,
                settings: fallbackSettings,
            }),
        [
            items,
            warehouses,
            transactions,
            suppliers,
            customers,
            purchaseInvoices,
            salesInvoices,
            accounts,
            journalEntries,
            vouchers,
            fallbackSettings,
        ]
    );

    const invoiceRelatedIssues = useMemo(
        () =>
            integrityReport.issues.filter(
                issue =>
                    issue.domain === 'invoices' ||
                    issue.id === 'tx_missing_invoice_links' ||
                    issue.id === 'vch_missing_inv'
            ),
        [integrityReport]
    );

    const handleRepairInvoiceLinks = () => {
        const { nextState, actions } = repairSystemIntegrity({
            items,
            warehouses,
            transactions,
            suppliers,
            customers,
            purchaseInvoices,
            salesInvoices,
            accounts,
            journalEntries,
            vouchers,
            settings: fallbackSettings,
        });

        setItems(nextState.items);
        setTransactions(nextState.transactions);
        setSalesInvoices(nextState.salesInvoices);
        setPurchaseInvoices(nextState.purchaseInvoices);
        if (setJournalEntries) setJournalEntries(nextState.journalEntries);
        if (setVouchers) setVouchers(nextState.vouchers);

        showStatus(
            'success',
            actions.length > 0
                ? `تمت مزامنة وإصلاح ربط الفواتير: ${actions.join(' | ')}`
                : 'الربط المخزني والمحاسبي لجميع الفواتير متطابق بالفعل.'
        );
    };

    const unifiedList = useMemo(() => {
        const buildRowMeta = (inv: SalesInvoice | PurchaseInvoice) => {
            const extras: string[] = [];
            const lineDiscountCount = inv.items.filter(l => (Number(l.discountPercent) || 0) > 0).length;
            if (lineDiscountCount > 0) extras.push(`خصم أصناف (${formatArabicNumber(lineDiscountCount)})`);
            if ((inv.discount ?? 0) > 0) extras.push('خصم إجمالي');
            if ((inv.expensesTotal ?? 0) > 0) extras.push('شحن ومصاريف');
            if ((inv.taxAmount ?? 0) > 0) {
                const rate = inv.taxRate ?? 14;
                extras.push(`ضريبة ${formatArabicPercent(rate, rate % 1 === 0 ? 0 : 1)}`);
            }
            return extras.join(' · ');
        };

        const salesMapped = salesInvoices.map(inv => {
            const customer = customerMap.get(inv.customerId);
            const status: InvoiceStatus = inv.status ?? 'مدفوعة';
            const paid = round2(getInvoicePaidAmount(inv));
            const whId = getInvoiceWarehouseId(inv, settings?.defaultWarehouseId, warehouses[0]?.id);
            return {
                kind: 'sales' as const,
                id: inv.id,
                date: inv.date,
                partyName: customer?.name || 'عميل نقدي',
                itemsCount: inv.items.length,
                totalQty: inv.items.reduce((s, l) => s + getLineBaseQuantity(l), 0),
                subtotal: round2(inv.subtotal ?? inv.items.reduce((s, l) => s + l.quantity * l.unitPrice, 0)),
                discount: round2(inv.discount ?? 0),
                taxAmount: round2(inv.taxAmount ?? 0),
                expensesTotal: round2(inv.expensesTotal ?? 0),
                total: round2(inv.total),
                paid,
                remaining: round2(getInvoiceRemaining(inv)),
                status,
                paymentMethod: inv.paymentMethod ?? 'نقدي',
                warehouseId: whId,
                warehouseName: warehouseMap.get(whId)?.name || 'المخزن الرئيسي',
                txCount: txCountByRef.get(inv.id) || 0,
                voucherCount: voucherCountByInv.get(inv.id) || 0,
                voucherSettled: round2(voucherAppliedByInvoice.get(inv.id) || 0),
                metaExtras: buildRowMeta(inv),
                itemSearchText: inv.items
                    .map(l => {
                        const it = itemMap.get(l.itemId);
                        return it ? `${it.name} ${it.sku}` : '';
                    })
                    .join(' '),
                notes: inv.notes || '',
                raw: inv,
            };
        });

        const purchaseMapped = purchaseInvoices.map(inv => {
            const supplier = supplierMap.get(inv.supplierId);
            const status: InvoiceStatus = inv.status ?? 'مدفوعة';
            const paid = round2(getInvoicePaidAmount(inv));
            const whId = getInvoiceWarehouseId(inv, settings?.defaultWarehouseId, warehouses[0]?.id);
            return {
                kind: 'purchase' as const,
                id: inv.id,
                date: inv.date,
                partyName: supplier?.name || 'مورد عام',
                itemsCount: inv.items.length,
                totalQty: inv.items.reduce((s, l) => s + getLineBaseQuantity(l), 0),
                subtotal: round2(inv.subtotal ?? inv.items.reduce((s, l) => s + l.quantity * l.unitPrice, 0)),
                discount: round2(inv.discount ?? 0),
                taxAmount: round2(inv.taxAmount ?? 0),
                expensesTotal: round2(inv.expensesTotal ?? 0),
                total: round2(inv.total),
                paid,
                remaining: round2(getInvoiceRemaining(inv)),
                status,
                paymentMethod: inv.paymentMethod ?? 'نقدي',
                warehouseId: whId,
                warehouseName: warehouseMap.get(whId)?.name || 'المخزن الرئيسي',
                txCount: txCountByRef.get(inv.id) || 0,
                voucherCount: voucherCountByInv.get(inv.id) || 0,
                voucherSettled: round2(voucherAppliedByInvoice.get(inv.id) || 0),
                metaExtras: buildRowMeta(inv),
                itemSearchText: inv.items
                    .map(l => {
                        const it = itemMap.get(l.itemId);
                        return it ? `${it.name} ${it.sku}` : '';
                    })
                    .join(' '),
                notes: inv.notes || '',
                raw: inv,
            };
        });

        return [...salesMapped, ...purchaseMapped].sort((a, b) => b.date.localeCompare(a.date));
    }, [
        salesInvoices,
        purchaseInvoices,
        customerMap,
        supplierMap,
        warehouseMap,
        itemMap,
        txCountByRef,
        voucherCountByInv,
        voucherAppliedByInvoice,
    ]);

    const scopedList = useMemo(() => {
        return unifiedList.filter(entry => {
            if (!canAccessSales && entry.kind === 'sales') return false;
            if (!canAccessPurchases && entry.kind === 'purchase') return false;
            if (hasWarehouseScope && entry.warehouseId && !permittedWarehouseIdsSet.has(entry.warehouseId)) {
                return false;
            }
            return true;
        });
    }, [unifiedList, canAccessSales, canAccessPurchases, hasWarehouseScope, permittedWarehouseIdsSet]);

    const filteredInvoices = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return scopedList.filter(entry => {
            if (typeFilter !== 'all' && entry.kind !== typeFilter) return false;
            if (statusFilter !== 'all' && entry.status !== statusFilter) return false;
            if (warehouseFilter !== 'all' && entry.warehouseId !== warehouseFilter) return false;
            if (paymentFilter !== 'all' && entry.paymentMethod !== paymentFilter) return false;
            if (dateFrom && entry.date < dateFrom) return false;
            if (dateTo && entry.date > dateTo) return false;
            if (q) {
                const hay = `${entry.id} ${entry.partyName} ${entry.itemSearchText} ${entry.notes}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }, [
        scopedList,
        typeFilter,
        statusFilter,
        warehouseFilter,
        paymentFilter,
        dateFrom,
        dateTo,
        searchQuery,
    ]);

    const metrics = useMemo(() => {
        const salesEntries = scopedList.filter(e => e.kind === 'sales');
        const purchaseEntries = scopedList.filter(e => e.kind === 'purchase');

        const salesTotal = round2(salesEntries.reduce((s, e) => s + e.total, 0));
        const salesCollected = round2(salesEntries.reduce((s, e) => s + e.paid, 0));
        const salesVat = round2(salesEntries.reduce((s, e) => s + e.taxAmount, 0));

        const purchaseTotal = round2(purchaseEntries.reduce((s, e) => s + e.total, 0));
        const purchasePaid = round2(purchaseEntries.reduce((s, e) => s + e.paid, 0));
        const purchaseVat = round2(purchaseEntries.reduce((s, e) => s + e.taxAmount, 0));

        const outstandingTotal = round2(scopedList.reduce((s, entry) => s + entry.remaining, 0));
        const openCount = scopedList.filter(entry => entry.remaining > 0.01).length;

        return {
            count: scopedList.length,
            salesCount: salesEntries.length,
            purchaseCount: purchaseEntries.length,
            salesTotal,
            salesCollected,
            salesVat,
            purchaseTotal,
            purchasePaid,
            purchaseVat,
            outstandingTotal,
            openCount,
        };
    }, [scopedList]);

    const handleOpenNewInvoice = (mode: 'sales' | 'purchase') => {
        setEditingRecord(null);
        setDuplicateRecord(null);
        setBuilderMode(mode);
        setIsBuilderOpen(true);
    };

    const handleOpenEditInvoice = (record: UnifiedInvoiceRecord) => {
        setPreviewRecord(null);
        setDuplicateRecord(null);
        setEditingRecord(record);
        setBuilderMode(record.kind);
        setIsBuilderOpen(true);
    };

    const handleOpenDuplicateInvoice = (record: UnifiedInvoiceRecord) => {
        setPreviewRecord(null);
        setEditingRecord(null);
        setDuplicateRecord(record);
        setBuilderMode(record.kind);
        setIsBuilderOpen(true);
    };

    const handleOpenPaymentModal = (record: UnifiedInvoiceRecord) => {
        const total = record.invoice.total;
        const paid = record.invoice.paidAmount ?? (record.invoice.status === 'مدفوعة' ? total : 0);
        const remaining = round2(Math.max(0, total - paid));
        if (remaining <= 0.01) {
            showStatus('error', `الفاتورة ${record.invoice.id} مسددة بالكامل بالفعل.`);
            return;
        }
        const inferredBank = record.invoice.paymentMethod === 'تحويل بنكي' || record.invoice.paymentMethod === 'بطاقة';
        const method: 'نقدي' | 'تحويل بنكي' = inferredBank ? 'تحويل بنكي' : 'نقدي';
        const defaultAcc = method === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId;

        setPaymentTarget(record);
        setPayAmount(String(remaining));
        setPayMethod(method);
        setPayAccountId(defaultAcc);
        setPayDate(new Date().toISOString().split('T')[0]);
        setPayNotes(
            record.kind === 'sales'
                ? `تحصيل من فاتورة المبيعات ${record.invoice.id}`
                : `سداد من فاتورة المشتريات ${record.invoice.id}`
        );
        setPayError('');
    };

    const handlePayMethodChange = (nextMethod: 'نقدي' | 'تحويل بنكي') => {
        setPayMethod(nextMethod);
        const preferred = nextMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId;
        if (preferred) setPayAccountId(preferred);
    };

    const handleSubmitPayment = (e: React.FormEvent) => {
        e.preventDefault();
        if (!paymentTarget) return;
        setPayError('');

        const inv = paymentTarget.invoice;
        const treasuryAccountId = payAccountId || (payMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId);
        const paymentValidation = validateUnifiedInvoicePayment({
            kind: paymentTarget.kind,
            invoice: inv,
            amount: payAmount,
            paymentDate: payDate,
            treasuryAccountId,
        });
        if (paymentValidation.ok === false) {
            setPayError(paymentValidation.error);
            return;
        }
        const amountNum = paymentValidation.amount;

        const result = buildInvoiceSettlementRecords({
            kind: paymentTarget.kind,
            invoice: inv,
            customers,
            suppliers,
            vouchers,
            accounts,
            journalEntries,
            amount: amountNum,
            paymentMethod: payMethod,
            treasuryAccountId: payAccountId || undefined,
            date: payDate,
            notes: payNotes,
        });

        if (result.alreadyPaid || result.paidDelta <= 0) {
            setPayError('الفاتورة مسددة بالكامل بالفعل.');
            return;
        }

        if (result.newJournalEntry && setJournalEntries) {
            setJournalEntries(prev => [...prev, result.newJournalEntry!]);
        }
        if (result.newVoucher && setVouchers) {
            setVouchers(prev => [result.newVoucher!, ...prev]);
        }

        if (paymentTarget.kind === 'sales') {
            setSalesInvoices(prev =>
                prev.map(item =>
                    item.id === inv.id
                        ? { ...item, status: result.newStatus, paidAmount: result.newPaidTotal }
                        : item
                )
            );
        } else {
            setPurchaseInvoices(prev =>
                prev.map(item =>
                    item.id === inv.id
                        ? { ...item, status: result.newStatus, paidAmount: result.newPaidTotal }
                        : item
                )
            );
        }

        setPreviewRecord(prev =>
            prev && prev.invoice.id === inv.id
                ? ({
                      ...prev,
                      invoice: { ...prev.invoice, status: result.newStatus, paidAmount: result.newPaidTotal },
                  } as UnifiedInvoiceRecord)
                : prev
        );

        const targetId = inv.id;
        setPaymentTarget(null);
        showStatus(
            'success',
            `تم ${paymentTarget.kind === 'sales' ? 'تحصيل' : 'سداد'} مبلغ ${formatMoney(result.paidDelta)} ${currencySymbol} للفاتورة ${toArabicDigits(targetId)}${
                result.newVoucher ? ` وإصدار السند ${toArabicDigits(result.newVoucher.voucherNumber)}` : ''
            }.`
        );
    };

    const handleMarkPaid = (record: UnifiedInvoiceRecord) => {
        const result = buildInvoiceSettlementRecords({
            kind: record.kind,
            invoice: record.invoice,
            customers,
            suppliers,
            vouchers,
            accounts,
            journalEntries,
        });
        if (result.alreadyPaid) return;

        if (result.newJournalEntry && setJournalEntries) {
            setJournalEntries(prev => [...prev, result.newJournalEntry!]);
        }
        if (result.newVoucher && setVouchers) {
            setVouchers(prev => [result.newVoucher!, ...prev]);
        }

        if (record.kind === 'sales') {
            setSalesInvoices(prev =>
                prev.map(inv =>
                    inv.id === record.invoice.id ? { ...inv, status: 'مدفوعة', paidAmount: inv.total } : inv
                )
            );
        } else {
            setPurchaseInvoices(prev =>
                prev.map(inv =>
                    inv.id === record.invoice.id ? { ...inv, status: 'مدفوعة', paidAmount: inv.total } : inv
                )
            );
        }
        setPreviewRecord(prev => {
            if (!prev || prev.invoice.id !== record.invoice.id) return prev;
            return {
                ...prev,
                invoice: { ...prev.invoice, status: 'مدفوعة', paidAmount: prev.invoice.total },
            } as UnifiedInvoiceRecord;
        });

        showStatus(
            'success',
            result.newVoucher
                ? `تم سداد الفاتورة ${toArabicDigits(record.invoice.id)} بالكامل وإصدار السند المالي ${toArabicDigits(result.newVoucher.voucherNumber)}.`
                : `تم تأكيد سداد الفاتورة ${toArabicDigits(record.invoice.id)} بالكامل.`
        );
    };

    const handleDeleteInvoice = (kind: 'sales' | 'purchase', id: string) => {
        const deleteReason = getInvoiceDeleteBlockReason({
            kind,
            invoiceId: id,
            salesInvoices,
            purchaseInvoices,
            vouchers,
        });
        if (deleteReason) {
            setConfirmDeleteId(null);
            showStatus('error', `${toArabicDigits(id)}: ${deleteReason}`);
            return;
        }

        const targetInv =
            kind === 'sales'
                ? salesInvoices.find(inv => inv.id === id)
                : purchaseInvoices.find(inv => inv.id === id);

        if (!targetInv) {
            setConfirmDeleteId(null);
            return;
        }

        const whId = targetInv.warehouseId || settings?.defaultWarehouseId || warehouses[0]?.id || '';
        const qtyByItem: Record<string, number> = {};
        for (const line of targetInv.items) {
            qtyByItem[line.itemId] = (qtyByItem[line.itemId] || 0) + getLineBaseQuantity(line);
        }

        if (kind === 'purchase' && whId) {
            for (const [itemId, qty] of Object.entries(qtyByItem)) {
                const item = items.find(i => i.id === itemId);
                const avail = item?.stock[whId] ?? 0;
                if (item && avail < qty) {
                    setConfirmDeleteId(null);
                    showStatus(
                        'error',
                        `تعذر حذف فاتورة المشتريات ${toArabicDigits(id)} لأن الصنف "${item.name}" تم صرف جزء منه (المتاح حالياً: ${formatArabicNumber(avail)}، المورد بالفاتورة: ${formatArabicNumber(qty)}).`
                    );
                    return;
                }
            }
        }

        if (whId && Object.keys(qtyByItem).length > 0) {
            setItems(prevItems =>
                prevItems.map(item => {
                    const qty = qtyByItem[item.id];
                    if (!qty) return item;
                    const current = Math.max(0, Number(item.stock[whId] ?? 0));
                    const nextQty = kind === 'sales' ? current + qty : Math.max(0, current - qty);
                    return {
                        ...item,
                        stock: {
                            ...item.stock,
                            [whId]: nextQty,
                        },
                    };
                })
            );
        }

        setTransactions(prev => prev.filter(tx => tx.reference !== id));

        if (kind === 'sales') {
            setSalesInvoices(prev => prev.filter(inv => inv.id !== id));
        } else {
            setPurchaseInvoices(prev => prev.filter(inv => inv.id !== id));
        }

        if (previewRecord?.invoice.id === id) {
            setPreviewRecord(null);
        }
        setConfirmDeleteId(null);
        showStatus('success', `تم حذف الفاتورة ${id} وعكس حركاتها المخزنية بنجاح.`);
    };

    const handleExportCsv = () => {
        const headers = [
            'رقم الفاتورة',
            'النوع',
            'التاريخ',
            'العميل / المورد',
            'المستودع',
            'طريقة الدفع',
            'الحالة',
            'المجموع الفرعي',
            'الخصم',
            'الضريبة',
            'المصاريف الإضافية',
            'الإجمالي',
            'المدفوع',
            'المتبقي',
            'السندات المرتبطة',
        ];
        const rows = filteredInvoices.map(inv => [
            inv.id,
            inv.kind === 'sales' ? 'مبيعات' : 'مشتريات',
            inv.date,
            inv.partyName,
            inv.warehouseName,
            inv.paymentMethod,
            inv.status,
            inv.subtotal.toFixed(2),
            inv.discount.toFixed(2),
            inv.taxAmount.toFixed(2),
            inv.expensesTotal.toFixed(2),
            inv.total.toFixed(2),
            inv.paid.toFixed(2),
            inv.remaining.toFixed(2),
            String(inv.voucherCount),
        ]);
        const csvContent =
            '\uFEFF' + [headers, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `invoices_${new Date().toISOString().split('T')[0]}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const handleExportExcel = () => {
        if (filteredInvoices.length === 0) return;

        const summaryHeaders = [
            'رقم الفاتورة',
            'النوع',
            'التاريخ',
            'العميل / المورد',
            'المستودع',
            'طريقة الدفع',
            'الحالة',
            `المجموع الفرعي (${currencySymbol})`,
            `الخصم (${currencySymbol})`,
            `الضريبة (${currencySymbol})`,
            `المصاريف الإضافية (${currencySymbol})`,
            `الإجمالي (${currencySymbol})`,
            `المدفوع (${currencySymbol})`,
            `المتبقي (${currencySymbol})`,
            'السندات المرتبطة',
        ];

        let sumSubtotal = 0;
        let sumDiscount = 0;
        let sumTax = 0;
        let sumExpenses = 0;
        let sumTotal = 0;
        let sumPaid = 0;
        let sumRemaining = 0;

        const summaryRows: ExcelCellInput[][] = filteredInvoices.map(inv => {
            sumSubtotal = round2(sumSubtotal + inv.subtotal);
            sumDiscount = round2(sumDiscount + inv.discount);
            sumTax = round2(sumTax + inv.taxAmount);
            sumExpenses = round2(sumExpenses + inv.expensesTotal);
            sumTotal = round2(sumTotal + inv.total);
            sumPaid = round2(sumPaid + inv.paid);
            sumRemaining = round2(sumRemaining + inv.remaining);
            return [
                inv.id,
                inv.kind === 'sales' ? 'مبيعات' : 'مشتريات',
                inv.date,
                inv.partyName,
                inv.warehouseName,
                inv.paymentMethod,
                inv.status,
                round2(inv.subtotal),
                round2(inv.discount),
                round2(inv.taxAmount),
                round2(inv.expensesTotal),
                round2(inv.total),
                round2(inv.paid),
                round2(inv.remaining),
                inv.voucherCount,
            ];
        });

        const summaryTotals: ExcelCellInput[] = [
            'الإجمالي',
            `${filteredInvoices.length} فاتورة`,
            '',
            '',
            '',
            '',
            '',
            sumSubtotal,
            sumDiscount,
            sumTax,
            sumExpenses,
            sumTotal,
            sumPaid,
            sumRemaining,
            '',
        ];

        const lineHeaders = [
            'رقم الفاتورة',
            'النوع',
            'التاريخ',
            'العميل / المورد',
            'SKU',
            'اسم الصنف',
            'الكمية',
            'الوحدة',
            `الكمية بالوحدة الأساسية`,
            `سعر الوحدة (${currencySymbol})`,
            `الإجمالي (${currencySymbol})`,
        ];
        const lineRows: ExcelCellInput[][] = [];
        for (const inv of filteredInvoices) {
            const rawLines = inv.invoice.items || [];
            for (const line of rawLines) {
                const it = itemMap.get(line.itemId);
                lineRows.push([
                    inv.id,
                    inv.kind === 'sales' ? 'مبيعات' : 'مشتريات',
                    inv.date,
                    inv.partyName,
                    it?.sku || '',
                    it?.name || line.itemId,
                    line.quantity,
                    line.unitName || it?.baseUnitName || 'قطعة',
                    getLineBaseQuantity(line),
                    round2(line.unitPrice),
                    round2(line.quantity * line.unitPrice),
                ]);
            }
        }

        exportWorkbookToXlsx({
            fileName: `invoices_${new Date().toISOString().split('T')[0]}`,
            sheets: [
                {
                    name: 'ملخص الفواتير',
                    title: 'سجل فواتير المبيعات والمشتريات',
                    subtitle: `عدد الفواتير: ${filteredInvoices.length} · تاريخ التصدير: ${new Date().toISOString().split('T')[0]}`,
                    headers: summaryHeaders,
                    rows: summaryRows,
                    totalsRow: summaryTotals,
                },
                {
                    name: 'بنود الفواتير',
                    title: 'تفاصيل أصناف وبنود الفواتير',
                    headers: lineHeaders,
                    rows: lineRows,
                },
            ],
        });
        showStatus('success', `تم تصدير ${formatArabicNumber(filteredInvoices.length)} فاتورة مع تفاصيل البنود إلى Excel (.xlsx).`);
    };

    const hasActiveFilters =
        typeFilter !== 'all' ||
        statusFilter !== 'all' ||
        warehouseFilter !== 'all' ||
        paymentFilter !== 'all' ||
        searchQuery !== '' ||
        dateFrom !== '' ||
        dateTo !== '';

    const resetFilters = () => {
        setTypeFilter('all');
        setStatusFilter('all');
        setWarehouseFilter('all');
        setPaymentFilter('all');
        setSearchQuery('');
        setDateFrom('');
        setDateTo('');
    };

    return (
        <div className="space-y-6">
            {/* Header & Primary Actions */}
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">إدارة الفواتير</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        إصدار وتعديل ومتابعة وطباعة فواتير المبيعات والمشتريات وربطها بالمستودعات والسندات والحسابات
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <button
                        type="button"
                        onClick={handleExportExcel}
                        disabled={filteredInvoices.length === 0}
                        className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير Excel
                    </button>
                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={filteredInvoices.length === 0}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200 border border-gray-700 font-medium py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير CSV
                    </button>
                    {canAccessPurchases && (
                        <button
                            type="button"
                            onClick={() => handleOpenNewInvoice('purchase')}
                            className="inline-flex items-center gap-2 bg-gray-700 hover:bg-gray-600 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                        >
                            <PlusIcon className="w-4 h-4" />
                            فاتورة مشتريات
                        </button>
                    )}
                    {canAccessSales && (
                        <button
                            type="button"
                            onClick={() => handleOpenNewInvoice('sales')}
                            className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                        >
                            <PlusIcon className="w-4 h-4" />
                            فاتورة مبيعات جديدة
                        </button>
                    )}
                </div>
            </div>

            {statusBanner && (
                <div
                    className={`p-3.5 rounded-xl border text-sm flex items-center gap-2.5 ${
                        statusBanner.type === 'success'
                            ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                            : 'bg-red-950/50 border-red-500/40 text-red-300'
                    }`}
                >
                    {statusBanner.type === 'success' && <CheckCircleIcon className="w-5 h-5 text-emerald-400 shrink-0" />}
                    <span>{statusBanner.text}</span>
                </div>
            )}

            {/* Actionable Cross-Module Integrity Notice (shown only when a sync gap exists) */}
            {invoiceRelatedIssues.length > 0 && (
                <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-950/30 flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div className="space-y-1">
                        <p className="text-sm font-semibold text-amber-300">
                            تنبيه تكامل البيانات والربط ({formatArabicNumber(invoiceRelatedIssues.length)})
                        </p>
                        <ul className="text-xs text-amber-200/90 space-y-0.5 list-disc list-inside">
                            {invoiceRelatedIssues.map(issue => (
                                <li key={issue.id}>
                                    <span className="font-semibold">{issue.title}:</span> {issue.details}
                                </li>
                            ))}
                        </ul>
                    </div>
                    {invoiceRelatedIssues.some(i => i.autoRepairable) && (
                        <button
                            type="button"
                            onClick={handleRepairInvoiceLinks}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                        >
                            <ArrowPathIcon className="w-4 h-4" />
                            مزامنة وإصلاح الربط التلقائي
                        </button>
                    )}
                </div>
            )}

            {/* Single-Elevation Summary Strip */}
            <div
                className={`grid grid-cols-1 sm:grid-cols-2 ${
                    canAccessSales && canAccessPurchases ? 'lg:grid-cols-4' : 'lg:grid-cols-3'
                } gap-4`}
            >
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الفواتير المسجلة</p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatArabicNumber(metrics.count)}
                    </p>
                    <p className="text-xs text-gray-400 mt-1.5 font-mono tabular-nums">
                        {canAccessSales ? `${formatArabicNumber(metrics.salesCount)} مبيعات` : ''}
                        {canAccessSales && canAccessPurchases ? ' · ' : ''}
                        {canAccessPurchases ? `${formatArabicNumber(metrics.purchaseCount)} مشتريات` : ''}
                    </p>
                </div>
                {canAccessSales && (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">إجمالي فواتير المبيعات</p>
                        <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                            {formatMoney(metrics.salesTotal)} {currencySymbol}
                        </p>
                        <p className="text-xs text-gray-400 mt-1.5 font-mono tabular-nums">
                            محصل: {formatMoney(metrics.salesCollected)} · ضريبة: {formatMoney(metrics.salesVat)}
                        </p>
                    </div>
                )}
                {canAccessPurchases && (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">إجمالي فواتير المشتريات</p>
                        <p className="text-2xl font-bold text-indigo-400 font-mono tabular-nums mt-2">
                            {formatMoney(metrics.purchaseTotal)} {currencySymbol}
                        </p>
                        <p className="text-xs text-gray-400 mt-1.5 font-mono tabular-nums">
                            مسدد: {formatMoney(metrics.purchasePaid)} · ضريبة: {formatMoney(metrics.purchaseVat)}
                        </p>
                    </div>
                )}
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">مبالغ آجلة / قيد التسوية</p>
                    <p className="text-2xl font-bold text-amber-400 font-mono tabular-nums mt-2">
                        {formatMoney(metrics.outstandingTotal)} {currencySymbol}
                    </p>
                    <p className="text-xs text-gray-400 mt-1.5 font-mono tabular-nums">
                        {formatArabicNumber(metrics.openCount)} فاتورة مفتوحة (جزئية / آجلة)
                    </p>
                </div>
            </div>

            {/* Filter & Search Toolbar */}
            <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 space-y-3">
                <div className="flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                        {/* Type Filter Tabs */}
                        {(canAccessSales || canAccessPurchases) && (
                            <div className="inline-flex bg-gray-900 p-1 rounded-lg border border-gray-700/70">
                                {(
                                    [
                                        ...(canAccessSales && canAccessPurchases ? [{ id: 'all' as const, label: 'الكل' }] : []),
                                        ...(canAccessSales ? [{ id: 'sales' as const, label: 'المبيعات' }] : []),
                                        ...(canAccessPurchases ? [{ id: 'purchase' as const, label: 'المشتريات' }] : []),
                                    ]
                                ).map(tab => (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => setTypeFilter(tab.id)}
                                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                            typeFilter === tab.id ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                                        }`}
                                    >
                                        {tab.label}
                                    </button>
                                ))}
                            </div>
                        )}

                        {/* Status Filter Tabs */}
                        <div className="inline-flex bg-gray-900 p-1 rounded-lg border border-gray-700/70">
                            {(
                                [
                                    { id: 'all', label: 'جميع الحالات' },
                                    { id: 'مدفوعة', label: 'مدفوعة' },
                                    { id: 'جزئية', label: 'جزئية' },
                                    { id: 'آجلة', label: 'آجلة' },
                                ] as const
                            ).map(tab => (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setStatusFilter(tab.id)}
                                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                        statusFilter === tab.id ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    {tab.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                        <select
                            value={warehouseFilter}
                            onChange={e => setWarehouseFilter(e.target.value)}
                            aria-label="تصفية حسب المستودع"
                            className="bg-gray-900 text-gray-200 px-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        >
                            <option value="all">
                                {hasWarehouseScope ? 'المستودعات المصرح بها' : 'جميع المستودعات'}
                            </option>
                            {permittedWarehouses.map(wh => (
                                <option key={wh.id} value={wh.id}>
                                    {wh.name}
                                </option>
                            ))}
                        </select>

                        <select
                            value={paymentFilter}
                            onChange={e => setPaymentFilter(e.target.value as PaymentFilter)}
                            aria-label="تصفية حسب طريقة الدفع"
                            className="bg-gray-900 text-gray-200 px-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        >
                            <option value="all">جميع طرق الدفع</option>
                            <option value="نقدي">نقدي</option>
                            <option value="تحويل بنكي">تحويل بنكي</option>
                            <option value="بطاقة">بطاقة</option>
                            <option value="آجل">آجل</option>
                        </select>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-gray-700/50">
                    <div className="relative flex-1 min-w-[230px]">
                        <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            type="text"
                            placeholder="بحث برقم الفاتورة، العميل/المورد، اسم الصنف، SKU، أو الملاحظات..."
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                        />
                    </div>
                    <input
                        type="date"
                        value={dateFrom}
                        onChange={e => setDateFrom(e.target.value)}
                        aria-label="من تاريخ"
                        className="bg-gray-900 text-gray-200 px-3 py-2 rounded-lg border border-gray-700 text-xs font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                    <span className="text-gray-500 text-xs">إلى</span>
                    <input
                        type="date"
                        value={dateTo}
                        onChange={e => setDateTo(e.target.value)}
                        aria-label="إلى تاريخ"
                        className="bg-gray-900 text-gray-200 px-3 py-2 rounded-lg border border-gray-700 text-xs font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                    {hasActiveFilters && (
                        <button
                            type="button"
                            onClick={resetFilters}
                            className="px-3 py-2 text-xs font-medium text-gray-300 hover:text-white bg-gray-700/60 hover:bg-gray-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
                        >
                            مسح الفلاتر
                        </button>
                    )}
                </div>
            </div>

            {/* Invoices Table */}
            <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                {filteredInvoices.length === 0 ? (
                    <div className="py-16 px-6 text-center space-y-4">
                        <div className="inline-flex p-3 rounded-xl bg-gray-900 text-gray-400 border border-gray-700">
                            <DocumentTextIcon className="w-7 h-7" />
                        </div>
                        <div className="space-y-1">
                            <p className="text-white font-semibold text-base">
                                {hasActiveFilters ? 'لا توجد فواتير مطابقة لمعايير البحث' : 'لا توجد فواتير مسجلة حتى الآن'}
                            </p>
                            <p className="text-gray-400 text-sm">
                                {hasActiveFilters
                                    ? 'جرب تعديل الفلاتر أو مسح البحث لعرض جميع الفواتير.'
                                    : 'ابدأ بإصدار أول فاتورة مبيعات أو مشتريات لتتبع الحركة المالية والمخزنية.'}
                            </p>
                        </div>
                        <div>
                            {hasActiveFilters ? (
                                <button
                                    type="button"
                                    onClick={resetFilters}
                                    className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                                >
                                    إعادة ضبط البحث
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => handleOpenNewInvoice('sales')}
                                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                                >
                                    <PlusIcon className="w-4 h-4" />
                                    إصدار أول فاتورة
                                </button>
                            )}
                        </div>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                            <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                <tr>
                                    <th className="py-3.5 px-4 font-medium">رقم الفاتورة</th>
                                    <th className="py-3.5 px-4 font-medium">النوع والربط المخزني</th>
                                    <th className="py-3.5 px-4 font-medium">العميل / المورد</th>
                                    <th className="py-3.5 px-4 font-medium">البنود والخصم والضريبة</th>
                                    <th className="py-3.5 px-4 font-medium">الحالة</th>
                                    <th className="py-3.5 px-4 font-medium text-left">الإجمالي</th>
                                    <th className="py-3.5 px-4 font-medium text-left">المتبقي والدفعات</th>
                                    <th className="py-3.5 px-4 font-medium text-center">إجراءات</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-700/70">
                                {filteredInvoices.map(entry => {
                                    const isConfirming = confirmDeleteId === entry.id;
                                    const record: UnifiedInvoiceRecord =
                                        entry.kind === 'sales'
                                            ? { kind: 'sales', invoice: entry.raw as SalesInvoice }
                                            : { kind: 'purchase', invoice: entry.raw as PurchaseInvoice };
                                    return (
                                        <tr
                                            key={`${entry.kind}-${entry.id}`}
                                            className="hover:bg-gray-700/30 transition-colors"
                                        >
                                            <td className="py-3.5 px-4 font-mono tabular-nums font-semibold text-indigo-300 whitespace-nowrap">
                                                <button
                                                    type="button"
                                                    onClick={() => setPreviewRecord(record)}
                                                    className="hover:underline text-right"
                                                >
                                                    {toArabicDigits(entry.id)}
                                                </button>
                                            </td>
                                            <td className="py-3.5 px-4">
                                                <div className="font-medium text-white">
                                                    {entry.kind === 'sales' ? 'فاتورة مبيعات' : 'فاتورة مشتريات'}
                                                </div>
                                                <div className="text-xs text-gray-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                                                    <span className="font-mono tabular-nums">{toArabicDigits(entry.date)}</span>
                                                    <span aria-hidden="true">·</span>
                                                    <span>{entry.warehouseName}</span>
                                                    <span aria-hidden="true">·</span>
                                                    <span>{entry.paymentMethod}</span>
                                                    {entry.txCount > 0 && (
                                                        <>
                                                            <span aria-hidden="true">·</span>
                                                            <span className="text-gray-300 font-mono tabular-nums">
                                                                {formatArabicNumber(entry.txCount)} {entry.kind === 'sales' ? 'إذن صرف' : 'إذن إضافة'}
                                                            </span>
                                                        </>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="py-3.5 px-4 font-medium text-gray-200">{entry.partyName}</td>
                                            <td className="py-3.5 px-4">
                                                <div className="font-mono tabular-nums text-gray-200">
                                                    {formatArabicNumber(entry.itemsCount)} بند ({formatArabicNumber(entry.totalQty)} قطعة)
                                                </div>
                                                {entry.metaExtras && (
                                                    <div className="text-[11px] text-gray-400 mt-0.5">{entry.metaExtras}</div>
                                                )}
                                            </td>
                                            <td className="py-3.5 px-4 whitespace-nowrap">
                                                <span
                                                    className={`font-medium text-xs ${
                                                        entry.status === 'مدفوعة'
                                                            ? 'text-emerald-400'
                                                            : entry.status === 'جزئية'
                                                            ? 'text-amber-400'
                                                            : 'text-red-400'
                                                    }`}
                                                >
                                                    {entry.status}
                                                </span>
                                            </td>
                                            <td className="py-3.5 px-4 text-left font-mono tabular-nums font-semibold text-white whitespace-nowrap">
                                                {formatMoney(entry.total)} {currencySymbol}
                                            </td>
                                            <td className="py-3.5 px-4 text-left whitespace-nowrap">
                                                <div
                                                    className={`font-mono tabular-nums ${
                                                        entry.remaining > 0.01 ? 'text-amber-400 font-medium' : 'text-gray-500'
                                                    }`}
                                                >
                                                    {formatMoney(entry.remaining)} {currencySymbol}
                                                </div>
                                                {entry.voucherCount > 0 && (
                                                    <div className="text-[11px] text-indigo-300 font-mono tabular-nums mt-0.5">
                                                        {formatArabicNumber(entry.voucherCount)} سند ({formatMoney(entry.voucherSettled)})
                                                    </div>
                                                )}
                                            </td>
                                            <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                                {isConfirming ? (
                                                    <div className="inline-flex items-center gap-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeleteInvoice(entry.kind, entry.id)}
                                                            className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                                                        >
                                                            تأكيد
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setConfirmDeleteId(null)}
                                                            className="px-2.5 py-1 rounded bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs"
                                                        >
                                                            إلغاء
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <div className="inline-flex items-center gap-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => setPreviewRecord(record)}
                                                            className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                            title="معاينة وطباعة"
                                                        >
                                                            <EyeIcon className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleOpenEditInvoice(record)}
                                                            className="p-1.5 rounded-md bg-gray-700/70 hover:bg-amber-600 text-gray-300 hover:text-white transition-colors"
                                                            title="تعديل الفاتورة"
                                                        >
                                                            <PencilIcon className="w-4 h-4" />
                                                        </button>
                                                        {entry.remaining > 0.01 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleOpenPaymentModal(record)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-emerald-600 text-gray-300 hover:text-white transition-colors"
                                                                title="تسجيل دفعة / سداد"
                                                            >
                                                                <BanknotesIcon className="w-4 h-4" />
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={() => handleOpenDuplicateInvoice(record)}
                                                            className="p-1.5 rounded-md bg-gray-700/70 hover:bg-gray-600 text-gray-300 hover:text-white transition-colors"
                                                            title="تكرار الفاتورة"
                                                        >
                                                            <ArrowPathIcon className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setConfirmDeleteId(entry.id)}
                                                            className="p-1.5 rounded-md bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
                                                            title="حذف الفاتورة"
                                                        >
                                                            <TrashIcon className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Settlement / Partial Payment Modal */}
            <Modal
                isOpen={!!paymentTarget}
                onClose={() => setPaymentTarget(null)}
                size="md"
                title={
                    paymentTarget
                        ? paymentTarget.kind === 'sales'
                            ? `تحصيل دفعة فاتورة مبيعات — ${toArabicDigits(paymentTarget.invoice.id)}`
                            : `سداد دفعة فاتورة مشتريات — ${toArabicDigits(paymentTarget.invoice.id)}`
                        : 'تسجيل دفعة'
                }
                subtitle="يُنشأ سند مالي مرتبط بالفاتورة ويُرحّل قيد محاسبي متوازن تلقائياً"
            >
                {paymentTarget && (
                    <form onSubmit={handleSubmitPayment} className="space-y-4">
                        {payError && (
                            <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                                {payError}
                            </div>
                        )}

                        <div className="grid grid-cols-3 gap-3 p-3.5 rounded-lg bg-gray-900/70 border border-gray-700 text-xs">
                            <div>
                                <p className="text-gray-400">إجمالي الفاتورة</p>
                                <p className="font-mono tabular-nums font-semibold text-white mt-1">
                                    {formatMoney(paymentTarget.invoice.total)} {currencySymbol}
                                </p>
                            </div>
                            <div>
                                <p className="text-gray-400">المدفوع سابقاً</p>
                                <p className="font-mono tabular-nums font-semibold text-emerald-400 mt-1">
                                    {formatMoney(
                                        paymentTarget.invoice.paidAmount ??
                                            (paymentTarget.invoice.status === 'مدفوعة' ? paymentTarget.invoice.total : 0)
                                    )}{' '}
                                    {currencySymbol}
                                </p>
                            </div>
                            <div>
                                <p className="text-gray-400">المتبقي للسداد</p>
                                <p className="font-mono tabular-nums font-bold text-amber-400 mt-1">
                                    {formatMoney(
                                        Math.max(
                                            0,
                                            paymentTarget.invoice.total -
                                                (paymentTarget.invoice.paidAmount ??
                                                    (paymentTarget.invoice.status === 'مدفوعة'
                                                        ? paymentTarget.invoice.total
                                                        : 0))
                                        )
                                    )}{' '}
                                    {currencySymbol}
                                </p>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                    المبلغ ({currencySymbol})
                                </label>
                                <ArabicNumberInput
                                    min={0.01}
                                    step={0.01}
                                    allowEmpty={true}
                                    required
                                    value={payAmount}
                                    onTextChange={val => setPayAmount(val)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">تاريخ الدفعة</label>
                                <input
                                    type="date"
                                    required
                                    value={payDate}
                                    onChange={e => setPayDate(e.target.value)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 font-mono tabular-nums text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">طريقة الدفع</label>
                                <select
                                    value={payMethod}
                                    onChange={e => handlePayMethodChange(e.target.value as 'نقدي' | 'تحويل بنكي')}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                >
                                    <option value="نقدي">نقدي</option>
                                    <option value="تحويل بنكي">تحويل بنكي</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                    حساب الخزينة / البنك
                                </label>
                                <select
                                    value={payAccountId}
                                    onChange={e => setPayAccountId(e.target.value)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                >
                                    {treasuryAccounts.length === 0 ? (
                                        <option value="">الحساب الافتراضي</option>
                                    ) : (
                                        treasuryAccounts.map(acc => (
                                            <option key={acc.id} value={acc.id}>
                                                {acc.code ? `${toArabicDigits(acc.code)} - ` : ''}
                                                {acc.name}
                                            </option>
                                        ))
                                    )}
                                </select>
                            </div>
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-400 mb-1.5">ملاحظات السند</label>
                            <input
                                type="text"
                                value={payNotes}
                                onChange={e => setPayNotes(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div className="flex justify-end gap-3 pt-3 border-t border-gray-700">
                            <button
                                type="button"
                                onClick={() => setPaymentTarget(null)}
                                className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-semibold transition-colors"
                            >
                                إلغاء
                            </button>
                            <button
                                type="submit"
                                className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors"
                            >
                                تأكيد وحفظ السند
                            </button>
                        </div>
                    </form>
                )}
            </Modal>

            <InvoiceBuilderModal
                isOpen={isBuilderOpen}
                onClose={() => {
                    setIsBuilderOpen(false);
                    setEditingRecord(null);
                    setDuplicateRecord(null);
                }}
                mode={builderMode}
                onModeChange={setBuilderMode}
                allowModeSwitch={true}
                items={items}
                setItems={setItems}
                warehouses={warehouses}
                customers={customers}
                suppliers={suppliers}
                setSalesInvoices={setSalesInvoices}
                setPurchaseInvoices={setPurchaseInvoices}
                setTransactions={setTransactions}
                vouchers={vouchers}
                salesInvoices={salesInvoices}
                purchaseInvoices={purchaseInvoices}
                settings={settings}
                allowedWarehouseIds={allowedWarehouseIds}
                canViewCosts={canViewCosts}
                currentUserName={currentUserName}
                existingInvoiceIds={[...salesInvoices.map(i => i.id), ...purchaseInvoices.map(i => i.id)]}
                editingInvoice={editingRecord}
                duplicateInvoice={duplicateRecord}
                onCreated={invId => showStatus('success', `تم إصدار الفاتورة ${toArabicDigits(invId)} وترحيل حركتها المخزنية.`)}
                onUpdated={invId => showStatus('success', `تم تحديث الفاتورة ${toArabicDigits(invId)} ومزامنة المخزون والحركات.`)}
            />

            <InvoicePreviewModal
                record={previewRecord}
                onClose={() => setPreviewRecord(null)}
                items={items}
                warehouses={warehouses}
                customers={customers}
                suppliers={suppliers}
                transactions={transactions}
                vouchers={vouchers}
                onMarkPaid={handleMarkPaid}
                onRecordPayment={handleOpenPaymentModal}
                onEdit={handleOpenEditInvoice}
                onDuplicate={handleOpenDuplicateInvoice}
                settings={settings}
            />
        </div>
    );
};

export default Invoices;
