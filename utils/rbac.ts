import type { Permission, Role, User, Warehouse } from '../types.ts';
import { getStoredJson, setStoredValue } from './storageBridge.ts';

export const USERS_STORAGE_KEY = 'erp_users';
export const ROLES_STORAGE_KEY = 'erp_roles';
export const CURRENT_USER_STORAGE_KEY = 'erp_current_user_id';
export const ACTIVE_REPORT_USER_STORAGE_KEY = 'erp_active_report_user_id';

export type PermissionGroupId = 'inventory' | 'commercial' | 'finance' | 'administration';

export interface PermissionMeta {
    id: Permission;
    label: string;
    description: string;
    group: PermissionGroupId;
    groupLabel: string;
}

export const ALL_PERMISSIONS_META: PermissionMeta[] = [
    {
        id: 'view_dashboard',
        label: 'عرض لوحة التحكم',
        description: 'الاطلاع على مؤشرات الأداء والتنبيهات العامة',
        group: 'inventory',
        groupLabel: 'المخزون والمستودعات',
    },
    {
        id: 'manage_items',
        label: 'إدارة الأصناف',
        description: 'إضافة وتعديل وحذف بطاقات الأصناف والأسعار البيعية',
        group: 'inventory',
        groupLabel: 'المخزون والمستودعات',
    },
    {
        id: 'view_item_costs',
        label: 'الاطلاع على التكلفة والربحية',
        description: 'عرض أسعار الشراء وتقييم المخزون بالتكلفة وهواش الربح',
        group: 'inventory',
        groupLabel: 'المخزون والمستودعات',
    },
    {
        id: 'manage_warehouses',
        label: 'إدارة المستودعات',
        description: 'تعريف المخازن والفروع وحالات التشغيل والأرصدة',
        group: 'inventory',
        groupLabel: 'المخزون والمستودعات',
    },
    {
        id: 'manage_transactions',
        label: 'الحركات والتحويلات المخزنية',
        description: 'إصدار أذون الإضافة والصرف والتحويل بين المستودعات',
        group: 'inventory',
        groupLabel: 'المخزون والمستودعات',
    },
    {
        id: 'perform_stocktaking',
        label: 'الجرد والتسويات المخزنية',
        description: 'تنفيذ جلسات الجرد الفعلي واعتماد تسويات الفروق',
        group: 'inventory',
        groupLabel: 'المخزون والمستودعات',
    },
    {
        id: 'manage_barcode',
        label: 'طباعة وتوليد الباركود',
        description: 'تصميم وطباعة ملصقات الباركود للأصناف',
        group: 'inventory',
        groupLabel: 'المخزون والمستودعات',
    },
    {
        id: 'manage_sales',
        label: 'إدارة المبيعات والعملاء',
        description: 'إصدار فواتير المبيعات وإدارة حسابات العملاء',
        group: 'commercial',
        groupLabel: 'المبيعات والمشتريات',
    },
    {
        id: 'manage_purchases',
        label: 'إدارة المشتريات والموردين',
        description: 'إصدار فواتير المشتريات وإدارة حسابات الموردين',
        group: 'commercial',
        groupLabel: 'المبيعات والمشتريات',
    },
    {
        id: 'manage_accounts',
        label: 'الحسابات والقيود العامة',
        description: 'دليل الحسابات واليومية العامة وميزان المراجعة',
        group: 'finance',
        groupLabel: 'المالية والتقارير',
    },
    {
        id: 'manage_vouchers',
        label: 'السندات والخزينة والشيكات',
        description: 'سندات القبض والصرف والتحويل وحافظة الشيكات',
        group: 'finance',
        groupLabel: 'المالية والتقارير',
    },
    {
        id: 'view_reports',
        label: 'مركز التقارير والتحليل',
        description: 'الوصول لمركز التقارير الموحد والتصدير والطباعة',
        group: 'finance',
        groupLabel: 'المالية والتقارير',
    },
    {
        id: 'manage_users',
        label: 'إدارة المستخدمين والصلاحيات',
        description: 'إضافة المستخدمين والأدوار ومراجعة سجل الرقابة',
        group: 'administration',
        groupLabel: 'الإدارة والأمان',
    },
    {
        id: 'manage_backup',
        label: 'النسخ الاحتياطي وتكامل البيانات',
        description: 'الوصول إلى شاشة النسخ الاحتياطي والفحص الهيكلي (توافق مع الصلاحية السابقة)',
        group: 'administration',
        groupLabel: 'الإدارة والأمان',
    },
    {
        id: 'export_backup',
        label: 'تصدير النسخ الاحتياطي',
        description: 'إنشاء نسخة JSON أو ملف SQLite للبيانات التشغيلية',
        group: 'administration',
        groupLabel: 'الإدارة والأمان',
    },
    {
        id: 'restore_backup',
        label: 'استعادة النسخ الاحتياطي',
        description: 'تطبيق نسخة احتياطية على قاعدة البيانات بعد المعاينة',
        group: 'administration',
        groupLabel: 'الإدارة والأمان',
    },
    {
        id: 'export_security_data',
        label: 'تصدير بيانات الأمان',
        description: 'تضمين المستخدمين والأدوار وسجل التدقيق في النسخ الاحتياطي (يتطلب إدارة المستخدمين)',
        group: 'administration',
        groupLabel: 'الإدارة والأمان',
    },
    {
        id: 'manage_settings',
        label: 'إعدادات النظام والطباعة',
        description: 'تهيئة بيانات المنشأة والضريبة والطابعات والتنبيهات',
        group: 'administration',
        groupLabel: 'الإدارة والأمان',
    },
];

