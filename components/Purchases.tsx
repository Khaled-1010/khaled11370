import React, { useMemo, useState } from 'react';
import type {
    Account,
    AppSettings,
    InvoiceItem,
    InvoiceStatus,
    Item,
    JournalEntry,
    PurchaseInvoice,
    SalesInvoice,
    Supplier,
    Transaction,
    Voucher,
    Warehouse,
} from '../types.ts';
import {
    buildInvoiceSettlementRecords,
    computeSupplierBalances,
    computeVoucherAppliedByInvoice,
    getCheckSettled,
    getNextJournalId,
    getNextVoucherNumber,
    resolveCoreAccountIds,
    round2,
} from '../utils/erpIntegrity.ts';
import { getAllowedWarehousesForUser } from '../utils/rbac.ts';
import { getLineBaseQuantity } from '../utils/units.ts';
import {
    getSupplierDeleteBlockReason,
    normalizeEmail,
    validatePurchasePayment,
    validateSupplierFields,
} from '../utils/purchases.ts';
import Modal, { ConfirmModal } from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import { formatArabicAmount, formatArabicNumber, toArabicDigits } from '../utils/arabicNumbers.ts';
import InvoiceBuilderModal from './InvoiceBuilderModal.tsx';
import InvoicePreviewModal, { type UnifiedInvoiceRecord } from './InvoicePreviewModal.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { TablePrintPayload } from './print/PrintableDocuments.tsx';
import { resolvePrintSettings } from '../utils/printService.ts';
import { exportTableToXlsx, exportWorkbookToXlsx } from '../utils/excelExport.ts';
import {
    ArrowDownTrayIcon,
    BanknotesIcon,
    CheckCircleIcon,
    DocumentTextIcon,
    EyeIcon,
    MagnifyingGlassIcon,
    PencilIcon,
    PlusIcon,
    PrinterIcon,
    ShoppingCartIcon,
    TrashIcon,
} from './icons/Icons.tsx';

interface PurchasesProps {
    suppliers: Supplier[];
    setSuppliers: React.Dispatch<React.SetStateAction<Supplier[]>>;
    purchaseInvoices: PurchaseInvoice[];
    setPurchaseInvoices: React.Dispatch<React.SetStateAction<PurchaseInvoice[]>>;
    items: Item[];
    setItems: React.Dispatch<React.SetStateAction<Item[]>>;
    warehouses: Warehouse[];
    transactions?: Transaction[];
    setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
    vouchers?: Voucher[];
    setVouchers?: React.Dispatch<React.SetStateAction<Voucher[]>>;
    accounts?: Account[];
    journalEntries?: JournalEntry[];
    setJournalEntries?: React.Dispatch<React.SetStateAction<JournalEntry[]>>;
    settings?: AppSettings;
    allowedWarehouseIds?: string[];
    canViewCosts?: boolean;
    currentUserName?: string;
}

type WorkspaceTab = 'invoices' | 'suppliers' | 'reorder';
type SupplierFilterMode = 'all' | 'active' | 'with_balance' | 'inactive';

const dummySetSales: React.Dispatch<React.SetStateAction<SalesInvoice[]>> = () => {};

function formatAmount(n: number): string {
    return formatArabicAmount(n);
}

function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]) {
    const csvContent =
        '\uFEFF' +
        [headers, ...rows]
            .map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
            .join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
}

