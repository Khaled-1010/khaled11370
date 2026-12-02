import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCustomerStatement } from '../utils/partyStatement.ts';
import {
    auditSystemIntegrity,
    computeAutoInvoiceJournalEntries,
    computeCustomerBalances,
} from '../utils/erpIntegrity.ts';

const round2 = n => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

const items = [
    {
        id: 'item-1',
        name: 'صنف اختبار',
        description: '',
        sku: 'SKU-1',
        category: 'عام',
        stock: { 'wh-1': 10 },
        reorderPoint: 0,
        purchasePrice: 10,
        salePrice: 20,
    },
];

const customer = { id: 'cus-1', name: 'عميل اختبار', contact: '' };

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
];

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

const customerGlBalance = (journalEntries, autoEntries) => {
    let debit = 0;
    let credit = 0;
    for (const entry of [...journalEntries, ...autoEntries]) {
        for (const line of entry.lines) {
            if (line.accountId !== 'acc5') continue;
            debit += Number(line.debit) || 0;
            credit += Number(line.credit) || 0;
        }
    }
    return round2(debit - credit);
};

test('an overpaid linked check is kept as a credit balance across statement, sub-ledger, and GL', () => {
    const salesInvoices = [
        {
            id: 'S-1',
            date: '2026-03-01',
            customerId: 'cus-1',
            warehouseId: 'wh-1',
            items: [{ itemId: 'item-1', quantity: 1, unitPrice: 1000, discountPercent: 0 }],
            subtotal: 1000,
            discount: 0,
            taxRate: 0,
            taxAmount: 0,
            expensesTotal: 0,
            total: 1000,
            paidAmount: 1000,
            status: 'مدفوعة',
            paymentMethod: 'نقدي',
        },
    ];

    const checkVoucher = {
        id: 'vch-check-1',
        voucherNumber: 'CHQ-IN-2001',
        date: '2026-03-02',
        type: 'قبض شيك',
        amount: 1500,
        paidAmount: undefined,
        settledAmount: 1500,
        checkStatus: 'محصّل بالكامل',
        paymentMethod: 'شيك',
        partyType: 'عميل',
        customerId: 'cus-1',
        linkedInvoiceId: 'S-1',
        checkNumber: '9001',
    };

    const checkJournalEntry = {
        id: 'JE-9001',
        date: '2026-03-02',
        reference: 'CHQ-IN-2001',
        description: 'تحصيل شيك وارد',
        source: 'voucher',
        lines: [
            { accountId: 'acc1', debit: 1500, credit: 0, description: 'تحصيل شيك' },
            { accountId: 'acc5', debit: 0, credit: 1500, description: 'العميل' },
        ],
    };

    const vouchers = [checkVoucher];
    const journalEntries = [checkJournalEntry];

    const statement = buildCustomerStatement({
        partyId: customer.id,
        salesInvoices,
        items,
        vouchers,
    });
    const summary = computeCustomerBalances([customer], salesInvoices, vouchers).get(customer.id);
    const autoEntries = computeAutoInvoiceJournalEntries({
        salesInvoices,
        purchaseInvoices: [],
        vouchers,
        accounts,
        customers: [customer],
        suppliers: [],
    });

    assert.equal(summary.netBalance, -500);
    assert.equal(statement.closingBalance, -500);
    assert.equal(customerGlBalance(journalEntries, autoEntries), -500);
});

test('audit flags a customer ledger that diverges from the party statements', () => {
    const salesInvoices = [
        {
            id: 'S-2',
            date: '2026-03-05',
            customerId: 'cus-1',
            warehouseId: 'wh-1',
            items: [{ itemId: 'item-1', quantity: 1, unitPrice: 1000, discountPercent: 0 }],
            subtotal: 1000,
            discount: 0,
            taxRate: 0,
            taxAmount: 0,
            expensesTotal: 0,
            total: 1000,
            paidAmount: 0,
            status: 'آجلة',
            paymentMethod: 'نقدي',
        },
    ];

    const manualEntry = {
        id: 'JE-9002',
        date: '2026-03-06',
        reference: 'ADJ-1',
        description: 'قيد يدوي على حساب العملاء دون حركة طرف',
        source: 'manual',
        lines: [
            { accountId: 'acc8', debit: 50, credit: 0, description: 'مصروف' },
            { accountId: 'acc5', debit: 0, credit: 50, description: 'تسوية عملاء' },
        ],
    };

    const report = auditSystemIntegrity({
        items,
        warehouses: [{ id: 'wh-1', name: 'المستودع الرئيسي' }],
        transactions: [],
        suppliers: [],
        customers: [customer],
        purchaseInvoices: [],
        salesInvoices,
        accounts,
        journalEntries: [manualEntry],
        vouchers: [],
        settings,
    });

    const issue = report.issues.find(i => i.id === 'acc_customer_subledger');
    assert.ok(issue, 'يجب أن يكشف التدقيق فرق مطابقة كشف العميل مع الأستاذ');
    assert.equal(issue.severity, 'error');
    assert.equal(report.reconciliation.customerSubLedgerTotal, 1000);
    assert.equal(report.reconciliation.customerGlBalance, 950);
});
