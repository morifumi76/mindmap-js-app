'use strict';
// 両方の画面で編集していたら「どちらも残す」ことと、最新の取り込みのテスト
const {
    SYNC_MS, addNode, assert, idOf, isSaveOf, newMac, openMap, openTab,
    pendingCount, rename, runTests, seedDb, wait
} = require('./adapter-helpers');

const REFRESH_MS = 2600; // 取り込みの最短間隔（2秒）＋余裕

// ほかの Mac での編集を、データベースを直接書きかえて再現する
function editElsewhere(db, name, change) {
    const row = db.map(name);
    const data = JSON.parse(JSON.stringify(row.data));
    change(data);
    db.run({ table: 'maps', op: 'update', values: { data }, filters: [['id', [row.id]]], userId: row.user_id });
}
const addElsewhere = (db, name, text) => editElsewhere(db, name, d =>
    d.root.children.push({ id: 'x-' + text, text, children: [] }));
const copies = (db) => db.tables.maps.filter(m => m.name.includes('_手元の編集_'));
const sees = async (page, text) => await page.locator('.node', { hasText: text }).count() === 1;
const notices = (page) => page.locator('.conflict-notice').count();
async function comeBack(page) { // 画面に戻ってきた
    await wait(REFRESH_MS);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await wait(700);
}
async function typeIn(page, nodeId, text) { // 確定しないまま入力する
    await page.locator('.node[data-id="' + nodeId + '"]').dblclick();
    await wait(100);
    await page.keyboard.press('End');
    await page.keyboard.type(text);
}
async function menu(page, id, action) { // 「⋯」メニューから操作する
    const item = `#mapList .map-item[data-map-id="${id}"]:not([data-in-fav])`;
    await page.hover(item);
    await page.click(item + ' .map-item-menu-btn');
    await page.click(`#ctxMenu [data-action="${action}"]`);
}
async function start(browser, name) {
    const db = seedDb();
    const mac = await newMac(browser, db);
    const page = await openTab(mac);
    if (name) await openMap(page, name);
    await wait(REFRESH_MS);
    return { db, mac, page };
}

