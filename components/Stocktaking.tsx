import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings, Item, Transaction, Warehouse } from '../types.ts';
import Modal, { ConfirmModal } from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { TablePrintPayload } from './print/PrintableDocuments.tsx';
import { resolvePrintSettings } from '../utils/printService.ts';
import { getAllowedWarehousesForUser } from '../utils/rbac.ts';
import {
    formatArabicNumber,
    formatArabicPercent,
    sanitizeWesternNumericDraft,
    toArabicDigits,
} from '../utils/arabicNumbers.ts';
import { requestOpenReport } from '../utils/reportsCatalog.ts';
import { getStoredJson, setStoredValue } from '../utils/storageBridge.ts';
import { exportTableToXlsx } from '../utils/excelExport.ts';
import {
    ArrowDownTrayIcon,
    ArrowPathIcon,
    ChartBarIcon,
    CheckCircleIcon,
    ClipboardDocumentCheckIcon,
    EyeIcon,
    MagnifyingGlassIcon,
    PrinterIcon,
    QrCodeIcon,
    TrashIcon,
} from './icons/Icons.tsx';

interface StocktakingProps {
    items: Item[];
    warehouses: Warehouse[];
    transactions?: Transaction[];
    setItems: React.Dispatch<React.SetStateAction<Item[]>>;
    setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
    currencySymbol?: string;
    companyName?: string;
    defaultWarehouseId?: string;
    settings?: AppSettings;
    currentUserName?: string;
    allowedWarehouseIds?: string[];
    canViewCosts?: boolean;
}

type StocktakingTab = 'session' | 'history';
type VarianceFilter = 'all' | 'variance' | 'shortage' | 'surplus' | 'matched' | 'uncounted';
type PrintMode = 'blank' | 'variance';

interface DraftEntry {
    raw: string;
    reason?: string;
}

type WarehouseDraftMap = Record<string, Record<string, DraftEntry>>;

const DRAFTS_STORAGE_KEY = 'erp_stocktaking_drafts';

const ADJUSTMENT_REASONS = [
    'جرد دوري شامل',
    'جرد مفاجئ',
    'تالف أو منتهي الصلاحية',
    'فقد أو عجز مخزني',
    'زيادة غير مقيدة',
    'تصحيح خطأ إدخال سابق',
];

function formatNum(n: number, decimals = 0): string {
    return formatArabicNumber(n, decimals);
}

function getNextAdjustmentReference(transactions: Transaction[]): string {
    const regex = /^ADJ-(\d+)$/;
    let maxNum = 1000;
    for (const tx of transactions) {
        if (!tx.reference) continue;
        const match = tx.reference.trim().match(regex);
        if (match) {
            const parsed = parseInt(match[1], 10);
            if (!Number.isNaN(parsed) && parsed > maxNum) {
                maxNum = parsed;
            }
        }
    }
    return `ADJ-${maxNum + 1}`;
}

function isStocktakingTransaction(tx: Transaction): boolean {
    const ref = tx.reference?.trim() || '';
    const notes = tx.notes || '';
    return ref.startsWith('ADJ-') || notes.includes('تسوية جرد');
}

