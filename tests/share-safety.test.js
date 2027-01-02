// 共有の安全のテスト
// - 共有の表示と実際の状態がずれない（本物の保存処理＋偽のデータベース: test-adapter.html）
// - 共同編集の相手が細工した内容を送っても、プログラムが動いたり画面が壊れたりしない（test.html）
const { CLOUD_URL, CMD } = require('./helpers');
const { addNode, assert, idOf, newMac, openMap, openTab, runTests, seedDb, wait } = require('./adapter-helpers');

const REFRESH_MS = 2600; // 最新の取り込みの最短間隔＋余裕
const SHARE_ID = 'share-a';
const EVIL_ID = 'x"><img src=x onerror="window.__hacked=1">';

const mode = (page) => page.$eval('#shareControl', el => el.dataset.mode);
const toast = (page) => page.$eval('#toast', el => el.textContent);
const metaOf = (page, name) => page.evaluate(n => JSON.parse(localStorage.getItem('mindmap-meta')).find(m => m.name === n), name);
const logout = (page) => page.evaluate(() => localStorage.removeItem('fake-user')); // ログイン切れの再現
const isHacked = (page) => page.evaluate(() => !!window.__hacked);
async function clickMode(page, to) {
    await page.click('#shareMenuBtn');
    await page.click('.share-menu-item[data-mode="' + to + '"]');
    await wait(500);
}
async function turnOff(page) {
    await clickMode(page, 'off');
    await page.click('#shareOffYesBtn');
    await wait(600);
}
async function start(browser, shared) {
    const db = seedDb();
    Object.assign(db.map('A'), shared);
    const mac = await newMac(browser, db);
    const page = await openTab(mac);
    await openMap(page, 'A');
    await wait(REFRESH_MS);
    return { db, mac, page };
}

// 共同編集中のオーナー画面と、同じ部屋へ好きな内容を送れる相手を用意する
async function startCollab(browser) {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    await page.goto(CLOUD_URL);
    await page.waitForSelector('#loginEmail', { state: 'visible' });
    await page.fill('#loginEmail', 'test@example.com');
    await page.fill('#loginPassword', 'test1234');
    await page.click('#loginBtn');
    await wait(1500);
    await page.evaluate(() => {
        const data = JSON.stringify({ root: { id: 'root', text: '中心', children: [{ id: 'n1', text: 'ノード1', children: [] }] } });
        localStorage.setItem('mindmap-meta', JSON.stringify([{ id: 1, name: '共同', type: 'page', folderId: null, order: 0,
            createdAt: '', updatedAt: '', isPublic: true, shareId: 'mockshare-collab', allowCollab: true }]));
        localStorage.setItem('mindmap-data-1', data);
        localStorage.setItem('mock-collab-map-data', data);
        localStorage.setItem('mindmap-id-counter', '1');
        localStorage.setItem('mindmap-last-active-id', '1');
        localStorage.setItem('mindmap-migrated-v4', '1');
    });
    await page.reload();
    await page.waitForSelector('#collabAvatars', { state: 'attached', timeout: 10000 });
    await page.evaluate(() => window.openRightSidebar && window.openRightSidebar());
    const other = await context.newPage();
    await other.goto(CLOUD_URL.replace('test.html', 'server-check-none')).catch(() => {});
    const post = async (msg) => {
        await other.evaluate(m => {
            window.room = window.room || new BroadcastChannel('mock-collab-mockshare-collab');
            window.room.postMessage(m);
        }, msg);
        await wait(250);
    };
    return { context, page, post, send: (op) => post({ kind: 'op', payload: Object.assign({ sender: 'evil', ts: 1 }, op) }) };
}