const Purchases: React.FC<PurchasesProps> = ({
    suppliers,
    setSuppliers,
    purchaseInvoices,
    setPurchaseInvoices,
    items,
    setItems,
    warehouses,
    transactions = [],
    setTransactions,
    vouchers = [],
    setVouchers,
    accounts = [],
    journalEntries = [],
    setJournalEntries,
    settings,
    allowedWarehouseIds,
    canViewCosts = true,
    currentUserName,
}) => {
    const currencySymbol = settings?.currencySymbol || 'ج.م';

    // Workspace Tabs & Filters
    const [activeTab, setActiveTab] = useState<WorkspaceTab>('invoices');
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    // Invoice filters
    const [invoiceSearch, setInvoiceSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | InvoiceStatus>('all');
    const [selectedSupplierFilter, setSelectedSupplierFilter] = useState<string>('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');

    // Supplier directory filters
    const [supplierSearch, setSupplierSearch] = useState('');
    const [supplierModeFilter, setSupplierModeFilter] = useState<SupplierFilterMode>('all');

    // Modals state
    const [isSupplierModalOpen, setIsSupplierModalOpen] = useState(false);
    const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
    const [deletingSupplier, setDeletingSupplier] = useState<Supplier | null>(null);

    const [isInvoiceModalOpen, setIsInvoiceModalOpen] = useState(false);
    const [editingPurchaseInvoice, setEditingPurchaseInvoice] = useState<PurchaseInvoice | null>(null);
    const [builderInitialPartyId, setBuilderInitialPartyId] = useState<string | undefined>(undefined);
    const [builderInitialLines, setBuilderInitialLines] = useState<InvoiceItem[] | undefined>(undefined);
    const [builderInitialNotes, setBuilderInitialNotes] = useState<string | undefined>(undefined);

    const [previewRecord, setPreviewRecord] = useState<UnifiedInvoiceRecord | null>(null);
    const [deletingInvoice, setDeletingInvoice] = useState<PurchaseInvoice | null>(null);
    const [statementPrintState, setStatementPrintState] = useState<{ open: boolean; autoPrint: boolean }>({
        open: false,
        autoPrint: false,
    });

    // Settlement / Supplier Payment Modal state
    const [paymentModalState, setPaymentModalState] = useState<{
        isOpen: boolean;
        invoice: PurchaseInvoice | null;
        supplierId: string;
    }>({ isOpen: false, invoice: null, supplierId: '' });
    const [payAmount, setPayAmount] = useState<string>('');
    const [payMethod, setPayMethod] = useState<'نقدي' | 'تحويل بنكي'>('نقدي');
    const [payAccountId, setPayAccountId] = useState<string>('');
    const [payDate, setPayDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
    const [payNotes, setPayNotes] = useState<string>('');
    const [payError, setPayError] = useState<string>('');

    // Statement Modal state
    const [statementSupplier, setStatementSupplier] = useState<Supplier | null>(null);
    const [stmtDateFrom, setStmtDateFrom] = useState('');
    const [stmtDateTo, setStmtDateTo] = useState('');

    // Reorder selection
    const [selectedReorderIds, setSelectedReorderIds] = useState<Record<string, boolean>>({});
    const [reorderQuantities, setReorderQuantities] = useState<Record<string, number>>({});

    // Supplier form state
    const [supName, setSupName] = useState('');
    const [supCategory, setSupCategory] = useState('');
    const [supPhone, setSupPhone] = useState('');
    const [supEmail, setSupEmail] = useState('');
    const [supAddress, setSupAddress] = useState('');
    const [supContact, setSupContact] = useState('');
    const [supTaxNumber, setSupTaxNumber] = useState('');
    const [supPaymentTermsDays, setSupPaymentTermsDays] = useState<string>('30');
    const [supCreditLimit, setSupCreditLimit] = useState<string>('0');
    const [supIsActive, setSupIsActive] = useState<boolean>(true);
    const [supNotes, setSupNotes] = useState('');
    const [supFormError, setSupFormError] = useState('');

    const showStatus = (type: 'success' | 'error', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 5500);
    };

    const supplierMap = useMemo(() => new Map(suppliers.map(s => [s.id, s])), [suppliers]);
    const warehouseMap = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);
    const itemMap = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);

    const coreAccounts = useMemo(() => resolveCoreAccountIds(accounts), [accounts]);
    const treasuryAccounts = useMemo(() => {
        const filtered = accounts.filter(
            a => a.code === '1101' || a.code === '1102' || a.id === coreAccounts.cashId || a.id === coreAccounts.bankId || a.name.includes('الصندوق') || a.name.includes('البنك') || a.name.includes('خزينة')
        );
        return filtered.length > 0 ? filtered : accounts.filter(a => a.type === 'أصل');
    }, [accounts, coreAccounts]);

    const supplierBalances = useMemo(
        () => computeSupplierBalances(suppliers, purchaseInvoices, vouchers),
        [suppliers, purchaseInvoices, vouchers]
    );

    const voucherAppliedByInvoice = useMemo(() => computeVoucherAppliedByInvoice(vouchers), [vouchers]);

    const permittedWarehouses = useMemo(
        () =>
            getAllowedWarehousesForUser(
                { id: '', name: '', roleId: '', allowedWarehouseIds },
                warehouses
            ),
        [allowedWarehouseIds, warehouses]
    );
    const hasWarehouseScope = Boolean(allowedWarehouseIds && allowedWarehouseIds.length > 0);
    const permittedWarehouseIdsSet = useMemo(
        () => new Set(permittedWarehouses.map(w => w.id)),
        [permittedWarehouses]
    );
    const scopedPurchaseInvoices = useMemo(() => {
        if (!hasWarehouseScope) return purchaseInvoices;
        return purchaseInvoices.filter(inv => {
            const whId = inv.warehouseId || settings?.defaultWarehouseId || warehouses[0]?.id || '';
            return !whId || permittedWarehouseIdsSet.has(whId);
        });
    }, [purchaseInvoices, hasWarehouseScope, permittedWarehouseIdsSet, settings?.defaultWarehouseId, warehouses]);

    const lowStockItems = useMemo(() => {
        const activePermitted = permittedWarehouses.filter(w => w.isActive !== false);
        const targetWhIds = (activePermitted.length > 0 ? activePermitted : permittedWarehouses).map(w => w.id);
        return items
            .map(item => {
                const totalStock = targetWhIds.reduce((sum, whId) => sum + (Number(item.stock[whId]) || 0), 0);
                const suggestedQty = Math.max(1, item.reorderPoint * 2 - totalStock);
                return {
                    item,
                    totalStock,
                    deficit: Math.max(0, item.reorderPoint - totalStock),
                    suggestedQty,
                };
            })
            .filter(entry => entry.totalStock <= entry.item.reorderPoint)
            .sort((a, b) => a.totalStock - b.totalStock);
    }, [items, permittedWarehouses]);

    const kpis = useMemo(() => {
        let totalPurchases = 0;
        let totalPaidOnInvoices = 0;
        for (const inv of scopedPurchaseInvoices) {
            totalPurchases += inv.total;
            totalPaidOnInvoices += inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
        }
        let netPayables = 0;
        let openChecksTotal = 0;
        let unlinkedAdvances = 0;
        for (const summary of supplierBalances.values()) {
            netPayables += summary.netBalance;
            openChecksTotal += summary.openChecksRemaining;
            unlinkedAdvances += summary.unlinkedVouchersSettled;
        }
        return {
            totalPurchases: round2(totalPurchases),
            totalPaid: round2(totalPaidOnInvoices + unlinkedAdvances),
            netPayables: round2(netPayables),
            openChecksTotal: round2(openChecksTotal),
            lowStockCount: lowStockItems.length,
        };
    }, [scopedPurchaseInvoices, supplierBalances, lowStockItems.length]);

    const filteredInvoices = useMemo(() => {
        const q = invoiceSearch.trim().toLowerCase();
        return scopedPurchaseInvoices
            .filter(inv => {
                const status = inv.status ?? 'مدفوعة';
                if (selectedSupplierFilter !== 'all' && inv.supplierId !== selectedSupplierFilter) return false;
                if (statusFilter !== 'all' && status !== statusFilter) return false;
                if (dateFrom && inv.date < dateFrom) return false;
                if (dateTo && inv.date > dateTo) return false;
                if (q) {
                    const supNameText = (supplierMap.get(inv.supplierId)?.name || '').toLowerCase();
                    const notesText = (inv.notes || '').toLowerCase();
                    if (
                        !inv.id.toLowerCase().includes(q) &&
                        !supNameText.includes(q) &&
                        !notesText.includes(q)
                    ) {
                        return false;
                    }
                }
                return true;
            })
            .sort((a, b) => b.date.localeCompare(a.date));
    }, [scopedPurchaseInvoices, selectedSupplierFilter, statusFilter, dateFrom, dateTo, invoiceSearch, supplierMap]);

    const filteredSuppliers = useMemo(() => {
        const q = supplierSearch.trim().toLowerCase();
        return suppliers.filter(s => {
            const isActive = s.isActive !== false;
            const bal = supplierBalances.get(s.id)?.netBalance ?? 0;
            if (supplierModeFilter === 'active' && !isActive) return false;
            if (supplierModeFilter === 'inactive' && isActive) return false;
            if (supplierModeFilter === 'with_balance' && bal <= 0.01) return false;
            if (q) {
                const hay = [s.name, s.contact, s.phone || '', s.email || '', s.category || '', s.taxNumber || '']
                    .join(' ')
                    .toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }, [suppliers, supplierSearch, supplierModeFilter, supplierBalances]);

    // Chronological Supplier Statement rows (100% reconciled with computeSupplierBalances)
    const statementData = useMemo(() => {
        if (!statementSupplier) return null;
        const supId = statementSupplier.id;

        interface StmtRow {
            id: string;
            date: string;
            sortOrder: number;
            docRef: string;
            typeLabel: string;
            description: string;
            creditToSupplier: number; // increases payable (Purchase Invoice)
            debitPaidToSupplier: number; // decreases payable (Payments / Checks settled)
            balanceAfter: number;
            linkedInvoice?: PurchaseInvoice;
        }

        const rawEvents: Omit<StmtRow, 'balanceAfter'>[] = [];
        const supInvoices = purchaseInvoices.filter(inv => inv.supplierId === supId);

        for (const inv of supInvoices) {
            const itemNames = inv.items
                .map(
                    l =>
                        `${itemMap.get(l.itemId)?.name || 'صنف'} ×${formatArabicNumber(l.quantity)}${
                            l.unitName && l.unitFactor && l.unitFactor !== 1 ? ` ${l.unitName}` : ''
                        }`
                )
                .join('، ');
            rawEvents.push({
                id: `inv_${inv.id}`,
                date: inv.date,
                sortOrder: 1,
                docRef: toArabicDigits(inv.id),
                typeLabel: 'فاتورة مشتريات',
                description: itemNames || 'بنود مشتريات',
                creditToSupplier: round2(inv.total),
                debitPaidToSupplier: 0,
                linkedInvoice: inv,
            });

            const totalPaidOnInv = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const appliedViaVouchers = round2(voucherAppliedByInvoice.get(inv.id) || 0);
            const directPaidAtInvoice = round2(Math.max(0, totalPaidOnInv - appliedViaVouchers));
            if (directPaidAtInvoice > 0.01) {
                rawEvents.push({
                    id: `dir_${inv.id}`,
                    date: inv.date,
                    sortOrder: 2,
                    docRef: toArabicDigits(inv.id),
                    typeLabel: 'سداد مباشر بالفاتورة',
                    description: `دفع (${inv.paymentMethod || 'نقدي'}) عند إصدار الفاتورة ${toArabicDigits(inv.id)}`,
                    creditToSupplier: 0,
                    debitPaidToSupplier: directPaidAtInvoice,
                });
            }
        }

        const supVouchers = vouchers.filter(v => v.supplierId === supId);
        for (const v of supVouchers) {
            if (v.type === 'صرف شيك') {
                const insts = v.checkInstallments ?? [];
                if (insts.length > 0) {
                    insts.forEach((inst, idx) => {
                        rawEvents.push({
                            id: `chk_inst_${v.id}_${inst.id}`,
                            date: inst.date,
                            sortOrder: 3,
                            docRef: toArabicDigits(inst.reference || `${v.voucherNumber}/${idx + 1}`),
                            typeLabel: 'سداد قسط شيك',
                            description: `شيك رقم ${v.checkNumber ? toArabicDigits(v.checkNumber) : '—'} (${inst.method})${v.linkedInvoiceId ? ` · فاتورة ${toArabicDigits(v.linkedInvoiceId)}` : ''}`,
                            creditToSupplier: 0,
                            debitPaidToSupplier: round2(inst.amount),
                        });
                    });
                } else {
                    const settled = getCheckSettled(v);
                    if (settled > 0.01) {
                        rawEvents.push({
                            id: `chk_set_${v.id}`,
                            date: v.date,
                            sortOrder: 3,
                            docRef: toArabicDigits(v.voucherNumber),
                            typeLabel: 'تسوية شيك صادر',
                            description: `شيك رقم ${v.checkNumber ? toArabicDigits(v.checkNumber) : '—'} (${v.checkStatus || 'قيد السداد'})${v.linkedInvoiceId ? ` · فاتورة ${toArabicDigits(v.linkedInvoiceId)}` : ''}`,
                            creditToSupplier: 0,
                            debitPaidToSupplier: settled,
                        });
                    }
                }
            } else if (v.type === 'دفعة مورد' || v.type === 'صرف نقدي') {
                rawEvents.push({
                    id: `vch_${v.id}`,
                    date: v.date,
                    sortOrder: 3,
                    docRef: toArabicDigits(v.voucherNumber),
                    typeLabel: v.type,
                    description: `${v.paymentMethod}${v.linkedInvoiceId ? ` · سداد فاتورة ${toArabicDigits(v.linkedInvoiceId)}` : ' · دفعة على الحساب'}${v.notes ? ` — ${toArabicDigits(v.notes)}` : ''}`,
                    creditToSupplier: 0,
                    debitPaidToSupplier: round2(v.amount),
                });
            }
        }

        rawEvents.sort((a, b) => {
            const cmp = a.date.localeCompare(b.date);
            if (cmp !== 0) return cmp;
            return a.sortOrder - b.sortOrder;
        });

        let running = 0;
        let openingBeforeFilter = 0;
        let periodCredits = 0;
        let periodDebits = 0;
        const rows: StmtRow[] = [];

        for (const ev of rawEvents) {
            if (stmtDateFrom && ev.date < stmtDateFrom) {
                openingBeforeFilter = round2(openingBeforeFilter + ev.creditToSupplier - ev.debitPaidToSupplier);
                running = openingBeforeFilter;
                continue;
            }
            if (stmtDateTo && ev.date > stmtDateTo) {
                continue;
            }
            running = round2(running + ev.creditToSupplier - ev.debitPaidToSupplier);
            periodCredits = round2(periodCredits + ev.creditToSupplier);
            periodDebits = round2(periodDebits + ev.debitPaidToSupplier);
            rows.push({ ...ev, balanceAfter: running });
        }

        const summary = supplierBalances.get(supId);
        return {
            rows,
            openingBeforeFilter,
            periodCredits,
            periodDebits,
            closingBalance: running,
            openChecksCount: summary?.openChecksCount ?? 0,
            openChecksRemaining: summary?.openChecksRemaining ?? 0,
        };
    }, [statementSupplier, purchaseInvoices, vouchers, itemMap, voucherAppliedByInvoice, stmtDateFrom, stmtDateTo, supplierBalances]);

    // --- Handlers ---
    const openAddSupplier = () => {
        setEditingSupplier(null);
        setSupName('');
        setSupCategory('');
        setSupPhone('');
        setSupEmail('');
        setSupAddress('');
        setSupContact('');
        setSupTaxNumber('');
        setSupPaymentTermsDays('30');
        setSupCreditLimit('0');
        setSupIsActive(true);
        setSupNotes('');
        setSupFormError('');
        setIsSupplierModalOpen(true);
    };

    const openEditSupplier = (sup: Supplier) => {
        setEditingSupplier(sup);
        setSupName(sup.name);
        setSupCategory(sup.category || '');
        setSupPhone(sup.phone || '');
        setSupEmail(sup.email || '');
        setSupAddress(sup.address || '');
        setSupContact(sup.contact || '');
        setSupTaxNumber(sup.taxNumber || '');
        setSupPaymentTermsDays(sup.paymentTermsDays !== undefined ? String(sup.paymentTermsDays) : '30');
        setSupCreditLimit(sup.creditLimit !== undefined ? String(sup.creditLimit) : '0');
        setSupIsActive(sup.isActive !== false);
        setSupNotes(sup.notes || '');
        setSupFormError('');
        setIsSupplierModalOpen(true);
    };

    const handleSaveSupplier = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmedName = supName.trim();
        if (!trimmedName) {
            setSupFormError('يرجى إدخال اسم المورد.');
            return;
        }
        const termsVal = Math.max(0, Math.floor(Number(supPaymentTermsDays) || 0));
        const creditVal = round2(Math.max(0, Number(supCreditLimit) || 0));
        const supplierFieldError = validateSupplierFields(
            suppliers,
            {
                id: editingSupplier?.id || 'new_supplier',
                name: trimmedName,
                contact: supContact.trim() || [supPhone.trim(), supEmail.trim()].filter(Boolean).join(' / '),
                phone: supPhone.trim() || undefined,
                email: normalizeEmail(supEmail) || undefined,
                address: supAddress.trim() || undefined,
                taxNumber: supTaxNumber.trim() || undefined,
                category: supCategory.trim() || undefined,
                paymentTermsDays: termsVal,
                creditLimit: creditVal,
                isActive: supIsActive,
                notes: supNotes.trim() || undefined,
            },
            editingSupplier?.id,
        );
        if (supplierFieldError) {
            setSupFormError(supplierFieldError);
            return;
        }
        const composedContact =
            supContact.trim() || [supPhone.trim(), supEmail.trim()].filter(Boolean).join(' / ');

        const payload: Omit<Supplier, 'id'> = {
            name: trimmedName,
            contact: composedContact,
            phone: supPhone.trim() || undefined,
            email: supEmail.trim() || undefined,
            address: supAddress.trim() || undefined,
            taxNumber: supTaxNumber.trim() || undefined,
            category: supCategory.trim() || undefined,
            paymentTermsDays: termsVal,
            creditLimit: creditVal,
            isActive: supIsActive,
            notes: supNotes.trim() || undefined,
        };

        if (editingSupplier) {
            setSuppliers(prev =>
                prev.map(s => (s.id === editingSupplier.id ? { ...s, ...payload } : s))
            );
            if (statementSupplier?.id === editingSupplier.id) {
                setStatementSupplier({ ...editingSupplier, ...payload });
            }
            showStatus('success', `تم تحديث بيانات المورد "${trimmedName}".`);
        } else {
            const newSup: Supplier = {
                id: `sup_${Date.now()}`,
                ...payload,
            };
            setSuppliers(prev => [...prev, newSup]);
            showStatus('success', `تمت إضافة المورد "${trimmedName}" بنجاح.`);
        }
        setIsSupplierModalOpen(false);
    };

    const handleRequestDeleteSupplier = (sup: Supplier) => {
        const reason = getSupplierDeleteBlockReason({
            supplier: sup,
            suppliers,
            purchaseInvoices,
            vouchers,
        });
        if (reason) {
            showStatus('error', reason);
            return;
        }
        setDeletingSupplier(sup);
    };

    const handleConfirmDeleteSupplier = () => {
        if (!deletingSupplier) return;
        const name = deletingSupplier.name;
        setSuppliers(prev => prev.filter(s => s.id !== deletingSupplier.id));
        if (selectedSupplierFilter === deletingSupplier.id) {
            setSelectedSupplierFilter('all');
        }
        if (statementSupplier?.id === deletingSupplier.id) {
            setStatementSupplier(null);
        }
        setDeletingSupplier(null);
        showStatus('success', `تم حذف المورد "${name}" من دليل الموردين.`);
    };

    // Open New Purchase Invoice
    const openNewPurchaseInvoice = (opts?: { supplierId?: string; lines?: InvoiceItem[]; notes?: string }) => {
        setEditingPurchaseInvoice(null);
        setBuilderInitialPartyId(opts?.supplierId);
        setBuilderInitialLines(opts?.lines);
        setBuilderInitialNotes(opts?.notes);
        setIsInvoiceModalOpen(true);
    };

    const openEditPurchaseInvoice = (inv: PurchaseInvoice) => {
        setPreviewRecord(null);
        setEditingPurchaseInvoice(inv);
        setBuilderInitialPartyId(undefined);
        setBuilderInitialLines(undefined);
        setBuilderInitialNotes(undefined);
        setIsInvoiceModalOpen(true);
    };

    // Quick full mark paid (from InvoicePreviewModal action bar)
    const handleMarkPaid = (record: UnifiedInvoiceRecord) => {
        const res = buildInvoiceSettlementRecords({
            kind: 'purchase',
            invoice: record.invoice,
            customers: [],
            suppliers,
            vouchers,
            accounts,
            journalEntries,
        });
        if (res.alreadyPaid) return;

        if (res.newJournalEntry && setJournalEntries) {
            setJournalEntries(prev => [...prev, res.newJournalEntry!]);
        }
        if (res.newVoucher && setVouchers) {
            setVouchers(prev => [res.newVoucher!, ...prev]);
        }

        setPurchaseInvoices(prev =>
            prev.map(inv =>
                inv.id === record.invoice.id
                    ? { ...inv, status: res.newStatus, paidAmount: res.newPaidTotal }
                    : inv
            )
        );
        setPreviewRecord(prev =>
            prev && prev.invoice.id === record.invoice.id
                ? ({
                      ...prev,
                      invoice: { ...prev.invoice, status: res.newStatus, paidAmount: res.newPaidTotal },
                  } as UnifiedInvoiceRecord)
                : prev
        );
        showStatus(
            'success',
            res.newVoucher
                ? `تم سداد الفاتورة ${toArabicDigits(record.invoice.id)} وإصدار سند الدفعة ${toArabicDigits(res.newVoucher.voucherNumber)}.`
                : `تم تأكيد سداد الفاتورة ${toArabicDigits(record.invoice.id)}.`
        );
    };

    // Open Settlement / Payment Modal (invoice-linked or general supplier payment)
    const openPaymentModal = (opts: { invoice?: PurchaseInvoice; supplierId?: string }) => {
        const inv = opts.invoice || null;
        const supId = inv ? inv.supplierId : (opts.supplierId || suppliers[0]?.id || '');
        const invRemaining = inv
            ? round2(Math.max(0, inv.total - (inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0))))
            : Math.max(0, supplierBalances.get(supId)?.netBalance ?? 0);
        const inferredBank = inv && (inv.paymentMethod === 'تحويل بنكي' || inv.paymentMethod === 'بطاقة');
        const defaultMethod: 'نقدي' | 'تحويل بنكي' = inferredBank ? 'تحويل بنكي' : 'نقدي';
        const defaultAcc = defaultMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId;

        setPaymentModalState({ isOpen: true, invoice: inv, supplierId: supId });
        setPayAmount(invRemaining > 0.01 ? String(round2(invRemaining)) : '');
        setPayMethod(defaultMethod);
        setPayAccountId(defaultAcc);
        setPayDate(new Date().toISOString().split('T')[0]);
        setPayNotes(inv ? `سداد من فاتورة المشتريات ${toArabicDigits(inv.id)}` : '');
        setPayError('');
    };

    const handlePayMethodChange = (nextMethod: 'نقدي' | 'تحويل بنكي') => {
        setPayMethod(nextMethod);
        const preferred = nextMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId;
        if (preferred) setPayAccountId(preferred);
    };

    const handleSubmitPayment = (e: React.FormEvent) => {
        e.preventDefault();
        setPayError('');
        const numericAmount = round2(Number(payAmount));
        if (!paymentModalState.supplierId) {
            setPayError('يرجى تحديد المورد.');
            return;
        }

        const paymentSupplier = supplierMap.get(paymentModalState.supplierId);
        const paymentValidation = validatePurchasePayment({
            invoice: paymentModalState.invoice || undefined,
            supplier: paymentModalState.invoice ? undefined : paymentSupplier,
            amount: numericAmount,
            currentSupplierBalance: paymentModalState.invoice
                ? undefined
                : supplierBalances.get(paymentModalState.supplierId)?.netBalance,
            payDate,
            treasuryAccountId: payAccountId || (payMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId),
        });
        if (paymentValidation.ok === false) {
            setPayError(paymentValidation.error);
            return;
        }

        if (paymentModalState.invoice) {
            const inv = paymentModalState.invoice;
            const res = buildInvoiceSettlementRecords({
                kind: 'purchase',
                invoice: inv,
                customers: [],
                suppliers,
                vouchers,
                accounts,
                journalEntries,
                amount: numericAmount,
                paymentMethod: payMethod,
                treasuryAccountId: payAccountId || undefined,
                date: payDate,
                notes: payNotes,
            });
            if (res.alreadyPaid || res.paidDelta <= 0) {
                setPayError('الفاتورة مسددة بالكامل بالفعل.');
                return;
            }

            if (res.newJournalEntry && setJournalEntries) {
                setJournalEntries(prev => [...prev, res.newJournalEntry!]);
            }
            if (res.newVoucher && setVouchers) {
                setVouchers(prev => [res.newVoucher!, ...prev]);
            }
            setPurchaseInvoices(prev =>
                prev.map(p =>
                    p.id === inv.id ? { ...p, status: res.newStatus, paidAmount: res.newPaidTotal } : p
                )
            );
            setPreviewRecord(prev =>
                prev && prev.invoice.id === inv.id
                    ? ({
                          ...prev,
                          invoice: { ...prev.invoice, status: res.newStatus, paidAmount: res.newPaidTotal },
                      } as UnifiedInvoiceRecord)
                    : prev
            );
            setPaymentModalState({ isOpen: false, invoice: null, supplierId: '' });
            showStatus(
                'success',
                `تم تسجيل دفعة بقيمة ${formatAmount(res.paidDelta)} ${currencySymbol} للفاتورة ${toArabicDigits(inv.id)}${
                    res.newVoucher ? ` (${toArabicDigits(res.newVoucher.voucherNumber)})` : ''
                }.`
            );
            return;
        }

        // Unlinked general supplier payment (دفعة مورد على الحساب)
        const sup = supplierMap.get(paymentModalState.supplierId);
        const partyName = sup?.name || 'مورد';
        const treasuryAccId =
            payAccountId || (payMethod === 'تحويل بنكي' ? coreAccounts.bankId : coreAccounts.cashId);
        const suppliersAccId = coreAccounts.suppliersAccId;
        const voucherNumber = getNextVoucherNumber('دفعة مورد', vouchers);

        let newJe: JournalEntry | undefined;
        if (accounts.length > 0 && treasuryAccId && suppliersAccId && treasuryAccId !== suppliersAccId) {
            const jeId = getNextJournalId(journalEntries);
            newJe = {
                id: jeId,
                date: payDate,
                reference: voucherNumber,
                description: `دفعة مورد (${voucherNumber}) - ${partyName}${payNotes.trim() ? ` | ${payNotes.trim()}` : ''}`,
                source: 'voucher',
                lines: [
                    {
                        accountId: suppliersAccId,
                        debit: numericAmount,
                        credit: 0,
                        description: `سداد للمورد ${partyName}`,
                    },
                    {
                        accountId: treasuryAccId,
                        debit: 0,
                        credit: numericAmount,
                        description: `صرف (${payMethod})`,
                    },
                ],
            };
        }

        const newVoucher: Voucher = {
            id: `vch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            voucherNumber,
            date: payDate,
            type: 'دفعة مورد',
            amount: numericAmount,
            paymentMethod: payMethod,
            partyType: 'مورد',
            supplierId: paymentModalState.supplierId,
            partyName,
            fromAccountId: treasuryAccId,
            toAccountId: suppliersAccId,
            journalEntryId: newJe?.id,
            notes: payNotes.trim() || `دفعة على حساب المورد ${partyName}`,
        };

        if (newJe && setJournalEntries) {
            setJournalEntries(prev => [...prev, newJe!]);
        }
        if (setVouchers) {
            setVouchers(prev => [newVoucher, ...prev]);
        }
        setPaymentModalState({ isOpen: false, invoice: null, supplierId: '' });
        showStatus(
            'success',
            `تم تسجيل سند دفعة المورد ${toArabicDigits(voucherNumber)} بقيمة ${formatAmount(numericAmount)} ${currencySymbol}.`
        );
    };

    // Safe Purchase Invoice Deletion (reverts warehouse stock & removes linked receipt transactions)
    const handleConfirmDeleteInvoice = () => {
        if (!deletingInvoice) return;
        const inv = deletingInvoice;
        const linkedVouchers = vouchers.filter(v => v.linkedInvoiceId === inv.id);
        if (linkedVouchers.length > 0) {
            setDeletingInvoice(null);
            showStatus(
                'error',
                `لا يمكن حذف الفاتورة ${toArabicDigits(inv.id)} لوجود ${formatArabicNumber(linkedVouchers.length)} سند/شيك مرتبط بها (${linkedVouchers
                    .map(v => toArabicDigits(v.voucherNumber))
                    .join('، ')}). يرجى حذف السندات المرتبطة أولاً.`
            );
            return;
        }

        const whId = inv.warehouseId || settings?.defaultWarehouseId || warehouses[0]?.id || '';
        const qtyByItem: Record<string, number> = {};
        for (const line of inv.items) {
            qtyByItem[line.itemId] = (qtyByItem[line.itemId] || 0) + getLineBaseQuantity(line);
        }

        if (whId) {
            for (const [itemId, qty] of Object.entries(qtyByItem)) {
                const item = itemMap.get(itemId);
                const avail = item?.stock[whId] ?? 0;
                if (item && avail < qty) {
                    setDeletingInvoice(null);
                    showStatus(
                        'error',
                        `تعذر حذف فاتورة المشتريات ${toArabicDigits(inv.id)} لأن الصنف "${item.name}" تم صرف جزء منه (المتاح حالياً: ${formatArabicNumber(avail)}، المورد بالفاتورة: ${formatArabicNumber(qty)}).`
                    );
                    return;
                }
            }

            if (Object.keys(qtyByItem).length > 0) {
                setItems(prevItems =>
                    prevItems.map(item => {
                        const qty = qtyByItem[item.id];
                        if (!qty) return item;
                        const current = Math.max(0, Number(item.stock[whId] ?? 0));
                        return {
                            ...item,
                            stock: {
                                ...item.stock,
                                [whId]: Math.max(0, current - qty),
                            },
                        };
                    })
                );
            }
        }

        setTransactions(prev => prev.filter(tx => tx.reference !== inv.id));
        setPurchaseInvoices(prev => prev.filter(p => p.id !== inv.id));
        if (previewRecord?.invoice.id === inv.id) setPreviewRecord(null);
        setDeletingInvoice(null);
        showStatus('success', `تم حذف فاتورة المشتريات ${toArabicDigits(inv.id)} وعكس الكميات من المستودع بنجاح.`);
    };

    // Export handlers
    const handleExportInvoicesCsv = () => {
        const headers = [
            'رقم الفاتورة',
            'التاريخ',
            'المورد',
            'المستودع',
            'طريقة الدفع',
            'الحالة',
            'عدد البنود',
            'الإجمالي',
            'المدفوع',
            'المتبقي',
        ];
        const rows = filteredInvoices.map(inv => {
            const paid = round2(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0));
            const remaining = round2(Math.max(0, inv.total - paid));
            return [
                inv.id,
                inv.date,
                supplierMap.get(inv.supplierId)?.name || 'مورد عام',
                warehouseMap.get(inv.warehouseId || '')?.name || 'المخزن الرئيسي',
                inv.paymentMethod || 'نقدي',
                inv.status || 'مدفوعة',
                inv.items.length,
                inv.total.toFixed(2),
                paid.toFixed(2),
                remaining.toFixed(2),
            ];
        });
        downloadCsv(`purchase_invoices_${new Date().toISOString().split('T')[0]}.csv`, headers, rows);
    };

    const handleExportSuppliersCsv = () => {
        const headers = [
            'اسم المورد',
            'التصنيف',
            'الهاتف',
            'البريد الإلكتروني',
            'الرقم الضريبي',
            'مهلة السداد (يوم)',
            'الحد الائتماني',
            'عدد الفواتير',
            'إجمالي المشتريات',
            'صافي المستحق',
            'شيكات قيد السداد',
            'الحالة',
        ];
        const rows = filteredSuppliers.map(s => {
            const stat = supplierBalances.get(s.id);
            return [
                s.name,
                s.category || '—',
                s.phone || s.contact || '—',
                s.email || '—',
                s.taxNumber || '—',
                s.paymentTermsDays ?? 0,
                (s.creditLimit ?? 0).toFixed(2),
                stat?.invoiceCount ?? 0,
                (stat?.totalInvoiced ?? 0).toFixed(2),
                (stat?.netBalance ?? 0).toFixed(2),
                (stat?.openChecksRemaining ?? 0).toFixed(2),
                s.isActive === false ? 'موقوف' : 'نشط',
            ];
        });
        downloadCsv(`suppliers_ledger_${new Date().toISOString().split('T')[0]}.csv`, headers, rows);
    };

    const handleExportStatementCsv = () => {
        if (!statementSupplier || !statementData) return;
        const headers = ['التاريخ', 'المرجع', 'النوع', 'البيان', 'دائن (للمورد)', 'مدين (مسدد)', 'الرصيد التراكمي'];
        const rows = statementData.rows.map(r => [
            r.date,
            r.docRef,
            r.typeLabel,
            r.description,
            r.creditToSupplier.toFixed(2),
            r.debitPaidToSupplier.toFixed(2),
            r.balanceAfter.toFixed(2),
        ]);
        downloadCsv(
            `supplier_statement_${statementSupplier.id}_${new Date().toISOString().split('T')[0]}.csv`,
            headers,
            rows
        );
    };

    const handleExportInvoicesExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        let sumTotal = 0;
        let sumPaid = 0;
        let sumRemaining = 0;
        let sumLineCount = 0;

        const summaryRows = filteredInvoices.map(inv => {
            const paid = round2(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0));
            const remaining = round2(Math.max(0, inv.total - paid));
            sumTotal = round2(sumTotal + inv.total);
            sumPaid = round2(sumPaid + paid);
            sumRemaining = round2(sumRemaining + remaining);
            sumLineCount += inv.items.length;
            return [
                toArabicDigits(inv.id),
                inv.date,
                supplierMap.get(inv.supplierId)?.name || 'مورد عام',
                warehouseMap.get(inv.warehouseId || '')?.name || 'المخزن الرئيسي',
                inv.paymentMethod || 'نقدي',
                inv.status || 'مدفوعة',
                inv.items.length,
                round2(inv.total),
                paid,
                remaining,
            ];
        });

        let sumBaseQty = 0;
        let sumDiscount = 0;
        let sumLineNet = 0;
        const lineRows = filteredInvoices.flatMap(inv => {
            const supName = supplierMap.get(inv.supplierId)?.name || 'مورد عام';
            return inv.items.map(line => {
                const itm = itemMap.get(line.itemId);
                const qty = Number(line.quantity) || 0;
                const baseQty = getLineBaseQuantity(line);
                const unitPrice = round2(Number(line.unitPrice) || 0);
                const gross = round2(qty * unitPrice);
                const disc =
                    line.discountAmount !== undefined
                        ? round2(Number(line.discountAmount) || 0)
                        : round2(gross * (Math.min(100, Math.max(0, Number(line.discountPercent) || 0)) / 100));
                const net = round2(Math.max(0, gross - disc));
                sumBaseQty += baseQty;
                sumDiscount = round2(sumDiscount + disc);
                sumLineNet = round2(sumLineNet + net);
                return [
                    toArabicDigits(inv.id),
                    inv.date,
                    supName,
                    itm?.name || 'صنف غير معروف',
                    qty,
                    line.unitName || itm?.baseUnitName || 'قطعة',
                    baseQty,
                    unitPrice,
                    disc,
                    net,
                ];
            });
        });

        exportWorkbookToXlsx({
            fileName: `purchase_invoices_${todayStr}`,
            sheets: [
                {
                    name: 'فواتير المشتريات',
                    title: 'سجل فواتير المشتريات',
                    subtitle: `تاريخ التصدير: ${todayStr} · عدد الفواتير: ${filteredInvoices.length}`,
                    headers: [
                        'رقم الفاتورة',
                        'التاريخ',
                        'المورد',
                        'المستودع',
                        'طريقة الدفع',
                        'الحالة',
                        'عدد البنود',
                        `الإجمالي (${currencySymbol})`,
                        `المدفوع (${currencySymbol})`,
                        `المتبقي (${currencySymbol})`,
                    ],
                    rows: summaryRows,
                    totalsRow: ['الإجمالي', '', '', '', '', '', sumLineCount, sumTotal, sumPaid, sumRemaining],
                },
                {
                    name: 'بنود فواتير الشراء',
                    title: 'تفاصيل بنود فواتير المشتريات',
                    subtitle: `إجمالي السطور: ${lineRows.length}`,
                    headers: [
                        'رقم الفاتورة',
                        'التاريخ',
                        'المورد',
                        'الصنف',
                        'الكمية',
                        'الوحدة',
                        'الكمية بالوحدة الأساسية',
                        `سعر الوحدة (${currencySymbol})`,
                        `الخصم (${currencySymbol})`,
                        `صافي البند (${currencySymbol})`,
                    ],
                    rows: lineRows,
                    totalsRow: ['الإجمالي', '', '', '', '', '', sumBaseQty, '', sumDiscount, sumLineNet],
                },
            ],
        });
        showStatus('success', `تم تصدير ${formatArabicNumber(filteredInvoices.length)} فاتورة مشتريات إلى Excel (.xlsx).`);
    };

    const handleExportSuppliersExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        let sumInvoices = 0;
        let sumTotalInvoiced = 0;
        let sumNetBalance = 0;
        let sumOpenChecks = 0;

        const rows = filteredSuppliers.map(s => {
            const stat = supplierBalances.get(s.id);
            const invCount = stat?.invoiceCount ?? 0;
            const totalInv = round2(stat?.totalInvoiced ?? 0);
            const netBal = round2(stat?.netBalance ?? 0);
            const openChk = round2(stat?.openChecksRemaining ?? 0);
            sumInvoices += invCount;
            sumTotalInvoiced = round2(sumTotalInvoiced + totalInv);
            sumNetBalance = round2(sumNetBalance + netBal);
            sumOpenChecks = round2(sumOpenChecks + openChk);
            return [
                s.name,
                s.category || '—',
                s.phone || s.contact || '—',
                s.email || '—',
                s.taxNumber || '—',
                s.paymentTermsDays ?? 0,
                round2(s.creditLimit ?? 0),
                invCount,
                totalInv,
                netBal,
                openChk,
                s.isActive === false ? 'موقوف' : 'نشط',
            ];
        });

        exportTableToXlsx({
            fileName: `suppliers_ledger_${todayStr}`,
            sheetName: 'أرصدة الموردين',
            title: 'دليل وأرصدة الموردين',
            subtitle: `تاريخ التصدير: ${todayStr} · عدد الموردين: ${filteredSuppliers.length}`,
            headers: [
                'اسم المورد',
                'التصنيف',
                'الهاتف',
                'البريد الإلكتروني',
                'الرقم الضريبي',
                'مهلة السداد (يوم)',
                `الحد الائتماني (${currencySymbol})`,
                'عدد الفواتير',
                `إجمالي المشتريات (${currencySymbol})`,
                `صافي المستحق (${currencySymbol})`,
                `شيكات قيد السداد (${currencySymbol})`,
                'الحالة',
            ],
            rows,
            totalsRow: ['الإجمالي', '', '', '', '', '', '', sumInvoices, sumTotalInvoiced, sumNetBalance, sumOpenChecks, ''],
        });
        showStatus('success', `تم تصدير بيانات ${formatArabicNumber(filteredSuppliers.length)} مورد إلى Excel (.xlsx).`);
    };

    const handleExportStatementExcel = () => {
        if (!statementSupplier || !statementData) return;
        const todayStr = new Date().toISOString().split('T')[0];
        const rows: (string | number)[][] = [];
        if (Math.abs(statementData.openingBeforeFilter) > 0.01 || stmtDateFrom) {
            rows.push([
                stmtDateFrom || '—',
                '—',
                'رصيد سابق',
                'الرصيد الافتتاحي قبل الفترة المحددة',
                0,
                0,
                round2(statementData.openingBeforeFilter),
            ]);
        }
        statementData.rows.forEach(r => {
            rows.push([
                r.date,
                r.docRef,
                r.typeLabel,
                r.description,
                round2(r.creditToSupplier),
                round2(r.debitPaidToSupplier),
                round2(r.balanceAfter),
            ]);
        });

        exportTableToXlsx({
            fileName: `supplier_statement_${statementSupplier.id}_${todayStr}`,
            sheetName: 'كشف حساب المورد',
            title: `كشف حساب المورد: ${statementSupplier.name}`,
            subtitle: `تاريخ التصدير: ${todayStr}${stmtDateFrom || stmtDateTo ? ` · الفترة: ${stmtDateFrom || '...'} إلى ${stmtDateTo || '...'}` : ''}`,
            headers: [
                'التاريخ',
                'المرجع',
                'النوع',
                'البيان',
                `دائن (${currencySymbol})`,
                `مدين (${currencySymbol})`,
                `الرصيد التراكمي (${currencySymbol})`,
            ],
            rows,
            totalsRow: [
                'الإجمالي / الرصيد الختامي',
                '',
                '',
                '',
                round2(statementData.periodCredits),
                round2(statementData.periodDebits),
                round2(statementData.closingBalance),
            ],
        });
        showStatus('success', `تم تصدير كشف حساب "${statementSupplier.name}" إلى Excel (.xlsx).`);
    };

    const handleExportReorderExcel = () => {
        const todayStr = new Date().toISOString().split('T')[0];
        let sumCurrent = 0;
        let sumRequested = 0;
        let sumEstCost = 0;

        const headers = canViewCosts
            ? [
                  'الصنف',
                  'SKU',
                  'التصنيف',
                  'الرصيد الحالي',
                  'حد الطلب',
                  'كمية الطلب المقترحة',
                  `سعر الشراء (${currencySymbol})`,
                  `التكلفة التقديرية (${currencySymbol})`,
              ]
            : ['الصنف', 'SKU', 'التصنيف', 'الرصيد الحالي', 'حد الطلب', 'كمية الطلب المقترحة'];

        const rows = lowStockItems.map(entry => {
            const qty = reorderQuantities[entry.item.id] ?? entry.suggestedQty;
            const estCost = round2(qty * entry.item.purchasePrice);
            sumCurrent += entry.totalStock;
            sumRequested += qty;
            sumEstCost = round2(sumEstCost + estCost);
            const base = [
                entry.item.name,
                entry.item.sku,
                entry.item.category,
                entry.totalStock,
                entry.item.reorderPoint,
                qty,
            ];
            return canViewCosts ? [...base, round2(entry.item.purchasePrice), estCost] : base;
        });

        const totalsRow = canViewCosts
            ? ['الإجمالي', '', '', sumCurrent, '', sumRequested, '', sumEstCost]
            : ['الإجمالي', '', '', sumCurrent, '', sumRequested];

        exportTableToXlsx({
            fileName: `purchase_reorder_${todayStr}`,
            sheetName: 'نواقص المخزون',
            title: 'قائمة الأصناف المطلوبة للتوريد',
            subtitle: `تاريخ التصدير: ${todayStr} · عدد الأصناف: ${lowStockItems.length}`,
            headers,
            rows,
            totalsRow,
        });
        showStatus('success', `تم تصدير ${formatArabicNumber(lowStockItems.length)} صنف للتوريد إلى Excel (.xlsx).`);
    };

    // Reorder batch invoice builder
    const selectedReorderEntries = lowStockItems.filter(e => selectedReorderIds[e.item.id]);
    const handleCreateReorderInvoice = (entries: typeof lowStockItems) => {
        if (entries.length === 0) return;
        const lines: InvoiceItem[] = entries.map(e => ({
            itemId: e.item.id,
            quantity: Math.max(1, Number(reorderQuantities[e.item.id] ?? e.suggestedQty) || 1),
            unitPrice: e.item.purchasePrice,
        }));
        openNewPurchaseInvoice({
            lines,
            notes: `طلب توريد لتغطية نواقص المخزون (${entries.length} صنف)`,
        });
    };

    const hasInvoiceFilters =
        invoiceSearch !== '' ||
        statusFilter !== 'all' ||
        selectedSupplierFilter !== 'all' ||
        dateFrom !== '' ||
        dateTo !== '';

    const resetInvoiceFilters = () => {
        setInvoiceSearch('');
        setStatusFilter('all');
        setSelectedSupplierFilter('all');
        setDateFrom('');
        setDateTo('');
    };

    return (
        <div className="space-y-6">
            {/* Header & Primary Actions */}
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">إدارة المشتريات والموردين</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        إدارة دورة التوريد، كشوف حسابات الموردين، تسوية الفواتير والدفعات، ومتابعة نواقص المخزون
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => openPaymentModal({ supplierId: selectedSupplierFilter !== 'all' ? selectedSupplierFilter : undefined })}
                        className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 font-medium py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <BanknotesIcon className="w-4 h-4 text-emerald-400" />
                        تسجيل دفعة لمورد
                    </button>
                    <button
                        type="button"
                        onClick={openAddSupplier}
                        className="inline-flex items-center gap-2 bg-gray-700 hover:bg-gray-600 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        إضافة مورد جديد
                    </button>
                    <button
                        type="button"
                        onClick={() => openNewPurchaseInvoice({ supplierId: selectedSupplierFilter !== 'all' ? selectedSupplierFilter : undefined })}
                        className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ShoppingCartIcon className="w-4 h-4" />
                        فاتورة شراء جديدة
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

            {/* Single-Elevation KPI Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">
                        إجمالي المشتريات ({formatArabicNumber(scopedPurchaseInvoices.length)} فاتورة)
                    </p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatAmount(kpis.totalPurchases)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي المدفوعات للموردين</p>
                    <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                        {formatAmount(kpis.totalPaid)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">صافي مستحقات الموردين (دفتر فرعي)</p>
                    <p
                        className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
                            kpis.netPayables > 0.01 ? 'text-amber-400' : 'text-emerald-400'
                        }`}
                    >
                        {formatAmount(kpis.netPayables)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">
                        شيكات صادرة قيد السداد · نواقص: {formatArabicNumber(kpis.lowStockCount)}
                    </p>
                    <p className="text-2xl font-bold text-indigo-400 font-mono tabular-nums mt-2">
                        {formatAmount(kpis.openChecksTotal)}{' '}
                        <span className="text-xs font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                </div>
            </div>

            {/* Workspace Segmented Navigation Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-700/80 pb-3">
                <div className="inline-flex bg-gray-800/90 p-1 rounded-lg border border-gray-700/70">
                    <button
                        type="button"
                        onClick={() => setActiveTab('invoices')}
                        className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'invoices' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        فواتير المشتريات ({formatArabicNumber(purchaseInvoices.length)})
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('suppliers')}
                        className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'suppliers' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        دليل الموردين وكشوف الحساب ({formatArabicNumber(suppliers.length)})
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('reorder')}
                        className={`px-4 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'reorder' ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        نواقص المخزون للتوريد ({formatArabicNumber(lowStockItems.length)})
                    </button>
                </div>

                {activeTab === 'invoices' && (
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={handleExportInvoicesCsv}
                            className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 font-medium py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير فواتير الشراء CSV
                        </button>
                        <button
                            type="button"
                            onClick={handleExportInvoicesExcel}
                            className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير Excel
                        </button>
                    </div>
                )}
                {activeTab === 'suppliers' && (
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={handleExportSuppliersCsv}
                            className="inline-flex items-center gap-2 bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 font-medium py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير أرصدة الموردين CSV
                        </button>
                        <button
                            type="button"
                            onClick={handleExportSuppliersExcel}
                            className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير Excel
                        </button>
                    </div>
                )}
                {activeTab === 'reorder' && lowStockItems.length > 0 && (
                    <button
                        type="button"
                        onClick={handleExportReorderExcel}
                        className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-1.5 px-3.5 rounded-lg transition-colors text-xs whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير Excel
                    </button>
                )}
            </div>

            {/* TAB 1: PURCHASE INVOICES */}
            {activeTab === 'invoices' && (
                <div className="space-y-4">
                    {/* Filter & Search Toolbar */}
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-4">
                        <div className="flex flex-wrap items-center gap-3">
                            <div className="inline-flex bg-gray-900 p-1 rounded-lg border border-gray-700/70">
                                {(
                                    [
                                        { id: 'all', label: 'الكل' },
                                        { id: 'مدفوعة', label: 'مدفوعة' },
                                        { id: 'جزئية', label: 'جزئية' },
                                        { id: 'آجلة', label: 'آجلة' },
                                    ] as const
                                ).map(tab => (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => setStatusFilter(tab.id)}
                                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                            statusFilter === tab.id
                                                ? 'bg-indigo-600 text-white'
                                                : 'text-gray-400 hover:text-white'
                                        }`}
                                    >
                                        {tab.label}
                                    </button>
                                ))}
                            </div>

                            <select
                                value={selectedSupplierFilter}
                                onChange={e => setSelectedSupplierFilter(e.target.value)}
                                aria-label="تصفية حسب المورد"
                                className="bg-gray-900 text-gray-200 px-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                <option value="all">جميع الموردين ({formatArabicNumber(suppliers.length)})</option>
                                {suppliers.map(s => (
                                    <option key={s.id} value={s.id}>
                                        {s.name}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                            <div className="relative flex-1 min-w-[200px]">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    placeholder="بحث برقم الفاتورة أو المورد..."
                                    value={invoiceSearch}
                                    onChange={e => setInvoiceSearch(e.target.value)}
                                    className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-xs"
                                />
                            </div>
                            <input
                                type="date"
                                value={dateFrom}
                                onChange={e => setDateFrom(e.target.value)}
                                aria-label="من تاريخ"
                                className="bg-gray-900 text-gray-200 px-3 py-2 rounded-lg border border-gray-700 text-xs font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                            <span className="text-gray-500 text-xs">إلى</span>
                            <input
                                type="date"
                                value={dateTo}
                                onChange={e => setDateTo(e.target.value)}
                                aria-label="إلى تاريخ"
                                className="bg-gray-900 text-gray-200 px-3 py-2 rounded-lg border border-gray-700 text-xs font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                            {hasInvoiceFilters && (
                                <button
                                    type="button"
                                    onClick={resetInvoiceFilters}
                                    className="px-3 py-2 text-xs font-medium text-gray-300 hover:text-white bg-gray-700/60 hover:bg-gray-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                    مسح الفلاتر
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Purchase Invoices Table */}
                    <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                        {filteredInvoices.length === 0 ? (
                            <div className="py-16 px-6 text-center space-y-4">
                                <div className="inline-flex p-3 rounded-xl bg-gray-900 text-gray-400 border border-gray-700">
                                    <ShoppingCartIcon className="w-7 h-7" />
                                </div>
                                <div className="space-y-1">
                                    <p className="text-white font-semibold text-base">
                                        {hasInvoiceFilters
                                            ? 'لا توجد فواتير مشتريات مطابقة لمعايير البحث'
                                            : 'لا توجد فواتير مشتريات مسجلة حتى الآن'}
                                    </p>
                                    <p className="text-gray-400 text-sm">
                                        {hasInvoiceFilters
                                            ? 'جرب تعديل الفلاتر أو مسح البحث لعرض جميع الفواتير.'
                                            : 'أضف أول فاتورة شراء لزيادة أرصدة المخزون وتسجيل المستحقات للموردين.'}
                                    </p>
                                </div>
                                <div>
                                    {hasInvoiceFilters ? (
                                        <button
                                            type="button"
                                            onClick={resetInvoiceFilters}
                                            className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                                        >
                                            إعادة ضبط الفلاتر
                                        </button>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => openNewPurchaseInvoice()}
                                            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                                        >
                                            <PlusIcon className="w-4 h-4" />
                                            إنشاء أول فاتورة شراء
                                        </button>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                        <tr>
                                            <th className="py-3 px-4 font-medium">رقم الفاتورة</th>
                                            <th className="py-3 px-4 font-medium">التاريخ والمستودع</th>
                                            <th className="py-3 px-4 font-medium">المورد</th>
                                            <th className="py-3 px-4 font-medium text-center">البنود</th>
                                            <th className="py-3 px-4 font-medium">الحالة</th>
                                            <th className="py-3 px-4 font-medium text-left">الإجمالي</th>
                                            <th className="py-3 px-4 font-medium text-left">المسدد</th>
                                            <th className="py-3 px-4 font-medium text-left">المتبقي</th>
                                            <th className="py-3 px-4 font-medium text-center">إجراءات</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {filteredInvoices.map(inv => {
                                            const sup = supplierMap.get(inv.supplierId);
                                            const whName =
                                                warehouseMap.get(inv.warehouseId || '')?.name || 'المخزن الرئيسي';
                                            const status = inv.status ?? 'مدفوعة';
                                            const paid = round2(
                                                inv.paidAmount ?? (status === 'مدفوعة' ? inv.total : 0)
                                            );
                                            const remaining = round2(Math.max(0, inv.total - paid));
                                            const totalQty = inv.items.reduce((s, l) => s + getLineBaseQuantity(l), 0);
                                            const linkedTxCount = transactions.filter(
                                                t => t.reference === inv.id
                                            ).length;

                                            return (
                                                <tr
                                                    key={inv.id}
                                                    className="hover:bg-gray-700/30 transition-colors"
                                                >
                                                    <td className="py-3 px-4 font-mono tabular-nums font-semibold text-indigo-300 whitespace-nowrap">
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                setPreviewRecord({ kind: 'purchase', invoice: inv })
                                                            }
                                                            className="hover:underline text-right"
                                                        >
                                                            {toArabicDigits(inv.id)}
                                                        </button>
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        <div className="font-mono tabular-nums text-xs text-gray-200">
                                                            {toArabicDigits(inv.date)}
                                                        </div>
                                                        <div className="text-xs text-gray-400 flex items-center gap-1.5 mt-0.5">
                                                            <span>{whName}</span>
                                                            <span aria-hidden="true">·</span>
                                                            <span>{inv.paymentMethod || 'نقدي'}</span>
                                                            {linkedTxCount > 0 && (
                                                                <>
                                                                    <span aria-hidden="true">·</span>
                                                                    <span className="font-mono tabular-nums">
                                                                        {formatArabicNumber(linkedTxCount)} إذن إضافة
                                                                    </span>
                                                                </>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        {sup ? (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setStatementSupplier(sup);
                                                                    setStmtDateFrom('');
                                                                    setStmtDateTo('');
                                                                }}
                                                                className="font-medium text-white hover:text-indigo-300 transition-colors text-right"
                                                                title="عرض كشف حساب المورد"
                                                            >
                                                                {sup.name}
                                                            </button>
                                                        ) : (
                                                            <span className="text-gray-400">مورد عام</span>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4 text-center font-mono tabular-nums text-xs text-gray-300 whitespace-nowrap">
                                                        {formatArabicNumber(inv.items.length)} ({formatArabicNumber(totalQty)})
                                                    </td>
                                                    <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                                                        <span
                                                            className={
                                                                status === 'مدفوعة'
                                                                    ? 'text-emerald-400'
                                                                    : status === 'جزئية'
                                                                    ? 'text-amber-400'
                                                                    : 'text-red-400'
                                                            }
                                                        >
                                                            {status}
                                                        </span>
                                                    </td>
                                                    <td className="py-3 px-4 text-left font-mono tabular-nums font-bold text-white whitespace-nowrap">
                                                        {formatAmount(inv.total)} {currencySymbol}
                                                    </td>
                                                    <td className="py-3 px-4 text-left font-mono tabular-nums text-emerald-400 whitespace-nowrap">
                                                        {formatAmount(paid)} {currencySymbol}
                                                    </td>
                                                    <td className="py-3 px-4 text-left font-mono tabular-nums whitespace-nowrap">
                                                        <span
                                                            className={
                                                                remaining > 0.01
                                                                    ? 'text-amber-400 font-semibold'
                                                                    : 'text-gray-500'
                                                            }
                                                        >
                                                            {formatAmount(remaining)} {currencySymbol}
                                                        </span>
                                                    </td>
                                                    <td className="py-3 px-4 text-center whitespace-nowrap">
                                                        <div className="inline-flex items-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    setPreviewRecord({ kind: 'purchase', invoice: inv })
                                                                }
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                                title="معاينة وطباعة الفاتورة"
                                                            >
                                                                <EyeIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => openEditPurchaseInvoice(inv)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-amber-600 text-gray-300 hover:text-white transition-colors"
                                                                title="تعديل الفاتورة"
                                                            >
                                                                <PencilIcon className="w-4 h-4" />
                                                            </button>
                                                            {status !== 'مدفوعة' && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openPaymentModal({ invoice: inv })}
                                                                    className="p-1.5 rounded-md bg-gray-700/70 hover:bg-emerald-600 text-gray-300 hover:text-white transition-colors"
                                                                    title="سداد دفعة أو تسوية الفاتورة"
                                                                >
                                                                    <BanknotesIcon className="w-4 h-4" />
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() => setDeletingInvoice(inv)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
                                                                title="حذف الفاتورة وعكس المخزون"
                                                            >
                                                                <TrashIcon className="w-4 h-4" />
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* TAB 2: SUPPLIERS DIRECTORY & SUB-LEDGER */}
            {activeTab === 'suppliers' && (
                <div className="space-y-4">
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
                        <div className="inline-flex bg-gray-900 p-1 rounded-lg border border-gray-700/70 self-start">
                            {(
                                [
                                    { id: 'all', label: 'الكل' },
                                    { id: 'active', label: 'نشط' },
                                    { id: 'with_balance', label: 'له مستحقات' },
                                    { id: 'inactive', label: 'موقوف' },
                                ] as const
                            ).map(tab => (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setSupplierModeFilter(tab.id)}
                                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                        supplierModeFilter === tab.id
                                            ? 'bg-indigo-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    {tab.label}
                                </button>
                            ))}
                        </div>

                        <div className="relative flex-1 max-w-md">
                            <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                placeholder="بحث باسم المورد، التصنيف، الهاتف، أو الرقم الضريبي..."
                                value={supplierSearch}
                                onChange={e => setSupplierSearch(e.target.value)}
                                className="w-full bg-gray-900 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                        {filteredSuppliers.length === 0 ? (
                            <div className="py-16 px-6 text-center space-y-4">
                                <p className="text-white font-semibold">لا يوجد موردون مطابقون لمعايير البحث</p>
                                <button
                                    type="button"
                                    onClick={openAddSupplier}
                                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
                                >
                                    <PlusIcon className="w-4 h-4" />
                                    إضافة مورد جديد
                                </button>
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                        <tr>
                                            <th className="py-3 px-4 font-medium">المورد والبيانات</th>
                                            <th className="py-3 px-4 font-medium">التواصل والضريبي</th>
                                            <th className="py-3 px-4 font-medium">الشروط والائتمان</th>
                                            <th className="py-3 px-4 font-medium text-center">الفواتير</th>
                                            <th className="py-3 px-4 font-medium text-left">إجمالي المشتريات</th>
                                            <th className="py-3 px-4 font-medium text-left">صافي الرصيد</th>
                                            <th className="py-3 px-4 font-medium text-center">إجراءات</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {filteredSuppliers.map(sup => {
                                            const stat = supplierBalances.get(sup.id);
                                            const bal = stat?.netBalance ?? 0;
                                            const isInactive = sup.isActive === false;
                                            const overLimit =
                                                sup.creditLimit !== undefined &&
                                                sup.creditLimit > 0 &&
                                                bal > sup.creditLimit;
                                            return (
                                                <tr
                                                    key={sup.id}
                                                    className={`hover:bg-gray-700/30 transition-colors ${
                                                        isInactive ? 'opacity-65' : ''
                                                    }`}
                                                >
                                                    <td className="py-3.5 px-4">
                                                        <div className="font-semibold text-white">
                                                            {sup.name}
                                                            {isInactive && (
                                                                <span className="mr-2 text-xs font-normal text-red-400">
                                                                    · موقوف
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="text-xs text-gray-400 mt-0.5">
                                                            {[sup.category, sup.address].filter(Boolean).join(' · ') || '—'}
                                                        </div>
                                                    </td>
                                                    <td className="py-3.5 px-4 text-xs">
                                                        <div className="text-gray-200 font-mono tabular-nums">
                                                            {sup.phone
                                                                ? toArabicDigits(sup.phone)
                                                                : sup.contact
                                                                ? toArabicDigits(sup.contact)
                                                                : '—'}
                                                        </div>
                                                        <div className="text-gray-400 mt-0.5 font-mono tabular-nums">
                                                            {[
                                                                sup.email,
                                                                sup.taxNumber ? `ضريبي: ${toArabicDigits(sup.taxNumber)}` : '',
                                                            ]
                                                                .filter(Boolean)
                                                                .join(' · ') || '—'}
                                                        </div>
                                                    </td>
                                                    <td className="py-3.5 px-4 text-xs">
                                                        <div className="text-gray-200 font-mono tabular-nums">
                                                            {sup.paymentTermsDays
                                                                ? `سداد خلال ${formatArabicNumber(sup.paymentTermsDays)} يوم`
                                                                : 'سداد فوري'}
                                                        </div>
                                                        <div className="text-gray-400 font-mono tabular-nums mt-0.5">
                                                            {sup.creditLimit && sup.creditLimit > 0
                                                                ? `الحد: ${formatAmount(sup.creditLimit)} ${currencySymbol}`
                                                                : 'بدون حد ائتماني'}
                                                        </div>
                                                        {overLimit && (
                                                            <div className="text-red-400 font-semibold mt-0.5">
                                                                تجاوز الحد الائتماني
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3.5 px-4 text-center font-mono tabular-nums">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setSelectedSupplierFilter(sup.id);
                                                                setActiveTab('invoices');
                                                            }}
                                                            className="text-indigo-300 hover:underline font-semibold"
                                                            title="عرض فواتير هذا المورد"
                                                        >
                                                            {formatArabicNumber(stat?.invoiceCount ?? 0)}
                                                        </button>
                                                    </td>
                                                    <td className="py-3.5 px-4 text-left font-mono tabular-nums font-semibold text-white whitespace-nowrap">
                                                        {formatAmount(stat?.totalInvoiced ?? 0)} {currencySymbol}
                                                    </td>
                                                    <td className="py-3.5 px-4 text-left font-mono tabular-nums whitespace-nowrap">
                                                        <div
                                                            className={`font-bold ${
                                                                bal > 0.01
                                                                    ? 'text-amber-400'
                                                                    : bal < -0.01
                                                                    ? 'text-sky-400'
                                                                    : 'text-emerald-400'
                                                            }`}
                                                        >
                                                            {bal > 0.01
                                                                ? `مستحق له: ${formatAmount(bal)}`
                                                                : bal < -0.01
                                                                ? `دفعة مقدمة: ${formatAmount(Math.abs(bal))}`
                                                                : '٠٫٠٠'}{' '}
                                                            {currencySymbol}
                                                        </div>
                                                        {stat && stat.openChecksCount > 0 && (
                                                            <div className="text-[11px] text-indigo-300 mt-0.5">
                                                                شيكات قيد السداد: {formatArabicNumber(stat.openChecksCount)} (
                                                                {formatAmount(stat.openChecksRemaining)})
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3.5 px-4 text-center whitespace-nowrap">
                                                        <div className="inline-flex items-center gap-1.5">
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setStatementSupplier(sup);
                                                                    setStmtDateFrom('');
                                                                    setStmtDateTo('');
                                                                }}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                                title="كشف حساب المورد التفصيلي"
                                                            >
                                                                <DocumentTextIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => openNewPurchaseInvoice({ supplierId: sup.id })}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                                title="إصدار فاتورة شراء لهذا المورد"
                                                            >
                                                                <ShoppingCartIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => openPaymentModal({ supplierId: sup.id })}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-emerald-600 text-gray-300 hover:text-white transition-colors"
                                                                title="تسجيل دفعة للمورد"
                                                            >
                                                                <BanknotesIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => openEditSupplier(sup)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-gray-600 text-gray-300 hover:text-white transition-colors"
                                                                title="تعديل بيانات المورد"
                                                            >
                                                                <PencilIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleRequestDeleteSupplier(sup)}
                                                                className="p-1.5 rounded-md bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
                                                                title="حذف المورد"
                                                            >
                                                                <TrashIcon className="w-4 h-4" />
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* TAB 3: REORDER & QUICK REPLENISHMENT */}
            {activeTab === 'reorder' && (
                <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                    <div className="p-4 border-b border-gray-700/80 flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h3 className="text-base font-semibold text-white">
                                الأصناف عند مستوى إعادة الطلب أو أقل ({formatArabicNumber(lowStockItems.length)})
                            </h3>
                            <p className="text-xs text-gray-400 mt-0.5">
                                حدد الأصناف المطلوبة واضغط لإنشاء فاتورة توريد مجمعة ومسبقة التعبئة مباشرة
                            </p>
                        </div>
                        {lowStockItems.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2">
                                {selectedReorderEntries.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => handleCreateReorderInvoice(selectedReorderEntries)}
                                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                    >
                                        <ShoppingCartIcon className="w-4 h-4" />
                                        إنشاء فاتورة للمحدد ({formatArabicNumber(selectedReorderEntries.length)})
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => handleCreateReorderInvoice(lowStockItems)}
                                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PlusIcon className="w-4 h-4" />
                                    توريد جميع النواقص
                                </button>
                            </div>
                        )}
                    </div>

                    {lowStockItems.length === 0 ? (
                        <div className="py-14 text-center space-y-2">
                            <CheckCircleIcon className="w-9 h-9 text-emerald-400 mx-auto" />
                            <p className="text-white font-semibold">جميع أرصدة الأصناف أعلى من حد إعادة الطلب</p>
                            <p className="text-xs text-gray-400">
                                لا توجد أصناف تستدعي إعادة التوريد العاجل حالياً.
                            </p>
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-right text-sm">
                                <thead className="bg-gray-900/60 border-b border-gray-700 text-gray-400 text-xs">
                                    <tr>
                                        <th className="py-3 px-4 w-10 text-center">تحديد</th>
                                        <th className="py-3 px-4 font-medium">الصنف و SKU</th>
                                        <th className="py-3 px-4 font-medium text-center">الرصيد الحالي</th>
                                        <th className="py-3 px-4 font-medium text-center">حد الطلب</th>
                                        <th className="py-3 px-4 font-medium text-center w-36">كمية الطلب</th>
                                        <th className="py-3 px-4 font-medium text-left">سعر الشراء</th>
                                        <th className="py-3 px-4 font-medium text-left">التكلفة التقديرية</th>
                                        <th className="py-3 px-4 font-medium text-center">إجراء سريع</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-700/70">
                                    {lowStockItems.map(entry => {
                                        const qty = reorderQuantities[entry.item.id] ?? entry.suggestedQty;
                                        const estCost = round2(qty * entry.item.purchasePrice);
                                        const isOut = entry.totalStock === 0;
                                        return (
                                            <tr key={entry.item.id} className="hover:bg-gray-700/30 transition-colors">
                                                <td className="py-3 px-4 text-center">
                                                    <input
                                                        type="checkbox"
                                                        checked={!!selectedReorderIds[entry.item.id]}
                                                        onChange={e =>
                                                            setSelectedReorderIds(prev => ({
                                                                ...prev,
                                                                [entry.item.id]: e.target.checked,
                                                            }))
                                                        }
                                                        className="w-4 h-4 rounded border-gray-600 bg-gray-900 text-indigo-600 focus:ring-indigo-500"
                                                    />
                                                </td>
                                                <td className="py-3 px-4">
                                                    <div className="font-semibold text-white">{entry.item.name}</div>
                                                    <div className="text-xs text-gray-400 font-mono tabular-nums mt-0.5">
                                                        {toArabicDigits(entry.item.sku)} · {entry.item.category}
                                                    </div>
                                                </td>
                                                <td
                                                    className={`py-3 px-4 text-center font-mono tabular-nums font-bold ${
                                                        isOut ? 'text-red-400' : 'text-amber-400'
                                                    }`}
                                                >
                                                    {formatArabicNumber(entry.totalStock)} {isOut ? '(نفد)' : ''}
                                                </td>
                                                <td className="py-3 px-4 text-center font-mono tabular-nums text-gray-300">
                                                    {formatArabicNumber(entry.item.reorderPoint)}
                                                </td>
                                                <td className="py-3 px-4">
                                                    <ArabicNumberInput
                                                        min={1}
                                                        step={1}
                                                        allowDecimal={false}
                                                        value={qty}
                                                        onValueChange={val =>
                                                            setReorderQuantities(prev => ({
                                                                ...prev,
                                                                [entry.item.id]: Math.max(1, val || 1),
                                                            }))
                                                        }
                                                        aria-label={`كمية إعادة طلب ${entry.item.name}`}
                                                        className="w-full bg-gray-900 text-white px-2.5 py-1.5 rounded-md border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                                    />
                                                </td>
                                                <td className="py-3 px-4 text-left font-mono tabular-nums text-gray-200 whitespace-nowrap">
                                                    {formatAmount(entry.item.purchasePrice)} {currencySymbol}
                                                </td>
                                                <td className="py-3 px-4 text-left font-mono tabular-nums font-semibold text-indigo-300 whitespace-nowrap">
                                                    {formatAmount(estCost)} {currencySymbol}
                                                </td>
                                                <td className="py-3 px-4 text-center whitespace-nowrap">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleCreateReorderInvoice([entry])}
                                                        className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                                    >
                                                        طلب توريد
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}

            {/* MODAL 1: ADD / EDIT SUPPLIER */}
            <Modal
                isOpen={isSupplierModalOpen}
                onClose={() => setIsSupplierModalOpen(false)}
                size="md"
                title={editingSupplier ? `تعديل ملف المورد: ${editingSupplier.name}` : 'إضافة مورد جديد'}
                subtitle="إدارة بيانات الهوية والتواصل والشروط الائتمانية والضريبية للمورد"
            >
                <form onSubmit={handleSaveSupplier} className="space-y-5">
                    {supFormError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {supFormError}
                        </div>
                    )}

                    <div className="space-y-4">
                        <h4 className="text-xs font-semibold text-gray-400 border-b border-gray-700/70 pb-1.5">
                            بيانات الهوية والتواصل
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    اسم المورد / الشركة <span className="text-red-400">*</span>
                                </label>
                                <input
                                    type="text"
                                    required
                                    value={supName}
                                    onChange={e => setSupName(e.target.value)}
                                    placeholder="مثال: شركة التوريدات الحديثة"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    التصنيف / النشاط
                                </label>
                                <input
                                    type="text"
                                    value={supCategory}
                                    onChange={e => setSupCategory(e.target.value)}
                                    placeholder="مثال: إلكترونيات، أثاث مكتبي..."
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">رقم الهاتف</label>
                                <input
                                    type="text"
                                    value={supPhone}
                                    onChange={e => setSupPhone(e.target.value)}
                                    placeholder="٠١٠xxxxxxxx"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    البريد الإلكتروني
                                </label>
                                <input
                                    type="email"
                                    value={supEmail}
                                    onChange={e => setSupEmail(e.target.value)}
                                    placeholder="orders@supplier.com"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">العنوان</label>
                                <input
                                    type="text"
                                    value={supAddress}
                                    onChange={e => setSupAddress(e.target.value)}
                                    placeholder="المدينة - الحي - المنطقة الصناعية"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    ملخص التواصل بالفواتير
                                </label>
                                <input
                                    type="text"
                                    value={supContact}
                                    onChange={e => setSupContact(e.target.value)}
                                    placeholder="يُنشأ تلقائياً من الهاتف والبريد إن تُرك فارغاً"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                        </div>
                    </div>

                    <div className="space-y-4">
                        <h4 className="text-xs font-semibold text-gray-400 border-b border-gray-700/70 pb-1.5">
                            الشروط المالية والضريبية
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    الرقم الضريبي
                                </label>
                                <input
                                    type="text"
                                    value={supTaxNumber}
                                    onChange={e => setSupTaxNumber(e.target.value)}
                                    placeholder="٣٠٠-xxx-xxx"
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    مهلة السداد (أيام)
                                </label>
                                <ArabicNumberInput
                                    min={0}
                                    step={1}
                                    allowDecimal={false}
                                    value={supPaymentTermsDays}
                                    onTextChange={val => setSupPaymentTermsDays(val)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-300 mb-1.5">
                                    الحد الائتماني ({currencySymbol})
                                </label>
                                <ArabicNumberInput
                                    min={0}
                                    step={0.01}
                                    value={supCreditLimit}
                                    onTextChange={val => setSupCreditLimit(val)}
                                    className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                            </div>
                        </div>

                        <div className="flex items-center justify-between gap-4 pt-1">
                            <label className="inline-flex items-center gap-2 text-sm text-gray-200 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={supIsActive}
                                    onChange={e => setSupIsActive(e.target.checked)}
                                    className="w-4 h-4 rounded border-gray-600 bg-gray-900 text-indigo-600 focus:ring-indigo-500"
                                />
                                مورد نشط (يظهر في قوائم فواتير الشراء الجديدة)
                            </label>
                        </div>

                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">ملاحظات داخلية</label>
                            <textarea
                                rows={2}
                                value={supNotes}
                                onChange={e => setSupNotes(e.target.value)}
                                placeholder="شروط التسليم، أوقات التوريد، أو ملاحظات التعاقد..."
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setIsSupplierModalOpen(false)}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white text-sm rounded-lg transition-colors"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold rounded-lg transition-colors"
                        >
                            {editingSupplier ? 'حفظ التعديلات' : 'حفظ المورد'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* MODAL 2: SUPPLIER PAYMENT / INVOICE SETTLEMENT */}
            <Modal
                isOpen={paymentModalState.isOpen}
                onClose={() => setPaymentModalState({ isOpen: false, invoice: null, supplierId: '' })}
                size="md"
                title={
                    paymentModalState.invoice
                        ? `سداد وتسوية فاتورة المشتريات — ${toArabicDigits(paymentModalState.invoice.id)}`
                        : 'تسجيل سند دفعة لمورد'
                }
                subtitle="ينشئ تلقائياً سند صرف مالي وقيد يومية متوازن في الحسابات العامة"
            >
                <form onSubmit={handleSubmitPayment} className="space-y-4">
                    {payError && (
                        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-300 text-xs">
                            {payError}
                        </div>
                    )}

                    {paymentModalState.invoice ? (
                        <div className="p-4 rounded-lg bg-gray-900/70 border border-gray-700/80 grid grid-cols-3 gap-3 text-xs">
                            <div>
                                <p className="text-gray-400">المورد</p>
                                <p className="font-semibold text-white mt-1 truncate">
                                    {supplierMap.get(paymentModalState.invoice.supplierId)?.name || 'مورد'}
                                </p>
                            </div>
                            <div>
                                <p className="text-gray-400">إجمالي الفاتورة</p>
                                <p className="font-mono tabular-nums font-semibold text-gray-200 mt-1">
                                    {formatAmount(paymentModalState.invoice.total)} {currencySymbol}
                                </p>
                            </div>
                            <div>
                                <p className="text-gray-400">المتبقي للسداد</p>
                                <p className="font-mono tabular-nums font-bold text-amber-400 mt-1">
                                    {formatAmount(
                                        Math.max(
                                            0,
                                            paymentModalState.invoice.total -
                                                (paymentModalState.invoice.paidAmount ??
                                                    (paymentModalState.invoice.status === 'مدفوعة'
                                                        ? paymentModalState.invoice.total
                                                        : 0))
                                        )
                                    )}{' '}
                                    {currencySymbol}
                                </p>
                            </div>
                        </div>
                    ) : (
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">المورد المستفيد</label>
                            <select
                                value={paymentModalState.supplierId}
                                onChange={e => {
                                    const nextSupId = e.target.value;
                                    setPaymentModalState(prev => ({ ...prev, supplierId: nextSupId }));
                                    const bal = Math.max(0, supplierBalances.get(nextSupId)?.netBalance ?? 0);
                                    if (bal > 0.01) setPayAmount(String(round2(bal)));
                                }}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {suppliers.map(s => {
                                    const b = supplierBalances.get(s.id)?.netBalance ?? 0;
                                    return (
                                        <option key={s.id} value={s.id}>
                                            {s.name} — الرصيد: {formatAmount(b)} {currencySymbol}
                                        </option>
                                    );
                                })}
                            </select>
                        </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <div className="flex items-center justify-between mb-1.5">
                                <label className="text-xs font-medium text-gray-300">
                                    مبلغ الدفعة ({currencySymbol})
                                </label>
                                {paymentModalState.invoice && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const inv = paymentModalState.invoice!;
                                            const rem = round2(
                                                Math.max(
                                                    0,
                                                    inv.total -
                                                        (inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0))
                                                )
                                            );
                                            setPayAmount(String(rem));
                                        }}
                                        className="text-[11px] text-indigo-400 hover:text-indigo-300"
                                    >
                                        تعبئة المتبقي بالكامل
                                    </button>
                                )}
                            </div>
                            <ArabicNumberInput
                                min={0.01}
                                step={0.01}
                                allowEmpty={true}
                                required
                                value={payAmount}
                                onTextChange={val => setPayAmount(val)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">تاريخ الدفعة</label>
                            <input
                                type="date"
                                required
                                value={payDate}
                                onChange={e => setPayDate(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm font-mono tabular-nums focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">طريقة الصرف</label>
                            <select
                                value={payMethod}
                                onChange={e => handlePayMethodChange(e.target.value as 'نقدي' | 'تحويل بنكي')}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                <option value="نقدي">نقدي</option>
                                <option value="تحويل بنكي">تحويل بنكي</option>
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-300 mb-1.5">حساب الصرف (الخزينة/البنك)</label>
                            <select
                                value={payAccountId}
                                onChange={e => setPayAccountId(e.target.value)}
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            >
                                {treasuryAccounts.map(acc => (
                                    <option key={acc.id} value={acc.id}>
                                        {acc.code ? `${toArabicDigits(acc.code)} — ` : ''}
                                        {acc.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-300 mb-1.5">البيان / الملاحظات</label>
                        <input
                            type="text"
                            value={payNotes}
                            onChange={e => setPayNotes(e.target.value)}
                            placeholder="رقم الحوالة أو ملاحظات الدفع..."
                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                    </div>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700">
                        <button
                            type="button"
                            onClick={() => setPaymentModalState({ isOpen: false, invoice: null, supplierId: '' })}
                            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white text-sm rounded-lg transition-colors"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-6 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg transition-colors"
                        >
                            تأكيد الصرف وترحيل السند
                        </button>
                    </div>
                </form>
            </Modal>

            {/* MODAL 3: SUPPLIER STATEMENT OF ACCOUNT */}
            <Modal
                isOpen={!!statementSupplier}
                onClose={() => setStatementSupplier(null)}
                size="xl"
                title={statementSupplier ? `كشف حساب المورد — ${statementSupplier.name}` : 'كشف حساب المورد'}
                subtitle="تسلسل زمني مطابق للفواتير والمدفوعات والسندات وأقساط الشيكات الصادرة"
            >
                {statementSupplier && statementData && (
                    <div className="space-y-5">
                        {/* Action & Date Filter Bar */}
                        <div className="no-print flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-gray-700">
                            <div className="flex flex-wrap items-center gap-2.5 text-xs">
                                <span className="text-gray-400">الفترة من</span>
                                <input
                                    type="date"
                                    value={stmtDateFrom}
                                    onChange={e => setStmtDateFrom(e.target.value)}
                                    className="bg-gray-900 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 font-mono tabular-nums"
                                />
                                <span className="text-gray-400">إلى</span>
                                <input
                                    type="date"
                                    value={stmtDateTo}
                                    onChange={e => setStmtDateTo(e.target.value)}
                                    className="bg-gray-900 text-white px-2.5 py-1.5 rounded-lg border border-gray-700 font-mono tabular-nums"
                                />
                                {(stmtDateFrom || stmtDateTo) && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setStmtDateFrom('');
                                            setStmtDateTo('');
                                        }}
                                        className="px-2.5 py-1.5 rounded-lg bg-gray-700 text-gray-200 hover:bg-gray-600"
                                    >
                                        الكل
                                    </button>
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => openPaymentModal({ supplierId: statementSupplier.id })}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <BanknotesIcon className="w-4 h-4" />
                                    تسجيل دفعة للمورد
                                </button>
                                <button
                                    type="button"
                                    onClick={handleExportStatementCsv}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                                >
                                    <ArrowDownTrayIcon className="w-4 h-4" />
                                    تصدير CSV
                                </button>
                                <button
                                    type="button"
                                    onClick={handleExportStatementExcel}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <ArrowDownTrayIcon className="w-4 h-4" />
                                    تصدير Excel
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setStatementPrintState({
                                            open: true,
                                            autoPrint: !resolvePrintSettings(settings).showPreviewBeforePrint,
                                        })
                                    }
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    معاينة وطباعة / PDF
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setStatementPrintState({ open: true, autoPrint: true })}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-indigo-500/40 text-indigo-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    طباعة مباشرة
                                </button>
                            </div>
                        </div>

                        {/* Printable / Viewable Ledger Sheet */}
                        <div className="space-y-4">
                            {/* Summary Metrics */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                    <p className="text-xs text-gray-400">مشتريات الفترة (دائن للمورد)</p>
                                    <p className="text-lg font-bold text-white font-mono tabular-nums mt-1">
                                        {formatAmount(statementData.periodCredits)} {currencySymbol}
                                    </p>
                                </div>
                                <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                    <p className="text-xs text-gray-400">مدفوعات الفترة (مدين مسدد)</p>
                                    <p className="text-lg font-bold text-emerald-400 font-mono tabular-nums mt-1">
                                        {formatAmount(statementData.periodDebits)} {currencySymbol}
                                    </p>
                                </div>
                                <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                    <p className="text-xs text-gray-400">شيكات صادرة غير مسددة ({formatArabicNumber(statementData.openChecksCount)})</p>
                                    <p className="text-lg font-bold text-indigo-400 font-mono tabular-nums mt-1">
                                        {formatAmount(statementData.openChecksRemaining)} {currencySymbol}
                                    </p>
                                </div>
                                <div className="p-3.5 rounded-lg bg-gray-900/70 border border-gray-700/70">
                                    <p className="text-xs text-gray-400">الرصيد الختامي المستحق</p>
                                    <p
                                        className={`text-lg font-bold font-mono tabular-nums mt-1 ${
                                            statementData.closingBalance > 0.01
                                                ? 'text-amber-400'
                                                : statementData.closingBalance < -0.01
                                                ? 'text-sky-400'
                                                : 'text-emerald-400'
                                        }`}
                                    >
                                        {formatAmount(statementData.closingBalance)} {currencySymbol}
                                    </p>
                                </div>
                            </div>

                            {/* Ledger Table */}
                            <div className="border border-gray-700 rounded-lg overflow-hidden">
                                <div className="overflow-x-auto">
                                    <table className="w-full text-right text-xs sm:text-sm">
                                        <thead className="bg-gray-900/70 border-b border-gray-700 text-gray-400 text-xs">
                                            <tr>
                                                <th className="py-2.5 px-3 font-medium">التاريخ</th>
                                                <th className="py-2.5 px-3 font-medium">المرجع</th>
                                                <th className="py-2.5 px-3 font-medium">النوع</th>
                                                <th className="py-2.5 px-3 font-medium">البيان</th>
                                                <th className="py-2.5 px-3 font-medium text-left">للمورد (فاتورة)</th>
                                                <th className="py-2.5 px-3 font-medium text-left">مسدد للمورد</th>
                                                <th className="py-2.5 px-3 font-medium text-left">الرصيد</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-700/70">
                                            {stmtDateFrom && (
                                                <tr className="bg-gray-900/40 text-gray-300">
                                                    <td className="py-2.5 px-3 font-mono tabular-nums">{toArabicDigits(stmtDateFrom)}</td>
                                                    <td className="py-2.5 px-3">—</td>
                                                    <td className="py-2.5 px-3 font-medium">رصيد سابق</td>
                                                    <td className="py-2.5 px-3 text-gray-400">رصيد مرحل قبل بداية الفترة</td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums">—</td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums">—</td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold">
                                                        {formatAmount(statementData.openingBeforeFilter)}
                                                    </td>
                                                </tr>
                                            )}
                                            {statementData.rows.map(row => (
                                                <tr key={row.id} className="hover:bg-gray-700/20">
                                                    <td className="py-2.5 px-3 font-mono tabular-nums text-gray-300 whitespace-nowrap">
                                                        {toArabicDigits(row.date)}
                                                    </td>
                                                    <td className="py-2.5 px-3 font-mono tabular-nums text-indigo-300 whitespace-nowrap">
                                                        {row.linkedInvoice ? (
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    setPreviewRecord({
                                                                        kind: 'purchase',
                                                                        invoice: row.linkedInvoice!,
                                                                    })
                                                                }
                                                                className="hover:underline"
                                                            >
                                                                {toArabicDigits(row.docRef)}
                                                            </button>
                                                        ) : (
                                                            toArabicDigits(row.docRef)
                                                        )}
                                                    </td>
                                                    <td className="py-2.5 px-3 text-gray-200 whitespace-nowrap font-medium">
                                                        {row.typeLabel}
                                                    </td>
                                                    <td className="py-2.5 px-3 text-gray-300 max-w-xs truncate" title={row.description}>
                                                        {row.description}
                                                    </td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-white whitespace-nowrap">
                                                        {row.creditToSupplier > 0 ? formatAmount(row.creditToSupplier) : '—'}
                                                    </td>
                                                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-emerald-400 whitespace-nowrap">
                                                        {row.debitPaidToSupplier > 0 ? formatAmount(row.debitPaidToSupplier) : '—'}
                                                    </td>
                                                    <td
                                                        className={`py-2.5 px-3 text-left font-mono tabular-nums font-bold whitespace-nowrap ${
                                                            row.balanceAfter > 0.01
                                                                ? 'text-amber-400'
                                                                : row.balanceAfter < -0.01
                                                                ? 'text-sky-400'
                                                                : 'text-emerald-400'
                                                        }`}
                                                    >
                                                        {formatAmount(row.balanceAfter)}
                                                    </td>
                                                </tr>
                                            ))}
                                            {statementData.rows.length === 0 && (
                                                <tr>
                                                    <td colSpan={7} className="py-10 text-center text-gray-400 text-sm">
                                                        لا توجد حركات مسجلة لهذا المورد في الفترة المختارة.
                                                    </td>
                                                </tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </Modal>

            {/* CONFIRM DELETE SUPPLIER */}
            <ConfirmModal
                isOpen={!!deletingSupplier}
                onClose={() => setDeletingSupplier(null)}
                onConfirm={handleConfirmDeleteSupplier}
                title="تأكيد حذف المورد"
                message={deletingSupplier ? `هل أنت متأكد من حذف المورد "${deletingSupplier.name}"؟` : ''}
                confirmLabel="حذف المورد"
                variant="danger"
            />

            {/* CONFIRM DELETE INVOICE */}
            <ConfirmModal
                isOpen={!!deletingInvoice}
                onClose={() => setDeletingInvoice(null)}
                onConfirm={handleConfirmDeleteInvoice}
                title="تأكيد حذف فاتورة المشتريات"
                message={
                    deletingInvoice
                        ? `سيتم حذف الفاتورة ${toArabicDigits(deletingInvoice.id)} وعكس الكميات الموردة من المستودع وحذف أذونات الإضافة المرتبطة بها.`
                        : ''
                }
                details="ملاحظة: في حال وجود سندات أو شيكات مرتبطة أو صرف الكميات من المخزون، سيتم منع الحذف حفاظاً على سلامة البيانات."
                confirmLabel="حذف الفاتورة وعكس المخزون"
                variant="danger"
            />

            {/* INVOICE BUILDER MODAL */}
            <InvoiceBuilderModal
                isOpen={isInvoiceModalOpen}
                onClose={() => {
                    setIsInvoiceModalOpen(false);
                    setEditingPurchaseInvoice(null);
                }}
                mode="purchase"
                items={items}
                setItems={setItems}
                warehouses={warehouses}
                customers={[]}
                suppliers={suppliers}
                setSalesInvoices={dummySetSales}
                setPurchaseInvoices={setPurchaseInvoices}
                setTransactions={setTransactions}
                vouchers={vouchers}
                purchaseInvoices={purchaseInvoices}
                settings={settings}
                allowedWarehouseIds={allowedWarehouseIds}
                canViewCosts={canViewCosts}
                currentUserName={currentUserName}
                existingInvoiceIds={purchaseInvoices.map(i => i.id)}
                editingInvoice={
                    editingPurchaseInvoice ? { kind: 'purchase', invoice: editingPurchaseInvoice } : null
                }
                initialPartyId={builderInitialPartyId}
                initialLines={builderInitialLines}
                initialNotes={builderInitialNotes}
                onCreated={invId => showStatus('success', `تم حفظ فاتورة المشتريات ${toArabicDigits(invId)} وترحيل الأصناف للمستودع.`)}
                onUpdated={invId => showStatus('success', `تم تحديث فاتورة المشتريات ${toArabicDigits(invId)} ومزامنة المخزون والحركات.`)}
            />

            {/* INVOICE PREVIEW & PRINT MODAL */}
            <InvoicePreviewModal
                record={previewRecord}
                onClose={() => setPreviewRecord(null)}
                items={items}
                warehouses={warehouses}
                customers={[]}
                suppliers={suppliers}
                transactions={transactions}
                vouchers={vouchers}
                onMarkPaid={handleMarkPaid}
                onRecordPayment={rec => {
                    setPreviewRecord(null);
                    if (rec.kind === 'purchase') openPaymentModal({ invoice: rec.invoice });
                }}
                onEdit={rec => {
                    if (rec.kind === 'purchase') openEditPurchaseInvoice(rec.invoice);
                }}
                settings={settings}
            />

            {/* SUPPLIER STATEMENT PRINT PREVIEW STUDIO */}
            <PrintPreviewModal
                isOpen={statementPrintState.open && !!statementSupplier && !!statementData}
                onClose={() => setStatementPrintState({ open: false, autoPrint: false })}
                payload={
                    statementSupplier && statementData
                        ? ({
                              kind: 'table',
                              domain: 'statement',
                              docKey: `sup_stmt:${statementSupplier.id}`,
                              title: `كشف حساب المورد — ${statementSupplier.name}`,
                              subtitle: `تسلسل زمني مطابق لفواتير المشتريات والمدفوعات والسندات وأقساط الشيكات الصادرة`,
                              docRef: statementSupplier.taxNumber || statementSupplier.id,
                              currencySymbol,
                              companyName: settings?.companyName || 'نظام إدارة المخازن والمحاسبة',
                              taxNumber: settings?.taxNumber,
                              companyPhone: settings?.companyPhone,
                              companyAddress: settings?.companyAddress,
                              metaPairs: [
                                  { label: 'المورد', value: statementSupplier.name },
                                  { label: 'بيانات التواصل', value: statementSupplier.contact ? toArabicDigits(statementSupplier.contact) : '—' },
                                  { label: 'الفترة من', value: stmtDateFrom ? toArabicDigits(stmtDateFrom) : 'بداية التعامل' },
                                  { label: 'الفترة إلى', value: stmtDateTo ? toArabicDigits(stmtDateTo) : 'حتى تاريخه' },
                              ],
                              kpis: [
                                  { label: 'مشتريات الفترة (دائن)', value: `${formatAmount(statementData.periodCredits)} ${currencySymbol}` },
                                  { label: 'مدفوعات الفترة (مدين)', value: `${formatAmount(statementData.periodDebits)} ${currencySymbol}`, tone: 'emerald' },
                                  { label: 'شيكات صادرة مفتوحة', value: `${formatAmount(statementData.openChecksRemaining)} ${currencySymbol}`, tone: 'indigo' },
                                  {
                                      label: 'الرصيد الختامي المستحق',
                                      value: `${formatAmount(statementData.closingBalance)} ${currencySymbol}`,
                                      tone: statementData.closingBalance > 0.01 ? 'amber' : 'emerald',
                                  },
                              ],
                              columns: [
                                  { key: 'date', label: 'التاريخ', mono: true },
                                  { key: 'docRef', label: 'المرجع', mono: true },
                                  { key: 'typeLabel', label: 'النوع' },
                                  { key: 'description', label: 'البيان' },
                                  { key: 'credit', label: 'للمورد (فاتورة)', align: 'left', mono: true },
                                  { key: 'debit', label: 'مسدد للمورد', align: 'left', mono: true },
                                  { key: 'balance', label: 'الرصيد', align: 'left', mono: true },
                              ],
                              rows: [
                                  ...(stmtDateFrom
                                      ? [
                                            {
                                                id: 'opening_row',
                                                cells: {
                                                    date: { display: toArabicDigits(stmtDateFrom) },
                                                    docRef: { display: '—' },
                                                    typeLabel: { display: 'رصيد سابق', bold: true },
                                                    description: { display: 'رصيد مرحل قبل بداية الفترة' },
                                                    credit: { display: '—' },
                                                    debit: { display: '—' },
                                                    balance: { display: formatAmount(statementData.openingBeforeFilter), bold: true },
                                                },
                                            },
                                        ]
                                      : []),
                                  ...statementData.rows.map(row => ({
                                      id: row.id,
                                      cells: {
                                          date: { display: toArabicDigits(row.date) },
                                          docRef: { display: toArabicDigits(row.docRef) },
                                          typeLabel: { display: row.typeLabel, bold: true },
                                          description: { display: row.description },
                                          credit: { display: row.creditToSupplier > 0 ? formatAmount(row.creditToSupplier) : '—' },
                                          debit: {
                                              display: row.debitPaidToSupplier > 0 ? formatAmount(row.debitPaidToSupplier) : '—',
                                              tone: 'emerald' as const,
                                          },
                                          balance: {
                                              display: formatAmount(row.balanceAfter),
                                              bold: true,
                                              tone:
                                                  row.balanceAfter > 0.01
                                                      ? ('amber' as const)
                                                      : row.balanceAfter < -0.01
                                                      ? ('indigo' as const)
                                                      : ('emerald' as const),
                                          },
                                      },
                                  })),
                              ],
                              totalsRow: {
                                  date: { display: 'الإجمالي' },
                                  docRef: { display: '' },
                                  typeLabel: { display: '' },
                                  description: { display: `${formatArabicNumber(statementData.rows.length)} حركة` },
                                  credit: { display: formatAmount(statementData.periodCredits) },
                                  debit: { display: formatAmount(statementData.periodDebits) },
                                  balance: { display: `${formatAmount(statementData.closingBalance)} ${currencySymbol}` },
                              },
                              signatures: ['إعداد الحسابات', 'مراجعة المشتريات', 'مصادقة المورد'],
                          } as TablePrintPayload)
                        : null
                }
                settings={settings}
                autoExecutePrintOnOpen={statementPrintState.autoPrint}
            />
        </div>
    );
};

export default Purchases;
