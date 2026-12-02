import type { AuditLogEntry, Permission, ReportFilterPreset, ReportUserPreferences, Role, User } from '../types.ts';
import { DEFAULT_SYSTEM_ROLES, loadRoles, userHasPermissions } from './rbac.ts';
import { getStoredJson, removeStoredValue, setStoredValue } from './storageBridge.ts';

export type ReportModuleId =
    | 'accounting'
    | 'sales'
    | 'purchases'
    | 'inventory'
    | 'treasury'
    | 'tax'
    | 'audit';

export type ReportFilterKey =
    | 'dateRange'
    | 'comparePeriod'
    | 'warehouse'
    | 'category'
    | 'account'
    | 'customer'
    | 'supplier'
    | 'item'
    | 'paymentMethod'
    | 'invoiceStatus'
    | 'checkStatus'
    | 'voucherType'
    | 'journalSource'
    | 'performedBy'
    | 'amountRange'
    | 'search'
    | 'viewMode'
    | 'groupingPeriod';

export interface ReportModuleMeta {
    id: ReportModuleId;
    label: string;
    description: string;
}

export interface ReportDefinition {
    id: string;
    module: ReportModuleId;
    title: string;
    description: string;
    dataSource: string;
    requiredPermissions: Permission[];
    supportedFilters: ReportFilterKey[];
    supportsSummary?: boolean;
    supportsComparison?: boolean;
}

export const REPORT_MODULES: ReportModuleMeta[] = [
    {
        id: 'accounting',
        label: 'التقارير المحاسبية والمالية',
        description: 'ميزان المراجعة، الأستاذ العام، اليومية، القوائم المالية وأخطاء الترحيل',
    },
    {
        id: 'sales',
        label: 'المبيعات والعملاء',
        description: 'الفواتير، الاتجاهات الزمنية، أعمار الديون، الحدود الائتمانية والربحية',
    },
    {
        id: 'purchases',
        label: 'المشتريات والموردين',
        description: 'فواتير التوريد، أعمار ديون الموردين، مقارنة الأسعار ومطابقة السداد',
    },
    {
        id: 'inventory',
        label: 'المخازن والأصناف',
        description: 'الأرصدة، كارت الصنف، الجرد، الدوران، النواقص والتحويلات',
    },
    {
        id: 'treasury',
        label: 'الخزائن والبنوك والشيكات',
        description: 'حركة الصناديق والبنوك، السندات، محفظة الشيكات ومصادر الأموال',
    },
    {
        id: 'tax',
        label: 'الضرائب والخصومات والفوترة',
        description: 'ضريبة القيمة المضافة، الخصومات، المطابقة المحاسبية والفوترة المصرية',
    },
    {
        id: 'audit',
        label: 'المستخدمون والرقابة والتدقيق',
        description: 'عمليات المستخدمين، محاولات الصلاحيات، التكرارات وفروق المطابقة',
    },
];

export const ROLE_DEFINITIONS: Record<string, { label: string; permissions: Permission[] }> = DEFAULT_SYSTEM_ROLES.reduce(
    (acc, r) => {
        acc[r.id] = { label: r.name, permissions: [...r.permissions] };
        return acc;
    },
    {} as Record<string, { label: string; permissions: Permission[] }>
);

export function hasPermissions(
    roleId: string,
    required: Permission[],
    user?: User | null,
    roles?: Role[]
): boolean {
    const resolvedRoles = roles && roles.length > 0 ? roles : loadRoles();
    if (user) {
        return userHasPermissions(user, required, resolvedRoles);
    }
    const foundRole = resolvedRoles.find(r => r.id === roleId);
    if (foundRole) {
        const set = new Set(foundRole.permissions);
        return required.every(p => set.has(p));
    }
    const legacy = ROLE_DEFINITIONS[roleId];
    if (!legacy) return false;
    const set = new Set(legacy.permissions);
    return required.every(p => set.has(p));
}

