import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Page } from '../App.tsx';
import type { AppSettings, Customer, Item, PurchaseInvoice, Role, SalesInvoice, Supplier, User, Voucher, Warehouse } from '../types.ts';
import { getCheckSettled } from '../utils/erpIntegrity.ts';
import { buildReorderEmailPayloads, isValidEmail } from '../utils/reorderAlerts.ts';
import { canAccessPage, DEFAULT_SYSTEM_ROLES, getAllowedWarehousesForUser, resolveRoleById } from '../utils/rbac.ts';
import { BellIcon, CheckCircleIcon, UserIcon, XMarkIcon } from './icons/Icons.tsx';
import { formatArabicAmount, formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import { getStoredJson, setStoredValue } from '../utils/storageBridge.ts';

interface HeaderProps {
    currentPage: Page;
    onNavigate: (page: Page) => void;
    items: Item[];
    warehouses: Warehouse[];
    salesInvoices: SalesInvoice[];
    purchaseInvoices: PurchaseInvoice[];
    customers?: Customer[];
    suppliers?: Supplier[];
    vouchers?: Voucher[];
    settings: AppSettings;
    currentUser?: User | null;
    roles?: Role[];
}

type NotificationCategory = 'stock' | 'invoices' | 'system';
type NotificationFilter = 'all' | 'unread' | 'stock' | 'invoices';

interface AppNotification {
    id: string;
    fingerprint: string;
    category: NotificationCategory;
    severity: 'critical' | 'warning' | 'info';
    title: string;
    description: string;
    targetPage: Page;
    metaLabel?: string;
}

const READ_STORAGE_KEY = 'erp_read_notifications';

const pageTitles: Record<Page, string> = {
    dashboard: 'لوحة التحكم الرئيسية',
    items: 'إدارة الأصناف',
    warehouses: 'إدارة المخازن',
    transactions: 'الحركات المخزنية',
    stocktaking: 'الجرد المخزني',
    purchases: 'إدارة المشتريات',
    sales: 'إدارة المبيعات',
    invoices: 'إدارة الفواتير',
    vouchers: 'إدارة السندات المالية والشيكات',
    accounts: 'إدارة الحسابات',
    reports: 'التقارير',
    users: 'إدارة المستخدمين',
    barcode: 'طباعة الباركود',
    backup: 'النسخ الاحتياطي والاستعادة',
    settings: 'إعدادات النظام',
};

function formatAmount(value: number): string {
    return formatArabicAmount(value);
}

const Header: React.FC<HeaderProps> = ({
    currentPage,
    onNavigate,
    items,
    warehouses,
    salesInvoices,
    purchaseInvoices,
    customers = [],
    suppliers = [],
    vouchers = [],
    settings,
    currentUser = null,
    roles = DEFAULT_SYSTEM_ROLES,
}) => {
    const activeRole = resolveRoleById(currentUser?.roleId || 'admin', roles);
    const [isOpen, setIsOpen] = useState(false);
    const [filter, setFilter] = useState<NotificationFilter>('all');
    const [readFingerprints, setReadFingerprints] = useState<string[]>(() => {
        const parsed = getStoredJson<unknown>(READ_STORAGE_KEY, []);
        return Array.isArray(parsed) ? (parsed as string[]) : [];
    });

    const containerRef = useRef<HTMLDivElement | null>(null);
    const currencySymbol = settings.currencySymbol || 'ج.م';

    const notifications = useMemo<AppNotification[]>(() => {
        const list: AppNotification[] = [];

        // 1. Low-stock & out-of-stock alerts scoped to permitted warehouses
        if (settings.lowStockAlertEnabled !== false) {
            const scopedWarehouses = currentUser
                ? getAllowedWarehousesForUser(currentUser, warehouses)
                : warehouses;
            const lowStockPayloads = buildReorderEmailPayloads(items, scopedWarehouses, 'reorder');
            for (const entry of lowStockPayloads) {
                const isOut = entry.currentStock <= 0;
                list.push({
                    id: `stock_${entry.id}`,
                    fingerprint: `stock:${entry.id}:${entry.currentStock}:${entry.reorderPoint}`,
                    category: 'stock',
                    severity: isOut ? 'critical' : 'warning',
                    title: isOut ? `نفاد رصيد: ${entry.name}` : `نقص مخزون: ${entry.name}`,
                    description: isOut
                        ? `الرصيد الحالي ٠ · حد إعادة الطلب ${formatArabicNumber(entry.reorderPoint)} · المقترح توريده +${formatArabicNumber(entry.suggestedQty)}`
                        : `الرصيد الحالي ${formatArabicNumber(entry.currentStock)} من حد الطلب ${formatArabicNumber(entry.reorderPoint)}${entry.lowestWarehouseName ? ` · الأقل في ${entry.lowestWarehouseName}` : ''}`,
                    targetPage: 'dashboard',
                    metaLabel: toArabicDigits(entry.sku),
                });
            }
        }

        const customerMap = new Map(customers.map(c => [c.id, c.name]));
        const supplierMap = new Map(suppliers.map(s => [s.id, s.name]));
        const canSeeSalesAlerts =
            !currentUser ||
            canAccessPage(currentUser, 'sales', roles) ||
            canAccessPage(currentUser, 'accounts', roles);
        const canSeePurchaseAlerts =
            !currentUser ||
            canAccessPage(currentUser, 'purchases', roles) ||
            canAccessPage(currentUser, 'accounts', roles);

        // 2. Unpaid / partially paid sales invoices
        if (canSeeSalesAlerts) {
            for (const inv of salesInvoices) {
                const paid = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
                const remaining = Math.max(0, inv.total - paid);
                if (remaining > 0.01) {
                    const customerName = customerMap.get(inv.customerId);
                    list.push({
                        id: `sinv_${inv.id}`,
                        fingerprint: `sinv:${inv.id}:${remaining.toFixed(2)}`,
                        category: 'invoices',
                        severity: inv.status === 'آجلة' ? 'warning' : 'info',
                        title: `مستحق تحصيل فاتورة مبيعات ${toArabicDigits(inv.id)}`,
                        description: `${customerName ? `العميل: ${customerName} · ` : ''}المتبقي: ${formatAmount(remaining)} ${currencySymbol}`,
                        targetPage: 'invoices',
                        metaLabel: toArabicDigits(inv.date),
                    });
                }
            }
        }

        // 3. Unpaid / partially paid purchase invoices
        if (canSeePurchaseAlerts) {
            for (const inv of purchaseInvoices) {
                const paid = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
                const remaining = Math.max(0, inv.total - paid);
                if (remaining > 0.01) {
                    const supplierName = supplierMap.get(inv.supplierId);
                    list.push({
                        id: `pinv_${inv.id}`,
                        fingerprint: `pinv:${inv.id}:${remaining.toFixed(2)}`,
                        category: 'invoices',
                        severity: 'info',
                        title: `مستحق سداد فاتورة مشتريات ${toArabicDigits(inv.id)}`,
                        description: `${supplierName ? `المورد: ${supplierName} · ` : ''}المتبقي: ${formatAmount(remaining)} ${currencySymbol}`,
                        targetPage: 'invoices',
                        metaLabel: toArabicDigits(inv.date),
                    });
                }
            }
        }

        // 4. Open & bounced checks approaching due date (within 3 days, overdue, or bounced)
        const todayIso = new Date().toISOString().split('T')[0];
        const soonDate = new Date();
        soonDate.setDate(soonDate.getDate() + 3);
        const soonIso = soonDate.toISOString().split('T')[0];

        for (const v of vouchers) {
            if (v.type !== 'قبض شيك' && v.type !== 'صرف شيك') continue;
            const settled = getCheckSettled(v);
            const remaining = Math.max(0, v.amount - settled);
            if (remaining <= 0.01) continue;

            const isBounced = v.checkStatus === 'مرتد';
            const due = (v.dueDate || v.date).slice(0, 10);
            if (!isBounced && due > soonIso) continue;

            const isIncoming = v.type === 'قبض شيك';
            const partyName =
                (v.customerId && customerMap.get(v.customerId)) ||
                (v.supplierId && supplierMap.get(v.supplierId)) ||
                v.partyName ||
                '';

            list.push({
                id: `chk_${v.id}`,
                fingerprint: `chk:${v.id}:${v.checkStatus || ''}:${due}:${remaining.toFixed(2)}`,
                category: 'invoices',
                severity: isBounced || due < todayIso ? 'critical' : 'warning',
                title: isBounced
                    ? `شيك مرتد يتطلب معالجة #${toArabicDigits(v.checkNumber || v.voucherNumber)}`
                    : `${isIncoming ? 'استحقاق تحصيل شيك' : 'استحقاق سداد شيك'} #${toArabicDigits(v.checkNumber || v.voucherNumber)}`,
                description: `${partyName ? `${partyName} · ` : ''}المتبقي ${formatAmount(remaining)} ${currencySymbol} · استحقاق ${toArabicDigits(due)}`,
                targetPage: 'vouchers',
                metaLabel: toArabicDigits(v.bankName || v.voucherNumber),
            });
        }

        // 5. Email configuration warning if enabled without a valid manager email
        if (settings.emailReorderAlertEnabled && !isValidEmail(settings.managerEmail)) {
            list.push({
                id: 'sys_email_config',
                fingerprint: 'sys:email_invalid',
                category: 'system',
                severity: 'critical',
                title: 'تنبيهات البريد مفعّلة بدون بريد صحيح',
                description: 'أدخل البريد الإلكتروني للمدير في إعدادات النظام لتفعيل الإرسال التلقائي.',
                targetPage: 'settings',
                metaLabel: 'الإعدادات',
            });
        }

        const severityOrder = { critical: 0, warning: 1, info: 2 };
        const sorted = list.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
        if (!currentUser) return sorted;
        return sorted.filter(n => canAccessPage(currentUser, n.targetPage, roles));
    }, [items, warehouses, salesInvoices, purchaseInvoices, customers, suppliers, vouchers, settings, currencySymbol, currentUser, roles]);

    const readSet = useMemo(() => new Set(readFingerprints), [readFingerprints]);

    // Prune stale read fingerprints when underlying alerts are resolved
    useEffect(() => {
        const activeFingerprints = new Set(notifications.map(n => n.fingerprint));
        setReadFingerprints(prev => {
            const next = prev.filter(fp => activeFingerprints.has(fp));
            if (next.length !== prev.length) {
                setStoredValue(READ_STORAGE_KEY, next);
                return next;
            }
            return prev;
        });
    }, [notifications]);

    // Persist read fingerprints
    useEffect(() => {
        setStoredValue(READ_STORAGE_KEY, readFingerprints);
    }, [readFingerprints]);

    // Close popover on outside click or Escape key
    useEffect(() => {
        if (!isOpen) return;

        const handleMouseDown = (event: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setIsOpen(false);
            }
        };

        document.addEventListener('mousedown', handleMouseDown);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleMouseDown);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [isOpen]);

    const unreadCount = useMemo(
        () => notifications.filter(n => !readSet.has(n.fingerprint)).length,
        [notifications, readSet]
    );

    const stockCount = useMemo(
        () => notifications.filter(n => n.category === 'stock').length,
        [notifications]
    );

    const invoiceCount = useMemo(
        () => notifications.filter(n => n.category === 'invoices').length,
        [notifications]
    );

    const filteredNotifications = useMemo(() => {
        switch (filter) {
            case 'unread':
                return notifications.filter(n => !readSet.has(n.fingerprint));
            case 'stock':
                return notifications.filter(n => n.category === 'stock');
            case 'invoices':
                return notifications.filter(n => n.category === 'invoices');
            default:
                return notifications;
        }
    }, [notifications, filter, readSet]);

    const markAsRead = (fingerprint: string) => {
        setReadFingerprints(prev => (prev.includes(fingerprint) ? prev : [...prev, fingerprint]));
    };

    const markAllAsRead = () => {
        setReadFingerprints(notifications.map(n => n.fingerprint));
    };

    const handleNotificationClick = (item: AppNotification) => {
        markAsRead(item.fingerprint);
        setIsOpen(false);
        onNavigate(item.targetPage);
    };

    const hasCriticalUnread = useMemo(
        () => notifications.some(n => !readSet.has(n.fingerprint) && n.severity === 'critical'),
        [notifications, readSet]
    );

    return (
        <header className="bg-gray-800 shadow-md px-6 py-4 flex justify-between items-center border-b border-gray-700 relative z-30 no-print">
            <h1 className="text-2xl font-semibold text-white truncate">{pageTitles[currentPage]}</h1>

            <div className="flex items-center gap-5 shrink-0">
                {/* Interactive Notifications Center */}
                <div ref={containerRef} className="relative">
                    <button
                        type="button"
                        onClick={() => setIsOpen(prev => !prev)}
                        aria-label="مركز التنبيهات"
                        aria-expanded={isOpen}
                        aria-haspopup="true"
                        className={`relative p-2 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                            isOpen
                                ? 'bg-gray-700 text-white'
                                : 'text-gray-300 hover:text-white hover:bg-gray-700/70'
                        }`}
                    >
                        <BellIcon className="w-6 h-6" />
                        {unreadCount > 0 && (
                            <span
                                className={`absolute -top-1 -left-1 min-w-[20px] h-5 px-1 rounded-full text-[11px] tabular-nums font-bold text-white flex items-center justify-center border-2 border-gray-800 ${
                                    hasCriticalUnread ? 'bg-red-600' : 'bg-indigo-600'
                                }`}
                            >
                                {unreadCount > 99 ? '+٩٩' : formatArabicNumber(unreadCount)}
                            </span>
                        )}
                    </button>

                    {isOpen && (
                        <div
                            className="absolute left-0 mt-2.5 w-[380px] max-w-[calc(100vw-2rem)] bg-gray-800 border border-gray-700 rounded-xl shadow-2xl overflow-hidden z-50"
                            role="region"
                            aria-label="قائمة التنبيهات"
                        >
                            {/* Popover Header */}
                            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-gray-700/80 bg-gray-900/60">
                                <div className="flex items-center gap-2 min-w-0">
                                    <h2 className="text-sm font-bold text-white whitespace-nowrap">مركز التنبيهات</h2>
                                    <span className="text-xs tabular-nums text-gray-400 whitespace-nowrap">
                                        {unreadCount > 0 ? `(${formatArabicNumber(unreadCount)} غير مقروء)` : '(الكل مقروء)'}
                                    </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    {unreadCount > 0 && (
                                        <button
                                            type="button"
                                            onClick={markAllAsRead}
                                            className="px-2.5 py-1 rounded-md text-xs font-medium text-indigo-300 hover:text-white hover:bg-indigo-600/30 transition-colors whitespace-nowrap shrink-0"
                                        >
                                            تحديد الكل كمقروء
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => setIsOpen(false)}
                                        aria-label="إغلاق التنبيهات"
                                        className="p-1 rounded-md text-gray-400 hover:text-white hover:bg-gray-700 transition-colors"
                                    >
                                        <XMarkIcon className="w-4 h-4" />
                                    </button>
                                </div>
                            </div>

                            {/* Segmented Filter Tabs */}
                            <div className="flex items-center gap-1 p-2 border-b border-gray-700/60 bg-gray-900/30 overflow-x-auto">
                                {(
                                    [
                                        { id: 'all', label: `الكل (${formatArabicNumber(notifications.length)})` },
                                        { id: 'unread', label: `غير مقروء (${formatArabicNumber(unreadCount)})` },
                                        { id: 'stock', label: `المخزون (${formatArabicNumber(stockCount)})` },
                                        { id: 'invoices', label: `الفواتير (${formatArabicNumber(invoiceCount)})` },
                                    ] as { id: NotificationFilter; label: string }[]
                                ).map(tab => (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => setFilter(tab.id)}
                                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                            filter === tab.id
                                                ? 'bg-indigo-600 text-white'
                                                : 'text-gray-400 hover:text-white hover:bg-gray-700/60'
                                        }`}
                                    >
                                        {tab.label}
                                    </button>
                                ))}
                            </div>

                            {/* Notification List */}
                            <div className="max-h-80 overflow-y-auto divide-y divide-gray-700/60">
                                {filteredNotifications.length === 0 ? (
                                    <div className="py-10 px-4 text-center space-y-2">
                                        <CheckCircleIcon className="w-8 h-8 text-emerald-400 mx-auto" />
                                        <p className="text-sm font-medium text-gray-200">
                                            {notifications.length === 0
                                                ? 'لا توجد تنبيهات نشطة حالياً'
                                                : 'لا توجد تنبيهات في هذا التصنيف'}
                                        </p>
                                        <p className="text-xs text-gray-400">
                                            {notifications.length === 0
                                                ? 'كافة أرصدة المخزون والفواتير في وضع مستقر.'
                                                : 'يمكنك اختيار تبويب آخر لاستعراض باقي التنبيهات.'}
                                        </p>
                                    </div>
                                ) : (
                                    filteredNotifications.map(item => {
                                        const isRead = readSet.has(item.fingerprint);
                                        const severityLabel =
                                            item.severity === 'critical'
                                                ? 'عاجل'
                                                : item.severity === 'warning'
                                                ? 'تنبيه'
                                                : 'متابعة';
                                        const severityColor =
                                            item.severity === 'critical'
                                                ? 'text-red-400'
                                                : item.severity === 'warning'
                                                ? 'text-amber-400'
                                                : 'text-indigo-300';

                                        return (
                                            <button
                                                key={item.id}
                                                type="button"
                                                onClick={() => handleNotificationClick(item)}
                                                className={`w-full text-right px-4 py-3 transition-colors flex items-start justify-between gap-3 hover:bg-gray-700/50 ${
                                                    isRead ? 'opacity-70' : 'bg-gray-900/35'
                                                }`}
                                            >
                                                <div className="min-w-0 flex-1 space-y-1">
                                                    <div className="flex items-center gap-2 text-xs">
                                                        <span className={`font-semibold ${severityColor}`}>
                                                            {severityLabel}
                                                        </span>
                                                        {item.metaLabel && (
                                                            <>
                                                                <span className="text-gray-600" aria-hidden="true">·</span>
                                                                <span className="font-mono text-gray-400 truncate">
                                                                    {item.metaLabel}
                                                                </span>
                                                            </>
                                                        )}
                                                        {!isRead && (
                                                            <>
                                                                <span className="text-gray-600" aria-hidden="true">·</span>
                                                                <span className="text-indigo-300 font-medium">جديد</span>
                                                            </>
                                                        )}
                                                    </div>
                                                    <p className="text-sm font-semibold text-white truncate">
                                                        {item.title}
                                                    </p>
                                                    <p className="text-xs text-gray-400 leading-relaxed">
                                                        {item.description}
                                                    </p>
                                                </div>
                                            </button>
                                        );
                                    })
                                )}
                            </div>

                            {/* Popover Footer Quick Navigation */}
                            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-t border-gray-700/80 bg-gray-900/60 text-xs">
                                {(!currentUser || canAccessPage(currentUser, 'dashboard', roles)) && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setIsOpen(false);
                                            onNavigate('dashboard');
                                        }}
                                        className="text-indigo-300 hover:text-white font-medium transition-colors whitespace-nowrap shrink-0"
                                    >
                                        لوحة النواقص وطلبات التوريد
                                    </button>
                                )}
                                {(!currentUser || canAccessPage(currentUser, 'settings', roles)) && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setIsOpen(false);
                                            onNavigate('settings');
                                        }}
                                        className="text-gray-400 hover:text-white font-medium transition-colors whitespace-nowrap shrink-0"
                                    >
                                        إعدادات التنبيهات
                                    </button>
                                )}
                            </div>
                        </div>
                    )}
                </div>

                {/* User Profile */}
                <div className="flex items-center gap-3">
                    <UserIcon className="w-8 h-8 rounded-full text-indigo-400 shrink-0" />
                    <div className="min-w-0">
                        <p className="font-semibold text-white text-sm leading-tight truncate">
                            {currentUser?.name || 'مستخدم النظام'}
                        </p>
                        <p className="text-xs text-gray-400 truncate">
                            {activeRole.name}
                            {currentUser?.allowedWarehouseIds && currentUser.allowedWarehouseIds.length > 0
                                ? ` · ${formatArabicNumber(currentUser.allowedWarehouseIds.length)} مستودع`
                                : ''}
                        </p>
                    </div>
                </div>
            </div>
        </header>
    );
};

export default Header;