export const VALID_PERMISSION_SET = new Set<Permission>(ALL_PERMISSIONS_META.map(p => p.id));

export const DEFAULT_SYSTEM_ROLES: Role[] = [
    {
        id: 'admin',
        name: 'مدير النظام (كامل الصلاحيات)',
        description: 'صلاحيات إدارية وتشغيلية ومالية ورقابية كاملة على جميع وحدات النظام',
        isSystem: true,
        permissions: ALL_PERMISSIONS_META.map(p => p.id),
    },
    {
        id: 'accountant',
        name: 'محاسب مالي',
        description: 'إدارة القيود، دليل الحسابات، السندات، الشيكات، ومراجعة التقارير المالية والتكاليف',
        isSystem: true,
        permissions: [
            'view_dashboard',
            'view_item_costs',
            'manage_purchases',
            'manage_sales',
            'manage_accounts',
            'manage_vouchers',
            'view_reports',
        ],
    },
    {
        id: 'sales',
        name: 'مسؤول مبيعات',
        description: 'إصدار فواتير المبيعات ومتابعة العملاء وتقارير المبيعات دون عرض التكاليف',
        isSystem: true,
        permissions: ['view_dashboard', 'manage_sales', 'view_reports'],
    },
    {
        id: 'warehouse_manager',
        name: 'أمين مخزن',
        description: 'إدارة الأصناف والمستودعات وأذون الصرف والإضافة وجلسات الجرد والباركود',
        isSystem: true,
        permissions: [
            'view_dashboard',
            'manage_items',
            'manage_warehouses',
            'manage_transactions',
            'perform_stocktaking',
            'manage_barcode',
            'view_reports',
        ],
    },
];

export type ErpPageId =
    | 'dashboard'
    | 'items'
    | 'warehouses'
    | 'transactions'
    | 'stocktaking'
    | 'purchases'
    | 'sales'
    | 'invoices'
    | 'vouchers'
    | 'accounts'
    | 'reports'
    | 'users'
    | 'barcode'
    | 'backup'
    | 'settings';

export interface PageAccessRule {
    mode: 'all' | 'any';
    permissions: Permission[];
    label: string;
}

export const PAGE_ACCESS_RULES: Record<ErpPageId, PageAccessRule> = {
    dashboard: { mode: 'all', permissions: ['view_dashboard'], label: 'الرئيسية' },
    items: { mode: 'all', permissions: ['manage_items'], label: 'الأصناف' },
    warehouses: { mode: 'all', permissions: ['manage_warehouses'], label: 'المخازن' },
    transactions: { mode: 'all', permissions: ['manage_transactions'], label: 'الحركات المخزنية' },
    stocktaking: { mode: 'all', permissions: ['perform_stocktaking'], label: 'الجرد' },
    purchases: { mode: 'all', permissions: ['manage_purchases'], label: 'المشتريات' },
    sales: { mode: 'all', permissions: ['manage_sales'], label: 'المبيعات' },
    invoices: { mode: 'any', permissions: ['manage_sales', 'manage_purchases'], label: 'الفواتير' },
    vouchers: { mode: 'all', permissions: ['manage_vouchers'], label: 'إدارة السندات' },
    accounts: { mode: 'all', permissions: ['manage_accounts'], label: 'الحسابات' },
    reports: { mode: 'all', permissions: ['view_reports'], label: 'التقارير' },
    users: { mode: 'all', permissions: ['manage_users'], label: 'المستخدمون' },
    barcode: { mode: 'all', permissions: ['manage_barcode'], label: 'الباركود' },
    backup: { mode: 'any', permissions: ['manage_backup', 'export_backup', 'restore_backup'], label: 'النسخ الاحتياطي' },
    settings: { mode: 'all', permissions: ['manage_settings'], label: 'الإعدادات' },
};

