// マップのアーカイブ（1件・複数選択・フォルダごと・ドラッグ・復元・共有中の確認）のテスト
const { chromium } = require('playwright');
const { BASE_URL, CLOUD_URL, CMD } = require('./helpers');

let pass = 0, fail = 0;
function assert(cond, msg) {
    if (cond) { pass++; console.log('  ✅ ' + msg); }
    else { fail++; console.log('  ❌ FAIL: ' + msg); }
}

const WAIT_MS = 400;
const TOAST_ACTION = '#toast .toast-action-btn';

// id 1〜4: トップレベル / 10: フォルダA（11, 12） / 20: 空フォルダ / 30: フォルダB（中に 31: 子フォルダ（32））
function seed(page) {
    return page.evaluate(() => {
        const mk = (id, name, extra) => Object.assign({ id, name, type: 'page', folderId: null, order: id,
            createdAt: '', updatedAt: '2026-01-' + String(id).padStart(2, '0') }, extra);
        const dir = (id, name, parent) => ({ id, name, type: 'folder', order: id, parentFolderId: parent || null });
        const metas = [mk(1, 'マップ1'), mk(2, 'マップ2', { starred: true, starOrder: 1 }), mk(3, 'マップ3'), mk(4, 'マップ4'),
            dir(10, 'フォルダA'), mk(11, '案件1', { folderId: 10 }), mk(12, '案件2', { folderId: 10 }),
            dir(20, '空フォルダ'), dir(30, 'フォルダB'), dir(31, '子フォルダ', 30), mk(15, '孫', { folderId: 31 })];
        localStorage.setItem('mindmap-meta', JSON.stringify(metas));
        metas.filter(m => m.type === 'page').forEach(m => localStorage.setItem('mindmap-data-' + m.id,
            JSON.stringify({ root: { id: 'root', text: m.name, children: [] } })));
        localStorage.setItem('mindmap-id-counter', '40');
        localStorage.setItem('mindmap-last-active-id', '1');
        localStorage.setItem('mindmap-migrated-v4', '1');
        localStorage.removeItem('mindmap-archive-open');
        localStorage.setItem('mindmap-pending-sync', '{}');
    });
}

function helpers(page) {
    const item = id => '#mapList .map-item[data-map-id="' + id + '"]:not([data-in-fav])';
    const h = {
        item,
        wait: () => page.waitForTimeout(WAIT_MS),
        reload: async () => {
            await page.goto(page.url().split('?')[0]);
            await page.waitForSelector('.node', { state: 'attached' });
            await page.waitForTimeout(700);
        },
        archived: () => page.evaluate(() => JSON.parse(localStorage.getItem('mindmap-meta'))
            .filter(m => m.archived).map(m => m.id).sort((a, b) => a - b).join(',')),
        shown: id => page.$(item(id)).then(el => !!el),
        header: () => page.$eval('#archiveHeader', el => el.textContent.trim()),
        openMenu: async (id) => { await page.hover(item(id)); await page.click(item(id) + ' .map-item-menu-btn'); },
        pick: async (action) => { await page.click('.ctx-menu.show [data-action="' + action + '"]'); await h.wait(); },
        label: action => page.$eval('.ctx-menu.show [data-action="' + action + '"]', el => el.textContent),
        toast: () => page.$eval('#toast', el => el.textContent),
        current: () => page.evaluate(() => window.getCurrentMapId()),
    };
    return h;
}

