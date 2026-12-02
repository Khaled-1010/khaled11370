import assert from 'node:assert/strict';
import test from 'node:test';
import {
    auditSystemIntegrity,
    buildInvoiceSettlementRecords,
    computeAutoInvoiceJournalEntries,
    computeCustomerBalances,
    computeSupplierBalances,
} from '../utils/erpIntegrity.ts';

const round2 = n => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

const accounts = [
    { id: 'acc1', code: '1101', name: 'الصندوق', type: 'أصل', normalBalance: 'مدين', openingBalance: 0 },
    { id: 'acc2', code: '1102', name: 'البنك', type: 'أصل', normalBalance: 'مدين', openingBalance: 0 },
    { id: 'acc4', code: '2101', name: 'الموردون', type: 'خصم', normalBalance: 'دائن', openingBalance: 0 },
    { id: 'acc5', code: '1104', name: 'العملاء', type: 'أصل', normalBalance: 'مدين', openingBalance: 0 },
    { id: 'acc7', code: '4101', name: 'إيرادات مبيعات', type: 'إيراد', normalBalance: 'دائن', openingBalance: 0 },
    { id: 'acc8', code: '5201', name: 'مصروفات التشغيل', type: 'مصروف', normalBalance: 'مدين', openingBalance: 0 },
    { id: 'acc9', code: '1105', name: 'ضريبة مدخلات', type: 'أصل', normalBalance: 'مدين', openingBalance: 0 },
    { id: 'acc11', code: '2102', name: 'ضريبة مخرجات', type: 'خصم', normalBalance: 'دائن', openingBalance: 0 },
    { id: 'acc15', code: '4102', name: 'خصم مكتسب', type: 'إيراد', normalBalance: 'دائن', openingBalance: 0 },
    { id: 'acc16', code: '5101', name: 'تكلفة المشتريات', type: 'مصروف', normalBalance: 'مدين', openingBalance: 0 },
    { id: 'acc17', code: '5202', name: 'خصم مسموح به', type: 'مصروف', normalBalance: 'مدين', openingBalance: 0 },
    { id: 'acc18', code: '5203', name: 'الأجور', type: 'مصروف', normalBalance: 'مدين', openingBalance: 0 },
];

const customers = [{ id: 'cus-1', name: 'عميل اختبار', contact: '' }];
const suppliers = [{ id: 'sup-1', name: 'مورد اختبار', contact: '' }];
const warehouses = [{ id: 'wh-1', name: 'المستودع الرئيسي' }];

const baseSalesInvoice = {
    id: 'S-1',
    date: '2026-11-20',
    customerId: 'cus-1',
    warehouseId: 'wh-1',
    items: [{ itemId: 'item-1', quantity: 2, unitPrice: 100, discountPercent: 0 }],
    subtotal: 200,
    discount: 20,
    taxRate: 14,
    taxAmount: 25.2,
    extraExpenses: [{ id: 'exp-ship', label: 'شحن', amount: 5 }],
    expensesTotal: 5,
    total: 210.2,
    paidAmount: 50,
    status: 'جزئية',
    paymentMethod: 'نقدي',
};

const basePurchaseInvoice = {
    id: 'P-1',
    date: '2026-11-21',
    supplierId: 'sup-1',
    warehouseId: 'wh-1',
    items: [{ itemId: 'item-1', quantity: 3, unitPrice: 40, discountPercent: 0 }],
    subtotal: 120,
    discount: 0,
    taxRate: 0,
    taxAmount: 0,
    expensesTotal: 0,
    total: 120,
    paidAmount: 20,
    status: 'جزئية',
    paymentMethod: 'نقدي',
};

const settings = {
    companyName: 'شركة اختبار',
    companyPhone: '',
    companyAddress: '',
    taxNumber: '',
    currencyCode: 'EGP',
    currencySymbol: 'ج.م',
    taxRate: 14,
    invoicePrefixSales: 'SINV',
    invoicePrefixPurchase: 'PINV',
    invoiceFooterNote: '',
    lowStockAlertEnabled: false,
    defaultWarehouseId: 'wh-1',
};

