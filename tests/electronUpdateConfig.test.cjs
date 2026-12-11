'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { supportsAutomaticUpdates } = require('../electron/updateConfig.cjs');

const github = 'provider: github\nowner: example\nrepo: erp-app\n';
const generic = 'provider: generic\nurl: https://updates.example.com/win/\n';

test('free HTTPS update providers are accepted', () => {
    assert.equal(supportsAutomaticUpdates(github), true);
    assert.equal(supportsAutomaticUpdates(generic), true);
    assert.equal(supportsAutomaticUpdates('provider: github\nowner: example\n'), false);
    assert.equal(supportsAutomaticUpdates('provider: generic\nurl: http://updates.example.com/win/\n'), false);
    assert.equal(supportsAutomaticUpdates('provider: generic\nurl: https://user:secret@updates.example.com/win/\n'), false);
    assert.equal(supportsAutomaticUpdates('provider: null\n'), false);
    assert.equal(supportsAutomaticUpdates(null), false);
});

test('unsigned update option is ignored in free update mode', () => {
    assert.equal(supportsAutomaticUpdates(github, { allowUnsignedUpdates: true }), true);
    assert.equal(supportsAutomaticUpdates(github, { allowUnsignedUpdates: false }), true);
});
