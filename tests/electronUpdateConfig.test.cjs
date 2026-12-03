'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { supportsAutomaticUpdates } = require('../electron/updateConfig.cjs');

const signer = 'publisherName: CN=ERP Warehouse Accounting\n';
const github = 'provider: github\nowner: example\nrepo: erp-app\n';
const generic = 'provider: generic\nurl: https://updates.example.com/win/\n';

test('allows automatic updates only for a configured GitHub or HTTPS generic provider', () => {
    assert.equal(supportsAutomaticUpdates(`${signer}${github}`), true);
    assert.equal(supportsAutomaticUpdates(`${signer}${generic}`), true);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: generic\nurl: http://updates.example.com/win/\n`), false);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: generic\nurl: https://user:secret@updates.example.com/win/\n`), false);
    assert.equal(supportsAutomaticUpdates('provider: github\nowner: example\nrepo: erp-app\n'), false);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: github\nowner: example\n`), false);
    assert.equal(supportsAutomaticUpdates(`${signer}provider: null\n`), false);
    assert.equal(supportsAutomaticUpdates(null), false);
});

test('allows explicitly opted-in unsigned builds without a publisher name', () => {
    assert.equal(supportsAutomaticUpdates(github, { allowUnsignedUpdates: true }), true);
    assert.equal(supportsAutomaticUpdates(generic, { allowUnsignedUpdates: true }), true);
    assert.equal(supportsAutomaticUpdates('provider: generic\nurl: http://updates.example.com/win/\n', { allowUnsignedUpdates: true }), false);
    assert.equal(supportsAutomaticUpdates('provider: generic\nurl: https://user:secret@updates.example.com/win/\n', { allowUnsignedUpdates: true }), false);
    assert.equal(supportsAutomaticUpdates('provider: github\nowner: example\n', { allowUnsignedUpdates: true }), false);
});

test('requires an explicit opt-in before accepting unsigned updates', () => {
    assert.equal(supportsAutomaticUpdates(github), false);
    assert.equal(supportsAutomaticUpdates(github, {}), false);
    assert.equal(supportsAutomaticUpdates(github, { allowUnsignedUpdates: false }), false);
    assert.equal(supportsAutomaticUpdates(github, { allowUnsignedUpdates: 'true' }), false);
});
