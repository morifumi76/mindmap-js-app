'use strict';
// 編集内容を失わないことのテスト。本物の保存処理を、偽のデータベースにつないで確かめる。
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

const tests = {
    '2つ目のタブを開いても番号が変わらず、別のマップに保存されない': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const tab1 = await openTab(mac);
        await openMap(tab1, 'C');
        await addNode(tab1, '1回目');
        await wait(SYNC_MS); // C が「最近の更新」の先頭に来る
        const before = await ids(tab1);
        const tab2 = await openTab(mac);
        assert(await ids(tab2) === before, '番号が同じまま: ' + before);
        await addNode(tab1, '2回目');
        await wait(SYNC_MS);
        assert(db.text('C').includes('1回目') && db.text('C').includes('2回目'), '編集は元のマップ C に入る');
        assert(!db.text('A').includes('回目') && !db.text('B').includes('回目'), 'ほかのマップは変わらない');
        assert(tab1.errors.concat(tab2.errors).length === 0, '画面のエラーなし');
        await mac.close();
    },

    '見ただけ・切り替えただけでは保存しない': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        for (const name of ['A', 'B', 'C', 'A']) await openMap(page, name);
        await wait(SYNC_MS);
        assert(db.writes.length === 0, '書き込み 0件（実際: ' + db.writes.length + '件）');
        await page.click('#mapList .map-item');
        await mac.close();
    },

    '別の Mac で進んだ編集を、古い画面が上書きしない': async (browser) => {
        const db = seedDb();
        const [mac1, mac2] = [await newMac(browser, db), await newMac(browser, db)];
        const old = await openTab(mac1);
        await openMap(old, 'A');
        const other = await openTab(mac2);
        await openMap(other, 'A');
        await addNode(other, '新しい編集');
        await wait(SYNC_MS);
        await openMap(old, 'B');
        await openMap(old, 'A');
        await openMap(old, 'C');
        await wait(SYNC_MS);
        assert(db.text('A').includes('新しい編集'), '開いて離れただけなら、新しい編集が残る');
        await rename(old, 'A', 'A改');
        await wait(SYNC_MS);
        assert(db.map('A').name === 'A改', '名前の変更は届く');
        assert(db.text('A').includes('新しい編集'), '古い画面で名前を変えても、中身は新しいまま');
        await mac1.close(); await mac2.close();
    },

    '同じ Mac の古いタブから離れても、別のタブの編集が残る': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const [tab1, tab2] = [await openTab(mac), await openTab(mac)];
        await openMap(tab1, 'A');
        await openMap(tab2, 'A');
        await addNode(tab2, 'タブ2の編集');
        await wait(SYNC_MS);
        await openMap(tab1, 'B');
        await wait(SYNC_MS);
        assert(db.text('A').includes('タブ2の編集'), 'クラウドに残る');
        await openMap(tab1, 'A');
        assert(await tab1.locator('.node', { hasText: 'タブ2の編集' }).count() === 1, 'タブ1で開き直すと見える');
        await mac.close();
    },

    '色だけの変更・元に戻す操作も保存される': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        await openMap(page, 'A');
        await page.locator('.node[data-id="n1"]').click();
        await page.click('#pinkFloatBtn');
        await wait(SYNC_MS);
        assert((db.map('A').data._pink || {}).n1 === true, '色が保存される');
        await addNode(page, '取り消す');
        await wait(SYNC_MS);
        assert(db.text('A').includes('取り消す'), '追加が保存される');
        await page.keyboard.press('ControlOrMeta+z');
        await page.keyboard.press('ControlOrMeta+z');
        await wait(SYNC_MS);
        assert(!db.text('A').includes('取り消す'), '元に戻した結果も保存される');
        await mac.close();
    },

    '送り直しに失敗しても、手元の編集が残る': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        db.shouldFail = (q) => q.op !== 'select';
        await openMap(page, 'A');
        await addNode(page, '未送信A');
        await openMap(page, 'B');
        await addNode(page, '未送信B');
        await rename(page, 'C', 'C改');
        await wait(SYNC_MS);
        db.shouldFail = (q) => q.op !== 'select' && (q.values || {}).id === 'um-A'; // A だけ失敗し続ける
        await page.reload();
        await page.waitForSelector('#mapList .map-item', { state: 'attached' });
        await wait(800);
        assert(db.text('B').includes('未送信B'), 'A が失敗しても B は送られる');
        assert(db.map('C').name === 'C改', '名前の変更も送られる');
        await openMap(page, 'A');
        assert(await page.locator('.node', { hasText: '未送信A' }).count() === 1, '送れなかった A の編集が画面に残る');
        assert(await pendingCount(page) === 1, '未送信の印が A だけ残る');
        db.shouldFail = () => false;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await wait(600);
        assert(db.text('A').includes('未送信A'), '通信が戻ると自動で送られる');
        assert(await pendingCount(page) === 0, '未送信の印が消える');
        await mac.close();
    },

    '送信中に入った編集の印が消えない': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        await openMap(page, 'A');
        db.beforeReply = (q) => (q.op === 'upsert' ? wait(1500) : null);
        await addNode(page, '1つ目');
        await wait(900); // 1つ目を送信中
        await addNode(page, '2つ目');
        db.shouldFail = (q) => q.op !== 'select';
        await wait(3000);
        assert(await pendingCount(page) === 1, '2つ目が未送信なら印が残る');
        db.shouldFail = () => false; db.beforeReply = null;
        await page.reload();
        await wait(1200);
        assert(db.text('A').includes('1つ目') && db.text('A').includes('2つ目'), '次に開いたとき両方そろう');
        await mac.close();
    },

    'フォルダの名前変更・作成で階層が保たれる': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        const folder = (name) => db.tables.folders.find(f => f.name === name);
        if (!await page.locator('.map-item-name', { hasText: '子' }).isVisible().catch(() => false)) {
            await page.click('#mapList .map-item[data-map-id="' + await idOf(page, '親') + '"]');
            await wait(300);
        }
        await rename(page, '子', '子改');
        await wait(300);
        assert(folder('子改') && folder('子改').parent_folder_id === 'uf-1', 'サブフォルダが親の中に残る');
        db.shouldFail = (q) => q.table === 'folders' && q.op !== 'select';
        await page.hover('#mapList .map-item[data-map-id="' + await idOf(page, '親') + '"]');
        await rename(page, '子改', '子改2');
        await wait(300);
        db.shouldFail = () => false;
        await page.reload();
        await page.waitForSelector('#mapList .map-item', { state: 'attached' });
        await wait(500);
        assert(folder('子改2') && folder('子改2').parent_folder_id === 'uf-1', '失敗した名前変更も、次に開くと送られる');
        assert(db.tables.folders.length === 2, 'フォルダが重複しない');
        await mac.close();
    },

    '別の Mac での追加・削除・移動が反映され、開いていたマップも正しい': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        await openMap(page, 'B');
        const before = await idOf(page, 'B');
        db.tables.maps = db.tables.maps.filter(m => m.id !== 'um-C');
        db.map('A').folder_id = 'uf-2';
        db.tables.maps.push(Object.assign({}, db.map('A'), { id: 'um-D', name: 'D', data: tree('D'), folder_id: null }));
        await page.reload();
        await page.waitForSelector('#mapList .map-item', { state: 'attached' });
        await wait(500);
        const metas = await page.evaluate(() => JSON.parse(localStorage.getItem('mindmap-meta')));
        const find = (name) => metas.find(m => m.name === name);
        assert(!find('C') && !!find('D'), '削除と追加が反映される');
        assert(find('A').folderId === find('子').id, '移動が反映される');
        assert(await page.evaluate(() => window.getCurrentMapId()) === before, '開いていたマップのまま');
        const leftovers = await page.evaluate(() => {
            const live = JSON.parse(localStorage.getItem('mindmap-meta')).map(m => String(m.id));
            return Object.keys(localStorage).filter(k => /^mindmap-(data|supabase-map|supabase-folder)-\d+$/.test(k)
                && !live.includes(k.split('-').pop()));
        });
        assert(leftovers.length === 0, '消えたマップの控えが残らない');
        await mac.close();
    },

    '新しいマップ・別アカウント': async (browser) => {
        const db = seedDb();
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        await page.evaluate(() => document.getElementById('newMapBtn') && document.getElementById('newMapBtn').click());
        await wait(SYNC_MS);
        const created = db.tables.maps.filter(m => !/^um-/.test(m.id));
        assert(created.length === 1, '新しいマップがクラウドに1件だけできる（実際: ' + created.length + '件）');
        await page.evaluate(() => localStorage.setItem('fake-user', 'u2'));
        db.tables.maps.push({ id: 'ux', user_id: 'u2', name: 'U2のマップ', data: tree('U2'), folder_id: null, updated_at: 'x' });
        await page.goto(URL_ADAPTER);
        await page.waitForSelector('#mapList .map-item', { state: 'attached' });
        await wait(500);
        assert(/^U2のマップ=\d+$/.test(await ids(page)), '別のアカウントのマップが混ざらない: ' + await ids(page));
        assert(db.map('A').user_id === 'u1' && db.map('A').name === 'A', '前のアカウントのデータは変わらない');
        await mac.close();
    },
};

(async () => {
    const browser = await chromium.launch();
    await Promise.all(Object.keys(tests).map(async (name) => {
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
})();
