import React, { useMemo, useState } from 'react';
import type {
    AuditLogEntry,
    Permission,
    Role,
    Transaction,
    User,
    Voucher,
    Warehouse,
} from '../types.ts';
import Modal, { ConfirmModal } from './ui/Modal.tsx';
import {
    ALL_PERMISSIONS_META,
    computeUserEffectivePermissions,
    countActiveAdmins,
    DEFAULT_SYSTEM_ROLES,
    hashPassword,
    loadRoles,
    resolveRoleById,
    sanitizeRole,
    userHasPermissions,
} from '../utils/rbac.ts';
import { appendAuditLog, loadAuditLogs } from '../utils/reportsCatalog.ts';
import { formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import { exportTableToXlsx } from '../utils/excelExport.ts';
import {
    ArrowDownTrayIcon,
    ArrowPathIcon,
    ArrowsRightLeftIcon,
    CheckCircleIcon,
    Cog6ToothIcon,
    MagnifyingGlassIcon,
    PencilIcon,
    PlusIcon,
    TrashIcon,
    UserIcon,
    UsersIcon,
} from './icons/Icons.tsx';

interface UsersProps {
    users: User[];
    setUsers: React.Dispatch<React.SetStateAction<User[]>>;
    roles?: Role[];
    setRoles?: React.Dispatch<React.SetStateAction<Role[]>>;
    warehouses?: Warehouse[];
    transactions?: Transaction[];
    vouchers?: Voucher[];
    currentUser?: User | null;
    onSwitchSessionUser?: (user: User) => void;
}

type UsersTab = 'users' | 'roles' | 'audit';
type StatusFilter = 'all' | 'active' | 'inactive';

const PERMISSION_GROUPS: { id: 'inventory' | 'commercial' | 'finance' | 'administration'; label: string }[] = [
    { id: 'inventory', label: 'المخزون والمستودعات' },
    { id: 'commercial', label: 'المبيعات والمشتريات' },
    { id: 'finance', label: 'المالية والتقارير' },
    { id: 'administration', label: 'الإدارة والأمان' },
];

function formatDateTimeArabic(iso?: string): string {
    if (!iso) return 'لم يسجل دخول بعد';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return toArabicDigits(iso);
    return toArabicDigits(
        d.toLocaleString('ar-EG-u-nu-arab', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
        })
    );
}

