
import React from 'react';
import type { Page } from '../App.tsx';
import {
    HomeIcon,
    CubeIcon,
    ArrowsRightLeftIcon,
    ClipboardDocumentCheckIcon,
    ShoppingCartIcon,
    BanknotesIcon,
    ChartBarIcon,
    UsersIcon,
    QrCodeIcon,
    ArrowDownTrayIcon,
    Cog6ToothIcon,
    ArrowLeftOnRectangleIcon,
    SparklesIcon,
    DocumentTextIcon
} from './icons/Icons.tsx';

import type { Role, User } from '../types.ts';
import { canAccessPage, DEFAULT_SYSTEM_ROLES } from '../utils/rbac.ts';

interface SidebarProps {
    currentPage: Page;
    setCurrentPage: (page: Page) => void;
    onLogout: () => void;
    currentUser?: User | null;
    roles?: Role[];
    companyName?: string;
}

const NavLink: React.FC<{
    icon: React.ReactNode;
    label: string;
    isActive: boolean;
    onClick: () => void;
}> = ({ icon, label, isActive, onClick }) => (
    <button
        onClick={onClick}
        className={`w-full flex items-center gap-4 px-4 py-3 text-right rounded-lg transition-colors ${
            isActive
                ? 'bg-indigo-600 text-white shadow-lg'
                : 'text-gray-400 hover:bg-gray-700 hover:text-white'
        }`}
    >
        {icon}
        <span className="font-medium">{label}</span>
    </button>
);


const Sidebar: React.FC<SidebarProps> = ({
    currentPage,
    setCurrentPage,
    onLogout,
    currentUser = null,
    roles = DEFAULT_SYSTEM_ROLES,
    companyName,
}) => {
    
    const navItems: { id: Page; label: string; icon: React.ReactNode }[] = [
        { id: 'dashboard', label: 'الرئيسية', icon: <HomeIcon className="w-6 h-6" /> },
        { id: 'items', label: 'الأصناف', icon: <CubeIcon className="w-6 h-6" /> },
        { id: 'warehouses', label: 'المخازن', icon: <SparklesIcon className="w-6 h-6" /> },
        { id: 'transactions', label: 'الحركات المخزنية', icon: <ArrowsRightLeftIcon className="w-6 h-6" /> },
        { id: 'stocktaking', label: 'الجرد', icon: <ClipboardDocumentCheckIcon className="w-6 h-6" /> },
        { id: 'purchases', label: 'المشتريات', icon: <ShoppingCartIcon className="w-6 h-6" /> },
        { id: 'sales', label: 'المبيعات', icon: <BanknotesIcon className="w-6 h-6" /> },
        { id: 'invoices', label: 'الفواتير', icon: <DocumentTextIcon className="w-6 h-6" /> },
        { id: 'vouchers', label: 'إدارة السندات', icon: <ClipboardDocumentCheckIcon className="w-6 h-6" /> },
        { id: 'accounts', label: 'الحسابات', icon: <BanknotesIcon className="w-6 h-6" /> },
        { id: 'reports', label: 'التقارير', icon: <ChartBarIcon className="w-6 h-6" /> },
        { id: 'users', label: 'المستخدمون', icon: <UsersIcon className="w-6 h-6" /> },
        { id: 'barcode', label: 'الباركود', icon: <QrCodeIcon className="w-6 h-6" /> },
        { id: 'backup', label: 'النسخ الاحتياطي', icon: <ArrowDownTrayIcon className="w-6 h-6" /> },
        { id: 'settings', label: 'الإعدادات', icon: <Cog6ToothIcon className="w-6 h-6" /> },
    ];

    const visibleItems = currentUser
        ? navItems.filter(item => canAccessPage(currentUser, item.id, roles))
        : navItems;

    return (
        <aside className="w-64 bg-gray-800 p-4 flex flex-col border-l border-gray-700">
            <div className="flex items-center gap-3 mb-8 px-2">
                <CubeIcon className="w-9 h-9 text-indigo-500 shrink-0" />
                <div className="min-w-0">
                    <h1 className="text-lg font-bold text-white leading-tight truncate" title={companyName || 'المخزون'}>
                        {companyName?.trim() || 'المخزون'}
                    </h1>
                    <p className="text-[11px] text-gray-400 truncate">نظام المخازن والمحاسبة</p>
                </div>
            </div>
            <nav className="flex-1 space-y-1.5 overflow-y-auto">
                {visibleItems.map((item) => (
                    <NavLink
                        key={item.id}
                        icon={item.icon}
                        label={item.label}
                        isActive={currentPage === item.id}
                        onClick={() => setCurrentPage(item.id)}
                    />
                ))}
            </nav>
            <div className="mt-auto">
                 <NavLink
                    icon={<ArrowLeftOnRectangleIcon className="w-6 h-6" />}
                    label="تسجيل الخروج"
                    isActive={false}
                    onClick={onLogout}
                />
            </div>
        </aside>
    );
};

export default Sidebar;