test('full sales and purchase cycle stays balanced and reconciles with sub-ledgers', () => {
    const salesSettlement = buildInvoiceSettlementRecords({
        kind: 'sales',
        invoice: baseSalesInvoice,
        customers,
        suppliers,
        vouchers: [],
        accounts,
        journalEntries: [],
        amount: 100,
        date: '2026-11-22',
    });
    assert.equal(salesSettlement.newPaidTotal, 150);
    assert.equal(salesSettlement.newStatus, 'جزئية');
    assert.ok(salesSettlement.newVoucher);
    assert.ok(salesSettlement.newJournalEntry);

    const purchaseSettlement = buildInvoiceSettlementRecords({
        kind: 'purchase',
        invoice: basePurchaseInvoice,
        customers,
        suppliers,
        vouchers: [],
        accounts,
        journalEntries: [salesSettlement.newJournalEntry],
        amount: 100,
        date: '2026-11-22',
    });
    assert.equal(purchaseSettlement.newPaidTotal, 120);
    assert.equal(purchaseSettlement.newStatus, 'مدفوعة');
    assert.ok(purchaseSettlement.newVoucher);
    assert.ok(purchaseSettlement.newJournalEntry);

    const salesInvoice = {
        ...baseSalesInvoice,
        paidAmount: salesSettlement.newPaidTotal,
        status: salesSettlement.newStatus,
    };
    const purchaseInvoice = {
        ...basePurchaseInvoice,
        paidAmount: purchaseSettlement.newPaidTotal,
        status: purchaseSettlement.newStatus,
    };
    const vouchers = [salesSettlement.newVoucher, purchaseSettlement.newVoucher];
    const journalEntries = [salesSettlement.newJournalEntry, purchaseSettlement.newJournalEntry];

    const autoEntries = computeAutoInvoiceJournalEntries({
        salesInvoices: [salesInvoice],
        purchaseInvoices: [purchaseInvoice],
        vouchers,
        accounts,
        customers,
        suppliers,
    });
    const allEntries = [...journalEntries, ...autoEntries];

    for (const entry of allEntries) {
        const debit = round2(entry.lines.reduce((sum, line) => sum + (Number(line.debit) || 0), 0));
        const credit = round2(entry.lines.reduce((sum, line) => sum + (Number(line.credit) || 0), 0));
        assert.equal(debit, credit, `القيد ${entry.id} غير متزن`);
    }

    const debitsByAccount = new Map();
    const creditsByAccount = new Map();
    for (const entry of allEntries) {
        for (const line of entry.lines) {
            debitsByAccount.set(
                line.accountId,
                round2((debitsByAccount.get(line.accountId) || 0) + (Number(line.debit) || 0))
            );
            creditsByAccount.set(
                line.accountId,
                round2((creditsByAccount.get(line.accountId) || 0) + (Number(line.credit) || 0))
            );
        }
    }

    const customerSummary = computeCustomerBalances(customers, [salesInvoice], vouchers).get('cus-1');
    const supplierSummary = computeSupplierBalances(suppliers, [purchaseInvoice], vouchers).get('sup-1');
    const customerGlBalance = round2(
        (debitsByAccount.get('acc5') || 0) - (creditsByAccount.get('acc5') || 0)
    );
    const supplierGlBalance = round2(
        (creditsByAccount.get('acc4') || 0) - (debitsByAccount.get('acc4') || 0)
    );

    assert.equal(customerSummary.netBalance, 60.2);
    assert.equal(customerGlBalance, 60.2);
    assert.equal(customerSummary.netBalance, customerGlBalance);
    assert.equal(supplierSummary.netBalance, 0);
    assert.equal(supplierGlBalance, 0);
    assert.equal(supplierSummary.netBalance, supplierGlBalance);

    const item = {
        id: 'item-1',
        name: 'صنف اختبار',
        description: '',
        sku: 'SKU-1',
        category: 'عام',
        stock: { 'wh-1': 11 },
        reorderPoint: 0,
        purchasePrice: 40,
        salePrice: 100,
    };

    const report = auditSystemIntegrity({
        items: [item],
        warehouses,
        transactions: [
            {
                id: 'tx-s',
                date: '2026-11-20T12:00:00.000Z',
                type: 'إذن صرف',
                itemId: 'item-1',
                quantity: 2,
                warehouseId: 'wh-1',
                reference: 'S-1',
            },
            {
                id: 'tx-p',
                date: '2026-11-21T12:00:00.000Z',
                type: 'إذن إضافة',
                itemId: 'item-1',
                quantity: 3,
                warehouseId: 'wh-1',
                reference: 'P-1',
            },
        ],
        suppliers,
        customers,
        purchaseInvoices: [purchaseInvoice],
        salesInvoices: [salesInvoice],
        accounts,
        journalEntries,
        vouchers,
        settings,
    });

    assert.equal(report.issues.length, 0, report.issues.map(issue => issue.id).join(', '));
    assert.equal(report.isHealthy, true);
    assert.equal(report.reconciliation.trialBalanceDiff, 0);
    assert.equal(report.reconciliation.customerSubLedgerTotal, 60.2);
    assert.equal(report.reconciliation.customerGlBalance, 60.2);
    assert.equal(report.reconciliation.supplierSubLedgerTotal, 0);
    assert.equal(report.reconciliation.supplierGlBalance, 0);
});