export const REPORT_CATALOG: ReportDefinition[] = [
    // 1. Accounting
    {
        id: 'acc_trial_balance',
        module: 'accounting',
        title: 'ميزان المراجعة بالأرصدة والحركات',
        description: 'عرض الأرصدة الافتتاحية وحركات الفترة والرصيد الختامي المدين والدائن لكل حساب بدليل الحسابات.',
        dataSource: 'دليل الحسابات + دفتر اليومية + القيود الآلية للفواتير',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'account', 'journalSource', 'search', 'viewMode'],
        supportsSummary: true,
    },
    {
        id: 'acc_general_ledger',
        module: 'accounting',
        title: 'دفتر الأستاذ العام وحركة الحسابات',
        description: 'تفصيل الحركات المدينة والدائنة والرصيد المتحرك لكل حساب محاسبي خلال الفترة المحددة.',
        dataSource: 'الحسابات العامة + القيود اليدوية والآلية والسندات',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'account', 'journalSource', 'amountRange', 'search', 'viewMode'],
        supportsSummary: true,
    },
    {
        id: 'acc_journal_book',
        module: 'accounting',
        title: 'دفتر اليومية والقيود المحاسبية',
        description: 'سجل القيود المحاسبية المزدوجة اليدوية والآلية مع حالة التوازن وربط المستند المصدر.',
        dataSource: 'سجل القيود اليومية + الفواتير + السندات',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'account', 'journalSource', 'amountRange', 'search', 'viewMode'],
        supportsSummary: true,
    },
    {
        id: 'acc_income_statement',
        module: 'accounting',
        title: 'قائمة الدخل والأرباح والخسائر',
        description: 'مقارنة الإيرادات (٤xxx) بالتكاليف والمصروفات (٥xxx) واستخراج صافي الربح مع تحليل الانحرافات بين الفترتين.',
        dataSource: 'حسابات الإيرادات والمصروفات بدليل الحسابات',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'comparePeriod', 'journalSource', 'search'],
        supportsComparison: true,
    },
    {
        id: 'acc_balance_sheet',
        module: 'accounting',
        title: 'الميزانية العمومية (المركز المالي)',
        description: 'عرض الأصول والالتزامات وحقوق الملكية وصافي أرباح الفترة والتحقق من توازن المركز المالي.',
        dataSource: 'الأصول (١xxx) والخصوم (٢xxx) وحقوق الملكية (٣xxx) والأرباح المرحلة',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'search'],
    },
    {
        id: 'acc_cash_flow',
        module: 'accounting',
        title: 'قائمة التدفقات النقدية',
        description: 'تصنيف التدفقات النقدية الداخلة والخارجة عبر حسابات الخزائن والبنوك إلى أنشطة تشغيلية واستثمارية وتمويلية.',
        dataSource: 'قيود حسابات النقدية والبنوك (١١٠١، ١١٠٢)',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'account', 'search'],
    },
    {
        id: 'acc_posting_audit',
        module: 'accounting',
        title: 'أخطاء الترحيل والقيود غير المتزنة',
        description: 'رصد القيود غير المتوازنة، أسطر الحسابات المفقودة، السندات غير المرحلة، والفواتير التي بها تعارض سداد.',
        dataSource: 'محرك تدقيق التكامل المحاسبي',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'search'],
    },

    // 2. Sales
    {
        id: 'sal_invoices',
        module: 'sales',
        title: 'فواتير المبيعات التفصيلي والإجمالي',
        description: 'استعراض فواتير المبيعات أو التجميع اليومي/الشهري/السنوي مع الخصومات والضرائب والمدفوع والمتبقي.',
        dataSource: 'سجل فواتير المبيعات + العملاء + المستودعات',
        requiredPermissions: ['view_reports', 'manage_sales'],
        supportedFilters: ['dateRange', 'comparePeriod', 'warehouse', 'customer', 'paymentMethod', 'invoiceStatus', 'amountRange', 'search', 'viewMode', 'groupingPeriod'],
        supportsSummary: true,
        supportsComparison: true,
    },
    {
        id: 'sal_by_dimension',
        module: 'sales',
        title: 'تحليل المبيعات حسب العميل والصنف والوسيلة',
        description: 'توزيع المبيعات حسب الأصناف والتصنيفات والعملاء والمستودعات ووسائل الدفع.',
        dataSource: 'بنود فواتير المبيعات + بطاقة الأصناف + العملاء',
        requiredPermissions: ['view_reports', 'manage_sales'],
        supportedFilters: ['dateRange', 'warehouse', 'category', 'customer', 'item', 'paymentMethod', 'search', 'viewMode'],
        supportsSummary: true,
    },
    {
        id: 'sal_customer_aging',
        module: 'sales',
        title: 'أعمار ديون العملاء وحدود الائتمان',
        description: 'تحليل الفواتير المستحقة والمتأخرة (٠-٣٠، ٣١-٦٠، ٦١-٩٠، +٩٠ يوماً) ومقارنة الأرصدة بحدود الائتمان.',
        dataSource: 'فواتير المبيعات + العملاء (شروط السداد وحد الائتمان) + السندات',
        requiredPermissions: ['view_reports', 'manage_sales'],
        supportedFilters: ['dateRange', 'customer', 'invoiceStatus', 'amountRange', 'search'],
    },
    {
        id: 'sal_profitability',
        module: 'sales',
        title: 'ربحية المبيعات حسب الصنف والعميل',
        description: 'مقارنة صافي إيراد المبيعات (بدون الضريبة) بتكلفة الشراء المسجلة لحساب مجمل الربح وهامش الربحية.',
        dataSource: 'فواتير المبيعات + تكلفة شراء الأصناف',
        requiredPermissions: ['view_reports', 'manage_sales', 'view_item_costs'],
        supportedFilters: ['dateRange', 'warehouse', 'category', 'customer', 'item', 'search', 'viewMode'],
        supportsSummary: true,
    },
    {
        id: 'sal_collections',
        module: 'sales',
        title: 'تحصيلات العملاء ومطابقتها بالفواتير',
        description: 'مطابقة المبالغ المحصلة نقدياً وبنكياً وبشيكات مع الفواتير وتحديد الدفعات المقدمة غير المربوطة.',
        dataSource: 'فواتير المبيعات + سندات القبض وشيكات العملاء',
        requiredPermissions: ['view_reports', 'manage_sales'],
        supportedFilters: ['dateRange', 'customer', 'paymentMethod', 'search'],
    },

    // 3. Purchases
    {
        id: 'pur_invoices',
        module: 'purchases',
        title: 'فواتير المشتريات التفصيلي والإجمالي',
        description: 'تفاصيل فواتير المشتريات أو ملخصها الدوري مع الضرائب والمصاريف الإضافية والمتبقي للموردين.',
        dataSource: 'سجل فواتير المشتريات + الموردين + المستودعات',
        requiredPermissions: ['view_reports', 'manage_purchases'],
        supportedFilters: ['dateRange', 'comparePeriod', 'warehouse', 'supplier', 'paymentMethod', 'invoiceStatus', 'amountRange', 'search', 'viewMode', 'groupingPeriod'],
        supportsSummary: true,
        supportsComparison: true,
    },
    {
        id: 'pur_by_dimension',
        module: 'purchases',
        title: 'تحليل المشتريات حسب المورد والصنف والمخزن',
        description: 'توزيع المشتريات والكميات الموردة حسب الموردين والأصناف والتصنيفات والمستودعات.',
        dataSource: 'بنود فواتير المشتريات + بطاقة الأصناف + الموردين',
        requiredPermissions: ['view_reports', 'manage_purchases'],
        supportedFilters: ['dateRange', 'warehouse', 'category', 'supplier', 'item', 'paymentMethod', 'search'],
    },
    {
        id: 'pur_supplier_aging',
        module: 'purchases',
        title: 'أعمار ديون الموردين والفواتير غير المسددة',
        description: 'فترات استحقاق فواتير الموردين والمتبقي غير المسدد وتقييم الالتزام بسقف الائتمان.',
        dataSource: 'فواتير المشتريات + الموردين + سندات الصرف والشيكات',
        requiredPermissions: ['view_reports', 'manage_purchases'],
        supportedFilters: ['dateRange', 'supplier', 'invoiceStatus', 'amountRange', 'search'],
    },
    {
        id: 'pur_price_variance',
        module: 'purchases',
        title: 'مقارنة أسعار الشراء وتغيرات التكلفة',
        description: 'تتبع اختلاف أسعار التوريد عبر الفواتير مقارنةً بسعر التكلفة المرجعي في بطاقة الصنف.',
        dataSource: 'بنود فواتير المشتريات + بطاقة الأصناف',
        requiredPermissions: ['view_reports', 'manage_purchases', 'view_item_costs'],
        supportedFilters: ['dateRange', 'supplier', 'item', 'category', 'search'],
    },
    {
        id: 'pur_payments',
        module: 'purchases',
        title: 'المدفوعات للموردين ومطابقتها بالفواتير',
        description: 'مطابقة المدفوعات المباشرة وسندات الموردين والشيكات الصادرة وحصر الدفعات المقدمة.',
        dataSource: 'فواتير المشتريات + سندات صرف الموردين والشيكات',
        requiredPermissions: ['view_reports', 'manage_purchases'],
        supportedFilters: ['dateRange', 'supplier', 'paymentMethod', 'search'],
    },

    // 4. Inventory
    {
        id: 'inv_balances',
        module: 'inventory',
        title: 'أرصدة الأصناف الحالية وتقييم المخزون',
        description: 'الكميات الفعلية بكل مخزن وتقييم المخزون بالتكلفة وسعر البيع (تظهر التكلفة للمصرح لهم فقط).',
        dataSource: 'بطاقة الأصناف + المخازن',
        requiredPermissions: ['view_reports', 'manage_items'],
        supportedFilters: ['warehouse', 'category', 'item', 'search', 'viewMode'],
        supportsSummary: true,
    },
    {
        id: 'inv_item_card',
        module: 'inventory',
        title: 'كارت الصنف وحركته التاريخية المتسلسلة',
        description: 'تتبع كل حركة إضافة وصرف وتحويل وتسوية جرد للصنف مع رصيد قبل وبعد كل حركة دون ازدواج احتساب.',
        dataSource: 'الأصناف + سجل الحركات المخزنية + الفواتير المصدرية',
        requiredPermissions: ['view_reports', 'manage_items'],
        supportedFilters: ['dateRange', 'warehouse', 'item', 'performedBy', 'search'],
    },
    {
        id: 'inv_period_movement',
        module: 'inventory',
        title: 'حركة أول المدة والوارد والمنصرف وآخر المدة',
        description: 'احتساب رصيد أول المدة وإجمالي الإضافات والمبيعات والصرف والتحويلات للوصول لرصيد آخر المدة.',
        dataSource: 'سجل الحركات المخزنية + أرصدة الأصناف',
        requiredPermissions: ['view_reports', 'manage_items'],
        supportedFilters: ['dateRange', 'warehouse', 'category', 'item', 'search'],
    },
    {
        id: 'inv_stocktaking',
        module: 'inventory',
        title: 'تقرير الجرد والفروقات والتسويات المخزنية',
        description: 'حصر قيود تسويات الجرد (ADJ) والفائض والعجز والتالف وتأثيرها الكمي والمالي.',
        dataSource: 'حركات الجرد والتسويات المخزنية + مسودات الجرد',
        requiredPermissions: ['view_reports'],
        supportedFilters: ['dateRange', 'warehouse', 'item', 'performedBy', 'search'],
    },
    {
        id: 'inv_velocity',
        module: 'inventory',
        title: 'دوران المخزون والأصناف الراكدة والبطيئة',
        description: 'تصنيف الأصناف إلى سريعة وبطيئة وراكدة مع حساب معدل الدوران ومتوسط أيام تغطية المخزون.',
        dataSource: 'حركات الصرف والمبيعات + متوسط أرصدة المخزون',
        requiredPermissions: ['view_reports'],
        supportedFilters: ['dateRange', 'warehouse', 'category', 'item', 'search'],
    },
    {
        id: 'inv_reorder_alerts',
        module: 'inventory',
        title: 'النواقص وحد إعادة الطلب والأرصدة السالبة',
        description: 'تحديد الأصناف تحت حد إعادة الطلب، الأصناف النافدة، وأي أرصدة سالبة أو شاذة مع بيان السبب.',
        dataSource: 'بطاقة الأصناف + الحركات المخزنية',
        requiredPermissions: ['view_reports'],
        supportedFilters: ['warehouse', 'category', 'item', 'search'],
    },
    {
        id: 'inv_transfers',
        module: 'inventory',
        title: 'التحويلات بين المخازن وفروق الاستلام',
        description: 'مطابقة أذون الصرف والإضافة لطلبات التحويل (TRF) والتأكد من تساوي الكمية المرسلة والمستلمة.',
        dataSource: 'الحركات المخزنية ذات المرجع TRF + المخازن',
        requiredPermissions: ['view_reports'],
        supportedFilters: ['dateRange', 'warehouse', 'item', 'performedBy', 'search'],
    },

    // 5. Treasury & Vouchers
    {
        id: 'trs_cashboxes_banks',
        module: 'treasury',
        title: 'حركة الخزائن والحسابات البنكية والأرصدة',
        description: 'الرصيد الافتتاحي وإجمالي المقبوضات والمدفوعات والرصيد الختامي الفعلي لكل صندوق وبنك وفق الأستاذ.',
        dataSource: 'حسابات الخزائن والبنوك + القيود اليومية المرحّلة',
        requiredPermissions: ['view_reports', 'manage_vouchers'],
        supportedFilters: ['dateRange', 'account', 'search'],
    },
    {
        id: 'trs_vouchers',
        module: 'treasury',
        title: 'سجل سندات القبض والصرف والتحويل والمصروفات',
        description: 'متابعة السندات والتحقق من ارتباطها الفعلي بقيد يومية مرحّل وحساب الخزينة والفاتورة المرتبطة.',
        dataSource: 'سجل السندات + دفتر اليومية',
        requiredPermissions: ['view_reports', 'manage_vouchers'],
        supportedFilters: ['dateRange', 'voucherType', 'paymentMethod', 'account', 'performedBy', 'amountRange', 'search', 'viewMode'],
        supportsSummary: true,
    },
    {
        id: 'trs_checks',
        module: 'treasury',
        title: 'محفظة الشيكات المستلمة والصادرة واستحقاقاتها',
        description: 'تتبع الشيكات الواردة والصادرة، المحصّل والمسدد، الأقساط المتبقية، والشيكات المرتدة والمتأخرة.',
        dataSource: 'سندات الشيكات + الأقساط المسجلة',
        requiredPermissions: ['view_reports', 'manage_vouchers'],
        supportedFilters: ['dateRange', 'checkStatus', 'customer', 'supplier', 'amountRange', 'search'],
    },
    {
        id: 'trs_sources_flow',
        module: 'treasury',
        title: 'كشف مصادر الأموال ووجهاتها والمستند المصدر',
        description: 'تتبع مصدر كل مبلغ وارد أو منصرف (فاتورة / سند / قيد / قسط شيك) ووجهته في الخزينة أو البنك.',
        dataSource: 'السندات + قيود النقدية والبنوك + التحصيلات المباشرة',
        requiredPermissions: ['view_reports', 'manage_vouchers'],
        supportedFilters: ['dateRange', 'account', 'voucherType', 'paymentMethod', 'amountRange', 'search'],
    },

    // 6. Tax & Discounts
    {
        id: 'tax_vat_report',
        module: 'tax',
        title: 'تقرير ضريبة القيمة المضافة والتسويات الضريبية',
        description: 'حساب ضريبة المخرجات (المبيعات) وضريبة المدخلات (المشتريات) وصافي الضريبة وفق النسب المسجلة فعلياً بالفواتير.',
        dataSource: 'فواتير المبيعات والمشتريات + إعدادات المنشأة الضريبية',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'warehouse', 'customer', 'supplier', 'search', 'viewMode'],
        supportsSummary: true,
    },
    {
        id: 'tax_discounts',
        module: 'tax',
        title: 'تقرير الخصومات التجارية والممنوحة والمكتسبة',
        description: 'حصر خصومات الأصناف والخصومات الإجمالية على فواتير المبيعات والمشتريات ومقارنتها بحسابي الخصم.',
        dataSource: 'بنود وإجماليات الفواتير + حسابات الخصم',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'customer', 'supplier', 'search'],
    },
    {
        id: 'tax_gl_reconciliation',
        module: 'tax',
        title: 'مطابقة سجلات الضرائب مع الأستاذ العام',
        description: 'مقارنة ضريبة الفواتير التفصيلية مع أرصدة حسابات ضريبة المخرجات (٢١٠٢) والمدخلات (١١٠٥) بدفتر الأستاذ.',
        dataSource: 'الفواتير الضريبية + دفتر الأستاذ العام',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'search'],
    },
    {
        id: 'tax_einvoice_readiness',
        module: 'tax',
        title: 'فحص بيانات الفوترة المصرية (مراجعة داخلية)',
        description: 'فحص اكتمال بعض البيانات المسجلة محليًا فقط؛ لا يتحقق من متطلبات ETA الحالية ولا يرسل المستندات إليها أو يثبت الامتثال.',
        dataSource: 'فواتير البيع والشراء + بيانات المنشأة والأطراف',
        requiredPermissions: ['view_reports', 'manage_accounts'],
        supportedFilters: ['dateRange', 'customer', 'supplier', 'search'],
    },

    // 7. Audit & Control
    {
        id: 'aud_subledger_reconciliation',
        module: 'audit',
        title: 'مطابقة الوحدات الفرعية والأستاذ العام وسلامة النظام',
        description: 'فحص التطابق بين ذمم العملاء/الموردين والأستاذ العام، ميزان المراجعة، والفواتير والحركات والأرصدة.',
        dataSource: 'محرك تدقيق التكامل الشامل للنظام',
        requiredPermissions: ['view_reports', 'manage_users'],
        supportedFilters: ['search'],
    },
    {
        id: 'aud_user_operations',
        module: 'audit',
        title: 'سجل عمليات المستخدمين والرقابة والصلاحيات',
        description: 'تتبع تنفيذ المستندات والتقارير حسب المستخدم والدور، ورصد أي محاولات وصول أو تصدير غير مصرح بها.',
        dataSource: 'سجل التدقيق الفعلي + المنفذون في الحركات والسندات',
        requiredPermissions: ['view_reports', 'manage_users'],
        supportedFilters: ['dateRange', 'performedBy', 'search'],
    },
    {
        id: 'aud_duplicates_anomalies',
        module: 'audit',
        title: 'المستندات المكررة والمفتقدة للأثر المحاسبي أو المخزني',
        description: 'كشف أرقام الفواتير/السندات المكررة، السندات غير المرحلة، والفواتير غير المغطاة بحركات مخزنية.',
        dataSource: 'الفواتير + السندات + الحركات المخزنية + القيود اليومية',
        requiredPermissions: ['view_reports'],
        supportedFilters: ['dateRange', 'search'],
    },
];

