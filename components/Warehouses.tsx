import React, { useMemo, useState } from 'react';
import type { Item, PurchaseInvoice, SalesInvoice, Transaction, Warehouse, WarehouseType } from '../types.ts';
import Modal, { ConfirmModal } from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import { formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import { exportTableToXlsx } from '../utils/excelExport.ts';
import {
    ArrowDownTrayIcon,
    ArrowsRightLeftIcon,
    CheckCircleIcon,
    EyeIcon,
    MagnifyingGlassIcon,
    PencilIcon,
    PlusIcon,
    TrashIcon,
} from './icons/Icons.tsx';

interface WarehousesProps {
    warehouses: Warehouse[];
    setWarehouses: React.Dispatch<React.SetStateAction<Warehouse[]>>;
    items: Item[];
    setItems: React.Dispatch<React.SetStateAction<Item[]>>;
    transactions: Transaction[];
    setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
    salesInvoices?: SalesInvoice[];
    purchaseInvoices?: PurchaseInvoice[];
    currencySymbol?: string;
    defaultWarehouseId?: string;
}

const WAREHOUSE_TYPES: WarehouseType[] = ['رئيسي', 'فرعي', 'مبرد', 'مؤقت'];

function formatNum(n: number, decimals = 0): string {
    return formatArabicNumber(n, decimals);
}

const Warehouses: React.FC<WarehousesProps> = ({
    warehouses,
    setWarehouses,
    items,
    setItems,
    transactions,
    setTransactions,
    salesInvoices = [],
    purchaseInvoices = [],
    currencySymbol = 'ج.م',
    defaultWarehouseId = 'wh1',
}) => {
    // Search & Filters
    const [searchTerm, setSearchTerm] = useState('');
    const [typeFilter, setTypeFilter] = useState<WarehouseType | 'all'>('all');
    const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

    // Status Banner
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    // Modal 1: Add / Edit Warehouse
    const [isFormModalOpen, setIsFormModalOpen] = useState(false);
    const [editingWarehouse, setEditingWarehouse] = useState<Warehouse | null>(null);
    const [whCode, setWhCode] = useState('');
    const [whName, setWhName] = useState('');
    const [whLocation, setWhLocation] = useState('');
    const [whManager, setWhManager] = useState('');
    const [whPhone, setWhPhone] = useState('');
    const [whType, setWhType] = useState<WarehouseType>('فرعي');
    const [whActive, setWhActive] = useState(true);
    const [whNotes, setWhNotes] = useState('');
    const [formError, setFormError] = useState('');

    // Modal 2: Warehouse Details & Stock Breakdown
    const [viewingWarehouse, setViewingWarehouse] = useState<Warehouse | null>(null);
    const [detailItemSearch, setDetailItemSearch] = useState('');

    // Modal 3: Inter-Warehouse Stock Transfer
    const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
    const [transferFromId, setTransferFromId] = useState('');
    const [transferToId, setTransferToId] = useState('');
    const [transferItemId, setTransferItemId] = useState('');
    const [transferQty, setTransferQty] = useState('1');
    const [transferError, setTransferError] = useState('');

    // Modal 4: Safe Delete Confirmation
    const [deletingWarehouse, setDeletingWarehouse] = useState<Warehouse | null>(null);

    const showStatus = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 4500);
    };

    // Per-warehouse stock statistics
    const warehouseStatsMap = useMemo(() => {
        const map = new Map<
            string,
            {
                distinctItems: number;
                totalUnits: number;
                costValue: number;
                saleValue: number;
                lowStockItems: number;
                txCount: number;
            }
        >();

        warehouses.forEach(wh => {
            map.set(wh.id, {
                distinctItems: 0,
                totalUnits: 0,
                costValue: 0,
                saleValue: 0,
                lowStockItems: 0,
                txCount: 0,
            });
        });

        items.forEach(item => {
            warehouses.forEach(wh => {
                const qty = Math.max(0, Number(item.stock[wh.id] ?? 0));
                const stat = map.get(wh.id);
                if (!stat) return;
                if (qty > 0) {
                    stat.distinctItems += 1;
                    stat.totalUnits += qty;
                    stat.costValue += qty * item.purchasePrice;
                    stat.saleValue += qty * item.salePrice;
                }
                if (qty <= item.reorderPoint) {
                    stat.lowStockItems += 1;
                }
            });
        });

        transactions.forEach(tx => {
            const stat = map.get(tx.warehouseId);
            if (stat) stat.txCount += 1;
        });

        return map;
    }, [warehouses, items, transactions]);

    // Global KPIs across all warehouses
    const kpis = useMemo(() => {
        let activeCount = 0;
        let totalUnits = 0;
        let totalCostValue = 0;
        let topWarehouseName = '—';
        let topWarehouseValue = -1;

        warehouses.forEach(wh => {
            if (wh.isActive !== false) activeCount += 1;
            const stat = warehouseStatsMap.get(wh.id);
            if (!stat) return;
            totalUnits += stat.totalUnits;
            totalCostValue += stat.costValue;
            if (stat.costValue > topWarehouseValue) {
                topWarehouseValue = stat.costValue;
                topWarehouseName = wh.name;
            }
        });

        return {
            totalWarehouses: warehouses.length,
            activeCount,
            totalUnits,
            totalCostValue,
            topWarehouseName,
            topWarehouseValue: Math.max(0, topWarehouseValue),
        };
    }, [warehouses, warehouseStatsMap]);

    // Filtered Warehouses
    const filteredWarehouses = useMemo(() => {
        const q = searchTerm.trim().toLowerCase();
        return warehouses.filter((wh, idx) => {
            const code = (wh.code || `WH-${String(idx + 1).padStart(2, '0')}`).toLowerCase();
            const matchesSearch =
                !q ||
                wh.name.toLowerCase().includes(q) ||
                wh.location.toLowerCase().includes(q) ||
                code.includes(q) ||
                (wh.manager || '').toLowerCase().includes(q);
            if (!matchesSearch) return false;

            const resolvedType = wh.type || (idx === 0 ? 'رئيسي' : 'فرعي');
            if (typeFilter !== 'all' && resolvedType !== typeFilter) return false;

            const isActive = wh.isActive !== false;
            if (statusFilter === 'active' && !isActive) return false;
            if (statusFilter === 'inactive' && isActive) return false;

            return true;
        });
    }, [warehouses, searchTerm, typeFilter, statusFilter]);

    const nextWarehouseCode = () => {
        return `WH-${String(warehouses.length + 1).padStart(2, '0')}`;
    };

    const handleOpenAdd = () => {
        setEditingWarehouse(null);
        setWhCode(nextWarehouseCode());
        setWhName('');
        setWhLocation('');
        setWhManager('');
        setWhPhone('');
        setWhType('فرعي');
        setWhActive(true);
        setWhNotes('');
        setFormError('');
        setIsFormModalOpen(true);
    };

    const handleOpenEdit = (wh: Warehouse, fallbackIdx: number) => {
        setEditingWarehouse(wh);
        setWhCode(wh.code || `WH-${String(fallbackIdx + 1).padStart(2, '0')}`);
        setWhName(wh.name);
        setWhLocation(wh.location);
        setWhManager(wh.manager || '');
        setWhPhone(wh.phone || '');
        setWhType(wh.type || (fallbackIdx === 0 ? 'رئيسي' : 'فرعي'));
        setWhActive(wh.isActive !== false);
        setWhNotes(wh.notes || '');
        setFormError('');
        setIsFormModalOpen(true);
    };

    const handleSubmitWarehouse = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmedName = whName.trim();
        const trimmedLocation = whLocation.trim();
        const trimmedCode = whCode.trim();

        if (!trimmedName || !trimmedLocation || !trimmedCode) {
            setFormError('يرجى إدخال كود المستودع، الاسم، والموقع.');
            return;
        }

        const duplicateName = warehouses.some(
            w => w.name.trim().toLowerCase() === trimmedName.toLowerCase() && w.id !== editingWarehouse?.id
        );
        if (duplicateName) {
            setFormError(`يوجد مستودع آخر مسجل باسم "${trimmedName}".`);
            return;
        }

        const duplicateCode = warehouses.some(
            w => (w.code || '').trim().toLowerCase() === trimmedCode.toLowerCase() && w.id !== editingWarehouse?.id
        );
        if (duplicateCode) {
            setFormError(`الكود "${trimmedCode}" مستخدم بالفعل لمستودع آخر.`);
            return;
        }

        if (editingWarehouse) {
            if (!whActive && editingWarehouse.id === defaultWarehouseId) {
                setFormError('لا يمكن إيقاف المستودع الافتراضي المحدد في إعدادات النظام. قم بتغيير المستودع الافتراضي من الإعدادات أولاً.');
                return;
            }
            setWarehouses(prev =>
                prev.map(w =>
                    w.id === editingWarehouse.id
                        ? {
                              ...w,
                              code: trimmedCode,
                              name: trimmedName,
                              location: trimmedLocation,
                              manager: whManager.trim(),
                              phone: whPhone.trim(),
                              type: whType,
                              isActive: whActive,
                              notes: whNotes.trim(),
                          }
                        : w
                )
            );
            showStatus('success', `تم تحديث بيانات المستودع "${trimmedName}" بنجاح.`);
        } else {
            const newWarehouse: Warehouse = {
                id: `wh_${Date.now()}`,
                code: trimmedCode,
                name: trimmedName,
                location: trimmedLocation,
                manager: whManager.trim(),
                phone: whPhone.trim(),
                type: whType,
                isActive: whActive,
                notes: whNotes.trim(),
            };
            setWarehouses(prev => [...prev, newWarehouse]);
            // Initialize stock key as 0 across existing items for consistency
            setItems(prev =>
                prev.map(item => ({
                    ...item,
                    stock: { ...item.stock, [newWarehouse.id]: 0 },
                }))
            );
            showStatus('success', `تمت إضافة المستودع "${trimmedName}" وربطه بجميع الأصناف بنجاح.`);
        }
        setIsFormModalOpen(false);
    };

    const getWarehouseDeleteBlockReason = (wh: Warehouse): string | null => {
        if (warehouses.length <= 1) {
            return 'لا يمكن حذف جميع المخازن؛ يجب أن يبقى مستودع واحد على الأقل في النظام.';
        }
        if (wh.id === defaultWarehouseId) {
            return 'لا يمكن حذف المستودع الافتراضي المحدد في إعدادات النظام. قم بتغيير المستودع الافتراضي أولاً.';
        }
        const stat = warehouseStatsMap.get(wh.id);
        if ((stat?.totalUnits ?? 0) > 0) {
            return `لا يمكن حذف المستودع "${wh.name}" لاحتوائه على ${formatNum(stat?.totalUnits ?? 0)} وحدة. قم بتحويل الأرصدة لمستودع آخر أولاً.`;
        }
        const txCount = transactions.filter(t => t.warehouseId === wh.id).length;
        if (txCount > 0) {
            return `لا يمكن حذف المستودع "${wh.name}" لارتباطه بـ ${txCount} حركة مخزنية. يمكنك تعطيل حالته بدلاً من الحذف.`;
        }
        const invCount =
            salesInvoices.filter(inv => inv.warehouseId === wh.id).length +
            purchaseInvoices.filter(inv => inv.warehouseId === wh.id).length;
        if (invCount > 0) {
            return `لا يمكن حذف المستودع "${wh.name}" لارتباطه بـ ${invCount} فاتورة مبيعات/مشتريات. يمكنك تعطيل حالته بدلاً من الحذف.`;
        }
        return null;
    };

    const handleRequestDelete = (wh: Warehouse) => {
        const reason = getWarehouseDeleteBlockReason(wh);
        if (reason) {
            showStatus('error', reason);
            return;
        }
        setDeletingWarehouse(wh);
    };

    const handleConfirmDelete = () => {
        if (!deletingWarehouse) return;
        const reason = getWarehouseDeleteBlockReason(deletingWarehouse);
        if (reason) {
            setDeletingWarehouse(null);
            showStatus('error', reason);
            return;
        }
        const deletedId = deletingWarehouse.id;
        const deletedName = deletingWarehouse.name;

        setWarehouses(prev => prev.filter(w => w.id !== deletedId));
        setItems(prev =>
            prev.map(item => {
                if (!(deletedId in item.stock)) return item;
                const nextStock = { ...item.stock };
                delete nextStock[deletedId];
                return { ...item, stock: nextStock };
            })
        );

        if (viewingWarehouse?.id === deletedId) {
            setViewingWarehouse(null);
        }
        setDeletingWarehouse(null);
        showStatus('success', `تم حذف المستودع "${deletedName}" وتحديث سجلات الأرصدة بنجاح.`);
    };

    // Inter-Warehouse Transfer Modal handlers
    const openTransferModal = (fromWarehouseId?: string) => {
        if (warehouses.length < 2) {
            showStatus('error', 'يجب توفر مستودعين على الأقل لإجراء عملية تحويل مخزني.');
            return;
        }
        if (items.length === 0) {
            showStatus('error', 'لا توجد أصناف مسجلة للتحويل.');
            return;
        }
        const sourceId = fromWarehouseId || warehouses[0].id;
        const destId = warehouses.find(w => w.id !== sourceId)?.id || warehouses[1].id;
        setTransferFromId(sourceId);
        setTransferToId(destId);
        setTransferItemId(items[0].id);
        setTransferQty('1');
        setTransferError('');
        setIsTransferModalOpen(true);
    };

    const selectedTransferItem = items.find(i => i.id === transferItemId);
    const availableInSource = selectedTransferItem
        ? Math.max(0, Number(selectedTransferItem.stock[transferFromId] ?? 0))
        : 0;
    const availableInDest = selectedTransferItem
        ? Math.max(0, Number(selectedTransferItem.stock[transferToId] ?? 0))
        : 0;

    const handleConfirmTransfer = (e: React.FormEvent) => {
        e.preventDefault();
        const qty = Math.floor(Number(transferQty) || 0);

        if (!transferFromId || !transferToId || !transferItemId) {
            setTransferError('يرجى تحديد المستودع المصدر والوجهة والصنف.');
            return;
        }
        if (transferFromId === transferToId) {
            setTransferError('يجب أن يكون المستودع الوجهة مختلفاً عن المستودع المصدر.');
            return;
        }
        if (qty <= 0) {
            setTransferError('يرجى إدخال كمية صحيحة أكبر من صفر.');
            return;
        }
        if (qty > availableInSource) {
            setTransferError(`الكمية المطلوبة (${qty}) تتجاوز الرصيد المتاح بالمستودع المصدر (${availableInSource}).`);
            return;
        }

        const fromName = warehouses.find(w => w.id === transferFromId)?.name || transferFromId;
        const toName = warehouses.find(w => w.id === transferToId)?.name || transferToId;
        const itemName = selectedTransferItem?.name || '';

        setItems(prev =>
            prev.map(item => {
                if (item.id !== transferItemId) return item;
                const srcQty = Math.max(0, Number(item.stock[transferFromId] ?? 0));
                const dstQty = Math.max(0, Number(item.stock[transferToId] ?? 0));
                return {
                    ...item,
                    stock: {
                        ...item.stock,
                        [transferFromId]: srcQty - qty,
                        [transferToId]: dstQty + qty,
                    },
                };
            })
        );

        const nowIso = new Date().toISOString();
        const suffix = Date.now();
        const outTx: Transaction = {
            id: `tr_out_${suffix}`,
            date: nowIso,
            type: 'إذن صرف',
            itemId: transferItemId,
            quantity: qty,
            warehouseId: transferFromId,
        };
        const inTx: Transaction = {
            id: `tr_in_${suffix}`,
            date: nowIso,
            type: 'إذن إضافة',
            itemId: transferItemId,
            quantity: qty,
            warehouseId: transferToId,
        };
        setTransactions(prev => [inTx, outTx, ...prev]);

        setIsTransferModalOpen(false);
        showStatus('success', `تم تحويل ${qty} وحدة من "${itemName}" من "${fromName}" إلى "${toName}" بنجاح.`);
    };

    const handleExportCsv = () => {
        const headers = [
            'الكود',
            'اسم المستودع',
            'النوع',
            'الموقع',
            'أمين المخزن',
            'الهاتف',
            'الحالة',
            'الأصناف المتوفرة',
            'إجمالي الوحدات',
            'القيمة بالتكلفة',
        ];
        const lines = [
            headers.join(','),
            ...filteredWarehouses.map((wh, idx) => {
                const stat = warehouseStatsMap.get(wh.id);
                const code = wh.code || `WH-${String(idx + 1).padStart(2, '0')}`;
                const typeLabel = wh.type || (idx === 0 ? 'رئيسي' : 'فرعي');
                const statusLabel = wh.isActive !== false ? 'نشط' : 'موقوف';
                return [
                    `"${code}"`,
                    `"${wh.name.replace(/"/g, '""')}"`,
                    `"${typeLabel}"`,
                    `"${wh.location.replace(/"/g, '""')}"`,
                    `"${(wh.manager || '').replace(/"/g, '""')}"`,
                    `"${(wh.phone || '').replace(/"/g, '""')}"`,
                    `"${statusLabel}"`,
                    stat?.distinctItems ?? 0,
                    stat?.totalUnits ?? 0,
                    (stat?.costValue ?? 0).toFixed(2),
                ].join(',');
            }),
        ];
        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `warehouses_report_${new Date().toISOString().split('T')[0]}.csv`;
        link.click();
        URL.revokeObjectURL(url);
        showStatus('success', `تم تصدير تقرير المستودعات (${filteredWarehouses.length} مستودع) إلى CSV.`);
    };

    const handleExportExcel = () => {
        if (filteredWarehouses.length === 0) return;
        const headers = [
            'الكود',
            'اسم المستودع',
            'النوع',
            'الموقع',
            'أمين المخزن',
            'الهاتف',
            'الحالة',
            'الأصناف المتوفرة',
            'إجمالي الوحدات',
            `القيمة بالتكلفة (${currencySymbol})`,
        ];
        let totalUnits = 0;
        let totalCostVal = 0;
        const rows = filteredWarehouses.map((wh, idx) => {
            const stat = warehouseStatsMap.get(wh.id);
            const code = wh.code || `WH-${String(idx + 1).padStart(2, '0')}`;
            const typeLabel = wh.type || (idx === 0 ? 'رئيسي' : 'فرعي');
            const statusLabel = wh.isActive !== false ? 'نشط' : 'موقوف';
            const units = stat?.totalUnits ?? 0;
            const costVal = Math.round(((stat?.costValue ?? 0) + Number.EPSILON) * 100) / 100;
            totalUnits += units;
            totalCostVal = Math.round((totalCostVal + costVal + Number.EPSILON) * 100) / 100;
            return [
                code,
                wh.name,
                typeLabel,
                wh.location,
                wh.manager || '',
                wh.phone || '',
                statusLabel,
                stat?.distinctItems ?? 0,
                units,
                costVal,
            ];
        });
        exportTableToXlsx({
            fileName: `warehouses_report_${new Date().toISOString().split('T')[0]}`,
            sheetName: 'المستودعات',
            title: 'تقرير المستودعات والأرصدة التجميعية',
            headers,
            rows,
            totalsRow: ['الإجمالي', `${filteredWarehouses.length} مستودع`, '', '', '', '', '', '', totalUnits, totalCostVal],
        });
        showStatus('success', `تم تصدير تقرير المستودعات (${filteredWarehouses.length} مستودع) إلى ملف Excel (.xlsx).`);
    };

    // Viewing Warehouse computed data
    const viewingWarehouseItems = useMemo(() => {
        if (!viewingWarehouse) return [];
        const q = detailItemSearch.trim().toLowerCase();
        return items
            .map(item => ({
                item,
                qty: Math.max(0, Number(item.stock[viewingWarehouse.id] ?? 0)),
            }))
            .filter(({ item }) => {
                if (!q) return true;
                return (
                    item.name.toLowerCase().includes(q) ||
                    item.sku.toLowerCase().includes(q) ||
                    item.category.toLowerCase().includes(q)
                );
            })
            .sort((a, b) => b.qty - a.qty);
    }, [viewingWarehouse, items, detailItemSearch]);

    const viewingWarehouseTransactions = useMemo(() => {
        if (!viewingWarehouse) return [];
        return transactions
            .filter(t => t.warehouseId === viewingWarehouse.id)
            .sort((a, b) => b.date.localeCompare(a.date))
            .slice(0, 6);
    }, [viewingWarehouse, transactions]);

    const itemMap = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">إدارة المستودعات</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        مراقبة مواقع التخزين، السعة الفعلية والقيمة المالية، والتحويل المخزني بين الفروع
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={handleExportExcel}
                        disabled={filteredWarehouses.length === 0}
                        className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير Excel
                    </button>
                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={filteredWarehouses.length === 0}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200 border border-gray-700 font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير CSV
                    </button>
                    <button
                        type="button"
                        onClick={() => openTransferModal()}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-indigo-500/40 font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowsRightLeftIcon className="w-4 h-4" />
                        تحويل مخزني
                    </button>
                    <button
                        type="button"
                        onClick={handleOpenAdd}
                        className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        إضافة مستودع جديد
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

            {/* 4-Card KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي المستودعات</p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatNum(kpis.totalWarehouses)}
                    </p>
                    <p className="text-xs text-emerald-400 mt-1">{formatNum(kpis.activeCount)} مستودع نشط بالتشغيل</p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الوحدات المخزنة</p>
                    <p className="text-2xl font-bold text-indigo-400 font-mono tabular-nums mt-2">
                        {formatNum(kpis.totalUnits)}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">عبر {formatNum(items.length)} صنفاً مسجلاً</p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي قيمة المخزون بالتكلفة</p>
                    <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                        {formatNum(kpis.totalCostValue, 2)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                    <p className="text-xs text-gray-500 mt-1">صافي القيمة الدفترية للمخازن</p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">أعلى مستودع من حيث القيمة</p>
                    <p className="text-base font-bold text-white truncate mt-2">{kpis.topWarehouseName}</p>
                    <p className="text-xs text-indigo-300 font-mono tabular-nums mt-1">
                        {formatNum(kpis.topWarehouseValue, 2)} {currencySymbol}
                    </p>
                </div>
            </div>

            {/* Search & Filter Toolbar */}
            <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                <div className="md:col-span-6 relative">
                    <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                        type="text"
                        placeholder="ابحث باسم المستودع، الكود، الموقع، أو أمين المخزن..."
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                </div>

                <div className="md:col-span-3">
                    <select
                        value={typeFilter}
                        onChange={e => setTypeFilter(e.target.value as WarehouseType | 'all')}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        aria-label="تصفية حسب النوع"
                    >
                        <option value="all">كل أنواع المستودعات</option>
                        {WAREHOUSE_TYPES.map(t => (
                            <option key={t} value={t}>
                                مستودع {t}
                            </option>
                        ))}
                    </select>
                </div>

                <div className="md:col-span-3">
                    <select
                        value={statusFilter}
                        onChange={e => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        aria-label="تصفية حسب الحالة"
                    >
                        <option value="all">جميع الحالات</option>
                        <option value="active">نشط فقط</option>
                        <option value="inactive">موقوف مؤقتاً</option>
                    </select>
                </div>
            </div>

            {/* Warehouses Data Grid */}
            <div className="bg-gray-800/90 rounded-xl overflow-hidden border border-gray-700/70">
                <div className="overflow-x-auto">
                    <table className="w-full text-right text-sm">
                        <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                            <tr>
                                <th className="py-3.5 px-4 font-medium">الكود والمستودع</th>
                                <th className="py-3.5 px-4 font-medium">النوع والحالة</th>
                                <th className="py-3.5 px-4 font-medium">الموقع والمسؤول</th>
                                <th className="py-3.5 px-4 font-medium text-center">الأصناف</th>
                                <th className="py-3.5 px-4 font-medium text-center">إجمالي الكميات</th>
                                <th className="py-3.5 px-4 font-medium text-left">القيمة بالتكلفة</th>
                                <th className="py-3.5 px-4 font-medium text-center">الإجراءات</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-700/70">
                            {filteredWarehouses.map((wh, idx) => {
                                const stat = warehouseStatsMap.get(wh.id);
                                const code = wh.code || `WH-${String(idx + 1).padStart(2, '0')}`;
                                const typeLabel = wh.type || (idx === 0 ? 'رئيسي' : 'فرعي');
                                const isActive = wh.isActive !== false;
                                const isDefault = wh.id === defaultWarehouseId;

                                return (
                                    <tr key={wh.id} className="hover:bg-gray-700/30 transition-colors">
                                        <td className="py-3.5 px-4">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="font-mono text-xs font-bold text-indigo-300">{code}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setDetailItemSearch('');
                                                        setViewingWarehouse(wh);
                                                    }}
                                                    className="font-semibold text-white hover:text-indigo-300 transition-colors text-right"
                                                >
                                                    {wh.name}
                                                </button>
                                            </div>
                                            {isDefault && (
                                                <span className="block text-[11px] text-indigo-400 font-medium mt-0.5">
                                                    المستودع الافتراضي للنظام
                                                </span>
                                            )}
                                        </td>

                                        <td className="py-3.5 px-4 whitespace-nowrap">
                                            <span className="text-xs font-medium text-gray-200">{typeLabel}</span>
                                            <span
                                                className={`block text-[11px] font-semibold mt-0.5 ${
                                                    isActive ? 'text-emerald-400' : 'text-amber-400'
                                                }`}
                                            >
                                                {isActive ? 'نشط' : 'موقوف مؤقتاً'}
                                            </span>
                                        </td>

                                        <td className="py-3.5 px-4">
                                            <div className="text-gray-200 text-sm">{wh.location}</div>
                                            {(wh.manager || wh.phone) && (
                                                <div className="text-xs text-gray-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                                                    {wh.manager && <span>المسؤول: {wh.manager}</span>}
                                                    {wh.manager && wh.phone && <span aria-hidden="true">·</span>}
                                                    {wh.phone && <span className="font-mono tabular-nums">{toArabicDigits(wh.phone)}</span>}
                                                </div>
                                            )}
                                        </td>

                                        <td className="py-3.5 px-4 text-center font-mono tabular-nums text-gray-200">
                                            {formatNum(stat?.distinctItems ?? 0)}
                                        </td>

                                        <td className="py-3.5 px-4 text-center font-mono tabular-nums font-bold text-indigo-300">
                                            {formatNum(stat?.totalUnits ?? 0)}
                                        </td>

                                        <td className="py-3.5 px-4 text-left font-mono tabular-nums font-semibold text-emerald-400 whitespace-nowrap">
                                            {formatNum(stat?.costValue ?? 0, 2)} {currencySymbol}
                                        </td>

                                        <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                            <div className="inline-flex items-center justify-center gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setDetailItemSearch('');
                                                        setViewingWarehouse(wh);
                                                    }}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-gray-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="جرد وتفاصيل المستودع"
                                                >
                                                    <EyeIcon className="w-4 h-4" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => openTransferModal(wh.id)}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="تحويل مخزني من هذا المستودع"
                                                >
                                                    <ArrowsRightLeftIcon className="w-4 h-4" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenEdit(wh, idx)}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="تعديل بيانات المستودع"
                                                >
                                                    <PencilIcon className="w-4 h-4" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleRequestDelete(wh)}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="حذف المستودع"
                                                >
                                                    <TrashIcon className="w-4 h-4" />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}

                            {filteredWarehouses.length === 0 && (
                                <tr>
                                    <td colSpan={7} className="text-center py-10 text-gray-400 text-sm">
                                        لا توجد مستودعات مطابقة لمعايير البحث الحالية.
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Modal 1: Add / Edit Warehouse */}
            <Modal
                isOpen={isFormModalOpen}
                onClose={() => setIsFormModalOpen(false)}
                title={editingWarehouse ? `تعديل المستودع: ${editingWarehouse.name}` : 'إضافة مستودع جديد'}
                subtitle="تحديد بيانات الموقع، أمين المخزن، ونوع النشاط التشغيلي"
                size="md"
            >
                <form onSubmit={handleSubmitWarehouse} className="space-y-4">
                    {formError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {formError}
                        </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">كود المستودع</label>
                            <input
                                type="text"
                                required
                                value={whCode}
                                onChange={e => setWhCode(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                placeholder="WH-٠٣"
                            />
                        </div>
                        <div className="sm:col-span-2">
                            <label className="block text-xs font-medium text-gray-300 mb-1">اسم المستودع</label>
                            <input
                                type="text"
                                required
                                value={whName}
                                onChange={e => setWhName(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                placeholder="مثال: مخزن العاشر من رمضان"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1">الموقع / العنوان التفصيلي</label>
                        <input
                            type="text"
                            required
                            value={whLocation}
                            onChange={e => setWhLocation(e.target.value)}
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            placeholder="مثال: المنطقة الصناعية الثالثة - قطعة ١٤"
                        />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">نوع المستودع</label>
                            <select
                                value={whType}
                                onChange={e => setWhType(e.target.value as WarehouseType)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {WAREHOUSE_TYPES.map(t => (
                                    <option key={t} value={t}>
                                        {t}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">أمين المخزن / المسؤول</label>
                            <input
                                type="text"
                                value={whManager}
                                onChange={e => setWhManager(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                placeholder="الاسم"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">رقم الهاتف</label>
                            <input
                                type="text"
                                value={whPhone}
                                onChange={e => setWhPhone(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                placeholder="٠١٠..."
                            />
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1">ملاحظات تشغيلية</label>
                        <textarea
                            rows={2}
                            value={whNotes}
                            onChange={e => setWhNotes(e.target.value)}
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            placeholder="ساعات العمل، طبيعة الأصناف المخزنة، أو تعليمات الاستلام..."
                        />
                    </div>

                    <label className="inline-flex items-center gap-2 text-sm text-gray-200 cursor-pointer pt-1">
                        <input
                            type="checkbox"
                            checked={whActive}
                            onChange={e => setWhActive(e.target.checked)}
                            className="rounded border-gray-600 bg-gray-800 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>المستودع نشط ومتاح لحركات الإضافة والصرف والفواتير</span>
                    </label>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsFormModalOpen(false)}
                            className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-6 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                        >
                            {editingWarehouse ? 'حفظ التعديلات' : 'حفظ المستودع'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Modal 2: Warehouse Inventory & Activity Details */}
            <Modal
                isOpen={!!viewingWarehouse}
                onClose={() => setViewingWarehouse(null)}
                title={viewingWarehouse ? viewingWarehouse.name : ''}
                subtitle={
                    viewingWarehouse
                        ? `${toArabicDigits(viewingWarehouse.code || viewingWarehouse.id)} · ${viewingWarehouse.location}`
                        : undefined
                }
                size="lg"
            >
                {viewingWarehouse && (() => {
                    const stat = warehouseStatsMap.get(viewingWarehouse.id);
                    return (
                        <div className="space-y-5">
                            {/* Summary strip */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-gray-900/50 p-4 rounded-xl border border-gray-700/70">
                                <div>
                                    <span className="block text-xs text-gray-400">الأصناف المتوفرة</span>
                                    <span className="font-mono tabular-nums font-bold text-white text-base mt-1 block">
                                        {formatNum(stat?.distinctItems ?? 0)}
                                    </span>
                                </div>
                                <div>
                                    <span className="block text-xs text-gray-400">إجمالي الوحدات</span>
                                    <span className="font-mono tabular-nums font-bold text-indigo-300 text-base mt-1 block">
                                        {formatNum(stat?.totalUnits ?? 0)}
                                    </span>
                                </div>
                                <div>
                                    <span className="block text-xs text-gray-400">القيمة بالتكلفة</span>
                                    <span className="font-mono tabular-nums font-bold text-emerald-400 text-base mt-1 block">
                                        {formatNum(stat?.costValue ?? 0, 2)} {currencySymbol}
                                    </span>
                                </div>
                                <div>
                                    <span className="block text-xs text-gray-400">القيمة البيعية المتوقعة</span>
                                    <span className="font-mono tabular-nums font-bold text-gray-200 text-base mt-1 block">
                                        {formatNum(stat?.saleValue ?? 0, 2)} {currencySymbol}
                                    </span>
                                </div>
                            </div>

                            {(viewingWarehouse.manager || viewingWarehouse.phone || viewingWarehouse.notes) && (
                                <div className="text-xs text-gray-300 flex flex-wrap items-center gap-3">
                                    {viewingWarehouse.manager && <span>أمين المخزن: {viewingWarehouse.manager}</span>}
                                    {viewingWarehouse.phone && (
                                        <span className="font-mono tabular-nums">هاتف: {toArabicDigits(viewingWarehouse.phone)}</span>
                                    )}
                                    {viewingWarehouse.notes && (
                                        <span className="text-gray-400">ملاحظات: {viewingWarehouse.notes}</span>
                                    )}
                                </div>
                            )}

                            {/* Stocked items table inside warehouse */}
                            <div className="space-y-2.5">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <h4 className="text-sm font-semibold text-white">أرصدة الأصناف داخل المستودع</h4>
                                    <div className="relative w-full sm:w-64">
                                        <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                        <input
                                            type="text"
                                            placeholder="تصفية الأصناف..."
                                            value={detailItemSearch}
                                            onChange={e => setDetailItemSearch(e.target.value)}
                                            className="w-full bg-gray-900 text-white pr-9 pl-3 py-1.5 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                        />
                                    </div>
                                </div>

                                <div className="overflow-x-auto rounded-lg border border-gray-700/70 max-h-60 overflow-y-auto">
                                    <table className="w-full text-right text-xs">
                                        <thead className="bg-gray-900/70 border-b border-gray-700 text-gray-400 sticky top-0">
                                            <tr>
                                                <th className="py-2.5 px-3 font-medium">SKU</th>
                                                <th className="py-2.5 px-3 font-medium">الصنف</th>
                                                <th className="py-2.5 px-3 font-medium text-center">الكمية</th>
                                                <th className="py-2.5 px-3 font-medium text-left">القيمة بالتكلفة</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-700/60">
                                            {viewingWarehouseItems.map(({ item, qty }) => (
                                                <tr key={item.id} className="bg-gray-800/40">
                                                    <td className="py-2 px-3 font-mono tabular-nums text-indigo-300">{toArabicDigits(item.sku)}</td>
                                                    <td className="py-2 px-3 font-medium text-white">{item.name}</td>
                                                    <td
                                                        className={`py-2 px-3 text-center font-mono tabular-nums font-bold ${
                                                            qty === 0
                                                                ? 'text-gray-500'
                                                                : qty <= item.reorderPoint
                                                                ? 'text-amber-400'
                                                                : 'text-emerald-400'
                                                        }`}
                                                    >
                                                        {formatNum(qty)}
                                                    </td>
                                                    <td className="py-2 px-3 text-left font-mono tabular-nums text-gray-300">
                                                        {formatNum(qty * item.purchasePrice, 2)} {currencySymbol}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            {/* Latest Warehouse Transactions */}
                            <div>
                                <h4 className="text-sm font-semibold text-white mb-2">أحدث الحركات المخزنية بالمستودع</h4>
                                {viewingWarehouseTransactions.length === 0 ? (
                                    <p className="text-xs text-gray-400 p-3 rounded-lg bg-gray-900/40 border border-gray-700/60">
                                        لا توجد حركات مسجلة في هذا المستودع حتى الآن.
                                    </p>
                                ) : (
                                    <div className="overflow-x-auto rounded-lg border border-gray-700/70">
                                        <table className="w-full text-right text-xs">
                                            <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400">
                                                <tr>
                                                    <th className="py-2 px-3 font-medium">التاريخ</th>
                                                    <th className="py-2 px-3 font-medium">النوع</th>
                                                    <th className="py-2 px-3 font-medium">الصنف</th>
                                                    <th className="py-2 px-3 font-medium text-center">الكمية</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-700/60">
                                                {viewingWarehouseTransactions.map(tx => (
                                                    <tr key={tx.id}>
                                                        <td className="py-2 px-3 font-mono tabular-nums text-gray-300">
                                                            {toArabicDigits(new Date(tx.date).toLocaleDateString('ar-EG-u-nu-arab'))}
                                                        </td>
                                                        <td
                                                            className={`py-2 px-3 font-semibold ${
                                                                tx.type === 'إذن إضافة' ? 'text-emerald-400' : 'text-amber-400'
                                                            }`}
                                                        >
                                                            {tx.type}
                                                        </td>
                                                        <td className="py-2 px-3 text-white">
                                                            {itemMap.get(tx.itemId)?.name || tx.itemId}
                                                        </td>
                                                        <td className="py-2 px-3 text-center font-mono tabular-nums font-bold text-gray-200">
                                                            {formatNum(tx.quantity)}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>

                            <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                                <button
                                    type="button"
                                    onClick={() => setViewingWarehouse(null)}
                                    className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                >
                                    إغلاق
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        const targetId = viewingWarehouse.id;
                                        setViewingWarehouse(null);
                                        openTransferModal(targetId);
                                    }}
                                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                                >
                                    <ArrowsRightLeftIcon className="w-4 h-4" />
                                    تحويل بضاعة من المستودع
                                </button>
                            </div>
                        </div>
                    );
                })()}
            </Modal>

            {/* Modal 3: Inter-Warehouse Stock Transfer */}
            <Modal
                isOpen={isTransferModalOpen}
                onClose={() => setIsTransferModalOpen(false)}
                title="تحويل مخزني بين المستودعات"
                subtitle="نقل كميات محددة من مستودع مصدر إلى مستودع وجهة مع توثيق الحركات تلقائياً"
                size="md"
            >
                <form onSubmit={handleConfirmTransfer} className="space-y-4">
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
                                {warehouses.map(wh => (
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
                                {warehouses.map(wh => (
                                    <option key={wh.id} value={wh.id}>
                                        {wh.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="sm:col-span-2">
                            <label className="block text-xs font-medium text-gray-300 mb-1">الصنف المراد نقله</label>
                            <select
                                value={transferItemId}
                                onChange={e => {
                                    setTransferItemId(e.target.value);
                                    setTransferError('');
                                }}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {items.map(item => (
                                    <option key={item.id} value={item.id}>
                                        {item.name} ({toArabicDigits(item.sku)})
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">الكمية المحولة</label>
                            <ArabicNumberInput
                                min={1}
                                max={Math.max(1, availableInSource)}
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

                    {/* Live Source & Destination Balance Comparison */}
                    <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-gray-900/60 border border-gray-700/80 text-xs">
                        <div>
                            <span className="text-gray-400">المتاح في المصدر:</span>
                            <span className="font-mono tabular-nums font-bold text-amber-400 mr-1.5">
                                {formatNum(availableInSource)} وحدة
                            </span>
                        </div>
                        <div>
                            <span className="text-gray-400">الحالي في الوجهة:</span>
                            <span className="font-mono tabular-nums font-bold text-emerald-400 mr-1.5">
                                {formatNum(availableInDest)} وحدة
                            </span>
                        </div>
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
                            تنفيذ التحويل المخزني
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Modal 4: Safe Delete Confirmation */}
            <ConfirmModal
                isOpen={!!deletingWarehouse}
                onClose={() => setDeletingWarehouse(null)}
                onConfirm={handleConfirmDelete}
                title="تأكيد حذف المستودع"
                message={
                    deletingWarehouse
                        ? `هل أنت متأكد من حذف المستودع "${deletingWarehouse.name}" نهائياً؟`
                        : ''
                }
                details={
                    deletingWarehouse
                        ? (() => {
                              const stat = warehouseStatsMap.get(deletingWarehouse.id);
                              const units = stat?.totalUnits ?? 0;
                              return units > 0
                                  ? `تنبيه: يحتوي هذا المستودع حالياً على ${formatNum(
                                        units
                                    )} وحدة من ${formatNum(
                                        stat?.distinctItems ?? 0
                                    )} صنف. يُنصح بإجراء تحويل مخزني قبل الحذف، أو المتابعة لإزالة رصيد هذا المستودع.`
                                  : 'هذا المستودع فارغ حالياً ولا يحتوي على أرصدة مخزنية.';
                          })()
                        : undefined
                }
                confirmLabel="حذف المستودع"
                variant="danger"
            />
        </div>
    );
};

export default Warehouses;