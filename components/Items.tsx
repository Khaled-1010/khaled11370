import React, { useMemo, useState } from 'react';
import type {
    Item,
    ItemPriceLevel,
    ItemUnit,
    PurchaseInvoice,
    SalesInvoice,
    Transaction,
    Warehouse,
} from '../types.ts';
import {
    DEFAULT_BASE_UNIT_NAME,
    formatUnitFactor,
    normalizeBaseUnitName,
    normalizeUnitFactor,
} from '../utils/units.ts';
import Modal, { ConfirmModal } from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import { formatArabicNumber, formatArabicPercent, toArabicDigits } from '../utils/arabicNumbers.ts';
import { requestOpenReport } from '../utils/reportsCatalog.ts';
import { exportWorkbookToXlsx } from '../utils/excelExport.ts';
import {
    ArrowDownTrayIcon,
    ChartBarIcon,
    CheckCircleIcon,
    EyeIcon,
    MagnifyingGlassIcon,
    PencilIcon,
    PlusIcon,
    TrashIcon,
} from './icons/Icons.tsx';

interface ItemsProps {
    items: Item[];
    setItems: React.Dispatch<React.SetStateAction<Item[]>>;
    warehouses: Warehouse[];
    transactions?: Transaction[];
    salesInvoices?: SalesInvoice[];
    purchaseInvoices?: PurchaseInvoice[];
    currencySymbol?: string;
    canViewCosts?: boolean;
    lowStockAlertEnabled?: boolean;
}

type StockStatusFilter = 'all' | 'available' | 'low' | 'out';
type SortOption = 'default' | 'name_asc' | 'stock_asc' | 'stock_desc' | 'value_desc' | 'margin_desc';

interface PriceLevelDraft {
    key: string;
    name: string;
    price: string;
}

interface UnitDraft {
    key: string;
    id: string;
    name: string;
    factor: string;
    salePrice: string;
    purchasePrice: string;
    minSalePrice: string;
    maxSalePrice: string;
    isDefaultSale: boolean;
    isDefaultPurchase: boolean;
}

const PRICE_LEVEL_PRESETS = ['جملة', 'تجزئة', 'مميز'];
const UNIT_NAME_PRESETS = ['كرتونة', 'علبة', 'دستة', 'كيس', 'كيلوجرام', 'لتر', 'متر', 'عبوة'];

function parseOptionalNonNegative(value: string): number | undefined {
    const trimmed = String(value || '').trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return Math.round((n + Number.EPSILON) * 1_000_000) / 1_000_000;
}

function parseRequiredPositive(value: string): number | null {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.round((n + Number.EPSILON) * 1_000_000) / 1_000_000;
}

const COMMON_CATEGORIES = [
    'إلكترونيات',
    'أثاث مكتبي',
    'مستلزمات كمبيوتر',
    'أجهزة كهربائية',
    'مواد غذائية',
    'مستلزمات مكتبية',
    'قطع غيار',
];

function formatNum(n: number, decimals = 0): string {
    return formatArabicNumber(n, decimals);
}

function getItemTotalStock(item: Item, warehouses: Warehouse[], warehouseFilter = 'all'): number {
    if (warehouseFilter !== 'all') {
        return Math.max(0, Number(item.stock[warehouseFilter] ?? 0));
    }
    const warehouseIds = new Set(warehouses.map((w) => w.id));
    let total = 0;
    const counted = new Set<string>();

    // Count known warehouses (including zero/explicit entries).
    for (const wh of warehouses) {
        total += Math.max(0, Number(item.stock?.[wh.id] ?? 0));
        counted.add(wh.id);
    }
    // Include any legacy/orphan stock keys so totals never under-report real balances.
    for (const [whId, qty] of Object.entries(item.stock || {})) {
        if (counted.has(whId)) continue;
        // If there are no warehouses configured, count everything; otherwise still count unknown keys.
        if (warehouseIds.size === 0 || !warehouseIds.has(whId)) {
            total += Math.max(0, Number(qty) || 0);
        }
    }
    return total;
}

