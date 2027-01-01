'use strict';
// 本物の保存処理を偽のデータベースにつないで動かすテスト（data-safety / conflict）の共通部品。
// 「2つのタブ」は同じ context の2ページ、「2台の Mac」は別々の context で再現する
const { chromium } = require('playwright');
const { PORT } = require('./helpers');
const { createDb, attachDb } = require('./mocks/fake-db');

const URL_ADAPTER = 'http://localhost:' + PORT + '/test-adapter.html';
const SYNC_MS = 1300; // 自動保存（800ms）＋余裕
let pass = 0, fail = 0;
function assert(cond, msg) {
    if (cond) { pass++; console.log('  ✅ ' + msg); }
    else { fail++; console.log('  ❌ FAIL: ' + msg); }
}

const tree = (text) => ({ root: { id: 'root', text, children: [{ id: 'n1', text: text + 'の子', children: [] }] } });
const wait = (ms) => new Promise(r => setTimeout(r, ms));

function seedDb() {
    const db = createDb();
    const t = (n) => '2025-01-0' + n + 'T00:00:00Z';
    db.tables.folders.push(
        { id: 'uf-1', user_id: 'u1', name: '親', sort_order: 0, parent_folder_id: null, created_at: t(1) },
        { id: 'uf-2', user_id: 'u1', name: '子', sort_order: 0, parent_folder_id: 'uf-1', created_at: t(1) });
    ['A', 'B', 'C'].forEach((name, i) => db.tables.maps.push({ id: 'um-' + name, user_id: 'u1', name, data: tree(name),
        folder_id: null, is_public: false, share_id: null, allow_collab: false, archived: false,
        created_at: t(1), updated_at: t(5 - i) }));
    db.map = (name) => db.tables.maps.find(m => m.id === 'um-' + name);
    db.text = (name) => JSON.stringify(db.map(name).data);
    db.contentWrites = () => db.writes.filter(w => w.table === 'maps' && w.values && 'data' in w.values);
    return db;
}


// 偽データベースへの問い合わせが、指定のマップの保存か
const isSaveOf = (q, id) => q.table === 'maps' && q.op !== 'select' && q.op !== 'delete'
    && ((q.values || {}).id === id || q.filters.some(([k, vs]) => k === 'id' && vs.includes(id)));

async function newMac(browser, db, userId) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await attachDb(context, db);
    await context.addInitScript((id) => {
        if (!sessionStorage.getItem('seeded') && !localStorage.getItem('fake-user')) localStorage.setItem('fake-user', id);
        sessionStorage.setItem('seeded', '1');
    }, userId || 'u1');
    context.on('page', p => p.on('dialog', d => d.accept()));
    return context;
}

async function openTab(context, query) {
    const page = await context.newPage();
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    await page.goto(URL_ADAPTER + (query || ''));
    await page.waitForSelector('#mapList .map-item', { state: 'attached' });
    await wait(300);
    await page.keyboard.press('Escape');
    return page;
}

const idOf = (page, name) => page.evaluate(n =>
    (JSON.parse(localStorage.getItem('mindmap-meta')).find(m => m.name === n) || {}).id, name);
const ids = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mindmap-meta'))
    .map(m => m.name + '=' + m.id).sort().join(','));
const pendingCount = (page) => page.evaluate(() => ['sync', 'meta', 'folder'].reduce((n, k) =>
    n + Object.keys(JSON.parse(localStorage.getItem('mindmap-pending-' + k) || '{}')).length, 0));
async function openMap(page, name) {
    const id = await idOf(page, name);
    await page.click('#mapList .map-item[data-map-id="' + id + '"]:not([data-in-fav])');
    await wait(250);
}
async function addNode(page, text) {
    await page.locator('.node[data-id="root"]').click();
    await page.keyboard.press('Tab');
    await wait(150);
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
    await wait(100);
}
async function rename(page, name, newName) {
    const id = await idOf(page, name);
    await page.dblclick('#mapList .map-item[data-map-id="' + id + '"]:not([data-in-fav]) .map-item-name');
    await page.fill('.map-item-rename-input', newName);
    await page.keyboard.press('Enter');
    await wait(400);
}

async function runTests(tests) {
    const browser = await chromium.launch();
    await Promise.all(Object.keys(tests).filter(name => !process.env.ONLY || name.includes(process.env.ONLY)).map(async (name) => {
        try {
            await tests[name](browser);
        } catch (e) {
            assert(false, name + ' … 途中で停止: ' + e.message.split('\n')[0]);
        }
        console.log('=== 完了: ' + name);
    }));
    await browser.close();
    console.log('\n結果: ' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail > 0 ? 1 : 0);
}

module.exports = {
    SYNC_MS, URL_ADAPTER, addNode, assert, idOf, ids, isSaveOf, newMac, openMap, openTab,
    pendingCount, rename, runTests, seedDb, tree, wait
};
