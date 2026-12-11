import React, { useCallback, useMemo, useRef, useState } from 'react';
import type {
    Account,
    AppSettings,
    Customer,
    InvoiceItem,
    InvoiceStatus,
    Item,
    JournalEntry,
    PurchaseInvoice,
    SalesInvoice,
    Supplier,
    Transaction,
    Voucher,
    Warehouse,
} from '../types.ts';
import {
    buildInvoiceSettlementRecords,
    computeCustomerBalances,
    computeVoucherAppliedByInvoice,
    getCheckSettled,
    getNextJournalId,
    getNextVoucherNumber,
    resolveCoreAccountIds,
    round2,
} from '../utils/erpIntegrity.ts';
import Modal, { ConfirmModal } from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import {
    formatArabicAmount,
    formatArabicNumber,
    formatArabicPercent,
    toArabicDigits,
} from '../utils/arabicNumbers.ts';
import {
    buildSalesStockWatchlist,
    evaluateSalesInvoiceDraftAlerts,
    type SalesCatalogStockAlert,
    type SalesLineStockAlert,
} from '../utils/reorderAlerts.ts';
import { getAllowedWarehousesForUser } from '../utils/rbac.ts';
import { collectPricingLevelNames } from '../utils/pricing.ts';
import { getLineBaseQuantity } from '../utils/units.ts';
import {
    getCustomerDeleteBlockReason,
    normalizeCustomerEmail,
    validateCustomerFields,
    validateSalesCollection,
} from '../utils/sales.ts';
import InvoiceBuilderModal, { type EditableInvoiceRecord } from './InvoiceBuilderModal.tsx';
import InvoicePreviewModal, { type UnifiedInvoiceRecord } from './InvoicePreviewModal.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { TablePrintPayload } from './print/PrintableDocuments.tsx';
import { resolvePrintSettings } from '../utils/printService.ts';
import { exportTableToXlsx, exportWorkbookToXlsx } from '../utils/excelExport.ts';
import {
    ArrowDownTrayIcon,
    BanknotesIcon,
    BellIcon,
    CheckCircleIcon,
    DocumentTextIcon,
    EyeIcon,
    MagnifyingGlassIcon,
    PencilIcon,
    PlusIcon,
    PrinterIcon,
    TrashIcon,
    XMarkIcon,
} from './icons/Icons.tsx';

interface SalesProps {
    customers: Customer[];
    setCustomers: React.Dispatch<React.SetStateAction<Customer[]>>;
    salesInvoices: SalesInvoice[];
    setSalesInvoices: React.Dispatch<React.SetStateAction<SalesInvoice[]>>;
    items: Item[];
    setItems: React.Dispatch<React.SetStateAction<Item[]>>;
    warehouses: Warehouse[];
    transactions?: Transaction[];
    setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
    vouchers?: Voucher[];
    setVouchers?: React.Dispatch<React.SetStateAction<Voucher[]>>;
    accounts?: Account[];
    journalEntries?: JournalEntry[];
    setJournalEntries?: React.Dispatch<React.SetStateAction<JournalEntry[]>>;
    settings?: AppSettings;
    canViewCosts?: boolean;
    allowedWarehouseIds?: string[];
    currentUserName?: string;
}

type WorkspaceTab = 'invoices' | 'customers' | 'analytics';
type CustomerFilterMode = 'all' | 'active' | 'with_balance' | 'inactive';
type StockAlertFilterMode = 'all' | 'selected' | 'out' | 'below_reorder' | 'approaching';

const dummySetPurchases: React.Dispatch<React.SetStateAction<PurchaseInvoice[]>> = () => {};
// مرجع ثابت للموردين؛ تمرير مصفوفة جديدة في كل رسم يُعيد تهيئة نافذة الفاتورة أثناء الإدخال.
const EMPTY_SUPPLIERS: Supplier[] = [];

function formatAmount(n: number): string {
    return formatArabicAmount(n);
}

function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]) {
    const csvContent =
        '\uFEFF' +
        [headers, ...rows]
            .map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
            .join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
}

