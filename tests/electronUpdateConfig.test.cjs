'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { supportsAutomaticUpdates } = require('../electron/updateConfig.cjs');

test('allows automatic updates only for a configured GitHub or HTTPS generic provider', () => {
    const signer = 'publisherName: CN=ERP Warehouse Accounting\n';
    assert.equal(supportsAutomaticUpdates(`${signer}provider: github\nowner: example\nrepo: erp-app\n`), true);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: generic\nurl: https://updates.example.com/win/\n`), true);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: generic\nurl: http://updates.example.com/win/\n`), false);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: generic\nurl: https://user:secret@updates.example.com/win/\n`), false);
    assert.equal(supportsAutomaticUpdates('provider: github\nowner: example\nrepo: erp-app\n'), false);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: github\nowner: example\n`), false);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: null\n`), false);
    assert.equal(supportsAutomaticUpdates(null), false);
});