const tests = {
    '2台で同時に編集したら、どちらも残る': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        db.map('A').folder_id = 'uf-1';
        const mac2 = await newMac(browser, db);
        const other = await openTab(mac2);
        await openMap(other, 'A');
        await addNode(other, '相手の編集');
        await wait(SYNC_MS);
        await addNode(page, '自分の編集');
        await wait(SYNC_MS + 300);
        assert(db.text('A').includes('相手の編集') && !db.text('A').includes('自分の編集'), '元のマップは相手の編集のまま');
        assert(copies(db).length === 1, '別のマップが1つできる（実際: ' + copies(db).length + '）');
        const copy = copies(db)[0] || {};
        assert(/^A_手元の編集_\d{8}_\d{4}$/.test(copy.name), '名前: ' + copy.name);
        assert(JSON.stringify(copy.data).includes('自分の編集'), '別のマップに自分の編集が入る');
        assert(copy.is_public === false, '別のマップは共有されない');
        assert(await notices(page) === 1 && (await page.locator('.conflict-notice').innerText()).includes(copy.name), 'お知らせが出る');
        assert(await sees(page, '自分の編集'), '画面には自分の編集が出たまま');
        await addNode(page, '続きの編集');
        await wait(SYNC_MS);
        assert(JSON.stringify(copies(db)[0].data).includes('続きの編集') && copies(db).length === 1, '続きは別のマップに入り、さらに分かれない');
        assert(!db.text('A').includes('続きの編集'), '元のマップには入らない');
        if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
        await page.click('.conflict-notice-open');
        await wait(400);
        assert(await sees(page, '相手の編集') && await notices(page) === 0, '「元のマップを開く」で相手の編集が見える');
        assert(await pendingCount(page) === 0 && !page.errors.length, '未送信なし・エラーなし ' + page.errors.join());
        await mac.close(); await mac2.close();
    },

    '画面に戻る・マップを開くと最新になる': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        addElsewhere(db, 'A', '別の場所で追加');
        db.map('B').name = 'B改';
        await comeBack(page);
        assert(await sees(page, '別の場所で追加'), '戻ると中身が最新になる');
        assert(await idOf(page, 'B改') && await page.locator('#mapList', { hasText: 'B改' }).count() === 1, '一覧の名前も最新になる');
        addElsewhere(db, 'C', 'Cの追加');
        await wait(REFRESH_MS);
        await openMap(page, 'C');
        await wait(700);
        assert(await sees(page, 'Cの追加'), '開いたマップが最新になる');
        await page.locator('.node[data-id="root"]').click();
        await page.keyboard.press('ControlOrMeta+z');
        await wait(SYNC_MS);
        assert(db.text('C').includes('Cの追加'), '「元に戻す」で、ほかの画面の編集は消えない');
        assert(db.writes.filter(w => w.op !== 'update' || !w.values.data).length === 0 && db.contentWrites().length === 2, '余計な書き込みをしない');
        assert(copies(db).length === 0 && !page.errors.length, '分かれない・エラーなし');
        await mac.close();
    },

    '色だけの変更も取り込まれる': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        editElsewhere(db, 'A', d => { d._pink = { n1: true }; });
        await comeBack(page);
        const cls = await page.locator('.node[data-id="n1"]').getAttribute('class');
        assert(/pink/.test(cls), '色が画面に出る: ' + cls);
        await mac.close();
    },

    '入力の途中で最新が届いても、入力が消えない': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        await typeIn(page, 'n1', '入力中');
        addElsewhere(db, 'A', '別の枝');
        await comeBack(page);
        assert(await sees(page, '別の枝'), '別の枝は取り込まれる');
        await page.keyboard.type('つづき');
        await page.keyboard.press('Escape');
        await wait(SYNC_MS);
        assert(/入力中つづき/.test(db.text('A')) && db.text('A').includes('別の枝'), '入力と取り込みの両方が保存される');
        assert(copies(db).length === 0, '分かれない');
        await mac.close();
    },

    '同じ場所を書きかえていたら分ける': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        await typeIn(page, 'n1', '自分の文');
        editElsewhere(db, 'A', d => { d.root.children[0].text = '相手の文'; });
        await comeBack(page);
        assert(await sees(page, '自分の文'), '入力中の文字はそのまま');
        await page.keyboard.press('Escape');
        await wait(SYNC_MS);
        assert(db.text('A').includes('相手の文') && !db.text('A').includes('自分の文'), '元のマップは相手の文');
        assert(copies(db).length === 1 && JSON.stringify(copies(db)[0].data).includes('自分の文'), '自分の文は別のマップ');
        assert(await notices(page) === 1, 'お知らせが出る');
        await mac.close();
    },

    '2つのタブで編集しても、どちらも残る': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        const tab2 = await openTab(mac);
        await openMap(tab2, 'A');
        await addNode(tab2, 'タブ2その1');
        await wait(200);
        assert(await sees(page, 'タブ2その1'), '編集していないタブには、すぐ反映される');
        await typeIn(page, 'n1', 'タブ1の文');
        await typeIn(tab2, 'n1', 'タブ2の文');
        await tab2.keyboard.press('Escape');
        await wait(200);
        await page.keyboard.press('Escape');
        await wait(SYNC_MS + 500);
        const all = db.tables.maps.map(m => JSON.stringify(m.data)).join();
        assert(all.includes('タブ1の文') && all.includes('タブ2の文') && all.includes('タブ2その1'), 'すべての編集がクラウドにある');
        assert(copies(db).length === 1, '別のマップは1つだけ（実際: ' + copies(db).length + '）');
        assert(!page.errors.concat(tab2.errors).length, 'エラーなし');
        await mac.close();
    },

    'お気に入り・名前の変更では分かれない': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        addElsewhere(db, 'A', '相手の編集');
        const id = await idOf(page, 'A');
        await page.evaluate((i) => {
            const list = JSON.parse(localStorage.getItem('mindmap-meta'));
            list.find(m => m.id === i).starred = true;
            localStorage.setItem('mindmap-meta', JSON.stringify(list));
            window._supaQueueSync(i);
        }, id);
        await wait(SYNC_MS);
        assert(db.map('A').data._starred === true, 'お気に入りが届く');
        assert(db.text('A').includes('相手の編集'), 'お気に入りで中身を上書きしない');
        assert(await sees(page, '相手の編集'), '画面にも相手の編集が出る');
        db.run({ table: 'maps', op: 'update', values: { name: 'A新' }, filters: [['id', ['um-A']]], userId: 'u1' });
        await addNode(page, '自分の編集');
        await wait(SYNC_MS);
        assert(db.text('A').includes('自分の編集') && copies(db).length === 0, 'ほかで名前が変わっただけなら分かれない');
        assert(db.map('A').name === 'A新', '変わった名前を元に戻さない');
        await mac.close();
    },

    '返事が届かなかっただけなら分かれない': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        db.loseReply = (q) => isSaveOf(q, 'um-A');
        await addNode(page, '1回目');
        await wait(SYNC_MS);
        assert(db.text('A').includes('1回目') && await pendingCount(page) === 1, '届いたが、返事だけ失われた状態');
        await addNode(page, '2回目');
        await wait(SYNC_MS);
        db.loseReply = () => false;
        await page.reload();
        await page.waitForSelector('#mapList .map-item', { state: 'attached' });
        await wait(800);
        assert(db.text('A').includes('2回目') && copies(db).length === 0, '送り直しても分かれない');
        assert(await pendingCount(page) === 0, '未送信の印が消える');
        await mac.close();
    },

    '通信が切れている間に食い違ったら、次に開いたとき分ける': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        db.shouldFail = () => true;
        await addNode(page, '圏外の編集');
        await wait(SYNC_MS);
        db.shouldFail = () => false;
        addElsewhere(db, 'A', '相手の編集');
        await page.reload();
        await page.waitForSelector('#mapList .map-item', { state: 'attached' });
        await wait(800);
        assert(db.text('A').includes('相手の編集') && !db.text('A').includes('圏外の編集'), '元のマップは相手の編集');
        assert(copies(db).length === 1 && JSON.stringify(copies(db)[0].data).includes('圏外の編集'), '圏外の編集は別のマップ');
        assert(await notices(page) === 1, '起動時でもお知らせが出る');
        await page.click('.conflict-notice-open');
        await wait(400);
        assert(await sees(page, '圏外の編集'), '「分けたマップを開く」で見える');
        await mac.close();
    },

    '共同編集中と、終えた直後は分かれない': async (browser) => {
        const db = seedDb();
        Object.assign(db.map('A'), { is_public: true, share_id: 's1', allow_collab: true });
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        await openMap(page, 'A');
        await wait(REFRESH_MS + 1200);
        assert(await page.evaluate(() => window._collabEngine.isActive()), '共同編集に参加している');
        addElsewhere(db, 'A', 'ゲストの保存');
        await addNode(page, 'オーナーの編集');
        await wait(SYNC_MS);
        assert(copies(db).length === 0 && db.text('A').includes('オーナーの編集'), '共同編集中は従来どおり');
        editElsewhere(db, 'A', d => { d.root.children.push({ id: 'g2', text: 'ゲスト最後', children: [] }); });
        await page.click('#shareMenuBtn');
        await page.click('#shareMenu [data-mode="share"]').catch(() => {});
        await wait(1200);
        assert(db.map('A').allow_collab === false, '共同編集を終えた');
        await addNode(page, '終えたあと');
        await wait(SYNC_MS);
        assert(copies(db).length === 0 && db.text('A').includes('終えたあと'), '終えた直後の編集でも分かれない');
        await mac.close();
    },

    '開いているマップが、ほかの画面で削除された': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        db.tables.maps = db.tables.maps.filter(m => m.id !== 'um-A');
        await comeBack(page);
        assert(!await idOf(page, 'A'), '一覧から消える');
        assert(await page.evaluate(() => JSON.parse(localStorage.getItem('mindmap-meta')).some(m => m.id === window.getCurrentMapId())), '別のマップが開く');
        await wait(SYNC_MS);
        assert(db.tables.maps.length === 2, '削除したマップが復活しない');
        await openMap(page, 'B');
        await wait(REFRESH_MS);
        await typeIn(page, 'n1', '書きかけ');
        db.tables.maps = db.tables.maps.filter(m => m.id !== 'um-B');
        await comeBack(page);
        await page.keyboard.press('Escape');
        await wait(SYNC_MS);
        assert(copies(db).length === 1 && JSON.stringify(copies(db)[0].data).includes('書きかけ'), '書きかけの内容は別のマップに残る');
        assert(/^B_/.test((copies(db)[0] || {}).name), '元の名前が分かる: ' + (copies(db)[0] || {}).name);
        assert(!page.errors.length, 'エラーなし ' + page.errors.join());
        await mac.close();
    },

    '取り込みの最中の作成・削除・アーカイブ': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        db.beforeReply = (q) => (q.op === 'select' ? wait(700) : null);
        const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await refresh();
        await wait(200);
        const c = await idOf(page, 'C');
        await page.evaluate(() => document.getElementById('newMapBtn').click());
        await menu(page, c, 'delete');
        await wait(3500);
        assert(await idOf(page, '無題のマップ') && db.tables.maps.some(m => m.name === '無題のマップ'), '作ったマップが消えない');
        assert(!await idOf(page, 'C') && !db.map('C'), '削除したマップが戻らない');
        const b = await idOf(page, 'B');
        const isArchived = () => page.evaluate((id) => JSON.parse(localStorage.getItem('mindmap-meta')).find(m => m.id === id).archived, b);
        await refresh();
        await wait(300);
        await menu(page, b, 'archive');
        const seen = [];
        for (let i = 0; i < 20; i++) { seen.push(await isArchived()); await wait(200); }
        assert(seen.every(Boolean) && db.map('B').archived === true, 'アーカイブしたマップが途中で一覧に戻らない');
        assert((await page.evaluate(() => JSON.parse(localStorage.getItem('mindmap-meta')).map(m => m.id))).every((v, i, a) => a.indexOf(v) === i), '一覧に重複がない');
        await mac.close();
    },

    'ログインが切れても一覧が消えない': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        const rows = db.tables;
        db.tables = rows;
        const original = db.run;
        db.run = (q) => (q.op === 'select' ? { data: [], error: null } : original(q)); // 権限なしは「0件」で返る
        await comeBack(page);
        assert(await idOf(page, 'A') && await idOf(page, 'C'), '0件が返っても一覧は残る');
        db.run = original;
        await page.evaluate(() => localStorage.removeItem('fake-user'));
        await addNode(page, 'ログイン切れ');
        await comeBack(page);
        assert(await idOf(page, 'A') && await pendingCount(page) === 1, '一覧と未送信の印が残る');
        await mac.close();
    },

    '保存容量が足りないときは、上書きせず印を残す': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        db.shouldFail = (q) => q.op !== 'select';
        await addNode(page, '自分の編集');
        await wait(SYNC_MS);
        db.shouldFail = () => false;
        addElsewhere(db, 'A', '相手の編集');
        await page.evaluate(() => {
            const keys = Object.keys(localStorage);
            const original = Storage.prototype.setItem;
            Storage.prototype.setItem = function(k, v) {
                if (/^mindmap-data-/.test(k) && !keys.includes(k)) throw new DOMException('full', 'QuotaExceededError');
                return original.call(this, k, v);
            };
            window.dispatchEvent(new Event('online'));
        });
        await wait(1200);
        assert(db.text('A').includes('相手の編集') && !db.text('A').includes('自分の編集'), 'クラウドの相手の編集を上書きしない');
        assert(await sees(page, '自分の編集') && await pendingCount(page) === 1, '自分の編集と未送信の印が残る');
        await mac.close();
    },

    '送れていない編集があるときは、ログアウト前に警告する': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        const messages = [];
        mac.removeAllListeners('page');
        page.removeAllListeners('dialog');
        let answer = false;
        page.on('dialog', d => {
            messages.push(d.message());
            return messages.length % 2 === 1 || answer ? d.accept() : d.dismiss();
        });
        db.shouldFail = (q) => q.op !== 'select';
        await addNode(page, '送れない編集');
        await wait(SYNC_MS);
        await page.click('#logoutBtn');
        await wait(700);
        assert(messages.length === 2 && /まだクラウドに保存できていない/.test(messages[1]), '警告が出る');
        assert(await sees(page, '送れない編集') && await pendingCount(page) === 1, 'やめると編集が残る');
        db.shouldFail = () => false;
        messages.length = 0;
        await page.click('#logoutBtn');
        await wait(1200);
        assert(messages.length === 1 && db.text('A').includes('送れない編集'), '送れるようになったら、送ってから警告なしでログアウトする');
        const left = await page.evaluate(() => Object.keys(localStorage).filter(k => /^mindmap-(data|supabase|pending)/.test(k)).length);
        assert(left === 0, '手元の控えが残らない');
        await mac.close();
    },

    '名前を変えたあとの編集': async (browser) => {
        const { db, mac, page } = await start(browser, 'A');
        await rename(page, 'A', 'A改');
        await addNode(page, '編集');
        await wait(SYNC_MS);
        await comeBack(page);
        assert(db.map('A').name === 'A改' && db.text('A').includes('編集') && copies(db).length === 0, '自分の変更どうしでは分かれない');
        assert(await idOf(page, 'A改'), '名前が戻らない');
        await mac.close();
    },
};

runTests(tests);
