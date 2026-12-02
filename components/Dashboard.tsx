import React, { useMemo, useState } from 'react';
import type {
    Account,
    AppSettings,
    CheckInstallment,
    CheckStatus,
    Customer,
    InvoiceItem,
    Item,
    JournalEntry,
    PurchaseInvoice,
    SalesInvoice,
    Supplier,
    Transaction,
    Voucher,
    Warehouse,
} from '../types.ts';
import { buildInvoiceSettlementRecords } from '../utils/erpIntegrity.ts';
import { getAllowedWarehousesForUser } from '../utils/rbac.ts';
import InvoiceBuilderModal from './InvoiceBuilderModal.tsx';
import Modal from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import { formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import {
    BanknotesIcon,
    BellIcon,
    CheckCircleIcon,
    ShoppingCartIcon,
} from './icons/Icons.tsx';

type DashboardPageTarget =
    | 'items'
    | 'purchases'
    | 'sales'
    | 'invoices'
    | 'transactions'
    | 'warehouses'
    | 'vouchers';

interface DashboardProps {
    items: Item[];
    setItems?: React.Dispatch<React.SetStateAction<Item[]>>;
    warehouses: Warehouse[];
    transactions: Transaction[];
    setTransactions?: React.Dispatch<React.SetStateAction<Transaction[]>>;
    suppliers?: Supplier[];
    customers?: Customer[];
    purchaseInvoices?: PurchaseInvoice[];
    setPurchaseInvoices?: React.Dispatch<React.SetStateAction<PurchaseInvoice[]>>;
    salesInvoices?: SalesInvoice[];
    setSalesInvoices?: React.Dispatch<React.SetStateAction<SalesInvoice[]>>;
    vouchers?: Voucher[];
    setVouchers?: React.Dispatch<React.SetStateAction<Voucher[]>>;
    accounts?: Account[];
    journalEntries?: JournalEntry[];
    setJournalEntries?: React.Dispatch<React.SetStateAction<JournalEntry[]>>;
    settings?: AppSettings;
    currencySymbol?: string;
    onNavigate?: (page: DashboardPageTarget) => void;
    canViewCosts?: boolean;
    allowedWarehouseIds?: string[];
    canAccessTargetPage?: (page: DashboardPageTarget) => boolean;
    currentUserName?: string;
}

type AlertSeverityFilter = 'all' | 'out' | 'low';
type UpcomingTab = 'suppliers' | 'customers' | 'all';
type CheckAlertFilter = 'attention' | 'due_soon' | 'overdue' | 'partial' | 'all_open';
type CheckDirectionFilter = 'all' | 'incoming' | 'outgoing';

interface ReorderAlertRow {
    item: Item;
    totalStock: number;
    shortage: number;
    suggestedOrderQty: number;
    estimatedOrderCost: number;
    isOutOfStock: boolean;
    lowestWarehouseId: string;
    lowestWarehouseName: string;
    lowestWarehouseQty: number;
}

interface UpcomingScheduleItem {
    id: string;
    kind: 'purchase' | 'sales';
    invoiceId: string;
    partyName: string;
    issueDate: string;
    dueDate: string;
    daysRemaining: number;
    total: number;
    paidAmount: number;
    remainingAmount: number;
    status: 'مدفوعة' | 'آجلة' | 'جزئية';
    isSettled: boolean;
}

interface CheckAlertRow {
    voucher: Voucher;
    direction: 'incoming' | 'outgoing';
    partyName: string;
    dueDate: string;
    daysRemaining: number;
    totalAmount: number;
    settledAmount: number;
    remainingAmount: number;
    settledPercent: number;
    isOverdue: boolean;
    isBounced: boolean;
    isDueToday: boolean;
    isDueSoon: boolean;
    isPartiallySettled: boolean;
    isUrgentAttention: boolean;
    statusLabel: CheckStatus;
}

const dummySetItems: React.Dispatch<React.SetStateAction<Item[]>> = () => {};
const dummySetSales: React.Dispatch<React.SetStateAction<SalesInvoice[]>> = () => {};
const dummySetPurchases: React.Dispatch<React.SetStateAction<PurchaseInvoice[]>> = () => {};
const dummySetTransactions: React.Dispatch<React.SetStateAction<Transaction[]>> = () => {};

function round2(n: number): number {
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

function isSafeImageSrc(src?: string): boolean {
    if (!src) return false;
    const trimmed = src.trim();
    return (
        trimmed.startsWith('data:image/') ||
        trimmed.startsWith('https://') ||
        trimmed.startsWith('http://') ||
        trimmed.startsWith('/')
    );
}

function getNextJournalId(entries: JournalEntry[]): string {
    let maxNum = 0;
    for (const entry of entries) {
        const match = entry.id.match(/^JE-(\d+)$/);
        if (match) {
            const num = parseInt(match[1], 10);
            if (!Number.isNaN(num) && num > maxNum) maxNum = num;
        }
    }
    return `JE-${String(maxNum + 1).padStart(4, '0')}`;
}

function formatNum(n: number, decimals = 0): string {
    return formatArabicNumber(n, decimals);
}

function addDaysToIsoDate(isoDate: string, daysToAdd: number): string {
    const base = new Date(`${isoDate.slice(0, 10)}T00:00:00`);
    if (Number.isNaN(base.getTime())) return isoDate.slice(0, 10);
    base.setDate(base.getDate() + daysToAdd);
    const y = base.getFullYear();
    const m = String(base.getMonth() + 1).padStart(2, '0');
    const d = String(base.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function diffDaysFromToday(targetIsoDate: string): number {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const target = new Date(`${targetIsoDate.slice(0, 10)}T00:00:00`).getTime();
    if (Number.isNaN(target)) return 0;
    return Math.round((target - todayStart) / (1000 * 60 * 60 * 24));
}

function getItemStockAcrossWarehouses(item: Item, warehouses: Warehouse[]): number {
    if (warehouses.length === 0) {
        return Object.values(item.stock).reduce((sum: number, q) => sum + Math.max(0, Number(q) || 0), 0);
    }
    return warehouses.reduce(
        (sum: number, wh) => sum + Math.max(0, Number(item.stock[wh.id] ?? 0)),
        0
    );
}

const Dashboard: React.FC<DashboardProps> = ({
    items,
    setItems,
    warehouses,
    transactions,
    setTransactions,
    suppliers = [],
    customers = [],
    purchaseInvoices = [],
    setPurchaseInvoices,
    salesInvoices = [],
    setSalesInvoices,
    vouchers = [],
    setVouchers,
    accounts = [],
    journalEntries = [],
    setJournalEntries,
    settings,
    currencySymbol: propCurrencySymbol,
    onNavigate,
    canViewCosts = true,
    allowedWarehouseIds,
    canAccessTargetPage,
    currentUserName,
}) => {
    const currencySymbol = settings?.currencySymbol || propCurrencySymbol || 'ج.م';
    const alertsEnabledInSettings = settings?.lowStockAlertEnabled ?? true;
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
    const canShowNav = (target: DashboardPageTarget) =>
        Boolean(onNavigate && (!canAccessTargetPage || canAccessTargetPage(target)));
    const canAccessPurchases = !canAccessTargetPage || canAccessTargetPage('purchases');

    const [severityFilter, setSeverityFilter] = useState<AlertSeverityFilter>('all');
    const [upcomingTab, setUpcomingTab] = useState<UpcomingTab>('suppliers');
    const [paymentTermDays, setPaymentTermDays] = useState<number>(30);
    const [showSettledSchedules, setShowSettledSchedules] = useState<boolean>(false);
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    // Checks Alerts State
    const [checkAlertFilter, setCheckAlertFilter] = useState<CheckAlertFilter>('attention');
    const [checkDirectionFilter, setCheckDirectionFilter] = useState<CheckDirectionFilter>('all');
    const [checkUpcomingDays, setCheckUpcomingDays] = useState<number>(14);

    // Quick Check Settlement Modal State
    const [checkSettleTarget, setCheckSettleTarget] = useState<CheckAlertRow | null>(null);
    const [checkSettleDate, setCheckSettleDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
    const [checkSettleAmount, setCheckSettleAmount] = useState<string>('');
    const [checkSettleMethod, setCheckSettleMethod] = useState<'نقدي' | 'تحويل بنكي' | 'شيك بديل'>('تحويل بنكي');
    const [checkSettleAccountId, setCheckSettleAccountId] = useState<string>('');
    const [checkSettleNotes, setCheckSettleNotes] = useState<string>('');
    const [checkSettleError, setCheckSettleError] = useState<string>('');
    const [checkImageBroken, setCheckImageBroken] = useState<boolean>(false);

    // Quick Purchase Supply Order Modal State
    const [isSupplyModalOpen, setIsSupplyModalOpen] = useState(false);
    const [supplyInitialLines, setSupplyInitialLines] = useState<InvoiceItem[]>([]);
    const [supplyInitialWarehouseId, setSupplyInitialWarehouseId] = useState<string>('');
    const [supplyInitialNotes, setSupplyInitialNotes] = useState<string>('');

    const showStatus = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 5000);
    };

    const itemMap = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
    const warehouseMap = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);
    const supplierMap = useMemo(() => new Map(suppliers.map(s => [s.id, s])), [suppliers]);
    const customerMap = useMemo(() => new Map(customers.map(c => [c.id, c])), [customers]);

    // Global Dashboard KPIs
    const dashboardStats = useMemo(() => {
        let totalUnits = 0;
        let totalStockValue = 0;
        let totalSaleValue = 0;

        items.forEach(item => {
            const qty = getItemStockAcrossWarehouses(item, permittedWarehouses);
            totalUnits += qty;
            totalStockValue += qty * item.purchasePrice;
            totalSaleValue += qty * item.salePrice;
        });

        const activeWarehouses = permittedWarehouses.filter(w => w.isActive !== false).length;

        return {
            totalItems: items.length,
            totalUnits,
            totalStockValue,
            totalSaleValue,
            activeWarehouses,
            totalWarehouses: permittedWarehouses.length,
        };
    }, [items, permittedWarehouses]);

    // Low-stock & Out-of-stock Reorder Alerts (stock <= reorderPoint)
    const reorderAlerts = useMemo<ReorderAlertRow[]>(() => {
        const activeOrAllWarehouses = permittedWarehouses.filter(w => w.isActive !== false);
        const whCandidates = activeOrAllWarehouses.length > 0 ? activeOrAllWarehouses : permittedWarehouses;

        const alerts: ReorderAlertRow[] = [];

        for (const item of items) {
            const totalStock = getItemStockAcrossWarehouses(item, permittedWarehouses);
            if (totalStock > item.reorderPoint) continue;

            const isOutOfStock = totalStock === 0;
            const shortage = Math.max(0, item.reorderPoint - totalStock);
            const targetBuffer = Math.max(item.reorderPoint * 2, item.reorderPoint + 5, 5);
            const suggestedOrderQty = Math.max(1, targetBuffer - totalStock);
            const estimatedOrderCost = suggestedOrderQty * item.purchasePrice;

            let lowestWh = whCandidates[0];
            let lowestQty = lowestWh ? Math.max(0, Number(item.stock[lowestWh.id] ?? 0)) : 0;
            for (const wh of whCandidates) {
                const qty = Math.max(0, Number(item.stock[wh.id] ?? 0));
                if (qty < lowestQty) {
                    lowestQty = qty;
                    lowestWh = wh;
                }
            }

            alerts.push({
                item,
                totalStock,
                shortage,
                suggestedOrderQty,
                estimatedOrderCost,
                isOutOfStock,
                lowestWarehouseId: lowestWh?.id || settings?.defaultWarehouseId || '',
                lowestWarehouseName: lowestWh?.name || 'المخزن الافتراضي',
                lowestWarehouseQty: lowestQty,
            });
        }

        // Most critical first: out-of-stock first, then lowest stock-to-reorder ratio
        return alerts.sort((a, b) => {
            if (a.isOutOfStock !== b.isOutOfStock) return a.isOutOfStock ? -1 : 1;
            const ratioA = a.totalStock / Math.max(1, a.item.reorderPoint);
            const ratioB = b.totalStock / Math.max(1, b.item.reorderPoint);
            if (ratioA !== ratioB) return ratioA - ratioB;
            return b.shortage - a.shortage;
        });
    }, [items, permittedWarehouses, settings]);

    const outOfStockCount = useMemo(
        () => reorderAlerts.filter(a => a.isOutOfStock).length,
        [reorderAlerts]
    );
    const lowOnlyCount = reorderAlerts.length - outOfStockCount;
    const totalEstimatedReplenishCost = useMemo(
        () => reorderAlerts.reduce((sum, row) => sum + row.estimatedOrderCost, 0),
        [reorderAlerts]
    );

    const filteredAlerts = useMemo(() => {
        if (severityFilter === 'out') return reorderAlerts.filter(a => a.isOutOfStock);
        if (severityFilter === 'low') return reorderAlerts.filter(a => !a.isOutOfStock);
        return reorderAlerts;
    }, [reorderAlerts, severityFilter]);

    // Upcoming Due Dates (Supplier Payables & Customer Receivables) derived from invoice dates
    const allScheduleItems = useMemo<UpcomingScheduleItem[]>(() => {
        const list: UpcomingScheduleItem[] = [];

        purchaseInvoices.forEach(inv => {
            const status = inv.status ?? 'مدفوعة';
            const paid = inv.paidAmount ?? (status === 'مدفوعة' ? inv.total : 0);
            const remaining = Math.max(0, Number((inv.total - paid).toFixed(2)));
            const isSettled = status === 'مدفوعة' || remaining <= 0;
            const dueDate = addDaysToIsoDate(inv.date, paymentTermDays);
            list.push({
                id: `pur_${inv.id}`,
                kind: 'purchase',
                invoiceId: inv.id,
                partyName: supplierMap.get(inv.supplierId)?.name || 'مورد غير معروف',
                issueDate: inv.date.slice(0, 10),
                dueDate,
                daysRemaining: diffDaysFromToday(dueDate),
                total: inv.total,
                paidAmount: paid,
                remainingAmount: remaining,
                status,
                isSettled,
            });
        });

        salesInvoices.forEach(inv => {
            const status = inv.status ?? 'مدفوعة';
            const paid = inv.paidAmount ?? (status === 'مدفوعة' ? inv.total : 0);
            const remaining = Math.max(0, Number((inv.total - paid).toFixed(2)));
            const isSettled = status === 'مدفوعة' || remaining <= 0;
            const dueDate = addDaysToIsoDate(inv.date, paymentTermDays);
            list.push({
                id: `sal_${inv.id}`,
                kind: 'sales',
                invoiceId: inv.id,
                partyName: customerMap.get(inv.customerId)?.name || 'عميل غير معروف',
                issueDate: inv.date.slice(0, 10),
                dueDate,
                daysRemaining: diffDaysFromToday(dueDate),
                total: inv.total,
                paidAmount: paid,
                remainingAmount: remaining,
                status,
                isSettled,
            });
        });

        // Sort: unsettled first, then earliest due date first
        return list.sort((a, b) => {
            if (a.isSettled !== b.isSettled) return a.isSettled ? 1 : -1;
            return a.dueDate.localeCompare(b.dueDate);
        });
    }, [purchaseInvoices, salesInvoices, supplierMap, customerMap, paymentTermDays]);

    const scheduleCounts = useMemo(() => {
        const pendingPurchases = allScheduleItems.filter(i => i.kind === 'purchase' && !i.isSettled);
        const pendingSales = allScheduleItems.filter(i => i.kind === 'sales' && !i.isSettled);
        const overduePurchases = pendingPurchases.filter(i => i.daysRemaining < 0).length;
        const overdueSales = pendingSales.filter(i => i.daysRemaining < 0).length;
        const totalPendingPurchaseAmount = pendingPurchases.reduce((s, i) => s + i.remainingAmount, 0);
        const totalPendingSalesAmount = pendingSales.reduce((s, i) => s + i.remainingAmount, 0);

        return {
            pendingPurchaseCount: pendingPurchases.length,
            pendingSalesCount: pendingSales.length,
            pendingAllCount: pendingPurchases.length + pendingSales.length,
            overduePurchases,
            overdueSales,
            totalPendingPurchaseAmount,
            totalPendingSalesAmount,
        };
    }, [allScheduleItems]);

    const visibleSchedules = useMemo(() => {
        return allScheduleItems.filter(item => {
            if (upcomingTab === 'suppliers' && item.kind !== 'purchase') return false;
            if (upcomingTab === 'customers' && item.kind !== 'sales') return false;
            if (!showSettledSchedules && item.isSettled) return false;
            return true;
        });
    }, [allScheduleItems, upcomingTab, showSettledSchedules]);

    const handleSettleSchedule = (entry: UpcomingScheduleItem) => {
        if (entry.kind === 'purchase') {
            if (!setPurchaseInvoices) return;
            const targetInv = purchaseInvoices.find(i => i.id === entry.invoiceId);
            if (targetInv) {
                const res = buildInvoiceSettlementRecords({
                    kind: 'purchase',
                    invoice: targetInv,
                    customers,
                    suppliers,
                    vouchers,
                    accounts,
                    journalEntries,
                });
                if (!res.alreadyPaid) {
                    if (res.newJournalEntry && setJournalEntries) {
                        setJournalEntries(prev => [...prev, res.newJournalEntry!]);
                    }
                    if (res.newVoucher && setVouchers) {
                        setVouchers(prev => [res.newVoucher!, ...prev]);
                    }
                }
            }
            setPurchaseInvoices(prev =>
                prev.map(inv =>
                    inv.id === entry.invoiceId
                        ? { ...inv, status: 'مدفوعة', paidAmount: inv.total }
                        : inv
                )
            );
            showStatus('success', `تم تسجيل سداد فاتورة المورد ${entry.invoiceId} وتوثيق السند المالي والقيد المحاسبي.`);
        } else {
            if (!setSalesInvoices) return;
            const targetInv = salesInvoices.find(i => i.id === entry.invoiceId);
            if (targetInv) {
                const res = buildInvoiceSettlementRecords({
                    kind: 'sales',
                    invoice: targetInv,
                    customers,
                    suppliers,
                    vouchers,
                    accounts,
                    journalEntries,
                });
                if (!res.alreadyPaid) {
                    if (res.newJournalEntry && setJournalEntries) {
                        setJournalEntries(prev => [...prev, res.newJournalEntry!]);
                    }
                    if (res.newVoucher && setVouchers) {
                        setVouchers(prev => [res.newVoucher!, ...prev]);
                    }
                }
            }
            setSalesInvoices(prev =>
                prev.map(inv =>
                    inv.id === entry.invoiceId
                        ? { ...inv, status: 'مدفوعة', paidAmount: inv.total }
                        : inv
                )
            );
            showStatus('success', `تم تسجيل تحصيل فاتورة العميل ${entry.invoiceId} وتوثيق السند المالي والقيد المحاسبي.`);
        }
    };

    // Checks Due Soon & Unsettled / Partially Settled Portfolio Alerts
    const openCheckAlerts = useMemo<CheckAlertRow[]>(() => {
        const list: CheckAlertRow[] = [];

        for (const v of vouchers) {
            if (v.type !== 'قبض شيك' && v.type !== 'صرف شيك') continue;

            const installmentsSum = (v.checkInstallments ?? []).reduce(
                (sum, inst) => sum + (Number(inst.amount) || 0),
                0
            );
            const settledAmount = round2(v.settledAmount ?? installmentsSum);
            const totalAmount = round2(Number(v.amount) || 0);
            const remainingAmount = round2(Math.max(0, totalAmount - settledAmount));

            const isCompletedStatus =
                v.checkStatus === 'محصّل بالكامل' || v.checkStatus === 'مسدد بالكامل';
            if (isCompletedStatus || remainingAmount <= 0.01) continue;

            const direction: 'incoming' | 'outgoing' = v.type === 'قبض شيك' ? 'incoming' : 'outgoing';
            const partyName =
                (v.customerId && customerMap.get(v.customerId)?.name) ||
                (v.supplierId && supplierMap.get(v.supplierId)?.name) ||
                v.partyName ||
                (direction === 'incoming' ? 'عميل' : 'مورد');

            const dueDate = (v.dueDate || v.date).slice(0, 10);
            const daysRemaining = diffDaysFromToday(dueDate);
            const isBounced = v.checkStatus === 'مرتد';
            const isOverdue = !isBounced && daysRemaining < 0;
            const isDueToday = !isBounced && daysRemaining === 0;
            const isDueSoon = !isBounced && daysRemaining > 0 && daysRemaining <= checkUpcomingDays;
            const isPartiallySettled = settledAmount > 0.01 && remainingAmount > 0.01;
            const isUrgentAttention = isBounced || isOverdue || isDueToday || isDueSoon;

            const statusLabel: CheckStatus =
                v.checkStatus ||
                (direction === 'incoming'
                    ? isPartiallySettled
                        ? 'محصّل جزئياً'
                        : 'تحت التحصيل'
                    : isPartiallySettled
                    ? 'مسدد جزئياً'
                    : 'قيد السداد');

            const settledPercent =
                totalAmount > 0 ? Math.min(100, Math.round((settledAmount / totalAmount) * 100)) : 0;

            list.push({
                voucher: v,
                direction,
                partyName,
                dueDate,
                daysRemaining,
                totalAmount,
                settledAmount,
                remainingAmount,
                settledPercent,
                isOverdue,
                isBounced,
                isDueToday,
                isDueSoon,
                isPartiallySettled,
                isUrgentAttention,
                statusLabel,
            });
        }

        // Priority sort: bounced/overdue first, then nearest dueDate, then largest remaining amount
        return list.sort((a, b) => {
            const aUrgency = a.isBounced ? -2 : a.isOverdue ? -1 : a.isDueToday ? 0 : 1;
            const bUrgency = b.isBounced ? -2 : b.isOverdue ? -1 : b.isDueToday ? 0 : 1;
            if (aUrgency !== bUrgency) return aUrgency - bUrgency;
            if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining;
            return b.remainingAmount - a.remainingAmount;
        });
    }, [vouchers, customerMap, supplierMap, checkUpcomingDays]);

    const checkAlertCounts = useMemo(() => {
        const directionScoped = openCheckAlerts.filter(row => {
            if (checkDirectionFilter === 'incoming') return row.direction === 'incoming';
            if (checkDirectionFilter === 'outgoing') return row.direction === 'outgoing';
            return true;
        });

        const attention = directionScoped.filter(r => r.isUrgentAttention);
        const dueSoon = directionScoped.filter(r => r.isDueToday || r.isDueSoon);
        const overdue = directionScoped.filter(r => r.isOverdue || r.isBounced);
        const partial = directionScoped.filter(r => r.isPartiallySettled);

        const remainingIncomingAttention = round2(
            attention.filter(r => r.direction === 'incoming').reduce((s, r) => s + r.remainingAmount, 0)
        );
        const remainingOutgoingAttention = round2(
            attention.filter(r => r.direction === 'outgoing').reduce((s, r) => s + r.remainingAmount, 0)
        );
        const totalRemainingAllOpen = round2(
            directionScoped.reduce((s, r) => s + r.remainingAmount, 0)
        );

        return {
            attentionCount: attention.length,
            dueSoonCount: dueSoon.length,
            overdueCount: overdue.length,
            partialCount: partial.length,
            allOpenCount: directionScoped.length,
            remainingIncomingAttention,
            remainingOutgoingAttention,
            totalRemainingAllOpen,
        };
    }, [openCheckAlerts, checkDirectionFilter]);

    const visibleCheckAlerts = useMemo(() => {
        return openCheckAlerts.filter(row => {
            if (checkDirectionFilter === 'incoming' && row.direction !== 'incoming') return false;
            if (checkDirectionFilter === 'outgoing' && row.direction !== 'outgoing') return false;

            switch (checkAlertFilter) {
                case 'attention':
                    return row.isUrgentAttention;
                case 'due_soon':
                    return row.isDueToday || row.isDueSoon;
                case 'overdue':
                    return row.isOverdue || row.isBounced;
                case 'partial':
                    return row.isPartiallySettled;
                default:
                    return true;
            }
        });
    }, [openCheckAlerts, checkDirectionFilter, checkAlertFilter]);

    const treasuryAccounts = useMemo(() => {
        const assets = accounts.filter(a => a.type === 'أصل');
        const preferred = assets.filter(
            a =>
                a.code === '1101' ||
                a.code === '1102' ||
                a.name.includes('صندوق') ||
                a.name.includes('خزينة') ||
                a.name.includes('بنك') ||
                a.name.includes('نقد')
        );
        return preferred.length > 0 ? preferred : assets;
    }, [accounts]);

    const defaultCashAccountId = useMemo(
        () =>
            accounts.find(a => a.code === '1101' || a.name.includes('نقد') || a.name.includes('صندوق'))?.id ||
            accounts[0]?.id ||
            '',
        [accounts]
    );
    const defaultBankAccountId = useMemo(
        () =>
            accounts.find(a => a.code === '1102' || a.name.includes('بنك'))?.id ||
            defaultCashAccountId,
        [accounts, defaultCashAccountId]
    );
    const defaultCustomersAccId = useMemo(
        () => accounts.find(a => a.code === '1104' || a.name.includes('عملاء'))?.id || '',
        [accounts]
    );
    const defaultSuppliersAccId = useMemo(
        () => accounts.find(a => a.code === '2101' || a.name.includes('مورد'))?.id || '',
        [accounts]
    );

    const handleOpenCheckSettleModal = (row: CheckAlertRow) => {
        if (!setVouchers) {
            onNavigate?.('vouchers');
            return;
        }
        setCheckSettleTarget(row);
        setCheckSettleDate(new Date().toISOString().split('T')[0]);
        setCheckSettleAmount(String(row.remainingAmount));
        setCheckSettleMethod('تحويل بنكي');
        setCheckSettleAccountId(defaultBankAccountId || defaultCashAccountId);
        setCheckSettleNotes('');
        setCheckSettleError('');
        setCheckImageBroken(false);
    };

    const handleConfirmCheckSettlement = (e: React.FormEvent) => {
        e.preventDefault();
        if (!checkSettleTarget || !setVouchers) return;
        setCheckSettleError('');

        const payVal = round2(Number(checkSettleAmount));
        if (!payVal || Number.isNaN(payVal) || payVal <= 0) {
            setCheckSettleError('يرجى إدخال مبلغ صحيح أكبر من صفر.');
            return;
        }
        if (payVal > checkSettleTarget.remainingAmount + 0.01) {
            setCheckSettleError(
                `المبلغ المدخل يتجاوز المتبقي من الشيك (${formatNum(checkSettleTarget.remainingAmount, 2)} ${currencySymbol}).`
            );
            return;
        }

        const v = checkSettleTarget.voucher;
        const isIncoming = v.type === 'قبض شيك';
        const nextSettled = round2(Math.min(checkSettleTarget.totalAmount, checkSettleTarget.settledAmount + payVal));
        const isFullySettled = nextSettled >= checkSettleTarget.totalAmount - 0.01;
        const nextStatus: CheckStatus = isIncoming
            ? isFullySettled
                ? 'محصّل بالكامل'
                : 'محصّل جزئياً'
            : isFullySettled
            ? 'مسدد بالكامل'
            : 'مسدد جزئياً';

        const counterAccId = isIncoming
            ? v.fromAccountId || defaultCustomersAccId
            : v.toAccountId || defaultSuppliersAccId;
        const treasuryAccId =
            checkSettleAccountId || (checkSettleMethod === 'نقدي' ? defaultCashAccountId : defaultBankAccountId);
        const nextSeq = (v.checkInstallments?.length || 0) + 1;
        const instRef = `${v.voucherNumber}/${nextSeq}`;

        let jeId: string | undefined;
        if (setJournalEntries && treasuryAccId && counterAccId && treasuryAccId !== counterAccId) {
            jeId = getNextJournalId(journalEntries);
            const newJe: JournalEntry = {
                id: jeId,
                date: checkSettleDate,
                reference: instRef,
                description: `${isIncoming ? 'تحصيل دفعة من شيك وارد' : 'تسديد دفعة من شيك صادر'} رقم ${v.checkNumber || v.voucherNumber} - ${checkSettleTarget.partyName}`,
                source: 'voucher',
                lines: isIncoming
                    ? [
                          {
                              accountId: treasuryAccId,
                              debit: payVal,
                              credit: 0,
                              description: `تحصيل شيك ${v.checkNumber || ''}`,
                          },
                          {
                              accountId: counterAccId,
                              debit: 0,
                              credit: payVal,
                              description: checkSettleTarget.partyName,
                          },
                      ]
                    : [
                          {
                              accountId: counterAccId,
                              debit: payVal,
                              credit: 0,
                              description: checkSettleTarget.partyName,
                          },
                          {
                              accountId: treasuryAccId,
                              debit: 0,
                              credit: payVal,
                              description: `سداد شيك ${v.checkNumber || ''}`,
                          },
                      ],
            };
            setJournalEntries(prev => [...prev, newJe]);
        }

        if (v.linkedInvoiceId) {
            if (isIncoming && setSalesInvoices) {
                setSalesInvoices(prev =>
                    prev.map(inv => {
                        if (inv.id !== v.linkedInvoiceId) return inv;
                        const cur = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
                        const nxt = round2(Math.min(inv.total, cur + payVal));
                        return {
                            ...inv,
                            paidAmount: nxt,
                            status: nxt >= inv.total - 0.01 ? 'مدفوعة' : nxt > 0 ? 'جزئية' : 'آجلة',
                        };
                    })
                );
            } else if (!isIncoming && setPurchaseInvoices) {
                setPurchaseInvoices(prev =>
                    prev.map(inv => {
                        if (inv.id !== v.linkedInvoiceId) return inv;
                        const cur = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
                        const nxt = round2(Math.min(inv.total, cur + payVal));
                        return {
                            ...inv,
                            paidAmount: nxt,
                            status: nxt >= inv.total - 0.01 ? 'مدفوعة' : nxt > 0 ? 'جزئية' : 'آجلة',
                        };
                    })
                );
            }
        }

        const newInstallment: CheckInstallment = {
            id: `inst_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            date: checkSettleDate,
            amount: payVal,
            method: checkSettleMethod,
            accountId: treasuryAccId || undefined,
            reference: instRef,
            notes: checkSettleNotes.trim() || undefined,
            journalEntryId: jeId,
        };

        setVouchers(prev =>
            prev.map(item =>
                item.id === v.id
                    ? {
                          ...item,
                          settledAmount: nextSettled,
                          checkStatus: nextStatus,
                          checkInstallments: [...(item.checkInstallments ?? []), newInstallment],
                      }
                    : item
            )
        );

        setCheckSettleTarget(null);
        showStatus(
            'success',
            `تم تسجيل ${isIncoming ? 'تحصيل' : 'سداد'} ${formatNum(payVal, 2)} ${currencySymbol} للشيك #${toArabicDigits(v.checkNumber || v.voucherNumber)} (${nextStatus}).`
        );
    };

    const recentTransactions = useMemo(() => {
        const base = hasWarehouseScope
            ? transactions.filter(t => permittedWarehouseIdsSet.has(t.warehouseId))
            : transactions;
        return [...base].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
    }, [transactions, hasWarehouseScope, permittedWarehouseIdsSet]);

    const canCreatePurchaseOrder = Boolean(
        setItems && setPurchaseInvoices && setTransactions && canAccessPurchases
    );

    const handleOpenQuickSupplyForRow = (row: ReorderAlertRow) => {
        if (!canAccessPurchases) {
            showStatus('error', 'لا تملك صلاحية إنشاء أوامر التوريد والمشتريات.');
            return;
        }
        if (!canCreatePurchaseOrder || suppliers.length === 0 || warehouses.length === 0) {
            if (canShowNav('purchases')) {
                onNavigate?.('purchases');
            } else {
                showStatus('error', 'يرجى التأكد من وجود مورد ومستودع مسجل لإتمام طلب التوريد.');
            }
            return;
        }
        setSupplyInitialLines([
            {
                itemId: row.item.id,
                quantity: row.suggestedOrderQty,
                unitPrice: row.item.purchasePrice,
            },
        ]);
        setSupplyInitialWarehouseId(row.lowestWarehouseId || settings?.defaultWarehouseId || warehouses[0]?.id || '');
        setSupplyInitialNotes(`طلب توريد سريع لصنف "${row.item.name}" لتعويض الرصيد (حد إعادة الطلب: ${row.item.reorderPoint})`);
        setIsSupplyModalOpen(true);
    };

    const handleOpenBulkReplenishment = () => {
        if (reorderAlerts.length === 0) return;
        if (!canAccessPurchases) {
            showStatus('error', 'لا تملك صلاحية إنشاء أوامر التوريد والمشتريات.');
            return;
        }
        if (!canCreatePurchaseOrder || suppliers.length === 0 || warehouses.length === 0) {
            if (canShowNav('purchases')) {
                onNavigate?.('purchases');
            } else {
                showStatus('error', 'يرجى التأكد من وجود مورد ومستودع مسجل لإتمام طلب التوريد.');
            }
            return;
        }
        setSupplyInitialLines(
            reorderAlerts.map(row => ({
                itemId: row.item.id,
                quantity: row.suggestedOrderQty,
                unitPrice: row.item.purchasePrice,
            }))
        );
        setSupplyInitialWarehouseId(settings?.defaultWarehouseId || warehouses[0]?.id || '');
        setSupplyInitialNotes(`طلب توريد مجمّع لعدد ${reorderAlerts.length} صنف وصلت أو انخفضت عن حد إعادة الطلب`);
        setIsSupplyModalOpen(true);
    };

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">لوحة التحكم</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        ملخص أرصدة المخزون، تنبيهات حد إعادة الطلب، استحقاقات الشيكات ومواعيد السداد وآخر الحركات
                    </p>
                </div>
                {reorderAlerts.length > 0 && canAccessPurchases && (
                    <button
                        type="button"
                        onClick={handleOpenBulkReplenishment}
                        className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ShoppingCartIcon className="w-4 h-4" />
                        طلب توريد شامل للنواقص ({formatNum(reorderAlerts.length)})
                    </button>
                )}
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

            {/* 4-Card KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الأصناف المسجلة</p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatNum(dashboardStats.totalItems)}
                    </p>
                    <p className="text-xs text-gray-500 font-mono tabular-nums mt-1">
                        إجمالي الوحدات: {formatNum(dashboardStats.totalUnits)} وحدة
                    </p>
                </div>

                {canViewCosts ? (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">قيمة المخزون بالتكلفة</p>
                        <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                            {formatNum(dashboardStats.totalStockValue, 2)}{' '}
                            <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                        </p>
                        <p className="text-xs text-gray-500 mt-1">تقييم إجمالي الأرصدة الحالية</p>
                    </div>
                ) : (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">القيمة البيعية التقديرية للمخزون</p>
                        <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                            {formatNum(dashboardStats.totalSaleValue, 2)}{' '}
                            <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                        </p>
                        <p className="text-xs text-gray-500 mt-1">مقومة بأسعار البيع الحالية</p>
                    </div>
                )}

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">تنبيهات إعادة الطلب</p>
                    <p
                        className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
                            outOfStockCount > 0
                                ? 'text-red-400'
                                : reorderAlerts.length > 0
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                        }`}
                    >
                        {formatNum(reorderAlerts.length)}
                    </p>
                    <p className="text-xs text-gray-500 font-mono tabular-nums mt-1">
                        {reorderAlerts.length === 0
                            ? 'جميع الأرصدة فوق الحد الآمن'
                            : `${formatNum(outOfStockCount)} نفد رصيده · ${formatNum(lowOnlyCount)} تحت حد الطلب`}
                    </p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">مستحقات الموردين القادمة</p>
                    <p
                        className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
                            scheduleCounts.overduePurchases > 0
                                ? 'text-red-400'
                                : scheduleCounts.pendingPurchaseCount > 0
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                        }`}
                    >
                        {formatNum(scheduleCounts.totalPendingPurchaseAmount, 2)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                    <p className="text-xs text-gray-500 font-mono tabular-nums mt-1">
                        {scheduleCounts.pendingPurchaseCount === 0
                            ? 'لا توجد فواتير موردين مستحقة'
                            : `${formatNum(scheduleCounts.pendingPurchaseCount)} فاتورة معلقة · ${formatNum(dashboardStats.activeWarehouses)} مخازن نشطة`}
                    </p>
                </div>
            </div>

            {/* Reorder Point Alerts Panel */}
            <section className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                <div className="p-5 border-b border-gray-700/80 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                    <div>
                        <div className="flex items-center gap-2">
                            <BellIcon
                                className={`w-5 h-5 shrink-0 ${
                                    outOfStockCount > 0
                                        ? 'text-red-400'
                                        : reorderAlerts.length > 0
                                        ? 'text-amber-400'
                                        : 'text-emerald-400'
                                }`}
                            />
                            <h3 className="text-lg font-bold text-white">
                                تنبيهات المخزون وحد إعادة الطلب
                            </h3>
                        </div>
                        <p className="text-xs text-gray-400 mt-1">
                            {reorderAlerts.length > 0 ? (
                                <>
                                    <span>{formatNum(reorderAlerts.length)} صنف وصل إلى حد إعادة الطلب أو أقل</span>
                                    {canViewCosts && (
                                        <>
                                            <span className="mx-1.5" aria-hidden="true">·</span>
                                            <span className="font-mono tabular-nums text-indigo-300">
                                                التكلفة التقديرية للتعويض: {formatNum(totalEstimatedReplenishCost, 2)} {currencySymbol}
                                            </span>
                                        </>
                                    )}
                                </>
                            ) : (
                                'كافة الأصناف متوفرة بكميات تتجاوز حد إعادة الطلب المسجل.'
                            )}
                            {!alertsEnabledInSettings && (
                                <span className="text-amber-400 mr-2">(التنبيهات التلقائية معطلة في الإعدادات)</span>
                            )}
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                        {reorderAlerts.length > 0 && (
                            <div className="inline-flex items-center gap-1 p-1 bg-gray-900/70 rounded-lg border border-gray-700/80">
                                <button
                                    type="button"
                                    onClick={() => setSeverityFilter('all')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        severityFilter === 'all'
                                            ? 'bg-gray-700 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    الكل ({formatNum(reorderAlerts.length)})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSeverityFilter('out')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        severityFilter === 'out'
                                            ? 'bg-red-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    نفد الرصيد ({formatNum(outOfStockCount)})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSeverityFilter('low')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        severityFilter === 'low'
                                            ? 'bg-amber-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    تحت حد الطلب ({formatNum(lowOnlyCount)})
                                </button>
                            </div>
                        )}

                        {canShowNav('items') && (
                            <button
                                type="button"
                                onClick={() => onNavigate?.('items')}
                                className="px-3.5 py-2 rounded-lg bg-gray-900/70 hover:bg-gray-700 text-gray-200 border border-gray-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                إدارة الأصناف
                            </button>
                        )}
                    </div>
                </div>

                {reorderAlerts.length === 0 ? (
                    <div className="p-8 text-center">
                        <CheckCircleIcon className="w-8 h-8 text-emerald-400 mx-auto mb-2" />
                        <p className="text-sm font-semibold text-white">
                            لا توجد تنبيهات إعادة طلب حالياً
                        </p>
                        <p className="text-xs text-gray-400 mt-1">
                            جميع الأصناف في المخازن تتجاوز الحد الأدنى المحدد لإعادة الطلب.
                        </p>
                    </div>
                ) : filteredAlerts.length === 0 ? (
                    <div className="p-8 text-center">
                        <p className="text-sm text-gray-300">
                            لا توجد أصناف مطابقة للتصفية المحددة حالياً.
                        </p>
                        <button
                            type="button"
                            onClick={() => setSeverityFilter('all')}
                            className="mt-3 px-4 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-medium"
                        >
                            عرض جميع التنبيهات
                        </button>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                            <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                                <tr>
                                    <th className="py-3 px-4 font-medium">الصنف</th>
                                    <th className="py-3 px-4 font-medium text-center">الرصيد الحالي</th>
                                    <th className="py-3 px-4 font-medium text-center">حد إعادة الطلب</th>
                                    <th className="py-3 px-4 font-medium text-center">المقترح توريده</th>
                                    {canViewCosts && (
                                        <th className="py-3 px-4 font-medium text-left">التكلفة التقديرية</th>
                                    )}
                                    <th className="py-3 px-4 font-medium">حالة التنبيه</th>
                                    {canAccessPurchases && (
                                        <th className="py-3 px-4 font-medium text-center">إجراء سريع</th>
                                    )}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-700/70">
                                {filteredAlerts.map(row => (
                                    <tr key={row.item.id} className="hover:bg-gray-700/30 transition-colors">
                                        <td className="py-3.5 px-4">
                                            <div className="font-semibold text-white">{row.item.name}</div>
                                            <div className="text-xs text-gray-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                                                <span className="font-mono text-indigo-300">{toArabicDigits(row.item.sku)}</span>
                                                <span aria-hidden="true">·</span>
                                                <span>{row.item.category}</span>
                                                <span aria-hidden="true">·</span>
                                                <span>
                                                    الأقل في {row.lowestWarehouseName} (
                                                    <span className="font-mono tabular-nums">
                                                        {formatNum(row.lowestWarehouseQty)}
                                                    </span>
                                                    )
                                                </span>
                                            </div>
                                        </td>

                                        <td className="py-3.5 px-4 text-center font-mono tabular-nums font-bold whitespace-nowrap">
                                            <span className={row.isOutOfStock ? 'text-red-400' : 'text-amber-400'}>
                                                {formatNum(row.totalStock)}
                                            </span>
                                        </td>

                                        <td className="py-3.5 px-4 text-center font-mono tabular-nums text-gray-300 whitespace-nowrap">
                                            {formatNum(row.item.reorderPoint)}
                                        </td>

                                        <td className="py-3.5 px-4 text-center font-mono tabular-nums whitespace-nowrap">
                                            <span className="font-bold text-indigo-300">
                                                +{formatNum(row.suggestedOrderQty)}
                                            </span>
                                            <span className="block text-[11px] text-gray-500">
                                                وحدة مقترحة
                                            </span>
                                        </td>

                                        {canViewCosts && (
                                            <td className="py-3.5 px-4 text-left font-mono tabular-nums text-gray-200 whitespace-nowrap">
                                                {formatNum(row.estimatedOrderCost, 2)} {currencySymbol}
                                            </td>
                                        )}

                                        <td className="py-3.5 px-4 whitespace-nowrap">
                                            <span
                                                className={`text-xs font-semibold ${
                                                    row.isOutOfStock ? 'text-red-400' : 'text-amber-400'
                                                }`}
                                            >
                                                {row.isOutOfStock ? 'نفد الرصيد — عاجل' : 'وصل / تحت حد الطلب'}
                                            </span>
                                            {row.shortage > 0 && (
                                                <span className="block text-[11px] text-gray-400 font-mono tabular-nums mt-0.5">
                                                    عجز عن الحد: {formatNum(row.shortage)}
                                                </span>
                                            )}
                                        </td>

                                        {canAccessPurchases && (
                                            <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenQuickSupplyForRow(row)}
                                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                                >
                                                    <ShoppingCartIcon className="w-3.5 h-3.5" />
                                                    طلب توريد جديد
                                                </button>
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            {/* Checks Due Soon & Uncollected / Unpaid Monitor */}
            <section className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                <div className="p-5 border-b border-gray-700/80 space-y-4">
                    <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                        <div>
                            <div className="flex items-center gap-2">
                                <BanknotesIcon
                                    className={`w-5 h-5 shrink-0 ${
                                        checkAlertCounts.overdueCount > 0
                                            ? 'text-red-400'
                                            : checkAlertCounts.attentionCount > 0
                                            ? 'text-amber-400'
                                            : 'text-emerald-400'
                                    }`}
                                />
                                <h3 className="text-lg font-bold text-white">
                                    تنبيهات الشيكات قريبة الاستحقاق وغير المسددة بالكامل
                                </h3>
                            </div>
                            <p className="text-xs text-gray-400 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                                {openCheckAlerts.length > 0 ? (
                                    <>
                                        <span>
                                            {formatNum(checkAlertCounts.attentionCount)} شيك يستحق المتابعة خلال {formatNum(checkUpcomingDays)} يوماً أو متأخر عن موعده
                                        </span>
                                        <span aria-hidden="true">·</span>
                                        <span className="font-mono tabular-nums text-emerald-400">
                                            متبقي تحصيل (قبض): {formatNum(checkAlertCounts.remainingIncomingAttention, 2)} {currencySymbol}
                                        </span>
                                        <span aria-hidden="true">·</span>
                                        <span className="font-mono tabular-nums text-rose-400">
                                            متبقي سداد (صرف): {formatNum(checkAlertCounts.remainingOutgoingAttention, 2)} {currencySymbol}
                                        </span>
                                    </>
                                ) : (
                                    'لا توجد شيكات معلقة أو قريبة الاستحقاق؛ جميع الشيكات محصّلة ومسددة بالكامل.'
                                )}
                            </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5">
                            <label className="text-[11px] text-gray-400 flex items-center gap-1.5">
                                <span>نطاق القرب</span>
                                <select
                                    value={checkUpcomingDays}
                                    onChange={e => setCheckUpcomingDays(Number(e.target.value))}
                                    className="bg-gray-900 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 font-mono text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                >
                                    <option value={7}>٧ أيام</option>
                                    <option value={14}>١٤ يوم</option>
                                    <option value={30}>٣٠ يوم</option>
                                </select>
                            </label>

                            <div className="inline-flex items-center gap-1 p-1 bg-gray-900/70 rounded-lg border border-gray-700/80">
                                <button
                                    type="button"
                                    onClick={() => setCheckDirectionFilter('all')}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkDirectionFilter === 'all'
                                            ? 'bg-gray-700 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    كل الاتجاهات
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCheckDirectionFilter('incoming')}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkDirectionFilter === 'incoming'
                                            ? 'bg-emerald-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    قبض (واردة)
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCheckDirectionFilter('outgoing')}
                                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkDirectionFilter === 'outgoing'
                                            ? 'bg-rose-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    صرف (صادرة)
                                </button>
                            </div>

                            {canShowNav('vouchers') && (
                                <button
                                    type="button"
                                    onClick={() => onNavigate?.('vouchers')}
                                    className="px-3.5 py-2 rounded-lg bg-gray-900/70 hover:bg-gray-700 text-gray-200 border border-gray-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    حافظة الشيكات
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Segmented Status Filters */}
                    {openCheckAlerts.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-gray-900/70 rounded-lg border border-gray-700/80">
                                <button
                                    type="button"
                                    onClick={() => setCheckAlertFilter('attention')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkAlertFilter === 'attention'
                                            ? 'bg-indigo-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    تستحق المتابعة ({formatNum(checkAlertCounts.attentionCount)})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCheckAlertFilter('due_soon')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkAlertFilter === 'due_soon'
                                            ? 'bg-amber-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    قريبة الاستحقاق ({formatNum(checkAlertCounts.dueSoonCount)})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCheckAlertFilter('overdue')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkAlertFilter === 'overdue'
                                            ? 'bg-red-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    متأخرة / مرتدة ({formatNum(checkAlertCounts.overdueCount)})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCheckAlertFilter('partial')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkAlertFilter === 'partial'
                                            ? 'bg-gray-700 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    مسددة جزئياً ({formatNum(checkAlertCounts.partialCount)})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCheckAlertFilter('all_open')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkAlertFilter === 'all_open'
                                            ? 'bg-gray-700 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    كل الشيكات المفتوحة ({formatNum(checkAlertCounts.allOpenCount)})
                                </button>
                            </div>

                            <span className="text-xs text-gray-400 font-mono tabular-nums">
                                إجمالي المبالغ المفتوحة: {formatNum(checkAlertCounts.totalRemainingAllOpen, 2)} {currencySymbol}
                            </span>
                        </div>
                    )}
                </div>

                {openCheckAlerts.length === 0 ? (
                    <div className="p-8 text-center space-y-2">
                        <CheckCircleIcon className="w-8 h-8 text-emerald-400 mx-auto" />
                        <p className="text-sm font-semibold text-white">
                            لا توجد شيكات قريبة الاستحقاق أو غير مسددة حالياً
                        </p>
                        <p className="text-xs text-gray-400">
                            ستظهر هنا تلقائياً سندات قبض وصرف الشيكات عند اقتراب موعد استحقاقها أو وجود رصيد متبقٍ لم يُحصَّل أو يُسدد بالكامل.
                        </p>
                        {canShowNav('vouchers') && (
                            <div className="pt-1">
                                <button
                                    type="button"
                                    onClick={() => onNavigate?.('vouchers')}
                                    className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    إدارة السندات والشيكات
                                </button>
                            </div>
                        )}
                    </div>
                ) : visibleCheckAlerts.length === 0 ? (
                    <div className="p-8 text-center space-y-2.5">
                        <p className="text-sm text-gray-300">
                            لا توجد شيكات مطابقة للتصفية المحددة حالياً.
                        </p>
                        <div className="flex justify-center gap-2">
                            <button
                                type="button"
                                onClick={() => {
                                    setCheckAlertFilter('all_open');
                                    setCheckDirectionFilter('all');
                                }}
                                className="px-4 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                            >
                                عرض كل الشيكات المفتوحة ({formatNum(openCheckAlerts.length)})
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                            <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                                <tr>
                                    <th className="py-3 px-4 font-medium">الشيك والطرف</th>
                                    <th className="py-3 px-4 font-medium">تاريخ الاستحقاق</th>
                                    <th className="py-3 px-4 font-medium text-left">قيمة الشيك / المسدد</th>
                                    <th className="py-3 px-4 font-medium text-left">المبلغ المتبقي</th>
                                    <th className="py-3 px-4 font-medium">الحالة</th>
                                    <th className="py-3 px-4 font-medium text-center">إجراء سريع</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-700/70">
                                {visibleCheckAlerts.map(row => {
                                    const v = row.voucher;
                                    const dueUrgencyText = row.isBounced
                                        ? 'شيك مرتد — لم يُسدَّد في موعده'
                                        : row.isOverdue
                                        ? `تجاوز الموعد منذ ${formatNum(Math.abs(row.daysRemaining))} يوم`
                                        : row.isDueToday
                                        ? 'يستحق اليوم'
                                        : row.isDueSoon
                                        ? `قريب الاستحقاق (خلال ${formatNum(row.daysRemaining)} يوم)`
                                        : `متبقي ${formatNum(row.daysRemaining)} يوم`;

                                    const dueUrgencyClass =
                                        row.isBounced || row.isOverdue
                                            ? 'text-red-400'
                                            : row.isDueToday || row.isDueSoon
                                            ? 'text-amber-400'
                                            : 'text-gray-400';

                                    const statusTextClass = row.isBounced
                                        ? 'text-red-400'
                                        : row.isPartiallySettled
                                        ? 'text-amber-400'
                                        : row.isOverdue
                                        ? 'text-red-400'
                                        : 'text-indigo-300';

                                    return (
                                        <tr key={v.id} className="hover:bg-gray-700/30 transition-colors">
                                            <td className="py-3.5 px-4">
                                                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                                    <span className="font-mono tabular-nums font-bold text-white">
                                                        شيك #{toArabicDigits(v.checkNumber || v.voucherNumber)}
                                                    </span>
                                                    <span aria-hidden="true" className="text-gray-500">·</span>
                                                    <span
                                                        className={`font-semibold ${
                                                            row.direction === 'incoming' ? 'text-emerald-400' : 'text-rose-400'
                                                        }`}
                                                    >
                                                        {row.direction === 'incoming' ? 'قبض شيك (وارد)' : 'صرف شيك (صادر)'}
                                                    </span>
                                                    <span aria-hidden="true" className="text-gray-500">·</span>
                                                    <span className="font-mono tabular-nums text-indigo-300">{toArabicDigits(v.voucherNumber)}</span>
                                                </div>
                                                <div className="text-sm font-semibold text-gray-100 mt-0.5">
                                                    {row.partyName}
                                                </div>
                                                <div className="text-[11px] text-gray-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                                                    <span>{v.bankName || 'بنك غير محدد'}</span>
                                                    {v.linkedInvoiceId && (
                                                        <>
                                                            <span aria-hidden="true">·</span>
                                                            <span className="font-mono tabular-nums text-gray-300">
                                                                فاتورة {toArabicDigits(v.linkedInvoiceId)}
                                                            </span>
                                                        </>
                                                    )}
                                                    {isSafeImageSrc(v.checkImageUrl) && (
                                                        <>
                                                            <span aria-hidden="true">·</span>
                                                            <span className="text-indigo-300">صورة شيك مرفقة</span>
                                                        </>
                                                    )}
                                                </div>
                                            </td>

                                            <td className="py-3.5 px-4 whitespace-nowrap">
                                                <div className="font-mono tabular-nums font-bold text-white">
                                                    {toArabicDigits(row.dueDate)}
                                                </div>
                                                <div className={`text-xs font-medium mt-0.5 font-mono tabular-nums ${dueUrgencyClass}`}>
                                                    {dueUrgencyText}
                                                </div>
                                            </td>

                                            <td className="py-3.5 px-4 text-left whitespace-nowrap">
                                                <div className="font-mono tabular-nums text-gray-200 font-semibold">
                                                    {formatNum(row.totalAmount, 2)} {currencySymbol}
                                                </div>
                                                <div className="text-[11px] text-gray-400 font-mono tabular-nums mt-0.5">
                                                    {row.settledAmount > 0
                                                        ? `المسدد: ${formatNum(row.settledAmount, 2)} (${formatNum(row.settledPercent)}%)`
                                                        : 'لم يُحصَّل / يُسدَّد بعد'}
                                                </div>
                                                {row.settledAmount > 0 && (
                                                    <div className="w-24 mr-auto h-1.5 bg-gray-900 rounded-full overflow-hidden mt-1">
                                                        <div
                                                            className="h-full bg-amber-500 rounded-full"
                                                            style={{ width: `${row.settledPercent}%` }}
                                                        />
                                                    </div>
                                                )}
                                            </td>

                                            <td className="py-3.5 px-4 text-left font-mono tabular-nums whitespace-nowrap">
                                                <span
                                                    className={`text-base font-bold ${
                                                        row.direction === 'incoming' ? 'text-emerald-400' : 'text-rose-400'
                                                    }`}
                                                >
                                                    {formatNum(row.remainingAmount, 2)} {currencySymbol}
                                                </span>
                                            </td>

                                            <td className="py-3.5 px-4 whitespace-nowrap">
                                                <span className={`text-xs font-semibold ${statusTextClass}`}>
                                                    {row.statusLabel}
                                                </span>
                                                {(v.checkInstallments?.length ?? 0) > 0 && (
                                                    <span className="block text-[11px] text-gray-400 font-mono tabular-nums mt-0.5">
                                                        عدد الدفعات: {formatNum(v.checkInstallments?.length ?? 0)}
                                                    </span>
                                                )}
                                            </td>

                                            <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenCheckSettleModal(row)}
                                                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                                                        row.direction === 'incoming'
                                                            ? 'bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40'
                                                            : 'bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/40'
                                                    }`}
                                                >
                                                    <BanknotesIcon className="w-3.5 h-3.5" />
                                                    {setVouchers
                                                        ? row.direction === 'incoming'
                                                            ? 'تحصيل دفعة'
                                                            : 'تسديد دفعة'
                                                        : 'مراجعة في السندات'}
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            {/* Bottom 2-Column Split: Mini Upcoming Schedules Tab Widget + Recent Inventory Transactions */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
                {/* Mini-Tab Widget: Upcoming Payment & Collection Due Dates */}
                <section className="xl:col-span-6 bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                    <div className="p-5 border-b border-gray-700/80 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <h3 className="text-lg font-semibold text-white">المواعيد القادمة واستحقاقات السداد</h3>
                                <p className="text-xs text-gray-400 mt-0.5">
                                    مواعيد الاستحقاق المحسوبة تلقائياً من تواريخ الفواتير الحالية
                                </p>
                            </div>
                            {canShowNav('invoices') && (
                                <button
                                    type="button"
                                    onClick={() => onNavigate?.('invoices')}
                                    className="px-3 py-1.5 rounded-lg bg-gray-900/70 hover:bg-gray-700 text-gray-200 border border-gray-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    إدارة الفواتير
                                </button>
                            )}
                        </div>

                        {/* Mini Tabs + Term & Filter Controls */}
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <div className="inline-flex items-center gap-1 p-1 bg-gray-900/70 rounded-lg border border-gray-700/80">
                                <button
                                    type="button"
                                    onClick={() => setUpcomingTab('suppliers')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        upcomingTab === 'suppliers'
                                            ? 'bg-indigo-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    سداد الموردين ({formatNum(scheduleCounts.pendingPurchaseCount)})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setUpcomingTab('customers')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        upcomingTab === 'customers'
                                            ? 'bg-indigo-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    تحصيل العملاء ({formatNum(scheduleCounts.pendingSalesCount)})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setUpcomingTab('all')}
                                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        upcomingTab === 'all'
                                            ? 'bg-indigo-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    الكل ({formatNum(scheduleCounts.pendingAllCount)})
                                </button>
                            </div>

                            <div className="flex items-center gap-2">
                                <label className="text-[11px] text-gray-400 flex items-center gap-1.5">
                                    <span>مهلة السداد</span>
                                    <select
                                        value={paymentTermDays}
                                        onChange={e => setPaymentTermDays(Number(e.target.value))}
                                        className="bg-gray-900 text-white px-2 py-1 rounded-md border border-gray-700 font-mono text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                    >
                                        <option value={15}>١٥ يوم</option>
                                        <option value={30}>٣٠ يوم</option>
                                        <option value={45}>٤٥ يوم</option>
                                        <option value={60}>٦٠ يوم</option>
                                    </select>
                                </label>
                                <button
                                    type="button"
                                    onClick={() => setShowSettledSchedules(prev => !prev)}
                                    className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        showSettledSchedules
                                            ? 'bg-gray-700 border-gray-500 text-white'
                                            : 'bg-gray-900/70 border-gray-700 text-gray-400 hover:text-white'
                                    }`}
                                >
                                    {showSettledSchedules ? 'إخفاء المسددة' : 'عرض المسددة'}
                                </button>
                            </div>
                        </div>
                    </div>

                    {visibleSchedules.length === 0 ? (
                        <div className="p-8 text-center space-y-2.5">
                            <CheckCircleIcon className="w-7 h-7 text-emerald-400 mx-auto" />
                            <p className="text-sm font-semibold text-white">
                                {upcomingTab === 'suppliers'
                                    ? 'لا توجد فواتير موردين مستحقة السداد حالياً'
                                    : upcomingTab === 'customers'
                                    ? 'لا توجد فواتير عملاء مستحقة التحصيل حالياً'
                                    : 'لا توجد مواعيد استحقاق معلقة حالياً'}
                            </p>
                            <p className="text-xs text-gray-400">
                                كافة الفواتير في هذا القسم مسددة بالكامل وفق مهلة {formatNum(paymentTermDays)} يوماً.
                            </p>
                            <div className="pt-1 flex justify-center gap-2">
                                {!showSettledSchedules && (
                                    <button
                                        type="button"
                                        onClick={() => setShowSettledSchedules(true)}
                                        className="px-3.5 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-medium"
                                    >
                                        عرض الفواتير المسددة
                                    </button>
                                )}
                                {canShowNav(upcomingTab === 'customers' ? 'sales' : 'purchases') && (
                                    <button
                                        type="button"
                                        onClick={() => onNavigate?.(upcomingTab === 'customers' ? 'sales' : 'purchases')}
                                        className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                                    >
                                        {upcomingTab === 'customers' ? 'إصدار فاتورة بيع' : 'إصدار فاتورة شراء'}
                                    </button>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-right text-xs">
                                <thead className="border-b border-gray-700 text-gray-400 bg-gray-900/60">
                                    <tr>
                                        <th className="py-3 px-4 font-medium">الفاتورة والطرف</th>
                                        <th className="py-3 px-4 font-medium">تاريخ الاستحقاق</th>
                                        <th className="py-3 px-4 font-medium text-left">المتبقي</th>
                                        <th className="py-3 px-4 font-medium text-center">الحالة / الإجراء</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700/70">
                                    {visibleSchedules.slice(0, 6).map(entry => {
                                        const isOverdue = !entry.isSettled && entry.daysRemaining < 0;
                                        const isDueToday = !entry.isSettled && entry.daysRemaining === 0;
                                        const isDueSoon = !entry.isSettled && entry.daysRemaining > 0 && entry.daysRemaining <= 7;

                                        return (
                                            <tr key={entry.id} className="hover:bg-gray-700/30 transition-colors">
                                                <td className="py-3 px-4">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="font-mono font-semibold text-indigo-300">
                                                            {entry.invoiceId}
                                                        </span>
                                                        {upcomingTab === 'all' && (
                                                            <>
                                                                <span aria-hidden="true" className="text-gray-500">·</span>
                                                                <span
                                                                    className={
                                                                        entry.kind === 'purchase'
                                                                            ? 'text-amber-300'
                                                                            : 'text-emerald-300'
                                                                    }
                                                                >
                                                                    {entry.kind === 'purchase' ? 'سداد مورد' : 'تحصيل عميل'}
                                                                </span>
                                                            </>
                                                        )}
                                                    </div>
                                                    <div className="text-white font-medium mt-0.5 truncate max-w-[200px]">
                                                        {entry.partyName}
                                                    </div>
                                                    <div className="text-[11px] text-gray-500 font-mono tabular-nums mt-0.5">
                                                        تاريخ الفاتورة: {toArabicDigits(entry.issueDate)}
                                                    </div>
                                                </td>

                                                <td className="py-3 px-4 whitespace-nowrap">
                                                    <div className="font-mono tabular-nums font-semibold text-gray-200">
                                                        {toArabicDigits(entry.dueDate)}
                                                    </div>
                                                    <div
                                                        className={`text-[11px] font-medium mt-0.5 ${
                                                            entry.isSettled
                                                                ? 'text-emerald-400'
                                                                : isOverdue
                                                                ? 'text-red-400'
                                                                : isDueToday || isDueSoon
                                                                ? 'text-amber-400'
                                                                : 'text-gray-400'
                                                        }`}
                                                    >
                                                        {entry.isSettled
                                                            ? 'تم السداد بالكامل'
                                                            : isOverdue
                                                            ? `متأخرة منذ ${formatNum(Math.abs(entry.daysRemaining))} يوم`
                                                            : isDueToday
                                                            ? 'تستحق اليوم'
                                                            : `متبقي ${formatNum(entry.daysRemaining)} يوم`}
                                                    </div>
                                                </td>

                                                <td className="py-3 px-4 text-left font-mono tabular-nums whitespace-nowrap">
                                                    <div
                                                        className={`font-bold ${
                                                            entry.isSettled
                                                                ? 'text-gray-400'
                                                                : entry.kind === 'purchase'
                                                                ? 'text-rose-400'
                                                                : 'text-emerald-400'
                                                        }`}
                                                    >
                                                        {formatNum(entry.isSettled ? entry.total : entry.remainingAmount, 2)}{' '}
                                                        {currencySymbol}
                                                    </div>
                                                    {!entry.isSettled && entry.paidAmount > 0 && (
                                                        <div className="text-[11px] text-gray-500 mt-0.5">
                                                            من أصل {formatNum(entry.total, 2)}
                                                        </div>
                                                    )}
                                                </td>

                                                <td className="py-3 px-4 text-center whitespace-nowrap">
                                                    {entry.isSettled ? (
                                                        <span className="text-emerald-400 font-semibold">مسددة</span>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleSettleSchedule(entry)}
                                                            className="px-2.5 py-1.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 font-semibold transition-colors whitespace-nowrap shrink-0"
                                                        >
                                                            {entry.kind === 'purchase' ? 'تأكيد السداد' : 'تأكيد التحصيل'}
                                                        </button>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </section>

                {/* Recent Inventory Transactions */}
                <section className="xl:col-span-6 bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                    <div className="p-5 border-b border-gray-700/80 flex items-center justify-between gap-4">
                        <div>
                            <h3 className="text-lg font-semibold text-white">آخر الحركات المخزنية</h3>
                            <p className="text-xs text-gray-400 mt-0.5">أحدث عمليات الإضافة والصرف والتوريد المسجلة</p>
                        </div>
                        {canShowNav('transactions') && (
                            <button
                                type="button"
                                onClick={() => onNavigate?.('transactions')}
                                className="px-3.5 py-2 rounded-lg bg-gray-900/70 hover:bg-gray-700 text-gray-200 border border-gray-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                عرض كل الحركات
                            </button>
                        )}
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-right text-xs">
                            <thead className="border-b border-gray-700 text-gray-400 bg-gray-900/60">
                                <tr>
                                    <th className="py-3 px-4 font-medium">التاريخ والمرجع</th>
                                    <th className="py-3 px-4 font-medium">النوع</th>
                                    <th className="py-3 px-4 font-medium">الصنف</th>
                                    <th className="py-3 px-4 font-medium text-center">الكمية</th>
                                    <th className="py-3 px-4 font-medium">المخزن</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-700/70">
                                {recentTransactions.map(t => {
                                    const item = itemMap.get(t.itemId);
                                    const warehouse = warehouseMap.get(t.warehouseId);
                                    return (
                                        <tr key={t.id} className="hover:bg-gray-700/30 transition-colors">
                                            <td className="py-3 px-4 whitespace-nowrap">
                                                <div className="font-mono tabular-nums text-indigo-300 font-semibold">
                                                    {toArabicDigits(t.reference || t.id)}
                                                </div>
                                                <div className="font-mono tabular-nums text-[11px] text-gray-400 mt-0.5">
                                                    {toArabicDigits(new Date(t.date).toLocaleDateString('ar-EG-u-nu-arab'))}
                                                </div>
                                            </td>
                                            <td className="py-3 px-4 whitespace-nowrap">
                                                <span
                                                    className={`font-semibold ${
                                                        t.type === 'إذن إضافة' ? 'text-emerald-400' : 'text-rose-400'
                                                    }`}
                                                >
                                                    {t.type}
                                                </span>
                                            </td>
                                            <td className="py-3 px-4 font-medium text-white">
                                                {item?.name || 'صنف محذوف'}
                                            </td>
                                            <td className="py-3 px-4 text-center font-mono tabular-nums font-bold">
                                                <span className={t.type === 'إذن إضافة' ? 'text-emerald-400' : 'text-rose-400'}>
                                                    {t.type === 'إذن إضافة' ? '+' : '-'}
                                                    {formatNum(t.quantity)}
                                                </span>
                                            </td>
                                            <td className="py-3 px-4 text-gray-300 whitespace-nowrap">
                                                {warehouse?.name || t.warehouseId}
                                            </td>
                                        </tr>
                                    );
                                })}
                                {recentTransactions.length === 0 && (
                                    <tr>
                                        <td colSpan={5} className="py-8 px-4 text-center text-xs text-gray-400">
                                            لا توجد حركات مخزنية مسجلة حتى الآن.
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </section>
            </div>

            {/* Quick Check Installment / Settlement Modal */}
            <Modal
                isOpen={Boolean(checkSettleTarget)}
                onClose={() => setCheckSettleTarget(null)}
                title={
                    checkSettleTarget
                        ? `${checkSettleTarget.direction === 'incoming' ? 'تحصيل' : 'تسديد'} الشيك #${toArabicDigits(checkSettleTarget.voucher.checkNumber || checkSettleTarget.voucher.voucherNumber)}`
                        : 'تسوية شيك'
                }
                size="lg"
            >
                {checkSettleTarget && (
                    <form onSubmit={handleConfirmCheckSettlement} className="space-y-4">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-gray-900/70 p-3.5 rounded-xl border border-gray-700/80 text-xs">
                            <div>
                                <span className="text-gray-400 block">الطرف</span>
                                <span className="text-white font-semibold mt-0.5 block truncate">
                                    {checkSettleTarget.partyName}
                                </span>
                            </div>
                            <div>
                                <span className="text-gray-400 block">تاريخ الاستحقاق</span>
                                <span className="text-amber-300 font-mono tabular-nums font-semibold mt-0.5 block">
                                    {toArabicDigits(checkSettleTarget.dueDate)}
                                </span>
                            </div>
                            <div>
                                <span className="text-gray-400 block">إجمالي الشيك</span>
                                <span className="text-gray-200 font-mono tabular-nums font-semibold mt-0.5 block">
                                    {formatNum(checkSettleTarget.totalAmount, 2)} {currencySymbol}
                                </span>
                            </div>
                            <div>
                                <span className="text-gray-400 block">المبلغ المتبقي</span>
                                <span
                                    className={`font-mono tabular-nums font-bold mt-0.5 block ${
                                        checkSettleTarget.direction === 'incoming' ? 'text-emerald-400' : 'text-rose-400'
                                    }`}
                                >
                                    {formatNum(checkSettleTarget.remainingAmount, 2)} {currencySymbol}
                                </span>
                            </div>
                        </div>

                        {isSafeImageSrc(checkSettleTarget.voucher.checkImageUrl) && (
                            <div className="rounded-xl border border-gray-700/80 bg-gray-900/50 p-3 space-y-2">
                                <div className="flex items-center justify-between text-xs text-gray-300">
                                    <span className="font-semibold">صورة الشيك المرفقة للمطابقة</span>
                                    {checkSettleTarget.voucher.bankName && (
                                        <span className="text-gray-400">{checkSettleTarget.voucher.bankName}</span>
                                    )}
                                </div>
                                {!checkImageBroken ? (
                                    <img
                                        src={checkSettleTarget.voucher.checkImageUrl}
                                        alt={`صورة الشيك ${checkSettleTarget.voucher.checkNumber || checkSettleTarget.voucher.voucherNumber}`}
                                        referrerPolicy="no-referrer"
                                        onError={() => setCheckImageBroken(true)}
                                        className="w-full max-h-48 object-contain rounded-lg bg-white/95 border border-gray-700"
                                    />
                                ) : (
                                    <div className="h-28 rounded-lg border border-dashed border-gray-700 bg-gray-900/80 flex items-center justify-center text-xs text-gray-400">
                                        تعذر عرض معاينة الصورة من الرابط الخارجي؛ يمكنك مراجعتها من حافظة الشيكات.
                                    </div>
                                )}
                            </div>
                        )}

                        {checkSettleError && (
                            <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                                {checkSettleError}
                            </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    تاريخ الدفعة / التحصيل
                                </label>
                                <input
                                    type="date"
                                    value={checkSettleDate}
                                    onChange={e => setCheckSettleDate(e.target.value)}
                                    required
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label className="text-xs font-medium text-gray-300">
                                        المبلغ ({currencySymbol})
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => setCheckSettleAmount(String(checkSettleTarget.remainingAmount))}
                                        className="text-[11px] text-indigo-300 hover:text-white font-medium"
                                    >
                                        تعبئة المتبقي بالكامل
                                    </button>
                                </div>
                                <ArabicNumberInput
                                    step={0.01}
                                    min={0.01}
                                    max={checkSettleTarget.remainingAmount}
                                    allowEmpty={true}
                                    value={checkSettleAmount}
                                    onTextChange={val => setCheckSettleAmount(val)}
                                    required
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    وسيلة التنفيذ
                                </label>
                                <select
                                    value={checkSettleMethod}
                                    onChange={e => {
                                        const m = e.target.value as 'نقدي' | 'تحويل بنكي' | 'شيك بديل';
                                        setCheckSettleMethod(m);
                                        setCheckSettleAccountId(
                                            m === 'نقدي' ? defaultCashAccountId : defaultBankAccountId
                                        );
                                    }}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                >
                                    <option value="تحويل بنكي">تحويل بنكي / إيداع بنكي</option>
                                    <option value="نقدي">نقدي بالخزينة</option>
                                    <option value="شيك بديل">شيك بديل</option>
                                </select>
                            </div>

                            {treasuryAccounts.length > 0 && (
                                <div>
                                    <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                        {checkSettleTarget.direction === 'incoming' ? 'حساب الإيداع' : 'حساب الصرف'}
                                    </label>
                                    <select
                                        value={checkSettleAccountId}
                                        onChange={e => setCheckSettleAccountId(e.target.value)}
                                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                    >
                                        {treasuryAccounts.map(acc => (
                                            <option key={acc.id} value={acc.id}>
                                                {acc.code ? `${toArabicDigits(acc.code)} - ` : ''}
                                                {acc.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                ملاحظات (اختياري)
                            </label>
                            <input
                                type="text"
                                value={checkSettleNotes}
                                onChange={e => setCheckSettleNotes(e.target.value)}
                                placeholder="مثال: تحصيل جزئي بإشعار بنكي أو سداد نقدي"
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div className="flex items-center justify-between gap-3 pt-2 border-t border-gray-700">
                            {canShowNav('vouchers') ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setCheckSettleTarget(null);
                                        onNavigate?.('vouchers');
                                    }}
                                    className="text-xs text-indigo-300 hover:text-white font-medium whitespace-nowrap shrink-0"
                                >
                                    فتح في حافظة الشيكات
                                </button>
                            ) : (
                                <span />
                            )}
                            <div className="flex items-center gap-2.5">
                                <button
                                    type="button"
                                    onClick={() => setCheckSettleTarget(null)}
                                    className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    إلغاء
                                </button>
                                <button
                                    type="submit"
                                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    تأكيد {checkSettleTarget.direction === 'incoming' ? 'التحصيل' : 'السداد'}
                                </button>
                            </div>
                        </div>
                    </form>
                )}
            </Modal>

            {/* Quick Purchase Supply Order Modal */}
            <InvoiceBuilderModal
                isOpen={isSupplyModalOpen}
                onClose={() => setIsSupplyModalOpen(false)}
                mode="purchase"
                items={items}
                setItems={setItems || dummySetItems}
                warehouses={warehouses}
                customers={[]}
                suppliers={suppliers}
                setSalesInvoices={dummySetSales}
                setPurchaseInvoices={setPurchaseInvoices || dummySetPurchases}
                setTransactions={setTransactions || dummySetTransactions}
                salesInvoices={salesInvoices}
                purchaseInvoices={purchaseInvoices}
                settings={settings}
                allowedWarehouseIds={allowedWarehouseIds}
                canViewCosts={canViewCosts}
                currentUserName={currentUserName}
                initialLines={supplyInitialLines}
                initialWarehouseId={supplyInitialWarehouseId}
                initialNotes={supplyInitialNotes}
                onCreated={invoiceId => {
                    showStatus(
                        'success',
                        `تم إصدار فاتورة التوريد (${toArabicDigits(invoiceId)}) وترحيل الكميات إلى المخزن بنجاح.`
                    );
                }}
            />
        </div>
    );
};

export default Dashboard;