const Sales: React.FC<SalesProps> = ({
    customers,
    setCustomers,
    salesInvoices,
    setSalesInvoices,
    items,
    setItems,
    warehouses,
    transactions = [],
    setTransactions,
    vouchers = [],
    setVouchers,
    accounts = [],
    journalEntries = [],
    setJournalEntries,
    settings,
    canViewCosts = true,
    allowedWarehouseIds,
    currentUserName,
}) => {
    const currencySymbol = settings?.currencySymbol || 'ج.م';

    // Workspace Tabs & Feedback
    const [activeTab, setActiveTab] = useState<WorkspaceTab>('invoices');
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    // Stock & Reorder Alerts Panel State
    const [isAlertsPanelOpen, setIsAlertsPanelOpen] = useState<boolean>(true);
    const [stockAlertFilter, setStockAlertFilter] = useState<StockAlertFilterMode>('all');
    const [activeDraftSnapshot, setActiveDraftSnapshot] = useState<{
        warehouseId: string;
        lines: InvoiceItem[];
        alerts: SalesLineStockAlert[];
        invoiceId?: string;
    } | null>(null);
    const [recentInvoiceReminder, setRecentInvoiceReminder] = useState<{
        warehouseId: string;
        itemIds: string[];
        invoiceId?: string;
    } | null>(null);
    const lastOpenDraftRef = useRef<{
        warehouseId: string;
        lines: InvoiceItem[];
        invoiceId?: string;
    } | null>(null);

    // Invoice filters
    const [invoiceSearch, setInvoiceSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | InvoiceStatus>('all');
    const [selectedCustomerFilter, setSelectedCustomerFilter] = useState<string>('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');

    // Customer directory filters
    const [customerSearch, setCustomerSearch] = useState('');
    const [customerModeFilter, setCustomerModeFilter] = useState<CustomerFilterMode>('all');

    // Analytics search
    const [analyticsSearch, setAnalyticsSearch] = useState('');

    // Modals state
    const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
    const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
    const [deletingCustomer, setDeletingCustomer] = useState<Customer | null>(null);

    const [isInvoiceModalOpen, setIsInvoiceModalOpen] = useState(false);
    const [editingSalesInvoice, setEditingSalesInvoice] = useState<SalesInvoice | null>(null);
    const [builderInitialPartyId, setBuilderInitialPartyId] = useState<string | undefined>(undefined);
    const [statementPrintState, setStatementPrintState] = useState<{ open: boolean; autoPrint: boolean }>({
        open: false,
        autoPrint: false,
    });
    const [builderInitialLines, setBuilderInitialLines] = useState<InvoiceItem[] | undefined>(undefined);
    const [builderInitialWarehouseId, setBuilderInitialWarehouseId] = useState<string | undefined>(undefined);
    const [builderInitialNotes, setBuilderInitialNotes] = useState<string | undefined>(undefined);

    // مراجع مستقرة لخصائص نافذة الفاتورة حتى لا تُعاد تهيئة النموذج عند كل إعادة رسم للتبويب.
    const builderEditingRecord = useMemo<EditableInvoiceRecord | null>(
        () => (editingSalesInvoice ? { kind: 'sales', invoice: editingSalesInvoice } : null),
        [editingSalesInvoice]
    );
    const existingSalesInvoiceIds = useMemo(() => salesInvoices.map(i => i.id), [salesInvoices]);

    const [previewRecord, setPreviewRecord] = useState<UnifiedInvoiceRecord | null>(null);
    const [deletingInvoice, setDeletingInvoice] = useState<SalesInvoice | null>(null);

    // Collection / Customer Receipt Modal state
    const [collectionModalState, setCollectionModalState] = useState<{
        isOpen: boolean;
        invoice: SalesInvoice | null;
        customerId: string;
    }>({ isOpen: false, invoice: null, customerId: '' });
    const [colAmount, setColAmount] = useState<string>('');
    const [colMethod, setColMethod] = useState<'نقدي' | 'تحويل بنكي'>('نقدي');
    const [colAccountId, setColAccountId] = useState<string>('');
    const [colDate, setColDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
    const [colNotes, setColNotes] = useState<string>('');
    const [colError, setColError] = useState<string>('');

    // Statement Modal state
    const [statementCustomer, setStatementCustomer] = useState<Customer | null>(null);
    const [stmtDateFrom, setStmtDateFrom] = useState('');
    const [stmtDateTo, setStmtDateTo] = useState('');

    // Customer form state
    const [cusName, setCusName] = useState('');
    const [cusCategory, setCusCategory] = useState('');
    const [cusPhone, setCusPhone] = useState('');
    const [cusEmail, setCusEmail] = useState('');
    const [cusAddress, setCusAddress] = useState('');
    const [cusContact, setCusContact] = useState('');
    const [cusTaxNumber, setCusTaxNumber] = useState('');
    const [cusPaymentTermsDays, setCusPaymentTermsDays] = useState<string>('30');
    const [cusCreditLimit, setCusCreditLimit] = useState<string>('0');
    const [cusPricingLevelName, setCusPricingLevelName] = useState<string>('');
    const [cusIsActive, setCusIsActive] = useState<boolean>(true);
    const [cusNotes, setCusNotes] = useState('');
    const [cusFormError, setCusFormError] = useState('');

    const showStatus = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 5500);
    };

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
    const scopedSalesInvoices = useMemo(() => {
        if (!hasWarehouseScope) return salesInvoices;
        return salesInvoices.filter(
            inv => !inv.warehouseId || permittedWarehouseIdsSet.has(inv.warehouseId)
        );
    }, [salesInvoices, hasWarehouseScope, permittedWarehouseIdsSet]);

    const customerMap = useMemo(() => new Map(customers.map(c => [c.id, c])), [customers]);
    const warehouseMap = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);
    const itemMap = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
    const availablePricingLevels = useMemo(() => collectPricingLevelNames(items), [items]);

    // Real-time stock & reorder alerts for active/recent invoice selection + warehouse catalog watchlist
    const handleSalesDraftAlertsChange = useCallback(
        (
            snapshot: {
                warehouseId: string;
                lines: InvoiceItem[];
                alerts: SalesLineStockAlert[];
                invoiceId?: string;
            } | null
        ) => {
            setActiveDraftSnapshot(snapshot);
            if (snapshot) {
                lastOpenDraftRef.current = {
                    warehouseId: snapshot.warehouseId,
                    lines: snapshot.lines,
                    invoiceId: snapshot.invoiceId,
                };
            }
        },
        []
    );

    const selectedInvoiceAlerts = useMemo<SalesLineStockAlert[]>(() => {
        if (activeDraftSnapshot) {
            return activeDraftSnapshot.alerts;
        }
        if (!recentInvoiceReminder || recentInvoiceReminder.itemIds.length === 0) {
            return [];
        }
        const syntheticLines: InvoiceItem[] = recentInvoiceReminder.itemIds.map(itemId => ({
            itemId,
            quantity: 0,
            unitPrice: 0,
        }));
        return evaluateSalesInvoiceDraftAlerts({
            lines: syntheticLines,
            items,
            warehouses: permittedWarehouses,
            warehouseId: recentInvoiceReminder.warehouseId,
        });
    }, [activeDraftSnapshot, recentInvoiceReminder, items, permittedWarehouses]);

    const selectedAlertItemIds = useMemo(
        () => new Set(selectedInvoiceAlerts.map(a => a.item.id)),
        [selectedInvoiceAlerts]
    );

    const catalogWatchlistAlerts = useMemo<SalesCatalogStockAlert[]>(
        () => buildSalesStockWatchlist(items, permittedWarehouses),
        [items, permittedWarehouses]
    );

    const alertsPanelSummary = useMemo(() => {
        let outCount = 0;
        let belowCount = 0;
        let approachingCount = 0;
        const countedIds = new Set<string>();

        for (const a of selectedInvoiceAlerts) {
            countedIds.add(a.item.id);
            if (a.severity === 'out') outCount += 1;
            else if (a.severity === 'below_reorder') belowCount += 1;
            else approachingCount += 1;
        }

        for (const a of catalogWatchlistAlerts) {
            if (countedIds.has(a.item.id)) continue;
            if (a.severity === 'out') outCount += 1;
            else if (a.severity === 'below_reorder') belowCount += 1;
            else approachingCount += 1;
        }

        return {
            selectedCount: selectedInvoiceAlerts.length,
            outCount,
            belowCount,
            approachingCount,
            totalCount: outCount + belowCount + approachingCount,
        };
    }, [selectedInvoiceAlerts, catalogWatchlistAlerts]);

    const effectiveStockAlertFilter: StockAlertFilterMode =
        stockAlertFilter === 'selected' && alertsPanelSummary.selectedCount === 0
            ? 'all'
            : stockAlertFilter;

    const filteredCatalogAlerts = useMemo(() => {
        return catalogWatchlistAlerts.filter(a => {
            if (effectiveStockAlertFilter === 'selected') return selectedAlertItemIds.has(a.item.id);
            if (effectiveStockAlertFilter === 'out') return a.severity === 'out';
            if (effectiveStockAlertFilter === 'below_reorder') return a.severity === 'below_reorder';
            if (effectiveStockAlertFilter === 'approaching') return a.severity === 'approaching';
            return true;
        });
    }, [catalogWatchlistAlerts, effectiveStockAlertFilter, selectedAlertItemIds]);

    const filteredSelectedAlerts = useMemo(() => {
        return selectedInvoiceAlerts.filter(a => {
            if (effectiveStockAlertFilter === 'out') return a.severity === 'out';
            if (effectiveStockAlertFilter === 'below_reorder') return a.severity === 'below_reorder';
            if (effectiveStockAlertFilter === 'approaching') return a.severity === 'approaching';
            return true;
        });
    }, [selectedInvoiceAlerts, effectiveStockAlertFilter]);

    const coreAccounts = useMemo(() => resolveCoreAccountIds(accounts), [accounts]);
    const treasuryAccounts = useMemo(() => {
        const filtered = accounts.filter(
            a =>
                a.code === '1101' ||
                a.code === '1102' ||
                a.id === coreAccounts.cashId ||
                a.id === coreAccounts.bankId ||
                a.name.includes('الصندوق') ||
                a.name.includes('البنك') ||
                a.name.includes('خزينة')
        );
        return filtered.length > 0 ? filtered : accounts.filter(a => a.type === 'أصل');
    }, [accounts, coreAccounts]);

    const customerBalances = useMemo(
        () => computeCustomerBalances(customers, salesInvoices, vouchers),
        [customers, salesInvoices, vouchers]
    );

    const voucherAppliedByInvoice = useMemo(() => computeVoucherAppliedByInvoice(vouchers), [vouchers]);

    // Item-level sales & profitability analytics
    const itemAnalytics = useMemo(() => {
        const activeWhIds = new Set(permittedWarehouses.filter(w => w.isActive !== false).map(w => w.id));
        const targetWhIds =
            activeWhIds.size > 0 ? Array.from(activeWhIds) : permittedWarehouses.map(w => w.id);

        const statsByItem = new Map<
            string,
            { qtySold: number; grossSales: number; estimatedCost: number; invoiceIds: Set<string> }
        >();

        for (const inv of scopedSalesInvoices) {
            for (const line of inv.items) {
                const itm = itemMap.get(line.itemId);
                const prev = statsByItem.get(line.itemId) || {
                    qtySold: 0,
                    grossSales: 0,
                    estimatedCost: 0,
                    invoiceIds: new Set<string>(),
                };
                const baseQty = getLineBaseQuantity(line);
                const enteredQty = Number(line.quantity) || 0;
                const pct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
                const lineGross = round2(enteredQty * (Number(line.unitPrice) || 0));
                const lineDisc = line.discountAmount !== undefined ? Number(line.discountAmount) : round2(lineGross * (pct / 100));
                const revenue = round2(Math.max(0, lineGross - lineDisc));
                const cost = round2(baseQty * (itm?.purchasePrice || 0));
                prev.qtySold += baseQty;
                prev.grossSales = round2(prev.grossSales + revenue);
                prev.estimatedCost = round2(prev.estimatedCost + cost);
                prev.invoiceIds.add(inv.id);
                statsByItem.set(line.itemId, prev);
            }
        }

        const rows = items.map(item => {
            const st = statsByItem.get(item.id);
            const qtySold = st?.qtySold ?? 0;
            const revenue = st?.grossSales ?? 0;
            const cost = st?.estimatedCost ?? 0;
            const profit = round2(revenue - cost);
            const marginPct = revenue > 0 ? round2((profit / revenue) * 100) : 0;
            const availableStock = targetWhIds.reduce((s, whId) => s + (Number(item.stock[whId]) || 0), 0);
            return {
                item,
                qtySold,
                invoiceCount: st?.invoiceIds.size ?? 0,
                revenue,
                cost,
                profit,
                marginPct,
                availableStock,
            };
        });

        const q = analyticsSearch.trim().toLowerCase();
        const filtered = q
            ? rows.filter(
                  r =>
                      r.item.name.toLowerCase().includes(q) ||
                      r.item.sku.toLowerCase().includes(q) ||
                      r.item.category.toLowerCase().includes(q)
              )
            : rows;

        return filtered.sort((a, b) => b.revenue - a.revenue || b.availableStock - a.availableStock);
    }, [items, scopedSalesInvoices, permittedWarehouses, itemMap, analyticsSearch]);

    const kpis = useMemo(() => {
        let totalSales = 0;
        let totalCollectedOnInvoices = 0;
        let totalEstProfit = 0;

        for (const inv of scopedSalesInvoices) {
            totalSales += inv.total;
            totalCollectedOnInvoices += inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
            const lineCost = inv.items.reduce(
                (s, l) => s + (itemMap.get(l.itemId)?.purchasePrice || 0) * getLineBaseQuantity(l),
                0
            );
            const preTaxRev =
                inv.subtotal !== undefined
                    ? inv.subtotal - (inv.discount ?? 0)
                    : inv.total - (inv.taxAmount ?? 0) - (inv.expensesTotal ?? 0);
            totalEstProfit += preTaxRev - lineCost;
        }

        let netReceivables = 0;
        let openChecksTotal = 0;
        let unlinkedAdvances = 0;
        for (const summary of customerBalances.values()) {
            netReceivables += summary.netBalance;
            openChecksTotal += summary.openChecksRemaining;
            unlinkedAdvances += summary.unlinkedVouchersSettled;
        }

        return {
            totalSales: round2(totalSales),
            totalCollected: round2(totalCollectedOnInvoices + unlinkedAdvances),
            netReceivables: round2(netReceivables),
            openChecksTotal: round2(openChecksTotal),
            estimatedProfit: round2(totalEstProfit),
        };
    }, [scopedSalesInvoices, customerBalances, itemMap]);

    const filteredInvoices = useMemo(() => {
        const q = invoiceSearch.trim().toLowerCase();
        return scopedSalesInvoices
            .filter(inv => {
                const status = inv.status ?? 'مدفوعة';
                if (selectedCustomerFilter !== 'all' && inv.customerId !== selectedCustomerFilter) return false;
                if (statusFilter !== 'all' && status !== statusFilter) return false;
                if (dateFrom && inv.date < dateFrom) return false;
                if (dateTo && inv.date > dateTo) return false;
                if (q) {
                    const cusNameText = (customerMap.get(inv.customerId)?.name || '').toLowerCase();
                    const notesText = (inv.notes || '').toLowerCase();
                    if (
                        !inv.id.toLowerCase().includes(q) &&
                        !cusNameText.includes(q) &&
                        !notesText.includes(q)
                    ) {
                        return false;
                    }
                }
                return true;
            })
            .sort((a, b) => b.date.localeCompare(a.date));
    }, [salesInvoices, selectedCustomerFilter, statusFilter, dateFrom, dateTo, invoiceSearch, customerMap]);

    const filteredCustomers = useMemo(() => {
        const q = customerSearch.trim().toLowerCase();
        return customers.filter(c => {
            const isActive = c.isActive !== false;
            const bal = customerBalances.get(c.id)?.netBalance ?? 0;
            if (customerModeFilter === 'active' && !isActive) return false;
            if (customerModeFilter === 'inactive' && isActive) return false;
            if (customerModeFilter === 'with_balance' && bal <= 0.01) return false;
            if (q) {
                const hay = [c.name, c.contact, c.phone || '', c.email || '', c.category || '', c.taxNumber || '']
                    .join(' ')
                    .toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }, [customers, customerSearch, customerModeFilter, customerBalances]);

    // Chronological Customer Statement (100% reconciled with computeCustomerBalances & GL 1104)
    const statementData = useMemo(() => {
        if (!statementCustomer) return null;
        const cusId = statementCustomer.id;

        interface StmtRow {
            id: string;
            date: string;
            sortOrder: number;
            docRef: string;
            typeLabel: string;
            description: string;
            debitToCustomer: number; // increases receivable (Sales Invoice)
            creditFromCustomer: number; // decreases receivable (Collections / Checks settled)
            balanceAfter: number;
            linkedInvoice?: SalesInvoice;
        }

        const rawEvents: Omit<StmtRow, 'balanceAfter'>[] = [];
        const cusInvoices = salesInvoices.filter(inv => inv.customerId === cusId);

        for (const inv of cusInvoices) {
            const itemNames = inv.items
                .map(
                    l =>
                        `${itemMap.get(l.itemId)?.name || 'صنف'} ×${formatArabicNumber(l.quantity)}${
                            l.unitName && l.unitFactor && l.unitFactor !== 1 ? ` ${l.unitName}` : ''
                        }`
                )
                .join('، ');
            rawEvents.push({
                id: `inv_${inv.id}`,
                date: inv.date,
                sortOrder: 1,
                docRef: toArabicDigits(inv.id),
                typeLabel: 'فاتورة مبيعات',
                description: itemNames || 'بنود مبيعات',
                debitToCustomer: round2(inv.total),
                creditFromCustomer: 0,
                linkedInvoice: inv,
            });

            const totalPaidOnInv = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const appliedViaVouchers = round2(voucherAppliedByInvoice.get(inv.id) || 0);
            const directCollectedAtInvoice = round2(Math.max(0, totalPaidOnInv - appliedViaVouchers));
            if (directCollectedAtInvoice > 0.01) {
                rawEvents.push({
                    id: `dir_${inv.id}`,
                    date: inv.date,
                    sortOrder: 2,
                    docRef: toArabicDigits(inv.id),
                    typeLabel: 'تحصيل مباشر بالفاتورة',
                    description: `تحصيل (${inv.paymentMethod || 'نقدي'}) عند إصدار الفاتورة ${toArabicDigits(inv.id)}`,
                    debitToCustomer: 0,
                    creditFromCustomer: directCollectedAtInvoice,
                });
            }
        }

        const cusVouchers = vouchers.filter(v => v.customerId === cusId);
        for (const v of cusVouchers) {
            if (v.type === 'قبض شيك') {
                const insts = v.checkInstallments ?? [];
                if (insts.length > 0) {
                    insts.forEach((inst, idx) => {
                        rawEvents.push({
                            id: `chk_inst_${v.id}_${inst.id}`,
                            date: inst.date,
                            sortOrder: 3,
                            docRef: toArabicDigits(inst.reference || `${v.voucherNumber}/${idx + 1}`),
                            typeLabel: 'تحصيل قسط شيك',
                            description: `شيك رقم ${v.checkNumber ? toArabicDigits(v.checkNumber) : '—'} (${inst.method})${
                                v.linkedInvoiceId ? ` · فاتورة ${toArabicDigits(v.linkedInvoiceId)}` : ''
                            }`,
                            debitToCustomer: 0,
                            creditFromCustomer: round2(inst.amount),
                        });
                    });
                } else {
                    const settled = getCheckSettled(v);
                    if (settled > 0.01) {
                        rawEvents.push({
                            id: `chk_set_${v.id}`,
                            date: v.date,
                            sortOrder: 3,
                            docRef: toArabicDigits(v.voucherNumber),
                            typeLabel: 'تحصيل شيك وارد',
                            description: `شيك رقم ${v.checkNumber ? toArabicDigits(v.checkNumber) : '—'} (${v.checkStatus || 'تحت التحصيل'})${
                                v.linkedInvoiceId ? ` · فاتورة ${toArabicDigits(v.linkedInvoiceId)}` : ''
                            }`,
                            debitToCustomer: 0,
                            creditFromCustomer: settled,
                        });
                    }
                }
            } else if (v.type === 'دفعة عميل' || v.type === 'قبض نقدي') {
                rawEvents.push({
                    id: `vch_${v.id}`,
                    date: v.date,
                    sortOrder: 3,
                    docRef: toArabicDigits(v.voucherNumber),
                    typeLabel: v.type,
                    description: `${v.paymentMethod}${
                        v.linkedInvoiceId ? ` · سداد فاتورة ${toArabicDigits(v.linkedInvoiceId)}` : ' · دفعة على الحساب'
                    }${v.notes ? ` — ${toArabicDigits(v.notes)}` : ''}`,
                    debitToCustomer: 0,
                    creditFromCustomer: round2(v.amount),
                });
            }
        }

        rawEvents.sort((a, b) => {
            const cmp = a.date.localeCompare(b.date);
            if (cmp !== 0) return cmp;
            return a.sortOrder - b.sortOrder;
        });

        let running = 0;
        let openingBeforeFilter = 0;
        let periodDebits = 0;
        let periodCredits = 0;
        const rows: StmtRow[] = [];

        for (const ev of rawEvents) {
            if (stmtDateFrom && ev.date < stmtDateFrom) {
                openingBeforeFilter = round2(openingBeforeFilter + ev.debitToCustomer - ev.creditFromCustomer);
                running = openingBeforeFilter;
                continue;
            }
            if (stmtDateTo && ev.date > stmtDateTo) {
                continue;
            }
            running = round2(running + ev.debitToCustomer - ev.creditFromCustomer);
            periodDebits = round2(periodDebits + ev.debitToCustomer);
            periodCredits = round2(periodCredits + ev.creditFromCustomer);
            rows.push({ ...ev, balanceAfter: running });
        }

        const summary = customerBalances.get(cusId);
        return {
            rows,
            openingBeforeFilter,
            periodDebits,
            periodCredits,
            closingBalance: running,
            openChecksCount: summary?.openChecksCount ?? 0,
            openChecksRemaining: summary?.openChecksRemaining ?? 0,
        };
    }, [statementCustomer, salesInvoices, vouchers, itemMap, voucherAppliedByInvoice, stmtDateFrom, stmtDateTo, customerBalances]);

    // --- Handlers ---
    const openAddCustomer = () => {
        setEditingCustomer(null);
        setCusName('');
        setCusCategory('');
        setCusPhone('');
        setCusEmail('');
        setCusAddress('');
        setCusContact('');
        setCusTaxNumber('');
        setCusPaymentTermsDays('30');
        setCusCreditLimit('0');
        setCusPricingLevelName('');
        setCusIsActive(true);
        setCusNotes('');
        setCusFormError('');
        setIsCustomerModalOpen(true);
    };

    const openEditCustomer = (cus: Customer) => {
        setEditingCustomer(cus);
        setCusName(cus.name);
        setCusCategory(cus.category || '');
        setCusPhone(cus.phone || '');
        setCusEmail(cus.email || '');
        setCusAddress(cus.address || '');
        setCusContact(cus.contact || '');
        setCusTaxNumber(cus.taxNumber || '');
        setCusPaymentTermsDays(cus.paymentTermsDays !== undefined ? String(cus.paymentTermsDays) : '30');
        setCusCreditLimit(cus.creditLimit !== undefined ? String(cus.creditLimit) : '0');
        setCusPricingLevelName(cus.pricingLevelName || '');
        setCusIsActive(cus.isActive !== false);
        setCusNotes(cus.notes || '');
        setCusFormError('');
        setIsCustomerModalOpen(true);
    };

    const handleSaveCustomer = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmedName = cusName.trim();
        if (!trimmedName) {
            setCusFormError('يرجى إدخال اسم العميل.');
            return;
        }
        const termsVal = Math.max(0, Math.floor(Number(cusPaymentTermsDays) || 0));
        const creditVal = round2(Math.max(0, Number(cusCreditLimit) || 0));
        const customerFieldError = validateCustomerFields(
            customers,
            {
                id: editingCustomer?.id || 'new_customer',
                name: trimmedName,
                contact: cusContact.trim() || [cusPhone.trim(), cusEmail.trim()].filter(Boolean).join(' / '),
                phone: cusPhone.trim() || undefined,
                email: normalizeCustomerEmail(cusEmail) || undefined,
                address: cusAddress.trim() || undefined,
                taxNumber: cusTaxNumber.trim() || undefined,
                category: cusCategory.trim() || undefined,
                paymentTermsDays: termsVal,
                creditLimit: creditVal,
                pricingLevelName: cusPricingLevelName.trim() || undefined,
                isActive: cusIsActive,
                notes: cusNotes.trim() || undefined,
            },
            editingCustomer?.id,
        );
        if (customerFieldError) {
            setCusFormError(customerFieldError);
            return;
        }
        const composedContact =
            cusContact.trim() || [cusPhone.trim(), cusEmail.trim()].filter(Boolean).join(' / ');

        const payload: Omit<Customer, 'id'> = {
            name: trimmedName,
            contact: composedContact,
            phone: cusPhone.trim() || undefined,
            email: cusEmail.trim() || undefined,
            address: cusAddress.trim() || undefined,
            taxNumber: cusTaxNumber.trim() || undefined,
            category: cusCategory.trim() || undefined,
            paymentTermsDays: termsVal,
            creditLimit: creditVal,
            pricingLevelName: cusPricingLevelName.trim() || undefined,
            isActive: cusIsActive,
            notes: cusNotes.trim() || undefined,
        };

        if (editingCustomer) {
            setCustomers(prev =>
                prev.map(c => (c.id === editingCustomer.id ? { ...c, ...payload } : c))
            );
            if (statementCustomer?.id === editingCustomer.id) {
                setStatementCustomer({ ...editingCustomer, ...payload });
            }
            showStatus('success', `تم تحديث بيانات العميل "${trimmedName}".`);
        } else {
            const newCus: Customer = {
                id: `cus_${Date.now()}`,
                ...payload,
            };
            setCustomers(prev => [...prev, newCus]);
            showStatus('success', `تمت إضافة العميل "${trimmedName}" بنجاح.`);
        }
        setIsCustomerModalOpen(false);
    };

    const handleRequestDeleteCustomer = (cus: Customer) => {
        const reason = getCustomerDeleteBlockReason({
            customer: cus,
            customers,
            salesInvoices,
            vouchers,
        });
        if (reason) {
            showStatus('error', reason);
            return;
        }
        setDeletingCustomer(cus);
    };

    const handleConfirmDeleteCustomer = () => {
        if (!deletingCustomer) return;
        const name = deletingCustomer.name;
        setCustomers(prev => prev.filter(c => c.id !== deletingCustomer.id));
        if (selectedCustomerFilter === deletingCustomer.id) {
            setSelectedCustomerFilter('all');
        }
        if (statementCustomer?.id === deletingCustomer.id) {
            setStatementCustomer(null);
        }
        setDeletingCustomer(null);
        showStatus('success', `تم حذف العميل "${name}" من دليل العملاء.`);
    };

    // Open New Sales Invoice
    const openNewSalesInvoice = (opts?: {
        customerId?: string;
        lines?: InvoiceItem[];
        warehouseId?: string;
        notes?: string;
    }) => {
        setEditingSalesInvoice(null);
        setBuilderInitialPartyId(opts?.customerId);
        setBuilderInitialLines(opts?.lines);
        setBuilderInitialWarehouseId(opts?.warehouseId);
        setBuilderInitialNotes(opts?.notes);
        setIsInvoiceModalOpen(true);
    };

    const openEditSalesInvoice = (inv: SalesInvoice) => {
        setPreviewRecord(null);
        setEditingSalesInvoice(inv);
        setBuilderInitialPartyId(undefined);
        setBuilderInitialLines(undefined);
        setBuilderInitialWarehouseId(undefined);
        setBuilderInitialNotes(undefined);
        setIsInvoiceModalOpen(true);
    };

    // Quick full mark paid (from InvoicePreviewModal action bar)
    const handleMarkPaid = (record: UnifiedInvoiceRecord) => {
        const res = buildInvoiceSettlementRecords({
            kind: 'sales',
            invoice: record.invoice,
            customers,
            suppliers: [],
            vouchers,
            accounts,
            journalEntries,
        });
        if (res.alreadyPaid) return;

        if (res.newJournalEntry && setJournalEntries) {
            setJournalEntries(prev => [...prev, res.newJournalEntry!]);
        }
        if (res.newVoucher && setVouchers) {
            setVouchers(prev => [res.newVoucher!, ...prev]);
        }

        setSalesInvoices(prev =>
            prev.map(inv =>
                inv.id === record.invoice.id
                    ? { ...inv, status: res.newStatus, paidAmount: res.newPaidTotal }
                    : inv
            )
        );
        setPreviewRecord(prev =>
            prev && prev.invoice.id === record.invoice.id
                ? ({
                      ...prev,
                      invoice: { ...prev.invoice, status: res.newStatus, paidAmount: res.newPaidTotal },
                  } as UnifiedInvoiceRecord)
                : prev
        );
        showStatus(
            'success',
            res.newVoucher
                ? `تم تحصيل الفاتورة ${toArabicDigits(record.invoice.id)} وإصدار سند الدفعة ${toArabicDigits(res.newVoucher.voucherNumber)}.`
                : `تم تأكيد تحصيل الفاتورة ${toArabicDigits(record.invoice.id)}.`
        );
    };

    // Open Collection Modal (invoice-linked or general customer receipt)
    const openCollectionModal = (opts: { invoice?: SalesInvoice; customerId?: string }) => {
        const inv = opts.invoice || null;
        const cusId = inv ? inv.customerId : opts.customerId || customers[0]?.id || '';
        const invRemaining = inv
            ? round2(Math.max(0, inv.total - (inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0))))
            : Math.max(0, customerBalances.get(cusId)?.netBalance ?? 0);
        const inferredBank = inv && (inv.paymentMethod === 'تحويل بنكي' || inv.paymentMethod === 'بطاقة');
        const defaultMethod: 'نقدي' | 'تحويل بنكي' = inferredBank ? 'تحويل بنكي' : 'نقدي';
        const defaultAcc = defaultMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId;

        setCollectionModalState({ isOpen: true, invoice: inv, customerId: cusId });
        setColAmount(invRemaining > 0.01 ? String(round2(invRemaining)) : '');
        setColMethod(defaultMethod);
        setColAccountId(defaultAcc);
        setColDate(new Date().toISOString().split('T')[0]);
        setColNotes(inv ? `تحصيل من فاتورة المبيعات ${toArabicDigits(inv.id)}` : '');
        setColError('');
    };

    const handleColMethodChange = (nextMethod: 'نقدي' | 'تحويل بنكي') => {
        setColMethod(nextMethod);
        const preferred = nextMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId;
        if (preferred) setColAccountId(preferred);
    };

    const handleSubmitCollection = (e: React.FormEvent) => {
        e.preventDefault();
        setColError('');
        const numericAmount = round2(Number(colAmount));
        if (!collectionModalState.customerId) {
            setColError('يرجى تحديد العميل.');
            return;
        }

        const collectionCustomer = customerMap.get(collectionModalState.customerId);
        const collectionValidation = validateSalesCollection({
            invoice: collectionModalState.invoice || undefined,
            customer: collectionModalState.invoice ? undefined : collectionCustomer,
            amount: numericAmount,
            currentCustomerBalance: collectionModalState.invoice
                ? undefined
                : customerBalances.get(collectionModalState.customerId)?.netBalance,
            collectionDate: colDate,
            treasuryAccountId: colAccountId || (colMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId),
        });
        if (collectionValidation.ok === false) {
            setColError(collectionValidation.error);
            return;
        }

        if (collectionModalState.invoice) {
            const inv = collectionModalState.invoice;
            const res = buildInvoiceSettlementRecords({
                kind: 'sales',
                invoice: inv,
                customers,
                suppliers: [],
                vouchers,
                accounts,
                journalEntries,
                amount: numericAmount,
                paymentMethod: colMethod,
                treasuryAccountId: colAccountId || undefined,
                date: colDate,
                notes: colNotes,
            });
            if (res.alreadyPaid || res.paidDelta <= 0) {
                setColError('الفاتورة محصلة بالكامل بالفعل.');
                return;
            }

            if (res.newJournalEntry && setJournalEntries) {
                setJournalEntries(prev => [...prev, res.newJournalEntry!]);
            }
            if (res.newVoucher && setVouchers) {
                setVouchers(prev => [res.newVoucher!, ...prev]);
            }
            setSalesInvoices(prev =>
                prev.map(s =>
                    s.id === inv.id ? { ...s, status: res.newStatus, paidAmount: res.newPaidTotal } : s
                )
            );
            setPreviewRecord(prev =>
                prev && prev.invoice.id === inv.id
                    ? ({
                          ...prev,
                          invoice: { ...prev.invoice, status: res.newStatus, paidAmount: res.newPaidTotal },
                      } as UnifiedInvoiceRecord)
                    : prev
            );
            setCollectionModalState({ isOpen: false, invoice: null, customerId: '' });
            showStatus(
                'success',
                `تم تحصيل مبلغ ${formatAmount(res.paidDelta)} ${currencySymbol} للفاتورة ${toArabicDigits(inv.id)}${
                    res.newVoucher ? ` (${toArabicDigits(res.newVoucher.voucherNumber)})` : ''
                }.`
            );
            return;
        }

        // Unlinked general customer receipt (دفعة عميل على الحساب)
        const cus = customerMap.get(collectionModalState.customerId);
        const partyName = cus?.name || 'عميل';
        const treasuryAccId =
            colAccountId || (colMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId);
        const customersAccId = coreAccounts.customersAccId;
        const voucherNumber = getNextVoucherNumber('دفعة عميل', vouchers);

        let newJe: JournalEntry | undefined;
        if (accounts.length > 0 && treasuryAccId && customersAccId && treasuryAccId !== customersAccId) {
            const jeId = getNextJournalId(journalEntries);
            newJe = {
                id: jeId,
                date: colDate,
                reference: voucherNumber,
                description: `دفعة عميل (${voucherNumber}) - ${partyName}${colNotes.trim() ? ` | ${colNotes.trim()}` : ''}`,
                source: 'voucher',
                lines: [
                    {
                        accountId: treasuryAccId,
                        debit: numericAmount,
                        credit: 0,
                        description: `تحصيل (${colMethod}) من ${partyName}`,
                    },
                    {
                        accountId: customersAccId,
                        debit: 0,
                        credit: numericAmount,
                        description: `تسوية ذمة ${partyName}`,
                    },
                ],
            };
        }

        const newVoucher: Voucher = {
            id: `vch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            voucherNumber,
            date: colDate,
            type: 'دفعة عميل',
            amount: numericAmount,
            paymentMethod: colMethod,
            partyType: 'عميل',
            customerId: collectionModalState.customerId,
            partyName,
            fromAccountId: customersAccId,
            toAccountId: treasuryAccId,
            journalEntryId: newJe?.id,
            notes: colNotes.trim() || `دفعة على حساب العميل ${partyName}`,
        };

        if (newJe && setJournalEntries) {
            setJournalEntries(prev => [...prev, newJe!]);
        }
        if (setVouchers) {
            setVouchers(prev => [newVoucher, ...prev]);
        }
        setCollectionModalState({ isOpen: false, invoice: null, customerId: '' });
        showStatus(
            'success',
            `تم تسجيل سند دفعة العميل ${toArabicDigits(voucherNumber)} بقيمة ${formatAmount(numericAmount)} ${currencySymbol}.`
        );
    };

    // Safe Sales Invoice Deletion (restores warehouse stock & removes linked dispatch transactions)
    const handleConfirmDeleteInvoice = () => {
        if (!deletingInvoice) return;
        const inv = deletingInvoice;
        const linkedVouchers = vouchers.filter(v => v.linkedInvoiceId === inv.id);
        if (linkedVouchers.length > 0) {
            setDeletingInvoice(null);
            showStatus(
                'error',
                `لا يمكن حذف الفاتورة ${toArabicDigits(inv.id)} لوجود ${formatArabicNumber(linkedVouchers.length)} سند/شيك مرتبط بها (${linkedVouchers
                    .map(v => toArabicDigits(v.voucherNumber))
                    .join('، ')}). يرجى حذف السندات المرتبطة أولاً.`
            );
            return;
        }

        const whId = inv.warehouseId || settings?.defaultWarehouseId || warehouses[0]?.id || '';
        const qtyByItem: Record<string, number> = {};
        for (const line of inv.items) {
            qtyByItem[line.itemId] = (qtyByItem[line.itemId] || 0) + getLineBaseQuantity(line);
        }

        if (whId && Object.keys(qtyByItem).length > 0) {
            setItems(prevItems =>
                prevItems.map(item => {
                    const qty = qtyByItem[item.id];
                    if (!qty) return item;
                    const current = Math.max(0, Number(item.stock[whId] ?? 0));
                    return {
                        ...item,
                        stock: {
                            ...item.stock,
                            [whId]: current + qty,
                        },
                    };
                })
            );
        }

        setTransactions(prev => prev.filter(tx => tx.reference !== inv.id));
        setSalesInvoices(prev => prev.filter(s => s.id !== inv.id));
        if (previewRecord?.invoice.id === inv.id) setPreviewRecord(null);
        setDeletingInvoice(null);
        showStatus('success', `تم حذف فاتورة المبيعات ${toArabicDigits(inv.id)} وإرجاع الكميات للمستودع بنجاح.`);
    };

    // Exports
    const handleExportInvoicesCsv = () => {
        const headers = [
            'رقم الفاتورة',
            'التاريخ',
            'العميل',
            'المستودع',
            'طريقة الدفع',
            'الحالة',
            'عدد البنود',
            'الإجمالي',
            'المحصل',
            'المتبقي',
        ];
        const rows = filteredInvoices.map(inv => {
            const paid = round2(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0));
            const remaining = round2(Math.max(0, inv.total - paid));
            return [
                inv.id,
                inv.date,
                customerMap.get(inv.customerId)?.name || 'عميل نقدي',
                warehouseMap.get(inv.warehouseId || '')?.name || 'المخزن الرئيسي',
                inv.paymentMethod || 'نقدي',
                inv.status || 'مدفوعة',
                inv.items.length,
                inv.total.toFixed(2),
                paid.toFixed(2),
                remaining.toFixed(2),
            ];
        });
        downloadCsv(`sales_invoices_${new Date().toISOString().split('T')[0]}.csv`, headers, rows);
    };

    const handleExportCustomersCsv = () => {
        const headers = [
            'اسم العميل',
            'التصنيف',
            'الهاتف',
            'البريد الإلكتروني',
            'الرقم الضريبي',
            'مهلة السداد (يوم)',
            'الحد الائتماني',
            'عدد الفواتير',
            'إجمالي المبيعات',
            'صافي الذمم',
            'شيكات قيد التحصيل',
            'الحالة',
        ];
        const rows = filteredCustomers.map(c => {
            const stat = customerBalances.get(c.id);
            return [
                c.name,
                c.category || '—',
                c.phone || c.contact || '—',
                c.email || '—',
                c.taxNumber || '—',
                c.paymentTermsDays ?? 0,
                (c.creditLimit ?? 0).toFixed(2),
                stat?.invoiceCount ?? 0,
                (stat?.totalInvoiced ?? 0).toFixed(2),
                (stat?.netBalance ?? 0).toFixed(2),
                (stat?.openChecksRemaining ?? 0).toFixed(2),
                c.isActive === false ? 'موقوف' : 'نشط',
            ];
        });
        downloadCsv(`customers_ledger_${new Date().toISOString().split('T')[0]}.csv`, headers, rows);
    };

    const handleExportStatementCsv = () => {
        if (!statementCustomer || !statementData) return;
        const headers = ['التاريخ', 'المرجع', 'النوع', 'البيان', 'مدين (على العميل)', 'دائن (محصل)', 'الرصيد التراكمي'];
        const rows = statementData.rows.map(r => [
            r.date,
            r.docRef,
            r.typeLabel,
            r.description,
            r.debitToCustomer.toFixed(2),
            r.creditFromCustomer.toFixed(2),
            r.balanceAfter.toFixed(2),
        ]);
        downloadCsv(
            `customer_statement_${statementCustomer.id}_${new Date().toISOString().split('T')[0]}.csv`,
            headers,
            rows
        );
    };

    const handleExportInvoicesExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        let sumTotal = 0;
        let sumPaid = 0;
        let sumRemaining = 0;
        let sumLineCount = 0;

        const summaryRows = filteredInvoices.map(inv => {
            const paid = round2(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0));
            const remaining = round2(Math.max(0, inv.total - paid));
            sumTotal = round2(sumTotal + inv.total);
            sumPaid = round2(sumPaid + paid);
            sumRemaining = round2(sumRemaining + remaining);
            sumLineCount += inv.items.length;
            return [
                toArabicDigits(inv.id),
                inv.date,
                customerMap.get(inv.customerId)?.name || 'عميل نقدي',
                warehouseMap.get(inv.warehouseId || '')?.name || 'المخزن الرئيسي',
                inv.paymentMethod || 'نقدي',
                inv.status || 'مدفوعة',
                inv.items.length,
                round2(inv.total),
                paid,
                remaining,
            ];
        });

        let sumBaseQty = 0;
        let sumDiscount = 0;
        let sumLineNet = 0;
        const lineRows = filteredInvoices.flatMap(inv => {
            const cusName = customerMap.get(inv.customerId)?.name || 'عميل نقدي';
            return inv.items.map(line => {
                const itm = itemMap.get(line.itemId);
                const qty = Number(line.quantity) || 0;
                const baseQty = getLineBaseQuantity(line);
                const unitPrice = round2(Number(line.unitPrice) || 0);
                const gross = round2(qty * unitPrice);
                const disc =
                    line.discountAmount !== undefined
                        ? round2(Number(line.discountAmount) || 0)
                        : round2(gross * (Math.min(100, Math.max(0, Number(line.discountPercent) || 0)) / 100));
                const net = round2(Math.max(0, gross - disc));
                sumBaseQty += baseQty;
                sumDiscount = round2(sumDiscount + disc);
                sumLineNet = round2(sumLineNet + net);
                return [
                    toArabicDigits(inv.id),
                    inv.date,
                    cusName,
                    itm?.name || 'صنف غير معروف',
                    qty,
                    line.unitName || itm?.baseUnitName || 'قطعة',
                    baseQty,
                    unitPrice,
                    disc,
                    net,
                ];
            });
        });

        exportWorkbookToXlsx({
            fileName: `sales_invoices_${todayStr}`,
            sheets: [
                {
                    name: 'فواتير المبيعات',
                    title: 'سجل فواتير المبيعات',
                    subtitle: `تاريخ التصدير: ${todayStr} · عدد الفواتير: ${filteredInvoices.length}`,
                    headers: [
                        'رقم الفاتورة',
                        'التاريخ',
                        'العميل',
                        'المستودع',
                        'طريقة الدفع',
                        'الحالة',
                        'عدد البنود',
                        `الإجمالي (${currencySymbol})`,
                        `المحصل (${currencySymbol})`,
                        `المتبقي (${currencySymbol})`,
                    ],
                    rows: summaryRows,
                    totalsRow: ['الإجمالي', '', '', '', '', '', sumLineCount, sumTotal, sumPaid, sumRemaining],
                },
                {
                    name: 'بنود فواتير البيع',
                    title: 'تفاصيل بنود فواتير المبيعات',
                    subtitle: `إجمالي السطور: ${lineRows.length}`,
                    headers: [
                        'رقم الفاتورة',
                        'التاريخ',
                        'العميل',
                        'الصنف',
                        'الكمية',
                        'الوحدة',
                        'الكمية بالوحدة الأساسية',
                        `سعر الوحدة (${currencySymbol})`,
                        `الخصم (${currencySymbol})`,
                        `صافي البند (${currencySymbol})`,
                    ],
                    rows: lineRows,
                    totalsRow: ['الإجمالي', '', '', '', '', '', sumBaseQty, '', sumDiscount, sumLineNet],
                },
            ],
        });
        showStatus('success', `تم تصدير ${formatArabicNumber(filteredInvoices.length)} فاتورة مبيعات إلى Excel (.xlsx).`);
    };

    const handleExportCustomersExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        let sumInvoices = 0;
        let sumTotalInvoiced = 0;
        let sumNetBalance = 0;
        let sumOpenChecks = 0;

        const rows = filteredCustomers.map(c => {
            const stat = customerBalances.get(c.id);
            const invCount = stat?.invoiceCount ?? 0;
            const totalInv = round2(stat?.totalInvoiced ?? 0);
            const netBal = round2(stat?.netBalance ?? 0);
            const openChk = round2(stat?.openChecksRemaining ?? 0);
            sumInvoices += invCount;
            sumTotalInvoiced = round2(sumTotalInvoiced + totalInv);
            sumNetBalance = round2(sumNetBalance + netBal);
            sumOpenChecks = round2(sumOpenChecks + openChk);
            return [
                c.name,
                c.category || '—',
                c.phone || c.contact || '—',
                c.email || '—',
                c.taxNumber || '—',
                c.paymentTermsDays ?? 0,
                round2(c.creditLimit ?? 0),
                invCount,
                totalInv,
                netBal,
                openChk,
                c.isActive === false ? 'موقوف' : 'نشط',
            ];
        });

        exportTableToXlsx({
            fileName: `customers_ledger_${todayStr}`,
            sheetName: 'أرصدة العملاء',
            title: 'دليل وأرصدة العملاء',
            subtitle: `تاريخ التصدير: ${todayStr} · عدد العملاء: ${filteredCustomers.length}`,
            headers: [
                'اسم العميل',
                'التصنيف',
                'الهاتف',
                'البريد الإلكتروني',
                'الرقم الضريبي',
                'مهلة السداد (يوم)',
                `الحد الائتماني (${currencySymbol})`,
                'عدد الفواتير',
                `إجمالي المبيعات (${currencySymbol})`,
                `صافي الذمم (${currencySymbol})`,
                `شيكات قيد التحصيل (${currencySymbol})`,
                'الحالة',
            ],
            rows,
            totalsRow: ['الإجمالي', '', '', '', '', '', '', sumInvoices, sumTotalInvoiced, sumNetBalance, sumOpenChecks, ''],
        });
        showStatus('success', `تم تصدير بيانات ${formatArabicNumber(filteredCustomers.length)} عميل إلى Excel (.xlsx).`);
    };

    const handleExportStatementExcel = () => {
        if (!statementCustomer || !statementData) return;
        const todayStr = new Date().toISOString().split('T')[0];
        const rows: (string | number)[][] = [];
        if (Math.abs(statementData.openingBeforeFilter) > 0.01 || stmtDateFrom) {
            rows.push([
                stmtDateFrom || '—',
                '—',
                'رصيد سابق',
                'الرصيد الافتتاحي قبل الفترة المحددة',
                0,
                0,
                round2(statementData.openingBeforeFilter),
            ]);
        }
        statementData.rows.forEach(r => {
            rows.push([
                r.date,
                r.docRef,
                r.typeLabel,
                r.description,
                round2(r.debitToCustomer),
                round2(r.creditFromCustomer),
                round2(r.balanceAfter),
            ]);
        });

        exportTableToXlsx({
            fileName: `customer_statement_${statementCustomer.id}_${todayStr}`,
            sheetName: 'كشف حساب العميل',
            title: `كشف حساب العميل: ${statementCustomer.name}`,
            subtitle: `تاريخ التصدير: ${todayStr}${stmtDateFrom || stmtDateTo ? ` · الفترة: ${stmtDateFrom || '...'} إلى ${stmtDateTo || '...'}` : ''}`,
            headers: [
                'التاريخ',
                'المرجع',
                'النوع',
                'البيان',
                `مدين (${currencySymbol})`,
                `دائن (${currencySymbol})`,
                `الرصيد التراكمي (${currencySymbol})`,
            ],
            rows,
            totalsRow: [
                'الإجمالي / الرصيد الختامي',
                '',
                '',
                '',
                round2(statementData.periodDebits),
                round2(statementData.periodCredits),
                round2(statementData.closingBalance),
            ],
        });
        showStatus('success', `تم تصدير كشف حساب "${statementCustomer.name}" إلى Excel (.xlsx).`);
    };

    const handleExportAnalyticsExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        let sumStock = 0;
        let sumQty = 0;
        let sumRev = 0;
        let sumCost = 0;
        let sumProfit = 0;

        const headers = canViewCosts
            ? [
                  'الصنف',
                  'SKU',
                  'التصنيف',
                  `سعر البيع (${currencySymbol})`,
                  'المتوفر بالمخازن',
                  'الكمية المباعة',
                  'عدد الفواتير',
                  `إيراد المبيعات (${currencySymbol})`,
                  `التكلفة التقديرية (${currencySymbol})`,
                  `الربح التقديري (${currencySymbol})`,
                  'هامش الربح %',
              ]
            : [
                  'الصنف',
                  'SKU',
                  'التصنيف',
                  `سعر البيع (${currencySymbol})`,
                  'المتوفر بالمخازن',
                  'الكمية المباعة',
                  'عدد الفواتير',
                  `إيراد المبيعات (${currencySymbol})`,
              ];

        const rows = itemAnalytics.map(row => {
            sumStock += row.availableStock;
            sumQty += row.qtySold;
            sumRev = round2(sumRev + row.revenue);
            sumCost = round2(sumCost + row.cost);
            sumProfit = round2(sumProfit + row.profit);

            const base = [
                row.item.name,
                row.item.sku,
                row.item.category,
                round2(row.item.salePrice),
                row.availableStock,
                row.qtySold,
                row.invoiceCount,
                round2(row.revenue),
            ];
            if (canViewCosts) {
                return [...base, round2(row.cost), round2(row.profit), { v: row.marginPct / 100, z: '0.0%' }];
            }
            return base;
        });

        const overallMargin = sumRev > 0 ? sumProfit / sumRev : 0;
        const totalsRow = canViewCosts
            ? ['الإجمالي', '', '', '', sumStock, sumQty, '', sumRev, sumCost, sumProfit, { v: overallMargin, z: '0.0%' }]
            : ['الإجمالي', '', '', '', sumStock, sumQty, '', sumRev];

        exportTableToXlsx({
            fileName: `sales_item_analytics_${todayStr}`,
            sheetName: 'تحليل مبيعات الأصناف',
            title: canViewCosts ? 'تحليل مبيعات الأصناف والربحية' : 'تحليل مبيعات الأصناف',
            subtitle: `تاريخ التصدير: ${todayStr} · عدد الأصناف: ${itemAnalytics.length}`,
            headers,
            rows,
            totalsRow,
        });
        showStatus('success', `تم تصدير تحليل مبيعات ${formatArabicNumber(itemAnalytics.length)} صنف إلى Excel (.xlsx).`);
    };

    const hasInvoiceFilters =
        invoiceSearch !== '' ||
        statusFilter !== 'all' ||
        selectedCustomerFilter !== 'all' ||
        dateFrom !== '' ||
        dateTo !== '';

    const resetInvoiceFilters = () => {
        setInvoiceSearch('');
        setStatusFilter('all');
        setSelectedCustomerFilter('all');
        setDateFrom('');
        setDateTo('');
    };

    return (
        <div className="space-y-6">
            {/* Header & Primary Actions */}
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">إدارة المبيعات والعملاء</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        إصدار فواتير البيع، متابعة كشوف حسابات العملاء والذمم المدينة، تحصيل الدفعات، وتحليل ربحية الأصناف
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() =>
                            openCollectionModal({
                                customerId: selectedCustomerFilter !== 'all' ? selectedCustomerFilter : undefined,
                            })
                        }
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-medium py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <BanknotesIcon className="w-4 h-4 text-emerald-400" />
                        تسجيل دفعة من عميل
                    </button>
                    <button
                        type="button"
                        onClick={openAddCustomer}
                        className="inline-flex items-center gap-2 bg-gray-700 hover:bg-gray-600 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        إضافة عميل جديد
                    </button>
                    <button
                        type="button"
                        onClick={() =>
                            openNewSalesInvoice({
                                customerId: selectedCustomerFilter !== 'all' ? selectedCustomerFilter : undefined,
                            })
                        }
                        className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        فاتورة مبيعات جديدة
                    </button>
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

            {/* Single-Elevation KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">
                        إجمالي المبيعات ({formatArabicNumber(scopedSalesInvoices.length)} فاتورة)
                    </p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatAmount(kpis.totalSales)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي التحصيلات من العملاء</p>
                    <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                        {formatAmount(kpis.totalCollected)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">صافي ذمم العملاء (دفتر فرعي)</p>
                    <p
                        className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
                            kpis.netReceivables > 0.01 ? 'text-amber-400' : 'text-emerald-400'
                        }`}
                    >
                        {formatAmount(kpis.netReceivables)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                {canViewCosts ? (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">
                            الربح التقديري · شيكات واردة: {formatAmount(kpis.openChecksTotal)}
                        </p>
                        <p
                            className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
                                kpis.estimatedProfit >= 0 ? 'text-indigo-400' : 'text-red-400'
                            }`}
                        >
                            {formatAmount(kpis.estimatedProfit)}{' '}
                            <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                        </p>
                    </div>
                ) : (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">شيكات واردة مفتوحة قيد التحصيل</p>
                        <p className="text-2xl font-bold font-mono tabular-nums mt-2 text-indigo-400">
                            {formatAmount(kpis.openChecksTotal)}{' '}
                            <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                        </p>
                    </div>
                )}
            </div>

            {/* Live Stock & Reorder Point Alerts Panel for Sales */}
            {(alertsPanelSummary.totalCount > 0 || recentInvoiceReminder !== null) && (
                <section
                    aria-label="لوحة تنبيهات المخزون وحد الطلب في المبيعات"
                    className={`rounded-xl border transition-colors ${
                        alertsPanelSummary.selectedCount > 0 || alertsPanelSummary.outCount > 0
                            ? 'bg-gray-800/95 border-amber-500/40'
                            : 'bg-gray-800/90 border-gray-700/70'
                    }`}
                >
                    <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="flex items-start sm:items-center gap-3">
                            <div
                                className={`p-2 rounded-lg border shrink-0 ${
                                    alertsPanelSummary.outCount > 0
                                        ? 'bg-red-950/60 border-red-500/40 text-red-400'
                                        : 'bg-amber-950/60 border-amber-500/40 text-amber-400'
                                }`}
                            >
                                <BellIcon className="w-5 h-5" />
                            </div>
                            <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2">
                                    <h3 className="text-sm sm:text-base font-bold text-white">
                                        لوحة تنبيهات نواقص المخزون وحد الطلب
                                    </h3>
                                    {alertsPanelSummary.selectedCount > 0 && (
                                        <span className="px-2 py-0.5 rounded-md border border-indigo-400/50 bg-indigo-950/60 text-indigo-200 text-xs font-semibold font-mono tabular-nums">
                                            تذكير فوري للفاتورة: {formatArabicNumber(alertsPanelSummary.selectedCount)} صنف
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs text-gray-400">
                                    متابعة فورية للأصناف التي نفدت أو اقتربت من حد إعادة الطلب عند اختيارها في فاتورة البيع أو ضمن المستودعات المتاحة
                                </p>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5 text-xs">
                            <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                                {alertsPanelSummary.outCount > 0 && (
                                    <span className="px-2.5 py-1 rounded-md border border-red-500/40 bg-red-950/40 text-red-300 font-semibold">
                                        نفد: {formatArabicNumber(alertsPanelSummary.outCount)}
                                    </span>
                                )}
                                {alertsPanelSummary.belowCount > 0 && (
                                    <span className="px-2.5 py-1 rounded-md border border-amber-500/40 bg-amber-950/40 text-amber-300 font-semibold">
                                        دون حد الطلب: {formatArabicNumber(alertsPanelSummary.belowCount)}
                                    </span>
                                )}
                                {alertsPanelSummary.approachingCount > 0 && (
                                    <span className="px-2.5 py-1 rounded-md border border-yellow-500/40 bg-yellow-950/40 text-yellow-200 font-semibold">
                                        قريب من حد الطلب: {formatArabicNumber(alertsPanelSummary.approachingCount)}
                                    </span>
                                )}
                            </div>

                            {!activeDraftSnapshot && recentInvoiceReminder && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setRecentInvoiceReminder(null);
                                        setStockAlertFilter(prev => (prev === 'selected' ? 'all' : prev));
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-gray-900 hover:bg-gray-700 border border-gray-700 text-gray-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
                                    title="مسح تذكير آخر فاتورة"
                                >
                                    <XMarkIcon className="w-3.5 h-3.5" />
                                    مسح تذكير الفاتورة
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={() => setIsAlertsPanelOpen(prev => !prev)}
                                className="px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-gray-700 border border-gray-700 text-gray-200 font-medium transition-colors whitespace-nowrap shrink-0"
                            >
                                {isAlertsPanelOpen ? 'إخفاء التفاصيل' : 'عرض التفاصيل'}
                            </button>
                        </div>
                    </div>

                    {isAlertsPanelOpen && (
                        <div className="border-t border-gray-700/70 p-4 space-y-4">
                            {/* Filter Tabs */}
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="inline-flex flex-wrap bg-gray-900 p-1 rounded-lg border border-gray-700/70 gap-1">
                                    {(
                                        [
                                            {
                                                id: 'all' as const,
                                                label: `الكل (${formatArabicNumber(
                                                    alertsPanelSummary.totalCount
                                                )})`,
                                            },
                                            ...(alertsPanelSummary.selectedCount > 0
                                                ? [
                                                      {
                                                          id: 'selected' as const,
                                                          label: `مختارة بالفاتورة (${formatArabicNumber(
                                                              alertsPanelSummary.selectedCount
                                                          )})`,
                                                      },
                                                  ]
                                                : []),
                                            {
                                                id: 'out' as const,
                                                label: `نفد الرصيد (${formatArabicNumber(
                                                    alertsPanelSummary.outCount
                                                )})`,
                                            },
                                            {
                                                id: 'below_reorder' as const,
                                                label: `دون حد الطلب (${formatArabicNumber(
                                                    alertsPanelSummary.belowCount
                                                )})`,
                                            },
                                            {
                                                id: 'approaching' as const,
                                                label: `اقترب من حد الطلب (${formatArabicNumber(
                                                    alertsPanelSummary.approachingCount
                                                )})`,
                                            },
                                        ]
                                    ).map(tab => (
                                        <button
                                            key={tab.id}
                                            type="button"
                                            onClick={() => setStockAlertFilter(tab.id)}
                                            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 font-mono tabular-nums ${
                                                effectiveStockAlertFilter === tab.id
                                                    ? 'bg-indigo-600 text-white'
                                                    : 'text-gray-400 hover:text-white'
                                            }`}
                                        >
                                            {tab.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Highlighted Immediate Reminder for Items Selected in Invoice */}
                            {filteredSelectedAlerts.length > 0 && (
                                <div className="space-y-2">
                                    <div className="flex items-center justify-between text-xs font-semibold text-indigo-300">
                                        <span>
                                            {activeDraftSnapshot
                                                ? 'تذكير فوري بالأصناف المختارة الآن في مسودة الفاتورة'
                                                : `تذكير بالأصناف المختارة في الفاتورة${
                                                      recentInvoiceReminder?.invoiceId
                                                          ? ` (${toArabicDigits(recentInvoiceReminder.invoiceId)})`
                                                          : ''
                                                  }`}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                                        {filteredSelectedAlerts.map(alert => {
                                            const isOut = alert.severity === 'out';
                                            const isBelow = alert.severity === 'below_reorder';
                                            const statusLabel = isOut
                                                ? alert.currentWhStock <= 0
                                                    ? 'نفد من المستودع'
                                                    : alert.isInsufficient
                                                    ? 'عجز بالكمية'
                                                    : 'سينفد بعد الفاتورة'
                                                : isBelow
                                                ? 'عند / دون حد الطلب'
                                                : 'اقترب من حد الطلب';

                                            return (
                                                <div
                                                    key={`sel_${alert.item.id}`}
                                                    className={`p-3 rounded-lg border text-xs space-y-2 ${
                                                        isOut
                                                            ? 'bg-red-950/35 border-red-500/45'
                                                            : isBelow
                                                            ? 'bg-amber-950/30 border-amber-500/40'
                                                            : 'bg-yellow-950/25 border-yellow-500/35'
                                                    }`}
                                                >
                                                    <div className="flex items-start justify-between gap-2">
                                                        <div className="min-w-0">
                                                            <p className="font-bold text-white truncate">
                                                                {alert.item.name}
                                                            </p>
                                                            <p className="text-[11px] text-gray-400 font-mono tabular-nums mt-0.5">
                                                                {toArabicDigits(alert.item.sku)} · {alert.warehouseName}
                                                            </p>
                                                        </div>
                                                        <span
                                                            className={`px-2 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                                                                isOut
                                                                    ? 'bg-red-950/70 border-red-500/40 text-red-300'
                                                                    : isBelow
                                                                    ? 'bg-amber-950/70 border-amber-500/40 text-amber-300'
                                                                    : 'bg-yellow-950/70 border-yellow-500/40 text-yellow-200'
                                                            }`}
                                                        >
                                                            {statusLabel}
                                                        </span>
                                                    </div>

                                                    <p className="text-[11px] text-gray-200">{alert.reasonText}</p>

                                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-gray-300">
                                                        <span>
                                                            المتاح بالمستودع:{' '}
                                                            <strong className="text-white">
                                                                {formatArabicNumber(alert.currentWhStock)}
                                                            </strong>
                                                        </span>
                                                        {activeDraftSnapshot && (
                                                            <>
                                                                <span>
                                                                    المطلوب: {formatArabicNumber(alert.requestedQty)}
                                                                </span>
                                                                <span>
                                                                    المتبقي بعد البيع:{' '}
                                                                    <strong
                                                                        className={
                                                                            alert.afterSaleStock <= 0
                                                                                ? 'text-red-400'
                                                                                : 'text-amber-300'
                                                                        }
                                                                    >
                                                                        {formatArabicNumber(
                                                                            Math.max(0, alert.afterSaleStock)
                                                                        )}
                                                                    </strong>
                                                                </span>
                                                            </>
                                                        )}
                                                        <span>حد الطلب: {formatArabicNumber(alert.reorderPoint)}</span>
                                                        {alert.otherWarehousesStock > 0 && (
                                                            <span className="text-sky-300">
                                                                بمخازن أخرى:{' '}
                                                                {formatArabicNumber(alert.otherWarehousesStock)}
                                                            </span>
                                                        )}
                                                    </div>

                                                    <div className="flex items-center justify-end gap-2 pt-1 border-t border-gray-700/50">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setAnalyticsSearch(alert.item.sku);
                                                                setActiveTab('analytics');
                                                            }}
                                                            className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 hover:underline"
                                                        >
                                                            تحليل الصنف
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* Catalog Watchlist for Remaining Low / Approaching / Out Items */}
                            {effectiveStockAlertFilter !== 'selected' && filteredCatalogAlerts.length > 0 && (
                                <div className="space-y-2">
                                    {filteredSelectedAlerts.length > 0 && (
                                        <p className="text-xs font-semibold text-gray-400">
                                            بقية الأصناف التي تحتاج متابعة في المخازن المتاحة
                                        </p>
                                    )}
                                    <div className="max-h-64 overflow-y-auto border border-gray-700/70 rounded-lg">
                                        <table className="w-full text-right text-xs">
                                            <thead className="bg-gray-900/80 text-gray-400 border-b border-gray-700 sticky top-0">
                                                <tr>
                                                    <th className="py-2.5 px-3 font-medium">الصنف و SKU</th>
                                                    <th className="py-2.5 px-3 font-medium text-center">المتوفر</th>
                                                    <th className="py-2.5 px-3 font-medium text-center">حد الطلب</th>
                                                    <th className="py-2.5 px-3 font-medium">المستودع الأقل</th>
                                                    <th className="py-2.5 px-3 font-medium">الحالة</th>
                                                    <th className="py-2.5 px-3 font-medium text-center">إجراء</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-700/60">
                                                {filteredCatalogAlerts
                                                    .filter(a => !selectedAlertItemIds.has(a.item.id))
                                                    .map(alert => {
                                                        const isOut = alert.severity === 'out';
                                                        const isBelow = alert.severity === 'below_reorder';
                                                        return (
                                                            <tr
                                                                key={alert.item.id}
                                                                className="hover:bg-gray-700/25 transition-colors"
                                                            >
                                                                <td className="py-2 px-3">
                                                                    <div className="font-semibold text-white">
                                                                        {alert.item.name}
                                                                    </div>
                                                                    <div className="text-[11px] text-gray-400 font-mono tabular-nums">
                                                                        {toArabicDigits(alert.item.sku)} ·{' '}
                                                                        {alert.item.category}
                                                                    </div>
                                                                </td>
                                                                <td
                                                                    className={`py-2 px-3 text-center font-mono tabular-nums font-bold ${
                                                                        isOut
                                                                            ? 'text-red-400'
                                                                            : isBelow
                                                                            ? 'text-amber-400'
                                                                            : 'text-yellow-300'
                                                                    }`}
                                                                >
                                                                    {formatArabicNumber(alert.totalPermittedStock)}
                                                                </td>
                                                                <td className="py-2 px-3 text-center font-mono tabular-nums text-gray-300">
                                                                    {formatArabicNumber(alert.reorderPoint)}
                                                                </td>
                                                                <td className="py-2 px-3 text-gray-300 font-mono tabular-nums">
                                                                    {alert.lowestWarehouseName} (
                                                                    {formatArabicNumber(alert.lowestWarehouseQty)})
                                                                </td>
                                                                <td className="py-2 px-3 whitespace-nowrap">
                                                                    <span
                                                                        className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
                                                                            isOut
                                                                                ? 'bg-red-950/60 border-red-500/40 text-red-300'
                                                                                : isBelow
                                                                                ? 'bg-amber-950/60 border-amber-500/40 text-amber-300'
                                                                                : 'bg-yellow-950/60 border-yellow-500/40 text-yellow-200'
                                                                        }`}
                                                                    >
                                                                        {isOut
                                                                            ? 'نفد من المخزن'
                                                                            : isBelow
                                                                            ? 'عند / دون حد الطلب'
                                                                            : 'اقترب من حد الطلب'}
                                                                    </span>
                                                                </td>
                                                                <td className="py-2 px-3 text-center whitespace-nowrap">
                                                                    <div className="inline-flex items-center gap-2">
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => {
                                                                                setAnalyticsSearch(alert.item.sku);
                                                                                setActiveTab('analytics');
                                                                            }}
                                                                            className="px-2 py-1 rounded bg-gray-700/70 hover:bg-gray-600 text-gray-200 text-[11px] transition-colors"
                                                                        >
                                                                            التحليل
                                                                        </button>
                                                                        {alert.totalPermittedStock > 0 && (
                                                                            <button
                                                                                type="button"
                                                                                onClick={() =>
                                                                                    openNewSalesInvoice({
                                                                                        warehouseId:
                                                                                            alert.highestWarehouseQty >
                                                                                            0
                                                                                                ? alert.highestWarehouseId
                                                                                                : undefined,
                                                                                        lines: [
                                                                                            {
                                                                                                itemId: alert.item.id,
                                                                                                quantity: 1,
                                                                                                unitPrice:
                                                                                                    alert.item.salePrice,
                                                                                            },
                                                                                        ],
                                                                                    })
                                                                                }
                                                                                className="px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium transition-colors"
                                                                            >
                                                                                بيع
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            )}

                            {filteredSelectedAlerts.length === 0 && filteredCatalogAlerts.length === 0 && (
                                <p className="text-center text-xs text-gray-400 py-3">
                                    لا توجد أصناف مطابقة لهذه الفئة من التنبيهات حالياً.
                                </p>
                            )}
                        </div>
                    )}
                </section>
            )}

            {/* Workspace Segmented Navigation Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-700/80 pb-3">
                <div className="inline-flex bg-gray-800/90 p-1 rounded-lg border border-gray-700/70">
                    <button
                        type="button"
                        onClick={() => setActiveTab('invoices')}
                        className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'invoices' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        فواتير المبيعات ({formatArabicNumber(scopedSalesInvoices.length)})
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('customers')}
                        className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'customers' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        دليل العملاء وكشوف الحساب ({formatArabicNumber(customers.length)})
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('analytics')}
                        className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'analytics' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        {canViewCosts ? 'تحليل مبيعات الأصناف والربحية' : 'تحليل مبيعات الأصناف'}
                    </button>
                </div>

                {activeTab === 'invoices' && (
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={handleExportInvoicesCsv}
                            className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 font-medium py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير فواتير البيع CSV
                        </button>
                        <button
                            type="button"
                            onClick={handleExportInvoicesExcel}
                            className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير Excel
                        </button>
                    </div>
                )}
                {activeTab === 'customers' && (
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={handleExportCustomersCsv}
                            className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 font-medium py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير أرصدة العملاء CSV
                        </button>
                        <button
                            type="button"
                            onClick={handleExportCustomersExcel}
                            className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير Excel
                        </button>
                    </div>
                )}
                {activeTab === 'analytics' && (
                    <button
                        type="button"
                        onClick={handleExportAnalyticsExcel}
                        className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير Excel
                    </button>
                )}
            </div>

            {/* TAB 1: SALES INVOICES */}
            {activeTab === 'invoices' && (
                <div className="space-y-4">
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-4">
                        <div className="flex flex-wrap items-center gap-3">
                            <div className="inline-flex bg-gray-900 p-1 rounded-lg border border-gray-700/70">
                                {(
                                    [
                                        { id: 'all', label: 'الكل' },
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
                                            statusFilter === tab.id
                                                ? 'bg-indigo-600 text-white'
                                                : 'text-gray-400 hover:text-white'
                                        }`}
                                    >
                                        {tab.label}
                                    </button>
                                ))}
                            </div>

                            <select
                                value={selectedCustomerFilter}
                                onChange={e => setSelectedCustomerFilter(e.target.value)}
                                aria-label="تصفية حسب العميل"
                                className="bg-gray-900 text-gray-200 px-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                <option value="all">جميع العملاء ({formatArabicNumber(customers.length)})</option>
                                {customers.map(c => (
                                    <option key={c.id} value={c.id}>
                                        {c.name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                            <div className="relative flex-1 min-w-[200px]">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    placeholder="بحث برقم الفاتورة أو العميل..."
                                    value={invoiceSearch}
                                    onChange={e => setInvoiceSearch(e.target.value)}
                                    className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-xs"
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
                            {hasInvoiceFilters && (
                                <button
                                    type="button"
                                    onClick={resetInvoiceFilters}
                                    className="px-3 py-2 text-xs font-medium text-gray-300 hover:text-white bg-gray-700/60 hover:bg-gray-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                    مسح الفلاتر
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                        {filteredInvoices.length === 0 ? (
                            <div className="py-16 px-6 text-center space-y-4">
                                <div className="inline-flex p-3 rounded-xl bg-gray-900 text-gray-400 border border-gray-700">
                                    <DocumentTextIcon className="w-7 h-7" />
                                </div>
                                <div className="space-y-1">
                                    <p className="text-white font-semibold text-base">
                                        {hasInvoiceFilters
                                            ? 'لا توجد فواتير مبيعات مطابقة لمعايير البحث'
                                            : 'لا توجد فواتير مبيعات مسجلة حتى الآن'}
                                    </p>
                                    <p className="text-gray-400 text-sm">
                                        {hasInvoiceFilters
                                            ? 'جرب تعديل الفلاتر أو مسح البحث لعرض جميع الفواتير.'
                                            : 'أصدر أول فاتورة مبيعات لخصم المخزون وتحصيل الإيرادات ومتابعة الذمم.'}
                                    </p>
                                </div>
                                <div>
                                    {hasInvoiceFilters ? (
                                        <button
                                            type="button"
                                            onClick={resetInvoiceFilters}
                                            className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                                        >
                                            إعادة ضبط الفلاتر
                                        </button>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => openNewSalesInvoice()}
                                            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                                        >
                                            <PlusIcon className="w-4 h-4" />
                                            إنشاء أول فاتورة مبيعات
                                        </button>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                        <tr>
                                            <th className="py-3 px-4 font-medium">رقم الفاتورة</th>
                                            <th className="py-3 px-4 font-medium">التاريخ والمستودع</th>
                                            <th className="py-3 px-4 font-medium">العميل</th>
                                            <th className="py-3 px-4 font-medium text-center">البنود</th>
                                            <th className="py-3 px-4 font-medium">الحالة</th>
                                            <th className="py-3 px-4 font-medium text-left">الإجمالي</th>
                                            <th className="py-3 px-4 font-medium text-left">المحصل</th>
                                            <th className="py-3 px-4 font-medium text-left">المتبقي</th>
                                            <th className="py-3 px-4 font-medium text-center">إجراءات</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {filteredInvoices.map(inv => {
                                            const cus = customerMap.get(inv.customerId);
                                            const whName =
                                                warehouseMap.get(inv.warehouseId || '')?.name || 'المخزن الرئيسي';
                                            const status = inv.status ?? 'مدفوعة';
                                            const paid = round2(
                                                inv.paidAmount ?? (status === 'مدفوعة' ? inv.total : 0)
                                            );
                                            const remaining = round2(Math.max(0, inv.total - paid));
                                            const totalQty = inv.items.reduce((s, l) => s + getLineBaseQuantity(l), 0);
                                            const linkedTxCount = transactions.filter(
                                                t => t.reference === inv.id
                                            ).length;

                                            return (
                                                <tr
                                                    key={inv.id}
                                                    className="hover:bg-gray-700/30 transition-colors"
                                                >
                                                    <td className="py-3 px-4 font-mono tabular-nums font-semibold text-indigo-300 whitespace-nowrap">
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                setPreviewRecord({ kind: 'sales', invoice: inv })
                                                            }
                                                            className="hover:underline text-right"
                                                        >
                                                            {toArabicDigits(inv.id)}
                                                        </button>
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        <div className="font-mono tabular-nums text-xs text-gray-200">
                                                            {toArabicDigits(inv.date)}
                                                        </div>
                                                        <div className="text-xs text-gray-400 flex items-center gap-1.5 mt-0.5">
                                                            <span>{whName}</span>
                                                            <span aria-hidden="true">·</span>
                                                            <span>{inv.paymentMethod || 'نقدي'}</span>
                                                            {linkedTxCount > 0 && (
                                                                <>
                                                                    <span aria-hidden="true">·</span>
                                                                    <span className="font-mono tabular-nums">
                                                                        {formatArabicNumber(linkedTxCount)} إذن صرف
                                                                    </span>
                                                                </>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        {cus ? (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setStatementCustomer(cus);
                                                                    setStmtDateFrom('');
                                                                    setStmtDateTo('');
                                                                }}
                                                                className="font-medium text-white hover:text-indigo-300 transition-colors text-right"
                                                                title="عرض كشف حساب العميل"
                                                            >
                                                                {cus.name}
                                                            </button>
                                                        ) : (
                                                            <span className="text-gray-400">عميل نقدي</span>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4 text-center font-mono tabular-nums text-xs text-gray-300 whitespace-nowrap">
                                                        {formatArabicNumber(inv.items.length)} ({formatArabicNumber(totalQty)})
                                                    </td>
                                                    <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                                                        <span
                                                            className={
                                                                status === 'مدفوعة'
                                                                    ? 'text-emerald-400'
                                                                    : status === 'جزئية'
                                                                    ? 'text-amber-400'
                                                                    : 'text-red-400'
                                                            }
                                                        >
                                                            {status}
                                                        </span>
                                                    </td>
                                                    <td className="py-3 px-4 text-left font-mono tabular-nums font-bold text-white whitespace-nowrap">
                                                        {formatAmount(inv.total)} {currencySymbol}
                                                    </td>
                                                    <td className="py-3 px-4 text-left font-mono tabular-nums text-emerald-400 whitespace-nowrap">
                                                        {formatAmount(paid)} {currencySymbol}
                                                    </td>
                                                    <td className="py-3 px-4 text-left font-mono tabular-nums whitespace-nowrap">
                                                        <span
                                                            className={
                                                                remaining > 0.01
                                                                    ? 'text-amber-400 font-semibold'
                                                                    : 'text-gray-500'
                                                            }
                                                        >
                                                            {formatAmount(remaining)} {currencySymbol}
                                                        </span>
                                                    </td>
                                                    <td className="py-3 px-4 text-center whitespace-nowrap">
                                                        <div className="inline-flex items-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    setPreviewRecord({ kind: 'sales', invoice: inv })
                                                                }
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                                title="معاينة وطباعة الفاتورة"
                                                            >
                                                                <EyeIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => openEditSalesInvoice(inv)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-amber-600 text-gray-300 hover:text-white transition-colors"
                                                                title="تعديل الفاتورة"
                                                            >
                                                                <PencilIcon className="w-4 h-4" />
                                                            </button>
                                                            {status !== 'مدفوعة' && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openCollectionModal({ invoice: inv })}
                                                                    className="p-1.5 rounded-md bg-gray-700/70 hover:bg-emerald-600 text-gray-300 hover:text-white transition-colors"
                                                                    title="تحصيل دفعة أو تسوية الفاتورة"
                                                                >
                                                                    <BanknotesIcon className="w-4 h-4" />
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() => setDeletingInvoice(inv)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
                                                                title="حذف الفاتورة وإرجاع المخزون"
                                                            >
                                                                <TrashIcon className="w-4 h-4" />
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* TAB 2: CUSTOMERS DIRECTORY & SUB-LEDGER */}
            {activeTab === 'customers' && (
                <div className="space-y-4">
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
                        <div className="inline-flex bg-gray-900 p-1 rounded-lg border border-gray-700/70 self-start">
                            {(
                                [
                                    { id: 'all', label: 'الكل' },
                                    { id: 'active', label: 'نشط' },
                                    { id: 'with_balance', label: 'عليه مستحقات' },
                                    { id: 'inactive', label: 'موقوف' },
                                ] as const
                            ).map(tab => (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setCustomerModeFilter(tab.id)}
                                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                        customerModeFilter === tab.id
                                            ? 'bg-indigo-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    {tab.label}
                                </button>
                            ))}
                        </div>

                        <div className="relative flex-1 max-w-md">
                            <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                placeholder="بحث باسم العميل، التصنيف، الهاتف، أو الرقم الضريبي..."
                                value={customerSearch}
                                onChange={e => setCustomerSearch(e.target.value)}
                                className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                        {filteredCustomers.length === 0 ? (
                            <div className="py-16 px-6 text-center space-y-4">
                                <p className="text-white font-semibold">لا يوجد عملاء مطابقون لمعايير البحث</p>
                                <button
                                    type="button"
                                    onClick={openAddCustomer}
                                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
                                >
                                    <PlusIcon className="w-4 h-4" />
                                    إضافة عميل جديد
                                </button>
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                        <tr>
                                            <th className="py-3 px-4 font-medium">العميل والبيانات</th>
                                            <th className="py-3 px-4 font-medium">التواصل والضريبي</th>
                                            <th className="py-3 px-4 font-medium">الشروط والائتمان</th>
                                            <th className="py-3 px-4 font-medium text-center">الفواتير</th>
                                            <th className="py-3 px-4 font-medium text-left">إجمالي المبيعات</th>
                                            <th className="py-3 px-4 font-medium text-left">صافي الرصيد</th>
                                            <th className="py-3 px-4 font-medium text-center">إجراءات</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {filteredCustomers.map(cus => {
                                            const stat = customerBalances.get(cus.id);
                                            const bal = stat?.netBalance ?? 0;
                                            const isInactive = cus.isActive === false;
                                            const overLimit =
                                                cus.creditLimit !== undefined &&
                                                cus.creditLimit > 0 &&
                                                bal > cus.creditLimit;
                                            return (
                                                <tr
                                                    key={cus.id}
                                                    className={`hover:bg-gray-700/30 transition-colors ${
                                                        isInactive ? 'opacity-65' : ''
                                                    }`}
                                                >
                                                    <td className="py-3.5 px-4">
                                                        <div className="font-semibold text-white">
                                                            {cus.name}
                                                            {isInactive && (
                                                                <span className="mr-2 text-xs font-normal text-red-400">
                                                                    · موقوف
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-xs text-gray-400 mt-0.5">
                                                            {[cus.category, cus.address].filter(Boolean).join(' · ') || '—'}
                                                        </div>
                                                    </td>
                                                    <td className="py-3.5 px-4 text-xs">
                                                        <div className="text-gray-200 font-mono tabular-nums">
                                                            {cus.phone
                                                                ? toArabicDigits(cus.phone)
                                                                : cus.contact
                                                                ? toArabicDigits(cus.contact)
                                                                : '—'}
                                                        </div>
                                                        <div className="text-gray-400 mt-0.5 font-mono tabular-nums">
                                                            {[
                                                                cus.email,
                                                                cus.taxNumber ? `ضريبي: ${toArabicDigits(cus.taxNumber)}` : '',
                                                            ]
                                                                .filter(Boolean)
                                                                .join(' · ') || '—'}
                                                        </div>
                                                    </td>
                                                    <td className="py-3.5 px-4 text-xs">
                                                        <div className="text-gray-200 font-mono tabular-nums">
                                                            {cus.paymentTermsDays
                                                                ? `سداد خلال ${formatArabicNumber(cus.paymentTermsDays)} يوم`
                                                                : 'سداد فوري'}
                                                        </div>
                                                        <div className="text-gray-400 font-mono tabular-nums mt-0.5">
                                                            {cus.creditLimit && cus.creditLimit > 0
                                                                ? `الحد: ${formatAmount(cus.creditLimit)} ${currencySymbol}`
                                                                : 'بدون حد ائتماني'}
                                                        </div>
                                                        {overLimit && (
                                                            <div className="text-red-400 font-semibold mt-0.5">
                                                                تجاوز الحد الائتماني
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3.5 px-4 text-center font-mono tabular-nums">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setSelectedCustomerFilter(cus.id);
                                                                setActiveTab('invoices');
                                                            }}
                                                            className="text-indigo-300 hover:underline font-semibold"
                                                            title="عرض فواتير هذا العميل"
                                                        >
                                                            {formatArabicNumber(stat?.invoiceCount ?? 0)}
                                                        </button>
                                                    </td>
                                                    <td className="py-3.5 px-4 text-left font-mono tabular-nums font-semibold text-white whitespace-nowrap">
                                                        {formatAmount(stat?.totalInvoiced ?? 0)} {currencySymbol}
                                                    </td>
                                                    <td className="py-3.5 px-4 text-left font-mono tabular-nums whitespace-nowrap">
                                                        <div
                                                            className={`font-bold ${
                                                                bal > 0.01
                                                                    ? 'text-amber-400'
                                                                    : bal < -0.01
                                                                    ? 'text-sky-400'
                                                                    : 'text-emerald-400'
                                                            }`}
                                                        >
                                                            {bal > 0.01
                                                                ? `مدين: ${formatAmount(bal)}`
                                                                : bal < -0.01
                                                                ? `دفعة مقدمة: ${formatAmount(Math.abs(bal))}`
                                                                : '٠٫٠٠'}{' '}
                                                            {currencySymbol}
                                                        </div>
                                                        {stat && stat.openChecksCount > 0 && (
                                                            <div className="text-[11px] text-indigo-300 mt-0.5">
                                                                شيكات قيد التحصيل: {formatArabicNumber(stat.openChecksCount)} (
                                                                {formatAmount(stat.openChecksRemaining)})
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                                        <div className="inline-flex items-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setStatementCustomer(cus);
                                                                    setStmtDateFrom('');
                                                                    setStmtDateTo('');
                                                                }}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                                title="كشف حساب العميل التفصيلي"
                                                            >
                                                                <DocumentTextIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => openNewSalesInvoice({ customerId: cus.id })}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                                title="إصدار فاتورة مبيعات لهذا العميل"
                                                            >
                                                                <PlusIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => openCollectionModal({ customerId: cus.id })}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-emerald-600 text-gray-300 hover:text-white transition-colors"
                                                                title="تحصيل دفعة من العميل"
                                                            >
                                                                <BanknotesIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => openEditCustomer(cus)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-gray-600 text-gray-300 hover:text-white transition-colors"
                                                                title="تعديل بيانات العميل"
                                                            >
                                                                <PencilIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleRequestDeleteCustomer(cus)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
                                                                title="حذف العميل"
                                                            >
                                                                <TrashIcon className="w-4 h-4" />
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* TAB 3: ITEM SALES & PROFITABILITY ANALYTICS */}
            {activeTab === 'analytics' && (
                <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                    <div className="p-4 border-b border-gray-700/80 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                        <div>
                            <h3 className="text-base font-semibold text-white">
                                {canViewCosts ? 'تحليل حركة مبيعات الأصناف وهامش الربح التقديري' : 'تحليل حركة مبيعات الأصناف'}
                            </h3>
                            <p className="text-xs text-gray-400 mt-0.5">
                                {canViewCosts
                                    ? 'مقارنة سعر البيع وتكلفة الشراء الحالية للأصناف المباعة مع الكمية المتاحة للبيع فوراً'
                                    : 'متابعة كميات وإيرادات المبيعات لكل صنف مع الرصيد المتاح للبيع فوراً'}
                            </p>
                        </div>
                        <div className="relative min-w-[230px]">
                            <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                placeholder="بحث باسم الصنف أو SKU..."
                                value={analyticsSearch}
                                onChange={e => setAnalyticsSearch(e.target.value)}
                                className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                            <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                <tr>
                                    <th className="py-3 px-4 font-medium">الصنف و SKU</th>
                                    <th className="py-3 px-4 font-medium text-center">المتوفر بالمخازن</th>
                                    <th className="py-3 px-4 font-medium text-center">الكمية المباعة</th>
                                    <th className="py-3 px-4 font-medium text-left">إيراد المبيعات</th>
                                    {canViewCosts && (
                                        <>
                                            <th className="py-3 px-4 font-medium text-left">التكلفة التقديرية</th>
                                            <th className="py-3 px-4 font-medium text-left">الربح التقديري</th>
                                            <th className="py-3 px-4 font-medium text-center">الهامش %</th>
                                        </>
                                    )}
                                    <th className="py-3 px-4 font-medium text-center">بيع سريع</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-700/70">
                                {itemAnalytics.map(row => (
                                    <tr key={row.item.id} className="hover:bg-gray-700/30 transition-colors">
                                        <td className="py-3 px-4">
                                            <div className="font-semibold text-white">{row.item.name}</div>
                                            <div className="text-xs text-gray-400 font-mono tabular-nums mt-0.5">
                                                {toArabicDigits(row.item.sku)} · {row.item.category} · سعر البيع:{' '}
                                                {formatAmount(row.item.salePrice)} {currencySymbol}
                                            </div>
                                        </td>
                                        <td
                                            className={`py-3 px-4 text-center font-mono tabular-nums font-bold ${
                                                row.availableStock === 0
                                                    ? 'text-red-400'
                                                    : row.availableStock <= row.item.reorderPoint
                                                    ? 'text-amber-400'
                                                    : 'text-gray-200'
                                            }`}
                                        >
                                            {formatArabicNumber(row.availableStock)}
                                        </td>
                                        <td className="py-3 px-4 text-center font-mono tabular-nums text-gray-200">
                                            {formatArabicNumber(row.qtySold)} ({formatArabicNumber(row.invoiceCount)} فاتورة)
                                        </td>
                                        <td className="py-3 px-4 text-left font-mono tabular-nums font-semibold text-white whitespace-nowrap">
                                            {formatAmount(row.revenue)} {currencySymbol}
                                        </td>
                                        {canViewCosts && (
                                            <>
                                                <td className="py-3 px-4 text-left font-mono tabular-nums text-gray-300 whitespace-nowrap">
                                                    {formatAmount(row.cost)} {currencySymbol}
                                                </td>
                                                <td
                                                    className={`py-3 px-4 text-left font-mono tabular-nums font-bold whitespace-nowrap ${
                                                        row.profit >= 0 ? 'text-emerald-400' : 'text-red-400'
                                                    }`}
                                                >
                                                    {formatAmount(row.profit)} {currencySymbol}
                                                </td>
                                                <td className="py-3 px-4 text-center font-mono tabular-nums text-xs">
                                                    <span
                                                        className={
                                                            row.marginPct >= 20
                                                                ? 'text-emerald-400 font-semibold'
                                                                : row.marginPct > 0
                                                                ? 'text-amber-400 font-semibold'
                                                                : 'text-gray-400'
                                                        }
                                                    >
                                                        {formatArabicPercent(row.marginPct, 1)}
                                                    </span>
                                                </td>
                                            </>
                                        )}
                                        <td className="py-3 px-4 text-center whitespace-nowrap">
                                            <button
                                                type="button"
                                                disabled={row.availableStock === 0}
                                                onClick={() =>
                                                    openNewSalesInvoice({
                                                        lines: [
                                                            {
                                                                itemId: row.item.id,
                                                                quantity: 1,
                                                                unitPrice: row.item.salePrice,
                                                            },
                                                        ],
                                                    })
                                                }
                                                className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 disabled:bg-gray-700 disabled:text-gray-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                            >
                                                إنشاء بيع
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                                {itemAnalytics.length === 0 && (
                                    <tr>
                                        <td colSpan={canViewCosts ? 8 : 5} className="py-10 text-center text-gray-400 text-sm">
                                            لا توجد أصناف مطابقة للبحث.
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* MODAL 1: ADD / EDIT CUSTOMER */}
            <Modal
                isOpen={isCustomerModalOpen}
                onClose={() => setIsCustomerModalOpen(false)}
                size="md"
                title={editingCustomer ? `تعديل ملف العميل: ${editingCustomer.name}` : 'إضافة عميل جديد'}
                subtitle="إدارة بيانات الهوية والتواصل والحد الائتماني والرقم الضريبي للعميل"
            >
                <form onSubmit={handleSaveCustomer} className="space-y-5">
                    {cusFormError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {cusFormError}
                        </div>
                    )}

                    <div className="space-y-4">
                        <h4 className="text-xs font-semibold text-gray-400 border-b border-gray-700/70 pb-1.5">
                            بيانات الهوية والتواصل
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    اسم العميل / الشركة <span className="text-red-400">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    value={cusName}
                                    onChange={e => setCusName(e.target.value)}
                                    placeholder="مثال: شركة النيل للتجارة"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    فئة العميل / التصنيف
                                </label>
                                <input
                                    type="text"
                                    value={cusCategory}
                                    onChange={e => setCusCategory(e.target.value)}
                                    placeholder="مثال: تجزئة، جملة، شركات..."
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">رقم الهاتف</label>
                                <input
                                    type="text"
                                    value={cusPhone}
                                    onChange={e => setCusPhone(e.target.value)}
                                    placeholder="٠١٠xxxxxxxx"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    البريد الإلكتروني
                                </label>
                                <input
                                    type="email"
                                    value={cusEmail}
                                    onChange={e => setCusEmail(e.target.value)}
                                    placeholder="billing@customer.com"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">العنوان</label>
                                <input
                                    type="text"
                                    value={cusAddress}
                                    onChange={e => setCusAddress(e.target.value)}
                                    placeholder="المدينة - الحي - الشارع"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    ملخص التواصل بالفواتير
                                </label>
                                <input
                                    type="text"
                                    value={cusContact}
                                    onChange={e => setCusContact(e.target.value)}
                                    placeholder="يُنشأ تلقائياً من الهاتف والبريد إن تُرك فارغاً"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                        </div>
                    </div>

                    <div className="space-y-4">
                        <h4 className="text-xs font-semibold text-gray-400 border-b border-gray-700/70 pb-1.5">
                            الشروط الائتمانية والضريبية
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    الرقم الضريبي
                                </label>
                                <input
                                    type="text"
                                    value={cusTaxNumber}
                                    onChange={e => setCusTaxNumber(e.target.value)}
                                    placeholder="٢٠٠-xxx-xxx"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    مهلة السداد (أيام)
                                </label>
                                <ArabicNumberInput
                                    min={0}
                                    step={1}
                                    allowDecimal={false}
                                    value={cusPaymentTermsDays}
                                    onTextChange={val => setCusPaymentTermsDays(val)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    الحد الائتماني ({currencySymbol})
                                </label>
                                <ArabicNumberInput
                                    min={0}
                                    step={0.01}
                                    value={cusCreditLimit}
                                    onTextChange={val => setCusCreditLimit(val)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div className="sm:col-span-2">
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    نوع التسعير الافتراضي للعميل
                                </label>
                                <select
                                    value={cusPricingLevelName}
                                    onChange={e => setCusPricingLevelName(e.target.value)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                >
                                    <option value="">السعر الافتراضي للصنف</option>
                                    {availablePricingLevels.map(level => (
                                        <option key={level} value={level}>
                                            {level}
                                        </option>
                                    ))}
                                    {cusPricingLevelName &&
                                        !availablePricingLevels.some(
                                            level => level.toLowerCase() === cusPricingLevelName.toLowerCase()
                                        ) && (
                                            <option value={cusPricingLevelName}>
                                                {cusPricingLevelName} (غير معرّف حالياً على الأصناف)
                                            </option>
                                        )}
                                </select>
                                <p className="mt-1 text-[11px] text-gray-500">
                                    تُنشأ مستويات الأسعار من شاشة الأصناف، وتُطبّق تلقائياً في فواتير هذا العميل.
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center justify-between gap-4 pt-1">
                            <label className="inline-flex items-center gap-2 text-sm text-gray-200 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={cusIsActive}
                                    onChange={e => setCusIsActive(e.target.checked)}
                                    className="w-4 h-4 rounded border-gray-600 bg-gray-900 text-indigo-600 focus:ring-indigo-500"
                                />
                                عميل نشط (يظهر في قوائم فواتير البيع الجديدة)
                            </label>
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">ملاحظات داخلية</label>
                            <textarea
                                rows={2}
                                value={cusNotes}
                                onChange={e => setCusNotes(e.target.value)}
                                placeholder="سياسة الخصومات، عنوان التسليم البديل، أو ملاحظات التحصيل..."
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsCustomerModalOpen(false)}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white text-sm rounded-lg transition-colors"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold rounded-lg transition-colors"
                        >
                            {editingCustomer ? 'حفظ التعديلات' : 'حفظ العميل'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* MODAL 2: CUSTOMER COLLECTION / INVOICE SETTLEMENT */}
            <Modal
                isOpen={collectionModalState.isOpen}
                onClose={() => setCollectionModalState({ isOpen: false, invoice: null, customerId: '' })}
                size="md"
                title={
                    collectionModalState.invoice
                        ? `تحصيل وتسوية فاتورة المبيعات — ${toArabicDigits(collectionModalState.invoice.id)}`
                        : 'تسجيل سند دفعة من عميل'
                }
                subtitle="ينشئ تلقائياً سند قبض مالي وقيد يومية متوازن في الحسابات العامة"
            >
                <form onSubmit={handleSubmitCollection} className="space-y-4">
                    {colError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {colError}
                        </div>
                    )}

                    {collectionModalState.invoice ? (
                        <div className="p-4 rounded-lg bg-gray-900/70 border border-gray-700/80 grid grid-cols-3 gap-3 text-xs">
                            <div>
                                <p className="text-gray-400">العميل</p>
                                <p className="font-semibold text-white mt-1 truncate">
                                    {customerMap.get(collectionModalState.invoice.customerId)?.name || 'عميل'}
                                </p>
                            </div>
                            <div>
                                <p className="text-gray-400">إجمالي الفاتورة</p>
                                <p className="font-mono tabular-nums font-semibold text-gray-200 mt-1">
                                    {formatAmount(collectionModalState.invoice.total)} {currencySymbol}
                                </p>
                            </div>
                            <div>
                                <p className="text-gray-400">المتبقي للتحصيل</p>
                                <p className="font-mono tabular-nums font-bold text-amber-400 mt-1">
                                    {formatAmount(
                                        Math.max(
                                            0,
                                            collectionModalState.invoice.total -
                                                (collectionModalState.invoice.paidAmount ??
                                                    (collectionModalState.invoice.status === 'مدفوعة'
                                                        ? collectionModalState.invoice.total
                                                        : 0))
                                        )
                                    )}{' '}
                                    {currencySymbol}
                                </p>
                            </div>
                        </div>
                    ) : (
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">العميل الدافع</label>
                            <select
                                value={collectionModalState.customerId}
                                onChange={e => {
                                    const nextCusId = e.target.value;
                                    setCollectionModalState(prev => ({ ...prev, customerId: nextCusId }));
                                    const bal = Math.max(0, customerBalances.get(nextCusId)?.netBalance ?? 0);
                                    if (bal > 0.01) setColAmount(String(round2(bal)));
                                }}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {customers.map(c => {
                                    const b = customerBalances.get(c.id)?.netBalance ?? 0;
                                    return (
                                        <option key={c.id} value={c.id}>
                                            {c.name} — الرصيد: {formatAmount(b)} {currencySymbol}
                                        </option>
                                    );
                                })}
                            </select>
                        </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <div className="flex items-center justify-between mb-1.5">
                                <label className="text-xs font-medium text-gray-300">
                                    مبلغ التحصيل ({currencySymbol})
                                </label>
                                {collectionModalState.invoice && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const inv = collectionModalState.invoice!;
                                            const rem = round2(
                                                Math.max(
                                                    0,
                                                    inv.total -
                                                        (inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0))
                                                )
                                            );
                                            setColAmount(String(rem));
                                        }}
                                        className="text-[11px] text-indigo-400 hover:text-indigo-300"
                                    >
                                        تعبئة المتبقي بالكامل
                                    </button>
                                )}
                            </div>
                            <ArabicNumberInput
                                min={0.01}
                                step={0.01}
                                allowEmpty={true}
                                required
                                value={colAmount}
                                onTextChange={val => setColAmount(val)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">تاريخ التحصيل</label>
                            <input
                                type="date"
                                required
                                value={colDate}
                                onChange={e => setColDate(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">طريقة التحصيل</label>
                            <select
                                value={colMethod}
                                onChange={e => handleColMethodChange(e.target.value as 'نقدي' | 'تحويل بنكي')}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                <option value="نقدي">نقدي</option>
                                <option value="تحويل بنكي">تحويل بنكي</option>
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">حساب الإيداع (الخزينة/البنك)</label>
                            <select
                                value={colAccountId}
                                onChange={e => setColAccountId(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {treasuryAccounts.map(acc => (
                                    <option key={acc.id} value={acc.id}>
                                        {acc.code ? `${toArabicDigits(acc.code)} — ` : ''}
                                        {acc.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1.5">البيان / الملاحظات</label>
                        <input
                            type="text"
                            value={colNotes}
                            onChange={e => setColNotes(e.target.value)}
                            placeholder="رقم الإيصال أو ملاحظات التحصيل..."
                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setCollectionModalState({ isOpen: false, invoice: null, customerId: '' })}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white text-sm rounded-lg transition-colors"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-6 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg transition-colors"
                        >
                            تأكيد التحصيل وترحيل السند
                        </button>
                    </div>
                </form>
            </Modal>

            {/* MODAL 3: CUSTOMER STATEMENT OF ACCOUNT */}
            <Modal
                isOpen={!!statementCustomer}
                onClose={() => setStatementCustomer(null)}
                size="xl"
                title={statementCustomer ? `كشف حساب العميل — ${statementCustomer.name}` : 'كشف حساب العميل'}
                subtitle="تسلسل زمني مطابق لفواتير المبيعات والتحصيلات المباشرة وسندات القبض وأقساط الشيكات الواردة"
            >
                {statementCustomer && statementData && (
                    <div className="space-y-5">
                        <div className="no-print flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-gray-700">
                            <div className="flex flex-wrap items-center gap-2.5 text-xs">
                                <span className="text-gray-400">الفترة من</span>
                                <input
                                    type="date"
                                    value={stmtDateFrom}
                                    onChange={e => setStmtDateFrom(e.target.value)}
                                    className="bg-gray-900 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 font-mono tabular-nums"
                                />
                                <span className="text-gray-400">إلى</span>
                                <input
                                    type="date"
                                    value={stmtDateTo}
                                    onChange={e => setStmtDateTo(e.target.value)}
                                    className="bg-gray-900 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 font-mono tabular-nums"
                                />
                                {(stmtDateFrom || stmtDateTo) && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setStmtDateFrom('');
                                            setStmtDateTo('');
                                        }}
                                        className="px-2.5 py-1.5 rounded-lg bg-gray-700 text-gray-200 hover:bg-gray-600"
                                    >
                                        الكل
                                    </button>
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => openCollectionModal({ customerId: statementCustomer.id })}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <BanknotesIcon className="w-4 h-4" />
                                    تحصيل دفعة من العميل
                                </button>
                                <button
                                    type="button"
                                    onClick={handleExportStatementCsv}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                                >
                                    <ArrowDownTrayIcon className="w-4 h-4" />
                                    تصدير CSV
                                </button>
                                <button
                                    type="button"
                                    onClick={handleExportStatementExcel}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <ArrowDownTrayIcon className="w-4 h-4" />
                                    تصدير Excel
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setStatementPrintState({
                                            open: true,
                                            autoPrint: !resolvePrintSettings(settings).showPreviewBeforePrint,
                                        })
                                    }
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    معاينة وطباعة / PDF
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setStatementPrintState({ open: true, autoPrint: true })}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-indigo-500/40 text-indigo-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    طباعة مباشرة
                                </button>
                            </div>
                        </div>

                        <div className="space-y-4">
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                    <p className="text-xs text-gray-400">مبيعات الفترة (مدين على العميل)</p>
                                    <p className="text-lg font-bold text-white font-mono tabular-nums mt-1">
                                        {formatAmount(statementData.periodDebits)} {currencySymbol}
                                    </p>
                                </div>
                                <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                    <p className="text-xs text-gray-400">تحصيلات الفترة (دائن محصل)</p>
                                    <p className="text-lg font-bold text-emerald-400 font-mono tabular-nums mt-1">
                                        {formatAmount(statementData.periodCredits)} {currencySymbol}
                                    </p>
                                </div>
                                <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                    <p className="text-xs text-gray-400">شيكات واردة تحت التحصيل ({formatArabicNumber(statementData.openChecksCount)})</p>
                                    <p className="text-lg font-bold text-indigo-400 font-mono tabular-nums mt-1">
                                        {formatAmount(statementData.openChecksRemaining)} {currencySymbol}
                                    </p>
                                </div>
                                <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                    <p className="text-xs text-gray-400">الرصيد الختامي المستحق</p>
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
                                                <th className="py-2.5 px-3 font-medium">التاريخ</th>
                                                <th className="py-2.5 px-3 font-medium">المرجع</th>
                                                <th className="py-2.5 px-3 font-medium">النوع</th>
                                                <th className="py-2.5 px-3 font-medium">البيان</th>
                                                <th className="py-2.5 px-3 font-medium text-left">على العميل (فاتورة)</th>
                                                <th className="py-2.5 px-3 font-medium text-left">محصل من العميل</th>
                                                <th className="py-2.5 px-3 font-medium text-left">الرصيد</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-700/70">
                                            {stmtDateFrom && (
                                                <tr className="bg-gray-900/40 text-gray-300">
                                                    <td className="py-2.5 px-3 font-mono tabular-nums">{toArabicDigits(stmtDateFrom)}</td>
                                                    <td className="py-2.5 px-3">—</td>
                                                    <td className="py-2.5 px-3 font-medium">رصيد سابق</td>
                                                    <td className="py-2.5 px-3 text-gray-400">رصيد مرحل قبل بداية الفترة</td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums">—</td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums">—</td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold">
                                                        {formatAmount(statementData.openingBeforeFilter)}
                                                    </td>
                                                </tr>
                                            )}
                                            {statementData.rows.map(row => (
                                                <tr key={row.id} className="hover:bg-gray-700/20">
                                                    <td className="py-2.5 px-3 font-mono tabular-nums text-gray-300 whitespace-nowrap">
                                                        {toArabicDigits(row.date)}
                                                    </td>
                                                    <td className="py-2.5 px-3 font-mono tabular-nums text-indigo-300 whitespace-nowrap">
                                                        {row.linkedInvoice ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        setPreviewRecord({
                                                                            kind: 'sales',
                                                                            invoice: row.linkedInvoice!,
                                                                        })
                                                                    }
                                                                    className="hover:underline"
                                                                >
                                                                    {toArabicDigits(row.docRef)}
                                                                </button>
                                                            ) : (
                                                                toArabicDigits(row.docRef)
                                                            )}
                                                    </td>
                                                    <td className="py-2.5 px-3 text-gray-200 whitespace-nowrap font-medium">
                                                        {row.typeLabel}
                                                    </td>
                                                    <td
                                                        className="py-2.5 px-3 text-gray-300 max-w-xs truncate"
                                                        title={row.description}
                                                    >
                                                        {row.description}
                                                    </td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-white whitespace-nowrap">
                                                        {row.debitToCustomer > 0 ? formatAmount(row.debitToCustomer) : '—'}
                                                    </td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-emerald-400 whitespace-nowrap">
                                                        {row.creditFromCustomer > 0
                                                            ? formatAmount(row.creditFromCustomer)
                                                            : '—'}
                                                    </td>
                                                    <td
                                                        className={`py-2.5 px-3 text-left font-mono tabular-nums font-bold whitespace-nowrap ${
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
                                            {statementData.rows.length === 0 && (
                                                <tr>
                                                    <td colSpan={7} className="py-10 text-center text-gray-400 text-sm">
                                                        لا توجد حركات مسجلة لهذا العميل في الفترة المختارة.
                                                    </td>
                                                </tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </Modal>

            {/* CONFIRM DELETE CUSTOMER */}
            <ConfirmModal
                isOpen={!!deletingCustomer}
                onClose={() => setDeletingCustomer(null)}
                onConfirm={handleConfirmDeleteCustomer}
                title="تأكيد حذف العميل"
                message={deletingCustomer ? `هل أنت متأكد من حذف العميل "${deletingCustomer.name}"؟` : ''}
                confirmLabel="حذف العميل"
                variant="danger"
            />

            {/* CONFIRM DELETE SALES INVOICE */}
            <ConfirmModal
                isOpen={!!deletingInvoice}
                onClose={() => setDeletingInvoice(null)}
                onConfirm={handleConfirmDeleteInvoice}
                title="تأكيد حذف فاتورة المبيعات"
                message={
                    deletingInvoice
                        ? `سيتم حذف الفاتورة ${toArabicDigits(deletingInvoice.id)} وإرجاع الكميات المباعة إلى المستودع وحذف أذونات الصرف المرتبطة بها.`
                        : ''
                }
                details="ملاحظة: في حال وجود سندات قبض أو شيكات مرتبطة بالفاتورة، سيتم منع الحذف حفاظاً على سلامة الترابط المالي."
                confirmLabel="حذف الفاتورة وإرجاع المخزون"
                variant="danger"
            />

            {/* INVOICE BUILDER MODAL */}
            <InvoiceBuilderModal
                isOpen={isInvoiceModalOpen}
                onClose={() => {
                    setIsInvoiceModalOpen(false);
                    setEditingSalesInvoice(null);
                    setActiveDraftSnapshot(null);
                }}
                mode="sales"
                items={items}
                setItems={setItems}
                warehouses={warehouses}
                customers={customers}
                suppliers={EMPTY_SUPPLIERS}
                setSalesInvoices={setSalesInvoices}
                setPurchaseInvoices={dummySetPurchases}
                setTransactions={setTransactions}
                vouchers={vouchers}
                salesInvoices={salesInvoices}
                settings={settings}
                existingInvoiceIds={existingSalesInvoiceIds}
                editingInvoice={builderEditingRecord}
                initialPartyId={builderInitialPartyId}
                initialLines={builderInitialLines}
                initialWarehouseId={builderInitialWarehouseId}
                initialNotes={builderInitialNotes}
                allowedWarehouseIds={allowedWarehouseIds}
                canViewCosts={canViewCosts}
                currentUserName={currentUserName}
                onSalesDraftAlertsChange={handleSalesDraftAlertsChange}
                onCreated={invId => {
                    const last = lastOpenDraftRef.current;
                    if (last && last.lines.length > 0) {
                        setRecentInvoiceReminder({
                            warehouseId: last.warehouseId,
                            itemIds: Array.from(new Set(last.lines.map(l => l.itemId).filter(Boolean))),
                            invoiceId: invId,
                        });
                    }
                    showStatus('success', `تم إصدار فاتورة المبيعات ${toArabicDigits(invId)} وخصم الكميات من المستودع.`);
                }}
                onUpdated={invId => {
                    const last = lastOpenDraftRef.current;
                    if (last && last.lines.length > 0) {
                        setRecentInvoiceReminder({
                            warehouseId: last.warehouseId,
                            itemIds: Array.from(new Set(last.lines.map(l => l.itemId).filter(Boolean))),
                            invoiceId: invId,
                        });
                    }
                    showStatus('success', `تم تحديث فاتورة المبيعات ${toArabicDigits(invId)} ومزامنة المخزون والحركات.`);
                }}
            />

            {/* INVOICE PREVIEW & PRINT MODAL */}
            <InvoicePreviewModal
                record={previewRecord}
                onClose={() => setPreviewRecord(null)}
                items={items}
                warehouses={warehouses}
                customers={customers}
                suppliers={[]}
                transactions={transactions}
                vouchers={vouchers}
                onMarkPaid={handleMarkPaid}
                onRecordPayment={rec => {
                    setPreviewRecord(null);
                    if (rec.kind === 'sales') openCollectionModal({ invoice: rec.invoice });
                }}
                onEdit={rec => {
                    if (rec.kind === 'sales') openEditSalesInvoice(rec.invoice);
                }}
                settings={settings}
            />

            {/* CUSTOMER STATEMENT PRINT PREVIEW STUDIO */}
            <PrintPreviewModal
                isOpen={statementPrintState.open && !!statementCustomer && !!statementData}
                onClose={() => setStatementPrintState({ open: false, autoPrint: false })}
                payload={
                    statementCustomer && statementData
                        ? ({
                              kind: 'table',
                              domain: 'statement',
                              docKey: `cust_stmt:${statementCustomer.id}`,
                              title: `كشف حساب العميل — ${statementCustomer.name}`,
                              subtitle: `تسلسل زمني مطابق لفواتير المبيعات والتحصيلات وسندات القبض${stmtDateFrom || stmtDateTo ? ` (${toArabicDigits(stmtDateFrom || 'البداية')} إلى ${toArabicDigits(stmtDateTo || 'الآن')})` : ''}`,
                              docRef: statementCustomer.taxNumber || statementCustomer.id,
                              currencySymbol,
                              companyName: settings?.companyName || 'نظام إدارة المخازن والمحاسبة',
                              taxNumber: settings?.taxNumber,
                              companyPhone: settings?.companyPhone,
                              companyAddress: settings?.companyAddress,
                              metaPairs: [
                                  { label: 'العميل', value: statementCustomer.name },
                                  { label: 'بيانات التواصل', value: statementCustomer.contact ? toArabicDigits(statementCustomer.contact) : '—' },
                                  { label: 'الفترة من', value: stmtDateFrom ? toArabicDigits(stmtDateFrom) : 'بداية التعامل' },
                                  { label: 'الفترة إلى', value: stmtDateTo ? toArabicDigits(stmtDateTo) : 'حتى تاريخه' },
                              ],
                              kpis: [
                                  { label: 'مبيعات الفترة (مدين)', value: `${formatAmount(statementData.periodDebits)} ${currencySymbol}` },
                                  { label: 'تحصيلات الفترة (دائن)', value: `${formatAmount(statementData.periodCredits)} ${currencySymbol}`, tone: 'emerald' },
                                  { label: 'شيكات تحت التحصيل', value: `${formatAmount(statementData.openChecksRemaining)} ${currencySymbol}`, tone: 'indigo' },
                                  {
                                      label: 'الرصيد الختامي المستحق',
                                      value: `${formatAmount(statementData.closingBalance)} ${currencySymbol}`,
                                      tone: statementData.closingBalance > 0.01 ? 'amber' : 'emerald',
                                  },
                              ],
                              columns: [
                                  { key: 'date', label: 'التاريخ', mono: true },
                                  { key: 'docRef', label: 'المرجع', mono: true },
                                  { key: 'typeLabel', label: 'النوع' },
                                  { key: 'description', label: 'البيان' },
                                  { key: 'debit', label: 'على العميل (فاتورة)', align: 'left', mono: true },
                                  { key: 'credit', label: 'محصل من العميل', align: 'left', mono: true },
                                  { key: 'balance', label: 'الرصيد', align: 'left', mono: true },
                              ],
                              rows: [
                                  ...(stmtDateFrom
                                      ? [
                                            {
                                                id: 'opening_row',
                                                cells: {
                                                    date: { display: toArabicDigits(stmtDateFrom) },
                                                    docRef: { display: '—' },
                                                    typeLabel: { display: 'رصيد سابق', bold: true },
                                                    description: { display: 'رصيد مرحل قبل بداية الفترة' },
                                                    debit: { display: '—' },
                                                    credit: { display: '—' },
                                                    balance: { display: formatAmount(statementData.openingBeforeFilter), bold: true },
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
                                          debit: { display: row.debitToCustomer > 0 ? formatAmount(row.debitToCustomer) : '—' },
                                          credit: {
                                              display: row.creditFromCustomer > 0 ? formatAmount(row.creditFromCustomer) : '—',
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
                              signatures: ['إعداد الحسابات', 'مراجعة المبيعات', 'مصادقة العميل'],
                          } as TablePrintPayload)
                        : null
                }
                settings={settings}
                autoExecutePrintOnOpen={statementPrintState.autoPrint}
            />
        </div>
    );
};

export default Sales;
