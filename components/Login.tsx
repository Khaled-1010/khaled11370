import React, { useState } from 'react';
import type { Role, User } from '../types.ts';
import { authenticateUser } from '../utils/rbac.ts';
import { appendAuditLog } from '../utils/reportsCatalog.ts';
import {
    loginWithServerSqlite,
    setupAdminOnServerSqlite,
    type StorageBackendMode,
} from '../utils/storageBridge.ts';
import { CubeIcon, UsersIcon } from './icons/Icons.tsx';

interface LoginProps {
    users: User[];
    roles: Role[];
    companyName?: string;
    storageMode?: StorageBackendMode;
    requiresSetup?: boolean;
    onLogin: (
        user: User,
        upgradedPasswordHash?: string,
        serverStores?: Record<string, unknown>
    ) => void;
}

const MODE_LABELS: Record<StorageBackendMode, string> = {
    'electron-ipc': 'قاعدة بيانات محلية مؤمّنة · Electron IPC (SQLite)',
    'node-sqlite': 'قاعدة بيانات محلية · SQLite (Node Server)',
    'browser-local': 'تخزين محلي داخل المتصفح',
};

const Login: React.FC<LoginProps> = ({
    users,
    roles,
    companyName,
    storageMode = 'browser-local',
    requiresSetup = false,
    onLogin,
}) => {
    const [username, setUsername] = useState('');
    const [name, setName] = useState('');
    const [password, setPassword] = useState('');
    const [passwordConfirm, setPasswordConfirm] = useState('');
    const [rememberMe, setRememberMe] = useState(false);
    const [error, setError] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const isFirstRunSetup =
        (storageMode === 'electron-ipc' || storageMode === 'node-sqlite') && requiresSetup;

    const readElectronStores = async () => {
        if (!window.electronStorage || !window.electronAuth) {
            throw new Error('تعذر الاتصال بمحرك المصادقة المحلي.');
        }
        const loaded = await window.electronStorage.loadAll();
        return {
            ...loaded.stores,
            __activeUser: loaded.sessionContext?.user,
            __activeRole: loaded.sessionContext?.role,
        };
    };

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setIsSubmitting(true);

        try {
            if (storageMode === 'electron-ipc') {
                if (!window.electronAuth) throw new Error('محرك المصادقة غير متاح.');
                if (isFirstRunSetup) {
                    if (password.length < 12) {
                        setError('يجب ألا تقل كلمة المرور عن ١٢ حرفاً.');
                        return;
                    }
                    if (password !== passwordConfirm) {
                        setError('كلمة المرور وتأكيدها غير متطابقتين.');
                        return;
                    }
                    const setup = await window.electronAuth.setupAdmin({ name, username, password, rememberMe });
                    const stores = await readElectronStores();
                    onLogin(setup.user, undefined, stores);
                    return;
                }
                const result = await window.electronAuth.login(username, password, rememberMe);
                const stores = await readElectronStores();
                onLogin(result.user, undefined, stores);
                return;
            }

            if (storageMode === 'node-sqlite') {
                if (isFirstRunSetup) {
                    if (password.length < 12) {
                        setError('يجب ألا تقل كلمة المرور عن ١٢ حرفاً.');
                        return;
                    }
                    if (password !== passwordConfirm) {
                        setError('كلمة المرور وتأكيدها غير متطابقتين.');
                        return;
                    }
                    const setup = await setupAdminOnServerSqlite({ name, username, password });
                    if (setup.ok && setup.user) {
                        onLogin(setup.user, undefined, setup.stores);
                    } else {
                        setError(setup.error || 'تعذر إنشاء حساب مدير النظام.');
                    }
                    return;
                }
                const serverRes = await loginWithServerSqlite({ username, password });
                if (serverRes.ok && serverRes.user) {
                    appendAuditLog({
                        userId: serverRes.user.id,
                        userName: serverRes.user.name,
                        roleId: serverRes.user.roleId,
                        action: 'تسجيل دخول ناجح',
                        domain: 'المصادقة والجلسات',
                        documentRef: serverRes.user.username || serverRes.user.id,
                        status: 'نجاح',
                        details: `تسجيل دخول المستخدم "${serverRes.user.name}" عبر قاعدة البيانات SQLite`,
                    });
                    onLogin(serverRes.user, serverRes.upgradedPasswordHash, serverRes.stores);
                } else {
                    setError(serverRes.error || 'اسم المستخدم أو كلمة المرور غير صحيحة');
                }
                return;
            }

            if (storageMode === 'browser-local') {
                setError('تسجيل الدخول الآمن يتطلب تشغيل التطبيق عبر Electron أو خادم SQLite.');
                return;
            }

            const result = await authenticateUser({
                users,
                roles,
                username,
                password,
            });

            if (result.ok && result.user) {
                appendAuditLog({
                    userId: result.user.id,
                    userName: result.user.name,
                    roleId: result.user.roleId,
                    action: 'تسجيل دخول ناجح',
                    domain: 'المصادقة والجلسات',
                    documentRef: result.user.username || result.user.id,
                    status: 'نجاح',
                    details: `تسجيل دخول المستخدم "${result.user.name}" (${result.user.username || result.user.id})`,
                });
                onLogin(result.user, result.upgradedPasswordHash);
            } else {
                appendAuditLog({
                    userId: result.user?.id || 'unknown',
                    userName: result.user?.name || username.trim() || 'مجهول',
                    roleId: result.user?.roleId || 'unknown',
                    action: result.reasonCode === 'disabled' ? 'محاولة دخول لحساب موقوف' : 'محاولة دخول فاشلة',
                    domain: 'المصادقة والجلسات',
                    documentRef: username.trim() || undefined,
                    status: result.reasonCode === 'disabled' ? 'مرفوض_صلاحيات' : 'تنبيه',
                    details: result.error || 'فشل التحقق من بيانات الدخول',
                });
                setError(result.error || 'اسم المستخدم أو كلمة المرور غير صحيحة');
            }
        } catch (err) {
            const code = err instanceof Error ? err.message : '';
            const messages: Record<string, string> = {
                INVALID_CREDENTIALS: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
                PASSWORD_NOT_SET: 'لم تُعيّن كلمة مرور لهذا الحساب. تواصل مع مدير النظام.',
                LOGIN_RATE_LIMITED: 'محاولات دخول كثيرة. أعد المحاولة بعد ١٥ دقيقة.',
                INITIAL_SETUP_ALREADY_COMPLETED: 'تم إعداد حساب المدير مسبقاً. أعد تشغيل التطبيق وسجّل الدخول.',
                INVALID_ACCOUNT_NAME: 'يرجى إدخال اسم مدير نظام صالح.',
                INVALID_USERNAME: 'اسم المستخدم يجب أن يتكون من ٣ إلى ٦٤ حرفاً إنجليزياً أو رقماً.',
                PASSWORD_POLICY_FAILED: 'كلمة المرور يجب ألا تقل عن ١٢ حرفاً.',
                USERNAME_ALREADY_EXISTS: 'اسم المستخدم مستخدم مسبقاً.',
                PERMISSION_DENIED: 'ليست لديك الصلاحية المطلوبة.',
                REMEMBER_ME_ENCRYPTION_UNAVAILABLE: 'تعذر حفظ جلسة الدخول بأمان على هذا الجهاز. ألغِ خيار التذكر ثم حاول مجدداً.',
                REMEMBER_ME_USER_INVALID: 'تعذر إعداد جلسة التذكر لهذا الحساب.',
            };
            setError(messages[code] || (code.startsWith('ERR_') ? 'تعذر الاتصال بمحرك المصادقة المحلي.' : code) || 'تعذر إتمام عملية تسجيل الدخول');
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div className="flex items-center justify-center min-h-screen bg-gray-900 p-4" dir="rtl">
            <div className="w-full max-w-md p-8 space-y-7 bg-gray-800 rounded-2xl shadow-2xl border border-gray-700">
                <div className="text-center">
                    <CubeIcon className="w-16 h-16 mx-auto text-indigo-500" />
                    <h1 className="mt-4 text-2xl sm:text-3xl font-bold text-white">
                        {companyName || 'نظام إدارة المخزون'}
                    </h1>
                    <p className="mt-2 text-sm text-gray-400">سجل الدخول بحسابك المعتمد للمتابعة</p>
                </div>

                <form className="space-y-5" onSubmit={handleLogin}>
                    {isFirstRunSetup && (
                        <div>
                            <label htmlFor="admin-name" className="text-sm font-medium text-gray-300 block mb-2 text-right">
                                اسم مدير النظام
                            </label>
                            <input
                                id="admin-name"
                                type="text"
                                autoComplete="name"
                                required
                                value={name}
                                onChange={e => setName(e.target.value)}
                                className="w-full px-4 py-2.5 text-white bg-gray-700 border border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                            />
                        </div>
                    )}
                    <div>
                        <label htmlFor="username" className="text-sm font-medium text-gray-300 block mb-2 text-right">
                            اسم الدخول
                        </label>
                        <input
                            id="username"
                            type="text"
                            autoComplete="username"
                            value={username}
                            onChange={(e) => {
                                setUsername(e.target.value);
                                setError('');
                            }}
                            className="w-full px-4 py-2.5 text-white bg-gray-700 border border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                            required
                            placeholder={isFirstRunSetup ? 'اختر اسم مستخدم فريداً' : 'أدخل اسم الدخول'}
                        />
                    </div>

                    <div>
                        <label
                            htmlFor="password"
                            className="text-sm font-medium text-gray-300 block mb-2 text-right"
                        >
                            كلمة المرور
                        </label>
                        <input
                            id="password"
                            type="password"
                            autoComplete={isFirstRunSetup ? 'new-password' : 'current-password'}
                            required
                            value={password}
                            onChange={(e) => {
                                setPassword(e.target.value);
                                setError('');
                            }}
                            className="w-full px-4 py-2.5 text-white bg-gray-700 border border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                            minLength={isFirstRunSetup ? 12 : undefined}
                            placeholder={isFirstRunSetup ? 'أنشئ كلمة مرور قوية (١٢ حرفاً على الأقل)' : 'أدخل كلمة المرور'}
                        />
                    </div>
                    {isFirstRunSetup && (
                        <div>
                            <label htmlFor="password-confirm" className="text-sm font-medium text-gray-300 block mb-2 text-right">
                                تأكيد كلمة المرور
                            </label>
                            <input
                                id="password-confirm"
                                type="password"
                                autoComplete="new-password"
                                required
                                minLength={12}
                                value={passwordConfirm}
                                onChange={e => {
                                    setPasswordConfirm(e.target.value);
                                    setError('');
                                }}
                                className="w-full px-4 py-2.5 text-white bg-gray-700 border border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                                placeholder="أعد كتابة كلمة المرور"
                            />
                        </div>
                    )}
                    {storageMode === 'electron-ipc' && (
                        <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={rememberMe}
                                onChange={event => setRememberMe(event.target.checked)}
                                className="h-4 w-4 accent-indigo-500"
                            />
                            <span>تذكّرني على هذا الجهاز لمدة ٣٠ يومًا</span>
                        </label>
                    )}

                    {error && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs text-center">
                            {error}
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className="w-full flex justify-center items-center gap-2 px-4 py-3 font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-gray-800 focus:ring-indigo-500 transition-colors"
                    >
                        <UsersIcon className="w-5 h-5" />
                        {isSubmitting ? 'جاري التحقق...' : isFirstRunSetup ? 'إنشاء حساب المدير الآمن' : 'تسجيل الدخول'}
                    </button>
                </form>

                {isFirstRunSetup && (
                    <p className="text-center text-xs text-amber-300">
                        إعداد أولي: أنشئ بيانات دخول فريدة. لا توجد كلمة مرور افتراضية.
                    </p>
                )}

                <div className="pt-2 text-center text-[11px] text-gray-500">
                    {MODE_LABELS[storageMode]}
                </div>
            </div>
        </div>
    );
};

export default Login;