const Stocktaking: React.FC<StocktakingProps> = ({
    items,
    warehouses,
    transactions = [],
    setItems,
    setTransactions,
    currencySymbol = 'ج.م',
    companyName = 'شركة النظم المتقدمة لإدارة المخازن',
    defaultWarehouseId,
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

    const [studioPrintState, setStudioPrintState] = useState<{
        open: boolean;
        autoPrint: boolean;
        source: 'sheet' | 'batch';
    }>({ open: false, autoPrint: false, source: 'sheet' });
    const pickInitialWarehouse = (): string => {
        if (defaultWarehouseId && permittedWarehouses.some(w => w.id === defaultWarehouseId)) {
            return defaultWarehouseId;
        }
        const active = permittedWarehouses.find(w => w.isActive !== false);
        return active?.id || permittedWarehouses[0]?.id || '';
    };

    const [activeTab, setActiveTab] = useState<StocktakingTab>('session');
    const [selectedWarehouse, setSelectedWarehouse] = useState<string>(pickInitialWarehouse);

    const [draftsByWarehouse, setDraftsByWarehouse] = useState<WarehouseDraftMap>(() => {
        const parsed = getStoredJson<unknown>(DRAFTS_STORAGE_KEY, {});
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as WarehouseDraftMap)
            : {};
    });

    // Search & Filters for Active Session
    const [searchTerm, setSearchTerm] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('all');
    const [varianceFilter, setVarianceFilter] = useState<VarianceFilter>('all');

    // Barcode / SKU rapid scanner
    const [scanCode, setScanCode] = useState('');
    const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
    const scannerInputRef = useRef<HTMLInputElement | null>(null);

    // Status Banner
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);

    // Modals
    const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
    const [batchReference, setBatchReference] = useState('');
    const [batchDate, setBatchDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [batchPerformedBy, setBatchPerformedBy] = useState('');
    const [batchReason, setBatchReason] = useState(ADJUSTMENT_REASONS[0]);
    const [batchNotes, setBatchNotes] = useState('');
    const [batchError, setBatchError] = useState('');

    const [isClearConfirmOpen, setIsClearConfirmOpen] = useState(false);
    const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
    const [printMode, setPrintMode] = useState<PrintMode>('variance');

    // History Filters & Modals
    const [historySearch, setHistorySearch] = useState('');
    const [historyWarehouseFilter, setHistoryWarehouseFilter] = useState('all');
    const [viewingBatchRef, setViewingBatchRef] = useState<string | null>(null);
    const [reversingTx, setReversingTx] = useState<Transaction | null>(null);

    // Keep selectedWarehouse valid if permittedWarehouses list updates
    useEffect(() => {
        if (permittedWarehouses.length === 0) {
            if (selectedWarehouse !== '') setSelectedWarehouse('');
            return;
        }
        if (!permittedWarehouses.some(w => w.id === selectedWarehouse)) {
            setSelectedWarehouse(pickInitialWarehouse());
        }
    }, [permittedWarehouses, selectedWarehouse, defaultWarehouseId]);

    // Persist per-warehouse drafts cleanly
    useEffect(() => {
        setStoredValue(DRAFTS_STORAGE_KEY, draftsByWarehouse);
    }, [draftsByWarehouse]);

    const showBanner = (type: 'success' | 'info' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 5000);
    };

    const currentWarehouseObj = useMemo(
        () => warehouses.find(w => w.id === selectedWarehouse) || null,
        [warehouses, selectedWarehouse]
    );

    const warehouseMap = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);
    const itemMap = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);

    const currentDrafts = draftsByWarehouse[selectedWarehouse] || {};

    const categories = useMemo(() => {
        const set = new Set<string>();
        items.forEach(item => {
            if (item.category?.trim()) set.add(item.category.trim());
        });
        return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
    }, [items]);

    // Enriched item evaluations for the active warehouse
    const evaluatedRows = useMemo(() => {
        return items.map(item => {
            const recorded = Math.max(0, Number(item.stock[selectedWarehouse] ?? 0));
            const draft = currentDrafts[item.id];
            const hasDraft = draft !== undefined && draft.raw.trim() !== '';
            const parsedActual = hasDraft ? Math.max(0, Math.floor(Number(draft.raw))) : null;
            const actual = parsedActual !== null && !Number.isNaN(parsedActual) ? parsedActual : null;
            const diff = actual !== null ? actual - recorded : null;
            const financialDiff = diff !== null ? diff * item.purchasePrice : 0;

            return {
                item,
                recorded,
                draftRaw: draft?.raw ?? '',
                reason: draft?.reason ?? '',
                isCounted: actual !== null,
                actual,
                diff,
                financialDiff,
            };
        });
    }, [items, selectedWarehouse, currentDrafts]);

    // Session metrics
    const metrics = useMemo(() => {
        let countedCount = 0;
        let matchedCount = 0;
        let uncountedCount = 0;
        let surplusCount = 0;
        let shortageCount = 0;
        let totalSurplusQty = 0;
        let totalShortageQty = 0;
        let totalSurplusValue = 0;
        let totalShortageValue = 0;
        let totalBookValue = 0;

        for (const row of evaluatedRows) {
            totalBookValue += row.recorded * row.item.purchasePrice;
            if (!row.isCounted || row.diff === null) {
                uncountedCount += 1;
                continue;
            }
            countedCount += 1;
            if (row.diff === 0) {
                matchedCount += 1;
            } else if (row.diff > 0) {
                surplusCount += 1;
                totalSurplusQty += row.diff;
                totalSurplusValue += row.financialDiff;
            } else {
                shortageCount += 1;
                totalShortageQty += Math.abs(row.diff);
                totalShortageValue += Math.abs(row.financialDiff);
            }
        }

        const varianceCount = surplusCount + shortageCount;
        const netQtyDiff = totalSurplusQty - totalShortageQty;
        const netFinancialDiff = totalSurplusValue - totalShortageValue;
        const progressPct = items.length > 0 ? Math.round((countedCount / items.length) * 100) : 0;

        return {
            countedCount,
            matchedCount,
            uncountedCount,
            surplusCount,
            shortageCount,
            varianceCount,
            totalSurplusQty,
            totalShortageQty,
            netQtyDiff,
            totalSurplusValue,
            totalShortageValue,
            netFinancialDiff,
            totalBookValue,
            progressPct,
        };
    }, [evaluatedRows, items.length]);

    const varianceRows = useMemo(
        () => evaluatedRows.filter(r => r.isCounted && r.diff !== null && r.diff !== 0),
        [evaluatedRows]
    );

    const filteredRows = useMemo(() => {
        const q = searchTerm.trim().toLowerCase();
        return evaluatedRows.filter(row => {
            if (categoryFilter !== 'all' && row.item.category !== categoryFilter) {
                return false;
            }
            if (q) {
                const hay = `${row.item.name} ${row.item.sku} ${row.item.category} ${row.item.description}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            switch (varianceFilter) {
                case 'variance':
                    return row.isCounted && row.diff !== null && row.diff !== 0;
                case 'shortage':
                    return row.isCounted && row.diff !== null && row.diff < 0;
                case 'surplus':
                    return row.isCounted && row.diff !== null && row.diff > 0;
                case 'matched':
                    return row.isCounted && row.diff === 0;
                case 'uncounted':
                    return !row.isCounted;
                default:
                    return true;
            }
        });
    }, [evaluatedRows, searchTerm, categoryFilter, varianceFilter]);

    // Draft updaters
    const updateRowDraft = (itemId: string, patch: Partial<DraftEntry>) => {
        if (!selectedWarehouse) return;
        setDraftsByWarehouse(prev => {
            const whMap = { ...(prev[selectedWarehouse] || {}) };
            const current = whMap[itemId] || { raw: '' };
            const updated: DraftEntry = { ...current, ...patch };
            whMap[itemId] = updated;
            return { ...prev, [selectedWarehouse]: whMap };
        });
    };

    const removeRowDraft = (itemId: string) => {
        if (!selectedWarehouse) return;
        setDraftsByWarehouse(prev => {
            const whMap = { ...(prev[selectedWarehouse] || {}) };
            delete whMap[itemId];
            return { ...prev, [selectedWarehouse]: whMap };
        });
    };

    const handleRawInputChange = (itemId: string, rawVal: string) => {
        if (rawVal === '') {
            updateRowDraft(itemId, { raw: '' });
            return;
        }
        const cleaned = sanitizeWesternNumericDraft(rawVal, { allowDecimal: false, allowNegative: false });
        updateRowDraft(itemId, { raw: cleaned });
    };

    const handleStepCount = (itemId: string, recorded: number, delta: number) => {
        const draft = currentDrafts[itemId];
        const base =
            draft && draft.raw.trim() !== '' && !Number.isNaN(Number(draft.raw))
                ? Math.max(0, Math.floor(Number(draft.raw)))
                : recorded;
        const nextVal = Math.max(0, base + delta);
        updateRowDraft(itemId, { raw: String(nextVal) });
    };

    const handleMarkMatched = (itemId: string, recorded: number) => {
        updateRowDraft(itemId, { raw: String(recorded) });
    };

    const handleFillAllUncounted = () => {
        if (!selectedWarehouse) return;
        let filled = 0;
        setDraftsByWarehouse(prev => {
            const whMap = { ...(prev[selectedWarehouse] || {}) };
            for (const item of items) {
                const existing = whMap[item.id];
                if (!existing || existing.raw.trim() === '') {
                    const recorded = Math.max(0, Number(item.stock[selectedWarehouse] ?? 0));
                    whMap[item.id] = { raw: String(recorded), reason: existing?.reason };
                    filled += 1;
                }
            }
            return { ...prev, [selectedWarehouse]: whMap };
        });
        if (filled > 0) {
            showBanner('info', `تم اعتماد الرصيد الدفتري كعدّ فعلي لـ ${filled} صنف غير مجرود.`);
        } else {
            showBanner('info', 'جميع الأصناف في هذا المستودع مسجل لها عد فعلي بالفعل.');
        }
    };

    const handleClearWarehouseDrafts = () => {
        if (!selectedWarehouse) return;
        setDraftsByWarehouse(prev => {
            const next = { ...prev };
            delete next[selectedWarehouse];
            return next;
        });
        setIsClearConfirmOpen(false);
        showBanner('info', `تم تصفير مسودة الجرد لمستودع "${currentWarehouseObj?.name || ''}".`);
    };

    // Rapid Barcode / SKU Scanner
    const handleScannerSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const code = scanCode.trim().toLowerCase();
        if (!code || !selectedWarehouse) return;

        const matchedItem =
            items.find(i => i.sku.trim().toLowerCase() === code) ||
            items.find(i => i.name.trim().toLowerCase() === code);

        if (!matchedItem) {
            showBanner('error', `لم يتم العثور على صنف برمز SKU "${scanCode.trim()}".`);
            return;
        }

        const existingDraft = currentDrafts[matchedItem.id];
        const currentQty =
            existingDraft && existingDraft.raw.trim() !== '' && !Number.isNaN(Number(existingDraft.raw))
                ? Math.max(0, Math.floor(Number(existingDraft.raw)))
                : 0;
        const nextQty = currentQty + 1;
        updateRowDraft(matchedItem.id, { raw: String(nextQty) });
        setHighlightedItemId(matchedItem.id);
        setScanCode('');
        showBanner('success', `تم مسح "${matchedItem.name}" — العدد الفعلي الآن: ${nextQty}`);

        setTimeout(() => {
            setHighlightedItemId(prev => (prev === matchedItem.id ? null : prev));
        }, 2500);

        const rowEl = document.getElementById(`stocktaking-row-${matchedItem.id}`);
        rowEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        scannerInputRef.current?.focus();
    };

    // Single-row immediate reconciliation
    const handleSingleReconcile = (row: (typeof evaluatedRows)[number]) => {
        if (!selectedWarehouse) return;
        if (!row.isCounted || row.actual === null || row.diff === null) {
            showBanner('info', `يرجى إدخال العدد الفعلي للصنف "${row.item.name}" أولاً.`);
            return;
        }
        if (row.diff === 0) {
            showBanner('info', `الرصيد الدفتري للصنف "${row.item.name}" متطابق تماماً ولا توجد فروقات.`);
            return;
        }

        const refCode = getNextAdjustmentReference(transactions);
        const txType: 'إذن إضافة' | 'إذن صرف' = row.diff > 0 ? 'إذن إضافة' : 'إذن صرف';
        const qty = Math.abs(row.diff);
        const reasonText = row.reason?.trim() || 'تسوية جرد فردية';

        setItems(prev =>
            prev.map(i =>
                i.id === row.item.id
                    ? { ...i, stock: { ...i.stock, [selectedWarehouse]: row.actual! } }
                    : i
            )
        );

        const newTx: Transaction = {
            id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            date: new Date().toISOString(),
            type: txType,
            itemId: row.item.id,
            quantity: qty,
            warehouseId: selectedWarehouse,
            reference: refCode,
            performedBy: currentUserName?.trim() || undefined,
            notes: `تسوية جرد (${reasonText}) — الدفتري: ${row.recorded} ← الفعلي: ${row.actual}`,
        };

        setTransactions(prev => [newTx, ...prev]);
        // Update draft to reflect newly posted balance so table stays consistent
        updateRowDraft(row.item.id, { raw: String(row.actual), reason: '' });
        showBanner(
            'success',
            `تم اعتماد تسوية "${row.item.name}" بمرجع ${toArabicDigits(refCode)} (${row.diff > 0 ? `+${formatNum(row.diff)}` : formatNum(row.diff)}).`
        );
    };

    // Open Batch Modal
    const openBatchModal = () => {
        if (varianceRows.length === 0) {
            showBanner('info', 'لا توجد فروقات مسجلة لاعتمادها حالياً.');
            return;
        }
        setBatchReference(getNextAdjustmentReference(transactions));
        setBatchDate(new Date().toISOString().split('T')[0]);
        setBatchPerformedBy(currentUserName || '');
        setBatchReason(ADJUSTMENT_REASONS[0]);
        setBatchNotes('');
        setBatchError('');
        setIsBatchModalOpen(true);
    };

    const handleConfirmBatchReconcile = (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedWarehouse || varianceRows.length === 0) return;

        const refTrimmed = batchReference.trim() || getNextAdjustmentReference(transactions);
        const dateObj = batchDate ? new Date(`${batchDate}T12:00:00`) : new Date();
        const isoDate = Number.isNaN(dateObj.getTime()) ? new Date().toISOString() : dateObj.toISOString();
        const baseTimestamp = Date.now();

        // Update item balances in selected warehouse
        const targetActuals = new Map<string, number>();
        for (const row of varianceRows) {
            if (row.actual !== null) {
                targetActuals.set(row.item.id, row.actual);
            }
        }

        setItems(prev =>
            prev.map(i => {
                const nextActual = targetActuals.get(i.id);
                if (nextActual === undefined) return i;
                return {
                    ...i,
                    stock: { ...i.stock, [selectedWarehouse]: nextActual },
                };
            })
        );

        const newTxs: Transaction[] = varianceRows.map((row, idx) => {
            const diff = row.diff!;
            const txType: 'إذن إضافة' | 'إذن صرف' = diff > 0 ? 'إذن إضافة' : 'إذن صرف';
            const rowReason = row.reason?.trim() || batchReason;
            const extraNote = batchNotes.trim() ? ` | ${batchNotes.trim()}` : '';
            return {
                id: `t_${baseTimestamp}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
                date: isoDate,
                type: txType,
                itemId: row.item.id,
                quantity: Math.abs(diff),
                warehouseId: selectedWarehouse,
                reference: refTrimmed,
                performedBy: batchPerformedBy.trim() || undefined,
                notes: `تسوية جرد (${rowReason}) — الدفتري: ${row.recorded} ← الفعلي: ${row.actual}${extraNote}`,
            };
        });

        setTransactions(prev => [...newTxs, ...prev]);

        // Clear draft reasons & keep reconciled counts aligned cleanly
        setDraftsByWarehouse(prev => {
            const whMap = { ...(prev[selectedWarehouse] || {}) };
            for (const row of varianceRows) {
                if (row.actual !== null) {
                    whMap[row.item.id] = { raw: String(row.actual), reason: '' };
                }
            }
            return { ...prev, [selectedWarehouse]: whMap };
        });

        setIsBatchModalOpen(false);
        showBanner(
            'success',
            `تم اعتماد محضر التسوية الجماعي رقم ${refTrimmed} لعدد ${newTxs.length} صنف بنجاح.`
        );
    };

    // Export CSV (UTF-8 BOM)
    const handleExportCsv = () => {
        if (!selectedWarehouse || evaluatedRows.length === 0) return;

        const headers = [
            'SKU',
            'اسم الصنف',
            'التصنيف',
            'الرصيد الدفتري',
            'العد الفعلي',
            'الفرق',
            ...(canViewCosts ? [`تكلفة الوحدة (${currencySymbol})`, `الأثر المالي (${currencySymbol})`] : []),
            'الحالة',
            'السبب / الملاحظة',
        ];

        const escapeCell = (val: string | number) => {
            const s = String(val).replace(/"/g, '""');
            return `"${s}"`;
        };

        const lines = [
            headers.map(escapeCell).join(','),
            ...evaluatedRows.map(r => {
                const statusLabel = !r.isCounted
                    ? 'بانتظار الجرد'
                    : r.diff === 0
                    ? 'متطابق'
                    : r.diff! > 0
                    ? 'فائض / زيادة'
                    : 'عجز / نقص';
                return [
                    r.item.sku,
                    r.item.name,
                    r.item.category || 'عام',
                    r.recorded,
                    r.isCounted && r.actual !== null ? r.actual : '',
                    r.isCounted && r.diff !== null ? r.diff : '',
                    ...(canViewCosts ? [r.item.purchasePrice.toFixed(2), r.isCounted ? r.financialDiff.toFixed(2) : ''] : []),
                    statusLabel,
                    r.reason || '',
                ]
                    .map(escapeCell)
                    .join(',');
            }),
        ];

        const csvContent = '\uFEFF' + lines.join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        const safeWhName = (currentWarehouseObj?.code || currentWarehouseObj?.name || 'warehouse').replace(/[^\w\u0600-\u06FF-]+/g, '_');
        link.download = `stocktaking-${safeWhName}-${new Date().toISOString().split('T')[0]}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showBanner('success', 'تم تصدير ورقة الجرد المخزني بصيغة CSV بنجاح.');
    };

    const handleExportExcel = () => {
        if (!selectedWarehouse || evaluatedRows.length === 0) return;

        const headers = [
            'SKU',
            'اسم الصنف',
            'التصنيف',
            'الرصيد الدفتري',
            'العد الفعلي',
            'الفرق',
            ...(canViewCosts ? [`تكلفة الوحدة (${currencySymbol})`, `الأثر المالي (${currencySymbol})`] : []),
            'الحالة',
            'السبب / الملاحظة',
        ];

        const rows = evaluatedRows.map(r => {
            const statusLabel = !r.isCounted
                ? 'بانتظار الجرد'
                : r.diff === 0
                ? 'متطابق'
                : r.diff! > 0
                ? 'فائض / زيادة'
                : 'عجز / نقص';
            return [
                r.item.sku,
                r.item.name,
                r.item.category || 'عام',
                r.recorded,
                r.isCounted && r.actual !== null ? r.actual : '',
                r.isCounted && r.diff !== null ? r.diff : '',
                ...(canViewCosts
                    ? [
                          Math.round((r.item.purchasePrice + Number.EPSILON) * 100) / 100,
                          r.isCounted ? Math.round((r.financialDiff + Number.EPSILON) * 100) / 100 : '',
                      ]
                    : []),
                statusLabel,
                r.reason || '',
            ];
        });

        const safeWhName = (currentWarehouseObj?.code || currentWarehouseObj?.name || 'warehouse').replace(
            /[^\w\u0600-\u06FF-]+/g,
            '_'
        );
        exportTableToXlsx({
            fileName: `stocktaking-${safeWhName}-${new Date().toISOString().split('T')[0]}`,
            sheetName: 'الجرد المخزني',
            title: `ورقة الجرد المخزني — ${currentWarehouseObj?.name || ''}`,
            headers,
            rows,
        });
        showBanner('success', 'تم تصدير ورقة الجرد المخزني بصيغة Excel (.xlsx) بنجاح.');
    };

    // Stocktaking adjustment history derived from transactions
    const stocktakingHistory = useMemo(() => {
        const q = historySearch.trim().toLowerCase();
        return transactions
            .filter(isStocktakingTransaction)
            .filter(tx => {
                if (hasWarehouseScope && !permittedWarehouseIdsSet.has(tx.warehouseId)) {
                    return false;
                }
                if (historyWarehouseFilter !== 'all' && tx.warehouseId !== historyWarehouseFilter) {
                    return false;
                }
                if (q) {
                    const item = itemMap.get(tx.itemId);
                    const wh = warehouseMap.get(tx.warehouseId);
                    const hay = `${tx.reference || ''} ${tx.notes || ''} ${tx.performedBy || ''} ${item?.name || ''} ${item?.sku || ''} ${wh?.name || ''}`.toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                return true;
            })
            .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }, [transactions, hasWarehouseScope, permittedWarehouseIdsSet, historySearch, historyWarehouseFilter, itemMap, warehouseMap]);

    const historySummary = useMemo(() => {
        let totalAdded = 0;
        let totalDeducted = 0;
        let financialImpact = 0;
        for (const tx of stocktakingHistory) {
            const cost = itemMap.get(tx.itemId)?.purchasePrice ?? 0;
            if (tx.type === 'إذن إضافة') {
                totalAdded += tx.quantity;
                financialImpact += tx.quantity * cost;
            } else {
                totalDeducted += tx.quantity;
                financialImpact -= tx.quantity * cost;
            }
        }
        return { totalAdded, totalDeducted, financialImpact };
    }, [stocktakingHistory, itemMap]);

    const batchPreviewTransactions = useMemo(() => {
        if (!viewingBatchRef) return [];
        return transactions
            .filter(tx => (tx.reference || tx.id) === viewingBatchRef)
            .sort((a, b) => a.type.localeCompare(b.type, 'ar'));
    }, [transactions, viewingBatchRef]);

    const handleConfirmReverseTx = () => {
        if (!reversingTx) return;
        const targetItem = itemMap.get(reversingTx.itemId);
        const currentStockInWh = Math.max(0, Number(targetItem?.stock[reversingTx.warehouseId] ?? 0));
        if (reversingTx.type === 'إذن إضافة' && currentStockInWh < reversingTx.quantity) {
            const itemLabel = targetItem?.name || reversingTx.itemId;
            setReversingTx(null);
            showBanner(
                'error',
                `تعذر عكس تسوية "${itemLabel}" لأن الرصيد الحالي بالمستودع (${currentStockInWh}) أقل من الكمية المضافة (${reversingTx.quantity}).`
            );
            return;
        }

        const delta = reversingTx.type === 'إذن إضافة' ? -reversingTx.quantity : reversingTx.quantity;

        setItems(prev =>
            prev.map(i => {
                if (i.id !== reversingTx.itemId) return i;
                const currentQty = Math.max(0, Number(i.stock[reversingTx.warehouseId] ?? 0));
                return {
                    ...i,
                    stock: {
                        ...i.stock,
                        [reversingTx.warehouseId]: Math.max(0, currentQty + delta),
                    },
                };
            })
        );
        setTransactions(prev => prev.filter(tx => tx.id !== reversingTx.id));
        const itemName = targetItem?.name || reversingTx.itemId;
        setReversingTx(null);
        showBanner('success', `تم عكس تسوية الصنف "${itemName}" واستعادة الرصيد الدفتري السابق.`);
    };

    const filterTabs: { id: VarianceFilter; label: string; count: number }[] = [
        { id: 'all', label: 'الكل', count: evaluatedRows.length },
        { id: 'variance', label: 'يوجد فرق', count: metrics.varianceCount },
        { id: 'shortage', label: 'عجز', count: metrics.shortageCount },
        { id: 'surplus', label: 'زيادة', count: metrics.surplusCount },
        { id: 'matched', label: 'متطابق', count: metrics.matchedCount },
        { id: 'uncounted', label: 'بانتظار الجرد', count: metrics.uncountedCount },
    ];

    return (
        <div className="space-y-6">
            {/* Header & Primary Controls */}
            <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 no-print">
                <div>
                    <h2 className="text-3xl font-bold text-white">الجرد المخزني والتسويات</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        مطابقة الأرصدة الفعلية مع الدفترية، احتساب الأثر المالي للفروقات، واعتماد التسويات المخزنية.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 w-full xl:w-auto">
                    {activeTab === 'session' && (
                        <>
                            <select
                                id="stocktaking-warehouse-select"
                                value={selectedWarehouse}
                                onChange={e => setSelectedWarehouse(e.target.value)}
                                aria-label="اختر المستودع للجرد"
                                className="bg-gray-800 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 min-w-[210px]"
                            >
                                {permittedWarehouses.map(wh => (
                                    <option key={wh.id} value={wh.id}>
                                        {wh.name}
                                        {wh.isActive === false ? ' (متوقف)' : ''}
                                    </option>
                                ))}
                            </select>

                            <button
                                type="button"
                                onClick={() => requestOpenReport('inv_stocktaking', { warehouseId: selectedWarehouse || 'all' })}
                                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-sky-300 border border-gray-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <ChartBarIcon className="w-4 h-4" />
                                تقرير الفروقات والتسويات
                            </button>

                            <button
                                type="button"
                                onClick={handleExportExcel}
                                disabled={evaluatedRows.length === 0}
                                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                تصدير Excel
                            </button>

                            <button
                                type="button"
                                onClick={handleExportCsv}
                                disabled={evaluatedRows.length === 0}
                                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200 border border-gray-700 text-sm font-medium transition-colors whitespace-nowrap shrink-0"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                تصدير CSV
                            </button>

                            <button
                                type="button"
                                onClick={() => setIsPrintModalOpen(true)}
                                disabled={evaluatedRows.length === 0}
                                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200 border border-gray-700 text-sm font-medium transition-colors whitespace-nowrap shrink-0"
                            >
                                <PrinterIcon className="w-4 h-4" />
                                طباعة محضر الجرد
                            </button>

                            <button
                                type="button"
                                onClick={openBatchModal}
                                disabled={varianceRows.length === 0}
                                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold shadow-sm transition-colors whitespace-nowrap shrink-0"
                            >
                                <ClipboardDocumentCheckIcon className="w-4 h-4" />
                                اعتماد التسويات ({formatNum(varianceRows.length)})
                            </button>
                        </>
                    )}
                </div>
            </div>

            {/* Status Feedback Banner */}
            {statusBanner && (
                <div
                    className={`p-3.5 rounded-xl border text-sm flex items-center gap-2.5 no-print ${
                        statusBanner.type === 'success'
                            ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                            : statusBanner.type === 'error'
                            ? 'bg-red-950/50 border-red-500/40 text-red-300'
                            : 'bg-indigo-950/50 border-indigo-500/40 text-indigo-200'
                    }`}
                >
                    <CheckCircleIcon className="w-5 h-5 shrink-0" />
                    <span>{statusBanner.text}</span>
                </div>
            )}

            {/* Workspace Sub-Navigation Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-700/80 pb-3 no-print">
                <div className="flex items-center gap-1 p-1 bg-gray-800/90 rounded-lg border border-gray-700/70">
                    <button
                        type="button"
                        onClick={() => setActiveTab('session')}
                        className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'session'
                                ? 'bg-indigo-600 text-white'
                                : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        جلسة الجرد الحالية
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('history')}
                        className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'history'
                                ? 'bg-indigo-600 text-white'
                                : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        سجل التسويات الجردية ({formatNum(transactions.filter(isStocktakingTransaction).length)})
                    </button>
                </div>

                {activeTab === 'session' && currentWarehouseObj && (
                    <div className="flex items-center gap-2 text-xs text-gray-400">
                        <span>المستودع النشط:</span>
                        <span className="font-semibold text-gray-200">{currentWarehouseObj.name}</span>
                        <span aria-hidden="true">·</span>
                        <span>أمين المخزن: {currentWarehouseObj.manager || 'غير محدد'}</span>
                        {canViewCosts && (
                            <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                    القيمة الدفترية: {formatNum(metrics.totalBookValue, 2)} {currencySymbol}
                                </span>
                            </>
                        )}
                    </div>
                )}
            </div>

            {activeTab === 'session' ? (
                <>
                    {/* 4-Column KPI Summary Strip */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 no-print">
                        <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                            <p className="text-xs text-gray-400">نسبة إنجاز الجرد</p>
                            <div className="flex items-baseline justify-between mt-1.5">
                                <span className="text-2xl font-bold font-mono tabular-nums text-white">
                                    {formatNum(metrics.countedCount)} / {formatNum(items.length)}
                                </span>
                                <span className="text-sm font-mono tabular-nums text-indigo-300 font-semibold">
                                    {formatArabicPercent(metrics.progressPct, 0)}
                                </span>
                            </div>
                            <div className="mt-2.5 h-1.5 w-full rounded-full bg-gray-900 overflow-hidden">
                                <div
                                    className="h-full bg-indigo-500 transition-all duration-200"
                                    style={{ width: `${metrics.progressPct}%` }}
                                />
                            </div>
                        </div>

                        <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                            <p className="text-xs text-gray-400">أصناف بها فروقات</p>
                            <p className="text-2xl font-bold font-mono tabular-nums text-white mt-1.5">
                                {formatNum(metrics.varianceCount)}
                            </p>
                            <div className="flex items-center gap-2 text-xs text-gray-400 mt-1.5 font-mono tabular-nums">
                                <span className="text-emerald-400">{formatNum(metrics.surplusCount)} زيادة</span>
                                <span aria-hidden="true">·</span>
                                <span className="text-rose-400">{formatNum(metrics.shortageCount)} عجز</span>
                                <span aria-hidden="true">·</span>
                                <span>{formatNum(metrics.matchedCount)} مطابق</span>
                            </div>
                        </div>

                        <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                            <p className="text-xs text-gray-400">صافي فرق الكميات</p>
                            <p
                                className={`text-2xl font-bold font-mono tabular-nums mt-1.5 ${
                                    metrics.netQtyDiff > 0
                                        ? 'text-emerald-400'
                                        : metrics.netQtyDiff < 0
                                        ? 'text-rose-400'
                                        : 'text-gray-200'
                                }`}
                            >
                                {metrics.netQtyDiff > 0 ? `+${formatNum(metrics.netQtyDiff)}` : formatNum(metrics.netQtyDiff)}
                            </p>
                            <div className="flex items-center gap-2 text-xs text-gray-400 mt-1.5 font-mono tabular-nums">
                                <span className="text-emerald-400">+{formatNum(metrics.totalSurplusQty)} فائض</span>
                                <span aria-hidden="true">·</span>
                                <span className="text-rose-400">-{formatNum(metrics.totalShortageQty)} عجز</span>
                            </div>
                        </div>

                        {canViewCosts ? (
                            <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                                <p className="text-xs text-gray-400">الأثر المالي الصافي</p>
                                <p
                                    className={`text-2xl font-bold font-mono tabular-nums mt-1.5 ${
                                        metrics.netFinancialDiff > 0
                                            ? 'text-emerald-400'
                                            : metrics.netFinancialDiff < 0
                                            ? 'text-rose-400'
                                            : 'text-gray-200'
                                    }`}
                                >
                                    {metrics.netFinancialDiff > 0 ? '+' : ''}
                                    {formatNum(metrics.netFinancialDiff, 2)}{' '}
                                    <span className="text-sm font-sans font-normal text-gray-400">{currencySymbol}</span>
                                </p>
                                <div className="flex items-center gap-2 text-xs text-gray-400 mt-1.5 font-mono tabular-nums">
                                    <span className="text-emerald-400">+{formatNum(metrics.totalSurplusValue, 0)}</span>
                                    <span aria-hidden="true">/</span>
                                    <span className="text-rose-400">-{formatNum(metrics.totalShortageValue, 0)}</span>
                                </div>
                            </div>
                        ) : (
                            <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                                <p className="text-xs text-gray-400">أصناف بانتظار الجرد</p>
                                <p className="text-2xl font-bold font-mono tabular-nums text-amber-300 mt-1.5">
                                    {formatNum(metrics.uncountedCount)}
                                </p>
                                <div className="text-xs text-gray-400 mt-1.5 font-mono tabular-nums">
                                    تم عد {formatNum(metrics.countedCount)} من {formatNum(items.length)} صنف
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Rapid Scanner + Filters & Batch Utilities Bar */}
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 space-y-3 no-print">
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
                            {/* Rapid Barcode / SKU Scanner */}
                            <form onSubmit={handleScannerSubmit} className="lg:col-span-5 flex gap-2">
                                <div className="relative flex-1">
                                    <QrCodeIcon className="w-4 h-4 text-indigo-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                    <input
                                        ref={scannerInputRef}
                                        type="text"
                                        value={scanCode}
                                        onChange={e => setScanCode(e.target.value)}
                                        placeholder="مسح باركود / إدخال SKU للعد السريع (+١)..."
                                        className="w-full bg-gray-900/70 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm font-mono placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                                <button
                                    type="submit"
                                    disabled={!scanCode.trim() || !selectedWarehouse}
                                    className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
                                >
                                    عد +١
                                </button>
                            </form>

                            {/* Search by Item Name or SKU */}
                            <div className="lg:col-span-4 relative">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    value={searchTerm}
                                    onChange={e => setSearchTerm(e.target.value)}
                                    placeholder="بحث في الأصناف بالاسم أو SKU..."
                                    className="w-full bg-gray-900/70 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                />
                            </div>

                            {/* Category Filter */}
                            <div className="lg:col-span-3">
                                <select
                                    value={categoryFilter}
                                    onChange={e => setCategoryFilter(e.target.value)}
                                    aria-label="تصفية حسب التصنيف"
                                    className="w-full bg-gray-900/70 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="all">كل التصنيفات</option>
                                    {categories.map(cat => (
                                        <option key={cat} value={cat}>
                                            {cat}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-gray-700/60">
                            {/* Segmented Variance Filter Buttons */}
                            <div className="flex flex-wrap items-center gap-1 p-1 bg-gray-900/70 rounded-lg border border-gray-700/60">
                                {filterTabs.map(tab => (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => setVarianceFilter(tab.id)}
                                        className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                            varianceFilter === tab.id
                                                ? 'bg-indigo-600 text-white'
                                                : 'text-gray-400 hover:text-white'
                                        }`}
                                    >
                                        {tab.label} ({formatNum(tab.count)})
                                    </button>
                                ))}
                            </div>

                            {/* Draft Quick Utilities */}
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={handleFillAllUncounted}
                                    disabled={metrics.uncountedCount === 0}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-700/80 hover:bg-gray-700 disabled:opacity-40 text-gray-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                                >
                                    <CheckCircleIcon className="w-3.5 h-3.5 text-emerald-400" />
                                    مطابقة غير المجرود للدفتري
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setIsClearConfirmOpen(true)}
                                    disabled={Object.keys(currentDrafts).length === 0}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-700/80 hover:bg-red-900/60 disabled:opacity-40 text-gray-300 hover:text-red-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                                >
                                    <ArrowPathIcon className="w-3.5 h-3.5" />
                                    تصفير المسودة
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Main Stocktaking Count Table */}
                    {permittedWarehouses.length === 0 ? (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 p-12 text-center">
                            <p className="text-gray-300 font-semibold">لا توجد مستودعات مسجلة بعد.</p>
                            <p className="text-gray-400 text-sm mt-1">أضف مستودعاً أولاً لتتمكن من بدء جلسات الجرد المخزني.</p>
                        </div>
                    ) : filteredRows.length === 0 ? (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 p-12 text-center space-y-3">
                            <p className="text-gray-300 font-semibold">لا توجد أصناف تطابق معايير البحث أو التصفية الحالية.</p>
                            <button
                                type="button"
                                onClick={() => {
                                    setSearchTerm('');
                                    setCategoryFilter('all');
                                    setVarianceFilter('all');
                                }}
                                className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                            >
                                عرض جميع الأصناف
                            </button>
                        </div>
                    ) : (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden no-print">
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                                        <tr>
                                            <th className="py-3.5 px-4 font-medium">الصنف و SKU</th>
                                            <th className="py-3.5 px-4 font-medium text-center">الرصيد الدفتري</th>
                                            <th className="py-3.5 px-4 font-medium text-center">العد الفعلي (الجرد)</th>
                                            <th className="py-3.5 px-4 font-medium text-center">
                                                {canViewCosts ? 'الفرق (كمية / قيمة)' : 'الفرق (كمية)'}
                                            </th>
                                            <th className="py-3.5 px-4 font-medium">ملاحظة / سبب</th>
                                            <th className="py-3.5 px-4 font-medium text-center">الإجراء</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {filteredRows.map(row => {
                                            const isHighlighted = highlightedItemId === row.item.id;
                                            return (
                                                <tr
                                                    id={`stocktaking-row-${row.item.id}`}
                                                    key={row.item.id}
                                                    className={`transition-colors ${
                                                        isHighlighted
                                                            ? 'bg-indigo-950/60'
                                                            : row.isCounted && row.diff !== null && row.diff < 0
                                                            ? 'bg-rose-950/15 hover:bg-rose-950/25'
                                                            : row.isCounted && row.diff !== null && row.diff > 0
                                                            ? 'bg-emerald-950/15 hover:bg-emerald-950/25'
                                                            : 'hover:bg-gray-700/30'
                                                    }`}
                                                >
                                                    <td className="py-3 px-4">
                                                        <div className="font-semibold text-white">{row.item.name}</div>
                                                        <div className="flex items-center gap-2 text-xs text-gray-400 mt-0.5">
                                                            <span className="font-mono tabular-nums text-indigo-300">{toArabicDigits(row.item.sku)}</span>
                                                            <span aria-hidden="true">·</span>
                                                            <span>{row.item.category || 'عام'}</span>
                                                            {canViewCosts && (
                                                                <>
                                                                    <span aria-hidden="true">·</span>
                                                                    <span className="font-mono tabular-nums">
                                                                        التكلفة: {formatNum(row.item.purchasePrice, 2)} {currencySymbol}
                                                                    </span>
                                                                </>
                                                            )}
                                                        </div>
                                                    </td>

                                                    <td className="py-3 px-4 text-center font-mono tabular-nums font-bold text-gray-200">
                                                        {formatNum(row.recorded)}
                                                    </td>

                                                    <td className="py-3 px-4">
                                                        <div className="flex items-center justify-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={() => handleStepCount(row.item.id, row.recorded, -1)}
                                                                className="w-8 h-8 rounded-lg bg-gray-700 hover:bg-gray-600 text-white font-mono font-bold transition-colors"
                                                                aria-label={`إنقاص ${row.item.name}`}
                                                            >
                                                                -
                                                            </button>
                                                            <ArabicNumberInput
                                                                allowDecimal={false}
                                                                min={0}
                                                                step={1}
                                                                allowEmpty={true}
                                                                value={row.draftRaw}
                                                                placeholder={toArabicDigits(row.recorded)}
                                                                onTextChange={val => handleRawInputChange(row.item.id, val)}
                                                                aria-label={`العد الفعلي لصنف ${row.item.name}`}
                                                                className={`w-24 px-2.5 py-1.5 rounded-lg border text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                                                                    row.isCounted
                                                                        ? 'bg-gray-900/90 border-indigo-500/50 text-white font-semibold'
                                                                        : 'bg-gray-700/70 border-gray-600 text-gray-200 placeholder:text-gray-400'
                                                                }`}
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() => handleStepCount(row.item.id, row.recorded, 1)}
                                                                className="w-8 h-8 rounded-lg bg-gray-700 hover:bg-gray-600 text-white font-mono font-bold transition-colors"
                                                                aria-label={`زيادة ${row.item.name}`}
                                                            >
                                                                +
                                                            </button>
                                                        </div>
                                                    </td>

                                                    <td className="py-3 px-4 text-center">
                                                        {!row.isCounted || row.diff === null ? (
                                                            <span className="text-xs text-gray-500">بانتظار الجرد</span>
                                                        ) : row.diff === 0 ? (
                                                            <span className="text-xs font-semibold text-emerald-400">
                                                                متطابق (٠)
                                                            </span>
                                                        ) : (
                                                            <div>
                                                                <div
                                                                    className={`font-mono tabular-nums font-bold ${
                                                                        row.diff > 0 ? 'text-emerald-400' : 'text-rose-400'
                                                                    }`}
                                                                >
                                                                    {row.diff > 0 ? `+${formatNum(row.diff)}` : formatNum(row.diff)}
                                                                </div>
                                                                {canViewCosts && (
                                                                    <div
                                                                        className={`text-xs font-mono tabular-nums ${
                                                                            row.financialDiff > 0 ? 'text-emerald-300/80' : 'text-rose-300/80'
                                                                        }`}
                                                                    >
                                                                        {row.financialDiff > 0 ? '+' : ''}
                                                                        {formatNum(row.financialDiff, 2)} {currencySymbol}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )}
                                                    </td>

                                                    <td className="py-3 px-4">
                                                        <input
                                                            type="text"
                                                            value={row.reason}
                                                            onChange={e => updateRowDraft(row.item.id, { reason: e.target.value })}
                                                            placeholder="سبب الفرق أو ملاحظة..."
                                                            className="w-44 bg-gray-900/50 text-gray-200 px-2.5 py-1.5 rounded-lg border border-gray-700/80 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                                        />
                                                    </td>

                                                    <td className="py-3 px-4">
                                                        <div className="flex items-center justify-center gap-1.5">
                                                            {!row.isCounted ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleMarkMatched(row.item.id, row.recorded)}
                                                                    className="px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-emerald-700/80 text-gray-200 hover:text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                                                                >
                                                                    تأكيد المطابقة
                                                                </button>
                                                            ) : row.diff !== 0 ? (
                                                                <>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleSingleReconcile(row)}
                                                                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                                                    >
                                                                        اعتماد منفرد
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => removeRowDraft(row.item.id)}
                                                                        className="px-2.5 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-gray-300 text-xs transition-colors whitespace-nowrap shrink-0"
                                                                        title="إلغاء المسودة لهذا الصنف"
                                                                    >
                                                                        تراجع
                                                                    </button>
                                                                </>
                                                            ) : (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => removeRowDraft(row.item.id)}
                                                                    className="px-2.5 py-1.5 rounded-lg bg-gray-700/70 hover:bg-gray-600 text-gray-300 text-xs transition-colors whitespace-nowrap shrink-0"
                                                                >
                                                                    إعادة عد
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
                </>
            ) : (
                /* Tab 2: Stocktaking Adjustment History */
                <div className="space-y-4">
                    {/* History Summary Metrics */}
                    <div
                        className={`grid grid-cols-1 ${
                            canViewCosts ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                        } gap-4 no-print`}
                    >
                        <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                            <p className="text-xs text-gray-400">إجمالي قيود التسوية</p>
                            <p className="text-2xl font-bold font-mono tabular-nums text-white mt-1">
                                {formatNum(stocktakingHistory.length)}
                            </p>
                        </div>
                        <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                            <p className="text-xs text-gray-400">إجمالي الزيادة مقابل العجز</p>
                            <div className="flex items-baseline gap-3 mt-1 font-mono tabular-nums">
                                <span className="text-xl font-bold text-emerald-400">
                                    +{formatNum(historySummary.totalAdded)}
                                </span>
                                <span className="text-gray-500">/</span>
                                <span className="text-xl font-bold text-rose-400">
                                    -{formatNum(historySummary.totalDeducted)}
                                </span>
                            </div>
                        </div>
                        {canViewCosts && (
                            <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                                <p className="text-xs text-gray-400">صافي الأثر المالي المسجل</p>
                                <p
                                    className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                                        historySummary.financialImpact >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                    }`}
                                >
                                    {historySummary.financialImpact > 0 ? '+' : ''}
                                    {formatNum(historySummary.financialImpact, 2)}{' '}
                                    <span className="text-sm font-sans font-normal text-gray-400">{currencySymbol}</span>
                                </p>
                            </div>
                        )}
                    </div>

                    {/* History Filters */}
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 grid grid-cols-1 md:grid-cols-12 gap-3 no-print">
                        <div className="md:col-span-7 relative">
                            <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                value={historySearch}
                                onChange={e => setHistorySearch(e.target.value)}
                                placeholder="بحث برقم المحضر (ADJ-...)، اسم الصنف، SKU، أو القائم بالجرد..."
                                className="w-full bg-gray-900/70 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                        <div className="md:col-span-5">
                            <select
                                value={historyWarehouseFilter}
                                onChange={e => setHistoryWarehouseFilter(e.target.value)}
                                className="w-full bg-gray-900/70 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                <option value="all">كل المستودعات</option>
                                {permittedWarehouses.map(wh => (
                                    <option key={wh.id} value={wh.id}>
                                        {wh.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {stocktakingHistory.length === 0 ? (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 p-12 text-center space-y-3">
                            <p className="text-gray-300 font-semibold">لا توجد تسويات جردية مسجلة حتى الآن.</p>
                            <p className="text-gray-400 text-sm">
                                عند اعتماد فروقات الجرد في جلسة الجرد الحالية ستظهر كافة المحاضر والتفاصيل هنا.
                            </p>
                            <button
                                type="button"
                                onClick={() => setActiveTab('session')}
                                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                            >
                                الانتقال لجلسة الجرد
                            </button>
                        </div>
                    ) : (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden no-print">
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                                        <tr>
                                            <th className="py-3.5 px-4 font-medium">التاريخ</th>
                                            <th className="py-3.5 px-4 font-medium">المرجع</th>
                                            <th className="py-3.5 px-4 font-medium">الصنف</th>
                                            <th className="py-3.5 px-4 font-medium">المستودع</th>
                                            <th className="py-3.5 px-4 font-medium text-center">التسوية</th>
                                            {canViewCosts && (
                                                <th className="py-3.5 px-4 font-medium text-left">الأثر المالي</th>
                                            )}
                                            <th className="py-3.5 px-4 font-medium">التفاصيل والسبب</th>
                                            <th className="py-3.5 px-4 font-medium text-center">إجراءات</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {stocktakingHistory.map(tx => {
                                            const item = itemMap.get(tx.itemId);
                                            const wh = warehouseMap.get(tx.warehouseId);
                                            const isSurplus = tx.type === 'إذن إضافة';
                                            const value = tx.quantity * (item?.purchasePrice ?? 0);
                                            return (
                                                <tr key={tx.id} className="hover:bg-gray-700/30 transition-colors">
                                                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-gray-300 whitespace-nowrap">
                                                        {toArabicDigits(new Date(tx.date).toLocaleDateString('ar-EG-u-nu-arab'))}
                                                    </td>
                                                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-indigo-300 font-semibold whitespace-nowrap">
                                                        {toArabicDigits(tx.reference || tx.id)}
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        <div className="font-medium text-white">{item?.name || 'صنف محذوف'}</div>
                                                        <div className="text-xs font-mono tabular-nums text-gray-400">{item?.sku ? toArabicDigits(item.sku) : '—'}</div>
                                                    </td>
                                                    <td className="py-3 px-4 text-gray-300 text-xs whitespace-nowrap">
                                                        {wh?.name || tx.warehouseId}
                                                    </td>
                                                    <td className="py-3 px-4 text-center font-mono tabular-nums font-bold whitespace-nowrap">
                                                        <span className={isSurplus ? 'text-emerald-400' : 'text-rose-400'}>
                                                            {isSurplus ? `+${formatNum(tx.quantity)} زيادة` : `-${formatNum(tx.quantity)} عجز`}
                                                        </span>
                                                    </td>
                                                    {canViewCosts && (
                                                        <td className="py-3 px-4 text-left font-mono tabular-nums whitespace-nowrap">
                                                            <span className={isSurplus ? 'text-emerald-400' : 'text-rose-400'}>
                                                                {isSurplus ? '+' : '-'}
                                                                {formatNum(value, 2)} {currencySymbol}
                                                            </span>
                                                        </td>
                                                    )}
                                                    <td className="py-3 px-4 text-xs text-gray-400 max-w-xs">
                                                        <div>{tx.notes || '—'}</div>
                                                        {tx.performedBy && (
                                                            <div className="text-gray-500 mt-0.5">بواسطة: {tx.performedBy}</div>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        <div className="flex items-center justify-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={() => setViewingBatchRef(tx.reference || tx.id)}
                                                                className="p-1.5 rounded-lg bg-gray-700/80 hover:bg-indigo-600 text-gray-200 hover:text-white transition-colors"
                                                                title="معاينة محضر التسوية"
                                                            >
                                                                <EyeIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setReversingTx(tx)}
                                                                className="p-1.5 rounded-lg bg-gray-700/80 hover:bg-red-600 text-gray-200 hover:text-white transition-colors"
                                                                title="عكس وحذف التسوية"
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
                        </div>
                    )}
                </div>
            )}

            {/* Modal 1: Batch Reconciliation Review & Confirm */}
            <Modal
                isOpen={isBatchModalOpen}
                onClose={() => setIsBatchModalOpen(false)}
                title="اعتماد محضر التسوية الجردية الجماعي"
                subtitle={`المستودع: ${currentWarehouseObj?.name || '—'} · عدد الأصناف المتغيرة: ${formatNum(varianceRows.length)}`}
                size="lg"
            >
                <form onSubmit={handleConfirmBatchReconcile} className="space-y-5">
                    {batchError && (
                        <div className="p-3 rounded-lg bg-red-950/50 border border-red-500/40 text-red-300 text-sm">
                            {batchError}
                        </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                        <div>
                            <label className="block text-xs text-gray-400 mb-1.5">رقم مرجع المحضر</label>
                            <input
                                type="text"
                                value={batchReference}
                                onChange={e => setBatchReference(e.target.value)}
                                required
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                        <div>
                            <label className="block text-xs text-gray-400 mb-1.5">تاريخ التسوية</label>
                            <input
                                type="date"
                                value={batchDate}
                                onChange={e => setBatchDate(e.target.value)}
                                required
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                        <div>
                            <label className="block text-xs text-gray-400 mb-1.5">سبب التسوية الافتراضي</label>
                            <select
                                value={batchReason}
                                onChange={e => setBatchReason(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                {ADJUSTMENT_REASONS.map(r => (
                                    <option key={r} value={r}>
                                        {r}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs text-gray-400 mb-1.5">القائم بالجرد / المراجع</label>
                            <input
                                type="text"
                                value={batchPerformedBy}
                                onChange={e => setBatchPerformedBy(e.target.value)}
                                placeholder="اسم أمين المخزن أو اللجنة"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs text-gray-400 mb-1.5">ملاحظات عامة على المحضر</label>
                        <input
                            type="text"
                            value={batchNotes}
                            onChange={e => setBatchNotes(e.target.value)}
                            placeholder="أي تفاصيل إضافية تُرفق بكل قيود هذه التسوية..."
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                    </div>

                    {/* Variance Impact Summary */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-lg bg-gray-900/60 border border-gray-700/80 text-xs">
                        <div>
                            <span className="text-gray-400 block">إجمالي الزيادات (+)</span>
                            <span className="font-mono tabular-nums font-bold text-emerald-400 text-sm mt-0.5 block">
                                +{formatNum(metrics.totalSurplusQty)} وحدة
                                {canViewCosts ? ` (${formatNum(metrics.totalSurplusValue, 2)} ${currencySymbol})` : ''}
                            </span>
                        </div>
                        <div>
                            <span className="text-gray-400 block">إجمالي العجز (-)</span>
                            <span className="font-mono tabular-nums font-bold text-rose-400 text-sm mt-0.5 block">
                                -{formatNum(metrics.totalShortageQty)} وحدة
                                {canViewCosts ? ` (${formatNum(metrics.totalShortageValue, 2)} ${currencySymbol})` : ''}
                            </span>
                        </div>
                        {canViewCosts ? (
                            <div>
                                <span className="text-gray-400 block">صافي الأثر المالي</span>
                                <span
                                    className={`font-mono tabular-nums font-bold text-sm mt-0.5 block ${
                                        metrics.netFinancialDiff >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                    }`}
                                >
                                    {metrics.netFinancialDiff > 0 ? '+' : ''}
                                    {formatNum(metrics.netFinancialDiff, 2)} {currencySymbol}
                                </span>
                            </div>
                        ) : (
                            <div>
                                <span className="text-gray-400 block">صافي فرق الوحدات</span>
                                <span
                                    className={`font-mono tabular-nums font-bold text-sm mt-0.5 block ${
                                        metrics.netQtyDiff >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                    }`}
                                >
                                    {metrics.netQtyDiff > 0 ? '+' : ''}
                                    {formatNum(metrics.netQtyDiff)} وحدة
                                </span>
                            </div>
                        )}
                    </div>

                    {/* Variance Preview Table */}
                    <div className="overflow-x-auto max-h-64 rounded-lg border border-gray-700/80">
                        <table className="w-full text-right text-xs">
                            <thead className="bg-gray-900 text-gray-400 sticky top-0">
                                <tr>
                                    <th className="py-2.5 px-3 font-medium">الصنف</th>
                                    <th className="py-2.5 px-3 font-medium text-center">الدفتري</th>
                                    <th className="py-2.5 px-3 font-medium text-center">الفعلي</th>
                                    <th className="py-2.5 px-3 font-medium text-center">الفرق</th>
                                    {canViewCosts && (
                                        <th className="py-2.5 px-3 font-medium text-left">الأثر المالي</th>
                                    )}
                                    <th className="py-2.5 px-3 font-medium">السبب</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-700/70">
                                {varianceRows.map(r => (
                                    <tr key={r.item.id}>
                                        <td className="py-2 px-3">
                                            <div className="font-semibold text-white">{r.item.name}</div>
                                            <div className="font-mono tabular-nums text-gray-400">{toArabicDigits(r.item.sku)}</div>
                                        </td>
                                        <td className="py-2 px-3 text-center font-mono tabular-nums text-gray-300">
                                            {formatNum(r.recorded)}
                                        </td>
                                        <td className="py-2 px-3 text-center font-mono tabular-nums font-semibold text-white">
                                            {formatNum(r.actual!)}
                                        </td>
                                        <td
                                            className={`py-2 px-3 text-center font-mono tabular-nums font-bold ${
                                                r.diff! > 0 ? 'text-emerald-400' : 'text-rose-400'
                                            }`}
                                        >
                                            {r.diff! > 0 ? `+${formatNum(r.diff!)}` : formatNum(r.diff!)}
                                        </td>
                                        {canViewCosts && (
                                            <td
                                                className={`py-2 px-3 text-left font-mono tabular-nums ${
                                                    r.financialDiff > 0 ? 'text-emerald-400' : 'text-rose-400'
                                                }`}
                                            >
                                                {r.financialDiff > 0 ? '+' : ''}
                                                {formatNum(r.financialDiff, 2)} {currencySymbol}
                                            </td>
                                        )}
                                        <td className="py-2 px-3 text-gray-300">{r.reason || batchReason}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700/80">
                        <button
                            type="button"
                            onClick={() => setIsBatchModalOpen(false)}
                            className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                        >
                            تأكيد واعتماد جميع التسويات ({formatNum(varianceRows.length)})
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Modal 2: Printable Stocktaking Count Sheet / Variance Report */}
            <Modal
                isOpen={isPrintModalOpen}
                onClose={() => setIsPrintModalOpen(false)}
                title="معاينة وطباعة محضر الجرد المخزني"
                size="xl"
            >
                <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 no-print pb-3 border-b border-gray-700/80">
                        <div className="flex items-center gap-1 p-1 bg-gray-900 rounded-lg border border-gray-700/70">
                            <button
                                type="button"
                                onClick={() => setPrintMode('variance')}
                                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                    printMode === 'variance'
                                        ? 'bg-indigo-600 text-white'
                                        : 'text-gray-400 hover:text-white'
                                }`}
                            >
                                محضر الجرد والفروقات الحالي
                            </button>
                            <button
                                type="button"
                                onClick={() => setPrintMode('blank')}
                                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                    printMode === 'blank'
                                        ? 'bg-indigo-600 text-white'
                                        : 'text-gray-400 hover:text-white'
                                }`}
                            >
                                نموذج جرد ورقي فارغ (للعد الميداني)
                            </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setIsPrintModalOpen(false)}
                                className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                            >
                                إغلاق
                            </button>
                            <button
                                type="button"
                                onClick={() =>
                                    setStudioPrintState({
                                        open: true,
                                        autoPrint: !resolvePrintSettings(settings).showPreviewBeforePrint,
                                        source: 'sheet',
                                    })
                                }
                                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                            >
                                <PrinterIcon className="w-4 h-4" />
                                معاينة احترافية وطباعة / PDF
                            </button>
                            <button
                                type="button"
                                onClick={() => setStudioPrintState({ open: true, autoPrint: true, source: 'sheet' })}
                                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 border border-indigo-500/40 text-indigo-300 text-sm font-semibold"
                            >
                                <PrinterIcon className="w-4 h-4" />
                                طباعة مباشرة
                            </button>
                        </div>
                    </div>

                    <div className="bg-gray-900/50 print:bg-white p-6 rounded-xl border border-gray-700 print:border-gray-300 space-y-5">
                        <div className="flex flex-wrap justify-between items-start gap-4 border-b border-gray-700 print:border-gray-300 pb-4">
                            <div>
                                <p className="text-xs text-gray-400 print:text-gray-600">{companyName}</p>
                                <h3 className="text-xl font-bold text-white print:text-gray-900 mt-1">
                                    {printMode === 'blank' ? 'استمارة جرد مخزني ميداني' : 'محضر الجرد المخزني ومقارنة الفروقات'}
                                </h3>
                                <p className="text-xs text-gray-400 print:text-gray-600 mt-1">
                                    المستودع: {currentWarehouseObj?.name || '—'} · تاريخ الطباعة: {toArabicDigits(new Date().toLocaleDateString('ar-EG-u-nu-arab'))}
                                </p>
                            </div>
                            <div className="text-left text-xs text-gray-300 print:text-gray-800 space-y-1">
                                <div>عدد الأصناف: <span className="font-mono font-bold">{formatNum(evaluatedRows.length)}</span></div>
                                {canViewCosts && (
                                    <div>القيمة الدفترية: <span className="font-mono font-bold">{formatNum(metrics.totalBookValue, 2)} {currencySymbol}</span></div>
                                )}
                                {canViewCosts && printMode === 'variance' && (
                                    <div>صافي الأثر المالي: <span className="font-mono font-bold">{formatNum(metrics.netFinancialDiff, 2)} {currencySymbol}</span></div>
                                )}
                            </div>
                        </div>

                        <div className="overflow-x-auto">
                            <table className="w-full text-right text-xs border-collapse">
                                <thead className="bg-gray-800 print:bg-gray-100 text-gray-300 print:text-gray-800 border-b border-gray-700 print:border-gray-300">
                                    <tr>
                                        <th className="py-2.5 px-3 text-center w-10">#</th>
                                        <th className="py-2.5 px-3">SKU</th>
                                        <th className="py-2.5 px-3">الصنف</th>
                                        <th className="py-2.5 px-3 text-center">الرصيد الدفتري</th>
                                        <th className="py-2.5 px-3 text-center">العد الفعلي</th>
                                        {printMode === 'variance' && (
                                            <>
                                                <th className="py-2.5 px-3 text-center">الفرق</th>
                                                {canViewCosts && <th className="py-2.5 px-3 text-left">الأثر المالي</th>}
                                            </>
                                        )}
                                        <th className="py-2.5 px-3">ملاحظات الجرد</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700 print:divide-gray-300">
                                    {evaluatedRows.map((r, idx) => (
                                        <tr key={r.item.id}>
                                            <td className="py-2.5 px-3 text-center font-mono tabular-nums text-gray-400 print:text-gray-700">
                                                {formatNum(idx + 1)}
                                            </td>
                                            <td className="py-2.5 px-3 font-mono tabular-nums text-indigo-300 print:text-gray-800">
                                                {toArabicDigits(r.item.sku)}
                                            </td>
                                            <td className="py-2.5 px-3 font-semibold text-white print:text-gray-900">
                                                {r.item.name}
                                            </td>
                                            <td className="py-2.5 px-3 text-center font-mono tabular-nums text-gray-200 print:text-gray-900">
                                                {formatNum(r.recorded)}
                                            </td>
                                            <td className="py-2.5 px-3 text-center font-mono tabular-nums text-white print:text-gray-900">
                                                {printMode === 'blank' ? '________' : r.isCounted ? formatNum(r.actual!) : '—'}
                                            </td>
                                            {printMode === 'variance' && (
                                                <>
                                                    <td className="py-2.5 px-3 text-center font-mono tabular-nums text-gray-200 print:text-gray-900">
                                                        {r.isCounted && r.diff !== null
                                                            ? r.diff > 0
                                                                ? `+${formatNum(r.diff)}`
                                                                : formatNum(r.diff)
                                                            : '—'}
                                                    </td>
                                                    {canViewCosts && (
                                                        <td className="py-2.5 px-3 text-left font-mono tabular-nums text-gray-200 print:text-gray-900">
                                                            {r.isCounted ? `${formatNum(r.financialDiff, 2)} ${currencySymbol}` : '—'}
                                                        </td>
                                                    )}
                                                </>
                                            )}
                                            <td className="py-2.5 px-3 text-gray-400 print:text-gray-700">
                                                {printMode === 'blank' ? '' : r.reason || ''}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        <div className="grid grid-cols-3 gap-6 pt-10 text-xs text-gray-400 print:text-gray-800">
                            <div className="border-t border-gray-600 print:border-gray-400 pt-2 text-center">توقيع أمين المخزن</div>
                            <div className="border-t border-gray-600 print:border-gray-400 pt-2 text-center">توقيع لجنة الجرد</div>
                            <div className="border-t border-gray-600 print:border-gray-400 pt-2 text-center">اعتماد الإدارة المالية</div>
                        </div>
                    </div>
                </div>
            </Modal>

            {/* Modal 3: Historical Adjustment Batch Preview */}
            <Modal
                isOpen={!!viewingBatchRef && batchPreviewTransactions.length > 0}
                onClose={() => setViewingBatchRef(null)}
                title={`تفاصيل محضر التسوية: ${toArabicDigits(viewingBatchRef || '')}`}
                size="lg"
            >
                {batchPreviewTransactions.length > 0 && (() => {
                    const first = batchPreviewTransactions[0];
                    const wh = warehouseMap.get(first.warehouseId);
                    return (
                        <div className="space-y-4">
                            <div className="bg-gray-900/50 print:bg-white p-5 rounded-xl border border-gray-700 print:border-gray-300 space-y-4">
                                <div className="flex justify-between items-start border-b border-gray-700 print:border-gray-300 pb-3">
                                    <div>
                                        <p className="text-xs text-gray-400 print:text-gray-600">{companyName}</p>
                                        <h4 className="text-lg font-bold text-white print:text-gray-900 mt-0.5">
                                            محضر تسوية مخزنية ({toArabicDigits(viewingBatchRef)})
                                        </h4>
                                    </div>
                                    <div className="text-left text-xs text-gray-300 print:text-gray-700 space-y-1">
                                        <div>التاريخ: {toArabicDigits(new Date(first.date).toLocaleDateString('ar-EG-u-nu-arab'))}</div>
                                        <div>المستودع: {wh?.name || first.warehouseId}</div>
                                        {first.performedBy && <div>القائم بالجرد: {first.performedBy}</div>}
                                    </div>
                                </div>

                                <div className="overflow-x-auto">
                                    <table className="w-full text-right text-xs">
                                        <thead className="bg-gray-800 print:bg-gray-100 text-gray-400 print:text-gray-700">
                                            <tr>
                                                <th className="py-2 px-3">الصنف</th>
                                                <th className="py-2 px-3 text-center">نوع التسوية</th>
                                                <th className="py-2 px-3 text-center">الكمية</th>
                                                {canViewCosts && <th className="py-2 px-3 text-left">الأثر المالي</th>}
                                                <th className="py-2 px-3">البيان</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-700 print:divide-gray-300">
                                            {batchPreviewTransactions.map(tx => {
                                                const item = itemMap.get(tx.itemId);
                                                const isSurplus = tx.type === 'إذن إضافة';
                                                const val = tx.quantity * (item?.purchasePrice ?? 0);
                                                return (
                                                    <tr key={tx.id}>
                                                        <td className="py-2 px-3 font-medium text-white print:text-gray-900">
                                                            {item?.name || 'صنف محذوف'}
                                                            <div className="font-mono tabular-nums text-gray-400 print:text-gray-600">{item?.sku ? toArabicDigits(item.sku) : ''}</div>
                                                        </td>
                                                        <td className="py-2 px-3 text-center font-semibold">
                                                            <span className={isSurplus ? 'text-emerald-400 print:text-gray-900' : 'text-rose-400 print:text-gray-900'}>
                                                                {isSurplus ? 'إضافة فائض' : 'صرف عجز'}
                                                            </span>
                                                        </td>
                                                        <td className="py-2 px-3 text-center font-mono tabular-nums font-bold text-white print:text-gray-900">
                                                            {isSurplus ? `+${formatNum(tx.quantity)}` : `-${formatNum(tx.quantity)}`}
                                                        </td>
                                                        {canViewCosts && (
                                                            <td className="py-2 px-3 text-left font-mono tabular-nums text-gray-200 print:text-gray-900">
                                                                {isSurplus ? '+' : '-'}
                                                                {formatNum(val, 2)} {currencySymbol}
                                                            </td>
                                                        )}
                                                        <td className="py-2 px-3 text-gray-300 print:text-gray-700">{tx.notes || '—'}</td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            <div className="flex flex-wrap justify-end gap-2.5 no-print">
                                <button
                                    type="button"
                                    onClick={() => setViewingBatchRef(null)}
                                    className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                >
                                    إغلاق
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setStudioPrintState({
                                            open: true,
                                            autoPrint: !resolvePrintSettings(settings).showPreviewBeforePrint,
                                            source: 'batch',
                                        })
                                    }
                                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    معاينة وطباعة / PDF
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setStudioPrintState({ open: true, autoPrint: true, source: 'batch' })}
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

            {/* Modal 4: Clear Drafts Confirm */}
            <ConfirmModal
                isOpen={isClearConfirmOpen}
                onClose={() => setIsClearConfirmOpen(false)}
                onConfirm={handleClearWarehouseDrafts}
                title="تصفير مسودة الجرد الحالية"
                message={`هل أنت متأكد من مسح كافة الأعداد الفعلية والملاحظات المدخلة لمستودع "${currentWarehouseObj?.name || ''}"؟`}
                details="سيؤدي هذا الإجراء إلى حذف مسودة الجرد غير المعتمدة لهذا المستودع فقط دون التأثير على الأرصدة الدفترية أو التسويات المعتمدة مسبقاً."
                confirmLabel="تصفير المسودة"
                variant="danger"
            />

            {/* Modal 5: Safe Reverse Stocktaking Adjustment Confirm */}
            <ConfirmModal
                isOpen={!!reversingTx}
                onClose={() => setReversingTx(null)}
                onConfirm={handleConfirmReverseTx}
                title="عكس وحذف قيد التسوية الجردية"
                message={
                    reversingTx
                        ? `هل أنت متأكد من عكس تسوية الصنف "${itemMap.get(reversingTx.itemId)?.name || reversingTx.itemId}"؟`
                        : ''
                }
                details={
                    reversingTx
                        ? `${reversingTx.type === 'إذن إضافة' ? 'سيتم خصم' : 'سيتم إعادة'} ${formatNum(
                              reversingTx.quantity
                          )} وحدة في "${warehouseMap.get(reversingTx.warehouseId)?.name || reversingTx.warehouseId}" وحذف قيد التسوية (${
                              reversingTx.reference || reversingTx.id
                          }).`
                        : undefined
                }
                confirmLabel="عكس التسوية وحذف القيد"
                variant="danger"
            />

            {/* PRINT PREVIEW & PDF STUDIO */}
            <PrintPreviewModal
                isOpen={studioPrintState.open}
                onClose={() => setStudioPrintState(prev => ({ ...prev, open: false }))}
                payload={(() => {
                    if (!studioPrintState.open) return null;
                    if (studioPrintState.source === 'batch' && viewingBatchRef && batchPreviewTransactions.length > 0) {
                        const first = batchPreviewTransactions[0];
                        const wh = warehouseMap.get(first.warehouseId);
                        const batchTotalAbsVal = batchPreviewTransactions.reduce((s, tx) => {
                            const itm = itemMap.get(tx.itemId);
                            const sign = tx.type === 'إذن إضافة' ? 1 : -1;
                            return s + sign * tx.quantity * (itm?.purchasePrice ?? 0);
                        }, 0);

                        const p: TablePrintPayload = {
                            kind: 'table',
                            domain: 'stocktaking',
                            docKey: `stocktaking_batch:${viewingBatchRef}`,
                            title: `محضر تسوية مخزنية معتمد (${toArabicDigits(viewingBatchRef)})`,
                            subtitle: `المستودع: ${wh?.name || first.warehouseId}`,
                            docRef: viewingBatchRef,
                            docDate: toArabicDigits(new Date(first.date).toLocaleDateString('ar-EG-u-nu-arab')),
                            currencySymbol,
                            companyName: settings?.companyName || companyName,
                            taxNumber: settings?.taxNumber,
                            companyPhone: settings?.companyPhone,
                            companyAddress: settings?.companyAddress,
                            metaPairs: [
                                { label: 'المستودع', value: wh?.name || first.warehouseId },
                                { label: 'القائم بالجرد', value: first.performedBy || '—' },
                                { label: 'عدد بنود التسوية', value: `${formatNum(batchPreviewTransactions.length)} بند` },
                                ...(canViewCosts
                                    ? [{ label: 'صافي الأثر المالي', value: `${formatNum(batchTotalAbsVal, 2)} ${currencySymbol}` }]
                                    : []),
                            ],
                            columns: [
                                { key: 'sku', label: 'SKU', mono: true },
                                { key: 'name', label: 'الصنف' },
                                { key: 'kind', label: 'نوع التسوية', align: 'center' },
                                { key: 'qty', label: 'الكمية', align: 'center', mono: true },
                                ...(canViewCosts ? [{ key: 'impact', label: 'الأثر المالي', align: 'left' as const, mono: true }] : []),
                                { key: 'notes', label: 'البيان' },
                            ],
                            rows: batchPreviewTransactions.map(tx => {
                                const itm = itemMap.get(tx.itemId);
                                const isSurplus = tx.type === 'إذن إضافة';
                                const val = tx.quantity * (itm?.purchasePrice ?? 0);
                                return {
                                    id: tx.id,
                                    cells: {
                                        sku: { display: itm?.sku ? toArabicDigits(itm.sku) : '—' },
                                        name: { display: itm?.name || 'صنف محذوف', bold: true },
                                        kind: { display: isSurplus ? 'إضافة فائض' : 'صرف عجز', tone: isSurplus ? 'emerald' : 'rose', bold: true },
                                        qty: { display: `${isSurplus ? '+' : '-'}${formatNum(tx.quantity)}`, bold: true },
                                        ...(canViewCosts
                                            ? { impact: { display: `${isSurplus ? '+' : '-'}${formatNum(val, 2)} ${currencySymbol}` } }
                                            : {}),
                                        notes: { display: tx.notes || '—' },
                                    },
                                };
                            }),
                            signatures: ['توقيع أمين المخزن', 'توقيع لجنة الجرد', 'اعتماد الإدارة المالية'],
                        };
                        return p;
                    }

                    const isBlank = printMode === 'blank';
                    const p: TablePrintPayload = {
                        kind: 'table',
                        domain: 'stocktaking',
                        docKey: `stocktaking:${currentWarehouseObj?.id || 'all'}:${printMode}`,
                        title: isBlank ? 'استمارة جرد مخزني ميداني (للعد الفعلي)' : 'محضر الجرد المخزني ومقارنة الفروقات',
                        subtitle: `المستودع: ${currentWarehouseObj?.name || '—'}`,
                        currencySymbol,
                        companyName: settings?.companyName || companyName,
                        taxNumber: settings?.taxNumber,
                        companyPhone: settings?.companyPhone,
                        companyAddress: settings?.companyAddress,
                        metaPairs: [
                            { label: 'المستودع', value: currentWarehouseObj?.name || '—' },
                            { label: 'عدد الأصناف', value: formatNum(evaluatedRows.length) },
                            ...(canViewCosts
                                ? [
                                      { label: 'القيمة الدفترية', value: `${formatNum(metrics.totalBookValue, 2)} ${currencySymbol}` },
                                      {
                                          label: isBlank ? 'نوع النموذج' : 'صافي الأثر المالي',
                                          value: isBlank ? 'جرد ورقي فارغ' : `${formatNum(metrics.netFinancialDiff, 2)} ${currencySymbol}`,
                                      },
                                  ]
                                : [{ label: 'نوع النموذج', value: isBlank ? 'جرد ورقي فارغ' : 'محضر فروقات كمية' }]),
                        ],
                        columns: isBlank
                            ? [
                                  { key: 'idx', label: '#', align: 'center', mono: true },
                                  { key: 'sku', label: 'SKU', mono: true },
                                  { key: 'name', label: 'الصنف' },
                                  { key: 'recorded', label: 'الرصيد الدفتري', align: 'center', mono: true },
                                  { key: 'actual', label: 'العد الفعلي (يدوي)', align: 'center' },
                                  { key: 'notes', label: 'ملاحظات الجرد' },
                              ]
                            : [
                                  { key: 'idx', label: '#', align: 'center', mono: true },
                                  { key: 'sku', label: 'SKU', mono: true },
                                  { key: 'name', label: 'الصنف' },
                                  { key: 'recorded', label: 'الرصيد الدفتري', align: 'center', mono: true },
                                  { key: 'actual', label: 'العد الفعلي', align: 'center', mono: true },
                                  { key: 'diff', label: 'الفرق', align: 'center', mono: true },
                                  ...(canViewCosts ? [{ key: 'impact', label: 'الأثر المالي', align: 'left' as const, mono: true }] : []),
                                  { key: 'notes', label: 'ملاحظات' },
                              ],
                        rows: evaluatedRows.map((r, idx) => ({
                            id: r.item.id,
                            cells: {
                                idx: { display: formatNum(idx + 1) },
                                sku: { display: toArabicDigits(r.item.sku) },
                                name: { display: r.item.name, bold: true },
                                recorded: { display: formatNum(r.recorded) },
                                actual: { display: isBlank ? '____________' : r.isCounted ? formatNum(r.actual!) : '—', bold: !isBlank },
                                diff: {
                                    display: r.isCounted && r.diff !== null ? (r.diff > 0 ? `+${formatNum(r.diff)}` : formatNum(r.diff)) : '—',
                                    tone: r.diff && r.diff > 0 ? 'emerald' : r.diff && r.diff < 0 ? 'rose' : 'default',
                                },
                                ...(canViewCosts
                                    ? { impact: { display: r.isCounted ? `${formatNum(r.financialDiff, 2)} ${currencySymbol}` : '—' } }
                                    : {}),
                                notes: { display: isBlank ? '________________' : r.reason || '—' },
                            },
                        })),
                        signatures: ['توقيع أمين المخزن', 'توقيع لجنة الجرد', 'اعتماد الإدارة المالية'],
                    };
                    return p;
                })()}
                settings={settings}
                autoExecutePrintOnOpen={studioPrintState.autoPrint}
            />
        </div>
    );
};

export default Stocktaking;