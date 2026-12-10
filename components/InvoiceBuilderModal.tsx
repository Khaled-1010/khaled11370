import React, { useState, useEffect, useMemo, useRef, useCallback, useId } from 'react';
import { createPortal } from 'react-dom';
import Modal from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { InvoicePrintPayload } from './print/PrintableDocuments.tsx';
import {
    ArrowsPointingInIcon,
    ArrowsPointingOutIcon,
    BellIcon,
    CheckCircleIcon,
    DocumentTextIcon,
    MagnifyingGlassIcon,
    PlusIcon,
    PrinterIcon,
    TrashIcon,
} from './icons/Icons.tsx';
import { computeCustomerBalances, computeInvoiceBalancePreview, computeSupplierBalances, computeVoucherAppliedByInvoice } from '../utils/erpIntegrity.ts';
import PartyStatementModal from './PartyStatementModal.tsx';
import {
    formatArabicAmount,
    formatArabicNumber,
    toArabicDigits,
    toWesternDigits,
} from '../utils/arabicNumbers.ts';
import {
    evaluateSalesInvoiceDraftAlerts,
    getApproachingReorderCeiling,
    type SalesLineStockAlert,
} from '../utils/reorderAlerts.ts';
import { getAllowedWarehousesForUser } from '../utils/rbac.ts';
import { sanitizeInvoicePrefix } from '../utils/settingsUtils.ts';
import {
    collectPricingLevelNames,
    DEFAULT_PRICING_LEVEL,
    normalizePricingLevelName,
} from '../utils/pricing.ts';
import {
    findItemUnit,
    fromBaseQuantity,
    getDefaultPurchaseUnit,
    getDefaultSaleUnit,
    getEffectiveMaxSaleBase,
    getEffectiveMinSaleBase,
    getItemUnits,
    getLineBaseQuantity,
    getLineBaseUnitPrice,
    getUnitMaxSalePrice,
    getUnitMinSalePrice,
    normalizeUnitFactor,
    resolveLineUnit,
    resolveUnitPurchasePrice,
    resolveUnitSalePrice,
    toBaseQuantity,
    toBaseUnitPrice,
    toDisplayLineValues,
} from '../utils/units.ts';
import type {
    Item,
    ItemUnit,
    Warehouse,
    Customer,
    Supplier,
    InvoiceItem,
    InvoiceExpense,
    InvoiceStatus,
    PaymentMethod,
    SalesInvoice,
    PurchaseInvoice,
    Transaction,
    Voucher,
    AppSettings,
} from '../types.ts';

export type EditableInvoiceRecord =
    | { kind: 'sales'; invoice: SalesInvoice }
    | { kind: 'purchase'; invoice: PurchaseInvoice };

interface InvoiceBuilderModalProps {
    isOpen: boolean;
    onClose: () => void;
    mode: 'sales' | 'purchase';
    onModeChange?: (mode: 'sales' | 'purchase') => void;
    allowModeSwitch?: boolean;
    items: Item[];
    setItems: React.Dispatch<React.SetStateAction<Item[]>>;
    warehouses: Warehouse[];
    customers: Customer[];
    suppliers: Supplier[];
    setSalesInvoices: React.Dispatch<React.SetStateAction<SalesInvoice[]>>;
    setPurchaseInvoices: React.Dispatch<React.SetStateAction<PurchaseInvoice[]>>;
    setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
    vouchers?: Voucher[];
    salesInvoices?: SalesInvoice[];
    purchaseInvoices?: PurchaseInvoice[];
    settings?: AppSettings;
    existingInvoiceIds?: string[];
    editingInvoice?: EditableInvoiceRecord | null;
    duplicateInvoice?: EditableInvoiceRecord | null;
    initialLines?: InvoiceItem[];
    initialWarehouseId?: string;
    initialPartyId?: string;
    initialNotes?: string;
    allowedWarehouseIds?: string[];
    canViewCosts?: boolean;
    currentUserName?: string;
    onSalesDraftAlertsChange?: (
        snapshot: {
            warehouseId: string;
            lines: InvoiceItem[];
            alerts: SalesLineStockAlert[];
            invoiceId?: string;
        } | null
    ) => void;
    onCreated?: (invoiceId: string) => void;
    onUpdated?: (invoiceId: string) => void;
}

const round2 = (n: number) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

const formatMoney = (n: number) => formatArabicAmount(n);

/** يمنع تكرار الصنف داخل الفاتورة: يدمج أي بنود مكررة بجمع الكميات مع الاحتفاظ بأول سعر/خصم. */
const mergeInvoiceLines = (source: InvoiceItem[]): InvoiceItem[] => {
    const merged: InvoiceItem[] = [];
    const indexByItemId = new Map<string, number>();

    for (const line of source) {
        const itemId = String(line.itemId || '');
        if (!itemId) continue;
        const quantity = Number(line.quantity) || 0;
        const existingIndex = indexByItemId.get(itemId);
        if (existingIndex !== undefined) {
            const existing = merged[existingIndex];
            // الكميات قد تكون بوحدات مختلفة؛ نُوحّدها إلى وحدة البند الأول قبل الجمع.
            const existingFactor = normalizeUnitFactor(existing.unitFactor ?? 1);
            const incomingFactor = normalizeUnitFactor(line.unitFactor ?? 1);
            const incomingInExistingUnit = fromBaseQuantity(
                toBaseQuantity(quantity, incomingFactor),
                existingFactor
            );
            const nextQuantity = (Number(existing.quantity) || 0) + incomingInExistingUnit;
            merged[existingIndex] = {
                ...existing,
                quantity: nextQuantity,
                // نُحدّث الكمية الأساسية حتى لا تبقى قيم قديمة بعد الدمج.
                baseQuantity: toBaseQuantity(nextQuantity, existingFactor),
                ...(existing.baseUnitPrice !== undefined
                    ? { baseUnitPrice: toBaseUnitPrice(Number(existing.unitPrice) || 0, existingFactor) }
                    : {}),
            };
            continue;
        }
        indexByItemId.set(itemId, merged.length);
        merged.push({
            ...line,
            itemId,
            quantity,
            discountPercent: line.discountPercent ?? 0,
        });
    }

    return merged;
};