async function testLocal(browser) {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(BASE_URL);
    await page.waitForTimeout(800);
    await seed(page);
    const h = helpers(page);
    await h.reload();

    console.log('\n=== Test 1: 1件アーカイブして元に戻す ===');
    assert((await h.header()).includes('アーカイブ（0）'), '一番下にアーカイブ欄がある');
    await h.openMenu(2);
    assert(await h.label('archive') === '🗄 アーカイブ', 'メニューに「アーカイブ」がある');
    await h.pick('archive');
    assert(await h.archived() === '2' && !await h.shown(2), '一覧から隠れる');
    assert(!await page.$('[data-map-id="2"][data-in-fav]'), 'お気に入りからも隠れる');
    assert((await h.header()).includes('（1）'), '件数が増える');
    assert(/「.+」をアーカイブしました/.test(await h.toast()), '通知にマップ名が出る: ' + await h.toast());
    await page.click(TOAST_ACTION);
    await h.wait();
    assert(await h.archived() === '' && !!await page.$('[data-map-id="2"][data-in-fav]'), '通知の「元に戻す」で星ごと戻る');

    console.log('\n=== Test 2: 複数選択でまとめて ===');
    await page.click(h.item(2));
    await page.click(h.item(4), { modifiers: ['Shift'] });
    await h.openMenu(3);
    assert(await h.label('archive') === '🗄 3件をアーカイブ', '件数が表示される');
    await h.pick('archive');
    assert(await h.archived() === '2,3,4', '選んだ3件が入る');
    assert(![2, 3, 4].includes(await h.current()), '開いていたマップを入れると別のマップに切り替わる');
    await h.reload();
    assert(await h.archived() === '2,3,4' && !await h.shown(3), '再読み込みしても維持される');

    console.log('\n=== Test 3: アーカイブ欄からまとめて戻す ===');
    await page.click('#archiveHeader');
    assert(await h.shown(2) && await h.shown(4), '見出しを押すと中身が見える');
    await page.click(h.item(2), { modifiers: [CMD] });
    await page.click(h.item(4), { modifiers: [CMD] });
    await h.openMenu(4);
    assert(await h.label('archive') === '📤 2件を元に戻す', '複数の「元に戻す」が出る');
    await h.pick('archive');
    assert(await h.archived() === '3', '選んだ2件だけ戻る');
    await page.click(h.item(3));
    await h.wait();
    assert(await h.current() === 3, 'アーカイブしたまま開ける');

    console.log('\n=== Test 4: フォルダごと ===');
    await h.openMenu(10);
    assert(await h.label('folder-archive') === '🗄 中身をすべてアーカイブ（2件）', 'フォルダの件数が出る');
    await h.pick('folder-archive');
    assert(await h.shown(10) && await h.shown(20), '中身を全部しまってもフォルダは残る');
    await h.openMenu(15);
    await h.pick('archive');
    assert((await h.archived()).includes('15') && await h.shown(30) && await h.shown(31), '1つしかないマップをしまっても、フォルダと子フォルダは残る');
    await h.openMenu(15);
    await h.pick('archive');
    await h.openMenu(30);
    await h.pick('folder-archive');
    assert((await h.archived()).includes('15') && await h.shown(30), '子フォルダの中のマップも入り、フォルダは残る');
    await h.openMenu(11);
    await h.pick('archive');
    const folderId = await page.$eval(h.item(11), el => el.dataset.folderId);
    assert(await h.shown(10) && folderId === '10', '1件戻すと元のフォルダに入る');

    console.log('\n=== Test 5: フォルダ削除の確認にアーカイブ済みの件数が出る ===');
    let confirmText = '';
    page.once('dialog', d => { confirmText = d.message(); d.dismiss(); });
    await h.openMenu(10);
    await h.pick('folder-delete');
    assert(confirmText.includes('マップ 2個（うちアーカイブ済み 1個）'), '確認文: ' + confirmText.split('\n')[2]);

    console.log('\n=== Test 6: 見出しへドラッグ ===');
    await page.click(h.item(1));
    await page.click(h.item(2), { modifiers: [CMD] });
    await page.dragAndDrop(h.item(2), '#archiveHeader');
    await h.wait();
    const dragged = (await h.archived()).split(',');
    assert(dragged.includes('1') && dragged.includes('2'), '複数選択のままドラッグして入れられる');

    console.log('\n=== Test 7: 最後の1つは残す ===');
    await h.openMenu(11);
    await h.pick('archive');
    await h.openMenu(4);
    await h.pick('archive');
    assert(!(await h.archived()).split(',').includes('4') && (await h.toast()).includes('1つは残して'), '全部はアーカイブできない');
    await page.close();
}

