// 共有リンクから開く・保存するときのテスト（本物の保存処理＋偽のデータベース）。
// 偽のデータベースは、持ち主以外の直接の読み書きを通さない（番号を確かめる関数だけが通る）
const { addNode, assert, newMac, runTests, seedDb, URL_ADAPTER, wait } = require('./adapter-helpers');

const SHARE_ID = 'share-a';
const GUEST_SAVE_WAIT_MS = 2500;

async function openShared(browser, shared, options) {
    const db = seedDb();
    Object.assign(db.map('A'), { share_id: SHARE_ID }, shared);
    Object.assign(db, options);
    const guest = await newMac(browser, db, 'u2');
    await guest.addInitScript(() => {
        localStorage.removeItem('fake-user');
        sessionStorage.setItem('collab-nickname', 'ゲスト');
    });
    const page = await guest.newPage();
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    await page.goto(URL_ADAPTER + '?share=' + SHARE_ID);
    await wait(1500);
    return { db, page, text: () => page.evaluate(() => document.body.innerText) };
}

runTests({
    '閲覧専用の共有リンクを開ける': async (browser) => {
        const { db, page, text } = await openShared(browser, { is_public: true });
        assert((await text()).includes('Aの子'), 'ログインしなくても中身が見える');
        assert(await page.evaluate(() => document.body.classList.contains('readonly-mode')), '閲覧専用で開く');
        assert(db.writes.length === 0 && page.errors.length === 0, '書き込みもエラーもない');
    },
    '共同編集の共有リンクで編集すると保存される': async (browser) => {
        const { db, page } = await openShared(browser, { is_public: true, allow_collab: true });
        await addNode(page, 'ゲストの追記');
        await wait(GUEST_SAVE_WAIT_MS);
        assert(db.text('A').includes('ゲストの追記'), 'ゲストの編集がデータベースに届く');
        assert(db.writes.length > 0 && db.writes.every(w => w.op === 'save_shared_map'), '番号を確かめる関数だけを通る');
        assert(db.map('A').name === 'A' && db.map('A').user_id === 'u1' && db.map('A').is_public, '中身以外は変わらない');
        assert(page.errors.length === 0, '画面のエラーなし ' + page.errors);
    },
    '共有をオフにしたリンクは開けない': async (browser) => {
        const { text } = await openShared(browser, { is_public: false });
        assert((await text()).includes('共有されていません') && !(await text()).includes('Aの子'), '中身を出さず、共有されていないと知らせる');
    },
    '通信に失敗したら、共有されていないと取り違えない': async (browser) => {
        const { text } = await openShared(browser, { is_public: true }, { shouldFail: () => true });
        assert((await text()).includes('読み込みに失敗'), '読み込みの失敗として知らせる');
    },
});