const PAGE_FALLBACK_ORDER: ErpPageId[] = [
    'dashboard',
    'sales',
    'purchases',
    'invoices',
    'vouchers',
    'accounts',
    'items',
    'transactions',
    'warehouses',
    'stocktaking',
    'reports',
    'barcode',
    'users',
    'backup',
    'settings',
];

export function sanitizePermissionsList(perms: unknown): Permission[] {
    if (!Array.isArray(perms)) return [];
    const unique = new Set<Permission>();
    for (const p of perms) {
        if (typeof p === 'string' && VALID_PERMISSION_SET.has(p as Permission)) {
            unique.add(p as Permission);
        }
    }
    return Array.from(unique);
}

export function sanitizeRole(role: Partial<Role>, fallbackIndex = 0): Role {
    const id = typeof role.id === 'string' && role.id.trim() ? role.id.trim() : `role_${fallbackIndex + 1}`;
    const sysDefault = DEFAULT_SYSTEM_ROLES.find(r => r.id === id);
    let perms = sanitizePermissionsList(role.permissions ?? sysDefault?.permissions ?? []);
    if (id === 'admin' && !perms.includes('manage_users')) {
        perms = Array.from(new Set<Permission>([...perms, 'manage_users', 'view_dashboard']));
    }
    return {
        id,
        name: typeof role.name === 'string' && role.name.trim() ? role.name.trim() : sysDefault?.name || id,
        description:
            typeof role.description === 'string' && role.description.trim()
                ? role.description.trim()
                : sysDefault?.description || '',
        isSystem: Boolean(role.isSystem ?? sysDefault?.isSystem),
        permissions: perms,
    };
}

export function mergeWithDefaultRoles(rawRoles: unknown): Role[] {
    const incoming = Array.isArray(rawRoles) ? rawRoles : [];
    const byId = new Map<string, Role>();

    for (const def of DEFAULT_SYSTEM_ROLES) {
        byId.set(def.id, { ...def, permissions: [...def.permissions] });
    }

    incoming.forEach((raw, idx) => {
        if (!raw || typeof raw !== 'object') return;
        const clean = sanitizeRole(raw as Partial<Role>, idx);
        byId.set(clean.id, clean);
    });

    return Array.from(byId.values());
}

export function loadRoles(): Role[] {
    try {
        const parsed = getStoredJson<Role[] | null>(ROLES_STORAGE_KEY, null);
        if (!parsed) return DEFAULT_SYSTEM_ROLES.map(r => ({ ...r, permissions: [...r.permissions] }));
        return mergeWithDefaultRoles(parsed);
    } catch {
        return DEFAULT_SYSTEM_ROLES.map(r => ({ ...r, permissions: [...r.permissions] }));
    }
}

export function saveRoles(roles: Role[]): void {
    setStoredValue(ROLES_STORAGE_KEY, roles);
}

function defaultUsernameForSeed(user: Partial<User>, idx: number, usedLower: Set<string>): string {
    const roleHintMap: Record<string, string> = {
        admin: 'admin',
        accountant: 'accountant',
        sales: 'sales',
        warehouse_manager: 'warehouse',
    };
    const rawCandidate =
        (typeof user.username === 'string' && user.username.trim()) ||
        (idx === 0 && user.roleId === 'admin' ? 'admin' : '') ||
        roleHintMap[user.roleId || ''] ||
        `user${idx + 1}`;

    let candidate = rawCandidate.replace(/\s+/g, '_').toLowerCase();
    if (!usedLower.has(candidate)) {
        usedLower.add(candidate);
        return candidate;
    }
    let counter = 2;
    while (usedLower.has(`${candidate}_${counter}`)) {
        counter += 1;
    }
    const finalUsername = `${candidate}_${counter}`;
    usedLower.add(finalUsername);
    return finalUsername;
}