/** تاريخ اليوم بالتوقيت المحلي (وليس UTC) حتى لا تُسجّل الفاتورة بتاريخ أمس مساءً. */
const getLocalDateString = (source = new Date()): string => {
    const year = source.getFullYear();
    const month = String(source.getMonth() + 1).padStart(2, '0');
    const day = String(source.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/** يحوّل تاريخ الفاتورة (YYYY-MM-DD) إلى طابع زمني عند منتصف النهار محلياً لتجنب إزاحة اليوم. */
const toInvoiceDateIso = (dateStr: string): string => {
    const [year, month, day] = String(dateStr || '')
        .split('-')
        .map(part => Number(part));
    if (!year || !month || !day) return new Date().toISOString();
    return new Date(year, month - 1, day, 12, 0, 0).toISOString();
};

const isValidDateString = (value: string): boolean => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T12:00:00`);
    return !Number.isNaN(parsed.getTime()) && getLocalDateString(parsed) === value;
};

/** تطبيع نص البحث العربي: توحيد الهمزات والألف والتاء المربوطة والياء وحذف التشكيل. */
const normalizeSearchText = (value: string): string =>
    String(value || '')
        .toLowerCase()
        .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/\s+/g, ' ')
        .trim();

const EXPENSE_PRESETS = ['تغليف وتجهيز', 'تركيب وتشغيل', 'تأمين نقل', 'رسوم خدمة'];

type ItemStockRowTone = 'out' | 'approaching' | 'normal';

function getItemStockRowTone(whStock: number, reorderPoint: number): ItemStockRowTone {
    if (whStock <= 0) return 'out';
    const safeReorder = Math.max(0, Number(reorderPoint) || 0);
    if (safeReorder > 0 && whStock <= getApproachingReorderCeiling(safeReorder)) {
        return 'approaching';
    }
    return 'normal';
}

interface InvoiceItemSelectorProps {
    items: Item[];
    value: string;
    warehouseId: string;
    restoredQtyByItem: Record<string, number>;
    onChange: (itemId: string) => void;
    ariaLabel?: string;
}

const InvoiceItemSelector: React.FC<InvoiceItemSelectorProps> = ({
    items,
    value,
    warehouseId,
    restoredQtyByItem,
    onChange,
    ariaLabel,
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [activeIndex, setActiveIndex] = useState(-1);
    const listboxId = useId();
    const [menuRect, setMenuRect] = useState<{
        top?: number;
        bottom?: number;
        right: number;
        width: number;
        maxHeight: number;
    } | null>(null);

    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);
    const searchInputRef = useRef<HTMLInputElement | null>(null);
    const activeOptionRef = useRef<HTMLButtonElement | null>(null);

    const selectedItem = useMemo(() => items.find(i => i.id === value) || null, [items, value]);
    const selectedStock = selectedItem
        ? (selectedItem.stock[warehouseId] || 0) + (restoredQtyByItem[selectedItem.id] || 0)
        : 0;
    const selectedTone = selectedItem
        ? getItemStockRowTone(selectedStock, selectedItem.reorderPoint)
        : 'normal';

    const updateMenuPosition = useCallback(() => {
        const el = triggerRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const viewportH = window.innerHeight;
        const viewportW = window.innerWidth;
        const spaceBelow = viewportH - rect.bottom - 12;
        const spaceAbove = rect.top - 12;
        const openAbove = spaceBelow < 240 && spaceAbove > spaceBelow;
        const desiredWidth = Math.min(Math.max(rect.width, 360), viewportW - 24);
        const rightDistance = Math.max(12, Math.min(viewportW - rect.right, viewportW - desiredWidth - 12));

        setMenuRect(
            openAbove
                ? {
                      bottom: viewportH - rect.top + 4,
                      right: rightDistance,
                      width: desiredWidth,
                      maxHeight: Math.min(320, Math.max(180, spaceAbove - 8)),
                  }
                : {
                      top: rect.bottom + 4,
                      right: rightDistance,
                      width: desiredWidth,
                      maxHeight: Math.min(320, Math.max(180, spaceBelow - 8)),
                  }
        );
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        updateMenuPosition();
        const focusTimer = setTimeout(() => {
            searchInputRef.current?.focus();
        }, 0);

        const handlePointerDown = (e: MouseEvent) => {
            const target = e.target as Node;
            if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
                return;
            }
            setIsOpen(false);
        };

        const handleKeyDownCapture = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                setIsOpen(false);
                triggerRef.current?.focus();
            }
        };

        const handleScrollCapture = (e: Event) => {
            const target = e.target as Node | null;
            if (target && menuRef.current?.contains(target)) return;
            updateMenuPosition();
        };

        window.addEventListener('mousedown', handlePointerDown);
        window.addEventListener('keydown', handleKeyDownCapture, true);
        window.addEventListener('resize', updateMenuPosition);
        window.addEventListener('scroll', handleScrollCapture, true);

        return () => {
            clearTimeout(focusTimer);
            window.removeEventListener('mousedown', handlePointerDown);
            window.removeEventListener('keydown', handleKeyDownCapture, true);
            window.removeEventListener('resize', updateMenuPosition);
            window.removeEventListener('scroll', handleScrollCapture, true);
        };
    }, [isOpen, updateMenuPosition]);

    const filteredItems = useMemo(() => {
        const query = normalizeSearchText(searchQuery);
        if (!query) return items;
        const tokens = query.split(' ').filter(Boolean);
        return items.filter(it => {
            const haystack = toWesternDigits(
                normalizeSearchText(`${it.name || ''} ${it.sku || ''} ${it.category || ''}`)
            );
            return tokens.every(token => haystack.includes(toWesternDigits(token)));
        });
    }, [items, searchQuery]);

    useEffect(() => {
        if (!isOpen) {
            setActiveIndex(-1);
            return;
        }
        const selectedIndex = filteredItems.findIndex(it => it.id === value);
        setActiveIndex(selectedIndex >= 0 ? selectedIndex : filteredItems.length > 0 ? 0 : -1);
    }, [isOpen, filteredItems, value]);

    useEffect(() => {
        if (!isOpen) return;
        activeOptionRef.current?.scrollIntoView({ block: 'nearest' });
    }, [isOpen, activeIndex]);

    const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (filteredItems.length === 0) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex(idx => Math.min(filteredItems.length - 1, idx + 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex(idx => Math.max(0, idx - 1));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const target = filteredItems[activeIndex] ?? filteredItems[0];
            if (target) {
                onChange(target.id);
                setIsOpen(false);
            }
        }
    };

    const triggerToneClass =
        selectedTone === 'out'
            ? 'bg-red-950/30 border-red-500/50 hover:border-red-400'
            : selectedTone === 'approaching'
            ? 'bg-yellow-950/25 border-yellow-500/50 hover:border-yellow-400'
            : 'bg-gray-900 border-gray-700 hover:border-gray-500';

    return (
        <div className="relative">
            <button
                ref={triggerRef}
                type="button"
                aria-label={ariaLabel || 'اختيار الصنف'}
                aria-haspopup="listbox"
                aria-expanded={isOpen}
                onClick={() => {
                    if (!isOpen) setSearchQuery('');
                    setIsOpen(prev => !prev);
                }}
                className={`w-full text-right text-white px-3 py-1.5 rounded-md border focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm flex items-center justify-between gap-2 transition-colors ${triggerToneClass}`}
            >
                <span className="truncate">
                    {selectedItem
                        ? `${selectedItem.name} (${toArabicDigits(selectedItem.sku)}) — متوفر: ${formatArabicNumber(selectedStock)}`
                        : 'اختر الصنف...'}
                </span>
                <svg
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={2}
                    stroke="currentColor"
                    className={`w-4 h-4 text-gray-400 shrink-0 transition-transform ${
                        isOpen ? 'rotate-180' : ''
                    }`}
                >
                    <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                </svg>
            </button>

            {isOpen &&
                menuRect &&
                createPortal(
                    <div
                        ref={menuRef}
                        onClick={e => e.stopPropagation()}
                        style={{
                            position: 'fixed',
                            top: menuRect.top,
                            bottom: menuRect.bottom,
                            right: menuRect.right,
                            width: menuRect.width,
                        }}
                        className="z-[70] bg-gray-900 border border-gray-700 rounded-lg shadow-2xl overflow-hidden flex flex-col"
                    >
                        <div className="p-2 border-b border-gray-800 space-y-1.5 bg-gray-950/60">
                            <div className="relative">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    ref={searchInputRef}
                                    type="text"
                                    value={searchQuery}
                                    onChange={e => setSearchQuery(e.target.value)}
                                    onKeyDown={handleSearchKeyDown}
                                    placeholder="بحث باسم الصنف أو SKU..."
                                    role="combobox"
                                    aria-autocomplete="list"
                                    aria-expanded={true}
                                    aria-controls={listboxId}
                                    aria-activedescendant={
                                        activeIndex >= 0 && filteredItems[activeIndex]
                                            ? `${listboxId}-opt-${filteredItems[activeIndex].id}`
                                            : undefined
                                    }
                                    className="w-full bg-gray-900 text-white pr-8 pl-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-[11px] text-gray-400">
                                <div className="flex flex-wrap items-center gap-3">
                                    <span className="inline-flex items-center gap-1.5">
                                        <span className="w-2.5 h-2.5 rounded-sm bg-red-500/35 border border-red-400 inline-block" />
                                        رصيد صفر
                                    </span>
                                    <span className="inline-flex items-center gap-1.5">
                                        <span className="w-2.5 h-2.5 rounded-sm bg-yellow-500/35 border border-yellow-400 inline-block" />
                                        قريب / دون حد الطلب
                                    </span>
                                </div>
                                <span className="font-mono tabular-nums text-gray-500">
                                    {formatArabicNumber(filteredItems.length)} صنف
                                </span>
                            </div>
                        </div>

                        <div
                            id={listboxId}
                            role="listbox"
                            style={{ maxHeight: Math.max(140, menuRect.maxHeight - 72) }}
                            className="overflow-y-auto divide-y divide-gray-800/70"
                        >
                            {filteredItems.length === 0 ? (
                                <p className="py-4 px-3 text-center text-xs text-gray-400">
                                    لا توجد أصناف مطابقة للبحث.
                                </p>
                            ) : (
                                filteredItems.map((it, idx) => {
                                    const whStock =
                                        (it.stock[warehouseId] || 0) + (restoredQtyByItem[it.id] || 0);
                                    const tone = getItemStockRowTone(whStock, it.reorderPoint);
                                    const isSelected = it.id === value;
                                    const isActive = idx === activeIndex;
                                    const isBelow = it.reorderPoint > 0 && whStock > 0 && whStock <= it.reorderPoint;

                                    const rowToneClass =
                                        tone === 'out'
                                            ? 'bg-red-500/15 hover:bg-red-500/25 border-r-4 border-red-500/80'
                                            : tone === 'approaching'
                                            ? 'bg-yellow-500/15 hover:bg-yellow-500/25 border-r-4 border-yellow-400/80'
                                            : 'hover:bg-gray-800/80 border-r-4 border-transparent';

                                    return (
                                        <button
                                            key={it.id}
                                            ref={isActive ? activeOptionRef : undefined}
                                            id={`${listboxId}-opt-${it.id}`}
                                            type="button"
                                            role="option"
                                            aria-selected={isSelected}
                                            onMouseEnter={() => setActiveIndex(idx)}
                                            onClick={() => {
                                                onChange(it.id);
                                                setIsOpen(false);
                                            }}
                                            className={`w-full text-right px-3 py-2 text-xs transition-colors flex items-center justify-between gap-2 ${rowToneClass} ${
                                                isActive ? 'ring-1 ring-inset ring-indigo-400/70' : ''
                                            } ${isSelected ? 'bg-indigo-950/40' : ''}`}
                                        >
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="font-semibold text-white truncate">
                                                        {it.name}
                                                    </span>
                                                    {isSelected && (
                                                        <CheckCircleIcon className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                                                    )}
                                                </div>
                                                <div className="text-[11px] text-gray-400 font-mono tabular-nums mt-0.5 truncate">
                                                    {toArabicDigits(it.sku)} · {it.category} · حد الطلب:{' '}
                                                    {formatArabicNumber(it.reorderPoint)}
                                                </div>
                                            </div>
                                            <div className="text-left shrink-0 font-mono tabular-nums space-y-0.5">
                                                <div
                                                    className={`font-bold ${
                                                        tone === 'out'
                                                            ? 'text-red-300'
                                                            : tone === 'approaching'
                                                            ? 'text-yellow-300'
                                                            : 'text-emerald-300'
                                                    }`}
                                                >
                                                    متوفر: {formatArabicNumber(whStock)}
                                                </div>
                                                {tone !== 'normal' && (
                                                    <div
                                                        className={`text-[10px] font-semibold ${
                                                            tone === 'out' ? 'text-red-300' : 'text-yellow-200'
                                                        }`}
                                                    >
                                                        {tone === 'out'
                                                            ? 'نفد الرصيد'
                                                            : isBelow
                                                            ? 'دون حد الطلب'
                                                            : 'قريب من حد الطلب'}
                                                    </div>
                                                )}
                                            </div>
                                        </button>
                                    );
                                })
                            )}
                        </div>
                    </div>,
                    document.body
                )}
        </div>
    );
};

interface PartyOption {
    id: string;
    name: string;
    isActive?: boolean;
    category?: string;
    phone?: string;
    contact?: string;
    taxNumber?: string;
    pricingLevelName?: string;
}

interface PartySelectorProps {
    options: PartyOption[];
    value: string;
    onChange: (partyId: string) => void;
    disabled?: boolean;
    ariaLabel: string;
    emptyLabel: string;
    searchPlaceholder: string;
    entityLabel: string;
}

/** حقل اختيار قابل للبحث للعملاء والموردين، مع دعم التنقل بلوحة المفاتيح. */
const PartySelector: React.FC<PartySelectorProps> = ({
    options,
    value,
    onChange,
    disabled = false,
    ariaLabel,
    emptyLabel,
    searchPlaceholder,
    entityLabel,
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [activeIndex, setActiveIndex] = useState(-1);
    const listboxId = useId();
    const [menuRect, setMenuRect] = useState<{
        top?: number;
        bottom?: number;
        right: number;
        width: number;
        maxHeight: number;
    } | null>(null);

    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);
    const searchInputRef = useRef<HTMLInputElement | null>(null);
    const activeOptionRef = useRef<HTMLButtonElement | null>(null);

    const selectedOption = useMemo(
        () => options.find(option => option.id === value) || null,
        [options, value]
    );

    const updateMenuPosition = useCallback(() => {
        const el = triggerRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const viewportH = window.innerHeight;
        const viewportW = window.innerWidth;
        const spaceBelow = viewportH - rect.bottom - 12;
        const spaceAbove = rect.top - 12;
        const openAbove = spaceBelow < 260 && spaceAbove > spaceBelow;
        const desiredWidth = Math.min(Math.max(rect.width, 360), viewportW - 24);
        const rightDistance = Math.max(12, Math.min(viewportW - rect.right, viewportW - desiredWidth - 12));

        setMenuRect(
            openAbove
                ? {
                      bottom: viewportH - rect.top + 4,
                      right: rightDistance,
                      width: desiredWidth,
                      maxHeight: Math.min(340, Math.max(190, spaceAbove - 8)),
                  }
                : {
                      top: rect.bottom + 4,
                      right: rightDistance,
                      width: desiredWidth,
                      maxHeight: Math.min(340, Math.max(190, spaceBelow - 8)),
                  }
        );
    }, []);

    useEffect(() => {
        if (!isOpen) return;
        updateMenuPosition();
        const focusTimer = setTimeout(() => searchInputRef.current?.focus(), 0);

        const handlePointerDown = (e: MouseEvent) => {
            const target = e.target as Node;
            if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
            setIsOpen(false);
        };
        const handleKeyDownCapture = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            setIsOpen(false);
            triggerRef.current?.focus();
        };
        const handleScrollCapture = (e: Event) => {
            const target = e.target as Node | null;
            if (target && menuRef.current?.contains(target)) return;
            updateMenuPosition();
        };

        window.addEventListener('mousedown', handlePointerDown);
        window.addEventListener('keydown', handleKeyDownCapture, true);
        window.addEventListener('resize', updateMenuPosition);
        window.addEventListener('scroll', handleScrollCapture, true);
        return () => {
            clearTimeout(focusTimer);
            window.removeEventListener('mousedown', handlePointerDown);
            window.removeEventListener('keydown', handleKeyDownCapture, true);
            window.removeEventListener('resize', updateMenuPosition);
            window.removeEventListener('scroll', handleScrollCapture, true);
        };
    }, [isOpen, updateMenuPosition]);

    const filteredOptions = useMemo(() => {
        const query = normalizeSearchText(searchQuery);
        if (!query) return options;
        const tokens = query.split(' ').filter(Boolean);
        return options.filter(option => {
            const haystack = toWesternDigits(
                normalizeSearchText(
                    `${option.name || ''} ${option.category || ''} ${option.phone || ''} ${
                        option.contact || ''
                    } ${option.taxNumber || ''}`
                )
            );
            return tokens.every(token => haystack.includes(toWesternDigits(token)));
        });
    }, [options, searchQuery]);

    useEffect(() => {
        if (!isOpen) {
            setActiveIndex(-1);
            return;
        }
        const selectedIndex = filteredOptions.findIndex(option => option.id === value);
        setActiveIndex(selectedIndex >= 0 ? selectedIndex : filteredOptions.length > 0 ? 0 : -1);
    }, [isOpen, filteredOptions, value]);

    useEffect(() => {
        if (!isOpen) return;
        activeOptionRef.current?.scrollIntoView({ block: 'nearest' });
    }, [isOpen, activeIndex]);

    const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (filteredOptions.length === 0) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex(idx => Math.min(filteredOptions.length - 1, idx + 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex(idx => Math.max(0, idx - 1));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const target = filteredOptions[activeIndex] ?? filteredOptions[0];
            if (target) {
                onChange(target.id);
                setIsOpen(false);
            }
        }
    };

    const detailParts = (option: PartyOption) =>
        [
            option.category,
            option.phone || option.contact ? toArabicDigits(option.phone || option.contact || '') : '',
            option.taxNumber ? `ضريبي: ${toArabicDigits(option.taxNumber)}` : '',
        ]
            .filter(Boolean)
            .join(' · ');

    return (
        <div className="relative">
            <button
                ref={triggerRef}
                type="button"
                disabled={disabled}
                aria-label={ariaLabel}
                aria-haspopup="listbox"
                aria-expanded={isOpen}
                onClick={() => {
                    if (disabled) return;
                    if (!isOpen) setSearchQuery('');
                    setIsOpen(prev => !prev);
                }}
                className={`w-full text-right text-white px-3 py-2 rounded-lg border focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm flex items-center justify-between gap-2 transition-colors ${
                    disabled
                        ? 'bg-gray-900/60 border-gray-700 opacity-60 cursor-not-allowed'
                        : 'bg-gray-900 border-gray-700 hover:border-indigo-500'
                }`}
            >
                <span className="flex items-center gap-1.5 min-w-0">
                    <span className="truncate">
                        {selectedOption ? selectedOption.name : emptyLabel}
                    </span>
                    {selectedOption?.isActive === false && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                            معطل
                        </span>
                    )}
                </span>
                <svg
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    strokeWidth={2}
                    stroke="currentColor"
                    className={`w-4 h-4 text-gray-400 shrink-0 transition-transform ${
                        isOpen ? 'rotate-180' : ''
                    }`}
                >
                    <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                </svg>
            </button>

            {isOpen &&
                menuRect &&
                createPortal(
                    <div
                        ref={menuRef}
                        onClick={e => e.stopPropagation()}
                        style={{
                            position: 'fixed',
                            top: menuRect.top,
                            bottom: menuRect.bottom,
                            right: menuRect.right,
                            width: menuRect.width,
                        }}
                        className="z-[70] bg-gray-900 border border-gray-700 rounded-lg shadow-2xl overflow-hidden flex flex-col"
                    >
                        <div className="p-2 border-b border-gray-800 space-y-1.5 bg-gray-950/60">
                            <div className="relative">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    ref={searchInputRef}
                                    type="text"
                                    value={searchQuery}
                                    onChange={e => setSearchQuery(e.target.value)}
                                    onKeyDown={handleSearchKeyDown}
                                    placeholder={searchPlaceholder}
                                    role="combobox"
                                    aria-autocomplete="list"
                                    aria-expanded={true}
                                    aria-controls={listboxId}
                                    aria-activedescendant={
                                        activeIndex >= 0 && filteredOptions[activeIndex]
                                            ? `${listboxId}-opt-${filteredOptions[activeIndex].id}`
                                            : undefined
                                    }
                                    className="w-full bg-gray-900 text-white pr-8 pl-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div className="flex items-center justify-between gap-3 px-1 text-[11px]">
                                <span className="text-gray-500">بحث بالاسم أو الهاتف أو التصنيف أو الرقم الضريبي</span>
                                <span className="font-mono tabular-nums text-gray-400">
                                    {formatArabicNumber(filteredOptions.length)} {entityLabel}
                                </span>
                            </div>
                        </div>

                        <div
                            id={listboxId}
                            role="listbox"
                            style={{ maxHeight: Math.max(150, menuRect.maxHeight - 76) }}
                            className="overflow-y-auto divide-y divide-gray-800/70"
                        >
                            {filteredOptions.length === 0 ? (
                                <p className="py-4 px-3 text-center text-xs text-gray-400">
                                    لا يوجد {entityLabel} مطابق للبحث.
                                </p>
                            ) : (
                                filteredOptions.map((option, idx) => {
                                    const isSelected = option.id === value;
                                    const isActive = idx === activeIndex;
                                    return (
                                        <button
                                            key={option.id}
                                            ref={isActive ? activeOptionRef : undefined}
                                            id={`${listboxId}-opt-${option.id}`}
                                            type="button"
                                            role="option"
                                            aria-selected={isSelected}
                                            onMouseEnter={() => setActiveIndex(idx)}
                                            onClick={() => {
                                                onChange(option.id);
                                                setIsOpen(false);
                                            }}
                                            className={`w-full text-right px-3 py-2 text-xs transition-colors flex items-center justify-between gap-2 ${
                                                isActive ? 'ring-1 ring-inset ring-indigo-400/70' : ''
                                            } ${isSelected ? 'bg-indigo-950/45 hover:bg-indigo-950/55' : 'hover:bg-gray-800/80'}`}
                                        >
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="font-semibold text-white truncate">
                                                        {option.name}
                                                    </span>
                                                    {option.isActive === false && (
                                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                                                            معطل
                                                        </span>
                                                    )}
                                                    {isSelected && (
                                                        <CheckCircleIcon className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                                                    )}
                                                </div>
                                                {detailParts(option) && (
                                                    <div className="text-[11px] text-gray-400 font-mono tabular-nums mt-0.5 truncate">
                                                        {detailParts(option)}
                                                    </div>
                                                )}
                                            </div>
                                        </button>
                                    );
                                })
                            )}
                        </div>
                    </div>,
                    document.body
                )}
        </div>
    );
};

const InvoiceBuilderModal: React.FC<InvoiceBuilderModalProps> = ({
    isOpen,
    onClose,
    mode,
    onModeChange,
    allowModeSwitch = false,
    items,
    setItems,
    warehouses,
    customers,
    suppliers,
    setSalesInvoices,
    setPurchaseInvoices,
    setTransactions,
    vouchers = [],
    salesInvoices = [],
    purchaseInvoices = [],
    settings,
    existingInvoiceIds = [],
    editingInvoice = null,
    duplicateInvoice = null,
    initialLines,
    initialWarehouseId,
    initialPartyId,
    initialNotes,
    allowedWarehouseIds,
    canViewCosts = true,
    currentUserName,
    onSalesDraftAlertsChange,
    onCreated,
    onUpdated,
}) => {
    const currencySymbol = settings?.currencySymbol || 'ج.م';
    const configuredTaxRate = settings?.taxRate ?? 14;
    const standardTaxRate = configuredTaxRate > 0 ? configuredTaxRate : 14;
    const permittedWarehouses = useMemo(
        () =>
            getAllowedWarehousesForUser(
                { id: '', name: '', roleId: '', allowedWarehouseIds },
                warehouses
            ),
        [allowedWarehouseIds, warehouses]
    );
    const activeWarehouses = permittedWarehouses.filter(w => w.isActive !== false);
    const defaultWhId =
        (settings?.defaultWarehouseId && activeWarehouses.some(w => w.id === settings.defaultWarehouseId)
            ? settings.defaultWarehouseId
            : activeWarehouses[0]?.id) || '';

    const activeCustomers = customers.filter(c => c.isActive !== false);
    const selectableCustomers = activeCustomers.length > 0 ? activeCustomers : customers;
    const activeSuppliers = suppliers.filter(s => s.isActive !== false);
    const selectableSuppliers = activeSuppliers.length > 0 ? activeSuppliers : suppliers;

    const isEditing = Boolean(editingInvoice);
    const isDuplicating = Boolean(duplicateInvoice) && !isEditing;
    // النوع الفعلي للفاتورة: عند التعديل أو النسخ يتبع نوع الفاتورة الأصلية وليس وضع النافذة.
    const invoiceKind: 'sales' | 'purchase' = editingInvoice?.kind ?? duplicateInvoice?.kind ?? mode;
    const voucherAppliedOnEdited = useMemo(() => {
        if (!editingInvoice) return 0;
        const map = computeVoucherAppliedByInvoice(vouchers);
        return round2(map.get(editingInvoice.invoice.id) || 0);
    }, [editingInvoice, vouchers]);

    const [partyId, setPartyId] = useState('');
    // مستوى التسعير الفعلي للفاتورة: يُؤخذ من العميل ثم يمكن تغييره لهذه الفاتورة فقط.
    const [pricingLevelName, setPricingLevelName] = useState<string>(DEFAULT_PRICING_LEVEL);
    const [warehouseId, setWarehouseId] = useState('');
    const [date, setDate] = useState(() => getLocalDateString());
    const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('نقدي');
    const [status, setStatus] = useState<InvoiceStatus>('مدفوعة');
    const [paidAmount, setPaidAmount] = useState<number>(0);

    // Total-invoice discount (fixed amount or percentage)
    const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount');
    const [discountValue, setDiscountValue] = useState<number>(0);

    // Invoice-level shipping & additional expenses
    const [shippingFee, setShippingFee] = useState<number>(0);
    const [extraExpenses, setExtraExpenses] = useState<InvoiceExpense[]>([]);

    const [isTaxEnabled, setIsTaxEnabled] = useState<boolean>(configuredTaxRate > 0);
    const [taxRate, setTaxRate] = useState<number>(standardTaxRate);
    const [notes, setNotes] = useState<string>('');
    const [lines, setLines] = useState<InvoiceItem[]>([]);
    const [errorMessage, setErrorMessage] = useState<string>('');
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [savePromptOpen, setSavePromptOpen] = useState(false);
    const [printPayload, setPrintPayload] = useState<InvoicePrintPayload | null>(null);
    const [statementOpen, setStatementOpen] = useState(false);

    const submittingRef = useRef(false);
    const savePromptOpenRef = useRef(false);
    const saveConfirmedRef = useRef(false);
    const pendingPrintRef = useRef(false);
    const formRef = useRef<HTMLFormElement | null>(null);
    const errorRef = useRef<HTMLDivElement | null>(null);
    const linesEndRef = useRef<HTMLDivElement | null>(null);

    // تهيئة النموذج تتم مرة واحدة لكل جلسة فتح، وليس عند كل تغيّر في هوية الخصائص.
    // بعض التبويبات تمرّر suppliers={[]} أو كائن editingInvoice جديداً في كل رسم،
    // وكان ذلك يُعيد تهيئة النموذج أثناء الكتابة ويُمحو إدخال المستخدم.
    const initInputsRef = useRef({
        editingInvoice,
        duplicateInvoice,
        invoiceKind,
        customers,
        selectableCustomers,
        selectableSuppliers,
        permittedWarehouses,
        activeWarehouses,
        defaultWhId,
        items,
        configuredTaxRate,
        standardTaxRate,
        initialLines,
        initialWarehouseId,
        initialPartyId,
        initialNotes,
    });
    initInputsRef.current = {
        editingInvoice,
        duplicateInvoice,
        invoiceKind,
        customers,
        selectableCustomers,
        selectableSuppliers,
        permittedWarehouses,
        activeWarehouses,
        defaultWhId,
        items,
        configuredTaxRate,
        standardTaxRate,
        initialLines,
        initialWarehouseId,
        initialPartyId,
        initialNotes,
    };
    const builderSessionKey = [
        isOpen ? 'open' : 'closed',
        invoiceKind,
        editingInvoice?.invoice.id ?? '',
        duplicateInvoice?.invoice.id ?? '',
    ].join('|');
    const lastBuilderSessionKeyRef = useRef('');

    /** الوحدة الافتراضية للصنف حسب نوع الفاتورة، مع الرجوع للوحدة الأساسية. */
    const getDefaultUnitForKind = (item: Item): ItemUnit =>
        invoiceKind === 'sales' ? getDefaultSaleUnit(item) : getDefaultPurchaseUnit(item);

    /** السعر التلقائي لوحدة محددة حسب نوع الفاتورة ومستوى التسعير المختار. */
    const getAutoUnitPriceForUnit = (item: Item, unit: ItemUnit, levelName: string): number =>
        invoiceKind === 'sales'
            ? resolveUnitSalePrice(item, unit, levelName)
            : resolveUnitPurchasePrice(item, unit);

    /** السعر التلقائي للبند حسب الوحدة الافتراضية للصنف. */
    const getAutoUnitPrice = (itemId: string, levelName: string): number => {
        const item = items.find(i => i.id === itemId);
        if (!item) return 0;
        return getAutoUnitPriceForUnit(item, getDefaultUnitForKind(item), levelName);
    };

    const buildLineForItem = (
        item: Item,
        levelName: string,
        overrides?: Partial<InvoiceItem> & { unit?: ItemUnit }
    ): InvoiceItem => {
        const unit = overrides?.unit ?? getDefaultUnitForKind(item);
        return {
            itemId: item.id,
            quantity: overrides?.quantity ?? 1,
            unitPrice:
                overrides?.unitPrice ?? getAutoUnitPriceForUnit(item, unit, levelName),
            unitId: unit.id,
            unitName: unit.name,
            unitFactor: unit.factor,
            discountPercent: overrides?.discountPercent ?? 0,
            priceManuallyEdited: overrides?.priceManuallyEdited ?? false,
        };
    };

    useEffect(() => {
        if (!isOpen) {
            lastBuilderSessionKeyRef.current = '';
            savePromptOpenRef.current = false;
            saveConfirmedRef.current = false;
            pendingPrintRef.current = false;
            setSavePromptOpen(false);
            setStatementOpen(false);
            return;
        }
        if (lastBuilderSessionKeyRef.current === builderSessionKey) return;
        lastBuilderSessionKeyRef.current = builderSessionKey;
        setIsFullscreen(false);
        savePromptOpenRef.current = false;
        saveConfirmedRef.current = false;
        pendingPrintRef.current = false;
        setSavePromptOpen(false);
        setPrintPayload(null);
        setStatementOpen(false);

        const {
            editingInvoice,
            duplicateInvoice,
            invoiceKind,
            customers,
            selectableCustomers,
            selectableSuppliers,
            permittedWarehouses,
            activeWarehouses,
            defaultWhId,
            items,
            configuredTaxRate,
            standardTaxRate,
            initialLines,
            initialWarehouseId,
            initialPartyId,
            initialNotes,
        } = initInputsRef.current;
        submittingRef.current = false;
        const sourceRecord = editingInvoice || duplicateInvoice;
        const candidateParties = invoiceKind === 'sales' ? selectableCustomers : selectableSuppliers;

        if (sourceRecord) {
            const inv = sourceRecord.invoice;
            const sourcePartyId =
                sourceRecord.kind === 'sales'
                    ? (inv as SalesInvoice).customerId
                    : (inv as PurchaseInvoice).supplierId;
            const preferredWh =
                inv.warehouseId && permittedWarehouses.some(w => w.id === inv.warehouseId)
                    ? inv.warehouseId
                    : defaultWhId;

            setPartyId(sourcePartyId || candidateParties[0]?.id || '');
            const sourceCustomer =
                sourceRecord.kind === 'sales'
                    ? customers.find(c => c.id === sourcePartyId)
                    : undefined;
            setPricingLevelName(
                invoiceKind === 'sales'
                    ? normalizePricingLevelName(
                          (inv as SalesInvoice).pricingLevelName || sourceCustomer?.pricingLevelName
                      )
                    : DEFAULT_PRICING_LEVEL
            );
            setWarehouseId(preferredWh);
            setDate(editingInvoice ? inv.date.slice(0, 10) : getLocalDateString());
            setPaymentMethod(inv.paymentMethod ?? 'نقدي');

            if (editingInvoice) {
                const st: InvoiceStatus = inv.status ?? 'مدفوعة';
                setStatus(st);
                setPaidAmount(inv.paidAmount ?? (st === 'مدفوعة' ? inv.total : 0));
            } else {
                setStatus('مدفوعة');
                setPaidAmount(0);
            }

            if (inv.discountType === 'percent' && (inv.discountValue ?? 0) > 0) {
                setDiscountType('percent');
                setDiscountValue(inv.discountValue ?? 0);
            } else {
                setDiscountType('amount');
                setDiscountValue(inv.discountValue ?? inv.discount ?? 0);
            }

            const expList = inv.extraExpenses ?? [];
            const shippingRow = expList.find(e => e.label === 'مصاريف الشحن والتوصيل');
            const remainingRows = expList.filter(e => e !== shippingRow);
            if (shippingRow) {
                setShippingFee(Number(shippingRow.amount) || 0);
                setExtraExpenses(remainingRows.map(e => ({ ...e })));
            } else if ((inv.expensesTotal ?? 0) > 0 && expList.length === 0) {
                setShippingFee(Number(inv.expensesTotal) || 0);
                setExtraExpenses([]);
            } else {
                setShippingFee(0);
                setExtraExpenses(remainingRows.map(e => ({ ...e })));
            }

            const invTaxRate = inv.taxRate ?? ((inv.taxAmount ?? 0) > 0 ? standardTaxRate : 0);
            const hasTax = invTaxRate > 0 || (inv.taxAmount ?? 0) > 0;
            setIsTaxEnabled(hasTax);
            setTaxRate(hasTax ? (invTaxRate > 0 ? invTaxRate : standardTaxRate) : standardTaxRate);
            setNotes(inv.notes || '');
            setErrorMessage('');
            setLines(
                mergeInvoiceLines(
                    inv.items.map(line => {
                        const item = items.find(i => i.id === line.itemId);
                        if (!item) {
                            return {
                                ...line,
                                discountPercent: line.discountPercent ?? 0,
                                priceManuallyEdited: line.priceManuallyEdited ?? false,
                            };
                        }
                        const display = toDisplayLineValues(item, line);
                        return {
                            itemId: line.itemId,
                            quantity: display.quantity,
                            unitPrice: display.unitPrice,
                            unitId: line.unitId ?? display.unit.id,
                            unitName: line.unitName ?? display.unit.name,
                            unitFactor: line.unitFactor ?? display.unit.factor,
                            discountPercent: line.discountPercent ?? 0,
                            // الفواتير القديمة بلا هذا العلم؛ نعتبر أسعارها قابلة لإعادة التسعير عند تغيير المستوى.
                            priceManuallyEdited: line.priceManuallyEdited ?? false,
                        };
                    })
                )
            );
            return;
        }

        const defaultParty =
            initialPartyId && candidateParties.some(p => p.id === initialPartyId)
                ? initialPartyId
                : candidateParties[0]?.id || '';
        const preferredWh =
            initialWarehouseId && activeWarehouses.some(w => w.id === initialWarehouseId)
                ? initialWarehouseId
                : defaultWhId;
        const defaultWh = activeWarehouses.some(w => w.id === preferredWh)
            ? preferredWh
            : activeWarehouses[0]?.id || '';
        const firstItem = items[0];
        const defaultLevel =
            invoiceKind === 'sales'
                ? normalizePricingLevelName(customers.find(c => c.id === defaultParty)?.pricingLevelName)
                : DEFAULT_PRICING_LEVEL;
        setPartyId(defaultParty);
        setPricingLevelName(defaultLevel);
        setWarehouseId(defaultWh);
        setDate(getLocalDateString());
        setPaymentMethod('نقدي');
        setStatus('مدفوعة');
        setPaidAmount(0);
        setDiscountType('amount');
        setDiscountValue(0);
        setShippingFee(0);
        setExtraExpenses([]);
        const shouldEnableTax = configuredTaxRate > 0;
        setIsTaxEnabled(shouldEnableTax);
        setTaxRate(shouldEnableTax ? configuredTaxRate : standardTaxRate);
        setNotes(initialNotes || '');
        setErrorMessage('');
        if (initialLines && initialLines.length > 0) {
            setLines(
                mergeInvoiceLines(
                    initialLines.map(line => {
                        const manuallyEdited = line.priceManuallyEdited ?? false;
                        const item = items.find(i => i.id === line.itemId);
                        if (!item) {
                            return {
                                ...line,
                                unitPrice:
                                    invoiceKind === 'sales' && !manuallyEdited
                                        ? getAutoUnitPrice(line.itemId, defaultLevel)
                                        : line.unitPrice,
                                discountPercent: line.discountPercent ?? 0,
                                priceManuallyEdited: manuallyEdited,
                            };
                        }
                        const unit = line.unitName || line.unitId
                            ? resolveLineUnit(item, line)
                            : getDefaultUnitForKind(item);
                        return {
                            itemId: line.itemId,
                            quantity: line.quantity,
                            unitPrice:
                                invoiceKind === 'sales' && !manuallyEdited
                                    ? getAutoUnitPriceForUnit(item, unit, defaultLevel)
                                    : line.unitPrice,
                            unitId: unit.id,
                            unitName: unit.name,
                            unitFactor: unit.factor,
                            discountPercent: line.discountPercent ?? 0,
                            priceManuallyEdited: manuallyEdited,
                        };
                    })
                )
            );
        } else {
            setLines(firstItem ? [buildLineForItem(firstItem, defaultLevel)] : []);
        }
    }, [builderSessionKey]);

    // Financial Computations
    const computedLines = lines.map(line => {
        const qty = Math.max(0, Number(line.quantity) || 0);
        const price = Math.max(0, Number(line.unitPrice) || 0);
        const factor = normalizeUnitFactor(line.unitFactor ?? 1);
        const baseQty = toBaseQuantity(qty, factor);
        const basePrice = toBaseUnitPrice(price, factor);
        const pct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
        const lineGross = round2(qty * price);
        const lineDiscount = round2(lineGross * (pct / 100));
        const lineNet = round2(lineGross - lineDiscount);
        return { line, qty, price, factor, baseQty, basePrice, pct, lineGross, lineDiscount, lineNet };
    });

    const grossItemsTotal = round2(computedLines.reduce((s, r) => s + r.lineGross, 0));
    const lineDiscountsTotal = round2(computedLines.reduce((s, r) => s + r.lineDiscount, 0));
    const subtotal = round2(computedLines.reduce((s, r) => s + r.lineNet, 0));

    const safeDiscountValue = Math.max(0, Number(discountValue) || 0);
    const invoiceDiscount =
        discountType === 'percent'
            ? round2(subtotal * (Math.min(100, safeDiscountValue) / 100))
            : round2(Math.min(safeDiscountValue, subtotal));

    const taxableBase = round2(Math.max(0, subtotal - invoiceDiscount));
    const effectiveTaxRate = isTaxEnabled ? Math.min(100, Math.max(0, Number(taxRate) || 0)) : 0;
    const taxAmount = round2((taxableBase * effectiveTaxRate) / 100);

    const safeShipping = round2(Math.max(0, Number(shippingFee) || 0));
    const otherExpensesSum = round2(
        extraExpenses.reduce((s, exp) => s + Math.max(0, Number(exp.amount) || 0), 0)
    );
    const expensesTotal = round2(safeShipping + otherExpensesSum);

    const total = round2(taxableBase + taxAmount + expensesTotal);

    const oldWhIdForDraft = editingInvoice?.invoice.warehouseId || defaultWhId;
    const restoredQtyByItem = useMemo<Record<string, number>>(() => {
        if (!editingInvoice || invoiceKind !== 'sales' || oldWhIdForDraft !== warehouseId) return {};
        const map: Record<string, number> = {};
        for (const line of editingInvoice.invoice.items) {
            map[line.itemId] = (map[line.itemId] || 0) + getLineBaseQuantity(line);
        }
        return map;
    }, [editingInvoice, invoiceKind, oldWhIdForDraft, warehouseId]);

    const salesDraftAlerts = useMemo<SalesLineStockAlert[]>(() => {
        if (!isOpen || invoiceKind !== 'sales' || !warehouseId) return [];
        return evaluateSalesInvoiceDraftAlerts({
            lines,
            items,
            warehouses: permittedWarehouses,
            warehouseId,
            restoredQtyByItem,
        });
    }, [isOpen, invoiceKind, warehouseId, lines, items, permittedWarehouses, restoredQtyByItem]);

    const salesAlertByItemId = useMemo(
        () => new Map(salesDraftAlerts.map(a => [a.item.id, a])),
        [salesDraftAlerts]
    );

    const onSalesDraftAlertsChangeRef = useRef(onSalesDraftAlertsChange);
    onSalesDraftAlertsChangeRef.current = onSalesDraftAlertsChange;

    useEffect(() => {
        const cb = onSalesDraftAlertsChangeRef.current;
        if (!cb) return;
        if (!isOpen || invoiceKind !== 'sales') {
            cb(null);
            return;
        }
        cb({
            warehouseId,
            lines,
            alerts: salesDraftAlerts,
            invoiceId: editingInvoice?.invoice.id,
        });
    }, [isOpen, invoiceKind, warehouseId, lines, salesDraftAlerts, editingInvoice]);

    // مزامنة «المبلغ المدفوع» مع حالة السداد والإجمالي كما في الإصدارات السابقة:
    // مدفوعة = كامل الإجمالي، آجلة = صفر، جزئية = يحتفظ بما أدخله المستخدم ويُقصّ على حدود الإجمالي.
    // نتخطى أول تشغيل بعد تهيئة النموذج حتى لا نكتب فوق المبلغ الجزئي المحفوظ عند فتح فاتورة للتعديل.
    const paidSyncSessionRef = useRef('');
    useEffect(() => {
        if (!isOpen) {
            paidSyncSessionRef.current = '';
            return;
        }
        if (paidSyncSessionRef.current !== builderSessionKey) {
            paidSyncSessionRef.current = builderSessionKey;
            return;
        }
        if (status === 'مدفوعة') {
            setPaidAmount(total);
        } else if (status === 'آجلة') {
            setPaidAmount(0);
        } else {
            setPaidAmount(prev => Math.min(Math.max(0, Number(prev) || 0), total));
        }
    }, [isOpen, builderSessionKey, status, total]);

    useEffect(() => {
        if (!errorMessage) return;
        errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, [errorMessage]);

    const handleStatusChange = (next: InvoiceStatus) => {
        if (next === status) return;
        // المبلغ المدفوع يُزامَن تلقائياً مع الحالة عبر الأثر أعلاه،
        // لذا لا نصفّره عند اختيار «جزئية» حتى يحتفظ بما أدخله المستخدم سابقاً.
        setStatus(next);
        setErrorMessage('');
    };

    const handlePaymentMethodChange = (next: PaymentMethod) => {
        setPaymentMethod(next);
        if (next === 'آجل') {
            handleStatusChange('آجلة');
        }
    };

    /**
     * يطبّق مستوى التسعير على البنود التي لم يعدّل المستخدم سعرها يدوياً فقط.
     * البنود التي كُتب لها سعر يدوياً تحتفظ بسعرها.
     */
    const applyPricingLevel = (nextLevelName: string) => {
        const normalized = normalizePricingLevelName(nextLevelName);
        setPricingLevelName(normalized);
        setErrorMessage('');
        if (invoiceKind !== 'sales') return;
        setLines(prev =>
            prev.map(line => {
                if (line.priceManuallyEdited) return line;
                const item = items.find(i => i.id === line.itemId);
                if (!item) return line;
                const unit = resolveLineUnit(item, line);
                const nextPrice = getAutoUnitPriceForUnit(item, unit, normalized);
                return Math.abs(nextPrice - (Number(line.unitPrice) || 0)) < 0.005
                    ? line
                    : { ...line, unitPrice: nextPrice };
            })
        );
    };

    const handlePartyChange = (nextPartyId: string) => {
        setPartyId(nextPartyId);
        setErrorMessage('');
        if (invoiceKind !== 'sales') return;
        const nextCustomer = customers.find(c => c.id === nextPartyId);
        // المستوى المُعد في ملف العميل هو الافتراضي، ويمكن تغييره بعد ذلك من حقل نوع التسعير.
        applyPricingLevel(nextCustomer?.pricingLevelName || DEFAULT_PRICING_LEVEL);
    };

    const handleAddLine = () => {
        if (items.length === 0) {
            setErrorMessage('لا توجد أصناف مسجلة في النظام؛ أضف أصنافاً أولاً من شاشة الأصناف.');
            return;
        }
        // نفضّل إضافة صنف غير مستخدم بعد، ثم نزيد كمية أول صنف إذا كانت كل الأصناف مضافة بالفعل،
        // حتى لا يظهر نفس المنتج أكثر من مرة في الفاتورة.
        const usedItemIds = new Set(lines.map(line => line.itemId));
        const nextItem = items.find(item => !usedItemIds.has(item.id)) ?? items[0];
        setLines(prev => {
            const existingIndex = prev.findIndex(line => line.itemId === nextItem.id);
            if (existingIndex >= 0) {
                return prev.map((line, idx) =>
                    idx === existingIndex
                        ? { ...line, quantity: (Number(line.quantity) || 0) + 1 }
                        : line
                );
            }
            return [...prev, buildLineForItem(nextItem, pricingLevelName)];
        });
        setErrorMessage('');
        requestAnimationFrame(() => linesEndRef.current?.scrollIntoView({ block: 'nearest' }));
    };

    const handleRemoveLine = (index: number) => {
        setLines(prev => prev.filter((_, idx) => idx !== index));
    };

    const handleLineChange = (index: number, field: keyof InvoiceItem, value: string | number) => {
        setLines(prev => {
            // اختيار صنف موجود بالفعل لا يُنشئ بنداً مكرراً؛ تُضاف كمية البند الحالي إلى البند الموجود.
            if (field === 'itemId') {
                const nextItemId = String(value);
                if (!nextItemId) return prev;
                const nextItem = items.find(item => item.id === nextItemId);
                if (!nextItem) return prev;
                const duplicateIndex = prev.findIndex(
                    (other, idx) => idx !== index && other.itemId === nextItemId
                );
                if (duplicateIndex >= 0) {
                    const moved = prev[index];
                    const existing = prev[duplicateIndex];
                    const existingFactor = normalizeUnitFactor(existing.unitFactor ?? 1);
                    const movedBaseQty = toBaseQuantity(
                        Number(moved?.quantity) || 0,
                        normalizeUnitFactor(moved?.unitFactor ?? 1)
                    );
                    const nextQuantity =
                        (Number(existing.quantity) || 0) + fromBaseQuantity(movedBaseQty, existingFactor);
                    const nextLines = [...prev];
                    nextLines[duplicateIndex] = {
                        ...existing,
                        quantity: nextQuantity,
                        ...(existing.baseQuantity !== undefined
                            ? { baseQuantity: toBaseQuantity(nextQuantity, existingFactor) }
                            : {}),
                    };
                    nextLines.splice(index, 1);
                    return nextLines;
                }
                const nextLine = buildLineForItem(nextItem, pricingLevelName, {
                    quantity: Number(prev[index]?.quantity) || 1,
                    discountPercent: prev[index]?.discountPercent ?? 0,
                });
                return prev.map((line, idx) => (idx === index ? nextLine : line));
            }

            return prev.map((line, idx) => {
                if (idx !== index) return line;
                if (field === 'unitId') {
                    const item = items.find(i => i.id === line.itemId);
                    if (!item) return line;
                    const selectedUnitId = String(value);
                    const unit =
                        selectedUnitId && selectedUnitId === line.unitId
                            ? resolveLineUnit(item, line)
                            : findItemUnit(item, selectedUnitId);
                    return {
                        ...line,
                        unitId: unit.id,
                        unitName: unit.name,
                        unitFactor: unit.factor,
                        // تغيير الوحدة يستلزم إعادة تسعير البند تلقائياً حسب سعر الوحدة الجديدة.
                        unitPrice: getAutoUnitPriceForUnit(item, unit, pricingLevelName),
                        priceManuallyEdited: false,
                    };
                }
                if (field === 'discountPercent') {
                    const clamped = Math.min(100, Math.max(0, Number(value) || 0));
                    return { ...line, discountPercent: clamped };
                }
                if (field === 'unitPrice') {
                    return { ...line, unitPrice: Math.max(0, Number(value) || 0), priceManuallyEdited: true };
                }
                return {
                    ...line,
                    [field]: Number(value),
                };
            });
        });
        setErrorMessage('');
    };

    const handleAddExpenseRow = (presetLabel = '') => {
        setExtraExpenses(prev => [
            ...prev,
            {
                id: `exp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                label: presetLabel,
                amount: 0,
            },
        ]);
    };

    const handleUpdateExpenseRow = (id: string, field: 'label' | 'amount', value: string | number) => {
        setExtraExpenses(prev =>
            prev.map(exp =>
                exp.id === id
                    ? {
                          ...exp,
                          [field]: field === 'amount' ? Math.max(0, Number(value) || 0) : String(value),
                      }
                    : exp
            )
        );
    };

    const handleRemoveExpenseRow = (id: string) => {
        setExtraExpenses(prev => prev.filter(exp => exp.id !== id));
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (submittingRef.current) return;
        // نستهلك القرار فوراً؛ أي فشل في تحققات الحفظ يعيد النافذة المنبثقة في المحاولة التالية.
        const saveConfirmed = saveConfirmedRef.current;
        const confirmedPrint = pendingPrintRef.current;
        saveConfirmedRef.current = false;
        pendingPrintRef.current = false;
        // النقر المتكرر على زر الحفظ أثناء عرض نافذة الاختيار لا يجب أن يبدأ حفظاً ثانياً.
        if (savePromptOpenRef.current && !saveConfirmed) return;
        setErrorMessage('');

        if (!partyId) {
            setErrorMessage(invoiceKind === 'sales' ? 'يرجى اختيار العميل.' : 'يرجى اختيار المورد.');
            return;
        }
        if (!isValidDateString(date)) {
            setErrorMessage('يرجى تحديد تاريخ صحيح للفاتورة.');
            return;
        }
        const selectedWh = warehouses.find(w => w.id === warehouseId);
        if (!warehouseId || !selectedWh) {
            setErrorMessage('يرجى اختيار المستودع.');
            return;
        }
        if (selectedWh.isActive === false) {
            setErrorMessage(`المستودع "${selectedWh.name}" معطل حالياً؛ يرجى اختيار مستودع نشط.`);
            return;
        }
        if (lines.length === 0) {
            setErrorMessage('يرجى إضافة صنف واحد على الأقل إلى الفاتورة.');
            return;
        }
        for (const line of lines) {
            const pct = Number(line.discountPercent) || 0;
            if (!line.itemId || line.quantity <= 0 || line.unitPrice < 0 || pct < 0 || pct > 100) {
                setErrorMessage('يرجى التحقق من صحة الأصناف والكميات والأسعار ونسب الخصم في جميع البنود.');
                return;
            }
            const targetItem = items.find(item => item.id === line.itemId);
            if (!targetItem) {
                setErrorMessage('أحد بنود الفاتورة يشير إلى صنف غير موجود؛ يرجى اختيار صنف آخر.');
                return;
            }
            const unit = resolveLineUnit(targetItem, line);
            if (line.unitId && unit.id !== line.unitId) {
                setErrorMessage(
                    `الوحدة المختارة للصنف "${targetItem.name}" لم تعد موجودة؛ يرجى إعادة اختيار الوحدة.`
                );
                return;
            }
            // نعتمد معامل التحويل المثبت في البند إن وُجد، ليبقى متسقاً مع الكميات المحفوظة.
            const declaredFactor = line.unitFactor === undefined || line.unitFactor === null
                ? normalizeUnitFactor(unit.factor)
                : Number(line.unitFactor);
            if (!Number.isFinite(declaredFactor) || declaredFactor <= 0) {
                setErrorMessage(`معامل تحويل الوحدة للصنف "${targetItem.name}" غير صالح.`);
                return;
            }
            const factor = declaredFactor;
            if (invoiceKind === 'sales') {
                const unitForLimits = { ...unit, factor };
                const basePrice = toBaseUnitPrice(line.unitPrice, factor);
                const minBase = getEffectiveMinSaleBase(targetItem, unitForLimits);
                const maxBase = getEffectiveMaxSaleBase(targetItem, unitForLimits);
                if (minBase !== undefined && basePrice + 0.000001 < minBase) {
                    setErrorMessage(
                        `سعر بيع الصنف "${targetItem.name}" بوحدة "${unit.name}" أقل من الحد الأدنى المسموح (${formatMoney(
                            minBase * factor
                        )} ${currencySymbol} للوحدة، أي ${formatMoney(minBase)} ${currencySymbol} للوحدة الأساسية).`
                    );
                    return;
                }
                if (maxBase !== undefined && basePrice - 0.000001 > maxBase) {
                    setErrorMessage(
                        `سعر بيع الصنف "${targetItem.name}" بوحدة "${unit.name}" أعلى من الحد الأقصى المسموح (${formatMoney(
                            maxBase * factor
                        )} ${currencySymbol} للوحدة، أي ${formatMoney(maxBase)} ${currencySymbol} للوحدة الأساسية).`
                    );
                    return;
                }
            }
        }
        for (const exp of extraExpenses) {
            if (exp.amount > 0 && !exp.label.trim()) {
                setErrorMessage('يرجى كتابة وصف المصروف الإضافي أو حذف الصف الفارغ.');
                return;
            }
        }

        const effectivePaid =
            status === 'مدفوعة'
                ? total
                : status === 'آجلة'
                ? 0
                : round2(Math.min(Math.max(0, Number(paidAmount) || 0), total));

        if (isEditing && voucherAppliedOnEdited > 0) {
            if (total < voucherAppliedOnEdited - 0.01) {
                setErrorMessage(
                    `إجمالي الفاتورة المعدّل (${formatMoney(total)}) أقل من قيمة السندات المرتبطة المسددة بالفعل (${formatMoney(voucherAppliedOnEdited)} ${currencySymbol}).`
                );
                return;
            }
            if (effectivePaid < voucherAppliedOnEdited - 0.01) {
                setErrorMessage(
                    `المبلغ المدفوع لا يمكن أن يقل عن إجمالي السندات المرتبطة بالفاتورة (${formatMoney(voucherAppliedOnEdited)} ${currencySymbol}).`
                );
                return;
            }
        }

        const newQtyByItem: Record<string, number> = {};
        for (const line of lines) {
            const item = items.find(i => i.id === line.itemId);
            const resolvedFactor = item
                ? normalizeUnitFactor(resolveLineUnit(item, line).factor)
                : normalizeUnitFactor(line.unitFactor ?? 1);
            const factor = line.unitFactor === undefined || line.unitFactor === null
                ? resolvedFactor
                : normalizeUnitFactor(line.unitFactor);
            newQtyByItem[line.itemId] =
                (newQtyByItem[line.itemId] || 0) + toBaseQuantity(Number(line.quantity) || 0, factor);
        }

        const oldWhId = editingInvoice?.invoice.warehouseId || defaultWhId;
        const oldQtyByItem: Record<string, number> = {};
        if (editingInvoice) {
            for (const line of editingInvoice.invoice.items) {
                oldQtyByItem[line.itemId] = (oldQtyByItem[line.itemId] || 0) + getLineBaseQuantity(line);
            }
        }

        // Validate warehouse stock balances cleanly (accounting for old lines when editing)
        if (invoiceKind === 'sales') {
            for (const [itemId, requiredQty] of Object.entries(newQtyByItem)) {
                const targetItem = items.find(i => i.id === itemId);
                const currentAvail = targetItem?.stock[warehouseId] || 0;
                const restoredIfSameWh = editingInvoice && oldWhId === warehouseId ? oldQtyByItem[itemId] || 0 : 0;
                const effectiveAvail = currentAvail + restoredIfSameWh;
                if (effectiveAvail < requiredQty) {
                    setErrorMessage(
                        `الرصيد غير كافٍ للصنف "${targetItem?.name}" في المستودع المحدد (المتوفر: ${formatArabicNumber(effectiveAvail)}، المطلوب: ${formatArabicNumber(requiredQty)}).`
                    );
                    return;
                }
            }
        } else if (editingInvoice && oldWhId) {
            for (const [itemId, oldQty] of Object.entries(oldQtyByItem)) {
                const targetItem = items.find(i => i.id === itemId);
                const currentOldWh = targetItem?.stock[oldWhId] || 0;
                const nextInOldWh =
                    oldWhId === warehouseId
                        ? currentOldWh - oldQty + (newQtyByItem[itemId] || 0)
                        : currentOldWh - oldQty;
                if (nextInOldWh < 0) {
                    setErrorMessage(
                        `لا يمكن تقليل أو نقل كمية الصنف "${targetItem?.name}" لأن جزءاً منها تم صرفه من المستودع (المتاح حالياً: ${formatArabicNumber(currentOldWh)}).`
                    );
                    return;
                }
            }
        }

        // بعد نجاح كل التحققات نعرض نافذة اختيار طريقة الحفظ، ولا ننفّذ أي تغيير قبل الاختيار.
        if (!saveConfirmed) {
            savePromptOpenRef.current = true;
            setSavePromptOpen(true);
            return;
        }
        const shouldPrint = confirmedPrint;
        savePromptOpenRef.current = false;
        setSavePromptOpen(false);

        // منع الحفظ المزدوج عند النقر السريع على زر الحفظ
        submittingRef.current = true;

        const normalizedStatus: InvoiceStatus =
            effectivePaid >= total - 0.01 ? 'مدفوعة' : effectivePaid > 0.01 ? 'جزئية' : 'آجلة';

        // Update warehouse stock atomically
        setItems(prevItems =>
            prevItems.map(item => {
                const oldQty = editingInvoice ? oldQtyByItem[item.id] || 0 : 0;
                const newQty = newQtyByItem[item.id] || 0;
                if (!oldQty && !newQty) return item;

                const nextStock = { ...item.stock };
                if (editingInvoice && oldWhId && oldQty > 0) {
                    const prevOldWh = nextStock[oldWhId] || 0;
                    nextStock[oldWhId] = invoiceKind === 'sales' ? prevOldWh + oldQty : Math.max(0, prevOldWh - oldQty);
                }
                if (newQty > 0) {
                    const baseNewWh = nextStock[warehouseId] || 0;
                    nextStock[warehouseId] = invoiceKind === 'sales' ? baseNewWh - newQty : baseNewWh + newQty;
                }

                const lastLineForPrice = [...lines].reverse().find(l => l.itemId === item.id);
                const lastLineBasePrice = lastLineForPrice
                    ? toBaseUnitPrice(
                          Number(lastLineForPrice.unitPrice) || 0,
                          normalizeUnitFactor(resolveLineUnit(item, lastLineForPrice).factor)
                      )
                    : 0;
                return {
                    ...item,
                    ...(invoiceKind === 'purchase' && lastLineForPrice && lastLineBasePrice > 0
                        ? { purchasePrice: lastLineBasePrice }
                        : {}),
                    stock: nextStock,
                };
            })
        );

        let invoiceId = editingInvoice?.invoice.id || '';
        if (!invoiceId) {
            const salesPrefix = sanitizeInvoicePrefix(settings?.invoicePrefixSales, 'SINV');
            const purchasePrefix = sanitizeInvoicePrefix(settings?.invoicePrefixPurchase, 'PINV');
            const activePrefix = invoiceKind === 'sales' ? salesPrefix : purchasePrefix;
            const existingSet = new Set(existingInvoiceIds);
            invoiceId = `${activePrefix}-${Date.now().toString().slice(-5)}${Math.floor(10 + Math.random() * 89)}`;
            while (existingSet.has(invoiceId)) {
                invoiceId = `${activePrefix}-${Date.now().toString().slice(-5)}${Math.floor(100 + Math.random() * 899)}`;
            }
        }

        const sanitizedLines: InvoiceItem[] = computedLines.map(r => ({
            itemId: r.line.itemId,
            quantity: r.qty,
            unitPrice: r.price,
            unitId: r.line.unitId,
            unitName: r.line.unitName,
            unitFactor: r.factor,
            baseUnitPrice: r.basePrice,
            baseQuantity: r.baseQty,
            ...(r.pct > 0 ? { discountPercent: r.pct, discountAmount: r.lineDiscount } : {}),
            ...(r.line.priceManuallyEdited ? { priceManuallyEdited: true } : {}),
        }));

        const consolidatedExpenses: InvoiceExpense[] = [
            ...(safeShipping > 0
                ? [{ id: `exp_ship_${Date.now()}`, label: 'مصاريف الشحن والتوصيل', amount: safeShipping }]
                : []),
            ...extraExpenses
                .filter(e => e.amount > 0 && e.label.trim() !== '')
                .map(e => ({ ...e, label: e.label.trim(), amount: round2(e.amount) })),
        ];

        // Log / replace stock transactions for this invoice
        const txStamp = Date.now();
        const txDateIso = toInvoiceDateIso(date);
        const invoiceMovementNote =
            invoiceKind === 'sales'
                ? `صرف بموجب فاتورة مبيعات ${invoiceId}`
                : `توريد بموجب فاتورة مشتريات ${invoiceId}`;
        const trimmedNotes = notes.trim();
        const newTransactions: Transaction[] = sanitizedLines.map((line, idx) => ({
            id: `t_${txStamp}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
            date: txDateIso,
            type: invoiceKind === 'sales' ? 'إذن صرف' : 'إذن إضافة',
            itemId: line.itemId,
            quantity: getLineBaseQuantity(line),
            warehouseId,
            reference: invoiceId,
            ...(currentUserName ? { performedBy: currentUserName } : {}),
            notes: trimmedNotes ? `${invoiceMovementNote} — ${trimmedNotes}` : invoiceMovementNote,
        }));
        setTransactions(prev => [...newTransactions, ...prev.filter(tx => tx.reference !== invoiceId)]);

        const commonPayload = {
            id: invoiceId,
            date,
            warehouseId,
            items: sanitizedLines,
            subtotal,
            discount: invoiceDiscount,
            ...(invoiceDiscount > 0 ? { discountType, discountValue: safeDiscountValue } : {}),
            taxRate: effectiveTaxRate,
            taxAmount,
            ...(consolidatedExpenses.length > 0
                ? { extraExpenses: consolidatedExpenses, expensesTotal }
                : {}),
            total,
            paidAmount: effectivePaid,
            status: normalizedStatus,
            paymentMethod,
            notes: notes.trim() || undefined,
        };

        let savedInvoice: SalesInvoice | PurchaseInvoice;
        if (invoiceKind === 'sales') {
            const nextInvoice: SalesInvoice = {
                ...commonPayload,
                customerId: partyId,
                pricingLevelName: normalizePricingLevelName(pricingLevelName) || undefined,
            };
            savedInvoice = nextInvoice;
            setSalesInvoices(prev =>
                isEditing ? prev.map(inv => (inv.id === invoiceId ? nextInvoice : inv)) : [nextInvoice, ...prev]
            );
        } else {
            const nextInvoice: PurchaseInvoice = {
                ...commonPayload,
                supplierId: partyId,
            };
            savedInvoice = nextInvoice;
            setPurchaseInvoices(prev =>
                isEditing ? prev.map(inv => (inv.id === invoiceId ? nextInvoice : inv)) : [nextInvoice, ...prev]
            );
        }

        if (shouldPrint) {
            const party =
                invoiceKind === 'sales'
                    ? customers.find(c => c.id === partyId)
                    : suppliers.find(s => s.id === partyId);
            const docKey = `invoice:${invoiceKind}:${invoiceId}`;
            setPrintPayload({
                kind: 'invoice',
                docKey,
                title: `${invoiceKind === 'sales' ? 'فاتورة مبيعات' : 'فاتورة مشتريات'} ${toArabicDigits(invoiceId)}`,
                invoiceKind,
                invoice: savedInvoice,
                items,
                party: party
                    ? {
                          name: party.name,
                          contact: party.contact,
                          taxNumber: party.taxNumber,
                          address: party.address,
                      }
                    : undefined,
                warehouseName: warehouses.find(w => w.id === warehouseId)?.name || 'المخزن الرئيسي',
                warehouseLocation: warehouses.find(w => w.id === warehouseId)?.location,
                settings,
            });
        } else {
            setPrintPayload(null);
        }

        if (isEditing) {
            onUpdated?.(invoiceId);
        } else {
            onCreated?.(invoiceId);
        }
        onClose();
    };

    const closeSavePrompt = () => {
        savePromptOpenRef.current = false;
        saveConfirmedRef.current = false;
        pendingPrintRef.current = false;
        setSavePromptOpen(false);
    };

    const handleBuilderClose = () => {
        // مفتاح Escape في النافذة المنبثقة يجب أن يغلقها فقط، لا نافذة الفاتورة.
        if (savePromptOpen || statementOpen) return;
        onClose();
    };

    const confirmSaveChoice = (shouldPrint: boolean) => {
        saveConfirmedRef.current = true;
        pendingPrintRef.current = shouldPrint;
        savePromptOpenRef.current = false;
        setSavePromptOpen(false);
        if (!formRef.current) {
            saveConfirmedRef.current = false;
            pendingPrintRef.current = false;
            return;
        }
        requestAnimationFrame(() => formRef.current?.requestSubmit());
    };

    const parties = invoiceKind === 'sales' ? selectableCustomers : selectableSuppliers;
    const selectedParty =
        invoiceKind === 'sales' ? customers.find(c => c.id === partyId) : suppliers.find(s => s.id === partyId);
    // نضمن ظهور الطرف المرتبط بالفاتورة حتى لو كان معطلاً أو خارج القائمة القابلة للاختيار،
    // حتى لا تعرض القائمة عميلاً آخر بينما تحتفظ الفاتورة بمعرّف مختلف.
    const partyOptions: PartyOption[] =
        selectedParty && !parties.some(p => p.id === selectedParty.id)
            ? [selectedParty, ...parties]
            : parties;
    const selectedCustomer =
        invoiceKind === 'sales' ? customers.find(c => c.id === partyId) : undefined;
    // رصيد الطرف المختار محسوب لحظياً من الفواتير والسندات والمدفوعات، ومطابق لرصيد شاشات العملاء والموردين.
    const partyBalanceSummary = useMemo(() => {
        if (!partyId) return null;
        if (invoiceKind === 'sales') {
            return computeCustomerBalances(customers, salesInvoices, vouchers).get(partyId) ?? null;
        }
        return computeSupplierBalances(suppliers, purchaseInvoices, vouchers).get(partyId) ?? null;
    }, [partyId, invoiceKind, customers, suppliers, salesInvoices, purchaseInvoices, vouchers]);
    const partyBalanceLabel = useMemo(() => {
        const net = partyBalanceSummary?.netBalance ?? 0;
        if (invoiceKind === 'sales') {
            if (net > 0.01) return 'مستحق على العميل';
            if (net < -0.01) return 'دفعة مقدمة للعميل';
            return 'الرصيد مطابق';
        }
        if (net > 0.01) return 'مستحق للمورد';
        if (net < -0.01) return 'دفعة مقدمة من المورد';
        return 'الرصيد مطابق';
    }, [partyBalanceSummary, invoiceKind]);
    const pricingLevelOptions = useMemo(() => {
        const names = collectPricingLevelNames(items);
        const current = normalizePricingLevelName(pricingLevelName);
        if (current && !names.some(name => name.toLowerCase() === current.toLowerCase())) {
            names.unshift(current);
        }
        return names;
    }, [items, pricingLevelName]);
    const pricingLevelHasPrices = (name: string) =>
        items.some(item =>
            (item.priceLevels || []).some(
                level => normalizePricingLevelName(level.name).toLowerCase() === name.toLowerCase()
            )
        );

    // خيارات المستودع تشمل المستودع الحالي للفاتورة حتى لو أصبح معطلاً، مع تمييزه،
    // بدلاً من إظهار مستودع آخر بينما يحتفظ النموذج بمعرّف المستودع القديم.
    const warehouseOptions = useMemo(() => {
        const options: Warehouse[] = activeWarehouses.map(wh => ({ ...wh }));
        if (warehouseId && !options.some(wh => wh.id === warehouseId)) {
            const current = warehouses.find(wh => wh.id === warehouseId);
            if (current) options.unshift(current);
        }
        return options;
    }, [activeWarehouses, warehouseId, warehouses]);
    const effectivePaidPreview =
        status === 'مدفوعة'
            ? total
            : status === 'آجلة'
            ? 0
            : round2(Math.min(Math.max(0, Number(paidAmount) || 0), total));
    const displayedPaidAmount =
        status === 'مدفوعة' ? total : status === 'آجلة' ? 0 : effectivePaidPreview;
    const remainingPreview = round2(Math.max(0, total - effectivePaidPreview));
    const partyNetBalance = partyBalanceSummary?.netBalance ?? 0;

    // الرصيد السابق للفاتورة: عند التعديل نستبعد أثر الفاتورة المحفوظة من رصيد الطرف الحالي،
    // ثم نضيف متبقي الفاتورة الحالية للحصول على الرصيد بعدها دون ازدواج محاسبي.
    const editingInvoicePartyId = editingInvoice
        ? editingInvoice.kind === 'sales'
            ? editingInvoice.invoice.customerId
            : editingInvoice.invoice.supplierId
        : '';
    const savedInvoiceRemainingForPreviousBalance =
        editingInvoice && editingInvoicePartyId === partyId
            ? (() => {
                  const savedInvoice = editingInvoice.invoice;
                  const savedTotal = round2(savedInvoice.total);
                  const savedPaid = round2(
                      Math.min(
                          savedInvoice.paidAmount ??
                              (savedInvoice.status === 'مدفوعة' ? savedTotal : 0),
                          savedTotal
                      )
                  );
                  return round2(Math.max(0, savedTotal - savedPaid));
              })()
            : 0;
    const previousPartyBalancePreview = computeInvoiceBalancePreview({
        partyCurrentBalance: partyBalanceSummary?.netBalance ?? 0,
        savedInvoiceRemaining: savedInvoiceRemainingForPreviousBalance,
        currentInvoiceTotal: total,
        currentInvoicePaid: effectivePaidPreview,
    });
    const previousPartyBalance = previousPartyBalancePreview.previousBalance;
    const balanceAfterInvoice = previousPartyBalancePreview.balanceAfterInvoice;

    // تحويل قيمة الخصم عند تبديل نوعه (مبلغ ↔ نسبة) بدلاً من تصفيرها وفقدان القيمة.
    const handleDiscountTypeChange = (next: 'amount' | 'percent') => {
        if (next === discountType) return;
        if (next === 'percent') {
            const pct = subtotal > 0 ? round2((invoiceDiscount / subtotal) * 100) : 0;
            setDiscountType('percent');
            setDiscountValue(Math.min(100, Math.max(0, pct)));
        } else {
            setDiscountType('amount');
            setDiscountValue(invoiceDiscount);
        }
    };

    return (
        <>
        <Modal
            isOpen={isOpen}
            onClose={handleBuilderClose}
            size="2xl"
            closeOnBackdrop={false}
            fullscreen={isFullscreen}
            headerActions={
                <button
                    type="button"
                    onClick={() => setIsFullscreen(prev => !prev)}
                    aria-label={isFullscreen ? 'إغلاق وضع شاشة كاملة' : 'فتح وضع شاشة كاملة'}
                    aria-pressed={isFullscreen}
                    title={isFullscreen ? 'العودة إلى الحجم العادي' : 'فتح شاشة كاملة'}
                    className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium text-gray-300 hover:text-white hover:bg-gray-700/80 border border-gray-700/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                    {isFullscreen ? (
                        <ArrowsPointingInIcon className="w-4 h-4" />
                    ) : (
                        <ArrowsPointingOutIcon className="w-4 h-4" />
                    )}
                    <span className="hidden sm:inline">{isFullscreen ? 'تصغير' : 'شاشة كاملة'}</span>
                </button>
            }
            title={
                isEditing
                    ? invoiceKind === 'sales'
                        ? `تعديل فاتورة المبيعات — ${toArabicDigits(editingInvoice?.invoice.id)}`
                        : `تعديل فاتورة المشتريات — ${toArabicDigits(editingInvoice?.invoice.id)}`
                    : isDuplicating
                    ? invoiceKind === 'sales'
                        ? `نسخ فاتورة مبيعات — ${toArabicDigits(duplicateInvoice?.invoice.id)}`
                        : `نسخ فاتورة مشتريات — ${toArabicDigits(duplicateInvoice?.invoice.id)}`
                    : invoiceKind === 'sales'
                    ? 'إنشاء فاتورة مبيعات جديدة'
                    : 'إنشاء فاتورة مشتريات جديدة'
            }
            subtitle={
                isEditing
                    ? 'تُحدَّث الفروقات المخزنية وأذونات المستودع والقيود الآلية فور حفظ التعديلات'
                    : isDuplicating
                    ? 'نسخة جديدة من فاتورة سابقة؛ لن تتأثر الفاتورة الأصلية إلا بعد الحفظ'
                    : invoiceKind === 'sales'
                    ? 'تُخصم الكميات تلقائياً من المستودع مع دعم خصومات الأصناف والمصاريف والخصم الإجمالي'
                    : 'تُضاف الكميات للمستودع وتُحدث تكلفة الشراء وتُرحّل للحسابات'
            }
            footer={
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-300">
                        <span>
                            الإجمالي المستحق:{' '}
                            <strong className="font-mono tabular-nums text-emerald-400 text-sm">
                                {formatMoney(total)} {currencySymbol}
                            </strong>
                        </span>
                        {remainingPreview > 0.01 && (
                            <span className="text-amber-400 font-mono tabular-nums">
                                المتبقي: {formatMoney(remainingPreview)} {currencySymbol}
                            </span>
                        )}
                        <span className="text-gray-500 font-mono tabular-nums">
                            {formatArabicNumber(lines.length)} بند
                        </span>
                    </div>
                    <div className="flex items-center gap-3">
                        <button
                            type="button"
                            onClick={handleBuilderClose}
                            className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            form="invoice-builder-form"
                            className="px-6 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-lg transition-colors whitespace-nowrap shrink-0"
                        >
                            {isEditing
                                ? 'حفظ التعديلات وتحديث المخزون'
                                : invoiceKind === 'sales'
                                ? 'حفظ وصرف من المخزن'
                                : 'حفظ وترحيل للمستودع'}
                        </button>
                    </div>
                </div>
            }
        >
            <form ref={formRef} id="invoice-builder-form" onSubmit={handleSubmit} className="space-y-6">
                {allowModeSwitch && onModeChange && !isEditing && !isDuplicating && (
                    <div className="flex items-center justify-between border-b border-gray-700 pb-4">
                        <span className="text-sm font-medium text-gray-300">نوع الفاتورة</span>
                        <div className="inline-flex bg-gray-900 p-1 rounded-lg border border-gray-700">
                            <button
                                type="button"
                                onClick={() => onModeChange('sales')}
                                className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                    invoiceKind === 'sales' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                                }`}
                            >
                                فاتورة مبيعات
                            </button>
                            <button
                                type="button"
                                onClick={() => onModeChange('purchase')}
                                className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                    invoiceKind === 'purchase' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                                }`}
                            >
                                فاتورة مشتريات
                            </button>
                        </div>
                    </div>
                )}

                {isEditing && voucherAppliedOnEdited > 0 && (
                    <div className="p-3.5 rounded-lg bg-amber-950/40 border border-amber-500/40 text-amber-200 text-xs">
                        توجد سندات مالية مرتبطة بهذه الفاتورة بقيمة{' '}
                        <span className="font-mono tabular-nums font-bold">
                            {formatMoney(voucherAppliedOnEdited)} {currencySymbol}
                        </span>
                        ؛ تم قفل تغيير {invoiceKind === 'sales' ? 'العميل' : 'المورد'} ولا يمكن تقليل الإجمالي أو المدفوع عن هذه القيمة.
                    </div>
                )}

                {errorMessage && (
                    <div
                        ref={errorRef}
                        role="alert"
                        aria-live="assertive"
                        className="p-3.5 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-sm"
                    >
                        {errorMessage}
                    </div>
                )}

                {/* Metadata Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                    <div>
                        <label className="block text-xs font-medium text-gray-400 mb-1.5">
                            {invoiceKind === 'sales' ? 'العميل' : 'المورد'}
                        </label>
                        <PartySelector
                            options={partyOptions}
                            value={partyId}
                            onChange={handlePartyChange}
                            disabled={isEditing && voucherAppliedOnEdited > 0}
                            ariaLabel={invoiceKind === 'sales' ? 'بحث واختيار العميل' : 'بحث واختيار المورد'}
                            emptyLabel={
                                invoiceKind === 'sales' ? 'لا يوجد عملاء مسجلون' : 'لا يوجد موردون مسجلون'
                            }
                            searchPlaceholder={
                                invoiceKind === 'sales'
                                    ? 'ابحث باسم العميل أو الهاتف أو التصنيف...'
                                    : 'ابحث باسم المورد أو الهاتف أو التصنيف...'
                            }
                            entityLabel={invoiceKind === 'sales' ? 'عميل' : 'مورد'}
                        />
                    </div>

                    {selectedParty && (
                        <div>
                            <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                رصيد {invoiceKind === 'sales' ? 'العميل' : 'المورد'}
                            </label>
                            <button
                                type="button"
                                onClick={() => setStatementOpen(true)}
                                title={
                                    invoiceKind === 'sales'
                                        ? 'فتح كشف حساب العميل التفصيلي'
                                        : 'فتح كشف حساب المورد التفصيلي'
                                }
                                aria-label={
                                    invoiceKind === 'sales'
                                        ? 'فتح كشف حساب العميل من داخل الفاتورة'
                                        : 'فتح كشف حساب المورد من داخل الفاتورة'
                                }
                                className={`w-full flex items-center justify-between gap-2 bg-gray-900 px-3 py-2 rounded-lg border border-gray-700 hover:border-indigo-500/70 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm transition-colors ${
                                    partyNetBalance > 0.01
                                        ? 'text-amber-300'
                                        : partyNetBalance < -0.01
                                        ? 'text-sky-300'
                                        : 'text-emerald-300'
                                }`}
                            >
                                <span className="font-mono tabular-nums font-bold truncate">
                                    {formatMoney(partyNetBalance)} {currencySymbol}
                                </span>
                                <DocumentTextIcon className="w-4 h-4 text-indigo-300 shrink-0" />
                            </button>
                            <p className="mt-1 text-[11px] leading-relaxed text-gray-500">
                                {partyBalanceLabel} — اضغط لعرض كشف الحساب
                            </p>
                        </div>
                    )}

                    {invoiceKind === 'sales' && (
                        <div>
                            <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                نوع التسعير
                            </label>
                            <select
                                value={pricingLevelName}
                                onChange={e => applyPricingLevel(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                            >
                                <option value={DEFAULT_PRICING_LEVEL}>السعر الافتراضي للصنف</option>
                                {pricingLevelOptions.map(name => (
                                    <option key={name} value={name}>
                                        {name}
                                        {!pricingLevelHasPrices(name) ? ' (بدون أسعار محددة)' : ''}
                                    </option>
                                ))}
                            </select>
                            <p className="mt-1 text-[11px] leading-relaxed text-gray-500">
                                {selectedCustomer?.pricingLevelName
                                    ? `مستوى العميل: ${normalizePricingLevelName(selectedCustomer.pricingLevelName)} — يمكنك تغييره لهذه الفاتورة.`
                                    : 'يُستخدم سعر البيع الافتراضي ما لم يُحدد للعميل مستوى تسعير.'}
                            </p>
                        </div>
                    )}

                    <div>
                        <label className="block text-xs font-medium text-gray-400 mb-1.5">
                            {invoiceKind === 'sales' ? 'المستودع المصدر منه' : 'المستودع المستلم'}
                        </label>
                        <select
                            value={warehouseId}
                            onChange={e => {
                                setWarehouseId(e.target.value);
                                setErrorMessage('');
                            }}
                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                        >
                            {warehouseOptions.length === 0 ? (
                                <option value="">لا توجد مستودعات نشطة</option>
                            ) : (
                                warehouseOptions.map(wh => (
                                    <option key={wh.id} value={wh.id}>
                                        {wh.name}
                                        {wh.isActive === false ? ' (معطل)' : ''}
                                    </option>
                                ))
                            )}
                        </select>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-400 mb-1.5">تاريخ الفاتورة</label>
                        <input
                            type="date"
                            value={date}
                            onChange={e => {
                                setDate(e.target.value);
                                setErrorMessage('');
                            }}
                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono tabular-nums"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-400 mb-1.5">طريقة الدفع</label>
                        <select
                            value={paymentMethod}
                            onChange={e => handlePaymentMethodChange(e.target.value as PaymentMethod)}
                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                        >
                            <option value="نقدي">نقدي</option>
                            <option value="تحويل بنكي">تحويل بنكي</option>
                            <option value="بطاقة">بطاقة</option>
                            <option value="آجل">آجل</option>
                        </select>
                    </div>
                </div>

                {selectedParty &&
                    (selectedParty.phone ||
                        selectedParty.category ||
                        selectedParty.paymentTermsDays ||
                        selectedParty.taxNumber) && (
                        <div className="px-4 py-2.5 rounded-lg bg-gray-900/50 border border-gray-700/70 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-300">
                            <span className="font-semibold text-white">{selectedParty.name}</span>
                            {selectedParty.category && (
                                <>
                                    <span aria-hidden="true" className="text-gray-600">
                                        ·
                                    </span>
                                    <span className="text-gray-400">{selectedParty.category}</span>
                                </>
                            )}
                            {(selectedParty.phone || selectedParty.contact) && (
                                <>
                                    <span aria-hidden="true" className="text-gray-600">
                                        ·
                                    </span>
                                    <span className="font-mono tabular-nums">
                                        {toArabicDigits(selectedParty.phone || selectedParty.contact)}
                                    </span>
                                </>
                            )}
                            {selectedParty.taxNumber && (
                                <>
                                    <span aria-hidden="true" className="text-gray-600">
                                        ·
                                    </span>
                                    <span className="font-mono tabular-nums">
                                        الرقم الضريبي: {toArabicDigits(selectedParty.taxNumber)}
                                    </span>
                                </>
                            )}
                            {selectedParty.paymentTermsDays !== undefined && selectedParty.paymentTermsDays > 0 && (
                                <>
                                    <span aria-hidden="true" className="text-gray-600">
                                        ·
                                    </span>
                                    <span className="text-indigo-300 font-mono tabular-nums">
                                        مهلة السداد: {formatArabicNumber(selectedParty.paymentTermsDays)} يوم
                                    </span>
                                </>
                            )}
                        </div>
                    )}

                {/* Line Items Table */}
                <div className="border border-gray-700 rounded-lg overflow-hidden">
                    <div className="flex items-center justify-between px-4 py-3 bg-gray-900/70 border-b border-gray-700">
                        <div className="flex items-center gap-3">
                            <h4 className="text-sm font-semibold text-white">بنود الفاتورة</h4>
                            <span className="text-xs text-gray-400 font-mono tabular-nums">
                                {formatArabicNumber(lines.length)} بند
                            </span>
                        </div>
                        <button
                            type="button"
                            onClick={handleAddLine}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                            <PlusIcon className="w-4 h-4" />
                            إضافة بند
                        </button>
                    </div>

                    {items.length === 0 && (
                        <div className="px-4 py-3 bg-amber-950/30 border-b border-amber-500/30 text-xs text-amber-200">
                            لا توجد أصناف مسجلة في النظام. أضف أصنافاً من شاشة «الأصناف» قبل إنشاء الفاتورة.
                        </div>
                    )}

                    <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                            <thead className="bg-gray-900/40 text-gray-400 text-xs border-b border-gray-700">
                                <tr>
                                    <th className="p-3 w-10">#</th>
                                    <th className="p-3 min-w-[220px]">الصنف</th>
                                    <th className="p-3 w-28 text-center">الوحدة</th>
                                    <th className="p-3 w-24 text-center">الكمية</th>
                                    <th className="p-3 w-32 text-center">سعر الوحدة</th>
                                    <th className="p-3 w-28 text-center">خصم %</th>
                                    <th className="p-3 w-36 text-left">الصافي</th>
                                    <th className="p-3 w-14 text-center">حذف</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-700/70">
                                {computedLines.length === 0 && (
                                    <tr>
                                        <td colSpan={8} className="p-8 text-center text-sm text-gray-400">
                                            لا توجد بنود في الفاتورة بعد. اضغط «إضافة بند» لبدء إدخال الأصناف.
                                        </td>
                                    </tr>
                                )}
                                {computedLines.map(({ line, qty, factor, baseQty, basePrice, pct, lineDiscount, lineNet }, idx) => {
                                    const itemObj = items.find(i => i.id === line.itemId);
                                    const lineUnit = itemObj ? resolveLineUnit(itemObj, line) : undefined;
                                    const unitOptions = itemObj ? getItemUnits(itemObj) : [];
                                    const unitMin = itemObj && lineUnit ? getUnitMinSalePrice(itemObj, lineUnit) : undefined;
                                    const unitMax = itemObj && lineUnit ? getUnitMaxSalePrice(itemObj, lineUnit) : undefined;
                                    const priceOutOfLimits =
                                        invoiceKind === 'sales' &&
                                        ((unitMin !== undefined && (Number(line.unitPrice) || 0) + 0.000001 < unitMin) ||
                                            (unitMax !== undefined && (Number(line.unitPrice) || 0) - 0.000001 > unitMax));
                                    const avail =
                                        (itemObj?.stock[warehouseId] || 0) +
                                        (itemObj ? restoredQtyByItem[itemObj.id] || 0 : 0);
                                    const rowAlert =
                                        invoiceKind === 'sales' && itemObj ? salesAlertByItemId.get(itemObj.id) : undefined;
                                    const rowTone: ItemStockRowTone =
                                        invoiceKind === 'sales'
                                            ? rowAlert?.severity === 'out' || avail <= 0
                                                ? 'out'
                                                : rowAlert?.severity === 'below_reorder' ||
                                                  rowAlert?.severity === 'approaching' ||
                                                  (itemObj
                                                      ? getItemStockRowTone(avail, itemObj.reorderPoint) ===
                                                        'approaching'
                                                      : false)
                                                ? 'approaching'
                                                : 'normal'
                                            : itemObj
                                            ? getItemStockRowTone(avail, itemObj.reorderPoint)
                                            : 'normal';
                                    const trToneClass =
                                        rowTone === 'out'
                                            ? 'bg-red-950/35 hover:bg-red-950/45'
                                            : rowTone === 'approaching'
                                            ? 'bg-yellow-950/25 hover:bg-yellow-950/35'
                                            : 'bg-gray-800/40';
                                    const effectiveUnitAfterDisc =
                                        (Number(line.unitPrice) || 0) * (1 - pct / 100);
                                    const effectiveBaseAfterDisc = toBaseUnitPrice(effectiveUnitAfterDisc, factor);
                                    return (
                                        <tr key={idx} className={`${trToneClass} align-top transition-colors`}>
                                            <td className="p-3 pt-4 tabular-nums text-gray-400">
                                                {formatArabicNumber(idx + 1)}
                                            </td>
                                            <td className="p-3">
                                                <InvoiceItemSelector
                                                    items={items}
                                                    value={line.itemId}
                                                    warehouseId={warehouseId}
                                                    restoredQtyByItem={restoredQtyByItem}
                                                    onChange={nextItemId =>
                                                        handleLineChange(idx, 'itemId', nextItemId)
                                                    }
                                                    ariaLabel={`اختيار الصنف للبند ${idx + 1}`}
                                                />
                                                {invoiceKind === 'sales' && rowAlert && (
                                                    <p
                                                        className={`text-xs mt-1.5 font-medium flex flex-wrap items-center gap-x-2 gap-y-0.5 ${
                                                            rowAlert.severity === 'out'
                                                                ? 'text-red-400'
                                                                : 'text-amber-400'
                                                        }`}
                                                    >
                                                        <span>
                                                            {rowAlert.severity === 'out'
                                                                ? rowAlert.currentWhStock <= 0
                                                                    ? 'نفد من المستودع (٠)'
                                                                    : rowAlert.isInsufficient
                                                                    ? `الكمية تتجاوز المتاح (${formatArabicNumber(avail)})`
                                                                    : 'سينفد الرصيد بعد هذه الفاتورة'
                                                                : rowAlert.severity === 'below_reorder'
                                                                ? `دون حد الطلب (المتوفر ${formatArabicNumber(rowAlert.currentWhStock)} / حد الطلب ${formatArabicNumber(rowAlert.reorderPoint)})`
                                                                : `قريب من حد الطلب (المتبقي بعد البيع ${formatArabicNumber(rowAlert.afterSaleStock)} / حد الطلب ${formatArabicNumber(rowAlert.reorderPoint)})`}
                                                        </span>
                                                    </p>
                                                )}
                                            </td>
                                            <td className="p-3">
                                                <select
                                                    value={lineUnit?.id || '__base__'}
                                                    onChange={e => handleLineChange(idx, 'unitId', e.target.value)}
                                                    aria-label={`وحدة البند ${idx + 1}`}
                                                    className="w-full bg-gray-900 text-white px-2 py-1.5 rounded-md border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-xs"
                                                >
                                                    {unitOptions.map(unit => (
                                                        <option key={unit.id} value={unit.id}>
                                                            {unit.name}
                                                            {unit.factor !== 1 ? ` (${formatArabicNumber(unit.factor)})` : ''}
                                                        </option>
                                                    ))}
                                                    {lineUnit &&
                                                        !unitOptions.some(unit => unit.id === lineUnit.id) && (
                                                            <option value={lineUnit.id}>
                                                                {lineUnit.name} (محذوفة من الصنف)
                                                            </option>
                                                        )}
                                                </select>
                                                {factor !== 1 && (
                                                    <p className="text-[11px] text-gray-400 mt-1 text-center tabular-nums">
                                                        1 {lineUnit?.name || 'وحدة'} = {formatArabicNumber(factor)}{' '}
                                                        {itemObj?.baseUnitName || 'قطعة'}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="p-3">
                                                <ArabicNumberInput
                                                    min={0.000001}
                                                    step={1}
                                                    allowDecimal
                                                    value={line.quantity}
                                                    onValueChange={val => handleLineChange(idx, 'quantity', val)}
                                                    aria-label={`كمية البند ${idx + 1}`}
                                                    className="w-full bg-gray-900 text-white px-2.5 py-1.5 rounded-md border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                />
                                                {factor !== 1 && baseQty > 0 && (
                                                    <p className="text-[11px] text-indigo-300 mt-1 text-center font-mono tabular-nums">
                                                        = {formatArabicNumber(baseQty)} {itemObj?.baseUnitName || 'قطعة'}
                                                    </p>
                                                )}
                                                {factor !== 1 && invoiceKind === 'sales' && itemObj && (
                                                    <p className="text-[10px] text-gray-500 mt-0.5 text-center font-mono tabular-nums">
                                                        المتاح: {formatArabicNumber(itemObj.stock[warehouseId] || 0)}{' '}
                                                        {itemObj.baseUnitName || 'قطعة'} ≈{' '}
                                                        {formatArabicNumber(
                                                            (itemObj.stock[warehouseId] || 0) / factor
                                                        )}{' '}
                                                        {lineUnit?.name || 'وحدة'}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="p-3">
                                                <ArabicNumberInput
                                                    min={0}
                                                    step={0.01}
                                                    value={line.unitPrice}
                                                    onValueChange={val => handleLineChange(idx, 'unitPrice', val)}
                                                    aria-label={`سعر الوحدة للبند ${idx + 1}`}
                                                    className={`w-full bg-gray-900 text-white px-2.5 py-1.5 rounded-md border focus:ring-2 focus:ring-indigo-500 focus:outline-none ${
                                                        priceOutOfLimits ? 'border-red-500' : 'border-gray-700'
                                                    }`}
                                                />
                                                {invoiceKind === 'sales' && (unitMin !== undefined || unitMax !== undefined) && (
                                                    <p
                                                        className={`text-[10px] mt-1 text-center font-mono tabular-nums ${
                                                            priceOutOfLimits ? 'text-red-400 font-semibold' : 'text-gray-500'
                                                        }`}
                                                    >
                                                        الحدود:{' '}
                                                        {unitMin !== undefined ? formatMoney(unitMin) : '—'} إلى{' '}
                                                        {unitMax !== undefined ? formatMoney(unitMax) : '—'}
                                                    </p>
                                                )}
                                                {factor !== 1 && basePrice > 0 && (
                                                    <p className="text-[10px] text-gray-500 mt-0.5 text-center font-mono tabular-nums">
                                                        مكافئ الأساس: {formatMoney(basePrice)}
                                                    </p>
                                                )}
                                                {invoiceKind === 'sales' && line.priceManuallyEdited && (
                                                    <p className="text-[11px] text-indigo-300 mt-1 text-center">
                                                        سعر يدوي — لا يتغير مع المستوى
                                                    </p>
                                                )}
                                                {invoiceKind === 'purchase' &&
                                                    itemObj &&
                                                    line.unitPrice > 0 &&
                                                    Math.abs(basePrice - itemObj.purchasePrice) > 0.01 && (
                                                        <p className="text-[11px] text-amber-400 mt-1 text-center tabular-nums">
                                                            السابق: {formatMoney(itemObj.purchasePrice)} للأساس
                                                        </p>
                                                    )}
                                                {canViewCosts &&
                                                    invoiceKind === 'sales' &&
                                                    itemObj &&
                                                    effectiveBaseAfterDisc > 0 &&
                                                    effectiveBaseAfterDisc < itemObj.purchasePrice && (
                                                        <p className="text-[11px] text-amber-400 mt-1 text-center tabular-nums">
                                                            أقل من التكلفة ({formatMoney(itemObj.purchasePrice)})
                                                        </p>
                                                    )}
                                            </td>
                                            <td className="p-3">
                                                <div className="relative">
                                                    <ArabicNumberInput
                                                        min={0}
                                                        max={100}
                                                        step={0.5}
                                                        value={line.discountPercent ?? 0}
                                                        onValueChange={val =>
                                                            handleLineChange(idx, 'discountPercent', val)
                                                        }
                                                        aria-label={`نسبة خصم البند ${idx + 1}`}
                                                        className="w-full bg-gray-900 text-white px-2.5 py-1.5 rounded-md border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                    />
                                                </div>
                                                {lineDiscount > 0 && (
                                                    <p className="text-[11px] text-emerald-400 mt-1 text-center font-mono tabular-nums">
                                                        -{formatMoney(lineDiscount)}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="p-3 pt-4 font-mono tabular-nums font-semibold text-white text-left whitespace-nowrap">
                                                {formatMoney(lineNet)} {currencySymbol}
                                            </td>
                                            <td className="p-3 pt-3.5 text-center">
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveLine(idx)}
                                                    disabled={lines.length === 1}
                                                    className="p-1.5 rounded-md text-gray-400 hover:text-red-400 hover:bg-gray-700 disabled:opacity-30 disabled:pointer-events-none transition-colors"
                                                    title="حذف البند"
                                                >
                                                    <TrashIcon className="w-4 h-4" />
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <div ref={linesEndRef} />

                    {invoiceKind === 'sales' && salesDraftAlerts.length > 0 && (
                        <div className="border-t border-gray-700 bg-gray-900/75 p-3.5 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                                    <BellIcon className="w-4 h-4 text-amber-400 shrink-0" />
                                    <span>
                                        تذكير مخزني فوري للأصناف المختارة في الفاتورة (
                                        {formatArabicNumber(salesDraftAlerts.length)})
                                    </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums">
                                    {salesDraftAlerts.some(a => a.severity === 'out') && (
                                        <span className="text-red-400 font-semibold">
                                            نافد / سينفد:{' '}
                                            {formatArabicNumber(
                                                salesDraftAlerts.filter(a => a.severity === 'out').length
                                            )}
                                        </span>
                                    )}
                                    {salesDraftAlerts.some(a => a.severity === 'below_reorder') && (
                                        <span className="text-amber-400 font-semibold">
                                            دون حد الطلب:{' '}
                                            {formatArabicNumber(
                                                salesDraftAlerts.filter(a => a.severity === 'below_reorder').length
                                            )}
                                        </span>
                                    )}
                                    {salesDraftAlerts.some(a => a.severity === 'approaching') && (
                                        <span className="text-yellow-300 font-semibold">
                                            قريب من حد الطلب:{' '}
                                            {formatArabicNumber(
                                                salesDraftAlerts.filter(a => a.severity === 'approaching').length
                                            )}
                                        </span>
                                    )}
                                </div>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                {salesDraftAlerts.map(alert => {
                                    const isOut = alert.severity === 'out';
                                    const isBelow = alert.severity === 'below_reorder';
                                    const cardBorder = isOut
                                        ? 'border-red-500/40 bg-red-950/30'
                                        : isBelow
                                        ? 'border-amber-500/40 bg-amber-950/25'
                                        : 'border-yellow-500/35 bg-yellow-950/20';
                                    const badgeClass = isOut
                                        ? 'text-red-300 border-red-500/40 bg-red-950/60'
                                        : isBelow
                                        ? 'text-amber-300 border-amber-500/40 bg-amber-950/60'
                                        : 'text-yellow-300 border-yellow-500/40 bg-yellow-950/60';
                                    const statusLabel = isOut
                                        ? alert.currentWhStock <= 0
                                            ? 'نفد من المستودع'
                                            : alert.isInsufficient
                                            ? 'عجز بالكمية'
                                            : 'سينفد بعد البيع'
                                        : isBelow
                                        ? 'عند / دون حد الطلب'
                                        : 'اقترب من حد الطلب';

                                    return (
                                        <div
                                            key={alert.item.id}
                                            className={`p-2.5 rounded-lg border text-xs space-y-1 ${cardBorder}`}
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0">
                                                    <p className="font-semibold text-white truncate">
                                                        {alert.item.name}
                                                    </p>
                                                    <p className="text-[11px] text-gray-400 font-mono tabular-nums">
                                                        {toArabicDigits(alert.item.sku)} · {alert.warehouseName}
                                                    </p>
                                                </div>
                                                <span
                                                    className={`px-2 py-0.5 rounded border text-[11px] font-semibold whitespace-nowrap shrink-0 ${badgeClass}`}
                                                >
                                                    {statusLabel}
                                                </span>
                                            </div>
                                            <p className="text-[11px] text-gray-300">{alert.reasonText}</p>
                                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums text-gray-300 pt-0.5">
                                                <span>المتاح: {formatArabicNumber(alert.currentWhStock)}</span>
                                                <span>المطلوب: {formatArabicNumber(alert.requestedQty)}</span>
                                                <span>
                                                    المتبقي بعد البيع:{' '}
                                                    <strong
                                                        className={
                                                            alert.afterSaleStock <= 0
                                                                ? 'text-red-400'
                                                                : 'text-amber-300'
                                                        }
                                                    >
                                                        {formatArabicNumber(Math.max(0, alert.afterSaleStock))}
                                                    </strong>
                                                </span>
                                                <span>حد الطلب: {formatArabicNumber(alert.reorderPoint)}</span>
                                                {alert.otherWarehousesStock > 0 && (
                                                    <span className="text-sky-300">
                                                        بمخازن أخرى: {formatArabicNumber(alert.otherWarehousesStock)}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>

                {/* Expenses, Payment Status & Totals Split */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-1">
                    {/* Right Side (RTL Start): Payment Status, Expenses (Shipping/Other), Notes */}
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">حالة السداد</label>
                                <select
                                    value={status}
                                    onChange={e => handleStatusChange(e.target.value as InvoiceStatus)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                >
                                    <option value="مدفوعة">مدفوعة بالكامل</option>
                                    <option value="جزئية">مدفوعة جزئياً</option>
                                    <option value="آجلة">آجلة (غير مدفوعة)</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                    المبلغ المدفوع ({currencySymbol})
                                </label>
                                <ArabicNumberInput
                                    min={0}
                                    max={total}
                                    step={0.01}
                                    disabled={status !== 'جزئية'}
                                    value={displayedPaidAmount}
                                    onValueChange={val => setPaidAmount(val)}
                                    className="w-full bg-gray-900 disabled:opacity-60 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                                {status === 'جزئية' && remainingPreview > 0.01 && (
                                    <p className="text-[11px] text-amber-400 mt-1 tabular-nums">
                                        المتبقي: {formatMoney(remainingPreview)} {currencySymbol}
                                    </p>
                                )}
                            </div>
                        </div>

                        {/* Invoice Expenses Section (Shipping & Custom Charges) */}
                        <div className="bg-gray-900/60 border border-gray-700/80 rounded-lg p-3.5 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-gray-200">
                                    مصاريف على الفاتورة (الشحن والتوصيل وغيرها)
                                </span>
                                <button
                                    type="button"
                                    onClick={() => handleAddExpenseRow('')}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-gray-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PlusIcon className="w-3.5 h-3.5" />
                                    إضافة مصروف آخر
                                </button>
                            </div>

                            <div className="flex items-center justify-between gap-3">
                                <label htmlFor="inv-shipping" className="text-xs text-gray-300 whitespace-nowrap">
                                    مصاريف الشحن والتوصيل ({currencySymbol})
                                </label>
                                <ArabicNumberInput
                                    id="inv-shipping"
                                    min={0}
                                    step={0.01}
                                    value={shippingFee}
                                    onValueChange={val => setShippingFee(Math.max(0, val))}
                                    className="w-36 bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>

                            {extraExpenses.length > 0 && (
                                <div className="space-y-2 pt-2 border-t border-gray-700/70">
                                    {extraExpenses.map(exp => (
                                        <div key={exp.id} className="flex items-center gap-2">
                                            <input
                                                type="text"
                                                placeholder="بيان المصروف (مثال: تغليف، تركيب...)"
                                                value={exp.label}
                                                onChange={e => handleUpdateExpenseRow(exp.id, 'label', e.target.value)}
                                                className="flex-1 bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                            />
                                            <ArabicNumberInput
                                                min={0}
                                                step={0.01}
                                                value={exp.amount}
                                                onValueChange={val => handleUpdateExpenseRow(exp.id, 'amount', val)}
                                                aria-label="قيمة المصروف"
                                                className="w-28 bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                            />
                                            <button
                                                type="button"
                                                onClick={() => handleRemoveExpenseRow(exp.id)}
                                                className="p-1.5 rounded-md text-gray-400 hover:text-red-400 hover:bg-gray-800 transition-colors"
                                                title="حذف المصروف"
                                            >
                                                <TrashIcon className="w-4 h-4" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                <span className="text-[11px] text-gray-500">إضافة سريعة:</span>
                                {EXPENSE_PRESETS.map(preset => (
                                    <button
                                        key={preset}
                                        type="button"
                                        onClick={() => handleAddExpenseRow(preset)}
                                        className="px-2 py-0.5 text-[11px] text-gray-300 hover:text-white bg-gray-800 hover:bg-gray-700 rounded border border-gray-700/80 transition-colors whitespace-nowrap shrink-0"
                                    >
                                        + {preset}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                ملاحظات الفاتورة
                            </label>
                                <textarea
                                    rows={2}
                                    value={notes}
                                    onChange={e => setNotes(e.target.value)}
                                    placeholder="شروط التسليم أو رقم المرجع..."
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                            />
                        </div>
                    </div>

                    {/* Left Side (RTL End): Financial Summary */}
                    <div className="bg-gray-900/70 border border-gray-700 rounded-lg p-5 space-y-3 text-sm h-fit">
                        {lineDiscountsTotal > 0 && (
                            <>
                                <div className="flex justify-between items-center text-gray-400 text-xs">
                                    <span>إجمالي البنود قبل خصومات الأصناف</span>
                                    <span className="font-mono tabular-nums">
                                        {formatMoney(grossItemsTotal)} {currencySymbol}
                                    </span>
                                </div>
                                <div className="flex justify-between items-center text-emerald-400 text-xs">
                                    <span>إجمالي خصومات الأصناف (نسب مئوية)</span>
                                    <span className="font-mono tabular-nums">
                                        - {formatMoney(lineDiscountsTotal)} {currencySymbol}
                                    </span>
                                </div>
                            </>
                        )}

                        <div className="flex justify-between items-center text-gray-200">
                            <span>المجموع الفرعي (صافي الأصناف)</span>
                            <span className="font-mono tabular-nums font-medium">
                                {formatMoney(subtotal)} {currencySymbol}
                            </span>
                        </div>

                        {/* Total Invoice Discount with Fixed Amount / Percentage Switch */}
                        <div className="pt-2 border-t border-gray-800 space-y-2">
                            <div className="flex flex-wrap justify-between items-center gap-2 text-gray-300">
                                <div className="flex items-center gap-2">
                                    <label htmlFor="inv-discount" className="text-xs sm:text-sm">
                                        خصم على إجمالي الفاتورة
                                    </label>
                                    <div className="inline-flex bg-gray-800 p-0.5 rounded-md border border-gray-700">
                                        <button
                                            type="button"
                                            onClick={() => handleDiscountTypeChange('amount')}
                                            className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                                                discountType === 'amount'
                                                    ? 'bg-indigo-600 text-white'
                                                    : 'text-gray-400 hover:text-white'
                                            }`}
                                        >
                                            {currencySymbol}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleDiscountTypeChange('percent')}
                                            className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                                                discountType === 'percent'
                                                    ? 'bg-indigo-600 text-white'
                                                    : 'text-gray-400 hover:text-white'
                                            }`}
                                        >
                                            %
                                        </button>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2">
                                    <ArabicNumberInput
                                        id="inv-discount"
                                        min={0}
                                        max={discountType === 'percent' ? 100 : subtotal}
                                        step={discountType === 'percent' ? 0.5 : 0.01}
                                        value={discountValue}
                                        onValueChange={val => setDiscountValue(Math.max(0, val))}
                                        className="w-28 bg-gray-800 text-white px-2.5 py-1 rounded border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                    />
                                </div>
                            </div>
                            {invoiceDiscount > 0 && (
                                <div className="flex justify-between items-center text-xs text-emerald-400">
                                    <span>
                                        قيمة الخصم الإجمالي
                                        {discountType === 'percent' ? ` (${formatArabicNumber(Math.min(100, safeDiscountValue), safeDiscountValue % 1 === 0 ? 0 : 1)}%)` : ''}
                                    </span>
                                    <span className="tabular-nums font-medium">
                                        - {formatMoney(invoiceDiscount)} {currencySymbol}
                                    </span>
                                </div>
                            )}
                        </div>

                        <div className="flex justify-between items-center text-gray-300 text-xs pt-1">
                            <span>{isTaxEnabled ? 'الصافي الخاضع للضريبة' : 'الصافي بعد الخصم'}</span>
                            <span className="tabular-nums">
                                {formatMoney(taxableBase)} {currencySymbol}
                            </span>
                        </div>

                        <div className="flex flex-wrap justify-between items-center gap-3 pt-1 text-gray-300">
                            <div className="flex items-center gap-2.5">
                                <label
                                    htmlFor="inv-tax-toggle"
                                    className="inline-flex items-center gap-2 cursor-pointer select-none"
                                >
                                    <input
                                        id="inv-tax-toggle"
                                        type="checkbox"
                                        checked={isTaxEnabled}
                                        onChange={e => {
                                            const checked = e.target.checked;
                                            setIsTaxEnabled(checked);
                                            if (checked && (Number(taxRate) || 0) <= 0) {
                                                setTaxRate(standardTaxRate);
                                            }
                                        }}
                                        className="w-4 h-4 rounded border-gray-600 bg-gray-800 text-indigo-600 focus:ring-2 focus:ring-indigo-500 cursor-pointer accent-indigo-600"
                                    />
                                    <span className={`text-sm font-medium ${isTaxEnabled ? 'text-white' : 'text-gray-400'}`}>
                                        ضريبة القيمة المضافة
                                    </span>
                                </label>
                                {isTaxEnabled ? (
                                    <div className="inline-flex items-center gap-1">
                                        <ArabicNumberInput
                                            id="inv-tax"
                                            min={0}
                                            max={100}
                                            step={0.5}
                                            value={taxRate}
                                            onValueChange={val => setTaxRate(Math.min(100, Math.max(0, val)))}
                                            aria-label="نسبة ضريبة القيمة المضافة"
                                            className="w-16 bg-gray-800 text-white px-2 py-0.5 rounded border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                        />
                                        <span className="text-xs text-gray-400">%</span>
                                        {taxRate !== standardTaxRate && (
                                            <button
                                                type="button"
                                                onClick={() => setTaxRate(standardTaxRate)}
                                                className="px-1.5 py-0.5 text-[11px] bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-gray-700 rounded transition-colors whitespace-nowrap shrink-0"
                                                title={`ضبط النسبة إلى ${formatArabicNumber(standardTaxRate, standardTaxRate % 1 === 0 ? 0 : 1)}%`}
                                            >
                                                {formatArabicNumber(standardTaxRate, standardTaxRate % 1 === 0 ? 0 : 1)}%
                                            </button>
                                        )}
                                    </div>
                                ) : (
                                    <span className="text-xs text-gray-500">(بدون ضريبة ٠%)</span>
                                )}
                            </div>
                            <span
                                className={`font-mono tabular-nums font-medium ${
                                    isTaxEnabled ? 'text-white' : 'text-gray-500'
                                }`}
                            >
                                {formatMoney(taxAmount)} {currencySymbol}
                            </span>
                        </div>

                        {expensesTotal > 0 && (
                            <div className="flex justify-between items-center text-indigo-300 pt-1">
                                <span>مصاريف الفاتورة (شحن وخدمات)</span>
                                <span className="font-mono tabular-nums font-medium">
                                    + {formatMoney(expensesTotal)} {currencySymbol}
                                </span>
                            </div>
                        )}

                        <div className="pt-3 border-t border-gray-700 flex justify-between items-center">
                            <span className="font-bold text-white text-base">الإجمالي النهائي المستحق</span>
                            <span className="font-mono tabular-nums font-bold text-emerald-400 text-xl">
                                {formatMoney(total)} {currencySymbol}
                            </span>
                        </div>

                        {remainingPreview > 0.01 && (
                            <div className="flex justify-between items-center text-xs text-amber-400 pt-1">
                                <span>المتبقي ذمة آجلة بعد السداد الحالي</span>
                                <span className="font-mono tabular-nums font-semibold">
                                    {formatMoney(remainingPreview)} {currencySymbol}
                                </span>
                            </div>
                        )}
                    </div>
                </div>

                {selectedParty && (
                    <div className="rounded-xl border border-gray-700 bg-gray-900/50 overflow-hidden">
                        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-gray-900/70 border-b border-gray-700/70">
                            <div className="flex items-center gap-2">
                                <DocumentTextIcon className="w-4 h-4 text-indigo-300" />
                                <span className="text-sm font-semibold text-white">
                                    الملخص المحاسبي للرصيد
                                </span>
                            </div>
                            <span className="text-[11px] text-gray-400">
                                {selectedParty.name} · الرصيد بعد الفاتورة = الرصيد السابق + متبقي الفاتورة
                            </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 p-3">
                            <div className="rounded-lg bg-gray-900/70 border border-gray-700/60 px-3 py-2.5">
                                <p className="text-[11px] text-gray-400">
                                    {invoiceKind === 'sales' ? 'رصيد العميل السابق' : 'رصيد المورد السابق'}
                                </p>
                                <p className="mt-1 font-mono tabular-nums text-base font-bold text-gray-100">
                                    {formatMoney(previousPartyBalance)}{' '}
                                    <span className="text-[11px] font-normal text-gray-500">{currencySymbol}</span>
                                </p>
                            </div>
                            <div className="rounded-lg bg-gray-900/70 border border-gray-700/60 px-3 py-2.5">
                                <p className="text-[11px] text-gray-400">قيمة الفاتورة الحالية</p>
                                <p className="mt-1 font-mono tabular-nums text-base font-bold text-indigo-200">
                                    {formatMoney(total)}{' '}
                                    <span className="text-[11px] font-normal text-gray-500">{currencySymbol}</span>
                                </p>
                            </div>
                            <div className="rounded-lg bg-gray-900/70 border border-gray-700/60 px-3 py-2.5">
                                <p className="text-[11px] text-gray-400">المدفوع</p>
                                <p className="mt-1 font-mono tabular-nums text-base font-bold text-emerald-300">
                                    {formatMoney(effectivePaidPreview)}{' '}
                                    <span className="text-[11px] font-normal text-gray-500">{currencySymbol}</span>
                                </p>
                            </div>
                            <div className="rounded-lg bg-gray-900/70 border border-gray-700/60 px-3 py-2.5">
                                <p className="text-[11px] text-gray-400">المتبقي من الفاتورة</p>
                                <p
                                    className={`mt-1 font-mono tabular-nums text-base font-bold ${
                                        remainingPreview > 0.01 ? 'text-amber-300' : 'text-emerald-300'
                                    }`}
                                >
                                    {formatMoney(remainingPreview)}{' '}
                                    <span className="text-[11px] font-normal text-gray-500">{currencySymbol}</span>
                                </p>
                            </div>
                            <div
                                className={`col-span-2 sm:col-span-1 rounded-lg border px-3 py-2.5 ${
                                    balanceAfterInvoice > 0.01
                                        ? 'bg-amber-950/30 border-amber-500/40'
                                        : balanceAfterInvoice < -0.01
                                        ? 'bg-sky-950/30 border-sky-500/40'
                                        : 'bg-emerald-950/30 border-emerald-500/40'
                                }`}
                            >
                                <p className="text-[11px] text-gray-400">الرصيد بعد الفاتورة</p>
                                <p
                                    className={`mt-1 font-mono tabular-nums text-base font-bold ${
                                        balanceAfterInvoice > 0.01
                                            ? 'text-amber-300'
                                            : balanceAfterInvoice < -0.01
                                            ? 'text-sky-300'
                                            : 'text-emerald-300'
                                    }`}
                                >
                                    {formatMoney(balanceAfterInvoice)}{' '}
                                    <span className="text-[11px] font-normal text-gray-500">{currencySymbol}</span>
                                </p>
                            </div>
                        </div>
                    </div>
                )}
            </form>
        </Modal>

        <Modal
            isOpen={savePromptOpen}
            onClose={closeSavePrompt}
            size="sm"
            closeOnBackdrop={false}
            title="تأكيد طريقة الحفظ"
            subtitle="اختر ما تريد تنفيذه بعد اكتمال التحقق من بيانات الفاتورة"
        >
            <div className="space-y-4">
                <p className="text-sm text-gray-200 leading-relaxed">
                    سيتم حفظ الفاتورة وتحديث المخزون والحركات المالية في الحالتين. حدد ما إذا كنت تريد طباعتها مباشرة بعد الحفظ.
                </p>
                <div className="space-y-2.5">
                    <button
                        type="button"
                        onClick={() => confirmSaveChoice(false)}
                        className="w-full text-right flex items-start gap-3 p-3.5 rounded-lg border border-gray-700 bg-gray-900/70 hover:border-indigo-500 hover:bg-gray-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                        <DocumentTextIcon className="w-5 h-5 text-indigo-300 mt-0.5 shrink-0" />
                        <span className="min-w-0">
                            <span className="block text-sm font-bold text-white">حفظ فقط</span>
                            <span className="block text-xs text-gray-400 mt-0.5">
                                تُحفظ الفاتورة ويُحدَّث المخزون دون فتح نافذة طباعة.
                            </span>
                        </span>
                    </button>
                    <button
                        type="button"
                        onClick={() => confirmSaveChoice(true)}
                        className="w-full text-right flex items-start gap-3 p-3.5 rounded-lg border border-indigo-500/50 bg-indigo-950/35 hover:border-indigo-400 hover:bg-indigo-950/55 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                        <PrinterIcon className="w-5 h-5 text-indigo-300 mt-0.5 shrink-0" />
                        <span className="min-w-0">
                            <span className="block text-sm font-bold text-white">حفظ وطباعة مباشرة</span>
                            <span className="block text-xs text-gray-400 mt-0.5">
                                تُحفظ الفاتورة أولاً، ثم تُرسل إلى الطابعة الافتراضية حسب إعدادات الطباعة.
                            </span>
                        </span>
                    </button>
                </div>
                <div className="flex justify-end pt-3 border-t border-gray-700/80">
                    <button
                        type="button"
                        onClick={closeSavePrompt}
                        className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                    >
                        العودة إلى التعديل
                    </button>
                </div>
            </div>
        </Modal>

        <PartyStatementModal
            isOpen={isOpen && statementOpen && !!selectedParty}
            onClose={() => setStatementOpen(false)}
            kind={invoiceKind}
            party={selectedParty ?? null}
            balanceSummary={partyBalanceSummary}
            items={items}
            vouchers={vouchers}
            salesInvoices={salesInvoices}
            purchaseInvoices={purchaseInvoices}
            settings={settings}
        />

        <PrintPreviewModal
            isOpen={!!printPayload}
            onClose={() => setPrintPayload(null)}
            payload={printPayload}
            settings={settings}
            autoExecutePrintOnOpen={true}
        />
        </>
    );
};

export default InvoiceBuilderModal;