const Items: React.FC<ItemsProps> = ({
    items,
    setItems,
    warehouses,
    transactions = [],
    salesInvoices = [],
    purchaseInvoices = [],
    currencySymbol = 'ج.م',
    canViewCosts = true,
    lowStockAlertEnabled = true,
}) => {
    // Filters & sorting
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedCategory, setSelectedCategory] = useState('all');
    const [selectedWarehouse, setSelectedWarehouse] = useState('all');
    const [stockStatusFilter, setStockStatusFilter] = useState<StockStatusFilter>('all');
    const [sortBy, setSortBy] = useState<SortOption>('default');

    // Status feedback banner
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    // Add/Edit Item Modal state
    const [isFormModalOpen, setIsFormModalOpen] = useState(false);
    const [editingItem, setEditingItem] = useState<Item | null>(null);
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [sku, setSku] = useState('');
    const [isSkuCustom, setIsSkuCustom] = useState(false);
    const [category, setCategory] = useState('إلكترونيات');
    const [purchasePrice, setPurchasePrice] = useState('100');
    const [salePrice, setSalePrice] = useState('150');
    const [priceLevels, setPriceLevels] = useState<PriceLevelDraft[]>([]);
    const [baseUnitName, setBaseUnitName] = useState(DEFAULT_BASE_UNIT_NAME);
    const [minSalePrice, setMinSalePrice] = useState('');
    const [maxSalePrice, setMaxSalePrice] = useState('');
    const [unitDrafts, setUnitDrafts] = useState<UnitDraft[]>([]);
    const [reorderPoint, setReorderPoint] = useState('5');
    const [stockInputs, setStockInputs] = useState<{ [key: string]: string }>({});
    const [bulkStockValue, setBulkStockValue] = useState('');
    const [cloneTemplateId, setCloneTemplateId] = useState('');
    const [formError, setFormError] = useState('');
    const [modalSavedNotice, setModalSavedNotice] = useState('');

    // Details Modal state
    const [viewingItem, setViewingItem] = useState<Item | null>(null);

    // Delete Confirmation Modal state
    const [deletingItem, setDeletingItem] = useState<Item | null>(null);

    const showStatus = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 4500);
    };

    const categories = useMemo(() => {
        return Array.from(new Set(items.map(i => i.category).filter(Boolean)));
    }, [items]);

    const categorySuggestions = useMemo(() => {
        return Array.from(new Set([...COMMON_CATEGORIES, ...categories]));
    }, [categories]);

    // Global inventory KPIs
    const kpis = useMemo(() => {
        let totalUnits = 0;
        let totalCostValue = 0;
        let totalSaleValue = 0;
        let lowStockCount = 0;

        items.forEach(item => {
            const qty = getItemTotalStock(item, warehouses, 'all');
            totalUnits += qty;
            totalCostValue += qty * item.purchasePrice;
            totalSaleValue += qty * item.salePrice;
            if (qty <= item.reorderPoint) {
                lowStockCount += 1;
            }
        });

        return {
            totalItems: items.length,
            totalUnits,
            totalCostValue,
            totalSaleValue,
            lowStockCount,
        };
    }, [items, warehouses]);

    const getCategorySkuPrefix = (catName: string): string => {
        if (catName.includes('إلكترون')) return 'ELC';
        if (catName.includes('أثاث')) return 'FRN';
        if (catName.includes('كمبيوتر')) return 'CMP';
        if (catName.includes('كهرب')) return 'APP';
        if (catName.includes('غذائ')) return 'FOD';
        if (catName.includes('مكتب')) return 'STN';
        if (catName.includes('غيار')) return 'SPR';
        return 'ITM';
    };

    const generateSmartSku = (catName: string, excludeId?: string, extraSkus: string[] = []): string => {
        const prefix = getCategorySkuPrefix(catName);
        const allSkus = [
            ...items.filter(i => i.id !== excludeId).map(i => i.sku.trim().toUpperCase()),
            ...extraSkus.map(s => s.trim().toUpperCase()),
        ];
        const existingSkus = new Set(allSkus);
        const regex = new RegExp(`^${prefix}-(\\d+)$`);
        let maxSeq = 1000;
        for (const code of allSkus) {
            const match = code.match(regex);
            if (match) {
                const n = parseInt(match[1], 10);
                if (!Number.isNaN(n) && n > maxSeq) {
                    maxSeq = n;
                }
            }
        }
        let candidate = `${prefix}-${maxSeq + 1}`;
        let step = 1;
        while (existingSkus.has(candidate)) {
            step += 1;
            candidate = `${prefix}-${maxSeq + step}`;
        }
        return candidate;
    };

    const newPriceLevelRow = (name = '', price = ''): PriceLevelDraft => ({
        key: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name,
        price,
    });

    const loadPriceLevelsFromItem = (item: Item) => {
        setPriceLevels(
            (item.priceLevels || []).map(level => newPriceLevelRow(level.name, String(level.price ?? '')))
        );
    };

    const addPriceLevel = (name = '') => {
        setPriceLevels(prev => [...prev, newPriceLevelRow(name, '')]);
        setFormError('');
    };

    const updatePriceLevel = (key: string, field: 'name' | 'price', value: string) => {
        setPriceLevels(prev => prev.map(row => (row.key === key ? { ...row, [field]: value } : row)));
        setFormError('');
    };

    const removePriceLevel = (key: string) => {
        setPriceLevels(prev => prev.filter(row => row.key !== key));
        setFormError('');
    };

    const newUnitRow = (unit?: Partial<ItemUnit>): UnitDraft => ({
        key: `unit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        id: String(unit?.id || ''),
        name: String(unit?.name || ''),
        factor: unit?.factor !== undefined ? formatUnitFactor(Number(unit.factor)) : '',
        salePrice: unit?.salePrice !== undefined && unit?.salePrice !== null ? String(unit.salePrice) : '',
        purchasePrice:
            unit?.purchasePrice !== undefined && unit?.purchasePrice !== null ? String(unit.purchasePrice) : '',
        minSalePrice:
            unit?.minSalePrice !== undefined && unit?.minSalePrice !== null ? String(unit.minSalePrice) : '',
        maxSalePrice:
            unit?.maxSalePrice !== undefined && unit?.maxSalePrice !== null ? String(unit.maxSalePrice) : '',
        isDefaultSale: Boolean(unit?.isDefaultSale),
        isDefaultPurchase: Boolean(unit?.isDefaultPurchase),
    });

    const resetUnits = () => {
        setBaseUnitName(DEFAULT_BASE_UNIT_NAME);
        setMinSalePrice('');
        setMaxSalePrice('');
        setUnitDrafts([]);
    };

    const loadUnitsFromItem = (item: Item) => {
        setBaseUnitName(normalizeBaseUnitName(item.baseUnitName));
        setMinSalePrice(
            item.minSalePrice !== undefined && item.minSalePrice !== null ? String(item.minSalePrice) : ''
        );
        setMaxSalePrice(
            item.maxSalePrice !== undefined && item.maxSalePrice !== null ? String(item.maxSalePrice) : ''
        );
        setUnitDrafts((item.units || []).map(unit => newUnitRow(unit)));
    };

    const addUnitRow = (presetName = '') => {
        setUnitDrafts(prev => [
            ...prev,
            newUnitRow({ name: presetName, isDefaultSale: prev.length === 0, isDefaultPurchase: prev.length === 0 }),
        ]);
        setFormError('');
    };

    const updateUnitRow = (key: string, field: keyof UnitDraft, value: string | boolean) => {
        setUnitDrafts(prev => prev.map(row => (row.key === key ? { ...row, [field]: value } : row)));
        setFormError('');
    };

    const removeUnitRow = (key: string) => {
        setUnitDrafts(prev => prev.filter(row => row.key !== key));
        setFormError('');
    };

    const setDefaultUnit = (key: string, field: 'isDefaultSale' | 'isDefaultPurchase') => {
        setUnitDrafts(prev =>
            prev.map(row => ({
                ...row,
                [field]: row.key === key ? !row[field] : false,
            }))
        );
        setFormError('');
    };

    const resetAddForm = (preserveCategory?: string, extraSkus: string[] = []) => {
        const defaultCat = preserveCategory || 'إلكترونيات';
        setEditingItem(null);
        setName('');
        setDescription('');
        setCategory(defaultCat);
        setSku(generateSmartSku(defaultCat, undefined, extraSkus));
        setIsSkuCustom(false);
        setPurchasePrice('100');
        setSalePrice('150');
        setPriceLevels([]);
        resetUnits();
        setReorderPoint('5');
        const initialStockMap: { [key: string]: string } = {};
        warehouses.forEach(w => {
            initialStockMap[w.id] = '0';
        });
        setStockInputs(initialStockMap);
        setBulkStockValue('');
        setCloneTemplateId('');
        setFormError('');
    };

    const handleOpenAdd = () => {
        resetAddForm('إلكترونيات');
        setModalSavedNotice('');
        setIsFormModalOpen(true);
    };

    const buildStockInputs = (sourceStock?: { [warehouseId: string]: number }) => {
        const normalizedStock: { [key: string]: string } = {};
        warehouses.forEach((w) => {
            normalizedStock[w.id] = String(Math.max(0, Math.floor(Number(sourceStock?.[w.id] ?? 0))));
        });
        // Preserve any legacy stock key that is not in the current warehouses list.
        for (const [whId, qty] of Object.entries(sourceStock || {})) {
            if (!(whId in normalizedStock)) {
                normalizedStock[whId] = String(Math.max(0, Math.floor(Number(qty) || 0)));
            }
        }
        return normalizedStock;
    };

    const handleOpenEdit = (item: Item) => {
        setEditingItem(item);
        setName(item.name);
        setDescription(item.description);
        setSku(item.sku);
        setIsSkuCustom(true);
        setCategory(item.category);
        setPurchasePrice(String(item.purchasePrice));
        setSalePrice(String(item.salePrice));
        loadPriceLevelsFromItem(item);
        loadUnitsFromItem(item);
        setReorderPoint(String(item.reorderPoint));
        // Ensure ALL existing warehouses are represented in stock map
        setStockInputs(buildStockInputs(item.stock));
        setBulkStockValue('');
        setCloneTemplateId('');
        setFormError('');
        setModalSavedNotice('');
        setIsFormModalOpen(true);
    };

    const handleCategorySelect = (nextCat: string) => {
        setCategory(nextCat);
        if (!editingItem && !isSkuCustom) {
            setSku(generateSmartSku(nextCat));
        }
        setFormError('');
    };

    const handleCloneFromItem = (sourceId: string) => {
        setCloneTemplateId(sourceId);
        if (!sourceId) return;
        const source = items.find((i) => i.id === sourceId);
        if (!source) return;
        setName(`${source.name} - نسخة`);
        setDescription(source.description);
        setCategory(source.category);
        setSku(generateSmartSku(source.category));
        setIsSkuCustom(false);
        setPurchasePrice(String(source.purchasePrice));
        setSalePrice(String(source.salePrice));
        loadPriceLevelsFromItem(source);
        loadUnitsFromItem(source);
        setReorderPoint(String(source.reorderPoint));
        // Keep opening balances at zero for the cloned variant; balances should come from real receipts/movements.
        setStockInputs(buildStockInputs(undefined));
        setFormError('');
    };

    const handleApplyMarkupPercent = (pct: number) => {
        const cost = Math.max(0, Number(purchasePrice) || 0);
        const computedSale = cost * (1 + pct / 100);
        setSalePrice(Number.isInteger(computedSale) ? String(computedSale) : computedSale.toFixed(2));
        setFormError('');
    };

    const handleApplyBulkStock = () => {
        const val = Math.max(0, Math.floor(Number(bulkStockValue) || 0));
        const next: { [key: string]: string } = {};
        warehouses.forEach(w => {
            next[w.id] = w.isActive === false ? stockInputs[w.id] ?? '0' : String(val);
        });
        setStockInputs(next);
        setBulkStockValue('');
    };

    const handleClearAllStock = () => {
        const next: { [key: string]: string } = {};
        warehouses.forEach(w => {
            next[w.id] = '0';
        });
        setStockInputs(next);
    };

    const getItemReferenceBlockReason = (item: Item): string | null => {
        const totalStock = getItemTotalStock(item, warehouses, 'all');
        if (totalStock > 0) {
            return `لا يمكن حذف الصنف "${item.name}" لوجود رصيد حالي (${formatNum(totalStock)} وحدة). قم بصرف أو تسوية الرصيد أولاً.`;
        }
        const txCount = transactions.filter(tx => tx.itemId === item.id).length;
        if (txCount > 0) {
            return `لا يمكن حذف الصنف "${item.name}" لارتباطه بـ ${txCount} حركة مخزنية مسجلة للحفاظ على سلامة السجل التاريخي.`;
        }
        const invCount =
            salesInvoices.filter(inv => inv.items.some(l => l.itemId === item.id)).length +
            purchaseInvoices.filter(inv => inv.items.some(l => l.itemId === item.id)).length;
        if (invCount > 0) {
            return `لا يمكن حذف الصنف "${item.name}" لارتباطه بـ ${invCount} فاتورة مبيعات/مشتريات مسجلة.`;
        }
        return null;
    };

    const handleRequestDelete = (item: Item) => {
        const reason = getItemReferenceBlockReason(item);
        if (reason) {
            showStatus('error', reason);
            return;
        }
        setDeletingItem(item);
    };

    const handleConfirmDelete = () => {
        if (!deletingItem) return;
        const reason = getItemReferenceBlockReason(deletingItem);
        if (reason) {
            setDeletingItem(null);
            showStatus('error', reason);
            return;
        }
        const deletedName = deletingItem.name;
        setItems(prev => prev.filter(i => i.id !== deletingItem.id));
        if (viewingItem?.id === deletingItem.id) {
            setViewingItem(null);
        }
        setDeletingItem(null);
        showStatus('success', `تم حذف الصنف "${deletedName}" من الدليل بنجاح.`);
    };

    const saveItem = (keepOpenForAnother: boolean) => {
        const trimmedName = name.trim();
        const trimmedSku = sku.trim();
        const trimmedCategory = category.trim() || 'عام';
        const parsedPurchase = canViewCosts
            ? Math.max(0, Number(purchasePrice) || 0)
            : editingItem
            ? editingItem.purchasePrice
            : 0;
        const parsedSale = Math.max(0, Number(salePrice) || 0);
        const parsedReorder = Math.max(0, Math.floor(Number(reorderPoint) || 0));

        const seenLevels = new Set<string>();
        const sanitizedLevels: ItemPriceLevel[] = [];
        for (const row of priceLevels) {
            const levelName = row.name.trim();
            if (!levelName) continue;
            if (seenLevels.has(levelName.toLowerCase())) {
                setFormError(`اسم مستوى التسعير "${levelName}" مكرر لهذا الصنف.`);
                return;
            }
            seenLevels.add(levelName.toLowerCase());
            sanitizedLevels.push({
                name: levelName,
                price: Math.max(0, Number(row.price) || 0),
            });
        }

        if (!trimmedName) {
            setFormError('يرجى إدخال اسم الصنف.');
            return;
        }
        if (!trimmedSku) {
            setFormError('يرجى إدخال رمز الصنف (SKU).');
            return;
        }

        const duplicateSkuItem = items.find(
            i => i.sku.trim().toLowerCase() === trimmedSku.toLowerCase() && i.id !== editingItem?.id
        );
        if (duplicateSkuItem) {
            setFormError(
                `رمز SKU "${trimmedSku}" مستخدم بالفعل للصنف "${duplicateSkuItem.name}". يرجى إدخال رمز فريد.`
            );
            return;
        }

        // --- Units, conversion factors and price limits validation ---
        const trimmedBaseUnit = normalizeBaseUnitName(baseUnitName);
        const parsedMinSale = parseOptionalNonNegative(minSalePrice);
        const parsedMaxSale = parseOptionalNonNegative(maxSalePrice);
        if (String(minSalePrice).trim() && parsedMinSale === undefined) {
            setFormError('الحد الأدنى لسعر البيع غير صالح.');
            return;
        }
        if (String(maxSalePrice).trim() && parsedMaxSale === undefined) {
            setFormError('الحد الأقصى لسعر البيع غير صالح.');
            return;
        }
        if (parsedMinSale !== undefined && parsedMaxSale !== undefined && parsedMaxSale < parsedMinSale) {
            setFormError('الحد الأقصى لسعر البيع يجب أن يكون أكبر من أو يساوي الحد الأدنى.');
            return;
        }

        const existingUnitsByName = new Map<string, ItemUnit>(
            (editingItem?.units || []).map(unit => [String(unit.name || '').trim().toLowerCase(), unit])
        );
        const seenUnitNames = new Set<string>([trimmedBaseUnit.toLowerCase()]);
        const sanitizedUnits: ItemUnit[] = [];
        let defaultSaleCount = 0;
        let defaultPurchaseCount = 0;

        for (const row of unitDrafts) {
            const unitName = row.name.trim();
            const hasAnyValue =
                unitName !== '' ||
                row.factor.trim() !== '' ||
                row.salePrice.trim() !== '' ||
                row.purchasePrice.trim() !== '' ||
                row.minSalePrice.trim() !== '' ||
                row.maxSalePrice.trim() !== '';
            if (!hasAnyValue) continue;
            if (!unitName) {
                setFormError('يرجى إدخال اسم لكل وحدة قياس أو حذف الصف الفارغ.');
                return;
            }
            const nameKey = unitName.toLowerCase();
            if (seenUnitNames.has(nameKey)) {
                setFormError(`اسم الوحدة "${unitName}" مكرر أو يطابق الوحدة الأساسية.`);
                return;
            }
            seenUnitNames.add(nameKey);
            const factor = parseRequiredPositive(row.factor);
            if (factor === null || factor <= 0) {
                setFormError(`معامل التحويل للوحدة "${unitName}" يجب أن يكون رقماً أكبر من صفر.`);
                return;
            }
            if (factor === 1) {
                setFormError(`معامل التحويل للوحدة "${unitName}" يجب أن يختلف عن 1 لأنها وحدة فرعية.`);
                return;
            }

            const unitSale = parseOptionalNonNegative(row.salePrice);
            const unitMin = parseOptionalNonNegative(row.minSalePrice);
            const unitMax = parseOptionalNonNegative(row.maxSalePrice);
            if (String(row.salePrice).trim() && unitSale === undefined) {
                setFormError(`سعر بيع الوحدة "${unitName}" غير صالح.`);
                return;
            }
            if (String(row.minSalePrice).trim() && unitMin === undefined) {
                setFormError(`الحد الأدنى لسعر الوحدة "${unitName}" غير صالح.`);
                return;
            }
            if (String(row.maxSalePrice).trim() && unitMax === undefined) {
                setFormError(`الحد الأقصى لسعر الوحدة "${unitName}" غير صالح.`);
                return;
            }
            if (unitMin !== undefined && unitMax !== undefined && unitMax < unitMin) {
                setFormError(`الحد الأقصى لسعر الوحدة "${unitName}" أقل من الحد الأدنى.`);
                return;
            }
            if (
                unitSale !== undefined &&
                unitSale > 0 &&
                ((unitMin !== undefined && unitSale < unitMin) || (unitMax !== undefined && unitSale > unitMax))
            ) {
                setFormError(`سعر بيع الوحدة "${unitName}" خارج الحدود السعرية المحددة لها.`);
                return;
            }
            const unitPurchase = canViewCosts
                ? parseOptionalNonNegative(row.purchasePrice)
                : existingUnitsByName.get(nameKey)?.purchasePrice;
            if (canViewCosts && String(row.purchasePrice).trim() && unitPurchase === undefined) {
                setFormError(`سعر شراء الوحدة "${unitName}" غير صالح.`);
                return;
            }
            if (row.isDefaultSale) defaultSaleCount += 1;
            if (row.isDefaultPurchase) defaultPurchaseCount += 1;
            sanitizedUnits.push({
                id:
                    String(row.id || '').trim() ||
                    existingUnitsByName.get(nameKey)?.id ||
                    `unit_${Date.now()}_${sanitizedUnits.length}_${Math.random().toString(36).slice(2, 6)}`,
                name: unitName,
                factor,
                ...(unitSale !== undefined ? { salePrice: unitSale } : {}),
                ...(unitPurchase !== undefined ? { purchasePrice: unitPurchase } : {}),
                ...(unitMin !== undefined ? { minSalePrice: unitMin } : {}),
                ...(unitMax !== undefined ? { maxSalePrice: unitMax } : {}),
                ...(row.isDefaultSale ? { isDefaultSale: true } : {}),
                ...(row.isDefaultPurchase ? { isDefaultPurchase: true } : {}),
            });
        }

        if (defaultSaleCount > 1 || defaultPurchaseCount > 1) {
            setFormError('يمكن تحديد وحدة افتراضية واحدة فقط للبيع وواحدة فقط للشراء.');
            return;
        }

        const sanitizedStock: { [key: string]: number } = {};
        warehouses.forEach((w) => {
            sanitizedStock[w.id] = Math.max(0, Math.floor(Number(stockInputs[w.id]) || 0));
        });
        // Preserve orphan/legacy warehouse balances that are not in the active warehouse list.
        for (const [whId, qty] of Object.entries(stockInputs)) {
            if (whId in sanitizedStock) continue;
            sanitizedStock[whId] = Math.max(0, Math.floor(Number(qty) || 0));
        }

        if (editingItem) {
            setItems(prev =>
                prev.map(i =>
                    i.id === editingItem.id
                        ? {
                              ...i,
                              name: trimmedName,
                              description: description.trim(),
                              sku: trimmedSku,
                              category: trimmedCategory,
                              purchasePrice: parsedPurchase,
                              salePrice: parsedSale,
                              priceLevels: sanitizedLevels,
                              baseUnitName: trimmedBaseUnit,
                              minSalePrice: parsedMinSale,
                              maxSalePrice: parsedMaxSale,
                              units: sanitizedUnits,
                              reorderPoint: parsedReorder,
                              stock: sanitizedStock,
                          }
                        : i
                )
            );
            setIsFormModalOpen(false);
            showStatus('success', `تم تحديث بيانات الصنف "${trimmedName}" بنجاح.`);
        } else {
            const newItem: Item = {
                id: `item_${Date.now()}`,
                name: trimmedName,
                description: description.trim(),
                sku: trimmedSku,
                category: trimmedCategory,
                purchasePrice: parsedPurchase,
                salePrice: parsedSale,
                priceLevels: sanitizedLevels,
                baseUnitName: trimmedBaseUnit,
                minSalePrice: parsedMinSale,
                maxSalePrice: parsedMaxSale,
                units: sanitizedUnits,
                reorderPoint: parsedReorder,
                stock: sanitizedStock,
            };
            setItems(prev => [...prev, newItem]);
            if (keepOpenForAnother) {
                resetAddForm(trimmedCategory, [trimmedSku]);
                setModalSavedNotice(`تم حفظ الصنف "${trimmedName}" (${trimmedSku}) — يمكنك الآن إدخال الصنف التالي.`);
            } else {
                setIsFormModalOpen(false);
                showStatus('success', `تمت إضافة الصنف "${trimmedName}" (${trimmedSku}) بنجاح.`);
            }
        }
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        saveItem(false);
    };

    const filteredAndSortedItems = useMemo(() => {
        const q = searchTerm.trim().toLowerCase();

        const filtered = items.filter(item => {
            const matchesSearch =
                !q ||
                item.name.toLowerCase().includes(q) ||
                item.sku.toLowerCase().includes(q) ||
                item.description.toLowerCase().includes(q) ||
                item.category.toLowerCase().includes(q) ||
                normalizeBaseUnitName(item.baseUnitName).toLowerCase().includes(q) ||
                (item.units || []).some(unit => String(unit.name || '').toLowerCase().includes(q));
            if (!matchesSearch) return false;

            if (selectedCategory !== 'all' && item.category !== selectedCategory) return false;

            const qty = getItemTotalStock(item, warehouses, selectedWarehouse);
            if (stockStatusFilter === 'out' && qty > 0) return false;
            if (stockStatusFilter === 'low' && (qty === 0 || qty > item.reorderPoint)) return false;
            if (stockStatusFilter === 'available' && qty <= item.reorderPoint) return false;

            return true;
        });

        return [...filtered].sort((a, b) => {
            const qtyA = getItemTotalStock(a, warehouses, selectedWarehouse);
            const qtyB = getItemTotalStock(b, warehouses, selectedWarehouse);
            switch (sortBy) {
                case 'name_asc':
                    return a.name.localeCompare(b.name, 'ar');
                case 'stock_asc':
                    return qtyA - qtyB;
                case 'stock_desc':
                    return qtyB - qtyA;
                case 'value_desc':
                    return qtyB * b.purchasePrice - qtyA * a.purchasePrice;
                case 'margin_desc':
                    return b.salePrice - b.purchasePrice - (a.salePrice - a.purchasePrice);
                default:
                    return 0;
            }
        });
    }, [items, warehouses, searchTerm, selectedCategory, selectedWarehouse, stockStatusFilter, sortBy]);

    const filteredTotals = useMemo(() => {
        let totalQty = 0;
        let totalCost = 0;
        let totalSale = 0;
        let lowOrOut = 0;
        for (const item of filteredAndSortedItems) {
            const qty = getItemTotalStock(item, warehouses, selectedWarehouse);
            totalQty += qty;
            totalCost += qty * item.purchasePrice;
            totalSale += qty * item.salePrice;
            if (qty <= item.reorderPoint) lowOrOut += 1;
        }
        return { totalQty, totalCost, totalSale, lowOrOut };
    }, [filteredAndSortedItems, warehouses, selectedWarehouse]);

    const handleResetFilters = () => {
        setSearchTerm('');
        setSelectedCategory('all');
        setSelectedWarehouse('all');
        setStockStatusFilter('all');
        setSortBy('default');
    };

    const handleExportCsv = () => {
        const headers = canViewCosts
            ? [
                  'SKU',
                  'اسم الصنف',
                  'الفئة',
                  'سعر الشراء',
                  'سعر البيع',
                  'هامش الربح',
                  'الرصيد المعروض',
                  'حد إعادة الطلب',
                  'القيمة بالتكلفة',
              ]
            : ['SKU', 'اسم الصنف', 'الفئة', 'سعر البيع', 'الرصيد المعروض', 'حد إعادة الطلب'];
        const lines = [
            headers.join(','),
            ...filteredAndSortedItems.map(item => {
                const qty = getItemTotalStock(item, warehouses, selectedWarehouse);
                if (!canViewCosts) {
                    return [
                        `"${item.sku.replace(/"/g, '""')}"`,
                        `"${item.name.replace(/"/g, '""')}"`,
                        `"${item.category.replace(/"/g, '""')}"`,
                        item.salePrice.toFixed(2),
                        qty,
                        item.reorderPoint,
                    ].join(',');
                }
                const margin = item.salePrice - item.purchasePrice;
                const costValue = qty * item.purchasePrice;
                return [
                    `"${item.sku.replace(/"/g, '""')}"`,
                    `"${item.name.replace(/"/g, '""')}"`,
                    `"${item.category.replace(/"/g, '""')}"`,
                    item.purchasePrice.toFixed(2),
                    item.salePrice.toFixed(2),
                    margin.toFixed(2),
                    qty,
                    item.reorderPoint,
                    costValue.toFixed(2),
                ].join(',');
            }),
        ];
        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `items_catalog_${new Date().toISOString().split('T')[0]}.csv`;
        link.click();
        URL.revokeObjectURL(url);
        showStatus('success', `تم تصدير ${filteredAndSortedItems.length} صنف إلى ملف CSV.`);
    };

    const handleExportExcel = () => {
        if (filteredAndSortedItems.length === 0) return;

        const catalogHeaders = canViewCosts
            ? [
                  'SKU',
                  'اسم الصنف',
                  'الفئة',
                  'الوصف',
                  `سعر الشراء (${currencySymbol})`,
                  `سعر البيع (${currencySymbol})`,
                  `هامش الربح (${currencySymbol})`,
                  'نسبة الهامش',
                  'الرصيد المعروض',
                  'حد إعادة الطلب',
                  `القيمة بالتكلفة (${currencySymbol})`,
                  `القيمة بسعر البيع (${currencySymbol})`,
              ]
            : ['SKU', 'اسم الصنف', 'الفئة', 'الوصف', `سعر البيع (${currencySymbol})`, 'الرصيد المعروض', 'حد إعادة الطلب', `القيمة بسعر البيع (${currencySymbol})`];

        let totalQtySum = 0;
        let totalCostSum = 0;
        let totalSaleSum = 0;

        const catalogRows = filteredAndSortedItems.map(item => {
            const qty = getItemTotalStock(item, warehouses, selectedWarehouse);
            const saleVal = Math.round((qty * item.salePrice + Number.EPSILON) * 100) / 100;
            totalQtySum += qty;
            totalSaleSum += saleVal;

            if (!canViewCosts) {
                return [
                    item.sku,
                    item.name,
                    item.category,
                    item.description || '',
                    item.salePrice,
                    qty,
                    item.reorderPoint,
                    saleVal,
                ];
            }

            const margin = Math.round((item.salePrice - item.purchasePrice + Number.EPSILON) * 100) / 100;
            const marginPct = item.salePrice > 0 ? margin / item.salePrice : 0;
            const costVal = Math.round((qty * item.purchasePrice + Number.EPSILON) * 100) / 100;
            totalCostSum += costVal;

            return [
                item.sku,
                item.name,
                item.category,
                item.description || '',
                item.purchasePrice,
                item.salePrice,
                margin,
                { v: marginPct, z: '0.0%' },
                qty,
                item.reorderPoint,
                costVal,
                saleVal,
            ];
        });

        const totalsRow = canViewCosts
            ? [
                  'الإجمالي',
                  `${filteredAndSortedItems.length} صنف`,
                  '',
                  '',
                  '',
                  '',
                  '',
                  '',
                  totalQtySum,
                  '',
                  Math.round((totalCostSum + Number.EPSILON) * 100) / 100,
                  Math.round((totalSaleSum + Number.EPSILON) * 100) / 100,
              ]
            : ['الإجمالي', `${filteredAndSortedItems.length} صنف`, '', '', '', totalQtySum, '', Math.round((totalSaleSum + Number.EPSILON) * 100) / 100];

        const activeWh = selectedWarehouse === 'all' ? warehouses : warehouses.filter(w => w.id === selectedWarehouse);
        const whHeaders = ['SKU', 'اسم الصنف', 'الفئة', ...activeWh.map(w => w.name), 'الإجمالي', 'حد الطلب'];
        const whRows = filteredAndSortedItems.map(item => {
            const perWh = activeWh.map(w => Math.max(0, Number(item.stock[w.id] ?? 0)));
            const rowSum = perWh.reduce((a, b) => a + b, 0);
            return [item.sku, item.name, item.category, ...perWh, rowSum, item.reorderPoint];
        });

        exportWorkbookToXlsx({
            fileName: `items_catalog_${new Date().toISOString().split('T')[0]}`,
            sheets: [
                {
                    name: 'كتالوج الأصناف',
                    title: 'جدول الأصناف والأسعار والمخزون',
                    subtitle: `عدد الأصناف المصدرة: ${filteredAndSortedItems.length} · تاريخ التصدير: ${new Date().toISOString().split('T')[0]}`,
                    headers: catalogHeaders,
                    rows: catalogRows,
                    totalsRow,
                },
                {
                    name: 'توزيع المستودعات',
                    title: 'توزيع أرصدة الأصناف على المستودعات',
                    headers: whHeaders,
                    rows: whRows,
                },
            ],
        });
        showStatus('success', `تم تصدير ${filteredAndSortedItems.length} صنف إلى ملف Excel (.xlsx).`);
    };

    // Modal live metrics & validations
    const modalPurchaseNum = Math.max(0, Number(purchasePrice) || 0);
    const modalSaleNum = Math.max(0, Number(salePrice) || 0);
    const modalReorderNum = Math.max(0, Math.floor(Number(reorderPoint) || 0));
    const modalProfit = modalSaleNum - modalPurchaseNum;
    const modalMarkupPct = modalPurchaseNum > 0 ? (modalProfit / modalPurchaseNum) * 100 : 0;
    const modalMarginOnSalePct = modalSaleNum > 0 ? (modalProfit / modalSaleNum) * 100 : 0;
    const modalTotalStock = warehouses.reduce(
        (sum: number, wh) => sum + Math.max(0, Math.floor(Number(stockInputs[wh.id]) || 0)),
        0
    );
    const modalTotalCostValue = modalTotalStock * modalPurchaseNum;
    const modalTotalSaleValue = modalTotalStock * modalSaleNum;

    const liveDuplicateSkuItem = useMemo(() => {
        const q = sku.trim().toLowerCase();
        if (!q) return null;
        return items.find(i => i.sku.trim().toLowerCase() === q && i.id !== editingItem?.id) || null;
    }, [sku, items, editingItem]);

    const liveDuplicateNameItem = useMemo(() => {
        const q = name.trim().toLowerCase();
        if (!q) return null;
        return items.find(i => i.name.trim().toLowerCase() === q && i.id !== editingItem?.id) || null;
    }, [name, items, editingItem]);

    const isModalSubmittable =
        name.trim().length > 0 && sku.trim().length > 0 && !liveDuplicateSkuItem;

    // Viewing Item transactions
    const viewingItemTransactions = useMemo(() => {
        if (!viewingItem) return [];
        return transactions
            .filter(t => t.itemId === viewingItem.id)
            .sort((a, b) => b.date.localeCompare(a.date))
            .slice(0, 6);
    }, [viewingItem, transactions]);

    const warehouseNameMap = useMemo(() => {
        return new Map(warehouses.map(w => [w.id, w.name]));
    }, [warehouses]);

    const hasActiveFilters =
        searchTerm.trim() !== '' ||
        selectedCategory !== 'all' ||
        selectedWarehouse !== 'all' ||
        stockStatusFilter !== 'all' ||
        sortBy !== 'default';

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">إدارة الأصناف والمخزون</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        متابعة الأسعار، هوامش الربح، وحدود إعادة الطلب وتوزيع الأرصدة على المستودعات
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => requestOpenReport('inv_item_card')}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-sky-300 border border-gray-700 font-semibold py-2 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                    >
                        <ChartBarIcon className="w-4 h-4" />
                        كارت الصنف والتقارير
                    </button>
                    <button
                        type="button"
                        onClick={handleExportExcel}
                        disabled={filteredAndSortedItems.length === 0}
                        className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير Excel
                    </button>
                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={filteredAndSortedItems.length === 0}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200 border border-gray-700 font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير CSV
                    </button>
                    <button
                        type="button"
                        onClick={handleOpenAdd}
                        className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        إضافة صنف جديد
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

            {/* 4-Card KPI Summary Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الأصناف المسجلة</p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatNum(kpis.totalItems)}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">{formatNum(categories.length)} فئات نشطة</p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الكميات بالمستودعات</p>
                    <p className="text-2xl font-bold text-indigo-400 font-mono tabular-nums mt-2">
                        {formatNum(kpis.totalUnits)}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">موزعة على {formatNum(warehouses.length)} مستودعات</p>
                </div>

                {canViewCosts ? (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">قيمة المخزون بالتكلفة</p>
                        <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                            {formatNum(kpis.totalCostValue, 2)}{' '}
                            <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                        </p>
                        <p className="text-xs text-gray-500 font-mono tabular-nums mt-1">
                            القيمة البيعية: {formatNum(kpis.totalSaleValue, 2)} {currencySymbol}
                        </p>
                    </div>
                ) : (
                    <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                        <p className="text-xs font-medium text-gray-400">القيمة البيعية التقديرية</p>
                        <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                            {formatNum(kpis.totalSaleValue, 2)}{' '}
                            <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                        </p>
                        <p className="text-xs text-gray-500 mt-1">عرض التكلفة مقيد حسب صلاحيات الحساب</p>
                    </div>
                )}

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70 flex flex-col justify-between">
                    <div>
                        <p className="text-xs font-medium text-gray-400">أصناف عند أو تحت حد الطلب</p>
                        <p
                            className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
                                !lowStockAlertEnabled
                                    ? 'text-gray-400'
                                    : kpis.lowStockCount > 0
                                    ? 'text-amber-400'
                                    : 'text-emerald-400'
                            }`}
                        >
                            {formatNum(kpis.lowStockCount)}
                        </p>
                    </div>
                    {!lowStockAlertEnabled ? (
                        <p className="text-xs text-gray-500 mt-1">تنبيهات النواقص معطلة من إعدادات النظام</p>
                    ) : kpis.lowStockCount > 0 ? (
                        <button
                            type="button"
                            onClick={() =>
                                setStockStatusFilter(prev => (prev === 'low' ? 'all' : 'low'))
                            }
                            className="text-xs font-semibold text-amber-400 hover:text-amber-300 text-right mt-1 transition-colors"
                        >
                            {stockStatusFilter === 'low' ? 'عرض جميع الأصناف ←' : 'تصفية النواقص ←'}
                        </button>
                    ) : (
                        <p className="text-xs text-gray-500 mt-1">جميع الأرصدة بمستوى آمن</p>
                    )}
                </div>
            </div>

            {/* Filter & Search Toolbar */}
            <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3 items-center">
                <div className="xl:col-span-4 relative">
                    <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                        type="text"
                        placeholder="ابحث بالاسم، SKU، الفئة أو الوصف..."
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                </div>

                <div className="xl:col-span-2">
                    <select
                        value={selectedCategory}
                        onChange={e => setSelectedCategory(e.target.value)}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        aria-label="تصفية حسب الفئة"
                    >
                        <option value="all">كل الفئات</option>
                        {categories.map(cat => (
                            <option key={cat} value={cat}>
                                {cat}
                            </option>
                        ))}
                    </select>
                </div>

                <div className="xl:col-span-2">
                    <select
                        value={selectedWarehouse}
                        onChange={e => setSelectedWarehouse(e.target.value)}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        aria-label="تصفية حسب المستودع"
                    >
                        <option value="all">كل المستودعات</option>
                        {warehouses.map(wh => (
                            <option key={wh.id} value={wh.id}>
                                {wh.name}
                            </option>
                        ))}
                    </select>
                </div>

                <div className="xl:col-span-2">
                    <select
                        value={stockStatusFilter}
                        onChange={e => setStockStatusFilter(e.target.value as StockStatusFilter)}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        aria-label="تصفية حسب حالة المخزون"
                    >
                        <option value="all">كل الحالات</option>
                        <option value="available">متوفر</option>
                        <option value="low">قارب على النفاد</option>
                        <option value="out">نفد الرصيد</option>
                    </select>
                </div>

                <div className="xl:col-span-2">
                    <select
                        value={sortBy}
                        onChange={e => setSortBy(e.target.value as SortOption)}
                        className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        aria-label="ترتيب الأصناف"
                    >
                        <option value="default">الترتيب الافتراضي</option>
                        <option value="name_asc">الاسم (أ - ي)</option>
                        <option value="stock_asc">الأقل مخزوناً</option>
                        <option value="stock_desc">الأعلى مخزوناً</option>
                        {canViewCosts && <option value="value_desc">الأعلى قيمة</option>}
                        {canViewCosts && <option value="margin_desc">الأعلى ربحية</option>}
                    </select>
                </div>
            </div>

            {/* Items Data Grid */}
            <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                <div className="px-4 py-3 border-b border-gray-700/70 bg-gray-900/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="text-gray-300">
                        عرض <span className="font-mono tabular-nums font-semibold text-white">{formatNum(filteredAndSortedItems.length)}</span>{' '}
                        من <span className="font-mono tabular-nums text-gray-200">{formatNum(items.length)}</span> صنف
                        {hasActiveFilters && <span className="text-indigo-300 mr-1">(بعد التصفية)</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-gray-400">
                        <span>الرصيد المعروض: <span className="font-mono tabular-nums text-gray-200">{formatNum(filteredTotals.totalQty)}</span></span>
                        {canViewCosts && (
                            <span>قيمة التكلفة: <span className="font-mono tabular-nums text-emerald-300">{formatNum(filteredTotals.totalCost, 2)} {currencySymbol}</span></span>
                        )}
                        <span>قيمة البيع: <span className="font-mono tabular-nums text-indigo-300">{formatNum(filteredTotals.totalSale, 2)} {currencySymbol}</span></span>
                        {filteredTotals.lowOrOut > 0 && (
                            <span className="text-amber-400">نواقص/حد طلب: <span className="font-mono tabular-nums">{formatNum(filteredTotals.lowOrOut)}</span></span>
                        )}
                    </div>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-right text-sm">
                        <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                            <tr>
                                <th className="py-3.5 px-4 font-medium">الصنف</th>
                                <th className="py-3.5 px-4 font-medium">SKU</th>
                                {canViewCosts && <th className="py-3.5 px-4 font-medium text-left">سعر الشراء</th>}
                                <th className="py-3.5 px-4 font-medium text-left">سعر البيع</th>
                                {canViewCosts && <th className="py-3.5 px-4 font-medium text-left">هامش الربح</th>}
                                <th className="py-3.5 px-4 font-medium text-center">
                                    {selectedWarehouse === 'all' ? 'إجمالي الرصيد' : 'رصيد المستودع'}
                                </th>
                                <th className="py-3.5 px-4 font-medium text-center">حد الطلب</th>
                                <th className="py-3.5 px-4 font-medium text-center">الإجراءات</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-700/70">
                            {filteredAndSortedItems.map(item => {
                                const displayStock = getItemTotalStock(item, warehouses, selectedWarehouse);
                                const isOut = displayStock === 0;
                                const isLow = !isOut && displayStock <= item.reorderPoint;
                                const margin = item.salePrice - item.purchasePrice;
                                const marginPct = item.purchasePrice > 0 ? (margin / item.purchasePrice) * 100 : 0;

                                return (
                                    <tr key={item.id} className="hover:bg-gray-700/30 transition-colors">
                                        <td className="py-3.5 px-4">
                                            <button
                                                type="button"
                                                onClick={() => setViewingItem(item)}
                                                className="font-semibold text-white hover:text-indigo-300 text-right transition-colors"
                                            >
                                                {item.name}
                                            </button>
                                            <div className="text-xs text-gray-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                                                <span className="text-indigo-300 font-medium">{item.category}</span>
                                                {item.description && (
                                                    <>
                                                        <span aria-hidden="true">·</span>
                                                        <span className="truncate max-w-xs">{item.description}</span>
                                                    </>
                                                )}
                                            </div>
                                        </td>

                                        <td className="py-3.5 px-4 font-mono tabular-nums text-xs text-indigo-300 whitespace-nowrap">
                                            {toArabicDigits(item.sku)}
                                        </td>

                                        {canViewCosts && (
                                            <td className="py-3.5 px-4 font-mono tabular-nums text-left text-gray-300 whitespace-nowrap">
                                                {formatNum(item.purchasePrice, 2)} {currencySymbol}
                                                <span className="block text-[10px] font-normal text-gray-500">
                                                    / {normalizeBaseUnitName(item.baseUnitName)}
                                                </span>
                                            </td>
                                        )}

                                        <td className="py-3.5 px-4 font-mono tabular-nums text-left text-emerald-400 font-semibold whitespace-nowrap">
                                            {formatNum(item.salePrice, 2)} {currencySymbol}
                                            <span className="block text-[10px] font-normal text-gray-500">
                                                / {normalizeBaseUnitName(item.baseUnitName)}
                                                {(item.units || []).length > 0 && (
                                                    <span className="text-indigo-400">
                                                        {' '}· {formatNum((item.units || []).length)} وحدة إضافية
                                                    </span>
                                                )}
                                            </span>
                                        </td>

                                        {canViewCosts && (
                                            <td className="py-3.5 px-4 font-mono tabular-nums text-left whitespace-nowrap">
                                                <span className={margin >= 0 ? 'text-gray-200' : 'text-red-400'}>
                                                    {formatNum(margin, 2)} {currencySymbol}
                                                </span>
                                                <span className="block text-[11px] text-gray-400">
                                                    {formatArabicPercent(marginPct, 1)}
                                                </span>
                                            </td>
                                        )}

                                        <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                            <span
                                                className={`font-mono tabular-nums font-bold ${
                                                    isOut
                                                        ? 'text-red-400'
                                                        : isLow
                                                        ? 'text-amber-400'
                                                        : 'text-white'
                                                }`}
                                            >
                                                {formatNum(displayStock)}
                                                <span className="text-[10px] font-normal text-gray-500 mr-1">
                                                    {normalizeBaseUnitName(item.baseUnitName)}
                                                </span>
                                            </span>
                                            <span
                                                className={`block text-[11px] font-medium ${
                                                    isOut
                                                        ? 'text-red-400'
                                                        : isLow
                                                        ? 'text-amber-400'
                                                        : 'text-emerald-400'
                                                }`}
                                            >
                                                {isOut ? 'نفد الرصيد' : isLow ? 'تحت حد الطلب' : 'متوفر'}
                                            </span>
                                        </td>

                                        <td className="py-3.5 px-4 text-center font-mono tabular-nums text-gray-400">
                                            {formatNum(item.reorderPoint)}
                                        </td>

                                        <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                            <div className="inline-flex items-center justify-center gap-1.5">
                                                <button
                                                    type="button"
                                                    onClick={() => setViewingItem(item)}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-gray-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="تفاصيل الصنف والأرصدة"
                                                >
                                                    <EyeIcon className="w-4 h-4" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenEdit(item)}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="تعديل الصنف"
                                                >
                                                    <PencilIcon className="w-4 h-4" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleRequestDelete(item)}
                                                    className="p-1.5 bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                    title="حذف الصنف"
                                                >
                                                    <TrashIcon className="w-4 h-4" />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}

                            {filteredAndSortedItems.length === 0 && (
                                <tr>
                                    <td colSpan={canViewCosts ? 8 : 6} className="text-center py-12 px-4">
                                        <p className="text-gray-300 font-medium text-sm">
                                            {items.length === 0
                                                ? 'لا توجد أصناف مسجلة في النظام بعد.'
                                                : 'لا توجد أصناف مطابقة لمعايير البحث والتصفية الحالية.'}
                                        </p>
                                        <div className="mt-3 flex justify-center gap-2">
                                            {hasActiveFilters && (
                                                <button
                                                    type="button"
                                                    onClick={handleResetFilters}
                                                    className="px-4 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-medium"
                                                >
                                                    إعادة تعيين الفلاتر
                                                </button>
                                            )}
                                            {items.length === 0 && (
                                                <button
                                                    type="button"
                                                    onClick={handleOpenAdd}
                                                    className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                                                >
                                                    إضافة أول صنف
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Modal 1: Upgraded Add / Edit Item */}
            <Modal
                isOpen={isFormModalOpen}
                onClose={() => setIsFormModalOpen(false)}
                title={editingItem ? `تعديل بيانات الصنف: ${editingItem.name}` : 'إضافة صنف جديد'}
                subtitle={
                    editingItem
                        ? 'تحديث بيانات التعريف والتسعير وأرصدة المستودعات'
                        : 'إدخال التعريف والتسعير وحساب هامش الربح وتوزيع الرصيد الافتتاحي على المستودعات'
                }
                size="xl"
            >
                <form onSubmit={handleSubmit} className="space-y-5">
                    {modalSavedNotice && (
                        <div className="p-3 rounded-lg bg-emerald-950/60 border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-2">
                            <CheckCircleIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                            <span>{modalSavedNotice}</span>
                        </div>
                    )}

                    {formError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {formError}
                        </div>
                    )}

                    {/* Clone from existing template helper (Add mode only) */}
                    {!editingItem && items.length > 0 && (
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-gray-900/50 px-4 py-2.5 rounded-xl border border-gray-700/80">
                            <div className="text-xs text-gray-300">
                                <span className="font-semibold text-white">تعبئة سريعة من صنف حالي</span>
                                <span className="text-gray-400 mr-1.5">(اختياري — لنسخ الفئة والأسعار وتوليد SKU جديد)</span>
                            </div>
                            <select
                                value={cloneTemplateId}
                                onChange={e => handleCloneFromItem(e.target.value)}
                                className="sm:w-72 bg-gray-800 text-white px-3 py-1.5 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                aria-label="نسخ بيانات من صنف موجود"
                            >
                                <option value="">— ابدأ ببيانات فارغة —</option>
                                {items.map(existing => (
                                    <option key={existing.id} value={existing.id}>
                                        {existing.name} ({toArabicDigits(existing.sku)})
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}

                    {/* Section 1: Basic Identification & Category */}
                    <div className="space-y-4">
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                            <div className="md:col-span-6">
                                <label className="block text-xs font-medium text-gray-300 mb-1">
                                    اسم الصنف <span className="text-red-400">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    value={name}
                                    onChange={e => {
                                        setName(e.target.value);
                                        setFormError('');
                                    }}
                                    placeholder="مثال: شاشة ديل ٢٧ بوصة ٤K"
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                                {liveDuplicateNameItem && (
                                    <p className="text-[11px] text-amber-400 mt-1">
                                        تنبيه: يوجد صنف مسجل بنفس الاسم ({toArabicDigits(liveDuplicateNameItem.sku)}).
                                    </p>
                                )}
                            </div>

                            <div className="md:col-span-6">
                                <label className="block text-xs font-medium text-gray-300 mb-1">
                                    رمز الصنف / الباركود (SKU) <span className="text-red-400">*</span>
                                </label>
                                <div className="flex gap-2">
                                    <input
                                        type="text"
                                        required
                                        value={sku}
                                        onChange={e => {
                                            setSku(e.target.value);
                                            setIsSkuCustom(true);
                                            setFormError('');
                                        }}
                                        placeholder="ELC-١٠٠١"
                                        className={`flex-1 bg-gray-700 text-white px-3 py-2 rounded-lg border font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none ${
                                            liveDuplicateSkuItem ? 'border-red-500' : 'border-gray-600'
                                        }`}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSku(generateSmartSku(category, editingItem?.id));
                                            setIsSkuCustom(false);
                                            setFormError('');
                                        }}
                                        className="px-3.5 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 border border-gray-600 text-xs text-indigo-300 font-semibold whitespace-nowrap shrink-0 transition-colors"
                                    >
                                        توليد رمز فريد
                                    </button>
                                </div>
                                {liveDuplicateSkuItem ? (
                                    <p className="text-[11px] text-red-400 mt-1 font-medium">
                                        رمز SKU مستخدم بالفعل للصنف "{liveDuplicateSkuItem.name}".
                                    </p>
                                ) : (
                                    <p className="text-[11px] text-gray-500 mt-1">
                                        يتغير رمز البادئة تلقائياً حسب الفئة ما لم يتم تعديله يدوياً
                                    </p>
                                )}
                            </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                            <div className="md:col-span-5">
                                <label className="block text-xs font-medium text-gray-300 mb-1">الفئة / التصنيف</label>
                                <input
                                    type="text"
                                    list="item-category-suggestions"
                                    value={category}
                                    onChange={e => handleCategorySelect(e.target.value)}
                                    placeholder="اختر أو اكتب فئة الصنف..."
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                                <datalist id="item-category-suggestions">
                                    {categorySuggestions.map(cat => (
                                        <option key={cat} value={cat} />
                                    ))}
                                </datalist>
                                <div className="flex flex-wrap gap-1.5 mt-2">
                                    {categorySuggestions.slice(0, 6).map(cat => (
                                        <button
                                            key={cat}
                                            type="button"
                                            onClick={() => handleCategorySelect(cat)}
                                            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                                                category === cat
                                                    ? 'bg-indigo-600 text-white'
                                                    : 'bg-gray-900/70 text-gray-400 hover:text-white border border-gray-700'
                                            }`}
                                        >
                                            {cat}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="md:col-span-7">
                                <label className="block text-xs font-medium text-gray-300 mb-1">الوصف والمواصفات الفنية</label>
                                <textarea
                                    value={description}
                                    onChange={e => setDescription(e.target.value)}
                                    rows={3}
                                    placeholder="وصف مختصر للموديل، الوحدة، المواصفات، أو الماركة..."
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Section 2: Pricing, Quick Markup & Reorder Point */}
                    <div className="pt-4 border-t border-gray-700/80 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-gray-200">التسعير وحد إعادة الطلب</span>
                            {canViewCosts && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-[11px] text-gray-400 ml-1">تسعير بيع سريع من التكلفة:</span>
                                    {[15, 25, 35, 50].map(pct => (
                                        <button
                                            key={pct}
                                            type="button"
                                            onClick={() => handleApplyMarkupPercent(pct)}
                                            className="px-2 py-1 rounded-md bg-gray-900/70 hover:bg-indigo-600/30 border border-gray-700 text-[11px] font-mono tabular-nums text-indigo-300 hover:text-white transition-colors"
                                        >
                                            +{formatArabicPercent(pct, 0)}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className={`grid grid-cols-1 ${canViewCosts ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-4`}>
                            {canViewCosts && (
                                <div>
                                    <label className="block text-xs font-medium text-gray-300 mb-1">
                                        سعر الشراء / التكلفة ({currencySymbol})
                                    </label>
                                    <ArabicNumberInput
                                        min={0}
                                        step={0.01}
                                        value={purchasePrice}
                                        onTextChange={val => setPurchasePrice(val)}
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                    />
                                </div>
                            )}

                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1">
                                    سعر البيع الافتراضي ({currencySymbol})
                                </label>
                                <ArabicNumberInput
                                    min={0}
                                    step={0.01}
                                    value={salePrice}
                                    onTextChange={val => setSalePrice(val)}
                                    className={`w-full bg-gray-700 text-white px-3 py-2 rounded-lg border text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none ${
                                        canViewCosts && modalSaleNum < modalPurchaseNum ? 'border-amber-500' : 'border-gray-600'
                                    }`}
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1">حد إعادة الطلب (الحد الأدنى)</label>
                                <ArabicNumberInput
                                    min={0}
                                    step={1}
                                    allowDecimal={false}
                                    value={reorderPoint}
                                    onTextChange={val => setReorderPoint(val)}
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                        </div>

                        {/* الوحدات الفرعية ومعاملات التحويل والحدود السعرية */}
                        <div className="rounded-xl bg-gray-900/50 border border-gray-700/80 p-3.5 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <p className="text-xs font-semibold text-gray-200">الوحدات ومعاملات التحويل والحدود السعرية</p>
                                    <p className="text-[11px] text-gray-500 mt-0.5">
                                        مثال: كرتونة بمعامل ١٢ = ١٢ × (قطعة). تُحفظ الأرصدة والحركات دائماً بالوحدة الأساسية.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => addUnitRow()}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-gray-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PlusIcon className="w-3.5 h-3.5" />
                                    إضافة وحدة
                                </button>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div>
                                    <label className="block text-[11px] font-medium text-gray-300 mb-1">
                                        الوحدة الأساسية
                                    </label>
                                    <input
                                        type="text"
                                        value={baseUnitName}
                                        onChange={e => {
                                            setBaseUnitName(e.target.value);
                                            setFormError('');
                                        }}
                                        placeholder="قطعة"
                                        className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                    />
                                    <p className="text-[10px] text-gray-500 mt-1">
                                        المرجع الذي تُحوّل إليه كل الوحدات.
                                    </p>
                                </div>
                                <div>
                                    <label className="block text-[11px] font-medium text-gray-300 mb-1">
                                        حد أدنى لسعر بيع الوحدة الأساسية ({currencySymbol})
                                    </label>
                                    <ArabicNumberInput
                                        min={0}
                                        step={0.01}
                                        allowEmpty
                                        value={minSalePrice}
                                        onTextChange={val => {
                                            setMinSalePrice(val);
                                            setFormError('');
                                        }}
                                        placeholder="بدون حد"
                                        className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-medium text-gray-300 mb-1">
                                        حد أقصى لسعر بيع الوحدة الأساسية ({currencySymbol})
                                    </label>
                                    <ArabicNumberInput
                                        min={0}
                                        step={0.01}
                                        allowEmpty
                                        value={maxSalePrice}
                                        onTextChange={val => {
                                            setMaxSalePrice(val);
                                            setFormError('');
                                        }}
                                        placeholder="بدون حد"
                                        className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                    />
                                </div>
                            </div>

                            {unitDrafts.length === 0 ? (
                                <div className="rounded-lg border border-dashed border-gray-700 bg-gray-950/30 px-3 py-3 text-[11px] text-gray-400">
                                    لا توجد وحدات فرعية بعد. أضف وحدة مثل «كرتونة» وحدد معاملها (١٢) لتسعيرها وبيعها
                                    كوحدة مستقلة مع خصم الكمية الصحيحة من المخزون.
                                </div>
                            ) : (
                                <div className="space-y-2.5">
                                    {unitDrafts.map(row => {
                                        const factorNum = parseRequiredPositive(row.factor);
                                        const saleNum = parseOptionalNonNegative(row.salePrice);
                                        const baseEquivalentSale =
                                            factorNum && saleNum !== undefined && factorNum > 0
                                                ? saleNum / factorNum
                                                : undefined;
                                        return (
                                            <div
                                                key={row.key}
                                                className="rounded-lg border border-gray-700/80 bg-gray-950/40 p-2.5 space-y-2"
                                            >
                                                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                                                    <div className="sm:col-span-3">
                                                        <label className="block text-[10px] text-gray-400 mb-0.5">
                                                            اسم الوحدة
                                                        </label>
                                                        <input
                                                            type="text"
                                                            list="item-unit-name-suggestions"
                                                            value={row.name}
                                                            onChange={e =>
                                                                updateUnitRow(row.key, 'name', e.target.value)
                                                            }
                                                            placeholder="كرتونة"
                                                            className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                        />
                                                    </div>
                                                    <div className="sm:col-span-2">
                                                        <label className="block text-[10px] text-gray-400 mb-0.5">
                                                            المعامل = كم {normalizeBaseUnitName(baseUnitName)}؟
                                                        </label>
                                                        <ArabicNumberInput
                                                            min={0.000001}
                                                            step={1}
                                                            value={row.factor}
                                                            onTextChange={val =>
                                                                updateUnitRow(row.key, 'factor', val)
                                                            }
                                                            placeholder="12"
                                                            className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                        />
                                                    </div>
                                                    <div className="sm:col-span-2">
                                                        <label className="block text-[10px] text-gray-400 mb-0.5">
                                                            سعر البيع ({currencySymbol})
                                                        </label>
                                                        <ArabicNumberInput
                                                            min={0}
                                                            step={0.01}
                                                            allowEmpty
                                                            value={row.salePrice}
                                                            onTextChange={val =>
                                                                updateUnitRow(row.key, 'salePrice', val)
                                                            }
                                                            placeholder="تلقائي"
                                                            className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                        />
                                                    </div>
                                                    {canViewCosts && (
                                                        <div className="sm:col-span-2">
                                                            <label className="block text-[10px] text-gray-400 mb-0.5">
                                                                سعر الشراء ({currencySymbol})
                                                            </label>
                                                            <ArabicNumberInput
                                                                min={0}
                                                                step={0.01}
                                                                allowEmpty
                                                                value={row.purchasePrice}
                                                                onTextChange={val =>
                                                                    updateUnitRow(row.key, 'purchasePrice', val)
                                                                }
                                                                placeholder="تلقائي"
                                                                className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                            />
                                                        </div>
                                                    )}
                                                    <div className="sm:col-span-2">
                                                        <label className="block text-[10px] text-gray-400 mb-0.5">
                                                            حد أدنى للبيع
                                                        </label>
                                                        <ArabicNumberInput
                                                            min={0}
                                                            step={0.01}
                                                            allowEmpty
                                                            value={row.minSalePrice}
                                                            onTextChange={val =>
                                                                updateUnitRow(row.key, 'minSalePrice', val)
                                                            }
                                                            placeholder="بدون"
                                                            className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                        />
                                                    </div>
                                                    <div className={canViewCosts ? 'sm:col-span-1' : 'sm:col-span-3'}>
                                                        <label className="block text-[10px] text-gray-400 mb-0.5">
                                                            حد أقصى
                                                        </label>
                                                        <ArabicNumberInput
                                                            min={0}
                                                            step={0.01}
                                                            allowEmpty
                                                            value={row.maxSalePrice}
                                                            onTextChange={val =>
                                                                updateUnitRow(row.key, 'maxSalePrice', val)
                                                            }
                                                            placeholder="بدون"
                                                            className="w-full bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                        />
                                                    </div>
                                                </div>

                                                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                                                    <div className="flex flex-wrap items-center gap-3 text-gray-400">
                                                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                                            <input
                                                                type="checkbox"
                                                                checked={row.isDefaultSale}
                                                                onChange={() =>
                                                                    setDefaultUnit(row.key, 'isDefaultSale')
                                                                }
                                                                className="accent-indigo-500"
                                                            />
                                                            افتراضية للبيع
                                                        </label>
                                                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                                            <input
                                                                type="checkbox"
                                                                checked={row.isDefaultPurchase}
                                                                onChange={() =>
                                                                    setDefaultUnit(row.key, 'isDefaultPurchase')
                                                                }
                                                                className="accent-indigo-500"
                                                            />
                                                            افتراضية للشراء
                                                        </label>
                                                        {factorNum !== null && (
                                                            <span className="text-indigo-300 font-medium">
                                                                1 {row.name.trim() || 'وحدة'} = {formatNum(factorNum)}{' '}
                                                                {normalizeBaseUnitName(baseUnitName)}
                                                            </span>
                                                        )}
                                                        {baseEquivalentSale !== undefined && (
                                                            <span className="text-gray-500 font-mono tabular-nums">
                                                                مكافئ الأساس: {formatNum(baseEquivalentSale, 2)}{' '}
                                                                {currencySymbol}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => removeUnitRow(row.key)}
                                                        className="p-1.5 rounded-md text-gray-400 hover:text-red-400 hover:bg-gray-800 transition-colors"
                                                        title="حذف الوحدة"
                                                    >
                                                        <TrashIcon className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] text-gray-500">وحدات شائعة:</span>
                                {UNIT_NAME_PRESETS.map(preset => (
                                    <button
                                        key={preset}
                                        type="button"
                                        onClick={() => addUnitRow(preset)}
                                        className="px-2 py-0.5 text-[11px] text-gray-300 hover:text-white bg-gray-800 hover:bg-gray-700 rounded border border-gray-700/80 transition-colors whitespace-nowrap shrink-0"
                                    >
                                        + {preset}
                                    </button>
                                ))}
                            </div>
                            <datalist id="item-unit-name-suggestions">
                                {UNIT_NAME_PRESETS.map(name => (
                                    <option key={name} value={name} />
                                ))}
                            </datalist>
                        </div>

                        {/* مستويات التسعير المعدة مسبقاً للصنف */}
                        <div className="rounded-xl bg-gray-900/50 border border-gray-700/80 p-3.5 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <p className="text-xs font-semibold text-gray-200">قوائم التسعير المعدة للصنف</p>
                                    <p className="text-[11px] text-gray-500 mt-0.5">
                                        تُطبّق تلقائياً في فواتير العملاء المرتبطين بالمستوى؛ وبدون مستوى يُستخدم سعر البيع الافتراضي.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => addPriceLevel()}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-gray-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PlusIcon className="w-3.5 h-3.5" />
                                    إضافة مستوى
                                </button>
                            </div>

                            {priceLevels.length === 0 ? (
                                <p className="text-[11px] text-gray-500">
                                    لا توجد مستويات إضافية؛ سيُستخدم سعر البيع الافتراضي للصنف.
                                </p>
                            ) : (
                                <div className="space-y-2">
                                    {priceLevels.map(row => (
                                        <div key={row.key} className="flex items-center gap-2">
                                            <input
                                                type="text"
                                                value={row.name}
                                                onChange={e => updatePriceLevel(row.key, 'name', e.target.value)}
                                                placeholder="اسم المستوى (مثال: جملة)"
                                                className="flex-1 min-w-0 bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                            />
                                            <ArabicNumberInput
                                                min={0}
                                                step={0.01}
                                                value={row.price}
                                                onTextChange={val => updatePriceLevel(row.key, 'price', val)}
                                                aria-label={`سعر المستوى ${row.name || 'الجديد'}`}
                                                className="w-32 bg-gray-800 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                            />
                                            <span className="text-xs text-gray-400 whitespace-nowrap">{currencySymbol}</span>
                                            <button
                                                type="button"
                                                onClick={() => removePriceLevel(row.key)}
                                                className="p-1.5 rounded-md text-gray-400 hover:text-red-400 hover:bg-gray-800 transition-colors"
                                                title="حذف المستوى"
                                            >
                                                <TrashIcon className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] text-gray-500">إضافة سريعة:</span>
                                {PRICE_LEVEL_PRESETS.map(preset => (
                                    <button
                                        key={preset}
                                        type="button"
                                        onClick={() => addPriceLevel(preset)}
                                        className="px-2 py-0.5 text-[11px] text-gray-300 hover:text-white bg-gray-800 hover:bg-gray-700 rounded border border-gray-700/80 transition-colors whitespace-nowrap shrink-0"
                                    >
                                        + {preset}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Live Pricing & Valuation Summary Strip */}
                        {canViewCosts && (
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-4 py-3 rounded-xl bg-gray-900/60 border border-gray-700/80 text-xs">
                                <div>
                                    <span className="text-gray-400 block">ربح الوحدة</span>
                                    <span
                                        className={`font-mono tabular-nums font-bold text-sm mt-0.5 block ${
                                            modalProfit >= 0 ? 'text-emerald-400' : 'text-red-400'
                                        }`}
                                    >
                                        {formatNum(modalProfit, 2)} {currencySymbol}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">نسبة الربح / الهامش</span>
                                    <span className="font-mono tabular-nums font-semibold text-indigo-300 text-sm mt-0.5 block">
                                        +{formatArabicPercent(modalMarkupPct, 1)}{' '}
                                        <span className="text-[11px] font-normal text-gray-400">
                                            (هامش {formatArabicPercent(modalMarginOnSalePct, 1)})
                                        </span>
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">تكلفة الرصيد الافتتاحي</span>
                                    <span className="font-mono tabular-nums font-semibold text-white text-sm mt-0.5 block">
                                        {formatNum(modalTotalCostValue, 2)} {currencySymbol}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">القيمة البيعية المتوقعة</span>
                                    <span className="font-mono tabular-nums font-semibold text-emerald-300 text-sm mt-0.5 block">
                                        {formatNum(modalTotalSaleValue, 2)} {currencySymbol}
                                    </span>
                                </div>
                            </div>
                        )}

                        {canViewCosts && modalSaleNum < modalPurchaseNum && (
                            <div className="text-xs text-amber-400 font-medium">
                                تنبيه تسعير: سعر البيع أقل من سعر الشراء، مما يحقق خسارة قدرها {formatNum(Math.abs(modalProfit), 2)} {currencySymbol} لكل وحدة.
                            </div>
                        )}
                    </div>

                    {/* Section 3: Warehouse Opening Stock Distribution Table */}
                    <div className="pt-4 border-t border-gray-700/80 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                                <h4 className="text-xs font-semibold text-gray-200">
                                    {editingItem ? 'تعديل الأرصدة بالمستودعات' : 'توزيع الرصيد الافتتاحي على المستودعات'}
                                </h4>
                                <p className="text-[11px] text-gray-400 mt-0.5">
                                    الإجمالي الموزع:{' '}
                                    <strong className="font-mono tabular-nums text-indigo-300">
                                        {formatNum(modalTotalStock)} وحدة
                                    </strong>{' '}
                                    <span aria-hidden="true">·</span>{' '}
                                    {modalTotalStock === 0 ? (
                                        <span className="text-gray-400">رصيد صفري (سيتم التزويد عبر أذونات الإضافة أو الفواتير)</span>
                                    ) : modalTotalStock <= modalReorderNum ? (
                                        <span className="text-amber-400">
                                            أقل من أو يساوي حد إعادة الطلب ({formatNum(modalReorderNum)})
                                        </span>
                                    ) : (
                                        <span className="text-emerald-400">مستوى مخزون افتتاحي آمن</span>
                                    )}
                                </p>
                            </div>

                            {warehouses.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <ArabicNumberInput
                                        min={0}
                                        step={1}
                                        allowDecimal={false}
                                        allowEmpty={true}
                                        value={bulkStockValue}
                                        onTextChange={val => setBulkStockValue(val)}
                                        placeholder="كمية موحدة..."
                                        className="w-24 bg-gray-800 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                    />
                                    <button
                                        type="button"
                                        onClick={handleApplyBulkStock}
                                        className="px-2.5 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs text-indigo-300 font-medium whitespace-nowrap transition-colors"
                                    >
                                        تطبيق على النشطة
                                    </button>
                                    {modalTotalStock > 0 && (
                                        <button
                                            type="button"
                                            onClick={handleClearAllStock}
                                            className="px-2.5 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs text-gray-300 font-medium whitespace-nowrap transition-colors"
                                        >
                                            تصفير الكل
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>

                        {warehouses.length === 0 ? (
                            <p className="text-xs text-gray-400 p-3 rounded-lg bg-gray-900/40 border border-gray-700">
                                لا توجد مستودعات معرفة حالياً. قم بإضافة مستودع أولاً لتوزيع الرصيد.
                            </p>
                        ) : (
                            <div className="overflow-x-auto rounded-xl border border-gray-700/80 bg-gray-900/50 max-h-56 overflow-y-auto">
                                <table className="w-full text-right text-xs">
                                    <thead className="sticky top-0 bg-gray-900 border-b border-gray-700 text-gray-400">
                                        <tr>
                                            <th className="py-2.5 px-3 font-medium">المستودع</th>
                                            <th className="py-2.5 px-3 font-medium">الموقع / النوع</th>
                                            <th className="py-2.5 px-3 font-medium text-center w-40">الكمية الافتتاحية</th>
                                            {canViewCosts && <th className="py-2.5 px-3 font-medium text-left">القيمة بالتكلفة</th>}
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {warehouses.map(wh => {
                                            const qtyNum = Math.max(0, Math.floor(Number(stockInputs[wh.id]) || 0));
                                            const whCostVal = qtyNum * modalPurchaseNum;
                                            const isInactive = wh.isActive === false;

                                            return (
                                                <tr key={wh.id} className="hover:bg-gray-800/40">
                                                    <td className="py-2.5 px-3">
                                                        <span className="font-semibold text-white">
                                                            {wh.name}
                                                        </span>
                                                        {isInactive && (
                                                            <span className="text-[11px] text-amber-400 mr-1.5">
                                                                (موقوف)
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td className="py-2.5 px-3 text-gray-400">
                                                        {wh.location}
                                                        {wh.type && (
                                                            <>
                                                                {' · '}
                                                                <span>{wh.type}</span>
                                                            </>
                                                        )}
                                                    </td>
                                                    <td className="py-2.5 px-3">
                                                        <div className="flex items-center justify-center gap-1">
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    setStockInputs(prev => ({
                                                                        ...prev,
                                                                        [wh.id]: String(Math.max(0, qtyNum - 1)),
                                                                    }))
                                                                }
                                                                className="w-7 h-7 rounded bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-bold"
                                                                aria-label={`إنقاص كمية ${wh.name}`}
                                                            >
                                                                -
                                                            </button>
                                                            <ArabicNumberInput
                                                                min={0}
                                                                step={1}
                                                                allowDecimal={false}
                                                                value={stockInputs[wh.id] ?? '0'}
                                                                onTextChange={val =>
                                                                    setStockInputs(prev => ({
                                                                        ...prev,
                                                                        [wh.id]: val,
                                                                    }))
                                                                }
                                                                aria-label={`الكمية الافتتاحية في ${wh.name}`}
                                                                className="w-20 bg-gray-800 text-white px-2.5 py-1 rounded border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                            />
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    setStockInputs(prev => ({
                                                                        ...prev,
                                                                        [wh.id]: String(qtyNum + 1),
                                                                    }))
                                                                }
                                                                className="w-7 h-7 rounded bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-bold"
                                                                aria-label={`زيادة كمية ${wh.name}`}
                                                            >
                                                                +
                                                            </button>
                                                        </div>
                                                    </td>
                                                    {canViewCosts && (
                                                        <td className="py-2.5 px-3 text-left font-mono tabular-nums text-gray-300 whitespace-nowrap">
                                                            {formatNum(whCostVal, 2)} {currencySymbol}
                                                        </td>
                                                    )}
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>

                    {/* Footer Actions */}
                    <div className="flex flex-wrap items-center justify-end gap-2.5 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsFormModalOpen(false)}
                            className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                        >
                            إلغاء
                        </button>
                        {!editingItem && (
                            <button
                                type="button"
                                disabled={!isModalSubmittable}
                                onClick={() => saveItem(true)}
                                className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-indigo-600 disabled:opacity-45 disabled:pointer-events-none text-white text-sm font-semibold border border-gray-600 transition-colors"
                            >
                                حفظ وإضافة صنف آخر
                            </button>
                        )}
                        <button
                            type="submit"
                            disabled={!isModalSubmittable}
                            className="px-6 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 disabled:pointer-events-none text-white text-sm font-semibold transition-colors"
                        >
                            {editingItem ? 'حفظ التعديلات' : 'حفظ الصنف'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Modal 2: Item Details & Warehouse Stock Breakdown */}
            <Modal
                isOpen={!!viewingItem}
                onClose={() => setViewingItem(null)}
                title={viewingItem ? viewingItem.name : ''}
                subtitle={viewingItem ? `SKU: ${toArabicDigits(viewingItem.sku)} · ${viewingItem.category}` : undefined}
                size="lg"
            >
                {viewingItem && (() => {
                    const totalQty = getItemTotalStock(viewingItem, warehouses, 'all');
                    const unitMargin = viewingItem.salePrice - viewingItem.purchasePrice;
                    const totalCost = totalQty * viewingItem.purchasePrice;
                    const totalPotentialSale = totalQty * viewingItem.salePrice;

                    return (
                        <div className="space-y-6">
                            {viewingItem.description && (
                                <p className="text-sm text-gray-300 leading-relaxed">{viewingItem.description}</p>
                            )}

                            <div className="rounded-xl bg-gray-900/50 border border-gray-700/70 p-4 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="text-sm font-semibold text-white">الوحدات والتحويل</h4>
                                    <span className="text-[11px] text-gray-400">
                                        الوحدة الأساسية:{' '}
                                        <strong className="text-indigo-300">
                                            {normalizeBaseUnitName(viewingItem.baseUnitName)}
                                        </strong>
                                    </span>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <span className="px-2.5 py-1 rounded-lg bg-indigo-950/50 border border-indigo-500/30 text-[11px] text-indigo-200">
                                        1 {normalizeBaseUnitName(viewingItem.baseUnitName)} (أساسية)
                                    </span>
                                    {(viewingItem.units || []).map(unit => (
                                        <span
                                            key={unit.id || unit.name}
                                            className="px-2.5 py-1 rounded-lg bg-gray-800/80 border border-gray-700 text-[11px] text-gray-200"
                                        >
                                            1 {unit.name} = {formatNum(normalizeUnitFactor(unit.factor))}{' '}
                                            {normalizeBaseUnitName(viewingItem.baseUnitName)}
                                            {unit.salePrice !== undefined && (
                                                <span className="text-emerald-300 font-mono tabular-nums mr-1.5">
                                                    · {formatNum(unit.salePrice, 2)} {currencySymbol}
                                                </span>
                                            )}
                                            {unit.isDefaultSale && (
                                                <span className="text-[10px] text-indigo-300 mr-1.5">· افتراضية للبيع</span>
                                            )}
                                            {unit.isDefaultPurchase && (
                                                <span className="text-[10px] text-amber-300 mr-1.5">· افتراضية للشراء</span>
                                            )}
                                        </span>
                                    ))}
                                    {(viewingItem.units || []).length === 0 && (
                                        <span className="text-[11px] text-gray-500">
                                            لا توجد وحدات فرعية؛ البيع والشراء بالوحدة الأساسية فقط.
                                        </span>
                                    )}
                                </div>
                                {(viewingItem.minSalePrice !== undefined || viewingItem.maxSalePrice !== undefined) && (
                                    <p className="text-[11px] text-amber-300">
                                        حدود سعر بيع الوحدة الأساسية:{' '}
                                        {viewingItem.minSalePrice !== undefined
                                            ? `من ${formatNum(viewingItem.minSalePrice, 2)}`
                                            : 'بدون حد أدنى'}{' '}
                                        إلى{' '}
                                        {viewingItem.maxSalePrice !== undefined
                                            ? `${formatNum(viewingItem.maxSalePrice, 2)}`
                                            : 'بدون حد أقصى'}{' '}
                                        {currencySymbol}
                                    </p>
                                )}
                            </div>

                            {/* Pricing & Valuation Strip */}
                            <div className={`grid grid-cols-2 ${canViewCosts ? 'sm:grid-cols-4' : 'sm:grid-cols-2'} gap-3 bg-gray-900/50 p-4 rounded-xl border border-gray-700/70`}>
                                {canViewCosts && (
                                    <div>
                                        <span className="block text-xs text-gray-400">سعر الشراء</span>
                                        <span className="font-mono tabular-nums font-bold text-white text-sm mt-1 block">
                                            {formatNum(viewingItem.purchasePrice, 2)} {currencySymbol}
                                        </span>
                                    </div>
                                )}
                                <div>
                                    <span className="block text-xs text-gray-400">سعر البيع</span>
                                    <span className="font-mono tabular-nums font-bold text-emerald-400 text-sm mt-1 block">
                                        {formatNum(viewingItem.salePrice, 2)} {currencySymbol}
                                    </span>
                                </div>
                                {canViewCosts && (
                                    <div>
                                        <span className="block text-xs text-gray-400">هامش الربح / وحدة</span>
                                        <span className="font-mono tabular-nums font-bold text-indigo-300 text-sm mt-1 block">
                                            {formatNum(unitMargin, 2)} {currencySymbol}
                                        </span>
                                    </div>
                                )}
                                <div>
                                    <span className="block text-xs text-gray-400">
                                        {canViewCosts ? 'إجمالي قيمة التكلفة' : 'القيمة البيعية التقديرية'}
                                    </span>
                                    <span className="font-mono tabular-nums font-bold text-white text-sm mt-1 block">
                                        {formatNum(canViewCosts ? totalCost : totalPotentialSale, 2)} {currencySymbol}
                                    </span>
                                    {canViewCosts && (
                                        <span className="text-[11px] font-mono tabular-nums text-gray-500">
                                            بيع متوقع: {formatNum(totalPotentialSale, 2)}
                                        </span>
                                    )}
                                </div>
                            </div>

                            {viewingItem.priceLevels && viewingItem.priceLevels.length > 0 && (
                                <div>
                                    <h4 className="text-sm font-semibold text-white mb-2">قوائم التسعير المعدة</h4>
                                    <div className="flex flex-wrap gap-2">
                                        {viewingItem.priceLevels.map(level => (
                                            <span
                                                key={`${level.name}-${level.price}`}
                                                className="px-3 py-1.5 rounded-lg bg-gray-900/60 border border-gray-700 text-xs text-gray-300"
                                            >
                                                {level.name}:{' '}
                                                <span className="font-mono tabular-nums font-semibold text-indigo-300">
                                                    {formatNum(level.price, 2)} {currencySymbol}
                                                </span>
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Warehouse Breakdown Table */}
                            <div>
                                <div className="flex items-center justify-between mb-2">
                                    <h4 className="text-sm font-semibold text-white">الأرصدة حسب المستودع</h4>
                                    <span className="text-xs font-mono tabular-nums text-gray-400">
                                        الإجمالي: {formatNum(totalQty)} وحدة · حد الطلب: {formatNum(viewingItem.reorderPoint)}
                                    </span>
                                </div>
                                <div className="overflow-x-auto rounded-lg border border-gray-700/70">
                                    <table className="w-full text-right text-sm">
                                        <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                            <tr>
                                                <th className="py-2.5 px-4 font-medium">المستودع</th>
                                                <th className="py-2.5 px-4 font-medium">الموقع</th>
                                                <th className="py-2.5 px-4 font-medium text-center">الكمية</th>
                                                {canViewCosts && <th className="py-2.5 px-4 font-medium text-left">القيمة بالتكلفة</th>}
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-700/60">
                                            {warehouses.map(wh => {
                                                const qty = Math.max(0, Number(viewingItem.stock[wh.id] ?? 0));
                                                return (
                                                    <tr key={wh.id} className="bg-gray-800/40">
                                                        <td className="py-2.5 px-4 font-medium text-white">{wh.name}</td>
                                                        <td className="py-2.5 px-4 text-xs text-gray-400">{wh.location}</td>
                                                        <td className="py-2.5 px-4 text-center font-mono tabular-nums font-semibold text-indigo-300">
                                                            {formatNum(qty)}
                                                        </td>
                                                        {canViewCosts && (
                                                            <td className="py-2.5 px-4 text-left font-mono tabular-nums text-gray-300">
                                                                {formatNum(qty * viewingItem.purchasePrice, 2)} {currencySymbol}
                                                            </td>
                                                        )}
                                                    </tr>
                                                );
                                            })}
                                            {Object.entries(viewingItem.stock || {})
                                                .filter(([whId]) => !warehouses.some((w) => w.id === whId))
                                                .map(([whId, rawQty]) => {
                                                    const qty = Math.max(0, Number(rawQty ?? 0));
                                                    return (
                                                        <tr key={`orphan_${whId}`} className="bg-amber-950/20">
                                                            <td className="py-2.5 px-4 font-medium text-amber-300">مستودع غير مرتبط ({whId})</td>
                                                            <td className="py-2.5 px-4 text-xs text-amber-400/80">رصيد قديم خارج قائمة المستودعات الحالية</td>
                                                            <td className="py-2.5 px-4 text-center font-mono tabular-nums font-semibold text-amber-300">
                                                                {formatNum(qty)}
                                                            </td>
                                                            {canViewCosts && (
                                                                <td className="py-2.5 px-4 text-left font-mono tabular-nums text-amber-200/90">
                                                                    {formatNum(qty * viewingItem.purchasePrice, 2)} {currencySymbol}
                                                                </td>
                                                            )}
                                                        </tr>
                                                    );
                                                })}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            {/* Recent Transactions for this item */}
                            <div>
                                <h4 className="text-sm font-semibold text-white mb-2">أحدث الحركات المخزنية للصنف</h4>
                                {viewingItemTransactions.length === 0 ? (
                                    <p className="text-xs text-gray-400 p-3 rounded-lg bg-gray-900/40 border border-gray-700/60">
                                        لا توجد حركات إضافة أو صرف مسجلة لهذا الصنف حتى الآن.
                                    </p>
                                ) : (
                                    <div className="overflow-x-auto rounded-lg border border-gray-700/70">
                                        <table className="w-full text-right text-xs">
                                            <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400">
                                                <tr>
                                                    <th className="py-2 px-3 font-medium">التاريخ</th>
                                                    <th className="py-2 px-3 font-medium">النوع</th>
                                                    <th className="py-2 px-3 font-medium">المستودع</th>
                                                    <th className="py-2 px-3 font-medium text-center">الكمية</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-700/60">
                                                {viewingItemTransactions.map(tx => (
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
                                                        <td className="py-2 px-3 text-gray-300">
                                                            {warehouseNameMap.get(tx.warehouseId) || tx.warehouseId}
                                                        </td>
                                                        <td className="py-2 px-3 text-center font-mono tabular-nums text-white font-semibold">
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
                                    onClick={() => setViewingItem(null)}
                                    className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                >
                                    إغلاق
                                </button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        const target = viewingItem;
                                        setViewingItem(null);
                                        handleOpenEdit(target);
                                    }}
                                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                                >
                                    <PencilIcon className="w-4 h-4" />
                                    تعديل الصنف والأرصدة
                                </button>
                            </div>
                        </div>
                    );
                })()}
            </Modal>

            {/* Modal 3: Safe Delete Confirmation */}
            <ConfirmModal
                isOpen={!!deletingItem}
                onClose={() => setDeletingItem(null)}
                onConfirm={handleConfirmDelete}
                title="تأكيد حذف الصنف"
                message={
                    deletingItem
                        ? `هل أنت متأكد من حذف الصنف "${deletingItem.name}" (${toArabicDigits(deletingItem.sku)}) نهائياً؟`
                        : ''
                }
                details={
                    deletingItem
                        ? `الرصيد الحالي للصنف عبر جميع المستودعات: ${formatNum(getItemTotalStock(deletingItem, warehouses, 'all'))} وحدة. لن يتم الحذف إلا إذا كان الرصيد صفراً ولا توجد حركات/فواتير مرتبطة.`
                        : undefined
                }
                confirmLabel="حذف الصنف"
                variant="danger"
            />
        </div>
    );
};

export default Items;
