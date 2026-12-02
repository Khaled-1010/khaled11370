'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

test('XLSX export keeps formulas as text and preserves numbers, formats, and RTL metadata', async () => {
    const { createXlsxArrayBuffer } = await import('../utils/excelExport.ts');
    const output = createXlsxArrayBuffer([{
        name: 'Inventory',
        title: 'Inventory report',
        subtitle: 'Current stock',
        headers: ['Description', 'Quantity', 'Amount'],
        rows: [[
            '=HYPERLINK("https://example.com")',
            7,
            { v: 12.5, z: '#,##0.00' },
        ]],
    }]);

    const workbook = XLSX.read(Buffer.from(output), { type: 'buffer', cellNF: true });
    const sheet = workbook.Sheets.Inventory;

    assert.equal(sheet.A1.v, 'Inventory report');
    assert.equal(sheet.A2.v, 'Current stock');
    assert.equal(sheet.A4.v, 'Description');
    assert.equal(sheet.A5.v, '\'=HYPERLINK("https://example.com")');
    assert.equal(sheet.A5.t, 's');
    assert.equal(sheet.A5.f, undefined);
    assert.equal(sheet.B5.v, 7);
    assert.equal(sheet.C5.v, 12.5);
    assert.equal(sheet.C5.z, '#,##0.00');
    assert.equal(workbook.Workbook.Views[0].RTL, true);
});
