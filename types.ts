// --- Core Inventory Types ---
/** مستوى سعر مُعد مسبقاً للصنف، يُطبّق على العملاء المرتبطين بهذا المستوى. */
export interface ItemPriceLevel {
    name: string;
    price: number;
}

/** وحدة قياس للصنف (أساسية أو فرعية) مع معامل تحويل إلى الوحدة الأساسية. */
export interface ItemUnit {
    id: string;
    name: string;
    /** معامل التحويل إلى الوحدة الأساسية (مثال: كرتونة = 12 قطعة => factor=12). */
    factor: number;
    salePrice?: number;
    purchasePrice?: number;
    minSalePrice?: number;
    maxSalePrice?: number;
    isDefaultSale?: boolean;
    isDefaultPurchase?: boolean;
}

export interface Item {
    id: string;
    name: string;
    description: string;
    sku: string;
    category: string;
    stock: { [warehouseId: string]: number }; // Key is warehouse ID, value is quantity (base unit)
    reorderPoint: number;
    purchasePrice: number;
    salePrice: number;
    /** اسم الوحدة الأساسية (مثل: قطعة). */
    baseUnitName?: string;
    /** حد أدنى لسعر بيع الوحدة الأساسية (اختياري). */
    minSalePrice?: number;
    /** حد أقصى لسعر بيع الوحدة الأساسية (اختياري). */
    maxSalePrice?: number;
    /** وحدات قياس إضافية/بديلة بمعامل تحويل. */
    units?: ItemUnit[];
    priceLevels?: ItemPriceLevel[];
}

export type WarehouseType = 'رئيسي' | 'فرعي' | 'مبرد' | 'مؤقت';

export interface Warehouse {
    id: string;
    code?: string;
    name: string;
    location: string;
    manager?: string;
    phone?: string;
    type?: WarehouseType;
    isActive?: boolean;
    notes?: string;
}

export interface Transaction {
    id: string;
    date: string; // ISO date string
    type: 'إذن إضافة' | 'إذن صرف'; // 'Receipt' | 'Dispatch'
    itemId: string;
    quantity: number;
    warehouseId: string;
    reference?: string;
    notes?: string;
    performedBy?: string;
}

// --- User and Permissions Types ---
export type Permission = 
  | 'view_dashboard'
  | 'manage_items'
  | 'view_item_costs'
  | 'manage_warehouses'
  | 'manage_transactions'
  | 'perform_stocktaking'
  | 'manage_purchases'
  | 'manage_sales'
  | 'manage_accounts'
  | 'manage_vouchers'
  | 'view_reports'
  | 'manage_users'
  | 'manage_barcode'
  | 'manage_backup'
  | 'export_backup'
  | 'restore_backup'
  | 'export_security_data'
  | 'manage_settings';

export interface Role {
    id: string;
    name: string;
    description?: string;
    isSystem?: boolean;
    permissions: Permission[];
}

export interface User {
    id: string;
    name: string;
    username?: string;
    email?: string;
    phone?: string;
    roleId: string;
    isActive?: boolean;
    passwordHash?: string;
    allowedWarehouseIds?: string[];
    extraPermissions?: Permission[];
    revokedPermissions?: Permission[];
    notes?: string;
    createdAt?: string;
    lastLoginAt?: string;
    /** عدد محاولات الدخول الفاشلة المتتالية (يُعاد إلى 0 عند النجاح) */
    failedLoginAttempts?: number;
    /** وقت انتهاء قفل الحساب بالمللي ثانية (ISO timestamp)، null إذا لم يكن مقفلاً */
    lockedUntil?: string | null;
}


// --- Sales and Purchases Types ---
export interface Supplier {
    id: string;
    name: string;
    contact: string;
    phone?: string;
    email?: string;
    address?: string;
    taxNumber?: string;
    category?: string;
    paymentTermsDays?: number;
    creditLimit?: number;
    isActive?: boolean;
    notes?: string;
}

export interface Customer {
    id: string;
    name: string;
    contact: string;
    phone?: string;
    email?: string;
    address?: string;
    taxNumber?: string;
    category?: string;
    paymentTermsDays?: number;
    creditLimit?: number;
    /** اسم مستوى التسعير المُعد على الأصناف؛ يُستخدم تلقائياً في فواتير المبيعات. */
    pricingLevelName?: string;
    isActive?: boolean;
    notes?: string;
}