export function normalizeUsers(rawUsers: User[], roles: Role[] = DEFAULT_SYSTEM_ROLES): User[] {
    const validRoleIds = new Set(roles.map(r => r.id));
    const fallbackRoleId = validRoleIds.has('sales') ? 'sales' : roles[0]?.id || 'admin';
    const usedUsernames = new Set<string>();
    const usedIds = new Set<string>();

    return rawUsers.map((u, idx) => {
        let id = typeof u.id === 'string' && u.id.trim() ? u.id.trim() : `user_${idx + 1}`;
        while (usedIds.has(id)) {
            id = `${id}_${idx + 1}`;
        }
        usedIds.add(id);

        const roleId = validRoleIds.has(u.roleId) ? u.roleId : fallbackRoleId;
        const username = defaultUsernameForSeed(u, idx, usedUsernames);
        const extraPermissions = sanitizePermissionsList(u.extraPermissions);
        const revokedPermissions = sanitizePermissionsList(u.revokedPermissions).filter(
            p => !extraPermissions.includes(p)
        );
        const allowedWarehouseIds = Array.isArray(u.allowedWarehouseIds)
            ? Array.from(new Set(u.allowedWarehouseIds.filter(w => typeof w === 'string' && w.trim())))
            : undefined;

        return {
            ...u,
            id,
            name: typeof u.name === 'string' && u.name.trim() ? u.name.trim() : `مستخدم ${idx + 1}`,
            username,
            roleId,
            isActive: u.isActive !== false,
            extraPermissions: extraPermissions.length > 0 ? extraPermissions : undefined,
            revokedPermissions: revokedPermissions.length > 0 ? revokedPermissions : undefined,
            allowedWarehouseIds: allowedWarehouseIds && allowedWarehouseIds.length > 0 ? allowedWarehouseIds : undefined,
        };
    });
}

export function loadStoredUsers(fallbackUsers: User[] = []): User[] {
    try {
        const parsed = getStoredJson<User[] | null>(USERS_STORAGE_KEY, null);
        if (Array.isArray(parsed) && parsed.length > 0) {
            return normalizeUsers(parsed, loadRoles());
        }
    } catch {
        // Fallback below
    }
    return normalizeUsers(fallbackUsers, loadRoles());
}

export function resolveRoleById(roleId: string, roles: Role[] = DEFAULT_SYSTEM_ROLES): Role {
    const found = roles.find(r => r.id === roleId) || DEFAULT_SYSTEM_ROLES.find(r => r.id === roleId);
    if (found) return found;
    return {
        id: roleId,
        name: roleId || 'دور مخصص',
        permissions: [],
    };
}

export function computeUserEffectivePermissions(user: User | null | undefined, roles: Role[] = DEFAULT_SYSTEM_ROLES): Permission[] {
    if (!user || user.isActive === false) return [];
    const role = resolveRoleById(user.roleId, roles);
    const set = new Set<Permission>(role.permissions);

    if (Array.isArray(user.extraPermissions)) {
        for (const p of user.extraPermissions) {
            if (VALID_PERMISSION_SET.has(p)) set.add(p);
        }
    }
    if (Array.isArray(user.revokedPermissions)) {
        for (const p of user.revokedPermissions) {
            set.delete(p);
        }
    }
    return Array.from(set);
}

export function userHasPermissions(
    user: User | null | undefined,
    required: Permission[],
    roles: Role[] = DEFAULT_SYSTEM_ROLES
): boolean {
    if (!user || user.isActive === false) return false;
    if (required.length === 0) return true;
    const effective = new Set(computeUserEffectivePermissions(user, roles));
    return required.every(p => effective.has(p));
}

export function userHasAnyPermission(
    user: User | null | undefined,
    candidates: Permission[],
    roles: Role[] = DEFAULT_SYSTEM_ROLES
): boolean {
    if (!user || user.isActive === false) return false;
    if (candidates.length === 0) return true;
    const effective = new Set(computeUserEffectivePermissions(user, roles));
    return candidates.some(p => effective.has(p));
}

export const SECURITY_SENSITIVE_STORE_KEYS = ['erp_users', 'erp_roles', 'erp_audit_logs'] as const;

export function isSecuritySensitiveStoreKey(key: string): boolean {
    return (SECURITY_SENSITIVE_STORE_KEYS as readonly string[]).includes(key);
}

/** الصلاحية السابقة manage_backup تبقى صالحة للتصدير والاستعادة حفاظاً على التوافق. */
export function userCanExportBackup(user: User | null | undefined, roles: Role[] = DEFAULT_SYSTEM_ROLES): boolean {
    return userHasAnyPermission(user, ['export_backup', 'manage_backup'], roles);
}

