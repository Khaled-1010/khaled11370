import React, { useMemo, useState } from 'react';
import type { AppSettings, Item, Transaction, Warehouse } from '../types.ts';
import Modal, { ConfirmModal } from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { TablePrintPayload } from './print/PrintableDocuments.tsx';
import { resolvePrintSettings } from '../utils/printService.ts';
import { getAllowedWarehousesForUser } from '../utils/rbac.ts';
import { exportTableToXlsx } from '../utils/excelExport.ts';
import { formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import {
    ArrowDownTrayIcon,
    ArrowsRightLeftIcon,
    CheckCircleIcon,
    EyeIcon,
    MagnifyingGlassIcon,
    PlusIcon,
    PrinterIcon,
    TrashIcon,
} from './icons/Icons.tsx';

interface TransactionsProps {
    transactions: Transaction[];
    setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
    items: Item[];
    setItems: React.Dispatch<React.SetStateAction<Item[]>>;
    warehouses: Warehouse[];
    currencySymbol?: string;
    companyName?: string;
    settings?: AppSettings;
    currentUserName?: string;
    allowedWarehouseIds?: string[];
    canViewCosts?: boolean;
}

interface VoucherLine {
    itemId: string;
    quantity: number;
}

function formatNum(n: number, decimals = 0): string {
    return formatArabicNumber(n, decimals);
}

function getNextVoucherReference(type: 'إذن إضافة' | 'إذن صرف', transactions: Transaction[]): string {
    const prefix = type === 'إذن إضافة' ? 'RCV' : 'DSP';
    const regex = new RegExp(`^${prefix}-(\\d+)$`);
    let maxNum = 1000;
    for (const tx of transactions) {
        if (!tx.reference) continue;
        const match = tx.reference.trim().match(regex);
        if (match) {
            const num = parseInt(match[1], 10);
            if (!Number.isNaN(num) && num > maxNum) {
                maxNum = num;
            }
        }
    }
    return `${prefix}-${maxNum + 1}`;
}

const Transactions: React.FC<TransactionsProps> = ({
    transactions,
    setTransactions,
    items,
    setItems,
    warehouses,
    currencySymbol = 'ج.م',
    companyName = 'شركة النظم المتقدمة لإدارة المخازن',
    settings,
    currentUserName,
    allowedWarehouseIds,
    canViewCosts = true,
}) => {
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

    const [printStudioState, setPrintStudioState] = useState<{ open: boolean; autoPrint: boolean }>({
        open: false,
        autoPrint: false,
    });
    // Search & Filters
    const [searchTerm, setSearchTerm] = useState('');
    const [typeFilter, setTypeFilter] = useState<'all' | 'إذن إضافة' | 'إذن صرف'>('all');
    const [warehouseFilter, setWarehouseFilter] = useState('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');

    // Status Banner
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    // Modal 1: Multi-line Receipt / Dispatch Voucher
    const [isVoucherModalOpen, setIsVoucherModalOpen] = useState(false);
    const [transactionType, setTransactionType] = useState<'إذن إضافة' | 'إذن صرف'>('إذن إضافة');
    const [voucherWarehouseId, setVoucherWarehouseId] = useState(() => {
        const defaultWhId = settings?.defaultWarehouseId;
        if (
            defaultWhId &&
            permittedWarehouses.some(w => w.id === defaultWhId && w.isActive !== false)
        ) {
            return defaultWhId;
        }
        return (
            permittedWarehouses.find(w => w.isActive !== false)?.id ||
            permittedWarehouses[0]?.id ||
            ''
        );
    });
    const [voucherDate, setVoucherDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [voucherReference, setVoucherReference] = useState('');
    const [isVoucherRefCustom, setIsVoucherRefCustom] = useState(false);
    const [voucherPerformedBy, setVoucherPerformedBy] = useState('');
    const [voucherNotes, setVoucherNotes] = useState('');
    const [voucherLines, setVoucherLines] = useState<VoucherLine[]>([]);
    const [voucherItemQuery, setVoucherItemQuery] = useState('');
    const [voucherError, setVoucherError] = useState('');

    // Modal 2: Quick Inter-Warehouse Transfer
    const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
    const [transferFromId, setTransferFromId] = useState('');
    const [transferToId, setTransferToId] = useState('');
    const [transferItemId, setTransferItemId] = useState('');
    const [transferQty, setTransferQty] = useState('1');
    const [transferNotes, setTransferNotes] = useState('');
    const [transferError, setTransferError] = useState('');

    // Modal 3: Voucher Preview & Print
    const [viewingTx, setViewingTx] = useState<Transaction | null>(null);

    // Modal 4: Safe Reverse & Delete Confirmation
    const [reversingTx, setReversingTx] = useState<Transaction | null>(null);

    const showStatus = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 4500);
    };

    const itemMap = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
    const warehouseMap = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);

    // Count lines sharing the same reference + date + type + warehouse so multi-item vouchers are identifiable in the table
    const voucherGroupCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const tx of transactions) {
            if (!tx.reference) continue;
            const key = `${tx.reference}|${tx.type}|${tx.warehouseId}|${tx.date}`;
            counts.set(key, (counts.get(key) || 0) + 1);
        }
        return counts;
    }, [transactions]);

    // Sorted & Filtered Transactions
    const filteredTransactions = useMemo(() => {
        const q = searchTerm.trim().toLowerCase();

        return [...transactions]
            .sort((a, b) => b.date.localeCompare(a.date))
            .filter(tx => {
                if (hasWarehouseScope && !permittedWarehouseIdsSet.has(tx.warehouseId)) return false;
                if (typeFilter !== 'all' && tx.type !== typeFilter) return false;
                if (warehouseFilter !== 'all' && tx.warehouseId !== warehouseFilter) return false;

                const txDay = tx.date.slice(0, 10);
                if (dateFrom && txDay < dateFrom) return false;
                if (dateTo && txDay > dateTo) return false;

                if (!q) return true;
                const item = itemMap.get(tx.itemId);
                const warehouse = warehouseMap.get(tx.warehouseId);
                return (
                    tx.id.toLowerCase().includes(q) ||
                    (tx.reference || '').toLowerCase().includes(q) ||
                    (tx.notes || '').toLowerCase().includes(q) ||
                    (tx.performedBy || '').toLowerCase().includes(q) ||
                    (item?.name || '').toLowerCase().includes(q) ||
                    (item?.sku || '').toLowerCase().includes(q) ||
                    (warehouse?.name || '').toLowerCase().includes(q)
                );
            });
    }, [transactions, hasWarehouseScope, permittedWarehouseIdsSet, typeFilter, warehouseFilter, dateFrom, dateTo, searchTerm, itemMap, warehouseMap]);

    // KPI Metrics (reflecting filtered scope + totals)
    const kpis = useMemo(() => {
        let receiptCount = 0;
        let receiptUnits = 0;
        let dispatchCount = 0;
        let dispatchUnits = 0;
        let netCostValue = 0;

        filteredTransactions.forEach(tx => {
            const item = itemMap.get(tx.itemId);
            const unitCost = item?.purchasePrice ?? 0;
            if (tx.type === 'إذن إضافة') {
                receiptCount += 1;
                receiptUnits += tx.quantity;
                netCostValue += tx.quantity * unitCost;
            } else {
                dispatchCount += 1;
                dispatchUnits += tx.quantity;
                netCostValue -= tx.quantity * unitCost;
            }
        });

        return {
            totalCount: filteredTransactions.length,
            receiptCount,
            receiptUnits,
            dispatchCount,
            dispatchUnits,
            netUnits: receiptUnits - dispatchUnits,
            netCostValue,
        };
    }, [filteredTransactions, itemMap]);

    const handleOpenVoucherModal = (type: 'إذن إضافة' | 'إذن صرف') => {
        if (items.length === 0 || permittedWarehouses.length === 0) {
            showStatus('error', 'يجب تعريف صنف واحد ومستودع واحد مصرح به على الأقل قبل إصدار إذن مخزني.');
            return;
        }
        const defaultWarehouse =
            permittedWarehouses.find(w => w.isActive !== false) || permittedWarehouses[0];
        setTransactionType(type);
        setVoucherWarehouseId(defaultWarehouse.id);
        setVoucherDate(new Date().toISOString().split('T')[0]);
        setVoucherReference(getNextVoucherReference(type, transactions));
        setIsVoucherRefCustom(false);
        setVoucherPerformedBy(currentUserName || '');
        setVoucherNotes('');
        setVoucherItemQuery('');
        const initialItem =
            type === 'إذن صرف'
                ? items.find(i => (i.stock[defaultWarehouse.id] ?? 0) > 0) || items[0]
                : items[0];
        setVoucherLines([{ itemId: initialItem.id, quantity: 1 }]);
        setVoucherError('');
        setIsVoucherModalOpen(true);
    };

    const handleSwitchVoucherType = (nextType: 'إذن إضافة' | 'إذن صرف') => {
        setTransactionType(nextType);
        if (!isVoucherRefCustom) {
            setVoucherReference(getNextVoucherReference(nextType, transactions));
        }
        setVoucherError('');
    };

    const handleAddVoucherLine = () => {
        if (items.length === 0) return;
        const usedIds = new Set(voucherLines.map(l => l.itemId));
        const nextUnused =
            transactionType === 'إذن صرف'
                ? items.find(i => !usedIds.has(i.id) && (i.stock[voucherWarehouseId] ?? 0) > 0) ||
                  items.find(i => !usedIds.has(i.id)) ||
                  items[0]
                : items.find(i => !usedIds.has(i.id)) || items[0];
        setVoucherLines(prev => [...prev, { itemId: nextUnused.id, quantity: 1 }]);
        setVoucherError('');
    };

    const handleQuickPickItem = (itemId: string) => {
        setVoucherLines(prev => {
            const existingIdx = prev.findIndex(l => l.itemId === itemId);
            if (existingIdx !== -1) {
                return prev.map((l, idx) =>
                    idx === existingIdx ? { ...l, quantity: (Number(l.quantity) || 0) + 1 } : l
                );
            }
            if (prev.length === 1 && !prev[0].itemId) {
                return [{ itemId, quantity: 1 }];
            }
            return [...prev, { itemId, quantity: 1 }];
        });
        setVoucherItemQuery('');
        setVoucherError('');
    };

    const lowStockItemsInSelectedWarehouse = useMemo(() => {
        if (!voucherWarehouseId) return [];
        return items.filter(item => {
            const qty = Math.max(0, Number(item.stock[voucherWarehouseId] ?? 0));
            return qty <= item.reorderPoint;
        });
    }, [items, voucherWarehouseId]);

    const handleFillLowStockItems = () => {
        if (lowStockItemsInSelectedWarehouse.length === 0) return;
        const nextLines: VoucherLine[] = lowStockItemsInSelectedWarehouse.map(item => {
            const current = Math.max(0, Number(item.stock[voucherWarehouseId] ?? 0));
            const suggested = Math.max(1, item.reorderPoint * 2 - current);
            return { itemId: item.id, quantity: suggested };
        });
        setVoucherLines(nextLines);
        setVoucherError('');
    };

    const voucherQuickMatches = useMemo(() => {
        const q = voucherItemQuery.trim().toLowerCase();
        if (!q) return [];
        return items
            .filter(
                i =>
                    i.name.toLowerCase().includes(q) ||
                    i.sku.toLowerCase().includes(q) ||
                    i.category.toLowerCase().includes(q)
            )
            .slice(0, 6);
    }, [items, voucherItemQuery]);

    // Live per-line & cumulative analytics for the open voucher
    const voucherAnalytics = useMemo(() => {
        const totalRequestedByItem = new Map<string, number>();
        const countByItem = new Map<string, number>();
        let validLineCount = 0;
        let totalUnits = 0;
        let totalCostValue = 0;

        for (const line of voucherLines) {
            const qty = Math.max(0, Math.floor(Number(line.quantity) || 0));
            if (line.itemId) {
                countByItem.set(line.itemId, (countByItem.get(line.itemId) || 0) + 1);
                totalRequestedByItem.set(
                    line.itemId,
                    (totalRequestedByItem.get(line.itemId) || 0) + qty
                );
            }
            if (line.itemId && qty > 0) {
                validLineCount += 1;
                totalUnits += qty;
                const item = itemMap.get(line.itemId);
                totalCostValue += qty * (item?.purchasePrice ?? 0);
            }
        }

        const deficitItemIds = new Set<string>();
        if (transactionType === 'إذن صرف' && voucherWarehouseId) {
            for (const [itemId, totalReq] of totalRequestedByItem.entries()) {
                const item = itemMap.get(itemId);
                if (!item) continue;
                const available = Math.max(0, Number(item.stock[voucherWarehouseId] ?? 0));
                if (totalReq > available) {
                    deficitItemIds.add(itemId);
                }
            }
        }

        // Compute running cumulative balance per row
        const runningUsed = new Map<string, number>();
        const rowStates = voucherLines.map(line => {
            const item = itemMap.get(line.itemId);
            const currentQty = item ? Math.max(0, Number(item.stock[voucherWarehouseId] ?? 0)) : 0;
            const qtyVal = Math.max(0, Math.floor(Number(line.quantity) || 0));
            const prevUsed = runningUsed.get(line.itemId) || 0;
            const nextCumulativeUsed = prevUsed + qtyVal;
            runningUsed.set(line.itemId, nextCumulativeUsed);

            const beforeThisRow =
                transactionType === 'إذن إضافة' ? currentQty + prevUsed : currentQty - prevUsed;
            const afterThisRow =
                transactionType === 'إذن إضافة'
                    ? currentQty + nextCumulativeUsed
                    : currentQty - nextCumulativeUsed;
            const isDuplicate = (countByItem.get(line.itemId) || 0) > 1;
            const hasDeficit = transactionType === 'إذن صرف' && afterThisRow < 0;
            const unitCost = item?.purchasePrice ?? 0;
            const lineCost = qtyVal * unitCost;

            return {
                item,
                currentQty,
                beforeThisRow,
                afterThisRow,
                qtyVal,
                unitCost,
                lineCost,
                isDuplicate,
                hasDeficit,
            };
        });

        const hasInvalidQty = voucherLines.some(
            l => !l.itemId || Math.floor(Number(l.quantity) || 0) <= 0
        );
        const canSubmit =
            Boolean(voucherWarehouseId) &&
            validLineCount > 0 &&
            !hasInvalidQty &&
            deficitItemIds.size === 0;

        return {
            totalRequestedByItem,
            distinctItemCount: totalRequestedByItem.size,
            validLineCount,
            totalUnits,
            totalCostValue,
            deficitItemIds,
            rowStates,
            hasInvalidQty,
            canSubmit,
        };
    }, [voucherLines, itemMap, transactionType, voucherWarehouseId]);

    const submitVoucher = (openPreviewAfter: boolean) => {
        if (!voucherWarehouseId) {
            setVoucherError('يرجى اختيار المستودع.');
            return;
        }

        const cleanLines = voucherLines.filter(l => l.itemId && Math.floor(Number(l.quantity) || 0) > 0);
        if (cleanLines.length === 0 || voucherAnalytics.hasInvalidQty) {
            setVoucherError('يرجى التأكد من اختيار الصنف وإدخال كمية صحيحة أكبر من صفر في جميع الأسطر.');
            return;
        }

        // Aggregate quantities per item for accurate multi-line dispatch validation
        const qtyByItem = new Map<string, number>();
        for (const line of cleanLines) {
            const qty = Math.floor(Number(line.quantity) || 0);
            if (qty <= 0) {
                setVoucherError('جميع الكميات يجب أن تكون أكبر من صفر.');
                return;
            }
            qtyByItem.set(line.itemId, (qtyByItem.get(line.itemId) || 0) + qty);
        }

        if (transactionType === 'إذن صرف') {
            for (const [itemId, totalRequested] of qtyByItem.entries()) {
                const item = itemMap.get(itemId);
                if (!item) continue;
                const available = Math.max(0, Number(item.stock[voucherWarehouseId] ?? 0));
                if (totalRequested > available) {
                    setVoucherError(
                        `الرصيد غير كافٍ للصنف "${item.name}" بالمستودع المحدد. المتاح: ${available} وحدة، إجمالي المطلوب بالإذن: ${totalRequested} وحدة.`
                    );
                    return;
                }
            }
        }

        // Apply atomic stock updates
        setItems(prevItems =>
            prevItems.map(item => {
                const delta = qtyByItem.get(item.id);
                if (!delta) return item;
                const currentStock = Math.max(0, Number(item.stock[voucherWarehouseId] ?? 0));
                const nextQty =
                    transactionType === 'إذن إضافة'
                        ? currentStock + delta
                        : Math.max(0, currentStock - delta);
                return {
                    ...item,
                    stock: {
                        ...item.stock,
                        [voucherWarehouseId]: nextQty,
                    },
                };
            })
        );

        const nowTime = new Date().toISOString().slice(10); // T...Z
        const isoDate = `${voucherDate}${nowTime}`;
        const baseTs = Date.now();
        const ref =
            voucherReference.trim() || getNextVoucherReference(transactionType, transactions);
        const notes = voucherNotes.trim() || undefined;
        const performedBy = voucherPerformedBy.trim() || undefined;

        const createdTransactions: Transaction[] = Array.from(qtyByItem.entries()).map(
            ([itemId, qty], idx) => ({
                id: `t_${baseTs}_${idx + 1}`,
                date: isoDate,
                type: transactionType,
                itemId,
                quantity: qty,
                warehouseId: voucherWarehouseId,
                reference: ref,
                notes,
                performedBy,
            })
        );

        setTransactions(prev => [...createdTransactions, ...prev]);
        setIsVoucherModalOpen(false);
        if (openPreviewAfter && createdTransactions.length > 0) {
            setViewingTx(createdTransactions[0]);
        }
        showStatus(
            'success',
            `تم اعتماد ${transactionType} (${ref}) وتحديث أرصدة ${qtyByItem.size} صنف (${voucherAnalytics.totalUnits} وحدة) بنجاح.`
        );
    };

    const handleVoucherSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        submitVoucher(false);
    };

    // Quick Transfer Modal handlers
    const openTransferModal = () => {
        const destPool = permittedWarehouses.length >= 2 ? permittedWarehouses : warehouses;
        if (permittedWarehouses.length === 0 || destPool.length < 2) {
            showStatus('error', 'يجب توفر مستودعين على الأقل لإجراء عملية تحويل مخزني.');
            return;
        }
        if (items.length === 0) {
            showStatus('error', 'لا توجد أصناف مسجلة للتحويل.');
            return;
        }
        const fromWh = permittedWarehouses.find(w => w.isActive !== false) || permittedWarehouses[0];
        const toWh = destPool.find(w => w.id !== fromWh.id) || destPool[0];
        setTransferFromId(fromWh.id);
        setTransferToId(toWh.id);
        setTransferItemId(items[0].id);
        setTransferQty('1');
        setTransferNotes('');
        setTransferError('');
        setIsTransferModalOpen(true);
    };

    const transferSelectedItem = itemMap.get(transferItemId);
    const transferAvailable = transferSelectedItem
        ? Math.max(0, Number(transferSelectedItem.stock[transferFromId] ?? 0))
        : 0;

    const handleTransferSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const qty = Math.floor(Number(transferQty) || 0);
        if (!transferFromId || !transferToId || !transferItemId) {
            setTransferError('يرجى تحديد المستودعات والصنف.');
            return;
        }
        if (transferFromId === transferToId) {
            setTransferError('يجب أن يختلف المستودع الوجهة عن المستودع المصدر.');
            return;
        }
        if (qty <= 0) {
            setTransferError('يرجى إدخال كمية صحيحة أكبر من صفر.');
            return;
        }
        if (qty > transferAvailable) {
            setTransferError(`الرصيد المتاح بالمصدر (${transferAvailable}) لا يكفي لتحويل ${qty} وحدة.`);
            return;
        }

        const fromName = warehouseMap.get(transferFromId)?.name || transferFromId;
        const toName = warehouseMap.get(transferToId)?.name || transferToId;
        const ref = `TRF-${Date.now().toString().slice(-5)}`;
        const nowIso = new Date().toISOString();
        const baseNotes = transferNotes.trim()
            ? `${transferNotes.trim()} (تحويل من ${fromName} إلى ${toName})`
            : `تحويل مخزني من ${fromName} إلى ${toName}`;

        setItems(prev =>
            prev.map(item => {
                if (item.id !== transferItemId) return item;
                const src = Math.max(0, Number(item.stock[transferFromId] ?? 0));
                const dst = Math.max(0, Number(item.stock[transferToId] ?? 0));
                return {
                    ...item,
                    stock: {
                        ...item.stock,
                        [transferFromId]: src - qty,
                        [transferToId]: dst + qty,
                    },
                };
            })
        );

        const ts = Date.now();
        const actorName = currentUserName?.trim() || undefined;
        const outTx: Transaction = {
            id: `t_out_${ts}`,
            date: nowIso,
            type: 'إذن صرف',
            itemId: transferItemId,
            quantity: qty,
            warehouseId: transferFromId,
            reference: ref,
            performedBy: actorName,
            notes: baseNotes,
        };
        const inTx: Transaction = {
            id: `t_in_${ts}`,
            date: nowIso,
            type: 'إذن إضافة',
            itemId: transferItemId,
            quantity: qty,
            warehouseId: transferToId,
            reference: ref,
            performedBy: actorName,
            notes: baseNotes,
        };

        setTransactions(prev => [inTx, outTx, ...prev]);
        setIsTransferModalOpen(false);
        showStatus('success', `تم تنفيذ التحويل (${ref}) لعدد ${qty} وحدة بين "${fromName}" و"${toName}".`);
    };

    // Safe Reverse & Delete Transaction
    const handleConfirmReverse = () => {
        if (!reversingTx) return;
        const targetItem = itemMap.get(reversingTx.itemId);

        if (targetItem) {
            const currentStock = Math.max(0, Number(targetItem.stock[reversingTx.warehouseId] ?? 0));
            if (reversingTx.type === 'إذن إضافة' && currentStock < reversingTx.quantity) {
                setReversingTx(null);
                showStatus(
                    'error',
                    `تعذر عكس إذن الإضافة لأن الرصيد الحالي للصنف "${targetItem.name}" في المستودع (${currentStock}) أقل من كمية الإذن (${reversingTx.quantity}).`
                );
                return;
            }

            setItems(prev =>
                prev.map(item => {
                    if (item.id !== reversingTx.itemId) return item;
                    const stockNow = Math.max(0, Number(item.stock[reversingTx.warehouseId] ?? 0));
                    const updatedStock =
                        reversingTx.type === 'إذن إضافة'
                            ? stockNow - reversingTx.quantity
                            : stockNow + reversingTx.quantity;
                    return {
                        ...item,
                        stock: {
                            ...item.stock,
                            [reversingTx.warehouseId]: updatedStock,
                        },
                    };
                })
            );
        }

        setTransactions(prev => prev.filter(t => t.id !== reversingTx.id));
        if (viewingTx?.id === reversingTx.id) setViewingTx(null);
        setReversingTx(null);
        showStatus('success', 'تم عكس أثر الحركة المخزنية وحذف السجل بنجاح.');
    };

    const handleResetFilters = () => {
        setSearchTerm('');
        setTypeFilter('all');
        setWarehouseFilter('all');
        setDateFrom('');
        setDateTo('');
    };

    const hasActiveFilters =
        searchTerm.trim() !== '' ||
        typeFilter !== 'all' ||
        warehouseFilter !== 'all' ||
        dateFrom !== '' ||
        dateTo !== '';

    const handleExportCsv = () => {
        const headers = [
            'رقم الحركة',
            'المرجع',
            'التاريخ',
            'النوع',
            'SKU',
            'الصنف',
            'المستودع',
            'الكمية',
            ...(canViewCosts ? ['التكلفة التقديرية'] : []),
            'ملاحظات',
        ];
        const lines = [
            headers.join(','),
            ...filteredTransactions.map(tx => {
                const item = itemMap.get(tx.itemId);
                const wh = warehouseMap.get(tx.warehouseId);
                const cost = tx.quantity * (item?.purchasePrice ?? 0);
                return [
                    `"${tx.id}"`,
                    `"${(tx.reference || '').replace(/"/g, '""')}"`,
                    `"${new Date(tx.date).toLocaleString('en-GB')}"`,
                    `"${tx.type}"`,
                    `"${(item?.sku || '').replace(/"/g, '""')}"`,
                    `"${(item?.name || 'صنف محذوف').replace(/"/g, '""')}"`,
                    `"${(wh?.name || tx.warehouseId).replace(/"/g, '""')}"`,
                    tx.quantity,
                    ...(canViewCosts ? [cost.toFixed(2)] : []),
                    `"${(tx.notes || '').replace(/"/g, '""')}"`,
                ].join(',');
            }),
        ];
        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `stock_transactions_${new Date().toISOString().split('T')[0]}.csv`;
        link.click();
        URL.revokeObjectURL(url);
        showStatus('success', `تم تصدير ${filteredTransactions.length} حركة مخزنية إلى CSV.`);
    };

    const handleExportExcel = () => {
        if (filteredTransactions.length === 0) return;
        const headers = [
            'رقم الحركة',
            'المرجع',
            'التاريخ والوقت',
            'النوع',
            'SKU',
            'الصنف',
            'المستودع',
            'الكمية',
            ...(canViewCosts ? [`التكلفة التقديرية (${currencySymbol})`] : []),
            'المسؤول',
            'ملاحظات',
        ];
        let totalQty = 0;
        let totalCost = 0;
        const rows = filteredTransactions.map(tx => {
            const item = itemMap.get(tx.itemId);
            const wh = warehouseMap.get(tx.warehouseId);
            const cost = Math.round((tx.quantity * (item?.purchasePrice ?? 0) + Number.EPSILON) * 100) / 100;
            totalQty += tx.quantity;
            totalCost = Math.round((totalCost + cost + Number.EPSILON) * 100) / 100;
            return [
                tx.id,
                tx.reference || '',
                tx.date.slice(0, 16).replace('T', ' '),
                tx.type,
                item?.sku || '',
                item?.name || 'صنف محذوف',
                wh?.name || tx.warehouseId,
                tx.quantity,
                ...(canViewCosts ? [cost] : []),
                tx.performedBy || '',
                tx.notes || '',
            ];
        });
        exportTableToXlsx({
            fileName: `stock_transactions_${new Date().toISOString().split('T')[0]}`,
            sheetName: 'الحركات المخزنية',
            title: 'سجل الحركات المخزنية والأذونات',
            headers,
            rows,
            totalsRow: [
                'الإجمالي',
                `${filteredTransactions.length} حركة`,
                '',
                '',
                '',
                '',
                '',
                totalQty,
                ...(canViewCosts ? [totalCost] : []),
                '',
                '',
            ],
        });
        showStatus('success', `تم تصدير ${filteredTransactions.length} حركة مخزنية إلى ملف Excel (.xlsx).`);
    };

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 no-print">
                <div>
                    <h2 className="text-3xl font-bold text-white">الحركات المخزنية والأذونات</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        إصدار أذونات الإضافة والصرف والتحويل بين المستودعات مع معاينة وطباعة السندات
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={handleExportExcel}
                        disabled={filteredTransactions.length === 0}
                        className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-semibold py-2 px-3.5 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير Excel
                    </button>
                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={filteredTransactions.length === 0}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200 border border-gray-700 font-semibold py-2 px-3.5 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير CSV
                    </button>
                    <button
                        type="button"
                        onClick={openTransferModal}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-indigo-500/40 font-semibold py-2 px-3.5 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowsRightLeftIcon className="w-4 h-4" />
                        تحويل بين مستودعين
                    </button>
                    <button
                        type="button"
                        onClick={() => handleOpenVoucherModal('إذن إضافة')}
                        className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        إذن إضافة جديد
                    </button>
                    <button
                        type="button"
                        onClick={() => handleOpenVoucherModal('إذن صرف')}
                        className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        إذن صرف جديد
                    </button>
                </div>
            </div>

            {statusBanner && (
                <div
                    className={`p-3.5 rounded-xl border text-sm flex items-center gap-2.5 no-print ${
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
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 no-print">
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الحركات المعروضة</p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatNum(kpis.totalCount)}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">من أصل {formatNum(transactions.length)} حركة مسجلة</p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الوارد (إذن إضافة)</p>
                    <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                        +{formatNum(kpis.receiptUnits)}{' '}
                        <span className="text-xs font-normal text-gray-400">وحدة</span>
                    </p>
                    <p className="text-xs text-gray-500 mt-1">{formatNum(kpis.receiptCount)} أذونات إضافة</p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي المنصرف (إذن صرف)</p>
                    <p className="text-2xl font-bold text-rose-400 font-mono tabular-nums mt-2">
                        -{formatNum(kpis.dispatchUnits)}{' '}
                        <span className="text-xs font-normal text-gray-400">وحدة</span>
                    </p>
                    <p className="text-xs text-gray-500 mt-1">{formatNum(kpis.dispatchCount)} أذونات صرف</p>
                </div>

                {canViewCosts ? (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">صافي التغير التقديري بالتكلفة</p>
                        <p
                            className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
                                kpis.netCostValue >= 0 ? 'text-indigo-300' : 'text-amber-400'
                            }`}
                        >
                            {kpis.netCostValue >= 0 ? '+' : ''}
                            {formatNum(kpis.netCostValue, 2)}{' '}
                            <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                        </p>
                        <p className="text-xs text-gray-500 font-mono tabular-nums mt-1">
                            صافي الكمية: {kpis.netUnits >= 0 ? '+' : ''}
                            {formatNum(kpis.netUnits)} وحدة
                        </p>
                    </div>
                ) : (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">صافي التغير في الكميات</p>
                        <p
                            className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
                                kpis.netUnits >= 0 ? 'text-indigo-300' : 'text-amber-400'
                            }`}
                        >
                            {kpis.netUnits >= 0 ? '+' : ''}
                            {formatNum(kpis.netUnits)}{' '}
                            <span className="text-xs font-normal text-gray-400">وحدة</span>
                        </p>
                        <p className="text-xs text-gray-500 font-mono tabular-nums mt-1">
                            نطاق {formatNum(permittedWarehouses.length)} مستودع مصرح به
                        </p>
                    </div>
                )}
            </div>

            {/* Search & Multi-Filter Toolbar */}
            <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3 items-end no-print">
                <div className="xl:col-span-4 relative">
                    <label className="block text-xs font-medium text-gray-400 mb-1">بحث في الحركات</label>
                    <div className="relative">
                        <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            type="text"
                            placeholder="رقم الإذن، المرجع، الصنف، SKU، أو الملاحظات..."
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                            className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                    </div>
                </div>

                <div className="xl:col-span-2">
                    <label className="block text-xs font-medium text-gray-400 mb-1">نوع الحركة</label>
                    <select
                        value={typeFilter}
                        onChange={e => setTypeFilter(e.target.value as 'all' | 'إذن إضافة' | 'إذن صرف')}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    >
                        <option value="all">جميع الأنواع</option>
                        <option value="إذن إضافة">إذن إضافة فقط</option>
                        <option value="إذن صرف">إذن صرف فقط</option>
                    </select>
                </div>

                <div className="xl:col-span-2">
                    <label className="block text-xs font-medium text-gray-400 mb-1">المستودع</label>
                    <select
                        value={warehouseFilter}
                        onChange={e => setWarehouseFilter(e.target.value)}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    >
                        <option value="all">كل المستودعات</option>
                        {permittedWarehouses.map(wh => (
                            <option key={wh.id} value={wh.id}>
                                {wh.name}
                            </option>
                        ))}
                    </select>
                </div>

                <div className="xl:col-span-2">
                    <label className="block text-xs font-medium text-gray-400 mb-1">من تاريخ</label>
                    <input
                        type="date"
                        value={dateFrom}
                        onChange={e => setDateFrom(e.target.value)}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                </div>

                <div className="xl:col-span-2">
                    <label className="block text-xs font-medium text-gray-400 mb-1">إلى تاريخ</label>
                    <input
                        type="date"
                        value={dateTo}
                        onChange={e => setDateTo(e.target.value)}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                </div>
            </div>

            {/* Transactions Table */}
            <div className="bg-gray-800/90 rounded-xl overflow-hidden border border-gray-700/70 no-print">
                <div className="overflow-x-auto">
                    <table className="w-full text-right text-sm">
                        <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                            <tr>
                                <th className="py-3.5 px-4 font-medium">رقم الإذن والتاريخ</th>
                                <th className="py-3.5 px-4 font-medium">نوع الحركة</th>
                                <th className="py-3.5 px-4 font-medium">الصنف</th>
                                <th className="py-3.5 px-4 font-medium">المستودع</th>
                                <th className="py-3.5 px-4 font-medium text-center">الكمية</th>
                                {canViewCosts && (
                                    <th className="py-3.5 px-4 font-medium text-left">القيمة بالتكلفة</th>
                                )}
                                <th className="py-3.5 px-4 font-medium">البيان / الملاحظات</th>
                                <th className="py-3.5 px-4 font-medium text-center">الإجراءات</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-700/70">
                            {filteredTransactions.map(t => {
                                const item = itemMap.get(t.itemId);
                                const warehouse = warehouseMap.get(t.warehouseId);
                                const estimatedCost = t.quantity * (item?.purchasePrice ?? 0);

                                return (
                                    <tr key={t.id} className="hover:bg-gray-700/30 transition-colors">
                                        <td className="py-3.5 px-4 whitespace-nowrap">
                                            <button
                                                type="button"
                                                onClick={() => setViewingTx(t)}
                                                className="font-mono text-indigo-300 hover:text-indigo-200 text-xs font-semibold inline-flex items-center gap-1.5"
                                            >
                                                <span>{toArabicDigits(t.reference || t.id)}</span>
                                                {t.reference &&
                                                    (voucherGroupCounts.get(
                                                        `${t.reference}|${t.type}|${t.warehouseId}|${t.date}`
                                                    ) || 1) > 1 && (
                                                        <span className="text-[11px] font-sans text-gray-400">
                                                            (
                                                            {formatNum(
                                                                voucherGroupCounts.get(
                                                                    `${t.reference}|${t.type}|${t.warehouseId}|${t.date}`
                                                                ) || 0
                                                            )}{' '}
                                                            أصناف)
                                                        </span>
                                                    )}
                                            </button>
                                            <div className="text-[11px] text-gray-400 font-mono tabular-nums mt-0.5">
                                                {toArabicDigits(new Date(t.date).toLocaleString('ar-EG-u-nu-arab'))}
                                            </div>
                                        </td>

                                        <td className="py-3.5 px-4 whitespace-nowrap">
                                            <span
                                                className={`text-xs font-semibold ${
                                                    t.type === 'إذن إضافة' ? 'text-emerald-400' : 'text-rose-400'
                                                }`}
                                            >
                                                {t.type}
                                            </span>
                                        </td>

                                        <td className="py-3.5 px-4">
                                            <div className="font-semibold text-white">
                                                {item?.name || 'صنف محذوف'}
                                            </div>
                                            {item?.sku && (
                                                <div className="text-[11px] font-mono tabular-nums text-gray-400 mt-0.5">
                                                    {toArabicDigits(item.sku)}
                                                </div>
                                            )}
                                        </td>

                                        <td className="py-3.5 px-4 text-gray-300 whitespace-nowrap">
                                            {warehouse?.name || 'مستودع غير معروف'}
                                        </td>

                                        <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-center whitespace-nowrap">
                                            <span className={t.type === 'إذن إضافة' ? 'text-emerald-400' : 'text-rose-400'}>
                                                {t.type === 'إذن إضافة' ? '+' : '-'}
                                                {formatNum(t.quantity)}
                                            </span>
                                        </td>

                                        {canViewCosts && (
                                            <td className="py-3.5 px-4 font-mono tabular-nums text-left text-gray-300 whitespace-nowrap">
                                                {formatNum(estimatedCost, 2)} {currencySymbol}
                                            </td>
                                        )}

                                        <td className="py-3.5 px-4 text-xs text-gray-400 max-w-xs">
                                            <div className="truncate">{t.notes || '—'}</div>
                                            {t.performedBy && (
                                                <div className="text-[11px] text-gray-500 mt-0.5">
                                                    بواسطة: {t.performedBy}
                                                </div>
                                            )}
                                        </td>

                                        <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                            <div className="inline-flex items-center justify-center gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() => setViewingTx(t)}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="معاينة وطباعة الإذن"
                                                >
                                                    <EyeIcon className="w-4 h-4" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setReversingTx(t)}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="عكس وحذف الحركة"
                                                >
                                                    <TrashIcon className="w-4 h-4" />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}

                            {filteredTransactions.length === 0 && (
                                <tr>
                                    <td colSpan={canViewCosts ? 8 : 7} className="text-center py-12 px-4">
                                        <p className="text-gray-300 font-medium text-sm">
                                            {transactions.length === 0
                                                ? 'لا توجد حركات مخزنية مسجلة بعد.'
                                                : 'لا توجد حركات مطابقة لمعايير البحث والتصفية الحالية.'}
                                        </p>
                                        {hasActiveFilters && (
                                            <button
                                                type="button"
                                                onClick={handleResetFilters}
                                                className="mt-3 px-4 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-medium"
                                            >
                                                إعادة تعيين الفلاتر
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Modal 1: Upgraded Multi-Line Receipt / Dispatch Voucher */}
            <Modal
                isOpen={isVoucherModalOpen}
                onClose={() => setIsVoucherModalOpen(false)}
                title={transactionType === 'إذن إضافة' ? 'إصدار إذن إضافة مخزني متعدد الأصناف' : 'إصدار إذن صرف مخزني متعدد الأصناف'}
                subtitle="إضافة أو صرف صنف واحد أو عدة أصناف في مستند واحد مع احتساب الرصيد التراكمي والتكلفة الفورية"
                size="xl"
            >
                <form onSubmit={handleVoucherSubmit} className="space-y-5">
                    {voucherError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {voucherError}
                        </div>
                    )}

                    {/* Top Bar: Type Switcher + Header Metadata */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
                        <div className="lg:col-span-3">
                            <label className="block text-xs font-medium text-gray-300 mb-1">نوع الإذن المخزني</label>
                            <div className="grid grid-cols-2 gap-1.5 bg-gray-900/70 p-1 rounded-lg border border-gray-700/80">
                                <button
                                    type="button"
                                    onClick={() => handleSwitchVoucherType('إذن إضافة')}
                                    className={`py-1.5 px-2 rounded-md text-xs font-semibold transition-colors ${
                                        transactionType === 'إذن إضافة'
                                            ? 'bg-emerald-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    إذن إضافة
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleSwitchVoucherType('إذن صرف')}
                                    className={`py-1.5 px-2 rounded-md text-xs font-semibold transition-colors ${
                                        transactionType === 'إذن صرف'
                                            ? 'bg-rose-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    إذن صرف
                                </button>
                            </div>
                        </div>

                        <div className="lg:col-span-3">
                            <label className="block text-xs font-medium text-gray-300 mb-1">المستودع</label>
                            <select
                                value={voucherWarehouseId}
                                onChange={e => {
                                    setVoucherWarehouseId(e.target.value);
                                    setVoucherError('');
                                }}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {permittedWarehouses.map(wh => (
                                    <option key={wh.id} value={wh.id}>
                                        {wh.name}
                                        {wh.isActive === false ? ' (موقوف)' : ''}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="lg:col-span-2">
                            <label className="block text-xs font-medium text-gray-300 mb-1">تاريخ الإذن</label>
                            <input
                                type="date"
                                required
                                value={voucherDate}
                                onChange={e => setVoucherDate(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div className="lg:col-span-2">
                            <label className="block text-xs font-medium text-gray-300 mb-1">رقم المرجع / الإذن</label>
                            <input
                                type="text"
                                value={voucherReference}
                                onChange={e => {
                                    setVoucherReference(e.target.value);
                                    setIsVoucherRefCustom(true);
                                }}
                                placeholder="RCV-١٠٠١"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div className="lg:col-span-2">
                            <label className="block text-xs font-medium text-gray-300 mb-1">أمين المخزن / المسؤول</label>
                            <input
                                type="text"
                                value={voucherPerformedBy}
                                onChange={e => setVoucherPerformedBy(e.target.value)}
                                placeholder="اسم المستلم أو المسلم"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    {warehouseMap.get(voucherWarehouseId)?.isActive === false && (
                        <div className="p-2.5 rounded-lg bg-amber-950/50 border border-amber-500/40 text-amber-300 text-xs">
                            تنبيه: المستودع المحدد حالياً حالته "موقوف"، تأكد من الحاجة لتسجيل حركة عليه قبل الاعتماد.
                        </div>
                    )}

                    {/* Quick SKU Search Picker + Action Helpers */}
                    <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between bg-gray-900/50 p-3 rounded-xl border border-gray-700/80">
                        <div className="relative flex-1">
                            <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                value={voucherItemQuery}
                                onChange={e => setVoucherItemQuery(e.target.value)}
                                onKeyDown={e => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        if (voucherQuickMatches.length > 0) {
                                            handleQuickPickItem(voucherQuickMatches[0].id);
                                        }
                                    }
                                }}
                                placeholder="إضافة سريعة: ابحث بالاسم أو SKU واضغط Enter للإدراج..."
                                className="w-full bg-gray-800 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                            {voucherQuickMatches.length > 0 && (
                                <div className="absolute z-20 left-0 right-0 mt-1 bg-gray-800 border border-gray-700 rounded-lg shadow-xl overflow-hidden divide-y divide-gray-700/70">
                                    {voucherQuickMatches.map(match => {
                                        const avail = Math.max(0, Number(match.stock[voucherWarehouseId] ?? 0));
                                        return (
                                            <button
                                                key={match.id}
                                                type="button"
                                                onClick={() => handleQuickPickItem(match.id)}
                                                className="w-full px-3 py-2 text-right hover:bg-gray-700/80 flex items-center justify-between gap-3 text-xs transition-colors"
                                            >
                                                <div className="min-w-0">
                                                    <span className="font-semibold text-white">{match.name}</span>
                                                    <span className="font-mono text-gray-400 mr-2">{toArabicDigits(match.sku)}</span>
                                                </div>
                                                <span className="font-mono tabular-nums text-indigo-300 shrink-0">
                                                    متاح: {formatNum(avail)}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {transactionType === 'إذن إضافة' && lowStockItemsInSelectedWarehouse.length > 0 && (
                                <button
                                    type="button"
                                    onClick={handleFillLowStockItems}
                                    className="px-3 py-2 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-500/40 text-xs font-semibold transition-colors"
                                >
                                    إدراج الأصناف تحت حد الطلب ({formatNum(lowStockItemsInSelectedWarehouse.length)})
                                </button>
                            )}
                            {voucherLines.length > 1 && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setVoucherLines([{ itemId: items[0]?.id || '', quantity: 1 }]);
                                        setVoucherError('');
                                    }}
                                    className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 text-xs font-medium transition-colors"
                                >
                                    تصفير الأسطر
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={handleAddVoucherLine}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
                            >
                                <PlusIcon className="w-3.5 h-3.5" />
                                إضافة صنف آخر
                            </button>
                        </div>
                    </div>

                    {/* Multi-Item Lines Table */}
                    <div className="bg-gray-900/50 rounded-xl border border-gray-700/80 overflow-hidden">
                        <div className="max-h-72 overflow-y-auto overflow-x-auto">
                            <table className="w-full text-right text-xs">
                                <thead className="sticky top-0 z-10 bg-gray-900 border-b border-gray-700 text-gray-400">
                                    <tr>
                                        <th className="py-2.5 px-3 font-medium w-10 text-center">#</th>
                                        <th className="py-2.5 px-3 font-medium min-w-[230px]">الصنف و SKU</th>
                                        <th className="py-2.5 px-3 font-medium text-center">الرصيد الحالي</th>
                                        <th className="py-2.5 px-3 font-medium text-center w-36">الكمية</th>
                                        <th className="py-2.5 px-3 font-medium text-center">بعد الحركة</th>
                                        {canViewCosts && (
                                            <>
                                                <th className="py-2.5 px-3 font-medium text-left">تكلفة الوحدة</th>
                                                <th className="py-2.5 px-3 font-medium text-left">إجمالي التكلفة</th>
                                            </>
                                        )}
                                        <th className="py-2.5 px-3 font-medium text-center w-12">إزالة</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700/70">
                                    {voucherLines.map((line, idx) => {
                                        const state = voucherAnalytics.rowStates[idx];
                                        const currentQty = state?.currentQty ?? 0;
                                        const projectedQty = state?.afterThisRow ?? 0;
                                        const unitCost = state?.unitCost ?? 0;
                                        const lineCost = state?.lineCost ?? 0;
                                        const hasDeficit = state?.hasDeficit ?? false;
                                        const isDuplicate = state?.isDuplicate ?? false;

                                        return (
                                            <tr
                                                key={idx}
                                                className={hasDeficit ? 'bg-red-950/25' : 'hover:bg-gray-800/40'}
                                            >
                                                <td className="py-2.5 px-3 text-center font-mono tabular-nums text-gray-500">
                                                    {formatNum(idx + 1)}
                                                </td>

                                                <td className="py-2.5 px-3">
                                                    <select
                                                        value={line.itemId}
                                                        onChange={e => {
                                                            const nextItemId = e.target.value;
                                                            setVoucherLines(prev =>
                                                                prev.map((l, i) =>
                                                                    i === idx ? { ...l, itemId: nextItemId } : l
                                                                )
                                                            );
                                                            setVoucherError('');
                                                        }}
                                                        className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                    >
                                                        {items.map(i => {
                                                            const whStock = Math.max(
                                                                0,
                                                                Number(i.stock[voucherWarehouseId] ?? 0)
                                                            );
                                                            return (
                                                                <option key={i.id} value={i.id}>
                                                                    {i.name} ({toArabicDigits(i.sku)}) — متاح: {formatNum(whStock)}
                                                                </option>
                                                            );
                                                        })}
                                                    </select>
                                                    {isDuplicate && (
                                                        <div className="text-[11px] text-amber-400 mt-1">
                                                            صنف مكرر في أكثر من سطر (سيتم تجميع الكميات عند الاعتماد)
                                                        </div>
                                                    )}
                                                </td>

                                                <td className="py-2.5 px-3 text-center font-mono tabular-nums text-gray-300 whitespace-nowrap">
                                                    {formatNum(currentQty)}
                                                </td>

                                                <td className="py-2.5 px-3">
                                                    <div className="flex items-center justify-center gap-1">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setVoucherLines(prev =>
                                                                    prev.map((l, i) =>
                                                                        i === idx
                                                                            ? {
                                                                                  ...l,
                                                                                  quantity: Math.max(
                                                                                      1,
                                                                                      (Number(l.quantity) || 1) - 1
                                                                                  ),
                                                                              }
                                                                            : l
                                                                    )
                                                                );
                                                                setVoucherError('');
                                                            }}
                                                            className="w-7 h-7 rounded bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-bold"
                                                            aria-label="إنقاص الكمية"
                                                        >
                                                            -
                                                        </button>
                                                        <ArabicNumberInput
                                                            min={1}
                                                            step={1}
                                                            allowDecimal={false}
                                                            value={line.quantity}
                                                            onValueChange={val => {
                                                                setVoucherLines(prev =>
                                                                    prev.map((l, i) =>
                                                                        i === idx ? { ...l, quantity: val } : l
                                                                    )
                                                                );
                                                                setVoucherError('');
                                                            }}
                                                            aria-label={`كمية السطر ${idx + 1}`}
                                                            className={`w-16 bg-gray-800 text-white px-2 py-1 rounded border text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none ${
                                                                hasDeficit || (Number(line.quantity) || 0) <= 0
                                                                    ? 'border-red-500'
                                                                    : 'border-gray-700'
                                                            }`}
                                                        />
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setVoucherLines(prev =>
                                                                    prev.map((l, i) =>
                                                                        i === idx
                                                                            ? {
                                                                                  ...l,
                                                                                  quantity:
                                                                                      (Number(l.quantity) || 0) + 1,
                                                                              }
                                                                            : l
                                                                    )
                                                                );
                                                                setVoucherError('');
                                                            }}
                                                            className="w-7 h-7 rounded bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-bold"
                                                            aria-label="زيادة الكمية"
                                                        >
                                                            +
                                                        </button>
                                                    </div>
                                                    {hasDeficit && state && state.beforeThisRow > 0 && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setVoucherLines(prev =>
                                                                    prev.map((l, i) =>
                                                                        i === idx
                                                                            ? { ...l, quantity: state.beforeThisRow }
                                                                            : l
                                                                    )
                                                                );
                                                                setVoucherError('');
                                                            }}
                                                            className="mt-1 text-[10px] text-amber-300 hover:text-amber-200 underline block mx-auto"
                                                        >
                                                            تعيين أقصى متاح ({formatNum(state.beforeThisRow)})
                                                        </button>
                                                    )}
                                                </td>

                                                <td className="py-2.5 px-3 text-center font-mono tabular-nums whitespace-nowrap">
                                                    <span
                                                        className={`font-bold ${
                                                            hasDeficit
                                                                ? 'text-red-400'
                                                                : transactionType === 'إذن إضافة'
                                                                ? 'text-emerald-400'
                                                                : 'text-indigo-300'
                                                        }`}
                                                    >
                                                        {formatNum(projectedQty)}
                                                    </span>
                                                    {hasDeficit && (
                                                        <div className="text-[10px] text-red-400 font-sans mt-0.5">
                                                            عجز {formatNum(Math.abs(projectedQty))} وحدة
                                                        </div>
                                                    )}
                                                </td>

                                                {canViewCosts && (
                                                    <>
                                                        <td className="py-2.5 px-3 text-left font-mono tabular-nums text-gray-400 whitespace-nowrap">
                                                            {formatNum(unitCost, 2)}
                                                        </td>

                                                        <td className="py-2.5 px-3 text-left font-mono tabular-nums font-semibold text-gray-200 whitespace-nowrap">
                                                            {formatNum(lineCost, 2)} {currencySymbol}
                                                        </td>
                                                    </>
                                                )}

                                                <td className="py-2.5 px-3 text-center">
                                                    {voucherLines.length > 1 && (
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                setVoucherLines(prev => prev.filter((_, i) => i !== idx))
                                                            }
                                                            className="p-1 text-gray-400 hover:text-red-400 transition-colors"
                                                            title="حذف السطر"
                                                        >
                                                            <TrashIcon className="w-4 h-4" />
                                                        </button>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {/* Live Voucher Totals Strip & Notes */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                        <div className="lg:col-span-6">
                            <label className="block text-xs font-medium text-gray-300 mb-1">بيان وملاحظات الإذن</label>
                            <input
                                type="text"
                                value={voucherNotes}
                                onChange={e => setVoucherNotes(e.target.value)}
                                placeholder="مثال: توريد خامات، صرف لصيانة أو تجهيز طلب عميل..."
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div
                            className={`lg:col-span-6 grid ${
                                canViewCosts ? 'grid-cols-3' : 'grid-cols-2'
                            } gap-2.5 bg-gray-900/60 p-3 rounded-xl border border-gray-700/80 text-xs`}
                        >
                            <div>
                                <span className="text-gray-400 block">عدد الأصناف</span>
                                <span className="font-mono tabular-nums font-bold text-white text-sm mt-0.5 block">
                                    {formatNum(voucherAnalytics.distinctItemCount)}{' '}
                                    <span className="text-[11px] font-normal text-gray-400">
                                        ({formatNum(voucherLines.length)} سطر)
                                    </span>
                                </span>
                            </div>
                            <div>
                                <span className="text-gray-400 block">إجمالي الوحدات</span>
                                <span
                                    className={`font-mono tabular-nums font-bold text-sm mt-0.5 block ${
                                        transactionType === 'إذن إضافة' ? 'text-emerald-400' : 'text-rose-400'
                                    }`}
                                >
                                    {transactionType === 'إذن إضافة' ? '+' : '-'}
                                    {formatNum(voucherAnalytics.totalUnits)}
                                </span>
                            </div>
                            {canViewCosts && (
                                <div>
                                    <span className="text-gray-400 block">التكلفة التقديرية</span>
                                    <span className="font-mono tabular-nums font-bold text-indigo-300 text-sm mt-0.5 block">
                                        {formatNum(voucherAnalytics.totalCostValue, 2)} {currencySymbol}
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Readiness Status & Actions */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-gray-700">
                        <div className="text-xs">
                            {voucherAnalytics.deficitItemIds.size > 0 ? (
                                <span className="text-red-400 font-semibold">
                                    يتعذر الصرف: يوجد عجز رصيد في {formatNum(voucherAnalytics.deficitItemIds.size)} صنف بالمستودع المحدد.
                                </span>
                            ) : voucherAnalytics.hasInvalidQty ? (
                                <span className="text-amber-400 font-medium">
                                    يرجى إدخال كمية صحيحة (١ فأكثر) في كل الأسطر.
                                </span>
                            ) : (
                                <span className="text-emerald-400 font-medium">
                                    الإذن جاهز للاعتماد وتحديث الأرصدة فوراً.
                                </span>
                            )}
                        </div>

                        <div className="flex flex-wrap justify-end gap-2.5">
                            <button
                                type="button"
                                onClick={() => setIsVoucherModalOpen(false)}
                                className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                            >
                                إلغاء
                            </button>
                            <button
                                type="button"
                                disabled={!voucherAnalytics.canSubmit}
                                onClick={() => submitVoucher(true)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gray-700 hover:bg-indigo-600 disabled:opacity-45 disabled:pointer-events-none text-white text-sm font-semibold border border-gray-600 transition-colors"
                            >
                                <PrinterIcon className="w-4 h-4" />
                                اعتماد ومعاينة للطباعة
                            </button>
                            <button
                                type="submit"
                                disabled={!voucherAnalytics.canSubmit}
                                className={`px-6 py-2 rounded-lg text-white text-sm font-semibold disabled:opacity-45 disabled:pointer-events-none transition-colors ${
                                    transactionType === 'إذن إضافة'
                                        ? 'bg-emerald-600 hover:bg-emerald-700'
                                        : 'bg-rose-600 hover:bg-rose-700'
                                }`}
                            >
                                اعتماد الإذن وتحديث الرصيد
                            </button>
                        </div>
                    </div>
                </form>
            </Modal>

            {/* Modal 2: Quick Inter-Warehouse Transfer */}
            <Modal
                isOpen={isTransferModalOpen}
                onClose={() => setIsTransferModalOpen(false)}
                title="تحويل مخزني بين مستودعين"
                subtitle="نقل بضاعة من مستودع إلى آخر وتوثيق إذن الصرف والإضافة تلقائياً"
                size="md"
            >
                <form onSubmit={handleTransferSubmit} className="space-y-4">
                    {transferError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {transferError}
                        </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">من مستودع (المصدر)</label>
                            <select
                                value={transferFromId}
                                onChange={e => {
                                    setTransferFromId(e.target.value);
                                    setTransferError('');
                                }}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {permittedWarehouses.map(wh => (
                                    <option key={wh.id} value={wh.id}>
                                        {wh.name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">إلى مستودع (الوجهة)</label>
                            <select
                                value={transferToId}
                                onChange={e => {
                                    setTransferToId(e.target.value);
                                    setTransferError('');
                                }}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {(permittedWarehouses.length >= 2 ? permittedWarehouses : warehouses).map(wh => (
                                    <option key={wh.id} value={wh.id}>
                                        {wh.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="sm:col-span-2">
                            <label className="block text-xs font-medium text-gray-300 mb-1">الصنف</label>
                            <select
                                value={transferItemId}
                                onChange={e => {
                                    setTransferItemId(e.target.value);
                                    setTransferError('');
                                }}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {items.map(i => (
                                    <option key={i.id} value={i.id}>
                                        {i.name} ({toArabicDigits(i.sku)})
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">الكمية المحولة</label>
                            <ArabicNumberInput
                                min={1}
                                max={Math.max(1, transferAvailable)}
                                step={1}
                                allowDecimal={false}
                                value={transferQty}
                                onTextChange={val => {
                                    setTransferQty(val);
                                    setTransferError('');
                                }}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="text-xs text-gray-300 p-3 rounded-lg bg-gray-900/60 border border-gray-700/80 font-mono tabular-nums">
                        المتاح بالمستودع المصدر: <strong className="text-amber-400">{formatNum(transferAvailable)}</strong> وحدة
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1">ملاحظات التحويل (اختياري)</label>
                        <input
                            type="text"
                            value={transferNotes}
                            onChange={e => setTransferNotes(e.target.value)}
                            placeholder="سبب التحويل أو رقم بوليصة الشحن..."
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsTransferModalOpen(false)}
                            className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-6 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                        >
                            تنفيذ التحويل
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Modal 3: Printable Stock Voucher Preview (Grouped Multi-Item Support) */}
            <Modal
                isOpen={!!viewingTx}
                onClose={() => setViewingTx(null)}
                title={viewingTx ? `${viewingTx.type} رقم: ${toArabicDigits(viewingTx.reference || viewingTx.id)}` : ''}
                size="lg"
            >
                {viewingTx && (() => {
                    const groupedTxs = viewingTx.reference
                        ? transactions.filter(
                              t =>
                                  t.reference === viewingTx.reference &&
                                  t.type === viewingTx.type &&
                                  t.warehouseId === viewingTx.warehouseId &&
                                  t.date === viewingTx.date
                          )
                        : [viewingTx];
                    const voucherRows = groupedTxs.length > 0 ? groupedTxs : [viewingTx];
                    const warehouse = warehouseMap.get(viewingTx.warehouseId);
                    const totalUnits = voucherRows.reduce((sum, tx) => sum + tx.quantity, 0);
                    const grandTotalCost = voucherRows.reduce((sum, tx) => {
                        const rowItem = itemMap.get(tx.itemId);
                        return sum + tx.quantity * (rowItem?.purchasePrice ?? 0);
                    }, 0);

                    return (
                        <div className="space-y-5">
                            <div className="ledger-print-sheet bg-gray-900/60 print:bg-white p-6 rounded-xl border border-gray-700/80 print:border-none space-y-5">
                                {/* Voucher Header */}
                                <div className="flex justify-between items-start border-b border-gray-700 print:border-gray-300 pb-4">
                                    <div>
                                        <h3 className="text-lg font-bold text-white print:text-gray-900">{companyName}</h3>
                                        <p className="text-xs text-gray-400 print:text-gray-600 mt-1">
                                            سند حركة مخزنية رسمي ({viewingTx.type}) — {formatNum(voucherRows.length)} أصناف
                                        </p>
                                    </div>
                                    <div className="text-left">
                                        <div className="font-mono tabular-nums text-sm font-bold text-indigo-300 print:text-gray-900">
                                            {toArabicDigits(viewingTx.reference || viewingTx.id)}
                                        </div>
                                        <div className="font-mono tabular-nums text-xs text-gray-400 print:text-gray-600 mt-1">
                                            {toArabicDigits(new Date(viewingTx.date).toLocaleString('ar-EG-u-nu-arab'))}
                                        </div>
                                    </div>
                                </div>

                                {/* Meta Grid */}
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                                    <div>
                                        <span className="text-gray-400 print:text-gray-600 block">المستودع</span>
                                        <span className="font-semibold text-white print:text-gray-900 mt-0.5 block">
                                            {warehouse?.name || viewingTx.warehouseId}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-gray-400 print:text-gray-600 block">نوع الإذن</span>
                                        <span
                                            className={`font-semibold mt-0.5 block ${
                                                viewingTx.type === 'إذن إضافة'
                                                    ? 'text-emerald-400 print:text-gray-900'
                                                    : 'text-rose-400 print:text-gray-900'
                                            }`}
                                        >
                                            {viewingTx.type}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-gray-400 print:text-gray-600 block">القائم بالحركة</span>
                                        <span className="font-semibold text-white print:text-gray-900 mt-0.5 block">
                                            {viewingTx.performedBy || '—'}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-gray-400 print:text-gray-600 block">عدد الأصناف / الوحدات</span>
                                        <span className="font-mono tabular-nums font-semibold text-gray-200 print:text-gray-900 mt-0.5 block">
                                            {formatNum(voucherRows.length)} صنف / {formatNum(totalUnits)} وحدة
                                        </span>
                                    </div>
                                </div>

                                {/* Item Table */}
                                <div className="overflow-x-auto rounded-lg border border-gray-700 print:border-gray-300">
                                    <table className="w-full text-right text-sm">
                                        <thead className="bg-gray-800 print:bg-gray-100 text-gray-400 print:text-gray-700 text-xs">
                                            <tr>
                                                <th className="py-2.5 px-3 font-medium text-center w-10">#</th>
                                                <th className="py-2.5 px-3 font-medium">SKU</th>
                                                <th className="py-2.5 px-3 font-medium">الصنف</th>
                                                <th className="py-2.5 px-3 font-medium text-center">الكمية</th>
                                                {canViewCosts && (
                                                    <>
                                                        <th className="py-2.5 px-3 font-medium text-left">تكلفة الوحدة</th>
                                                        <th className="py-2.5 px-3 font-medium text-left">الإجمالي التقديري</th>
                                                    </>
                                                )}
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-700 print:divide-gray-300">
                                            {voucherRows.map((rowTx, rIdx) => {
                                                const rowItem = itemMap.get(rowTx.itemId);
                                                const unitCost = rowItem?.purchasePrice ?? 0;
                                                const rowTotalCost = rowTx.quantity * unitCost;

                                                return (
                                                    <tr key={rowTx.id}>
                                                        <td className="py-2.5 px-3 text-center font-mono tabular-nums text-xs text-gray-400 print:text-gray-600">
                                                            {formatNum(rIdx + 1)}
                                                        </td>
                                                        <td className="py-2.5 px-3 font-mono tabular-nums text-xs text-indigo-300 print:text-gray-800">
                                                            {rowItem?.sku ? toArabicDigits(rowItem.sku) : '—'}
                                                        </td>
                                                        <td className="py-2.5 px-3 font-semibold text-white print:text-gray-900">
                                                            {rowItem?.name || 'صنف محذوف'}
                                                        </td>
                                                        <td className="py-2.5 px-3 text-center font-mono tabular-nums font-bold text-white print:text-gray-900">
                                                            {formatNum(rowTx.quantity)}
                                                        </td>
                                                        {canViewCosts && (
                                                            <>
                                                                <td className="py-2.5 px-3 text-left font-mono tabular-nums text-gray-300 print:text-gray-800">
                                                                    {formatNum(unitCost, 2)} {currencySymbol}
                                                                </td>
                                                                <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-emerald-400 print:text-gray-900">
                                                                    {formatNum(rowTotalCost, 2)} {currencySymbol}
                                                                </td>
                                                            </>
                                                        )}
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                        <tfoot className="bg-gray-800/80 print:bg-gray-100 border-t border-gray-700 print:border-gray-300 text-xs font-bold">
                                            <tr>
                                                <td colSpan={3} className="py-2.5 px-3 text-gray-300 print:text-gray-800">
                                                    إجمالي السند ({formatNum(voucherRows.length)} أصناف)
                                                </td>
                                                <td className="py-2.5 px-3 text-center font-mono tabular-nums text-white print:text-gray-900">
                                                    {formatNum(totalUnits)}
                                                </td>
                                                {canViewCosts && (
                                                    <>
                                                        <td className="py-2.5 px-3" />
                                                        <td className="py-2.5 px-3 text-left font-mono tabular-nums text-emerald-400 print:text-gray-900">
                                                            {formatNum(grandTotalCost, 2)} {currencySymbol}
                                                        </td>
                                                    </>
                                                )}
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>

                                {viewingTx.notes && (
                                    <div className="text-xs text-gray-300 print:text-gray-700 pt-1">
                                        <span className="font-semibold">ملاحظات: </span>
                                        {viewingTx.notes}
                                    </div>
                                )}

                                <div className="hidden print:grid grid-cols-2 gap-8 pt-10 text-xs text-gray-700">
                                    <div className="border-t border-gray-400 pt-2 text-center">توقيع أمين المخزن</div>
                                    <div className="border-t border-gray-400 pt-2 text-center">توقيع المستلم / المراجع</div>
                                </div>
                            </div>

                            <div className="flex flex-wrap justify-end gap-2.5 pt-2 no-print">
                                <button
                                    type="button"
                                    onClick={() => setViewingTx(null)}
                                    className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                >
                                    إغلاق
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setPrintStudioState({
                                            open: true,
                                            autoPrint: !resolvePrintSettings(settings).showPreviewBeforePrint,
                                        })
                                    }
                                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    معاينة وطباعة / PDF
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPrintStudioState({ open: true, autoPrint: true })}
                                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 border border-indigo-500/40 text-indigo-300 text-sm font-semibold"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    طباعة مباشرة
                                </button>
                            </div>
                        </div>
                    );
                })()}
            </Modal>

            <PrintPreviewModal
                isOpen={printStudioState.open && !!viewingTx}
                onClose={() => setPrintStudioState({ open: false, autoPrint: false })}
                payload={
                    viewingTx
                        ? (() => {
                              const groupedTxs = viewingTx.reference
                                  ? transactions.filter(
                                        t =>
                                            t.reference === viewingTx.reference &&
                                            t.type === viewingTx.type &&
                                            t.warehouseId === viewingTx.warehouseId &&
                                            t.date === viewingTx.date
                                    )
                                  : [viewingTx];
                              const voucherRows = groupedTxs.length > 0 ? groupedTxs : [viewingTx];
                              const warehouse = warehouseMap.get(viewingTx.warehouseId);
                              const totalUnits = voucherRows.reduce((sum, tx) => sum + tx.quantity, 0);
                              const grandTotalCost = voucherRows.reduce((sum, tx) => {
                                  const rowItem = itemMap.get(tx.itemId);
                                  return sum + tx.quantity * (rowItem?.purchasePrice ?? 0);
                              }, 0);

                              const p: TablePrintPayload = {
                                  kind: 'table',
                                  domain: 'stock_tx',
                                  docKey: `stock_tx:${viewingTx.reference || viewingTx.id}`,
                                  title: `سند حركة مخزنية (${viewingTx.type})`,
                                  subtitle: `مرجع المستند: ${toArabicDigits(viewingTx.reference || viewingTx.id)}`,
                                  docRef: viewingTx.reference || viewingTx.id,
                                  docDate: toArabicDigits(new Date(viewingTx.date).toLocaleString('ar-EG-u-nu-arab')),
                                  currencySymbol,
                                  companyName: settings?.companyName || companyName,
                                  taxNumber: settings?.taxNumber,
                                  companyPhone: settings?.companyPhone,
                                  companyAddress: settings?.companyAddress,
                                  metaPairs: [
                                      { label: 'المستودع', value: warehouse?.name || viewingTx.warehouseId },
                                      { label: 'نوع الإذن', value: viewingTx.type },
                                      { label: 'القائم بالحركة', value: viewingTx.performedBy || '—' },
                                      { label: 'إجمالي الوحدات', value: `${formatNum(totalUnits)} وحدة` },
                                  ],
                                  columns: [
                                      { key: 'idx', label: '#', align: 'center', mono: true },
                                      { key: 'sku', label: 'SKU', mono: true },
                                      { key: 'name', label: 'الصنف' },
                                      { key: 'qty', label: 'الكمية', align: 'center', mono: true },
                                      ...(canViewCosts
                                          ? [
                                                { key: 'cost', label: 'تكلفة الوحدة', align: 'left' as const, mono: true },
                                                { key: 'total', label: 'الإجمالي التقديري', align: 'left' as const, mono: true },
                                            ]
                                          : []),
                                  ],
                                  rows: voucherRows.map((r, rIdx) => {
                                      const rItem = itemMap.get(r.itemId);
                                      const unitCost = rItem?.purchasePrice ?? 0;
                                      return {
                                          id: r.id,
                                          cells: {
                                              idx: { display: formatNum(rIdx + 1) },
                                              sku: { display: rItem?.sku ? toArabicDigits(rItem.sku) : '—' },
                                              name: { display: rItem?.name || 'صنف محذوف', bold: true },
                                              qty: { display: formatNum(r.quantity), bold: true },
                                              ...(canViewCosts
                                                  ? {
                                                        cost: { display: `${formatNum(unitCost, 2)} ${currencySymbol}` },
                                                        total: {
                                                            display: `${formatNum(r.quantity * unitCost, 2)} ${currencySymbol}`,
                                                            bold: true,
                                                        },
                                                    }
                                                  : {}),
                                          },
                                      };
                                  }),
                                  totalsRow: {
                                      idx: { display: '' },
                                      sku: { display: 'الإجمالي' },
                                      name: { display: `${formatNum(voucherRows.length)} أصناف` },
                                      qty: { display: formatNum(totalUnits) },
                                      ...(canViewCosts
                                          ? {
                                                cost: { display: '' },
                                                total: { display: `${formatNum(grandTotalCost, 2)} ${currencySymbol}` },
                                            }
                                          : {}),
                                  },
                                  notes: viewingTx.notes,
                                  signatures: ['توقيع أمين المخزن', 'توقيع المستلم / المراجع'],
                              };
                              return p;
                          })()
                        : null
                }
                settings={settings}
                autoExecutePrintOnOpen={printStudioState.autoPrint}
            />

            {/* Modal 4: Safe Reverse & Delete Confirmation */}
            <ConfirmModal
                isOpen={!!reversingTx}
                onClose={() => setReversingTx(null)}
                onConfirm={handleConfirmReverse}
                title="تأكيد عكس وحذف الحركة المخزنية"
                message={
                    reversingTx
                        ? `هل أنت متأكد من إلغاء وعكس ${reversingTx.type} (${toArabicDigits(reversingTx.reference || reversingTx.id)})؟`
                        : ''
                }
                details={
                    reversingTx
                        ? (() => {
                              const item = itemMap.get(reversingTx.itemId);
                              const wh = warehouseMap.get(reversingTx.warehouseId);
                              const actionText =
                                  reversingTx.type === 'إذن إضافة'
                                      ? `سيتم خصم ${formatNum(reversingTx.quantity)} وحدة`
                                      : `سيتم رد ${formatNum(reversingTx.quantity)} وحدة`;
                              return `${actionText} من الصنف "${item?.name || reversingTx.itemId}" في "${
                                  wh?.name || reversingTx.warehouseId
                              }" وحذف السجل نهائياً.`;
                          })()
                        : undefined
                }
                confirmLabel="عكس الحركة وحذف السجل"
                variant="danger"
            />
        </div>
    );
};

export default Transactions;