test('checks, linked vouchers, and advances reconcile end to end with the general ledger', () => {
    const salesInvoice = {
        ...baseSalesInvoice,
        id: 'S-CHK',
        total: 1000,
        subtotal: 1000,
        discount: 0,
        taxRate: 0,
        taxAmount: 0,
        expensesTotal: 0,
        extraExpenses: [],
        paidAmount: 450,
        status: 'جزئية',
    };

    const purchaseInvoice = {
        ...basePurchaseInvoice,
        id: 'P-CHK',
        total: 800,
        subtotal: 800,
        discount: 0,
        taxRate: 0,
        taxAmount: 0,
        expensesTotal: 0,
        paidAmount: 330,
        status: 'جزئية',
    };

    const vouchers = [
        {
            id: 'vch-cus-linked',
            voucherNumber: 'CUS-PAY-3001',
            date: '2026-11-22',
            type: 'دفعة عميل',
            amount: 300,
            paymentMethod: 'نقدي',
            customerId: 'cus-1',
            linkedInvoiceId: 'S-CHK',
            partyName: 'عميل اختبار',
            journalEntryId: 'JE-C1',
        },
        {
            id: 'vch-cus-advance',
            voucherNumber: 'CUS-PAY-3002',
            date: '2026-11-23',
            type: 'دفعة عميل',
            amount: 100,
            paymentMethod: 'نقدي',
            customerId: 'cus-1',
            partyName: 'عميل اختبار',
            journalEntryId: 'JE-C2',
        },
        {
            id: 'vch-cus-check',
            voucherNumber: 'CHQ-IN-3001',
            date: '2026-11-24',
            type: 'قبض شيك',
            amount: 200,
            settledAmount: 50,
            checkStatus: 'محصّل جزئياً',
            checkNumber: '7001',
            paymentMethod: 'شيك',
            customerId: 'cus-1',
            linkedInvoiceId: 'S-CHK',
            partyName: 'عميل اختبار',
            checkInstallments: [
                {
                    id: 'inst-c1',
                    date: '2026-11-24',
                    amount: 50,
                    method: 'نقدي',
                    accountId: 'acc1',
                    journalEntryId: 'JE-C3',
                },
            ],
        },
        {
            id: 'vch-sup-linked',
            voucherNumber: 'SUP-PAY-3001',
            date: '2026-11-23',
            type: 'دفعة مورد',
            amount: 100,
            paymentMethod: 'نقدي',
            supplierId: 'sup-1',
            linkedInvoiceId: 'P-CHK',
            partyName: 'مورد اختبار',
            journalEntryId: 'JE-S1',
        },
        {
            id: 'vch-sup-advance',
            voucherNumber: 'SUP-PAY-3002',
            date: '2026-11-24',
            type: 'دفعة مورد',
            amount: 50,
            paymentMethod: 'نقدي',
            supplierId: 'sup-1',
            partyName: 'مورد اختبار',
            journalEntryId: 'JE-S2',
        },
        {
            id: 'vch-sup-check',
            voucherNumber: 'CHQ-OUT-3001',
            date: '2026-11-25',
            type: 'صرف شيك',
            amount: 100,
            settledAmount: 30,
            checkStatus: 'مسدد جزئياً',
            checkNumber: '7002',
            paymentMethod: 'شيك',
            supplierId: 'sup-1',
            linkedInvoiceId: 'P-CHK',
            partyName: 'مورد اختبار',
            checkInstallments: [
                {
                    id: 'inst-s1',
                    date: '2026-11-25',
                    amount: 30,
                    method: 'نقدي',
                    accountId: 'acc1',
                    journalEntryId: 'JE-S3',
                },
            ],
        },
    ];

    const journalEntries = [
        {
            id: 'JE-C1',
            date: '2026-11-22',
            reference: 'CUS-PAY-3001',
            description: 'تحصيل دفعة عميل',
            source: 'voucher',
            lines: [
                { accountId: 'acc1', debit: 300, credit: 0, description: 'تحصيل' },
                { accountId: 'acc5', debit: 0, credit: 300, description: 'عميل' },
            ],
        },
        {
            id: 'JE-C2',
            date: '2026-11-23',
            reference: 'CUS-PAY-3002',
            description: 'دفعة على الحساب',
            source: 'voucher',
            lines: [
                { accountId: 'acc1', debit: 100, credit: 0, description: 'تحصيل' },
                { accountId: 'acc5', debit: 0, credit: 100, description: 'عميل' },
            ],
        },
        {
            id: 'JE-C3',
            date: '2026-11-24',
            reference: 'CHQ-IN-3001/1',
            description: 'تحصيل قسط شيك',
            source: 'voucher',
            lines: [
                { accountId: 'acc1', debit: 50, credit: 0, description: 'شيك' },
                { accountId: 'acc5', debit: 0, credit: 50, description: 'عميل' },
            ],
        },
        {
            id: 'JE-S1',
            date: '2026-11-23',
            reference: 'SUP-PAY-3001',
            description: 'سداد دفعة مورد',
            source: 'voucher',
            lines: [
                { accountId: 'acc4', debit: 100, credit: 0, description: 'مورد' },
                { accountId: 'acc1', debit: 0, credit: 100, description: 'سداد' },
            ],
        },
        {
            id: 'JE-S2',
            date: '2026-11-24',
            reference: 'SUP-PAY-3002',
            description: 'دفعة على الحساب',
            source: 'voucher',
            lines: [
                { accountId: 'acc4', debit: 50, credit: 0, description: 'مورد' },
                { accountId: 'acc1', debit: 0, credit: 50, description: 'سداد' },
            ],
        },
        {
            id: 'JE-S3',
            date: '2026-11-25',
            reference: 'CHQ-OUT-3001/1',
            description: 'سداد قسط شيك',
            source: 'voucher',
            lines: [
                { accountId: 'acc4', debit: 30, credit: 0, description: 'مورد' },
                { accountId: 'acc1', debit: 0, credit: 30, description: 'شيك' },
            ],
        },
    ];

    const report = auditSystemIntegrity({
        items: [
            {
                id: 'item-1',
                name: 'صنف اختبار',
                description: '',
                sku: 'SKU-1',
                category: 'عام',
                stock: { 'wh-1': 10 },
                reorderPoint: 0,
                purchasePrice: 40,
                salePrice: 100,
            },
        ],
        warehouses,
        transactions: [
            {
                id: 'tx-s-chk',
                date: '2026-11-20T12:00:00.000Z',
                type: 'إذن صرف',
                itemId: 'item-1',
                quantity: 1,
                warehouseId: 'wh-1',
                reference: 'S-CHK',
            },
            {
                id: 'tx-p-chk',
                date: '2026-11-21T12:00:00.000Z',
                type: 'إذن إضافة',
                itemId: 'item-1',
                quantity: 1,
                warehouseId: 'wh-1',
                reference: 'P-CHK',
            },
        ],
        suppliers,
        customers,
        purchaseInvoices: [purchaseInvoice],
        salesInvoices: [salesInvoice],
        accounts,
        journalEntries,
        vouchers,
        settings,
    });

    assert.equal(report.issues.length, 0, report.issues.map(issue => issue.id).join(', '));
    assert.equal(report.reconciliation.customerSubLedgerTotal, 450);
    assert.equal(report.reconciliation.customerGlBalance, 450);
    assert.equal(report.reconciliation.supplierSubLedgerTotal, 420);
    assert.equal(report.reconciliation.supplierGlBalance, 420);
    assert.equal(report.reconciliation.trialBalanceDiff, 0);
});
