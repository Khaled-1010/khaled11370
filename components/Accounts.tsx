import React, { useMemo, useState } from 'react';
import type {
    Account,
    AccountNormalBalance,
    AccountType,
    AppSettings,
    Customer,
    JournalEntry,
    JournalEntryLine,
    PurchaseInvoice,
    SalesInvoice,
    Supplier,
    Voucher,
} from '../types.ts';
import { computeAutoInvoiceJournalEntries, getNextJournalId } from '../utils/erpIntegrity.ts';
import { validateJournalEntry } from '../utils/ledgerValidation.cjs';
import Modal from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { TablePrintPayload } from './print/PrintableDocuments.tsx';
import { resolvePrintSettings } from '../utils/printService.ts';
import { formatArabicAmount, formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import { requestOpenReport } from '../utils/reportsCatalog.ts';
import { exportTableToXlsx } from '../utils/excelExport.ts';
import {
    ArrowDownTrayIcon,
    ChartBarIcon,
    CheckCircleIcon,
    DocumentTextIcon,
    MagnifyingGlassIcon,
    PencilIcon,
    PlusIcon,
    PrinterIcon,
    TrashIcon,
} from './icons/Icons.tsx';

interface AccountsProps {
    accounts: Account[];
    setAccounts: React.Dispatch<React.SetStateAction<Account[]>>;
    journalEntries: JournalEntry[];
    setJournalEntries: React.Dispatch<React.SetStateAction<JournalEntry[]>>;
    salesInvoices: SalesInvoice[];
    purchaseInvoices: PurchaseInvoice[];
    vouchers?: Voucher[];
    customers: Customer[];
    suppliers: Supplier[];
    currencySymbol: string;
    companyName: string;
    taxNumber: string;
    settings?: AppSettings;
}

type AccountingTab = 'ledger' | 'chart' | 'journal' | 'trial_balance';

interface LedgerRow {
    entryId: string;
    date: string;
    reference: string;
    description: string;
    lineDescription?: string;
    source: 'manual' | 'opening' | 'sales' | 'purchase' | 'voucher';
    debit: number;
    credit: number;
    runningBalance: number;
}

const EGYPTIAN_STANDARD_ACCOUNTS: Account[] = [
    { id: 'acc1', code: '1101', name: 'النقدية بالصندوق الرئيسي', type: 'أصل', normalBalance: 'مدين', openingBalance: 0, description: 'الخزينة الرئيسية بالجنيه المصري' },
    { id: 'acc2', code: '1102', name: 'البنك الأهلي المصري - حساب جاري', type: 'أصل', normalBalance: 'مدين', openingBalance: 0, description: 'الحساب البنكي الجاري للشركة' },
    { id: 'acc3', code: '1103', name: 'مخزون البضائع', type: 'أصل', normalBalance: 'مدين', openingBalance: 0, description: 'قيمة البضاعة بالمستودعات' },
    { id: 'acc5', code: '1104', name: 'العملاء وأوراق القبض', type: 'أصل', normalBalance: 'مدين', openingBalance: 0, description: 'ذمم العملاء المدينة والمستحقات' },
    { id: 'acc9', code: '1105', name: 'ضريبة القيمة المضافة - مدخلات (١٤%)', type: 'أصل', normalBalance: 'مدين', openingBalance: 0, description: 'ضريبة المشتريات القابلة للخصم الضريبي' },
    { id: 'acc10', code: '1201', name: 'الأثاث والمعدات والأجهزة', type: 'أصل', normalBalance: 'مدين', openingBalance: 0, description: 'الأصول الثابتة المملوكة للشركة' },
    { id: 'acc4', code: '2101', name: 'الموردون وأوراق الدفع', type: 'خصم', normalBalance: 'دائن', openingBalance: 0, description: 'مستحقات الموردين الدائنة' },
    { id: 'acc11', code: '2102', name: 'ضريبة القيمة المضافة - مخرجات (١٤%)', type: 'خصم', normalBalance: 'دائن', openingBalance: 0, description: 'ضريبة المبيعات المستحقة لمصلحة الضرائب المصرية' },
    { id: 'acc12', code: '2103', name: 'ضريبة الأرباح التجارية والصناعية (١%)', type: 'خصم', normalBalance: 'دائن', openingBalance: 0, description: 'ضريبة الخصم والتحصيل تحت حساب الضريبة' },
    { id: 'acc13', code: '2104', name: 'مصروفات مستحقة وتأمينات اجتماعية', type: 'خصم', normalBalance: 'دائن', openingBalance: 0, description: 'التزامات التأمينات الاجتماعية والمستحقات الدورية' },
    { id: 'acc6', code: '3101', name: 'رأس المال المدفوع', type: 'حقوق ملكية', normalBalance: 'دائن', openingBalance: 0, description: 'رأس مال الشركة المستثمر' },
    { id: 'acc14', code: '3201', name: 'الأرباح المحتجزة', type: 'حقوق ملكية', normalBalance: 'دائن', openingBalance: 0, description: 'أرباح السنوات السابقة المرحلة' },
    { id: 'acc7', code: '4101', name: 'إيرادات مبيعات البضائع', type: 'إيراد', normalBalance: 'دائن', openingBalance: 0, description: 'إجمالي المبيعات الخاضعة للضريبة' },
    { id: 'acc15', code: '4102', name: 'خصم مكتسب وإيرادات أخرى', type: 'إيراد', normalBalance: 'دائن', openingBalance: 0, description: 'الخصومات المكتسبة من الموردين' },
    { id: 'acc16', code: '5101', name: 'تكلفة المشتريات والبضاعة', type: 'مصروف', normalBalance: 'مدين', openingBalance: 0, description: 'مشتريات البضائع بغرض البيع' },
    { id: 'acc8', code: '5201', name: 'مصروفات التشغيل والإيجار والمرافق', type: 'مصروف', normalBalance: 'مدين', openingBalance: 0, description: 'الإيجار والكهرباء والاتصالات والصيانة' },
    { id: 'acc17', code: '5202', name: 'خصم مسموح به ومصروفات بيعية', type: 'مصروف', normalBalance: 'مدين', openingBalance: 0, description: 'الخصومات التجارية الممنوحة للعملاء' },
    { id: 'acc18', code: '5203', name: 'الأجور والرواتب', type: 'مصروف', normalBalance: 'مدين', openingBalance: 0, description: 'رواتب الموظفين والحوافز' },
];

const ACCOUNT_TYPES: AccountType[] = ['أصل', 'خصم', 'حقوق ملكية', 'إيراد', 'مصروف'];

const DEFAULT_NORMAL_BALANCE: Record<AccountType, AccountNormalBalance> = {
    'أصل': 'مدين',
    'مصروف': 'مدين',
    'خصم': 'دائن',
    'حقوق ملكية': 'دائن',
    'إيراد': 'دائن',
};

const SOURCE_LABELS: Record<'manual' | 'opening' | 'sales' | 'purchase' | 'voucher', string> = {
    manual: 'قيد يدوي',
    opening: 'قيد افتتاحي',
    sales: 'فاتورة مبيعات',
    purchase: 'فاتورة مشتريات',
    voucher: 'سند مالي',
};

function round2(n: number): number {
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatAmount(n: number): string {
    return formatArabicAmount(n);
}

function inferNormalBalance(acc: Account): AccountNormalBalance {
    if (acc.normalBalance) return acc.normalBalance;
    return DEFAULT_NORMAL_BALANCE[acc.type] || 'مدين';
}

function inferCode(acc: Account, index: number): string {
    if (acc.code) return acc.code;
    const prefixMap: Record<AccountType, string> = {
        'أصل': '1',
        'خصم': '2',
        'حقوق ملكية': '3',
        'إيراد': '4',
        'مصروف': '5',
    };
    return `${prefixMap[acc.type] || '9'}${String(index + 101).padStart(3, '0')}`;
}

const Accounts: React.FC<AccountsProps> = ({
    accounts,
    setAccounts,
    journalEntries,
    setJournalEntries,
    salesInvoices,
    purchaseInvoices,
    vouchers = [],
    customers,
    suppliers,
    currencySymbol,
    companyName,
    taxNumber,
    settings,
}) => {
    const [activeTab, setActiveTab] = useState<AccountingTab>('ledger');
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [studioPrintState, setStudioPrintState] = useState<{
        open: boolean;
        autoPrint: boolean;
        target: 'ledger' | 'trial_balance';
    }>({ open: false, autoPrint: false, target: 'ledger' });

    // Chart of Accounts state
    const [chartFilterType, setChartFilterType] = useState<AccountType | 'الكل'>('الكل');
    const [chartSearch, setChartSearch] = useState('');
    const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
    const [editingAccount, setEditingAccount] = useState<Account | null>(null);
    const [accCode, setAccCode] = useState('');
    const [accName, setAccName] = useState('');
    const [accType, setAccType] = useState<AccountType>('أصل');
    const [accNormalBalance, setAccNormalBalance] = useState<AccountNormalBalance>('مدين');
    const [accOpeningBalance, setAccOpeningBalance] = useState('0');
    const [accDescription, setAccDescription] = useState('');
    const [accFormError, setAccFormError] = useState('');
    const [confirmDeleteAccountId, setConfirmDeleteAccountId] = useState<string | null>(null);

    // General Ledger state
    const sortedAccounts = useMemo(() => {
        return [...accounts]
            .map((a, idx) => ({
                ...a,
                resolvedCode: inferCode(a, idx),
                resolvedNormal: inferNormalBalance(a),
                resolvedOpening: round2(a.openingBalance ?? 0),
            }))
            .sort((a, b) => a.resolvedCode.localeCompare(b.resolvedCode, 'en', { numeric: true }));
    }, [accounts]);

    const [selectedAccountId, setSelectedAccountId] = useState<string>(() => accounts[0]?.id || 'acc1');
    const [ledgerDateFrom, setLedgerDateFrom] = useState('');
    const [ledgerDateTo, setLedgerDateTo] = useState('');
    const [ledgerSourceFilter, setLedgerSourceFilter] = useState<'all' | 'manual' | 'opening' | 'sales' | 'purchase' | 'voucher'>('all');

    // Journal Entries state
    const [journalSearch, setJournalSearch] = useState('');
    const [journalSourceFilter, setJournalSourceFilter] = useState<'all' | 'manual' | 'opening' | 'sales' | 'purchase' | 'voucher'>('all');
    const [confirmDeleteEntryId, setConfirmDeleteEntryId] = useState<string | null>(null);
    const [isJournalModalOpen, setIsJournalModalOpen] = useState(false);
    const [jeDate, setJeDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [jeReference, setJeReference] = useState('');
    const [jeDescription, setJeDescription] = useState('');
    const [jeSource, setJeSource] = useState<'manual' | 'opening'>('manual');
    const [jeLines, setJeLines] = useState<JournalEntryLine[]>([
        { accountId: accounts[0]?.id || '', debit: 0, credit: 0, description: '' },
        { accountId: accounts[1]?.id || accounts[0]?.id || '', debit: 0, credit: 0, description: '' },
    ]);
    const [jeFormError, setJeFormError] = useState('');

    // Trial Balance filter
    const [trialHideZero, setTrialHideZero] = useState(false);

    const notify = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 4500);
    };

    const accountLookup = useMemo(() => {
        const byId = new Map<string, typeof sortedAccounts[number]>();
        sortedAccounts.forEach(a => byId.set(a.id, a));
        return byId;
    }, [sortedAccounts]);

    // Generate balanced automatic double-entry vouchers from Sales & Purchase Invoices
    // without double-counting amounts already settled via linked Vouchers/Checks.
    const autoInvoiceEntries: JournalEntry[] = useMemo(() => {
        return computeAutoInvoiceJournalEntries({
            salesInvoices,
            purchaseInvoices,
            vouchers,
            accounts,
            customers,
            suppliers,
        });
    }, [salesInvoices, purchaseInvoices, vouchers, accounts, customers, suppliers]);

    // Combined chronological journal entries
    const allJournalEntries = useMemo(() => {
        return [...journalEntries, ...autoInvoiceEntries].sort((a, b) => a.date.localeCompare(b.date));
    }, [journalEntries, autoInvoiceEntries]);

    // Account totals & balances across all entries + opening balances
    const accountBalancesMap = useMemo(() => {
        const map = new Map<
            string,
            {
                opening: number;
                periodDebit: number;
                periodCredit: number;
                totalDebitWithOpening: number;
                totalCreditWithOpening: number;
                netBalance: number; // Positive in account's normal direction, negative if reversed
            }
        >();

        sortedAccounts.forEach(acc => {
            const normal = acc.resolvedNormal;
            const opening = acc.resolvedOpening;
            map.set(acc.id, {
                opening,
                periodDebit: 0,
                periodCredit: 0,
                totalDebitWithOpening: normal === 'مدين' ? opening : 0,
                totalCreditWithOpening: normal === 'دائن' ? opening : 0,
                netBalance: opening,
            });
        });

        allJournalEntries.forEach(entry => {
            entry.lines.forEach(line => {
                const stat = map.get(line.accountId);
                if (!stat) return;
                const acc = accountLookup.get(line.accountId);
                const normal = acc ? acc.resolvedNormal : 'مدين';
                stat.periodDebit = round2(stat.periodDebit + line.debit);
                stat.periodCredit = round2(stat.periodCredit + line.credit);
                stat.totalDebitWithOpening = round2(stat.totalDebitWithOpening + line.debit);
                stat.totalCreditWithOpening = round2(stat.totalCreditWithOpening + line.credit);
                if (normal === 'مدين') {
                    stat.netBalance = round2(stat.totalDebitWithOpening - stat.totalCreditWithOpening);
                } else {
                    stat.netBalance = round2(stat.totalCreditWithOpening - stat.totalDebitWithOpening);
                }
            });
        });

        return map;
    }, [sortedAccounts, allJournalEntries, accountLookup]);

    // Ensure selectedAccountId stays valid if accounts change
    const activeAccount = useMemo(() => {
        return accountLookup.get(selectedAccountId) || sortedAccounts[0] || null;
    }, [accountLookup, selectedAccountId, sortedAccounts]);

    // General Ledger rows for the selected account
    const ledgerComputation = useMemo(() => {
        if (!activeAccount) {
            return {
                openingPriorBalance: 0,
                rows: [] as LedgerRow[],
                totalDebit: 0,
                totalCredit: 0,
                closingBalance: 0,
            };
        }

        const normal = activeAccount.resolvedNormal;
        let running = activeAccount.resolvedOpening;
        let openingPriorBalance = activeAccount.resolvedOpening;
        const rows: LedgerRow[] = [];
        let totalDebit = 0;
        let totalCredit = 0;

        allJournalEntries.forEach(entry => {
            entry.lines.forEach(line => {
                if (line.accountId !== activeAccount.id) return;
                const delta = normal === 'مدين' ? line.debit - line.credit : line.credit - line.debit;

                // If dateFrom is set and entry is strictly before dateFrom, roll into prior balance
                if (ledgerDateFrom && entry.date < ledgerDateFrom) {
                    openingPriorBalance = round2(openingPriorBalance + delta);
                    running = round2(running + delta);
                    return;
                }
                if (ledgerDateTo && entry.date > ledgerDateTo) {
                    return;
                }
                if (ledgerSourceFilter !== 'all' && (entry.source || 'manual') !== ledgerSourceFilter) {
                    return;
                }

                running = round2(running + delta);
                totalDebit = round2(totalDebit + line.debit);
                totalCredit = round2(totalCredit + line.credit);

                rows.push({
                    entryId: entry.id,
                    date: entry.date,
                    reference: entry.reference || entry.id,
                    description: entry.description,
                    lineDescription: line.description,
                    source: entry.source || 'manual',
                    debit: round2(line.debit),
                    credit: round2(line.credit),
                    runningBalance: running,
                });
            });
        });

        return {
            openingPriorBalance,
            rows,
            totalDebit,
            totalCredit,
            closingBalance: running,
        };
    }, [activeAccount, allJournalEntries, ledgerDateFrom, ledgerDateTo, ledgerSourceFilter]);

    // Check if Egyptian chart needs sync (missing codes or missing standard accounts)
    const missingStandardCount = useMemo(() => {
        const existingIds = new Set(accounts.map(a => a.id));
        const missingAccounts = EGYPTIAN_STANDARD_ACCOUNTS.filter(std => !existingIds.has(std.id)).length;
        const missingCodes = accounts.filter(a => !a.code).length;
        return missingAccounts + missingCodes;
    }, [accounts]);

    const handleSyncEgyptianChart = () => {
        const stdById = new Map(EGYPTIAN_STANDARD_ACCOUNTS.map(s => [s.id, s]));
        setAccounts(prev => {
            const updatedExisting = prev.map(acc => {
                const std = stdById.get(acc.id);
                if (!std) {
                    return {
                        ...acc,
                        normalBalance: acc.normalBalance || DEFAULT_NORMAL_BALANCE[acc.type],
                    };
                }
                return {
                    ...acc,
                    code: acc.code || std.code,
                    normalBalance: acc.normalBalance || std.normalBalance,
                    description: acc.description || std.description,
                };
            });
            const existingIds = new Set(updatedExisting.map(a => a.id));
            const additions = EGYPTIAN_STANDARD_ACCOUNTS.filter(std => !existingIds.has(std.id));
            return [...updatedExisting, ...additions];
        });
        notify('success', 'تم تطبيق وتحديث الدليل المحاسبي المصري القياسي وحسابات الضرائب بنجاح.');
    };

    // Account CRUD Modal handlers
    const openCreateAccountModal = () => {
        setEditingAccount(null);
        setAccType('أصل');
        setAccNormalBalance('مدين');
        setAccCode('1109');
        setAccName('');
        setAccOpeningBalance('0');
        setAccDescription('');
        setAccFormError('');
        setIsAccountModalOpen(true);
    };

    const openEditAccountModal = (acc: typeof sortedAccounts[number]) => {
        setEditingAccount(acc);
        setAccCode(acc.resolvedCode);
        setAccName(acc.name);
        setAccType(acc.type);
        setAccNormalBalance(acc.resolvedNormal);
        setAccOpeningBalance(String(acc.resolvedOpening));
        setAccDescription(acc.description || '');
        setAccFormError('');
        setIsAccountModalOpen(true);
    };

    const handleTypeChangeInModal = (newType: AccountType) => {
        setAccType(newType);
        setAccNormalBalance(DEFAULT_NORMAL_BALANCE[newType]);
        if (!editingAccount) {
            const prefix = newType === 'أصل' ? '1' : newType === 'خصم' ? '2' : newType === 'حقوق ملكية' ? '3' : newType === 'إيراد' ? '4' : '5';
            const sameTypeCount = accounts.filter(a => a.type === newType).length + 1;
            setAccCode(`${prefix}${String(100 + sameTypeCount).padStart(3, '0')}`);
        }
    };

    const handleSaveAccount = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmedName = accName.trim();
        const trimmedCode = accCode.trim();
        const opening = Number(accOpeningBalance) || 0;

        if (!trimmedName || !trimmedCode) {
            setAccFormError('يرجى إدخال كود الحساب واسم الحساب.');
            return;
        }
        const duplicateCode = accounts.some(a => a.code === trimmedCode && a.id !== editingAccount?.id);
        if (duplicateCode) {
            setAccFormError(`كود الحساب "${toArabicDigits(trimmedCode)}" مستخدم بالفعل في الدليل.`);
            return;
        }

        if (editingAccount) {
            setAccounts(prev =>
                prev.map(a =>
                    a.id === editingAccount.id
                        ? {
                              ...a,
                              code: trimmedCode,
                              name: trimmedName,
                              type: accType,
                              normalBalance: accNormalBalance,
                              openingBalance: opening,
                              description: accDescription.trim(),
                          }
                        : a
                )
            );
            notify('success', `تم تحديث الحساب "${trimmedName}" بنجاح.`);
        } else {
            const newAcc: Account = {
                id: `acc_${Date.now()}`,
                code: trimmedCode,
                name: trimmedName,
                type: accType,
                normalBalance: accNormalBalance,
                openingBalance: opening,
                description: accDescription.trim(),
            };
            setAccounts(prev => [...prev, newAcc]);
            notify('success', `تمت إضافة الحساب "${trimmedName}" إلى الدليل.`);
        }
        setIsAccountModalOpen(false);
    };

    const handleDeleteAccount = (id: string) => {
        const targetAcc = accounts.find(a => a.id === id);
        if (Math.abs(targetAcc?.openingBalance ?? 0) > 0.01) {
            setConfirmDeleteAccountId(null);
            notify('error', 'لا يمكن حذف حساب يمتلك رصيداً افتتاحياً غير صفري؛ صفّر الرصيد الافتتاحي أولاً.');
            return;
        }
        const hasMovements = allJournalEntries.some(entry => entry.lines.some(l => l.accountId === id));
        if (hasMovements) {
            setConfirmDeleteAccountId(null);
            notify('error', 'لا يمكن حذف حساب مرتبط بقيود يومية أو فواتير مسجلة.');
            return;
        }
        const hasVoucherRef = vouchers.some(
            v =>
                v.fromAccountId === id ||
                v.toAccountId === id ||
                (v.checkInstallments || []).some(inst => inst.accountId === id)
        );
        if (hasVoucherRef) {
            setConfirmDeleteAccountId(null);
            notify('error', 'لا يمكن حذف حساب مرتبط بسندات مالية أو شيكات.');
            return;
        }
        setAccounts(prev => prev.filter(a => a.id !== id));
        setConfirmDeleteAccountId(null);
        notify('success', 'تم حذف الحساب من الدليل.');
    };

    // Journal Entry Modal handlers
    const jeTotalDebit = useMemo(() => round2(jeLines.reduce((s, l) => s + (Number(l.debit) || 0), 0)), [jeLines]);
    const jeTotalCredit = useMemo(() => round2(jeLines.reduce((s, l) => s + (Number(l.credit) || 0), 0)), [jeLines]);
    const jeDiff = round2(Math.abs(jeTotalDebit - jeTotalCredit));
    const isJeBalanced = jeTotalDebit > 0 && jeDiff < 0.01;

    const openNewJournalModal = () => {
        setJeDate(new Date().toISOString().split('T')[0]);
        setJeReference(`JV-${String(journalEntries.length + 1).padStart(4, '0')}`);
        setJeDescription('');
        setJeSource('manual');
        setJeLines([
            { accountId: sortedAccounts[0]?.id || '', debit: 0, credit: 0, description: '' },
            { accountId: sortedAccounts[1]?.id || sortedAccounts[0]?.id || '', debit: 0, credit: 0, description: '' },
        ]);
        setJeFormError('');
        setIsJournalModalOpen(true);
    };

    const updateJeLine = (index: number, patch: Partial<JournalEntryLine>) => {
        setJeLines(prev =>
            prev.map((line, i) => {
                if (i !== index) return line;
                const next = { ...line, ...patch };
                if (patch.debit !== undefined && patch.debit > 0) next.credit = 0;
                if (patch.credit !== undefined && patch.credit > 0) next.debit = 0;
                return next;
            })
        );
    };

    const handleSaveJournalEntry = (e: React.FormEvent) => {
        e.preventDefault();
        if (!jeDescription.trim()) {
            setJeFormError('يرجى كتابة بيان القيد المحاسبي.');
            return;
        }
        const validLines = jeLines
            .map(l => ({
                accountId: l.accountId,
                debit: round2(Number(l.debit) || 0),
                credit: round2(Number(l.credit) || 0),
                description: l.description?.trim(),
            }))
            .filter(l => l.accountId && (l.debit > 0 || l.credit > 0));

        if (validLines.length < 2) {
            setJeFormError('يجب أن يتضمن القيد سطرين ماليين على الأقل.');
            return;
        }
        const sumD = round2(validLines.reduce((s, l) => s + l.debit, 0));
        const sumC = round2(validLines.reduce((s, l) => s + l.credit, 0));
        if (Math.abs(sumD - sumC) >= 0.01) {
            setJeFormError('يجب أن يتساوى إجمالي الجانب المدين مع إجمالي الجانب الدائن قبل الترحيل.');
            return;
        }

        const newEntry: JournalEntry = {
            id: getNextJournalId(journalEntries),
            date: jeDate,
            reference: jeReference.trim() || undefined,
            description: jeDescription.trim(),
            source: jeSource,
            lines: validLines,
        };
        const validation = validateJournalEntry(newEntry, accounts.map(account => account.id));
        if (!validation.ok) {
            setJeFormError(validation.error || 'بيانات القيد غير صالحة.');
            return;
        }
        setJournalEntries(prev => [...prev, newEntry]);
        setIsJournalModalOpen(false);
        notify('success', `تم ترحيل قيد اليومية (${toArabicDigits(newEntry.reference || newEntry.id)}) وتحديث دفتر الأستاذ وميزان المراجعة.`);
    };

    const handleDeleteManualEntry = (id: string) => {
        setJournalEntries(prev => prev.filter(e => e.id !== id));
        setConfirmDeleteEntryId(null);
        notify('success', 'تم حذف القيد اليدوي وإعادة احتساب الأرصدة.');
    };

    // Filtered Chart Accounts
    const filteredChartAccounts = useMemo(() => {
        const q = chartSearch.trim().toLowerCase();
        return sortedAccounts.filter(acc => {
            if (chartFilterType !== 'الكل' && acc.type !== chartFilterType) return false;
            if (!q) return true;
            return acc.name.toLowerCase().includes(q) || acc.resolvedCode.toLowerCase().includes(q);
        });
    }, [sortedAccounts, chartFilterType, chartSearch]);

    // Filtered Journal Entries (newest first for display)
    const filteredJournalEntries = useMemo(() => {
        const q = journalSearch.trim().toLowerCase();
        return [...allJournalEntries]
            .reverse()
            .filter(entry => {
                if (journalSourceFilter !== 'all' && (entry.source || 'manual') !== journalSourceFilter) return false;
                if (!q) return true;
                return (
                    entry.description.toLowerCase().includes(q) ||
                    (entry.reference || '').toLowerCase().includes(q) ||
                    entry.id.toLowerCase().includes(q)
                );
            });
    }, [allJournalEntries, journalSearch, journalSourceFilter]);

    // Trial Balance computation
    const trialBalanceData = useMemo(() => {
        const rows = sortedAccounts.map(acc => {
            const stat = accountBalancesMap.get(acc.id) || {
                opening: 0,
                periodDebit: 0,
                periodCredit: 0,
                totalDebitWithOpening: 0,
                totalCreditWithOpening: 0,
                netBalance: 0,
            };
            const diff = round2(stat.totalDebitWithOpening - stat.totalCreditWithOpening);
            const debitBalance = diff > 0 ? diff : 0;
            const creditBalance = diff < 0 ? Math.abs(diff) : 0;
            return {
                account: acc,
                totalDebit: stat.totalDebitWithOpening,
                totalCredit: stat.totalCreditWithOpening,
                debitBalance,
                creditBalance,
            };
        });

        const visibleRows = trialHideZero
            ? rows.filter(r => r.totalDebit > 0 || r.totalCredit > 0)
            : rows;

        const sums = rows.reduce(
            (acc, r) => ({
                totalDebit: round2(acc.totalDebit + r.totalDebit),
                totalCredit: round2(acc.totalCredit + r.totalCredit),
                debitBalance: round2(acc.debitBalance + r.debitBalance),
                creditBalance: round2(acc.creditBalance + r.creditBalance),
            }),
            { totalDebit: 0, totalCredit: 0, debitBalance: 0, creditBalance: 0 }
        );

        const isBalanced = Math.abs(sums.debitBalance - sums.creditBalance) < 0.01;
        return { visibleRows, sums, isBalanced };
    }, [sortedAccounts, accountBalancesMap, trialHideZero]);

    // Summary KPIs across the Egyptian Chart
    const financialSummary = useMemo(() => {
        let totalAssets = 0;
        let totalLiabilities = 0;
        let totalRevenue = 0;
        let totalExpenses = 0;

        sortedAccounts.forEach(acc => {
            const stat = accountBalancesMap.get(acc.id);
            if (!stat) return;
            if (acc.type === 'أصل') totalAssets += stat.netBalance;
            else if (acc.type === 'خصم') totalLiabilities += stat.netBalance;
            else if (acc.type === 'إيراد') totalRevenue += stat.netBalance;
            else if (acc.type === 'مصروف') totalExpenses += stat.netBalance;
        });

        return {
            totalAssets: round2(totalAssets),
            totalLiabilities: round2(totalLiabilities),
            totalRevenue: round2(totalRevenue),
            totalExpenses: round2(totalExpenses),
            netIncome: round2(totalRevenue - totalExpenses),
        };
    }, [sortedAccounts, accountBalancesMap]);

    // CSV Exporters (UTF-8 BOM for Arabic Excel)
    const exportLedgerCsv = () => {
        if (!activeAccount) return;
        const headers = ['التاريخ', 'المرجع', 'المصدر', 'البيان', 'مدين', 'دائن', 'الرصيد المتحرك'];
        const lines = [
            headers.join(','),
            `,,رصيد أول المدة / ما قبله,,,"${ledgerComputation.openingPriorBalance.toFixed(2)}"`,
            ...ledgerComputation.rows.map(r =>
                [
                    r.date,
                    `"${r.reference}"`,
                    `"${SOURCE_LABELS[r.source]}"`,
                    `"${(r.lineDescription || r.description).replace(/"/g, '""')}"`,
                    r.debit.toFixed(2),
                    r.credit.toFixed(2),
                    r.runningBalance.toFixed(2),
                ].join(',')
            ),
        ];
        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `ledger_${activeAccount.resolvedCode}_${new Date().toISOString().split('T')[0]}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const exportTrialBalanceCsv = () => {
        const headers = ['الكود', 'اسم الحساب', 'التصنيف', 'مجموع مدين', 'مجموع دائن', 'رصيد مدين', 'رصيد دائن'];
        const lines = [
            headers.join(','),
            ...trialBalanceData.visibleRows.map(r =>
                [
                    r.account.resolvedCode,
                    `"${r.account.name.replace(/"/g, '""')}"`,
                    r.account.type,
                    r.totalDebit.toFixed(2),
                    r.totalCredit.toFixed(2),
                    r.debitBalance.toFixed(2),
                    r.creditBalance.toFixed(2),
                ].join(',')
            ),
        ];
        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `trial_balance_${new Date().toISOString().split('T')[0]}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const exportLedgerExcel = () => {
        if (!activeAccount) return;
        const todayStr = new Date().toISOString().split('T')[0];
        const rows: (string | number)[][] = [
            [
                ledgerDateFrom || '—',
                '—',
                'رصيد افتتاحي',
                'رصيد أول المدة / ما قبله',
                0,
                0,
                round2(ledgerComputation.openingPriorBalance),
            ],
            ...ledgerComputation.rows.map(r => [
                r.date,
                r.reference,
                SOURCE_LABELS[r.source],
                r.lineDescription || r.description,
                round2(r.debit),
                round2(r.credit),
                round2(r.runningBalance),
            ]),
        ];

        exportTableToXlsx({
            fileName: `ledger_${activeAccount.resolvedCode}_${todayStr}`,
            sheetName: 'دفتر الأستاذ',
            title: `كشف حساب دفتر الأستاذ: ${activeAccount.resolvedCode} — ${activeAccount.name}`,
            subtitle: `تاريخ التصدير: ${todayStr}${ledgerDateFrom || ledgerDateTo ? ` · الفترة: ${ledgerDateFrom || '...'} إلى ${ledgerDateTo || '...'}` : ''}`,
            headers: ['التاريخ', 'المرجع', 'المصدر', 'البيان', 'مدين', 'دائن', 'الرصيد المتحرك'],
            rows,
            totalsRow: [
                'الإجمالي / الرصيد الختامي',
                '',
                '',
                '',
                round2(ledgerComputation.totalDebit),
                round2(ledgerComputation.totalCredit),
                round2(ledgerComputation.closingBalance),
            ],
        });
        notify('success', `تم تصدير دفتر الأستاذ لحساب "${activeAccount.name}" إلى Excel (.xlsx).`);
    };

    const exportTrialBalanceExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        const rows = trialBalanceData.visibleRows.map(r => [
            r.account.resolvedCode,
            r.account.name,
            r.account.type,
            round2(r.totalDebit),
            round2(r.totalCredit),
            round2(r.debitBalance),
            round2(r.creditBalance),
        ]);

        exportTableToXlsx({
            fileName: `trial_balance_${todayStr}`,
            sheetName: 'ميزان المراجعة',
            title: 'ميزان المراجعة بالمجاميع والأرصدة',
            subtitle: `تاريخ التصدير: ${todayStr} · الحالة: ${trialBalanceData.isBalanced ? 'متوازن محاسبياً' : 'غير متوازن'}`,
            headers: ['الكود', 'اسم الحساب', 'التصنيف', 'مجموع مدين', 'مجموع دائن', 'رصيد مدين', 'رصيد دائن'],
            rows,
            totalsRow: [
                'الإجمالي',
                '',
                '',
                trialBalanceData.sums.totalDebit,
                trialBalanceData.sums.totalCredit,
                trialBalanceData.sums.debitBalance,
                trialBalanceData.sums.creditBalance,
            ],
        });
        notify('success', 'تم تصدير ميزان المراجعة إلى Excel (.xlsx).');
    };

    const exportChartExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        let sumDebit = 0;
        let sumCredit = 0;

        const rows = filteredChartAccounts.map(acc => {
            const stat = accountBalancesMap.get(acc.id);
            const debitTotal = round2(stat?.totalDebitWithOpening ?? 0);
            const creditTotal = round2(stat?.totalCreditWithOpening ?? 0);
            const net = round2(stat?.netBalance ?? 0);
            sumDebit = round2(sumDebit + debitTotal);
            sumCredit = round2(sumCredit + creditTotal);
            return [acc.resolvedCode, acc.name, acc.type, acc.resolvedNormal, debitTotal, creditTotal, net];
        });

        exportTableToXlsx({
            fileName: `chart_of_accounts_${todayStr}`,
            sheetName: 'دليل الحسابات',
            title: 'الدليل المحاسبي وأرصدة الحسابات',
            subtitle: `تاريخ التصدير: ${todayStr} · عدد الحسابات: ${filteredChartAccounts.length}`,
            headers: ['الكود', 'اسم الحساب', 'التصنيف', 'الطبيعة', 'مدين', 'دائن', 'الرصيد الحالي'],
            rows,
            totalsRow: ['الإجمالي', '', '', '', sumDebit, sumCredit, ''],
        });
        notify('success', `تم تصدير ${formatArabicNumber(filteredChartAccounts.length)} حساب إلى Excel (.xlsx).`);
    };

    const exportJournalExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        let sumDebit = 0;
        let sumCredit = 0;

        const rows = filteredJournalEntries.flatMap(entry =>
            entry.lines.map(line => {
                const acc = accountLookup.get(line.accountId);
                const d = round2(line.debit);
                const c = round2(line.credit);
                sumDebit = round2(sumDebit + d);
                sumCredit = round2(sumCredit + c);
                return [
                    entry.date,
                    entry.reference || entry.id,
                    SOURCE_LABELS[entry.source || 'manual'],
                    entry.description,
                    acc?.resolvedCode || '',
                    acc?.name || 'حساب غير معروف',
                    d,
                    c,
                    line.description || '',
                ];
            })
        );

        exportTableToXlsx({
            fileName: `journal_entries_${todayStr}`,
            sheetName: 'دفتر اليومية',
            title: 'سجل القيود اليومية العامة',
            subtitle: `تاريخ التصدير: ${todayStr} · عدد القيود: ${filteredJournalEntries.length}`,
            headers: ['التاريخ', 'المرجع', 'المصدر', 'بيان القيد', 'كود الحساب', 'اسم الحساب', 'مدين', 'دائن', 'بيان السطر'],
            rows,
            totalsRow: ['الإجمالي', '', '', '', '', '', sumDebit, sumCredit, ''],
        });
        notify('success', `تم تصدير ${formatArabicNumber(filteredJournalEntries.length)} قيد يومية إلى Excel (.xlsx).`);
    };

    const openAccountInLedger = (accountId: string) => {
        setSelectedAccountId(accountId);
        setActiveTab('ledger');
    };

    const typeTextTone = (t: AccountType) => {
        switch (t) {
            case 'أصل':
                return 'text-sky-400';
            case 'خصم':
                return 'text-amber-400';
            case 'حقوق ملكية':
                return 'text-indigo-400';
            case 'إيراد':
                return 'text-emerald-400';
            case 'مصروف':
                return 'text-rose-400';
        }
    };

    return (
        <div className="space-y-6">
            {/* Header & Primary Action */}
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 no-print">
                <div>
                    <h2 className="text-3xl font-bold text-white">الحسابات العامة ودفتر الأستاذ</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        الدليل المحاسبي المصري المتكامل، دفتر الأستاذ العام، القيود اليومية، وميزان المراجعة التلقائي
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    {missingStandardCount > 0 && (
                        <button
                            type="button"
                            onClick={handleSyncEgyptianChart}
                            className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-indigo-300 border border-indigo-500/40 font-semibold py-2 px-4 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <DocumentTextIcon className="w-4 h-4" />
                            تحديث الدليل المحاسبي المصري القياسي
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={openNewJournalModal}
                        className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        قيد يومية جديد
                    </button>
                    <button
                        type="button"
                        onClick={() => requestOpenReport(activeTab === 'journal' ? 'acc_journal_book' : activeTab === 'ledger' ? 'acc_general_ledger' : 'acc_trial_balance')}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-sky-300 border border-gray-600 font-semibold py-2 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                    >
                        <ChartBarIcon className="w-4 h-4" />
                        القوائم بمركز التقارير
                    </button>
                    <button
                        type="button"
                        onClick={openCreateAccountModal}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-white border border-gray-600 font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        إضافة حساب
                    </button>
                </div>
            </div>

            {statusBanner && (
                <div
                    className={`p-3.5 rounded-xl border text-sm flex items-center gap-2.5 no-print ${
                        statusBanner.type === 'success'
                            ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                            : 'bg-red-950/50 border-red-500/40 text-red-300'
                    }`}
                >
                    {statusBanner.type === 'success' && <CheckCircleIcon className="w-5 h-5 text-emerald-400 shrink-0" />}
                    <span>{statusBanner.text}</span>
                </div>
            )}

            {/* Financial KPI Summary Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4 no-print">
                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الأصول (١xxx)</p>
                    <p className="text-xl font-bold text-sky-400 font-mono tabular-nums mt-1.5">
                        {formatAmount(financialSummary.totalAssets)} <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الخصوم (٢xxx)</p>
                    <p className="text-xl font-bold text-amber-400 font-mono tabular-nums mt-1.5">
                        {formatAmount(financialSummary.totalLiabilities)} <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي الإيرادات (٤xxx)</p>
                    <p className="text-xl font-bold text-emerald-400 font-mono tabular-nums mt-1.5">
                        {formatAmount(financialSummary.totalRevenue)} <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">التكاليف والمصروفات (٥xxx)</p>
                    <p className="text-xl font-bold text-rose-400 font-mono tabular-nums mt-1.5">
                        {formatAmount(financialSummary.totalExpenses)} <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">صافي الربح التشغيلي</p>
                    <p className={`text-xl font-bold font-mono tabular-nums mt-1.5 ${financialSummary.netIncome >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {formatAmount(financialSummary.netIncome)} <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
            </div>

            {/* Sub-Tab Navigation */}
            <div className="flex flex-wrap items-center gap-2 border-b border-gray-700/80 pb-3 no-print">
                {(
                    [
                        { key: 'ledger', label: 'دفتر الأستاذ العام' },
                        { key: 'chart', label: 'دليل الحسابات المصري' },
                        { key: 'journal', label: 'دفتر اليومية' },
                        { key: 'trial_balance', label: 'ميزان المراجعة' },
                    ] as { key: AccountingTab; label: string }[]
                ).map(tab => (
                    <button
                        key={tab.key}
                        type="button"
                        onClick={() => setActiveTab(tab.key)}
                        className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === tab.key
                                ? 'bg-indigo-600 text-white'
                                : 'bg-gray-800/80 text-gray-400 hover:text-white hover:bg-gray-700/70 border border-gray-700/70'
                        }`}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            {/* TAB 1: GENERAL LEDGER (دفتر الأستاذ العام) */}
            {activeTab === 'ledger' && (
                <div className="space-y-5">
                    {/* Filter Bar */}
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3 items-end no-print">
                        <div className="xl:col-span-4">
                            <label className="block text-xs font-medium text-gray-400 mb-1">الحساب المحاسبي</label>
                            <select
                                value={activeAccount?.id || ''}
                                onChange={e => setSelectedAccountId(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {sortedAccounts.map(acc => (
                                    <option key={acc.id} value={acc.id}>
                                        [{toArabicDigits(acc.resolvedCode)}] {acc.name} ({acc.type})
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="xl:col-span-2">
                            <label className="block text-xs font-medium text-gray-400 mb-1">من تاريخ</label>
                            <input
                                type="date"
                                value={ledgerDateFrom}
                                onChange={e => setLedgerDateFrom(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div className="xl:col-span-2">
                            <label className="block text-xs font-medium text-gray-400 mb-1">إلى تاريخ</label>
                            <input
                                type="date"
                                value={ledgerDateTo}
                                onChange={e => setLedgerDateTo(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>

                        <div className="xl:col-span-2">
                            <label className="block text-xs font-medium text-gray-400 mb-1">مصدر القيد</label>
                            <select
                                value={ledgerSourceFilter}
                                onChange={e => setLedgerSourceFilter(e.target.value as any)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                <option value="all">جميع القيود</option>
                                <option value="opening">قيود افتتاحية</option>
                                <option value="manual">قيود يدوية</option>
                                <option value="sales">فواتير المبيعات</option>
                                <option value="purchase">فواتير المشتريات</option>
                                <option value="voucher">السندات المالية</option>
                            </select>
                        </div>

                        <div className="xl:col-span-2 flex items-center gap-2 justify-end flex-wrap">
                            <button
                                type="button"
                                onClick={exportLedgerCsv}
                                className="inline-flex items-center justify-center gap-1.5 bg-gray-700 hover:bg-gray-600 text-white px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                title="تصدير CSV"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                CSV
                            </button>
                            <button
                                type="button"
                                onClick={exportLedgerExcel}
                                className="inline-flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                title="تصدير Excel (.xlsx)"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                Excel
                            </button>
                            <button
                                type="button"
                                onClick={() =>
                                    setStudioPrintState({
                                        open: true,
                                        autoPrint: !resolvePrintSettings(settings).showPreviewBeforePrint,
                                        target: 'ledger',
                                    })
                                }
                                className="inline-flex items-center justify-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <PrinterIcon className="w-4 h-4" />
                                معاينة وطباعة / PDF
                            </button>
                        </div>
                    </div>

                    {/* Printable General Ledger Sheet */}
                    {activeAccount && (
                        <div className="ledger-print-sheet bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                            {/* Print-only company banner */}
                            <div className="hidden print:flex justify-between items-start border-b border-gray-300 pb-4 mb-4">
                                <div>
                                    <h1 className="text-xl font-bold text-gray-900">{companyName}</h1>
                                    <p className="text-xs text-gray-600 font-mono mt-1">الرقم الضريبي: {toArabicDigits(taxNumber)}</p>
                                </div>
                                <div className="text-left">
                                    <p className="text-base font-bold text-gray-900">كشف حساب دفتر الأستاذ</p>
                                    <p className="text-xs text-gray-600 font-mono mt-1">{toArabicDigits(new Date().toLocaleDateString('ar-EG-u-nu-arab'))}</p>
                                </div>
                            </div>

                            {/* Account Identity & Period Totals Strip */}
                            <div className="p-5 border-b border-gray-700/70 print:border-gray-300 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                                <div>
                                    <div className="flex items-center gap-2.5 flex-wrap">
                                        <span className="font-mono text-sm font-bold text-indigo-400 print:text-gray-900 bg-gray-900/80 print:bg-gray-100 px-2.5 py-0.5 rounded border border-gray-700 print:border-gray-300">
                                            {toArabicDigits(activeAccount.resolvedCode)}
                                        </span>
                                        <h3 className="text-xl font-bold text-white print:text-gray-900">{activeAccount.name}</h3>
                                        <span className={`text-xs font-semibold ${typeTextTone(activeAccount.type)} print:text-gray-700`}>
                                            · {activeAccount.type} (طبيعته {activeAccount.resolvedNormal})
                                        </span>
                                    </div>
                                    {activeAccount.description && (
                                        <p className="text-xs text-gray-400 print:text-gray-600 mt-1">{activeAccount.description}</p>
                                    )}
                                </div>

                                <div className="flex flex-wrap items-center gap-6 text-sm">
                                    <div>
                                        <span className="block text-xs text-gray-400 print:text-gray-600">إجمالي مدين الفترة</span>
                                        <span className="font-mono tabular-nums font-bold text-emerald-400 print:text-gray-900">
                                            {formatAmount(ledgerComputation.totalDebit)} {currencySymbol}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="block text-xs text-gray-400 print:text-gray-600">إجمالي دائن الفترة</span>
                                        <span className="font-mono tabular-nums font-bold text-rose-400 print:text-gray-900">
                                            {formatAmount(ledgerComputation.totalCredit)} {currencySymbol}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="block text-xs text-gray-400 print:text-gray-600">الرصيد الختامي</span>
                                        <span className="font-mono tabular-nums font-bold text-white print:text-gray-900 text-base">
                                            {formatAmount(Math.abs(ledgerComputation.closingBalance))} {currencySymbol}{' '}
                                            <span className="text-xs font-normal text-indigo-300 print:text-gray-700">
                                                ({ledgerComputation.closingBalance >= 0 ? activeAccount.resolvedNormal : activeAccount.resolvedNormal === 'مدين' ? 'دائن' : 'مدين'})
                                            </span>
                                        </span>
                                    </div>
                                </div>
                            </div>

                            {/* Ledger Movement Table */}
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="bg-gray-900/60 print:bg-gray-100 border-b border-gray-700 print:border-gray-300 text-gray-400 print:text-gray-700 text-xs">
                                        <tr>
                                            <th className="py-3 px-4 font-medium">التاريخ</th>
                                            <th className="py-3 px-4 font-medium">المرجع</th>
                                            <th className="py-3 px-4 font-medium">المصدر</th>
                                            <th className="py-3 px-4 font-medium">البيان المحاسبي</th>
                                            <th className="py-3 px-4 font-medium text-left">مدين</th>
                                            <th className="py-3 px-4 font-medium text-left">دائن</th>
                                            <th className="py-3 px-4 font-medium text-left">الرصيد المتحرك</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70 print:divide-gray-200">
                                        {/* Opening / Brought Forward Row */}
                                        <tr className="bg-gray-900/30 print:bg-gray-50">
                                            <td className="py-3 px-4 font-mono tabular-nums text-xs text-gray-400 print:text-gray-600">
                                                {ledgerDateFrom ? toArabicDigits(ledgerDateFrom) : '—'}
                                            </td>
                                            <td className="py-3 px-4 font-mono text-xs text-gray-400 print:text-gray-600">OPENING</td>
                                            <td className="py-3 px-4 text-xs text-gray-400 print:text-gray-600">رصيد منقول</td>
                                            <td className="py-3 px-4 text-gray-300 print:text-gray-800 font-medium">
                                                رصيد أول المدة / رصيد ما قبل الفترة
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left text-gray-400">—</td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left text-gray-400">—</td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left font-bold text-white print:text-gray-900">
                                                {formatAmount(Math.abs(ledgerComputation.openingPriorBalance))} {currencySymbol}
                                            </td>
                                        </tr>

                                        {ledgerComputation.rows.length === 0 ? (
                                            <tr>
                                                <td colSpan={7} className="py-10 text-center text-gray-400 text-sm">
                                                    لا توجد حركات مسجلة لهذا الحساب ضمن الفلاتر المحددة.
                                                </td>
                                            </tr>
                                        ) : (
                                            ledgerComputation.rows.map((row, idx) => (
                                                <tr key={`${row.entryId}_${idx}`} className="hover:bg-gray-700/30 transition-colors">
                                                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-gray-300 print:text-gray-800 whitespace-nowrap">
                                                        {toArabicDigits(row.date)}
                                                    </td>
                                                    <td className="py-3 px-4 font-mono text-xs text-indigo-300 print:text-gray-800 whitespace-nowrap">
                                                        {toArabicDigits(row.reference)}
                                                    </td>
                                                    <td className="py-3 px-4 text-xs text-gray-400 print:text-gray-700 whitespace-nowrap">
                                                        {SOURCE_LABELS[row.source]}
                                                    </td>
                                                    <td className="py-3 px-4 text-gray-200 print:text-gray-900">
                                                        <div>{toArabicDigits(row.description)}</div>
                                                        {row.lineDescription && row.lineDescription !== row.description && (
                                                            <div className="text-xs text-gray-400 print:text-gray-600 mt-0.5">{toArabicDigits(row.lineDescription)}</div>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4 font-mono tabular-nums text-left text-emerald-400 print:text-gray-900 whitespace-nowrap">
                                                        {row.debit > 0 ? formatAmount(row.debit) : '—'}
                                                    </td>
                                                    <td className="py-3 px-4 font-mono tabular-nums text-left text-rose-400 print:text-gray-900 whitespace-nowrap">
                                                        {row.credit > 0 ? formatAmount(row.credit) : '—'}
                                                    </td>
                                                    <td className="py-3 px-4 font-mono tabular-nums text-left font-semibold text-white print:text-gray-900 whitespace-nowrap">
                                                        {formatAmount(Math.abs(row.runningBalance))}{' '}
                                                        <span className="text-[11px] font-normal text-gray-400 print:text-gray-600">
                                                            {row.runningBalance >= 0
                                                                ? activeAccount.resolvedNormal
                                                                : activeAccount.resolvedNormal === 'مدين'
                                                                ? 'دائن'
                                                                : 'مدين'}
                                                        </span>
                                                    </td>
                                                </tr>
                                            ))
                                        )}
                                    </tbody>
                                    <tfoot className="bg-gray-900/70 print:bg-gray-100 border-t border-gray-700 print:border-gray-300 font-semibold">
                                        <tr>
                                            <td colSpan={4} className="py-3 px-4 text-gray-300 print:text-gray-900">
                                                إجمالي حركات الفترة ({formatArabicNumber(ledgerComputation.rows.length)} حركة)
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left text-emerald-400 print:text-gray-900">
                                                {formatAmount(ledgerComputation.totalDebit)}
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left text-rose-400 print:text-gray-900">
                                                {formatAmount(ledgerComputation.totalCredit)}
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left text-white print:text-gray-900">
                                                {formatAmount(Math.abs(ledgerComputation.closingBalance))} {currencySymbol}
                                            </td>
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* TAB 2: EGYPTIAN CHART OF ACCOUNTS (دليل الحسابات المصري) */}
            {activeTab === 'chart' && (
                <div className="space-y-4">
                    <div className="flex flex-col md:flex-row justify-between items-stretch md:items-center gap-3">
                        {/* Category Filter Buttons */}
                        <div className="flex flex-wrap items-center gap-1.5">
                            {(['الكل', ...ACCOUNT_TYPES] as const).map(typeOpt => (
                                <button
                                    key={typeOpt}
                                    type="button"
                                    onClick={() => setChartFilterType(typeOpt)}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                                        chartFilterType === typeOpt
                                            ? 'bg-indigo-600 text-white'
                                            : 'bg-gray-800 text-gray-400 hover:text-white border border-gray-700/70'
                                    }`}
                                >
                                    {typeOpt}
                                </button>
                            ))}
                        </div>

                        {/* Search & Export */}
                        <div className="flex items-center gap-2 w-full md:w-auto">
                            <div className="relative w-full md:w-72">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    placeholder="بحث برقم الكود أو اسم الحساب..."
                                    value={chartSearch}
                                    onChange={e => setChartSearch(e.target.value)}
                                    className="w-full bg-gray-800 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <button
                                type="button"
                                onClick={exportChartExcel}
                                className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                تصدير Excel
                            </button>
                        </div>
                    </div>

                    <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                        <div className="overflow-x-auto">
                            <table className="w-full text-right text-sm">
                                <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                    <tr>
                                        <th className="py-3 px-4 font-medium">الكود</th>
                                        <th className="py-3 px-4 font-medium">اسم الحساب</th>
                                        <th className="py-3 px-4 font-medium">التصنيف</th>
                                        <th className="py-3 px-4 font-medium">الطبيعة</th>
                                        <th className="py-3 px-4 font-medium text-left">مدين</th>
                                        <th className="py-3 px-4 font-medium text-left">دائن</th>
                                        <th className="py-3 px-4 font-medium text-left">الرصيد الحالي</th>
                                        <th className="py-3 px-4 font-medium text-center">إجراءات</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700/70">
                                    {filteredChartAccounts.length === 0 ? (
                                        <tr>
                                            <td colSpan={8} className="py-10 text-center text-gray-400">
                                                لا توجد حسابات مطابقة لمعايير البحث الحالية.
                                            </td>
                                        </tr>
                                    ) : (
                                        filteredChartAccounts.map(acc => {
                                            const stat = accountBalancesMap.get(acc.id);
                                            const debitTotal = stat?.totalDebitWithOpening ?? 0;
                                            const creditTotal = stat?.totalCreditWithOpening ?? 0;
                                            const net = stat?.netBalance ?? 0;
                                            const isConfirming = confirmDeleteAccountId === acc.id;

                                            return (
                                                <tr key={acc.id} className="hover:bg-gray-700/30 transition-colors">
                                                    <td className="py-3 px-4 font-mono tabular-nums text-indigo-300 font-semibold">
                                                        {toArabicDigits(acc.resolvedCode)}
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        <button
                                                            type="button"
                                                            onClick={() => openAccountInLedger(acc.id)}
                                                            className="font-semibold text-white hover:text-indigo-300 text-right transition-colors"
                                                        >
                                                            {acc.name}
                                                        </button>
                                                        {acc.description && (
                                                            <p className="text-xs text-gray-400 mt-0.5">{acc.description}</p>
                                                        )}
                                                    </td>
                                                    <td className={`py-3 px-4 text-xs font-semibold ${typeTextTone(acc.type)}`}>
                                                        {acc.type}
                                                    </td>
                                                    <td className="py-3 px-4 text-xs text-gray-300">{acc.resolvedNormal}</td>
                                                    <td className="py-3 px-4 font-mono tabular-nums text-left text-emerald-400">
                                                        {formatAmount(debitTotal)}
                                                    </td>
                                                    <td className="py-3 px-4 font-mono tabular-nums text-left text-rose-400">
                                                        {formatAmount(creditTotal)}
                                                    </td>
                                                    <td className="py-3 px-4 font-mono tabular-nums text-left font-bold text-white whitespace-nowrap">
                                                        {formatAmount(Math.abs(net))} {currencySymbol}
                                                    </td>
                                                    <td className="py-3 px-4 text-center whitespace-nowrap">
                                                        {isConfirming ? (
                                                            <div className="inline-flex items-center gap-1.5">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleDeleteAccount(acc.id)}
                                                                    className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                                                                >
                                                                    تأكيد
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setConfirmDeleteAccountId(null)}
                                                                    className="px-2 py-1 rounded bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs"
                                                                >
                                                                    إلغاء
                                                                </button>
                                                            </div>
                                                        ) : (
                                                            <div className="inline-flex items-center gap-1.5">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openAccountInLedger(acc.id)}
                                                                    className="px-2.5 py-1 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-200 hover:text-white text-xs font-medium transition-colors"
                                                                >
                                                                    الأستاذ
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openEditAccountModal(acc)}
                                                                    className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                                    title="تعديل الحساب"
                                                                >
                                                                    <PencilIcon className="w-4 h-4" />
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setConfirmDeleteAccountId(acc.id)}
                                                                    className="p-1.5 rounded-md bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
                                                                    title="حذف الحساب"
                                                                >
                                                                    <TrashIcon className="w-4 h-4" />
                                                                </button>
                                                            </div>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* TAB 3: JOURNAL ENTRIES (دفتر اليومية) */}
            {activeTab === 'journal' && (
                <div className="space-y-4">
                    <div className="flex flex-col md:flex-row justify-between items-stretch md:items-center gap-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                            {(
                                [
                                    { key: 'all', label: 'الكل' },
                                    { key: 'manual', label: 'قيود يدوية' },
                                    { key: 'opening', label: 'قيود افتتاحية' },
                                    { key: 'sales', label: 'مبيعات آلية' },
                                    { key: 'purchase', label: 'مشتريات آلية' },
                                    { key: 'voucher', label: 'سندات مالية' },
                                ] as const
                            ).map(src => (
                                <button
                                    key={src.key}
                                    type="button"
                                    onClick={() => setJournalSourceFilter(src.key)}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                                        journalSourceFilter === src.key
                                            ? 'bg-indigo-600 text-white'
                                            : 'bg-gray-800 text-gray-400 hover:text-white border border-gray-700/70'
                                    }`}
                                >
                                    {src.label}
                                </button>
                            ))}
                        </div>

                        <div className="flex items-center gap-2 w-full md:w-auto">
                            <div className="relative w-full md:w-72">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    placeholder="بحث برقم القيد أو البيان..."
                                    value={journalSearch}
                                    onChange={e => setJournalSearch(e.target.value)}
                                    className="w-full bg-gray-800 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <button
                                type="button"
                                onClick={exportJournalExcel}
                                disabled={filteredJournalEntries.length === 0}
                                className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                تصدير Excel
                            </button>
                        </div>
                    </div>

                    {filteredJournalEntries.length === 0 ? (
                        <div className="bg-gray-800/90 p-10 rounded-xl border border-gray-700/70 text-center text-gray-400 text-sm">
                            لا توجد قيود يومية مطابقة للفلتر الحالي.
                        </div>
                    ) : (
                        <div className="space-y-4">
                            {filteredJournalEntries.map(entry => {
                                const isAuto = entry.source === 'sales' || entry.source === 'purchase';
                                const entryDebit = round2(entry.lines.reduce((s, l) => s + l.debit, 0));
                                const entryCredit = round2(entry.lines.reduce((s, l) => s + l.credit, 0));
                                const isConfirming = confirmDeleteEntryId === entry.id;

                                return (
                                    <div key={entry.id} className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                                        <div className="p-4 border-b border-gray-700/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gray-900/40">
                                            <div className="flex flex-wrap items-center gap-3">
                                                <span className="font-mono text-xs font-bold text-indigo-300 bg-gray-900 px-2.5 py-1 rounded border border-gray-700">
                                                    {toArabicDigits(entry.reference || entry.id)}
                                                </span>
                                                <span className="font-mono tabular-nums text-xs text-gray-400">{toArabicDigits(entry.date)}</span>
                                                <span className="text-xs font-medium text-gray-300">
                                                    · {SOURCE_LABELS[entry.source || 'manual']}
                                                </span>
                                                <span className="text-sm font-semibold text-white">{toArabicDigits(entry.description)}</span>
                                            </div>

                                            <div className="flex items-center gap-3 shrink-0">
                                                <span className="text-xs font-mono tabular-nums text-emerald-400">
                                                    إجمالي القيد: {formatAmount(entryDebit)} {currencySymbol}
                                                </span>
                                                {!isAuto && (
                                                    isConfirming ? (
                                                        <div className="inline-flex items-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={() => handleDeleteManualEntry(entry.id)}
                                                                className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                                                            >
                                                                تأكيد الحذف
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setConfirmDeleteEntryId(null)}
                                                                className="px-2 py-1 rounded bg-gray-700 text-gray-200 text-xs"
                                                            >
                                                                إلغاء
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            onClick={() => setConfirmDeleteEntryId(entry.id)}
                                                            className="p-1.5 rounded-md bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
                                                            title="حذف القيد اليدوي"
                                                        >
                                                            <TrashIcon className="w-4 h-4" />
                                                        </button>
                                                    )
                                                )}
                                            </div>
                                        </div>

                                        <div className="overflow-x-auto">
                                            <table className="w-full text-right text-sm">
                                                <thead className="text-gray-400 text-xs border-b border-gray-700/50">
                                                    <tr>
                                                        <th className="py-2.5 px-4 font-medium w-24">الكود</th>
                                                        <th className="py-2.5 px-4 font-medium">الحساب</th>
                                                        <th className="py-2.5 px-4 font-medium">البيان التفصيلي</th>
                                                        <th className="py-2.5 px-4 font-medium text-left w-36">مدين</th>
                                                        <th className="py-2.5 px-4 font-medium text-left w-36">دائن</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-gray-700/40">
                                                    {entry.lines.map((line, i) => {
                                                        const acc = accountLookup.get(line.accountId);
                                                        return (
                                                            <tr key={i} className="hover:bg-gray-700/20">
                                                                <td className="py-2.5 px-4 font-mono text-xs text-indigo-300">
                                                                    {acc?.resolvedCode ? toArabicDigits(acc.resolvedCode) : '—'}
                                                                </td>
                                                                <td className="py-2.5 px-4">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => acc && openAccountInLedger(acc.id)}
                                                                        className="font-medium text-gray-200 hover:text-indigo-300 transition-colors"
                                                                    >
                                                                        {acc?.name || line.accountId}
                                                                    </button>
                                                                </td>
                                                                <td className="py-2.5 px-4 text-xs text-gray-400">
                                                                    {line.description ? toArabicDigits(line.description) : '—'}
                                                                </td>
                                                                <td className="py-2.5 px-4 font-mono tabular-nums text-left text-emerald-400">
                                                                    {line.debit > 0 ? formatAmount(line.debit) : '—'}
                                                                </td>
                                                                <td className="py-2.5 px-4 font-mono tabular-nums text-left text-rose-400">
                                                                    {line.credit > 0 ? formatAmount(line.credit) : '—'}
                                                                </td>
                                                            </tr>
                                                        );
                                                    })}
                                                </tbody>
                                                <tfoot className="bg-gray-900/30 border-t border-gray-700/60 text-xs font-semibold">
                                                    <tr>
                                                        <td colSpan={3} className="py-2 px-4 text-gray-400">الإجمالي</td>
                                                        <td className="py-2 px-4 font-mono tabular-nums text-left text-emerald-400">
                                                            {formatAmount(entryDebit)}
                                                        </td>
                                                        <td className="py-2 px-4 font-mono tabular-nums text-left text-rose-400">
                                                            {formatAmount(entryCredit)}
                                                        </td>
                                                    </tr>
                                                </tfoot>
                                            </table>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {/* TAB 4: TRIAL BALANCE (ميزان المراجعة) */}
            {activeTab === 'trial_balance' && (
                <div className="space-y-4">
                    <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 no-print">
                        <div className="flex items-center gap-4 flex-wrap">
                            <label className="inline-flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={trialHideZero}
                                    onChange={e => setTrialHideZero(e.target.checked)}
                                    className="rounded border-gray-600 bg-gray-800 text-indigo-600 focus:ring-indigo-500"
                                />
                                <span>إخفاء الحسابات الصفرية</span>
                            </label>
                            <span
                                className={`text-xs font-semibold ${
                                    trialBalanceData.isBalanced ? 'text-emerald-400' : 'text-amber-400'
                                }`}
                            >
                                {trialBalanceData.isBalanced
                                    ? 'حالة الميزان: متوازن محاسبياً ✓'
                                    : `تنبيه: يوجد فرق افتتاحي قدره ${formatAmount(Math.abs(trialBalanceData.sums.debitBalance - trialBalanceData.sums.creditBalance))} ${currencySymbol}`}
                            </span>
                        </div>

                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={exportTrialBalanceCsv}
                                className="inline-flex items-center gap-1.5 bg-gray-700 hover:bg-gray-600 text-white px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                تصدير CSV
                            </button>
                            <button
                                type="button"
                                onClick={exportTrialBalanceExcel}
                                className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <ArrowDownTrayIcon className="w-4 h-4" />
                                تصدير Excel
                            </button>
                            <button
                                type="button"
                                onClick={() =>
                                    setStudioPrintState({
                                        open: true,
                                        autoPrint: !resolvePrintSettings(settings).showPreviewBeforePrint,
                                        target: 'trial_balance',
                                    })
                                }
                                className="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                            >
                                <PrinterIcon className="w-4 h-4" />
                                معاينة وطباعة / PDF
                            </button>
                        </div>
                    </div>

                    <div className="ledger-print-sheet bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                        <div className="hidden print:flex justify-between items-start border-b border-gray-300 pb-4 mb-4 p-4">
                            <div>
                                <h1 className="text-xl font-bold text-gray-900">{companyName}</h1>
                                <p className="text-xs text-gray-600 font-mono mt-1">الرقم الضريبي: {toArabicDigits(taxNumber)}</p>
                            </div>
                            <div className="text-left">
                                <p className="text-base font-bold text-gray-900">ميزان المراجعة بالمجاميع والأرصدة</p>
                                <p className="text-xs text-gray-600 font-mono mt-1">{toArabicDigits(new Date().toLocaleDateString('ar-EG-u-nu-arab'))}</p>
                            </div>
                        </div>

                        <div className="overflow-x-auto">
                            <table className="w-full text-right text-sm">
                                <thead className="bg-gray-900/60 print:bg-gray-100 border-b border-gray-700 print:border-gray-300 text-gray-400 print:text-gray-700 text-xs">
                                    <tr>
                                        <th className="py-3 px-4 font-medium">الكود</th>
                                        <th className="py-3 px-4 font-medium">اسم الحساب</th>
                                        <th className="py-3 px-4 font-medium">التصنيف</th>
                                        <th className="py-3 px-4 font-medium text-left">مجموع مدين</th>
                                        <th className="py-3 px-4 font-medium text-left">مجموع دائن</th>
                                        <th className="py-3 px-4 font-medium text-left">رصيد مدين</th>
                                        <th className="py-3 px-4 font-medium text-left">رصيد دائن</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700/70 print:divide-gray-200">
                                    {trialBalanceData.visibleRows.map(row => (
                                        <tr key={row.account.id} className="hover:bg-gray-700/30 transition-colors">
                                            <td className="py-3 px-4 font-mono tabular-nums text-indigo-300 print:text-gray-900 font-semibold">
                                                {toArabicDigits(row.account.resolvedCode)}
                                            </td>
                                            <td className="py-3 px-4">
                                                <button
                                                    type="button"
                                                    onClick={() => openAccountInLedger(row.account.id)}
                                                    className="font-medium text-white print:text-gray-900 hover:text-indigo-300 text-right"
                                                >
                                                    {row.account.name}
                                                </button>
                                            </td>
                                            <td className={`py-3 px-4 text-xs font-semibold ${typeTextTone(row.account.type)} print:text-gray-700`}>
                                                {row.account.type}
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left text-gray-300 print:text-gray-900">
                                                {formatAmount(row.totalDebit)}
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left text-gray-300 print:text-gray-900">
                                                {formatAmount(row.totalCredit)}
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left font-semibold text-emerald-400 print:text-gray-900">
                                                {row.debitBalance > 0 ? formatAmount(row.debitBalance) : '—'}
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-left font-semibold text-rose-400 print:text-gray-900">
                                                {row.creditBalance > 0 ? formatAmount(row.creditBalance) : '—'}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot className="bg-gray-900/70 print:bg-gray-100 border-t-2 border-gray-600 print:border-gray-400 font-bold">
                                    <tr>
                                        <td colSpan={3} className="py-3.5 px-4 text-white print:text-gray-900">
                                            الإجمالي العام ({currencySymbol})
                                        </td>
                                        <td className="py-3.5 px-4 font-mono tabular-nums text-left text-white print:text-gray-900">
                                            {formatAmount(trialBalanceData.sums.totalDebit)}
                                        </td>
                                        <td className="py-3.5 px-4 font-mono tabular-nums text-left text-white print:text-gray-900">
                                            {formatAmount(trialBalanceData.sums.totalCredit)}
                                        </td>
                                        <td className="py-3.5 px-4 font-mono tabular-nums text-left text-emerald-400 print:text-gray-900">
                                            {formatAmount(trialBalanceData.sums.debitBalance)}
                                        </td>
                                        <td className="py-3.5 px-4 font-mono tabular-nums text-left text-rose-400 print:text-gray-900">
                                            {formatAmount(trialBalanceData.sums.creditBalance)}
                                        </td>
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal 1: Add / Edit Account */}
            <Modal
                isOpen={isAccountModalOpen}
                onClose={() => setIsAccountModalOpen(false)}
                title={editingAccount ? `تعديل الحساب: ${editingAccount.name}` : 'إضافة حساب محاسبي جديد'}
            >
                <form onSubmit={handleSaveAccount} className="space-y-4">
                    {accFormError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {accFormError}
                        </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">الكود المحاسبي</label>
                            <input
                                type="text"
                                required
                                value={accCode}
                                onChange={e => setAccCode(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 font-mono text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                placeholder="مثال: ١١٠٦"
                            />
                        </div>
                        <div className="sm:col-span-2">
                            <label className="block text-xs font-medium text-gray-300 mb-1">اسم الحساب</label>
                            <input
                                type="text"
                                required
                                value={accName}
                                onChange={e => setAccName(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                placeholder="مثال: بنك مصر - حساب التوفير"
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">تصنيف الحساب</label>
                            <select
                                value={accType}
                                onChange={e => handleTypeChangeInModal(e.target.value as AccountType)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm"
                            >
                                <option value="أصل">أصل</option>
                                <option value="خصم">خصم (التزامات)</option>
                                <option value="حقوق ملكية">حقوق ملكية</option>
                                <option value="إيراد">إيراد</option>
                                <option value="مصروف">مصروف</option>
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">الطبيعة المحاسبية</label>
                            <select
                                value={accNormalBalance}
                                onChange={e => setAccNormalBalance(e.target.value as AccountNormalBalance)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm"
                            >
                                <option value="مدين">مدين</option>
                                <option value="دائن">دائن</option>
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">الرصيد الافتتاحي ({currencySymbol})</label>
                            <ArabicNumberInput
                                step={0.01}
                                min={0}
                                allowEmpty={true}
                                value={accOpeningBalance}
                                onTextChange={val => setAccOpeningBalance(val)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1">وصف الحساب (اختياري)</label>
                        <input
                            type="text"
                            value={accDescription}
                            onChange={e => setAccDescription(e.target.value)}
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm"
                            placeholder="توضيح استخدام الحساب في القيود اليومية..."
                        />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsAccountModalOpen(false)}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg text-sm"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-lg text-sm"
                        >
                            {editingAccount ? 'حفظ التعديلات' : 'حفظ الحساب'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Modal 2: Create Balanced Journal Entry */}
            <Modal
                isOpen={isJournalModalOpen}
                onClose={() => setIsJournalModalOpen(false)}
                title="إنشاء قيد يومية مزدوج"
            >
                <form onSubmit={handleSaveJournalEntry} className="space-y-4">
                    {jeFormError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {jeFormError}
                        </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">التاريخ</label>
                            <input
                                type="date"
                                required
                                value={jeDate}
                                onChange={e => setJeDate(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 font-mono text-sm"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">رقم المرجع / السند</label>
                            <input
                                type="text"
                                value={jeReference}
                                onChange={e => setJeReference(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 font-mono text-sm"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1">نوع القيد</label>
                            <select
                                value={jeSource}
                                onChange={e => setJeSource(e.target.value as 'manual' | 'opening')}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm"
                            >
                                <option value="manual">قيد يومية يدوي</option>
                                <option value="opening">قيد افتتاحي</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1">البيان العام للقيد</label>
                        <input
                            type="text"
                            required
                            value={jeDescription}
                            onChange={e => setJeDescription(e.target.value)}
                            placeholder="مثال: سداد مصروفات نقل وشحن نقداً من الصندوق"
                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm"
                        />
                    </div>

                    {/* Journal Lines */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-gray-300">أطراف القيد المحاسبي</span>
                            <button
                                type="button"
                                onClick={() =>
                                    setJeLines(prev => [
                                        ...prev,
                                        { accountId: sortedAccounts[0]?.id || '', debit: 0, credit: 0, description: '' },
                                    ])
                                }
                                className="text-xs text-indigo-400 hover:text-indigo-300 font-semibold inline-flex items-center gap-1"
                            >
                                <PlusIcon className="w-3.5 h-3.5" />
                                إضافة سطر
                            </button>
                        </div>

                        <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                            {jeLines.map((line, idx) => (
                                <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-gray-900/50 p-2 rounded-lg border border-gray-700/70">
                                    <div className="col-span-5">
                                        <select
                                            value={line.accountId}
                                            onChange={e => updateJeLine(idx, { accountId: e.target.value })}
                                            className="w-full bg-gray-800 text-white px-2 py-1.5 rounded border border-gray-700 text-xs"
                                        >
                                            {sortedAccounts.map(a => (
                                                <option key={a.id} value={a.id}>
                                                    [{toArabicDigits(a.resolvedCode)}] {a.name}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="col-span-3">
                                        <ArabicNumberInput
                                            min={0}
                                            step={0.01}
                                            allowEmpty={true}
                                            placeholder="مدين"
                                            value={line.debit === 0 ? '' : line.debit}
                                            onValueChange={val => updateJeLine(idx, { debit: val })}
                                            className="w-full bg-gray-800 text-emerald-300 px-2 py-1.5 rounded border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                        />
                                    </div>
                                    <div className="col-span-3">
                                        <ArabicNumberInput
                                            min={0}
                                            step={0.01}
                                            allowEmpty={true}
                                            placeholder="دائن"
                                            value={line.credit === 0 ? '' : line.credit}
                                            onValueChange={val => updateJeLine(idx, { credit: val })}
                                            className="w-full bg-gray-800 text-rose-300 px-2 py-1.5 rounded border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                        />
                                    </div>
                                    <div className="col-span-1 flex justify-center">
                                        {jeLines.length > 2 && (
                                            <button
                                                type="button"
                                                onClick={() => setJeLines(prev => prev.filter((_, i) => i !== idx))}
                                                className="text-gray-400 hover:text-red-400 p-1"
                                                title="حذف السطر"
                                            >
                                                <TrashIcon className="w-4 h-4" />
                                            </button>
                                        )}
                                    </div>
                                    <div className="col-span-12">
                                        <input
                                            type="text"
                                            placeholder="شرح السطر (اختياري)..."
                                            value={line.description || ''}
                                            onChange={e => updateJeLine(idx, { description: e.target.value })}
                                            className="w-full bg-gray-800/70 text-gray-300 px-2 py-1 rounded border border-gray-700/60 text-xs"
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Equilibrium Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg bg-gray-900/70 border border-gray-700 text-xs">
                        <div className="flex items-center gap-4">
                            <span className="text-gray-400">
                                إجمالي المدين: <strong className="font-mono tabular-nums text-emerald-400">{formatAmount(jeTotalDebit)}</strong>
                            </span>
                            <span className="text-gray-400">
                                إجمالي الدائن: <strong className="font-mono tabular-nums text-rose-400">{formatAmount(jeTotalCredit)}</strong>
                            </span>
                        </div>
                        <span className={`font-semibold font-mono tabular-nums ${isJeBalanced ? 'text-emerald-400' : 'text-amber-400'}`}>
                            {isJeBalanced ? 'القيد متوازن ✓' : `الفرق: ${formatAmount(jeDiff)}`}
                        </span>
                    </div>

                    <div className="flex justify-end gap-3 pt-3 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsJournalModalOpen(false)}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg text-sm"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            disabled={!isJeBalanced}
                            className={`px-6 py-2 font-semibold rounded-lg text-sm transition-colors ${
                                isJeBalanced
                                    ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                                    : 'bg-gray-700 text-gray-400 cursor-not-allowed'
                            }`}
                        >
                            ترحيل القيد
                        </button>
                    </div>
                </form>
            </Modal>

            <PrintPreviewModal
                isOpen={studioPrintState.open}
                onClose={() => setStudioPrintState(prev => ({ ...prev, open: false }))}
                payload={(() => {
                    if (!studioPrintState.open) return null;

                    if (studioPrintState.target === 'trial_balance') {
                        const p: TablePrintPayload = {
                            kind: 'table',
                            domain: 'report',
                            docKey: 'acc_trial_balance_print',
                            title: 'ميزان المراجعة بالمجاميع والأرصدة',
                            subtitle: trialBalanceData.isBalanced
                                ? 'حالة الميزان: متوازن محاسبياً ✓'
                                : `تنبيه: فرق افتتاحي ${formatAmount(
                                      Math.abs(trialBalanceData.sums.debitBalance - trialBalanceData.sums.creditBalance)
                                  )} ${currencySymbol}`,
                            currencySymbol,
                            companyName: settings?.companyName || companyName,
                            taxNumber: settings?.taxNumber || taxNumber,
                            companyPhone: settings?.companyPhone,
                            companyAddress: settings?.companyAddress,
                            kpis: [
                                { label: 'مجموع الحركات المدينة', value: `${formatAmount(trialBalanceData.sums.totalDebit)} ${currencySymbol}` },
                                { label: 'مجموع الحركات الدائنة', value: `${formatAmount(trialBalanceData.sums.totalCredit)} ${currencySymbol}` },
                                { label: 'إجمالي الأرصدة المدينة', value: `${formatAmount(trialBalanceData.sums.debitBalance)} ${currencySymbol}`, tone: 'emerald' },
                                { label: 'إجمالي الأرصدة الدائنة', value: `${formatAmount(trialBalanceData.sums.creditBalance)} ${currencySymbol}`, tone: 'rose' },
                            ],
                            columns: [
                                { key: 'code', label: 'الكود', mono: true },
                                { key: 'name', label: 'اسم الحساب' },
                                { key: 'type', label: 'التصنيف' },
                                { key: 'sumDebit', label: 'مجموع مدين', align: 'left', mono: true },
                                { key: 'sumCredit', label: 'مجموع دائن', align: 'left', mono: true },
                                { key: 'balDebit', label: 'رصيد مدين', align: 'left', mono: true },
                                { key: 'balCredit', label: 'رصيد دائن', align: 'left', mono: true },
                            ],
                            rows: trialBalanceData.visibleRows.map(row => ({
                                id: row.account.id,
                                cells: {
                                    code: { display: toArabicDigits(row.account.resolvedCode), bold: true },
                                    name: { display: row.account.name, bold: true },
                                    type: { display: row.account.type },
                                    sumDebit: { display: formatAmount(row.totalDebit) },
                                    sumCredit: { display: formatAmount(row.totalCredit) },
                                    balDebit: {
                                        display: row.debitBalance > 0 ? formatAmount(row.debitBalance) : '—',
                                        tone: row.debitBalance > 0 ? 'emerald' : 'default',
                                        bold: row.debitBalance > 0,
                                    },
                                    balCredit: {
                                        display: row.creditBalance > 0 ? formatAmount(row.creditBalance) : '—',
                                        tone: row.creditBalance > 0 ? 'rose' : 'default',
                                        bold: row.creditBalance > 0,
                                    },
                                },
                            })),
                            totalsRow: {
                                code: { display: 'الإجمالي' },
                                name: { display: `${formatArabicNumber(trialBalanceData.visibleRows.length)} حساب` },
                                type: { display: '' },
                                sumDebit: { display: formatAmount(trialBalanceData.sums.totalDebit) },
                                sumCredit: { display: formatAmount(trialBalanceData.sums.totalCredit) },
                                balDebit: { display: formatAmount(trialBalanceData.sums.debitBalance) },
                                balCredit: { display: formatAmount(trialBalanceData.sums.creditBalance) },
                            },
                            signatures: ['إعداد المحاسب العام', 'المراجع المالي', 'اعتماد المدير المالي'],
                        };
                        return p;
                    }

                    if (!activeAccount) return null;
                    const p: TablePrintPayload = {
                        kind: 'table',
                        domain: 'statement',
                        docKey: `acc_ledger:${activeAccount.id}`,
                        title: `كشف حساب دفتر الأستاذ — ${activeAccount.name}`,
                        subtitle: `${toArabicDigits(activeAccount.resolvedCode)} · ${activeAccount.type} (طبيعته ${activeAccount.resolvedNormal})`,
                        docRef: activeAccount.resolvedCode,
                        currencySymbol,
                        companyName: settings?.companyName || companyName,
                        taxNumber: settings?.taxNumber || taxNumber,
                        companyPhone: settings?.companyPhone,
                        companyAddress: settings?.companyAddress,
                        kpis: [
                            { label: 'رصيد أول المدة', value: `${formatAmount(Math.abs(ledgerComputation.openingPriorBalance))} ${currencySymbol}` },
                            { label: 'إجمالي مدين الفترة', value: `${formatAmount(ledgerComputation.totalDebit)} ${currencySymbol}`, tone: 'emerald' },
                            { label: 'إجمالي دائن الفترة', value: `${formatAmount(ledgerComputation.totalCredit)} ${currencySymbol}`, tone: 'rose' },
                            {
                                label: 'الرصيد الختامي',
                                value: `${formatAmount(Math.abs(ledgerComputation.closingBalance))} ${currencySymbol} (${
                                    ledgerComputation.closingBalance >= 0
                                        ? activeAccount.resolvedNormal
                                        : activeAccount.resolvedNormal === 'مدين'
                                        ? 'دائن'
                                        : 'مدين'
                                })`,
                                tone: 'indigo',
                            },
                        ],
                        columns: [
                            { key: 'date', label: 'التاريخ', mono: true },
                            { key: 'reference', label: 'المرجع', mono: true },
                            { key: 'source', label: 'المصدر' },
                            { key: 'description', label: 'البيان المحاسبي' },
                            { key: 'debit', label: 'مدين', align: 'left', mono: true },
                            { key: 'credit', label: 'دائن', align: 'left', mono: true },
                            { key: 'running', label: 'الرصيد المتحرك', align: 'left', mono: true },
                        ],
                        rows: [
                            {
                                id: 'opening',
                                cells: {
                                    date: { display: ledgerDateFrom ? toArabicDigits(ledgerDateFrom) : '—' },
                                    reference: { display: 'OPENING' },
                                    source: { display: 'رصيد منقول' },
                                    description: { display: 'رصيد أول المدة / رصيد ما قبل الفترة', bold: true },
                                    debit: { display: '—' },
                                    credit: { display: '—' },
                                    running: { display: `${formatAmount(Math.abs(ledgerComputation.openingPriorBalance))} ${currencySymbol}`, bold: true },
                                },
                            },
                            ...ledgerComputation.rows.map((r, idx) => ({
                                id: `${r.entryId}_${idx}`,
                                cells: {
                                    date: { display: toArabicDigits(r.date) },
                                    reference: { display: toArabicDigits(r.reference) },
                                    source: { display: SOURCE_LABELS[r.source] },
                                    description: {
                                        display: toArabicDigits(
                                            r.lineDescription && r.lineDescription !== r.description
                                                ? `${r.description} — ${r.lineDescription}`
                                                : r.description
                                        ),
                                    },
                                    debit: { display: r.debit > 0 ? formatAmount(r.debit) : '—', tone: r.debit > 0 ? 'emerald' as const : 'default' as const },
                                    credit: { display: r.credit > 0 ? formatAmount(r.credit) : '—', tone: r.credit > 0 ? 'rose' as const : 'default' as const },
                                    running: {
                                        display: `${formatAmount(Math.abs(r.runningBalance))} ${
                                            r.runningBalance >= 0
                                                ? activeAccount.resolvedNormal
                                                : activeAccount.resolvedNormal === 'مدين'
                                                ? 'دائن'
                                                : 'مدين'
                                        }`,
                                        bold: true,
                                    },
                                },
                            })),
                        ],
                        totalsRow: {
                            date: { display: 'الإجمالي' },
                            reference: { display: '' },
                            source: { display: '' },
                            description: { display: `${formatArabicNumber(ledgerComputation.rows.length)} حركة` },
                            debit: { display: formatAmount(ledgerComputation.totalDebit) },
                            credit: { display: formatAmount(ledgerComputation.totalCredit) },
                            running: { display: `${formatAmount(Math.abs(ledgerComputation.closingBalance))} ${currencySymbol}` },
                        },
                        signatures: ['إعداد المحاسب', 'المراجعة والتدقيق'],
                    };
                    return p;
                })()}
                settings={settings}
                autoExecutePrintOnOpen={studioPrintState.autoPrint}
            />
        </div>
    );
};

export default Accounts;