export interface InvoiceItem {
    itemId: string;
    /** الكمية بالوحدة المختارة في الفاتورة (الوحدة الأساسية إذا لم تُحدد وحدة). */
    quantity: number;
    /** سعر الوحدة المختارة في الفاتورة. */
    unitPrice: number;
    /** الوحدة المستخدمة في الفاتورة (اسم/معرّف). إن غابت فهي الوحدة الأساسية. */
    unitId?: string;
    unitName?: string;
    /** معامل تحويل الوحدة المختارة إلى الوحدة الأساسية (1 للوحدة الأساسية). */
    unitFactor?: number;
    /** سعر الوحدة الأساسية المكافئ (unitPrice / unitFactor) للتدقيق والتكلفة. */
    baseUnitPrice?: number;
    /** الكمية بالوحدة الأساسية (quantity * unitFactor) للحركة المخزنية والتقارير. */
    baseQuantity?: number;
    discountPercent?: number;
    discountAmount?: number;
    /** علم داخلي: عدّل المستخدم السعر يدوياً فلا يُستبدل عند تغيير العميل أو المستوى. */
    priceManuallyEdited?: boolean;
}

export interface InvoiceExpense {
    id: string;
    label: string;
    amount: number;
}

export type InvoiceStatus = 'مدفوعة' | 'آجلة' | 'جزئية';
export type PaymentMethod = 'نقدي' | 'تحويل بنكي' | 'بطاقة' | 'آجل';

export interface PurchaseInvoice {
    id: string;
    date: string;
    supplierId: string;
    warehouseId?: string;
    items: InvoiceItem[];
    subtotal?: number;
    discount?: number;
    discountType?: 'amount' | 'percent';
    discountValue?: number;
    taxRate?: number;
    taxAmount?: number;
    extraExpenses?: InvoiceExpense[];
    expensesTotal?: number;
    total: number;
    paidAmount?: number;
    status?: InvoiceStatus;
    paymentMethod?: PaymentMethod;
    notes?: string;
}

export interface SalesInvoice {
    id: string;
    date: string;
    customerId: string;
    warehouseId?: string;
    /** مستوى التسعير الذي طُبّق على البنود وقت إنشاء الفاتورة. */
    pricingLevelName?: string;
    items: InvoiceItem[];
    subtotal?: number;
    discount?: number;
    discountType?: 'amount' | 'percent';
    discountValue?: number;
    taxRate?: number;
    taxAmount?: number;
    extraExpenses?: InvoiceExpense[];
    expensesTotal?: number;
    total: number;
    paidAmount?: number;
    status?: InvoiceStatus;
    paymentMethod?: PaymentMethod;
    notes?: string;
}

// --- Accounts Types ---
export type AccountType = 'أصل' | 'خصم' | 'حقوق ملكية' | 'إيراد' | 'مصروف';
export type AccountNormalBalance = 'مدين' | 'دائن';

export interface Account {
    id: string;
    code?: string;
    name: string;
    type: AccountType;
    normalBalance?: AccountNormalBalance;
    openingBalance?: number;
    description?: string;
}

export interface JournalEntryLine {
    accountId: string;
    debit: number;
    credit: number;
    description?: string;
}

export interface JournalEntry {
    id: string;
    date: string;
    reference?: string;
    description: string;
    lines: JournalEntryLine[];
    source?: 'manual' | 'opening' | 'sales' | 'purchase' | 'voucher';
}

// --- Vouchers & Checks Types ---
export type VoucherType =
    | 'دفعة عميل'
    | 'دفعة مورد'
    | 'قبض نقدي'
    | 'صرف نقدي'
    | 'قبض شيك'
    | 'صرف شيك'
    | 'سند تحويل'
    | 'تحويل نقدي'
    | 'سند مصروفات';

export type CheckStatus =
    | 'تحت التحصيل'
    | 'قيد السداد'
    | 'محصّل جزئياً'
    | 'مسدد جزئياً'
    | 'محصّل بالكامل'
    | 'مسدد بالكامل'
    | 'مرتد';

export interface CheckInstallment {
    id: string;
    date: string;
    amount: number;
    method: 'نقدي' | 'تحويل بنكي' | 'شيك بديل';
    accountId?: string;
    reference?: string;
    notes?: string;
    journalEntryId?: string;
}