export function createDefaultFilters(): ReportFilterPreset {
    return {
        dateFrom: '',
        dateTo: '',
        compareDateFrom: '',
        compareDateTo: '',
        warehouseId: 'all',
        category: 'all',
        accountId: 'all',
        customerId: 'all',
        supplierId: 'all',
        itemId: 'all',
        paymentMethod: 'all',
        invoiceStatus: 'all',
        checkStatus: 'all',
        voucherType: 'all',
        journalSource: 'all',
        performedBy: 'all',
        searchQuery: '',
        minAmount: '',
        maxAmount: '',
        viewMode: 'detailed',
        groupingPeriod: 'monthly',
    };
}

const AUDIT_STORAGE_KEY = 'erp_audit_logs';
const REPORT_PREFS_PREFIX = 'erp_report_prefs_';

export function loadAuditLogs(): AuditLogEntry[] {
    try {
        const parsed = getStoredJson<AuditLogEntry[] | null>(AUDIT_STORAGE_KEY, null);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export function saveAuditLogs(logs: AuditLogEntry[]): void {
    setStoredValue(AUDIT_STORAGE_KEY, logs.slice(0, 250));
}

export function clearAuditLogs(): void {
    removeStoredValue(AUDIT_STORAGE_KEY);
}

export function appendAuditLog(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): AuditLogEntry[] {
    const existing = loadAuditLogs();
    const nextEntry: AuditLogEntry = {
        ...entry,
        id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
    };
    const next = [nextEntry, ...existing].slice(0, 250);
    saveAuditLogs(next);
    return next;
}

export function loadReportPreferences(userId: string): ReportUserPreferences {
    const empty: ReportUserPreferences = {
        favorites: ['acc_trial_balance', 'sal_invoices', 'inv_balances', 'trs_cashboxes_banks'],
        recent: [],
        savedFiltersByReport: {},
    };
    try {
        const parsed = getStoredJson<Partial<ReportUserPreferences> | null>(`${REPORT_PREFS_PREFIX}${userId}`, null);
        if (!parsed || typeof parsed !== 'object') return empty;
        return {
            favorites: Array.isArray(parsed.favorites) ? parsed.favorites : empty.favorites,
            recent: Array.isArray(parsed.recent) ? parsed.recent : [],
            savedFiltersByReport:
                parsed.savedFiltersByReport && typeof parsed.savedFiltersByReport === 'object'
                    ? parsed.savedFiltersByReport
                    : {},
        };
    } catch {
        return empty;
    }
}

export function saveReportPreferences(userId: string, prefs: ReportUserPreferences): void {
    setStoredValue(`${REPORT_PREFS_PREFIX}${userId}`, prefs);
}

export interface ReportLaunchRequest {
    reportId: string;
    filters?: Partial<ReportFilterPreset>;
    token: number;
}

let reportLaunchSeq = 0;

export function requestOpenReport(reportId: string, filters?: Partial<ReportFilterPreset>): void {
    reportLaunchSeq += 1;
    const detail: ReportLaunchRequest = {
        reportId,
        filters,
        token: Date.now() * 1000 + (reportLaunchSeq % 1000),
    };
    window.dispatchEvent(new CustomEvent<ReportLaunchRequest>('erp:open-report', { detail }));
}

