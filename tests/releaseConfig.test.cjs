'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { supportsAutomaticUpdates } = require('../electron/updateConfig.cjs');

const root = path.join(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('package publish config and app-update feed point at the same public GitHub repository', () => {
    const pkg = JSON.parse(read('package.json'));
    const feed = read('app-update.yml');

    assert.equal(pkg.repository.url, 'https://github.com/Khaled-1010/khaled11370.git');
    assert.deepEqual(pkg.build.publish, {
        provider: 'github',
        owner: 'Khaled-1010',
        repo: 'khaled11370',
        releaseType: 'draft',
    });
    assert.match(feed, /^provider:\s*github$/m);
    assert.match(feed, /^owner:\s*Khaled-1010$/m);
    assert.match(feed, /^repo:\s*khaled11370$/m);
    assert.equal(supportsAutomaticUpdates(feed, { allowUnsignedUpdates: true }), true);
});

test('unsigned release builds explicitly disable publisher signature verification', () => {
    const pkg = JSON.parse(read('package.json'));
    const feed = read('app-update.yml');

    assert.equal(pkg.build.win.verifyUpdateCodeSignature, false);
    assert.doesNotMatch(feed, /^publisherName:/m);
    assert.equal(supportsAutomaticUpdates(feed), false);
});

test('the release workflow builds once, uploads every asset to one draft, then publishes it', () => {
    const pkg = JSON.parse(read('package.json'));
    const workflow = read('.github/workflows/release.yml');

    assert.equal(pkg.scripts['release:win'], 'npm run build && electron-builder --win nsis --publish always');
    assert.equal(pkg.scripts['pack:win:nsis'], 'npm run build && electron-builder --win nsis --publish never');
    assert.equal(pkg.scripts['dist:win:nsis'], 'npm run build && electron-builder --win nsis');
    assert.match(workflow, /tags:\s*\n\s*-\s*'v\*'/);
    assert.match(workflow, /RELEASE_TAG: \$\{\{ github\.ref_name \}\}/);
    assert.match(workflow, /npm test/);
    assert.match(workflow, /npm run lint/);
    assert.match(workflow, /npm run pack:win:nsis/);
    assert.doesNotMatch(workflow, /npm run release:win/);
    assert.match(workflow, /gh release create \$env:RELEASE_TAG --draft --verify-tag/);
    assert.match(workflow, /ERP-Warehouse-Setup-\$version\.exe\.blockmap/);
    assert.match(workflow, /gh release upload \$env:RELEASE_TAG @assets --clobber/);
    assert.match(workflow, /gh release edit \$env:RELEASE_TAG --draft=false --latest/);
    assert.match(workflow, /contents: write/);
});