export function userCanRestoreBackup(user: User | null | undefined, roles: Role[] = DEFAULT_SYSTEM_ROLES): boolean {
    return userHasAnyPermission(user, ['restore_backup', 'manage_backup'], roles);
}

/** بيانات الأمان لا تُصدَّر إلا بصلاحية صريحة أو بصلاحية إدارة المستخدمين. */
export function userCanExportSecurityData(user: User | null | undefined, roles: Role[] = DEFAULT_SYSTEM_ROLES): boolean {
    return userHasAnyPermission(user, ['export_security_data', 'manage_users'], roles);
}

export function canAccessPage(
    user: User | null | undefined,
    page: ErpPageId,
    roles: Role[] = DEFAULT_SYSTEM_ROLES
): boolean {
    if (!user || user.isActive === false) return false;
    const rule = PAGE_ACCESS_RULES[page];
    if (!rule) return false;
    return rule.mode === 'any'
        ? userHasAnyPermission(user, rule.permissions, roles)
        : userHasPermissions(user, rule.permissions, roles);
}

export function getDefaultAllowedPage(user: User | null | undefined, roles: Role[] = DEFAULT_SYSTEM_ROLES): ErpPageId {
    for (const page of PAGE_FALLBACK_ORDER) {
        if (canAccessPage(user, page, roles)) {
            return page;
        }
    }
    return 'dashboard';
}

export function getAllowedWarehousesForUser(
    user: User | null | undefined,
    warehouses: Warehouse[]
): Warehouse[] {
    if (!user || !Array.isArray(user.allowedWarehouseIds) || user.allowedWarehouseIds.length === 0) {
        return warehouses;
    }
    const allowed = new Set(user.allowedWarehouseIds);
    return warehouses.filter(w => allowed.has(w.id));
}

export function isUserWarehouseAllowed(user: User | null | undefined, warehouseId: string): boolean {
    if (!user || !Array.isArray(user.allowedWarehouseIds) || user.allowedWarehouseIds.length === 0) {
        return true;
    }
    return user.allowedWarehouseIds.includes(warehouseId);
}

export function countActiveAdmins(users: User[], roles: Role[] = DEFAULT_SYSTEM_ROLES): number {
    return users.filter(u => u.isActive !== false && userHasPermissions(u, ['manage_users'], roles)).length;
}

export function ensureActiveAdminUser(users: User[], roles: Role[] = DEFAULT_SYSTEM_ROLES): User[] {
    const resolvedRoles = mergeWithDefaultRoles(roles);
    const normalized = normalizeUsers(users, resolvedRoles);
    const hasActiveAdmin = normalized.some(
        u => u.isActive !== false && userHasPermissions(u, ['manage_users'], resolvedRoles)
    );
    if (hasActiveAdmin) return normalized;

    const existingAdminIdx = normalized.findIndex(u => u.roleId === 'admin');
    if (existingAdminIdx >= 0) {
        return normalized.map((u, idx) => {
            if (idx !== existingAdminIdx) return u;
            const cleanedRevoked = u.revokedPermissions?.filter(p => p !== 'manage_users');
            return {
                ...u,
                isActive: true,
                revokedPermissions: cleanedRevoked && cleanedRevoked.length > 0 ? cleanedRevoked : undefined,
            };
        });
    }

    const usedUsernames = new Set(normalized.map(u => (u.username || '').toLowerCase()));
    const fallbackUsername = usedUsernames.has('admin') ? `admin_${normalized.length + 1}` : 'admin';
    return [
        {
            id: normalized.some(u => u.id === 'user_1') ? `user_admin_${Date.now()}` : 'user_1',
            name: 'مدير النظام',
            username: fallbackUsername,
            roleId: 'admin',
            isActive: true,
            createdAt: new Date().toISOString(),
        },
        ...normalized,
    ];
}

// Password hashes use PBKDF2-SHA-256 so browser-created hashes can be verified by Node.
const PASSWORD_HASH_ITERATIONS = 310_000;

function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes)
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

async function sha256Hex(input: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(input);
    const subtle = globalThis.crypto?.subtle;
    if (subtle) {
        const digest = await subtle.digest('SHA-256', data);
        return bytesToHex(new Uint8Array(digest));
    }
    throw new Error('واجهة التشفير الآمن غير متوفرة في بيئة التشغيل الحالية.');
}

function generateSaltHex(byteLength = 16): string {
    const buf = new Uint8Array(byteLength);
    if (!globalThis.crypto?.getRandomValues) {
        throw new Error('مولّد الأرقام العشوائية الآمن غير متوفر في بيئة التشغيل الحالية.');
    }
    globalThis.crypto.getRandomValues(buf);
    return bytesToHex(buf);
}