async function testCloud(browser) {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(CLOUD_URL);
    await page.waitForTimeout(800);
    await page.fill('#loginEmail', 'test@example.com');
    await page.fill('#loginPassword', 'test1234');
    await page.click('#loginBtn');
    await page.waitForTimeout(1200);
    await seed(page);
    const h = helpers(page);
    await h.reload();
    const lastCall = () => page.evaluate(() => {
        const c = window._supaMockCalls.filter(x => x.fn === 'setMapsArchived').pop();
        return c ? JSON.stringify(c.args) : '';
    });
    const isPublic = () => page.evaluate(() => !!JSON.parse(localStorage.getItem('mindmap-meta')).find(m => m.id === 1).isPublic);

    console.log('\n=== Test 8: クラウドへの保存 ===');
    await page.click(h.item(3));
    await page.click(h.item(4), { modifiers: ['Shift'] });
    await h.openMenu(4);
    await h.pick('archive');
    assert(await lastCall() === '[[3,4],true]', '複数件を1回の通信でまとめて保存する: ' + await lastCall());

    console.log('\n=== Test 9: 通信失敗時は元に戻る ===');
    await page.evaluate(() => {
        window._orig = window._supa.setMapsArchived;
        window._supa.setMapsArchived = () => Promise.reject(new Error('テスト用の失敗'));
    });
    await h.openMenu(2);
    await h.pick('archive');
    assert(await h.shown(2) && await h.archived() === '3,4', '一覧に残る');
    assert((await h.toast()).includes('アーカイブできませんでした'), '失敗が通知される');
    await page.evaluate(() => {
        window._supa.setMapsArchived = () => Promise.reject({ code: '42703' });
    });
    await h.openMenu(2);
    await h.pick('archive');
    assert((await h.toast()).includes('データベースの準備がまだ'), '列が無いときは準備不足と案内する');
    await page.evaluate(() => { window._supa.setMapsArchived = window._orig; });

    console.log('\n=== Test 10: 共有中のマップは確認する ===');
    await page.click(h.item(1));
    await h.wait();
    await page.click('#shareMenuBtn');
    await page.click('.share-menu-item[data-mode="share"]');
    await page.waitForTimeout(800);
    await h.openMenu(1);
    await h.pick('archive');
    assert(await page.isVisible('#archiveShareConfirmOverlay'), '確認が出る');
    await page.click('#archiveShareCancelBtn');
    await h.wait();
    assert(await h.shown(1) && await isPublic(), '「やめる」で何も変わらない');
    await h.openMenu(1);
    await h.pick('archive');
    await page.click('#archiveShareKeepBtn');
    await h.wait();
    assert(!await h.shown(1) && await isPublic(), '共有したままアーカイブできる');
    await page.click(TOAST_ACTION);
    await h.wait();
    await h.openMenu(1);
    await h.pick('archive');
    await page.click('#archiveShareOffBtn');
    await page.waitForTimeout(800);
    assert(!await h.shown(1) && !await isPublic(), '共有をオフにしてアーカイブできる');
    await page.click(TOAST_ACTION);
    await h.wait();
    assert(await h.shown(1) && (await h.toast()).includes('共有はオフのまま'), '元に戻したとき、共有がオフのままだと知らせる');
    await page.close();
}

(async () => {
    const browser = await chromium.launch();
    await testLocal(browser);
    await testCloud(browser);
    await browser.close();
    console.log('\nPassed: ' + pass + '/' + (pass + fail));
    if (fail > 0) process.exit(1);
})();