const Users: React.FC<UsersProps> = ({
    users,
    setUsers,
    roles: externalRoles,
    setRoles: setExternalRoles,
    warehouses = [],
    transactions = [],
    vouchers = [],
    currentUser = null,
    onSwitchSessionUser,
}) => {
    const [fallbackRoles, setFallbackRoles] = useState<Role[]>(() => loadRoles());
    const roles = externalRoles && externalRoles.length > 0 ? externalRoles : fallbackRoles;
    const updateRoles = (updater: Role[] | ((prev: Role[]) => Role[])) => {
        if (setExternalRoles) {
            setExternalRoles(updater);
        } else {
            setFallbackRoles(updater);
        }
    };

    const [activeTab, setActiveTab] = useState<UsersTab>('users');
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(() => loadAuditLogs());

    // Search & filter in Users tab
    const [searchQuery, setSearchQuery] = useState('');
    const [roleFilter, setRoleFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

    // Audit filters
    const [auditSearch, setAuditSearch] = useState('');
    const [auditStatusFilter, setAuditStatusFilter] = useState<'all' | 'نجاح' | 'مرفوض_صلاحيات' | 'تنبيه'>('all');

    // User Add / Edit Modal
    const [isUserModalOpen, setIsUserModalOpen] = useState(false);
    const [editingUser, setEditingUser] = useState<User | null>(null);
    const [formName, setFormName] = useState('');
    const [formUsername, setFormUsername] = useState('');
    const [formEmail, setFormEmail] = useState('');
    const [formPhone, setFormPhone] = useState('');
    const [formRoleId, setFormRoleId] = useState('accountant');
    const [formPassword, setFormPassword] = useState('');
    const [formPasswordConfirm, setFormPasswordConfirm] = useState('');
    const [formIsActive, setFormIsActive] = useState(true);
    const [formScopeAllWarehouses, setFormScopeAllWarehouses] = useState(true);
    const [formAllowedWarehouseIds, setFormAllowedWarehouseIds] = useState<string[]>([]);
    const [formExtraPerms, setFormExtraPerms] = useState<Permission[]>([]);
    const [formRevokedPerms, setFormRevokedPerms] = useState<Permission[]>([]);
    const [formNotes, setFormNotes] = useState('');
    const [userFormError, setUserFormError] = useState('');
    const [isSavingUser, setIsSavingUser] = useState(false);

    // Quick Password Reset Modal
    const [resetPwdUser, setResetPwdUser] = useState<User | null>(null);
    const [newPwd, setNewPwd] = useState('');
    const [newPwdConfirm, setNewPwdConfirm] = useState('');
    const [resetPwdError, setResetPwdError] = useState('');
    const [isResettingPwd, setIsResettingPwd] = useState(false);

    // Delete User ConfirmModal
    const [deletingUser, setDeletingUser] = useState<User | null>(null);

    // Role Add / Edit Modal
    const [isRoleModalOpen, setIsRoleModalOpen] = useState(false);
    const [editingRole, setEditingRole] = useState<Role | null>(null);
    const [roleName, setRoleName] = useState('');
    const [roleDesc, setRoleDesc] = useState('');
    const [rolePerms, setRolePerms] = useState<Permission[]>(['view_dashboard']);
    const [roleFormError, setRoleFormError] = useState('');
    const [deletingRole, setDeletingRole] = useState<Role | null>(null);

    const showStatus = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 5000);
    };

    const recordAudit = (action: string, details: string, status: AuditLogEntry['status'] = 'نجاح', documentRef?: string) => {
        const actor = currentUser || users[0] || { id: 'user_1', name: 'مدير النظام', roleId: 'admin' };
        const next = appendAuditLog({
            userId: actor.id,
            userName: actor.name,
            roleId: actor.roleId,
            action,
            domain: 'المستخدمون والصلاحيات',
            documentRef,
            status,
            details,
        });
        setAuditLogs(next);
    };

    const activeAdminsCount = useMemo(() => countActiveAdmins(users, roles), [users, roles]);
    const warehouseNameMap = useMemo(() => new Map(warehouses.map(w => [w.id, w.name])), [warehouses]);

    // Operational document metrics per user (from actual ERP transactions + vouchers)
    const userActivityCounts = useMemo(() => {
        const map = new Map<string, { txCount: number; voucherCount: number }>();
        for (const u of users) {
            const keyName = u.name.trim().toLowerCase();
            const txCount = transactions.filter(t => (t.performedBy || '').trim().toLowerCase() === keyName).length;
            const voucherCount = vouchers.filter(v => (v.performedBy || '').trim().toLowerCase() === keyName).length;
            map.set(u.id, { txCount, voucherCount });
        }
        return map;
    }, [users, transactions, vouchers]);

    const kpis = useMemo(() => {
        const activeCount = users.filter(u => u.isActive !== false).length;
        const inactiveCount = users.length - activeCount;
        const scopedCount = users.filter(
            u =>
                (u.allowedWarehouseIds && u.allowedWarehouseIds.length > 0) ||
                (u.extraPermissions && u.extraPermissions.length > 0) ||
                (u.revokedPermissions && u.revokedPermissions.length > 0)
        ).length;
        return {
            totalUsers: users.length,
            activeCount,
            inactiveCount,
            rolesCount: roles.length,
            scopedCount,
            auditCount: auditLogs.length,
        };
    }, [users, roles, auditLogs]);

    const filteredUsers = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return users.filter(u => {
            if (roleFilter !== 'all' && u.roleId !== roleFilter) return false;
            const isActive = u.isActive !== false;
            if (statusFilter === 'active' && !isActive) return false;
            if (statusFilter === 'inactive' && isActive) return false;
            if (!q) return true;
            const roleName = resolveRoleById(u.roleId, roles).name.toLowerCase();
            return (
                u.name.toLowerCase().includes(q) ||
                (u.username || '').toLowerCase().includes(q) ||
                (u.email || '').toLowerCase().includes(q) ||
                (u.phone || '').toLowerCase().includes(q) ||
                roleName.includes(q)
            );
        });
    }, [users, roles, searchQuery, roleFilter, statusFilter]);

    const filteredAuditLogs = useMemo(() => {
        const q = auditSearch.trim().toLowerCase();
        return auditLogs.filter(entry => {
            if (auditStatusFilter !== 'all' && entry.status !== auditStatusFilter) return false;
            if (!q) return true;
            return (
                entry.userName.toLowerCase().includes(q) ||
                entry.action.toLowerCase().includes(q) ||
                entry.domain.toLowerCase().includes(q) ||
                entry.details.toLowerCase().includes(q) ||
                (entry.documentRef || '').toLowerCase().includes(q)
            );
        });
    }, [auditLogs, auditSearch, auditStatusFilter]);

    // --- User CRUD Handlers ---
    const openCreateUserModal = () => {
        setEditingUser(null);
        setFormName('');
        setFormUsername('');
        setFormEmail('');
        setFormPhone('');
        setFormRoleId(roles.find(r => r.id === 'accountant')?.id || roles[0]?.id || 'admin');
        setFormPassword('');
        setFormPasswordConfirm('');
        setFormIsActive(true);
        setFormScopeAllWarehouses(true);
        setFormAllowedWarehouseIds([]);
        setFormExtraPerms([]);
        setFormRevokedPerms([]);
        setFormNotes('');
        setUserFormError('');
        setIsUserModalOpen(true);
    };

    const openEditUserModal = (user: User) => {
        setEditingUser(user);
        setFormName(user.name);
        setFormUsername(user.username || '');
        setFormEmail(user.email || '');
        setFormPhone(user.phone || '');
        setFormRoleId(user.roleId);
        setFormPassword('');
        setFormPasswordConfirm('');
        setFormIsActive(user.isActive !== false);
        const hasWarehouseScope = Array.isArray(user.allowedWarehouseIds) && user.allowedWarehouseIds.length > 0;
        setFormScopeAllWarehouses(!hasWarehouseScope);
        setFormAllowedWarehouseIds(hasWarehouseScope ? [...user.allowedWarehouseIds!] : []);
        setFormExtraPerms([...(user.extraPermissions || [])]);
        setFormRevokedPerms([...(user.revokedPermissions || [])]);
        setFormNotes(user.notes || '');
        setUserFormError('');
        setIsUserModalOpen(true);
    };

    const selectedFormRole = useMemo(() => resolveRoleById(formRoleId, roles), [formRoleId, roles]);

    const formEffectivePermissions = useMemo(() => {
        const set = new Set<Permission>(selectedFormRole.permissions);
        formExtraPerms.forEach(p => set.add(p));
        formRevokedPerms.forEach(p => set.delete(p));
        return set;
    }, [selectedFormRole, formExtraPerms, formRevokedPerms]);

    const toggleFormUserPermission = (perm: Permission) => {
        const inRole = selectedFormRole.permissions.includes(perm);
        const isCurrentlyEffective = formEffectivePermissions.has(perm);

        if (isCurrentlyEffective) {
            // Turn OFF
            if (inRole) {
                setFormRevokedPerms(prev => (prev.includes(perm) ? prev : [...prev, perm]));
            }
            setFormExtraPerms(prev => prev.filter(p => p !== perm));
        } else {
            // Turn ON
            if (!inRole) {
                setFormExtraPerms(prev => (prev.includes(perm) ? prev : [...prev, perm]));
            }
            setFormRevokedPerms(prev => prev.filter(p => p !== perm));
        }
    };

    const handleSaveUser = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmedName = formName.trim();
        const normalizedUsername = formUsername.trim().replace(/\s+/g, '_').toLowerCase();

        if (!trimmedName) {
            setUserFormError('يرجى إدخال الاسم الكامل للمستخدم.');
            return;
        }
        if (!normalizedUsername || normalizedUsername.length < 3) {
            setUserFormError('يرجى إدخال اسم دخول صالح (٣ أحرف على الأقل بدون مسافات).');
            return;
        }
        const duplicateUser = users.find(
            u => (u.username || '').trim().toLowerCase() === normalizedUsername && u.id !== editingUser?.id
        );
        if (duplicateUser) {
            setUserFormError(`اسم الدخول "${normalizedUsername}" مستخدم بالفعل للحساب "${duplicateUser.name}".`);
            return;
        }
        if (formEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formEmail.trim())) {
            setUserFormError('صيغة البريد الإلكتروني غير صحيحة.');
            return;
        }
        if (!formScopeAllWarehouses && formAllowedWarehouseIds.length === 0) {
            setUserFormError('عند تقييد المستودعات يجب اختيار مستودع واحد على الأقل.');
            return;
        }

        // Password validation: required on create (or when legacy user has no password yet if filled, or always required on create)
        if (!editingUser && formPassword.length < 12) {
            setUserFormError('يرجى تعيين كلمة مرور لا تقل عن ١٢ حرفاً للحساب الجديد.');
            return;
        }
        if (formPassword && formPassword.length < 12) {
            setUserFormError('يجب ألا تقل كلمة المرور الجديدة عن ١٢ حرفاً.');
            return;
        }
        if (formPassword !== formPasswordConfirm) {
            setUserFormError('كلمة المرور وتأكيد كلمة المرور غير متطابقتين.');
            return;
        }

        // Self-lockout & last active admin protection
        if (editingUser) {
            if (currentUser && editingUser.id === currentUser.id) {
                if (!formIsActive) {
                    setUserFormError('لا يمكنك إيقاف حسابك أثناء تسجيل الدخول به.');
                    return;
                }
                if (!formEffectivePermissions.has('manage_users')) {
                    setUserFormError('لا يمكنك سحب صلاحية إدارة المستخدمين من جلستك الحالية.');
                    return;
                }
            }
            const wasActiveAdmin =
                editingUser.isActive !== false && userHasPermissions(editingUser, ['manage_users'], roles);
            const willHaveAdmin =
                formIsActive &&
                formEffectivePermissions.has('manage_users');
            if (wasActiveAdmin && !willHaveAdmin && activeAdminsCount <= 1) {
                setUserFormError('لا يمكن سحب صلاحية الإدارة أو إيقاف آخر مدير نظام نشط.');
                return;
            }
        }

        setIsSavingUser(true);
        try {
            const passwordHash = formPassword
                ? await hashPassword(formPassword)
                : editingUser?.passwordHash;

            const rolePermsSet = new Set(selectedFormRole.permissions);
            const cleanExtra = formExtraPerms.filter(p => !rolePermsSet.has(p));
            const cleanRevoked = formRevokedPerms.filter(p => rolePermsSet.has(p));

            const payload: User = {
                id: editingUser ? editingUser.id : `user_${Date.now()}`,
                name: trimmedName,
                username: normalizedUsername,
                email: formEmail.trim() || undefined,
                phone: formPhone.trim() || undefined,
                roleId: formRoleId,
                isActive: formIsActive,
                passwordHash,
                allowedWarehouseIds: formScopeAllWarehouses ? undefined : formAllowedWarehouseIds,
                extraPermissions: cleanExtra.length > 0 ? cleanExtra : undefined,
                revokedPermissions: cleanRevoked.length > 0 ? cleanRevoked : undefined,
                notes: formNotes.trim() || undefined,
                createdAt: editingUser?.createdAt || new Date().toISOString(),
                lastLoginAt: editingUser?.lastLoginAt,
            };

            if (editingUser) {
                setUsers(prev => prev.map(u => (u.id === editingUser.id ? payload : u)));
                recordAudit(
                    'تعديل مستخدم وصلاحياته',
                    `تحديث بيانات "${payload.name}" (${payload.username}) · الدور: ${selectedFormRole.name}`,
                    'نجاح',
                    payload.username
                );
                showStatus('success', `تم تحديث بيانات وصلاحيات "${payload.name}" بنجاح.`);
            } else {
                setUsers(prev => [...prev, payload]);
                recordAudit(
                    'إضافة مستخدم جديد',
                    `إنشاء حساب "${payload.name}" (${payload.username}) بدور ${selectedFormRole.name}`,
                    'نجاح',
                    payload.username
                );
                showStatus('success', `تمت إضافة المستخدم "${payload.name}" (${normalizedUsername}) وتشفير كلمة المرور بنجاح.`);
            }

            setIsUserModalOpen(false);
        } catch (err) {
            setUserFormError(err instanceof Error ? err.message : 'تعذر حفظ بيانات المستخدم.');
        } finally {
            setIsSavingUser(false);
        }
    };

    const handleToggleUserStatus = (user: User) => {
        const nextActive = user.isActive === false;
        if (!nextActive) {
            if (currentUser && user.id === currentUser.id) {
                showStatus('error', 'لا يمكنك إيقاف حسابك أثناء تسجيل الدخول به.');
                return;
            }
            if (userHasPermissions(user, ['manage_users'], roles) && activeAdminsCount <= 1) {
                showStatus('error', 'لا يمكن إيقاف آخر مدير نظام نشط.');
                return;
            }
        }
        setUsers(prev => prev.map(u => (u.id === user.id ? { ...u, isActive: nextActive } : u)));
        recordAudit(
            nextActive ? 'تفعيل حساب مستخدم' : 'إيقاف حساب مستخدم',
            `${nextActive ? 'تفعيل' : 'إيقاف'} الحساب "${user.name}" (${user.username || user.id})`,
            'نجاح',
            user.username || user.id
        );
        showStatus('success', nextActive ? `تم تفعيل حساب "${user.name}".` : `تم إيقاف حساب "${user.name}" ومنع تسجيل دخوله.`);
    };

    const handleRequestDeleteUser = (user: User) => {
        if (currentUser && user.id === currentUser.id) {
            showStatus('error', 'لا يمكنك حذف المستخدم الذي سجلت الدخول به حالياً.');
            return;
        }
        if (user.isActive !== false && userHasPermissions(user, ['manage_users'], roles) && activeAdminsCount <= 1) {
            showStatus('error', 'لا يمكن حذف آخر مدير نظام نشط في النظام.');
            return;
        }
        setDeletingUser(user);
    };

    const handleConfirmDeleteUser = () => {
        if (!deletingUser) return;
        const target = deletingUser;
        setUsers(prev => prev.filter(u => u.id !== target.id));
        setDeletingUser(null);
        recordAudit(
            'حذف مستخدم',
            `حذف الحساب "${target.name}" (${target.username || target.id})`,
            'تنبيه',
            target.username || target.id
        );
        showStatus('success', `تم حذف المستخدم "${target.name}" من النظام.`);
    };

    const openResetPasswordModal = (user: User) => {
        setResetPwdUser(user);
        setNewPwd('');
        setNewPwdConfirm('');
        setResetPwdError('');
    };

    const handleConfirmResetPassword = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!resetPwdUser) return;
        if (newPwd.length < 12) {
            setResetPwdError('يجب ألا تقل كلمة المرور الجديدة عن ١٢ حرفاً.');
            return;
        }
        if (newPwd !== newPwdConfirm) {
            setResetPwdError('كلمتا المرور غير متطابقتين.');
            return;
        }
        setIsResettingPwd(true);
        try {
            const passwordHash = await hashPassword(newPwd);
            setUsers(prev => prev.map(u => (u.id === resetPwdUser.id ? { ...u, passwordHash } : u)));
            recordAudit(
                'تحديث كلمة المرور',
                `إعادة تعيين كلمة مرور الحساب "${resetPwdUser.name}" (${resetPwdUser.username || resetPwdUser.id})`,
                'نجاح',
                resetPwdUser.username || resetPwdUser.id
            );
            showStatus('success', `تم تحديث كلمة مرور "${resetPwdUser.name}" بنجاح.`);
            setResetPwdUser(null);
        } catch (err) {
            setResetPwdError(err instanceof Error ? err.message : 'تعذر تشفير كلمة المرور.');
        } finally {
            setIsResettingPwd(false);
        }
    };

    // --- Role Matrix & Custom Role CRUD ---
    const handleToggleMatrixPermission = (role: Role, perm: Permission) => {
        if (role.id === 'admin' && (perm === 'manage_users' || perm === 'view_dashboard')) {
            showStatus('error', 'لا يمكن إزالة صلاحية إدارة المستخدمين أو لوحة التحكم عن دور مدير النظام.');
            return;
        }
        const exists = role.permissions.includes(perm);
        const nextPerms = exists
            ? role.permissions.filter(p => p !== perm)
            : [...role.permissions, perm];
        const updatedRole = sanitizeRole({ ...role, permissions: nextPerms });
        updateRoles(prev => prev.map(r => (r.id === role.id ? updatedRole : r)));
        const permLabel = ALL_PERMISSIONS_META.find(m => m.id === perm)?.label || perm;
        recordAudit(
            exists ? 'سحب صلاحية من دور' : 'منح صلاحية لدور',
            `${exists ? 'سحب' : 'منح'} "${permLabel}" في دور "${role.name}"`,
            'نجاح',
            role.id
        );
    };

    const openCreateRoleModal = (cloneFrom?: Role) => {
        setEditingRole(null);
        setRoleName(cloneFrom ? `${cloneFrom.name} - مخصص` : '');
        setRoleDesc(cloneFrom?.description || '');
        setRolePerms(cloneFrom ? [...cloneFrom.permissions] : ['view_dashboard']);
        setRoleFormError('');
        setIsRoleModalOpen(true);
    };

    const openEditRoleModal = (role: Role) => {
        setEditingRole(role);
        setRoleName(role.name);
        setRoleDesc(role.description || '');
        setRolePerms([...role.permissions]);
        setRoleFormError('');
        setIsRoleModalOpen(true);
    };

    const handleSaveRole = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = roleName.trim();
        if (!trimmed) {
            setRoleFormError('يرجى إدخال اسم الدور الوظيفي.');
            return;
        }
        if (rolePerms.length === 0) {
            setRoleFormError('يجب تحديد صلاحية واحدة على الأقل للدور.');
            return;
        }

        if (editingRole) {
            const clean = sanitizeRole({
                ...editingRole,
                name: trimmed,
                description: roleDesc.trim(),
                permissions: rolePerms,
            });
            updateRoles(prev => prev.map(r => (r.id === editingRole.id ? clean : r)));
            recordAudit('تعديل دور وظيفي', `تحديث الدور "${clean.name}" (${clean.permissions.length} صلاحية)`, 'نجاح', clean.id);
            showStatus('success', `تم تحديث الدور "${clean.name}" بنجاح.`);
        } else {
            const newId = `role_${Date.now()}`;
            const clean = sanitizeRole({
                id: newId,
                name: trimmed,
                description: roleDesc.trim(),
                isSystem: false,
                permissions: rolePerms,
            });
            updateRoles(prev => [...prev, clean]);
            recordAudit('إنشاء دور مخصص', `إضافة الدور "${clean.name}" (${clean.permissions.length} صلاحية)`, 'نجاح', clean.id);
            showStatus('success', `تم إنشاء الدور الوظيفي "${clean.name}" بنجاح.`);
        }
        setIsRoleModalOpen(false);
    };

    const handleRequestDeleteRole = (role: Role) => {
        if (role.isSystem || DEFAULT_SYSTEM_ROLES.some(r => r.id === role.id)) {
            showStatus('error', 'لا يمكن حذف الأدوار الأساسية للنظام، ويمكنك تعديل صلاحياتها من المصفوفة.');
            return;
        }
        const assignedCount = users.filter(u => u.roleId === role.id).length;
        if (assignedCount > 0) {
            showStatus(
                'error',
                `لا يمكن حذف الدور "${role.name}" لارتباطه بـ ${formatArabicNumber(assignedCount)} مستخدم. أعد تعيين أدوارهم أولاً.`
            );
            return;
        }
        setDeletingRole(role);
    };

    const handleConfirmDeleteRole = () => {
        if (!deletingRole) return;
        const target = deletingRole;
        updateRoles(prev => prev.filter(r => r.id !== target.id));
        setDeletingRole(null);
        recordAudit('حذف دور مخصص', `حذف الدور الوظيفي "${target.name}"`, 'تنبيه', target.id);
        showStatus('success', `تم حذف الدور "${target.name}" بنجاح.`);
    };

    const handleExportAuditCsv = () => {
        const headers = ['التاريخ والوقت', 'المستخدم', 'الدور', 'الإجراء', 'النطاق', 'المرجع', 'الحالة', 'التفاصيل'];
        const rows = filteredAuditLogs.map(entry =>
            [
                `"${formatDateTimeArabic(entry.timestamp)}"`,
                `"${entry.userName.replace(/"/g, '""')}"`,
                `"${resolveRoleById(entry.roleId, roles).name.replace(/"/g, '""')}"`,
                `"${entry.action.replace(/"/g, '""')}"`,
                `"${entry.domain.replace(/"/g, '""')}"`,
                `"${(entry.documentRef || '').replace(/"/g, '""')}"`,
                `"${entry.status}"`,
                `"${entry.details.replace(/"/g, '""')}"`,
            ].join(',')
        );
        const blob = new Blob(['\uFEFF' + [headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `erp_audit_log_${new Date().toISOString().split('T')[0]}.csv`;
        link.click();
        URL.revokeObjectURL(url);
        showStatus('success', `تم تصدير ${formatArabicNumber(filteredAuditLogs.length)} سجل رقابي إلى CSV.`);
    };

    const handleExportAuditExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        const rows = filteredAuditLogs.map(entry => [
            formatDateTimeArabic(entry.timestamp),
            entry.userName,
            resolveRoleById(entry.roleId, roles).name,
            entry.action,
            entry.domain,
            entry.documentRef || '',
            entry.status,
            entry.details,
        ]);
        exportTableToXlsx({
            fileName: `erp_audit_log_${todayStr}`,
            sheetName: 'سجل الرقابة',
            title: 'سجل الرقابة والتدقيق الأمني',
            subtitle: `تاريخ التصدير: ${todayStr} · عدد السجلات: ${filteredAuditLogs.length}`,
            headers: ['التاريخ والوقت', 'المستخدم', 'الدور', 'الإجراء', 'النطاق', 'المرجع', 'الحالة', 'التفاصيل'],
            rows,
        });
        showStatus('success', `تم تصدير ${formatArabicNumber(filteredAuditLogs.length)} سجل رقابي إلى Excel (.xlsx).`);
    };

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white flex items-center gap-2.5">
                        <UsersIcon className="w-8 h-8 text-indigo-400" />
                        إدارة المستخدمين والأدوار والصلاحيات
                    </h2>
                    <p className="text-gray-400 text-sm mt-1">
                        إدارة الحسابات، كلمات المرور المشفرة، مصفوفة الصلاحيات الموحدة، نطاق المستودعات، وسجل الرقابة الفعلي
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => openCreateRoleModal()}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-gray-700 font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <Cog6ToothIcon className="w-4 h-4" />
                        إنشاء دور مخصص
                    </button>
                    <button
                        type="button"
                        onClick={openCreateUserModal}
                        className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors shadow-lg text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-5 h-5" />
                        إضافة مستخدم جديد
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

            {/* KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي حسابات النظام</p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatArabicNumber(kpis.totalUsers)}
                    </p>
                    <p className="text-xs text-gray-400 mt-1">
                        <span className="text-emerald-400 font-semibold">{formatArabicNumber(kpis.activeCount)} نشط</span>
                        {' · '}
                        <span className={kpis.inactiveCount > 0 ? 'text-amber-400' : 'text-gray-500'}>
                            {formatArabicNumber(kpis.inactiveCount)} موقوف
                        </span>
                    </p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">الأدوار الوظيفية المعتمدة</p>
                    <p className="text-2xl font-bold text-indigo-400 font-mono tabular-nums mt-2">
                        {formatArabicNumber(kpis.rolesCount)}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">
                        {formatArabicNumber(activeAdminsCount)} مدير نظام نشط بصلاحية كاملة
                    </p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">حسابات بصلاحيات أو فروع مخصصة</p>
                    <p className="text-2xl font-bold text-sky-400 font-mono tabular-nums mt-2">
                        {formatArabicNumber(kpis.scopedCount)}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">
                        مقيدة بمستودعات محددة أو استثناءات صلاحيات
                    </p>
                </div>

                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">أحداث سجل الرقابة المسجلة</p>
                    <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                        {formatArabicNumber(kpis.auditCount)}
                    </p>
                    <p className="text-xs text-gray-500 mt-1">توثيق الدخول والعمليات ومحاولات التجاوز</p>
                </div>
            </div>

            {/* Navigation Tabs */}
            <div className="bg-gray-800/90 border border-gray-700/70 rounded-xl p-1.5 inline-flex flex-wrap gap-1.5">
                <button
                    type="button"
                    onClick={() => setActiveTab('users')}
                    className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        activeTab === 'users'
                            ? 'bg-indigo-600 text-white shadow'
                            : 'text-gray-300 hover:bg-gray-700/70'
                    }`}
                >
                    المستخدمون ({formatArabicNumber(users.length)})
                </button>
                <button
                    type="button"
                    onClick={() => setActiveTab('roles')}
                    className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        activeTab === 'roles'
                            ? 'bg-indigo-600 text-white shadow'
                            : 'text-gray-300 hover:bg-gray-700/70'
                    }`}
                >
                    الأدوار ومصفوفة الصلاحيات ({formatArabicNumber(roles.length)})
                </button>
                <button
                    type="button"
                    onClick={() => {
                        setAuditLogs(loadAuditLogs());
                        setActiveTab('audit');
                    }}
                    className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        activeTab === 'audit'
                            ? 'bg-indigo-600 text-white shadow'
                            : 'text-gray-300 hover:bg-gray-700/70'
                    }`}
                >
                    سجل الرقابة ونشاط المستخدمين ({formatArabicNumber(auditLogs.length)})
                </button>
            </div>

            {/* TAB 1: USERS DIRECTORY */}
            {activeTab === 'users' && (
                <div className="space-y-4">
                    {/* Search & Filter Toolbar */}
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                        <div className="md:col-span-6 relative">
                            <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                placeholder="ابحث بالاسم، اسم الدخول، البريد، الهاتف أو الدور..."
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                        <div className="md:col-span-3">
                            <select
                                value={roleFilter}
                                onChange={e => setRoleFilter(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                aria-label="تصفية حسب الدور الوظيفي"
                            >
                                <option value="all">كل الأدوار الوظيفية</option>
                                {roles.map(r => (
                                    <option key={r.id} value={r.id}>
                                        {r.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="md:col-span-3">
                            <select
                                value={statusFilter}
                                onChange={e => setStatusFilter(e.target.value as StatusFilter)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                aria-label="تصفية حسب حالة الحساب"
                            >
                                <option value="all">كل الحالات</option>
                                <option value="active">الحسابات النشطة فقط</option>
                                <option value="inactive">الحسابات الموقوفة فقط</option>
                            </select>
                        </div>
                    </div>

                    {/* Users Table */}
                    <div className="bg-gray-800/90 rounded-xl shadow-lg overflow-hidden border border-gray-700/70">
                        <div className="overflow-x-auto">
                            <table className="w-full text-right text-sm">
                                <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                                    <tr>
                                        <th className="py-3.5 px-4 font-medium">المستخدم وبيانات التواصل</th>
                                        <th className="py-3.5 px-4 font-medium">اسم الدخول</th>
                                        <th className="py-3.5 px-4 font-medium">الدور والصلاحيات ونطاق المستودعات</th>
                                        <th className="py-3.5 px-4 font-medium text-center">الحالة وآخر دخول</th>
                                        <th className="py-3.5 px-4 font-medium text-center">الإجراءات</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700/70">
                                    {filteredUsers.map(user => {
                                        const role = resolveRoleById(user.roleId, roles);
                                        const effectivePerms = computeUserEffectivePermissions(user, roles);
                                        const isActive = user.isActive !== false;
                                        const isCurrentSession = currentUser?.id === user.id;
                                        const activity = userActivityCounts.get(user.id) || { txCount: 0, voucherCount: 0 };
                                        const scopedWarehouses = (user.allowedWarehouseIds || [])
                                            .map(id => warehouseNameMap.get(id) || id)
                                            .filter(Boolean);

                                        return (
                                            <tr key={user.id} className="hover:bg-gray-700/35 transition-colors">
                                                <td className="py-3.5 px-4">
                                                    <div className="flex items-start gap-3">
                                                        <div
                                                            className={`p-2 rounded-lg shrink-0 ${
                                                                isActive
                                                                    ? 'bg-indigo-600/20 text-indigo-400'
                                                                    : 'bg-gray-700 text-gray-400'
                                                            }`}
                                                        >
                                                            <UserIcon className="w-5 h-5" />
                                                        </div>
                                                        <div className="min-w-0">
                                                            <div className="flex items-center gap-2 flex-wrap">
                                                                <span className="font-semibold text-white">{user.name}</span>
                                                                {isCurrentSession && (
                                                                    <span className="px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/40 text-emerald-300 text-[11px] font-semibold">
                                                                        الجلسة الحالية
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div className="text-xs text-gray-400 mt-0.5 flex flex-wrap gap-x-2">
                                                                {user.email && <span>{user.email}</span>}
                                                                {user.phone && (
                                                                    <span className="font-mono tabular-nums">{toArabicDigits(user.phone)}</span>
                                                                )}
                                                                {!user.email && !user.phone && (
                                                                    <span className="text-gray-500">
                                                                        {formatArabicNumber(activity.txCount)} حركة · {formatArabicNumber(activity.voucherCount)} سند
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>
                                                </td>

                                                <td className="py-3.5 px-4">
                                                    <span className="font-mono text-xs text-indigo-300 bg-gray-900/70 border border-gray-700 px-2.5 py-1 rounded">
                                                        {user.username || '—'}
                                                    </span>
                                                    {!user.passwordHash && (
                                                        <span className="block text-[11px] text-amber-400 mt-1">
                                                            بانتظار تعيين كلمة مرور
                                                        </span>
                                                    )}
                                                </td>

                                                <td className="py-3.5 px-4 space-y-1">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span className="px-2.5 py-0.5 bg-indigo-900/40 border border-indigo-700/40 text-indigo-200 rounded-md text-xs font-semibold">
                                                            {role.name}
                                                        </span>
                                                        <span className="text-xs text-gray-400 font-mono tabular-nums">
                                                            ({formatArabicNumber(effectivePerms.length)} صلاحية)
                                                        </span>
                                                    </div>
                                                    <div className="text-[11px] text-gray-400 flex flex-wrap gap-x-2">
                                                        {scopedWarehouses.length > 0 ? (
                                                            <span className="text-sky-300">
                                                                المستودعات: {scopedWarehouses.join('، ')}
                                                            </span>
                                                        ) : (
                                                            <span>كل المستودعات متاحة</span>
                                                        )}
                                                        {(user.extraPermissions?.length || 0) > 0 && (
                                                            <span className="text-emerald-400">
                                                                +{formatArabicNumber(user.extraPermissions!.length)} مضافة
                                                            </span>
                                                        )}
                                                        {(user.revokedPermissions?.length || 0) > 0 && (
                                                            <span className="text-rose-400">
                                                                -{formatArabicNumber(user.revokedPermissions!.length)} مستثناة
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>

                                                <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleToggleUserStatus(user)}
                                                        className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                                                            isActive
                                                                ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-900/60'
                                                                : 'bg-rose-950/60 text-rose-300 border border-rose-500/40 hover:bg-rose-900/60'
                                                        }`}
                                                        title={isActive ? 'انقر لإيقاف الحساب' : 'انقر لتفعيل الحساب'}
                                                    >
                                                        {isActive ? 'نشط' : 'موقوف'}
                                                    </button>
                                                    <div className="text-[11px] text-gray-500 font-mono tabular-nums mt-1">
                                                        {formatDateTimeArabic(user.lastLoginAt)}
                                                    </div>
                                                </td>

                                                <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                                    <div className="inline-flex items-center justify-center gap-1.5">
                                                        {onSwitchSessionUser && isActive && !isCurrentSession && (
                                                            <button
                                                                type="button"
                                                                onClick={() => onSwitchSessionUser(user)}
                                                                className="px-2.5 py-1.5 bg-sky-900/40 hover:bg-sky-600 border border-sky-700/50 text-sky-200 hover:text-white rounded-md text-xs font-medium transition-colors inline-flex items-center gap-1"
                                                                title="تبديل الجلسة لمعاينة صلاحيات هذا المستخدم"
                                                            >
                                                                <ArrowsRightLeftIcon className="w-3.5 h-3.5" />
                                                                دخول كـ
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={() => openResetPasswordModal(user)}
                                                            className="px-2.5 py-1.5 bg-gray-700/70 hover:bg-amber-600 text-gray-200 hover:text-white rounded-md text-xs font-medium transition-colors"
                                                            title="تعيين أو تغيير كلمة المرور"
                                                        >
                                                            كلمة المرور
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => openEditUserModal(user)}
                                                            className="p-1.5 bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                            title="تعديل بيانات وصلاحيات المستخدم"
                                                        >
                                                            <PencilIcon className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleRequestDeleteUser(user)}
                                                            className="p-1.5 bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white rounded-md transition-colors"
                                                            title="حذف المستخدم"
                                                        >
                                                            <TrashIcon className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                    {filteredUsers.length === 0 && (
                                        <tr>
                                            <td colSpan={5} className="text-center py-10 text-gray-400 text-sm">
                                                لا توجد حسابات مطابقة لمعايير البحث والتصفية الحالية.
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* TAB 2: ROLES & INTERACTIVE PERMISSION MATRIX */}
            {activeTab === 'roles' && (
                <div className="space-y-6">
                    {/* Role Cards */}
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                        {roles.map(role => {
                            const assignedCount = users.filter(u => u.roleId === role.id).length;
                            return (
                                <div
                                    key={role.id}
                                    className="bg-gray-800/90 border border-gray-700/70 rounded-xl p-4 flex flex-col justify-between gap-3"
                                >
                                    <div className="space-y-1.5">
                                        <div className="flex items-center justify-between gap-2">
                                            <h3 className="font-bold text-white text-sm truncate">{role.name}</h3>
                                            <span className="text-[11px] px-2 py-0.5 rounded bg-gray-900/70 border border-gray-700 text-gray-300 shrink-0">
                                                {role.isSystem ? 'دور أساسي' : 'مخصص'}
                                            </span>
                                        </div>
                                        <p className="text-xs text-gray-400 leading-relaxed min-h-[2.5rem]">
                                            {role.description || 'دور وظيفي مخصص بصلاحيات محددة'}
                                        </p>
                                    </div>

                                    <div className="pt-3 border-t border-gray-700/70 flex items-center justify-between gap-2 text-xs">
                                        <span className="text-indigo-300 font-mono tabular-nums font-semibold">
                                            {formatArabicNumber(role.permissions.length)} صلاحية · {formatArabicNumber(assignedCount)} مستخدم
                                        </span>
                                        <div className="flex items-center gap-1">
                                            <button
                                                type="button"
                                                onClick={() => openCreateRoleModal(role)}
                                                className="px-2 py-1 rounded bg-gray-700/70 hover:bg-gray-600 text-gray-200 text-[11px]"
                                                title="استنساخ الدور"
                                            >
                                                نسخ
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => openEditRoleModal(role)}
                                                className="p-1.5 rounded bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white"
                                                title="تعديل الدور"
                                            >
                                                <PencilIcon className="w-3.5 h-3.5" />
                                            </button>
                                            {!role.isSystem && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleRequestDeleteRole(role)}
                                                    className="p-1.5 rounded bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white"
                                                    title="حذف الدور"
                                                >
                                                    <TrashIcon className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {/* Interactive Permission Matrix */}
                    <div className="bg-gray-800/90 border border-gray-700/70 rounded-xl overflow-hidden">
                        <div className="p-4 border-b border-gray-700/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                                <h3 className="text-base font-bold text-white">مصفوفة الصلاحيات التفاعلية المباشرة</h3>
                                <p className="text-xs text-gray-400 mt-0.5">
                                    انقر على أي خلية لتفعيل أو إلغاء الصلاحية للدور الوظيفي وتُطبق فورياً عبر كافة شاشات وتقارير وطباعة النظام
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => openCreateRoleModal()}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                            >
                                <PlusIcon className="w-4 h-4" />
                                دور جديد
                            </button>
                        </div>

                        <div className="overflow-x-auto">
                            <table className="w-full text-right text-xs">
                                <thead className="bg-gray-900/70 border-b border-gray-700 text-gray-300">
                                    <tr>
                                        <th className="py-3 px-4 font-semibold min-w-[260px]">الصلاحية والوصف</th>
                                        {roles.map(r => (
                                            <th key={r.id} className="py-3 px-3 text-center font-semibold min-w-[120px]">
                                                <div className="truncate">{r.name}</div>
                                                <div className="text-[11px] font-mono tabular-nums text-indigo-300 font-normal mt-0.5">
                                                    {formatArabicNumber(r.permissions.length)} / {formatArabicNumber(ALL_PERMISSIONS_META.length)}
                                                </div>
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700/70">
                                    {PERMISSION_GROUPS.map(group => {
                                        const groupPerms = ALL_PERMISSIONS_META.filter(m => m.group === group.id);
                                        return (
                                            <React.Fragment key={group.id}>
                                                <tr className="bg-gray-900/40">
                                                    <td
                                                        colSpan={roles.length + 1}
                                                        className="py-2 px-4 text-xs font-bold text-indigo-300"
                                                    >
                                                        {group.label}
                                                    </td>
                                                </tr>
                                                {groupPerms.map(meta => (
                                                    <tr key={meta.id} className="hover:bg-gray-700/30">
                                                        <td className="py-2.5 px-4">
                                                            <div className="font-semibold text-white">{meta.label}</div>
                                                            <div className="text-[11px] text-gray-400">{meta.description}</div>
                                                        </td>
                                                        {roles.map(role => {
                                                            const granted = role.permissions.includes(meta.id);
                                                            const locked =
                                                                role.id === 'admin' &&
                                                                (meta.id === 'manage_users' || meta.id === 'view_dashboard');
                                                            return (
                                                                <td key={role.id} className="py-2.5 px-3 text-center">
                                                                    <button
                                                                        type="button"
                                                                        disabled={locked}
                                                                        onClick={() => handleToggleMatrixPermission(role, meta.id)}
                                                                        className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border text-xs font-bold transition-colors ${
                                                                            granted
                                                                                ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30'
                                                                                : 'bg-gray-900/60 border-gray-700 text-gray-500 hover:text-gray-300 hover:border-gray-600'
                                                                        } ${locked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
                                                                        aria-label={`${meta.label} - ${role.name}`}
                                                                        title={locked ? 'صلاحية أساسية محمية لمدير النظام' : granted ? 'ممنوحة (انقر للسحب)' : 'غير ممنوحة (انقر للمنح)'}
                                                                    >
                                                                        {granted ? '✓' : '—'}
                                                                    </button>
                                                                </td>
                                                            );
                                                        })}
                                                    </tr>
                                                ))}
                                            </React.Fragment>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* TAB 3: AUDIT LOGS & PERFORMER ANALYTICS */}
            {activeTab === 'audit' && (
                <div className="space-y-4">
                    {/* User Operational Performance Strip */}
                    <div className="bg-gray-800/90 border border-gray-700/70 rounded-xl p-4">
                        <h3 className="text-sm font-bold text-white mb-3">إحصائيات التنفيذ الميداني للمستخدمين (من واقع السجلات الفعلية)</h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                            {users.map(u => {
                                const stats = userActivityCounts.get(u.id) || { txCount: 0, voucherCount: 0 };
                                return (
                                    <div key={u.id} className="bg-gray-900/60 border border-gray-700/70 rounded-lg p-3 flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                            <p className="text-xs font-semibold text-white truncate">{u.name}</p>
                                            <p className="text-[11px] text-gray-400 truncate">{resolveRoleById(u.roleId, roles).name}</p>
                                        </div>
                                        <div className="text-left font-mono tabular-nums text-xs shrink-0">
                                            <div className="text-indigo-300">{formatArabicNumber(stats.txCount)} حركة</div>
                                            <div className="text-emerald-300">{formatArabicNumber(stats.voucherCount)} سند</div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Audit Filter Toolbar */}
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
                            <div className="relative flex-1 min-w-[220px]">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    placeholder="ابحث في سجل الرقابة (المستخدم، الحدث، النطاق، التفاصيل)..."
                                    value={auditSearch}
                                    onChange={e => setAuditSearch(e.target.value)}
                                    className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <select
                                value={auditStatusFilter}
                                onChange={e => setAuditStatusFilter(e.target.value as typeof auditStatusFilter)}
                                className="bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                aria-label="تصفية سجل الرقابة حسب النتيجة"
                            >
                                <option value="all">كل النتائج</option>
                                <option value="نجاح">نجاح</option>
                                <option value="مرفوض_صلاحيات">مرفوض صلاحيات</option>
                                <option value="تنبيه">تنبيه</option>
                            </select>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                            <button
                                type="button"
                                onClick={() => setAuditLogs(loadAuditLogs())}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs font-medium"
                            >
                                <ArrowPathIcon className="w-4 h-4" />
                                تحديث
                            </button>
                            <button
                                type="button"
                                onClick={handleExportAuditCsv}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-semibold"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                تصدير CSV
                            </button>
                            <button
                                type="button"
                                onClick={handleExportAuditExcel}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                تصدير Excel
                            </button>
                        </div>
                    </div>

                    {/* Audit Table */}
                    <div className="bg-gray-800/90 border border-gray-700/70 rounded-xl overflow-hidden">
                        <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
                            <table className="w-full text-right text-xs">
                                <thead className="sticky top-0 bg-gray-900 border-b border-gray-700 text-gray-400">
                                    <tr>
                                        <th className="py-3 px-4 font-medium">التوقيت</th>
                                        <th className="py-3 px-4 font-medium">المستخدم</th>
                                        <th className="py-3 px-4 font-medium">الحدث والنطاق</th>
                                        <th className="py-3 px-4 font-medium text-center">الحالة</th>
                                        <th className="py-3 px-4 font-medium">التفاصيل</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700/70">
                                    {filteredAuditLogs.map(entry => (
                                        <tr key={entry.id} className="hover:bg-gray-700/30">
                                            <td className="py-2.5 px-4 font-mono tabular-nums text-gray-400 whitespace-nowrap">
                                                {formatDateTimeArabic(entry.timestamp)}
                                            </td>
                                            <td className="py-2.5 px-4 whitespace-nowrap">
                                                <div className="font-semibold text-white">{entry.userName}</div>
                                                <div className="text-[11px] text-gray-400">
                                                    {resolveRoleById(entry.roleId, roles).name}
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-4 whitespace-nowrap">
                                                <div className="font-semibold text-indigo-300">{entry.action}</div>
                                                <div className="text-[11px] text-gray-400">
                                                    {entry.domain}
                                                    {entry.documentRef ? ` · ${toArabicDigits(entry.documentRef)}` : ''}
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-4 text-center whitespace-nowrap">
                                                <span
                                                    className={`px-2 py-0.5 rounded font-semibold text-[11px] ${
                                                        entry.status === 'نجاح'
                                                            ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-500/40'
                                                            : entry.status === 'مرفوض_صلاحيات'
                                                            ? 'bg-red-950/60 text-red-300 border border-red-500/40'
                                                            : 'bg-amber-950/60 text-amber-300 border border-amber-500/40'
                                                    }`}
                                                >
                                                    {entry.status === 'مرفوض_صلاحيات' ? 'مرفوض صلاحيات' : entry.status}
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-4 text-gray-300 max-w-md">{entry.details}</td>
                                        </tr>
                                    ))}
                                    {filteredAuditLogs.length === 0 && (
                                        <tr>
                                            <td colSpan={5} className="py-10 text-center text-gray-400 text-sm">
                                                لا توجد أحداث رقابية مسجلة تطابق التصفية الحالية.
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* MODAL 1: ADD / EDIT USER */}
            <Modal
                isOpen={isUserModalOpen}
                onClose={() => setIsUserModalOpen(false)}
                title={editingUser ? `تعديل بيانات المستخدم: ${editingUser.name}` : 'إضافة مستخدم جديد'}
                subtitle="تحديد الهوية، كلمة المرور المشفرة، الدور الوظيفي، نطاق المستودعات والصلاحيات المخصصة"
                size="xl"
            >
                <form onSubmit={handleSaveUser} className="space-y-5">
                    {userFormError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {userFormError}
                        </div>
                    )}

                    {/* Identity Fields */}
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">
                                الاسم الكامل <span className="text-red-400">*</span>
                            </label>
                            <input
                                type="text"
                                required
                                value={formName}
                                onChange={e => {
                                    setFormName(e.target.value);
                                    setUserFormError('');
                                }}
                                placeholder="مثال: سارة محمود"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">
                                اسم الدخول (Username) <span className="text-red-400">*</span>
                            </label>
                            <input
                                type="text"
                                required
                                value={formUsername}
                                onChange={e => {
                                    setFormUsername(e.target.value);
                                    setUserFormError('');
                                }}
                                placeholder="مثال: sara_acc"
                                dir="ltr"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">البريد الإلكتروني</label>
                            <input
                                type="email"
                                value={formEmail}
                                onChange={e => setFormEmail(e.target.value)}
                                placeholder="user@company.com"
                                dir="ltr"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">رقم الهاتف</label>
                            <input
                                type="text"
                                value={formPhone}
                                onChange={e => setFormPhone(e.target.value)}
                                placeholder="٠١٠٠٠٠٠٠٠٠٠"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    {/* Role, Password & Status */}
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-gray-700/80">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">الدور الوظيفي</label>
                            <select
                                value={formRoleId}
                                onChange={e => {
                                    setFormRoleId(e.target.value);
                                    setFormExtraPerms([]);
                                    setFormRevokedPerms([]);
                                }}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {roles.map(r => (
                                    <option key={r.id} value={r.id}>
                                        {r.name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">
                                {editingUser ? 'كلمة مرور جديدة (اتركها فارغة للإبقاء)' : 'كلمة المرور *'}
                            </label>
                            <input
                                type="password"
                                required={!editingUser}
                                value={formPassword}
                                onChange={e => {
                                    setFormPassword(e.target.value);
                                    setUserFormError('');
                                }}
                                placeholder="١٢ حرفاً فأكثر"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">
                                تأكيد كلمة المرور
                            </label>
                            <input
                                type="password"
                                required={!editingUser || Boolean(formPassword)}
                                value={formPasswordConfirm}
                                onChange={e => {
                                    setFormPasswordConfirm(e.target.value);
                                    setUserFormError('');
                                }}
                                placeholder="أعد كتابة كلمة المرور"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div className="flex items-end pb-1">
                            {(() => {
                                const isEditingSelf = Boolean(currentUser && editingUser?.id === currentUser.id);
                                return (
                                    <label
                                        className={`flex items-center gap-2.5 bg-gray-900/60 border border-gray-700 rounded-lg px-3.5 py-2 w-full ${
                                            isEditingSelf ? 'opacity-75 cursor-not-allowed' : 'cursor-pointer'
                                        }`}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={formIsActive}
                                            disabled={isEditingSelf}
                                            onChange={e => setFormIsActive(e.target.checked)}
                                            className="rounded border-gray-600 bg-gray-800 text-indigo-600 disabled:opacity-50"
                                        />
                                        <span className="text-xs font-semibold text-white">
                                            حساب نشط ومسموح له بالدخول
                                            {isEditingSelf ? ' (الجلسة الحالية)' : ''}
                                        </span>
                                    </label>
                                );
                            })()}
                        </div>
                    </div>

                    {/* Warehouse Access Scope */}
                    <div className="pt-3 border-t border-gray-700/80 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h4 className="text-xs font-bold text-white">نطاق المستودعات المصرح بها</h4>
                                <p className="text-[11px] text-gray-400">
                                    يحدد المستودعات التي تظهر للمستخدم في الحركات والجرد والتقارير التشغيلية
                                </p>
                            </div>
                            <label className="flex items-center gap-2 text-xs text-indigo-300 font-semibold cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={formScopeAllWarehouses}
                                    onChange={e => setFormScopeAllWarehouses(e.target.checked)}
                                    className="rounded border-gray-600 bg-gray-800 text-indigo-600"
                                />
                                <span>السماح بالوصول لجميع المستودعات</span>
                            </label>
                        </div>

                        {!formScopeAllWarehouses && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 bg-gray-900/50 p-3 rounded-xl border border-gray-700">
                                {warehouses.map(wh => {
                                    const checked = formAllowedWarehouseIds.includes(wh.id);
                                    return (
                                        <label
                                            key={wh.id}
                                            className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                                                checked
                                                    ? 'bg-indigo-950/50 border-indigo-500/50 text-white'
                                                    : 'bg-gray-800/60 border-gray-700 text-gray-400'
                                            }`}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={() =>
                                                    setFormAllowedWarehouseIds(prev =>
                                                        checked ? prev.filter(id => id !== wh.id) : [...prev, wh.id]
                                                    )
                                                }
                                                className="rounded border-gray-600 bg-gray-800 text-indigo-600"
                                            />
                                            <span className="truncate font-medium">{wh.name}</span>
                                        </label>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Per-User Granular Permission Overrides */}
                    <div className="pt-3 border-t border-gray-700/80 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h4 className="text-xs font-bold text-white">تخصيص صلاحيات استثنائية للمستخدم (اختياري)</h4>
                                <p className="text-[11px] text-gray-400">
                                    الحصيلة الفعالة الحالية:{' '}
                                    <span className="text-indigo-300 font-mono tabular-nums font-bold">
                                        {formatArabicNumber(formEffectivePermissions.size)}
                                    </span>{' '}
                                    صلاحية (الأساسي من "{selectedFormRole.name}" + المضاف − المستثنى)
                                </p>
                            </div>
                            {(formExtraPerms.length > 0 || formRevokedPerms.length > 0) && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setFormExtraPerms([]);
                                        setFormRevokedPerms([]);
                                    }}
                                    className="text-xs text-amber-300 hover:text-amber-200 underline"
                                >
                                    استعادة الافتراضي للدور
                                </button>
                            )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-56 overflow-y-auto bg-gray-900/50 p-3 rounded-xl border border-gray-700">
                            {ALL_PERMISSIONS_META.map(meta => {
                                const inRole = selectedFormRole.permissions.includes(meta.id);
                                const isEffective = formEffectivePermissions.has(meta.id);
                                const isOverrideAdded = !inRole && isEffective;
                                const isOverrideRevoked = inRole && !isEffective;
                                return (
                                    <label
                                        key={meta.id}
                                        className={`flex items-start gap-2 p-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                                            isEffective
                                                ? 'bg-gray-800/80 border-gray-600 text-white'
                                                : 'bg-gray-900/40 border-gray-800 text-gray-500'
                                        }`}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={isEffective}
                                            onChange={() => toggleFormUserPermission(meta.id)}
                                            className="mt-0.5 rounded border-gray-600 bg-gray-800 text-indigo-600"
                                        />
                                        <div className="min-w-0">
                                            <div className="font-semibold flex items-center gap-1.5 flex-wrap">
                                                <span>{meta.label}</span>
                                                {isOverrideAdded && (
                                                    <span className="text-[10px] text-emerald-400">(مضافة)</span>
                                                )}
                                                {isOverrideRevoked && (
                                                    <span className="text-[10px] text-rose-400">(مسحوبة)</span>
                                                )}
                                            </div>
                                        </div>
                                    </label>
                                );
                            })}
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1">ملاحظات إدارية</label>
                        <input
                            type="text"
                            value={formNotes}
                            onChange={e => setFormNotes(e.target.value)}
                            placeholder="ملاحظات داخلية عن المهام أو الفرع..."
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsUserModalOpen(false)}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg text-sm font-medium"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            disabled={isSavingUser}
                            className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold rounded-lg text-sm"
                        >
                            {isSavingUser ? 'جاري الحفظ...' : editingUser ? 'حفظ التعديلات' : 'حفظ المستخدم'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* MODAL 2: QUICK PASSWORD RESET */}
            <Modal
                isOpen={!!resetPwdUser}
                onClose={() => setResetPwdUser(null)}
                title={resetPwdUser ? `تعيين كلمة مرور: ${resetPwdUser.name}` : 'تعيين كلمة المرور'}
                size="sm"
            >
                <form onSubmit={handleConfirmResetPassword} className="space-y-4">
                    {resetPwdError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {resetPwdError}
                        </div>
                    )}
                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1">كلمة المرور الجديدة *</label>
                        <input
                            type="password"
                            required
                            value={newPwd}
                            onChange={e => {
                                setNewPwd(e.target.value);
                                setResetPwdError('');
                            }}
                            placeholder="١٢ حرفاً على الأقل"
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1">تأكيد كلمة المرور الجديدة *</label>
                        <input
                            type="password"
                            required
                            value={newPwdConfirm}
                            onChange={e => {
                                setNewPwdConfirm(e.target.value);
                                setResetPwdError('');
                            }}
                            placeholder="أعد كتابة كلمة المرور"
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                    </div>
                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setResetPwdUser(null)}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg text-sm"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            disabled={isResettingPwd}
                            className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold rounded-lg text-sm"
                        >
                            {isResettingPwd ? 'جاري التحديث...' : 'حفظ كلمة المرور'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* MODAL 3: ADD / EDIT ROLE */}
            <Modal
                isOpen={isRoleModalOpen}
                onClose={() => setIsRoleModalOpen(false)}
                title={editingRole ? `تعديل الدور: ${editingRole.name}` : 'إنشاء دور وظيفي جديد'}
                size="lg"
            >
                <form onSubmit={handleSaveRole} className="space-y-4">
                    {roleFormError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {roleFormError}
                        </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">اسم الدور الوظيفي *</label>
                            <input
                                type="text"
                                required
                                value={roleName}
                                onChange={e => {
                                    setRoleName(e.target.value);
                                    setRoleFormError('');
                                }}
                                placeholder="مثال: مشرف فرع ومبيعات"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">وصف الدور</label>
                            <input
                                type="text"
                                value={roleDesc}
                                onChange={e => setRoleDesc(e.target.value)}
                                placeholder="وصف موجز للمسؤوليات"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-gray-200">
                                الصلاحيات الممنوحة ({formatArabicNumber(rolePerms.length)} / {formatArabicNumber(ALL_PERMISSIONS_META.length)})
                            </span>
                            <div className="flex gap-2 text-xs">
                                <button
                                    type="button"
                                    onClick={() => setRolePerms(ALL_PERMISSIONS_META.map(m => m.id))}
                                    className="text-indigo-300 hover:text-indigo-200"
                                >
                                    تحديد الكل
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setRolePerms(
                                            editingRole?.id === 'admin'
                                                ? ['view_dashboard', 'manage_users']
                                                : ['view_dashboard']
                                        )
                                    }
                                    className="text-gray-400 hover:text-white"
                                >
                                    الحد الأدنى
                                </button>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto bg-gray-900/50 p-3 rounded-xl border border-gray-700">
                            {ALL_PERMISSIONS_META.map(meta => {
                                const checked = rolePerms.includes(meta.id);
                                const locked =
                                    editingRole?.id === 'admin' &&
                                    (meta.id === 'manage_users' || meta.id === 'view_dashboard');
                                return (
                                    <label
                                        key={meta.id}
                                        className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer ${
                                            checked
                                                ? 'bg-indigo-950/40 border-indigo-500/40 text-white'
                                                : 'bg-gray-800/50 border-gray-700 text-gray-400'
                                        }`}
                                    >
                                        <input
                                            type="checkbox"
                                            disabled={locked}
                                            checked={checked}
                                            onChange={() =>
                                                setRolePerms(prev =>
                                                    checked ? prev.filter(p => p !== meta.id) : [...prev, meta.id]
                                                )
                                            }
                                            className="mt-0.5 rounded border-gray-600 bg-gray-800 text-indigo-600"
                                        />
                                        <div>
                                            <div className="font-semibold">{meta.label}</div>
                                            <div className="text-[11px] text-gray-400">{meta.description}</div>
                                        </div>
                                    </label>
                                );
                            })}
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsRoleModalOpen(false)}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg text-sm"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-lg text-sm"
                        >
                            {editingRole ? 'حفظ الدور' : 'إنشاء الدور'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* MODAL 4: SAFE DELETE USER */}
            <ConfirmModal
                isOpen={!!deletingUser}
                onClose={() => setDeletingUser(null)}
                onConfirm={handleConfirmDeleteUser}
                title="تأكيد حذف حساب المستخدم"
                message={
                    deletingUser
                        ? `هل أنت متأكد من حذف الحساب "${deletingUser.name}" (${deletingUser.username || deletingUser.id})؟`
                        : ''
                }
                details="سيتم منع هذا الحساب من تسجيل الدخول مستقبلاً، مع الإبقاء على أسماء العمليات التاريخية في الفواتير والسندات والحركات."
                confirmLabel="حذف المستخدم"
                variant="danger"
            />

            {/* MODAL 5: SAFE DELETE CUSTOM ROLE */}
            <ConfirmModal
                isOpen={!!deletingRole}
                onClose={() => setDeletingRole(null)}
                onConfirm={handleConfirmDeleteRole}
                title="تأكيد حذف الدور المخصص"
                message={deletingRole ? `هل أنت متأكد من حذف الدور "${deletingRole.name}" نهائياً؟` : ''}
                confirmLabel="حذف الدور"
                variant="danger"
            />
        </div>
    );
};

export default Users;