export interface Voucher {
    id: string;
    voucherNumber: string;
    date: string;
    type: VoucherType;
    amount: number;
    paymentMethod: 'نقدي' | 'شيك' | 'تحويل بنكي';
    partyType?: 'عميل' | 'مورد' | 'مصروف' | 'خزينة' | 'أخرى';
    customerId?: string;
    supplierId?: string;
    partyName?: string;
    linkedInvoiceId?: string;
    fromAccountId?: string;
    toAccountId?: string;
    expenseCategory?: string;
    checkNumber?: string;
    bankName?: string;
    dueDate?: string;
    checkImageUrl?: string;
    checkImageName?: string;
    checkStatus?: CheckStatus;
    settledAmount?: number;
    checkInstallments?: CheckInstallment[];
    journalEntryId?: string;
    performedBy?: string;
    notes?: string;
}

// --- Print & Template Types ---
export type PrintPaperSize = 'A4' | 'A5' | 'Letter' | '80mm';
export type PrintOrientation = 'portrait' | 'landscape';
export type PrintMarginsPreset = 'narrow' | 'normal' | 'wide';
export type PrintDomain =
    | 'invoice'
    | 'voucher'
    | 'statement'
    | 'report'
    | 'stocktaking'
    | 'stock_tx'
    | 'barcode';

export type PrintTemplateId =
    | 'inv_classic_a4'
    | 'inv_detailed_a4'
    | 'inv_compact_a5'
    | 'inv_thermal_80'
    | 'vch_official_a4'
    | 'vch_dual_a4'
    | 'vch_thermal_80'
    | 'tbl_standard_a4'
    | 'tbl_wide_landscape'
    | 'tbl_compact_summary'
    | 'brc_single_sticker'
    | 'brc_grid_a4';

export interface PrinterProfile {
    id: string;
    name: string;
    kind: 'windows_default' | 'pdf_virtual' | 'office_laser' | 'thermal_pos' | 'barcode_label';
    description: string;
    defaultPaperSize: PrintPaperSize;
    defaultOrientation: PrintOrientation;
    defaultMargins: PrintMarginsPreset;
    isDefault?: boolean;
}

export interface PrintSettingsConfig {
    defaultPrinterProfileId: string;
    defaultPaperSize: PrintPaperSize;
    defaultOrientation: PrintOrientation;
    defaultMargins: PrintMarginsPreset;
    defaultCopies: number;
    showPreviewBeforePrint: boolean;
    defaultTemplates: Record<PrintDomain, PrintTemplateId>;
    showCompanyBanner: boolean;
    showReprintBadge: boolean;
}

// --- Settings Types ---
export type CurrencyCode = 'EGP' | 'SAR' | 'AED' | 'USD' | 'EUR';

export type EmailAlertTriggerLevel = 'reorder' | 'out_only';

export interface AppSettings {
    companyName: string;
    companyPhone: string;
    companyAddress: string;
    taxNumber: string;
    currencyCode: CurrencyCode;
    currencySymbol: string;
    taxRate: number;
    invoicePrefixSales: string;
    invoicePrefixPurchase: string;
    invoiceFooterNote: string;
    lowStockAlertEnabled: boolean;
    defaultWarehouseId: string;
    emailReorderAlertEnabled?: boolean;
    managerEmail?: string;
    managerName?: string;
    emailAlertTriggerLevel?: EmailAlertTriggerLevel;
    emailAlertCooldownHours?: number;
    printSettings?: PrintSettingsConfig;
    aiAnalysisEnabled?: boolean;
    aiModel?: string;
}

// --- Reports Center & Audit Log Types ---
export interface AuditLogEntry {
    id: string;
    timestamp: string;
    userId: string;
    userName: string;
    roleId: string;
    action: string;
    domain: string;
    documentRef?: string;
    status: 'نجاح' | 'مرفوض_صلاحيات' | 'تنبيه';
    details: string;
}

export interface ReportFilterPreset {
    dateFrom: string;
    dateTo: string;
    compareDateFrom: string;
    compareDateTo: string;
    warehouseId: string;
    category: string;
    accountId: string;
    customerId: string;
    supplierId: string;
    itemId: string;
    paymentMethod: string;
    invoiceStatus: string;
    checkStatus: string;
    voucherType: string;
    journalSource: string;
    performedBy: string;
    searchQuery: string;
    minAmount: string;
    maxAmount: string;
    viewMode: 'detailed' | 'summary';
    groupingPeriod: 'daily' | 'monthly' | 'yearly';
}

export interface ReportUserPreferences {
    favorites: string[];
    recent: string[];
    savedFiltersByReport: Record<string, Partial<ReportFilterPreset>>;
}