function hexToBytes(hex: string): Uint8Array {
    if (!/^(?:[a-fA-F0-9]{2})+$/.test(hex)) {
        throw new Error('صيغة قيمة التحقق غير صالحة.');
    }
    return new Uint8Array(hex.match(/.{2}/g)!.map(byte => parseInt(byte, 16)));
}

async function derivePasswordHash(plainPassword: string, saltHex: string, iterations: number): Promise<string> {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
        throw new Error('واجهة التشفير الآمن غير متوفرة في بيئة التشغيل الحالية.');
    }
    const key = await subtle.importKey(
        'raw',
        new TextEncoder().encode(plainPassword),
        'PBKDF2',
        false,
        ['deriveBits']
    );
    const bits = await subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: hexToBytes(saltHex), iterations },
        key,
        256
    );
    return bytesToHex(new Uint8Array(bits));
}

export async function hashPassword(plainPassword: string): Promise<string> {
    const salt = generateSaltHex(16);
    const hash = await derivePasswordHash(plainPassword, salt, PASSWORD_HASH_ITERATIONS);
    return `erp_v2$${PASSWORD_HASH_ITERATIONS}$${salt}$${hash}`;
}

export async function verifyPassword(plainPassword: string, storedHash: string): Promise<boolean> {
    if (!storedHash || typeof storedHash !== 'string') return false;
    const parts = storedHash.split('$');
    if (parts[0] === 'erp_v1' && parts.length === 3) {
        const [, salt, expectedHex] = parts;
        if (!salt || !/^[a-fA-F0-9]{64}$/.test(expectedHex || '')) return false;
        const computedHex = await sha256Hex(`${salt}:${plainPassword}`);
        return timingSafeStringEqual(computedHex, expectedHex);
    }
    if (parts.length !== 4 || parts[0] !== 'erp_v2') return false;
    const iterations = Number(parts[1]);
    const [, , salt, expectedHex] = parts;
    if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 1_000_000) return false;
    if (!salt || !/^[a-fA-F0-9]{32}$/.test(salt) || !/^[a-fA-F0-9]{64}$/.test(expectedHex || '')) {
        return false;
    }
    const computedHex = await derivePasswordHash(plainPassword, salt, iterations);
    return timingSafeStringEqual(computedHex, expectedHex);
}

function timingSafeStringEqual(computedHex: string, expectedHex: string): boolean {
    if (computedHex.length !== expectedHex.length) return false;
    let diff = 0;
    for (let i = 0; i < computedHex.length; i += 1) {
        diff |= computedHex.charCodeAt(i) ^ expectedHex.charCodeAt(i);
    }
    return diff === 0;
}

export interface AuthAttemptResult {
    ok: boolean;
    user?: User;
    upgradedPasswordHash?: string;
    error?: string;
    reasonCode?: 'empty' | 'not_found' | 'disabled' | 'no_password' | 'invalid_password';
}

export async function authenticateUser(params: {
    users: User[];
    roles: Role[];
    username: string;
    password: string;
}): Promise<AuthAttemptResult> {
    const { users, roles, username, password } = params;
    const normalizedInput = username.trim().toLowerCase();

    if (!normalizedInput || !password) {
        return {
            ok: false,
            error: 'يرجى إدخال اسم المستخدم وكلمة المرور.',
            reasonCode: 'empty',
        };
    }

    const normalizedUsers = normalizeUsers(users, roles);
    const matched = normalizedUsers.find(
        u => (u.username || '').trim().toLowerCase() === normalizedInput
    );

    if (!matched) {
        return {
            ok: false,
            error: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
            reasonCode: 'not_found',
        };
    }

    if (matched.isActive === false) {
        return {
            ok: false,
            user: matched,
            error: 'هذا الحساب موقوف حالياً. يرجى مراجعة مدير النظام لتفعيله.',
            reasonCode: 'disabled',
        };
    }

    if (matched.passwordHash) {
        const valid = await verifyPassword(password, matched.passwordHash);
        if (!valid) {
            return {
                ok: false,
                user: matched,
                error: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
                reasonCode: 'invalid_password',
            };
        }
        return { ok: true, user: matched };
    }

    return {
        ok: false,
        user: matched,
        error: 'لم يتم تعيين كلمة مرور لهذا الحساب بعد. يرجى تعيينها من شاشة إدارة المستخدمين.',
        reasonCode: 'no_password',
    };
}