runTests({
    'ログインが切れていたら、オフにしたことにしない': async (browser) => {
        const { db, mac, page } = await start(browser, { is_public: true, share_id: SHARE_ID });
        assert(await mode(page) === 'share', '準備: 共有中と表示されている');
        await logout(page);
        await turnOff(page);
        assert(db.map('A').is_public && await mode(page) === 'share', '公開されたままなら「共有中」のまま');
        assert((await toast(page)).includes('失敗') && (await toast(page)).includes('ログイン'), '失敗と、その理由を知らせる');
        await page.evaluate(() => localStorage.setItem('fake-user', 'u1'));
        await turnOff(page);
        assert(!db.map('A').is_public && await mode(page) === 'off', 'ログインしていればオフにできる');
        await mac.close();
    },

    '共同編集中にログインが切れていたら、終わったことにしない': async (browser) => {
        const { db, mac, page } = await start(browser, { is_public: true, share_id: SHARE_ID, allow_collab: true });
        assert(await mode(page) === 'collab', '準備: 共同編集中と表示されている');
        await logout(page);
        await clickMode(page, 'share');
        assert(db.map('A').allow_collab && await mode(page) === 'collab', '編集の許可が残っていれば「共同編集中」のまま');
        assert((await toast(page)).includes('失敗'), '失敗を知らせる');
        assert(await page.$('#collabAvatars') !== null, '部屋からも退室しない');
        await turnOff(page);
        assert(db.map('A').is_public && await mode(page) === 'collab', 'オフも、できていなければ表示を変えない');
        await page.evaluate(() => localStorage.setItem('fake-user', 'u1'));
        await turnOff(page);
        assert(!db.map('A').is_public && !db.map('A').allow_collab && await mode(page) === 'off', 'ログインしていればオフにできる');
        await mac.close();
    },

    '共有を始めるときに、編集の許可を残さない': async (browser) => {
        const { db, mac, page } = await start(browser, { is_public: false, share_id: 'old', allow_collab: true });
        await clickMode(page, 'share');
        const a = db.map('A');
        assert(a.is_public && !a.allow_collab && await mode(page) === 'share', '閲覧だけの共有になる');
        assert(/^[a-z0-9]{16}$/.test(a.share_id), '新しい共有番号になる');
        await mac.close();
    },

    '共有の状態を調べられなかったら、共有を始めない': async (browser) => {
        const { db, mac, page } = await start(browser, { is_public: false, share_id: 'old', allow_collab: true });
        db.shouldFail = (q) => q.single;
        await clickMode(page, 'share');
        assert(!db.map('A').is_public && db.map('A').share_id === 'old' && await mode(page) === 'off', '公開されず「オフ」のまま');
        const a = await idOf(page, 'A');
        await page.evaluate(id => window.showShareDialog(id), a);
        await wait(400);
        assert(!await page.$eval('#shareOverlay', el => el.classList.contains('show')), '共有の画面は、状態が分からないまま開いておかない');
        assert((await toast(page)).includes('確認できませんでした'), '確認できなかったことを知らせる');
        await mac.close();
    },

    '中身を保存できなかったら、共有を始めない': async (browser) => {
        const { db, mac, page } = await start(browser);
        db.shouldFail = (q) => !!(q.values && 'data' in q.values);
        await addNode(page, '最新の編集');
        await clickMode(page, 'share');
        assert(!db.map('A').is_public && await mode(page) === 'off', '古い内容のまま公開しない');
        db.shouldFail = () => false;
        await clickMode(page, 'share');
        assert(db.map('A').is_public && db.text('A').includes('最新の編集'), '保存できれば、最新の内容で公開する');
        await mac.close();
    },

    '返事だけ届かなかったときは、実際の状態に合わせる': async (browser) => {
        const { db, mac, page } = await start(browser);
        db.loseReply = (q) => !!(q.values && q.values.is_public);
        await clickMode(page, 'share');
        db.loseReply = () => false;
        await wait(REFRESH_MS + 500);
        assert(db.map('A').is_public && await mode(page) === 'share', '公開されていれば「共有中」と表示する');
        await mac.close();
    },

    '一覧で「元に戻す」をしても、共有の表示は今のまま': async (browser) => {
        const { db, mac, page } = await start(browser);
        const item = async (name) => '#mapList .map-item[data-map-id="' + await idOf(page, name) + '"]:not([data-in-fav])';
        await page.click(await item('A'));
        await page.keyboard.press(CMD + '+c');
        await page.keyboard.press(CMD + '+v');
        await wait(600);
        assert(!!await idOf(page, 'A のコピー'), '準備: 一覧で操作した履歴がある');
        await clickMode(page, 'share');
        assert(await mode(page) === 'share', '準備: そのあと共有を始めた');
        await page.click(await item('A'));
        await page.keyboard.press(CMD + '+z');
        await wait(300);
        const meta = await metaOf(page, 'A');
        assert((await toast(page)).includes('元に戻しました'), '準備: 元に戻した');
        assert(db.map('A').is_public && meta.isPublic && meta.shareId === db.map('A').share_id && await mode(page) === 'share',
            '公開中なら「共有中」のまま');
        await mac.close();
    },

    'データベースに細工した内容があっても、プログラムが動かない': async (browser) => {
        const db = seedDb();
        db.map('A').data.root.children.push({ id: EVIL_ID, text: '細工', children: [] },
            { id: 'n9', text: '細工リンク', children: [], hyperlink: { url: 'javascript:window.__hacked=1' } });
        const mac = await newMac(browser, db);
        const page = await openTab(mac);
        await openMap(page, 'A');
        await page.evaluate(() => window.openRightSidebar());
        await wait(400);
        assert(await page.locator('#sidebarTree', { hasText: '細工' }).count() === 1, '準備: 右のツリーに表示されている');
        assert(!await isHacked(page) && await page.locator('#sidebarTree img').count() === 0, '右のツリーからプログラムが動かない');
        await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); }; });
        await page.locator('.node[data-id="n9"]').click();
        assert((await page.evaluate(() => window.__opened)).length === 0, 'Webページ以外のリンクは開かない');
        await mac.close();
    },

    '共同編集の相手が細工した操作を送っても、取り込まない': async (browser) => {
        const { context, page, post, send } = await startCollab(browser);
        const nodes = () => page.locator('.node').count();
        const before = await nodes();
        const good = { id: 'ok1', text: '普通の追加', children: [] };
        await send({ t: 'add', parentId: 'root', index: 0, node: { id: EVIL_ID, text: '細工', children: [] } });
        await send({ t: 'add', parentId: 'root', index: 0, node: { id: 'b1', text: '子の細工', children: [{ id: EVIL_ID, text: 'x', children: [] }] } });
        await send({ t: 'add', parentId: 'root', index: 0, node: { id: 'b2', text: '子が無い' } });
        await send({ t: 'text', nodeId: 'n1', text: { a: 1 } });
        await send({ t: 'rel', relations: [{ id: EVIL_ID, fromNodeId: 'root', toNodeId: 'n1' }] });
        await send({ t: 'color', kind: 'grayout', state: 'x' });
        await send({ t: 'link', nodeId: 'n1', hyperlink: { url: 5 } });
        await send({ t: 'constructor' });
        await post({ kind: 'op', payload: null });
        assert(await nodes() === before && !await isHacked(page), '細工した操作は画面に入らない');
        assert(!(await page.evaluate(() => localStorage.getItem('mindmap-data-1'))).includes('細工'), '手元のデータにも入らない');
        await post({ kind: 'presence', key: 'evil', state: { name: 'あ'.repeat(500), color: 'url(http://localhost/track)', editing: '"]' } });
        const peer = await page.$$eval('.collab-avatar', els => els.map(el => [el.title.length, el.style.background]));
        assert(peer.length === 2 && peer.every(([len, bg]) => len <= 20 && !bg.includes('url')), '参加者の名前と色は安全な形で表示する');
        await send({ t: 'add', parentId: 'root', index: 0, node: good });
        await send({ t: 'text', nodeId: 'n1', text: '<b>文字</b>\n2行目' });
        assert(await page.locator('.node[data-id="ok1"]').count() === 1, '普通の操作は今までどおり届く');
        assert((await page.locator('.node[data-id="n1"]').textContent()).includes('<b>文字</b>'), '記号を含む文字もそのまま表示する');
        assert(page.errors.length === 0, '画面のエラーが出ない ' + page.errors.join(' / '));
        await context.close();
    }
});
