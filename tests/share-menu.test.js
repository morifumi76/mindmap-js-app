// 右上の共有ボタン（プルダウンで オフ / 共有 / 共同編集）のテスト
// 対象: dist/test.html + Supabaseモック
const { chromium } = require('playwright');
const { CLOUD_URL, BASE_URL } = require('./helpers');

let pass = 0, fail = 0;
function assert(cond, msg) {
    if (cond) { pass++; console.log('  ✅ ' + msg); }
    else { fail++; console.log('  ❌ FAIL: ' + msg); }
}

const WAIT_MS = 600;

(async () => {
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await ctx.newPage();

    const getState = () => page.evaluate(() => {
        const pressed = document.querySelectorAll('.share-menu-item[aria-checked="true"]');
        const metas = JSON.parse(localStorage.getItem('mindmap-meta'));
        const meta = metas.find(m => m.id === 1);
        return {
            mode: pressed.length === 1 ? pressed[0].dataset.mode : 'invalid',
            bg: pressed.length === 1 ? getComputedStyle(document.getElementById('shareMenuBtn')).backgroundColor : '',
            isPublic: !!meta.isPublic, allowCollab: !!meta.allowCollab, shareId: meta.shareId || null,
            pages: metas.filter(m => m.type === 'page').length,
            label: document.querySelector('.share-menu-label').textContent,
            linkShown: document.getElementById('shareLinkBtn').offsetWidth > 0,
            nodes: document.querySelectorAll('.node').length,
        };
    });
    const clickMode = async (mode) => {
        await page.click('#shareMenuBtn');
        await page.click('.share-menu-item[data-mode="' + mode + '"]');
        await page.waitForTimeout(WAIT_MS);
    };
    const press = async (sel) => { await page.click(sel); await page.waitForTimeout(WAIT_MS); };
    const isOpen = (id) => page.$eval('#' + id, el => el.classList.contains('show'));
    const countCalls = (fn) => page.evaluate(f => window._supaMockCalls.filter(c => c.fn === f).length, fn);

    await page.goto(CLOUD_URL);
    await page.waitForTimeout(1000);
    await page.fill('#loginEmail', 'test@example.com');
    await page.fill('#loginPassword', 'test1234');
    await page.click('#loginBtn');
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
        const mk = (id, name) => ({ id, name, type: 'page', folderId: null, order: id, createdAt: '', updatedAt: '' });
        localStorage.setItem('mindmap-meta', JSON.stringify([mk(1, 'マップ1'), mk(2, 'マップ2')]));
        [1, 2].forEach(id => localStorage.setItem('mindmap-data-' + id,
            JSON.stringify({ root: { id: 'root', text: '中心' + id, children: [] } })));
        localStorage.setItem('mindmap-id-counter', '2');
        localStorage.setItem('mindmap-last-active-id', '1');
        localStorage.setItem('mindmap-migrated-v4', '1');
    });
    await page.reload();
    await page.waitForSelector('.node', { state: 'attached', timeout: 10000 });
    await page.waitForTimeout(800);

    console.log('\n=== Test 1: 初期表示と配置 ===');
    let s = await getState();
    assert(s.mode === 'off', '共有していないマップでは「オフ」が選択される');
    assert(s.label === '共有' && !s.linkShown, 'オフの間は「共有」と表示し、リンクボタンは出ない');
    const gap = await page.evaluate(() => document.getElementById('canvasStarBtn').getBoundingClientRect().left
        - document.getElementById('shareMenuBtn').getBoundingClientRect().right);
    assert(gap >= 0 && gap <= 12, '星ボタンのすぐ左にある: ' + gap + 'px');

    console.log('\n=== Test 1b: メニューの開閉 ===');
    const menuOpen = () => page.$eval('#shareMenu', el => el.classList.contains('show'));
    await page.click('#shareMenuBtn');
    assert(await menuOpen(), '押すとメニューが開く');
    await page.keyboard.press('ArrowDown');
    assert(await page.evaluate(() => document.activeElement.dataset.mode) === 'share', '矢印キーで選べる');
    await page.keyboard.press('Escape');
    assert(!await menuOpen(), 'Escで閉じる');
    await page.click('#shareMenuBtn');
    await page.mouse.click(700, 700);
    assert(!await menuOpen(), '外側を押すと閉じる');

    console.log('\n=== Test 2: オフ → 共同編集で「やめる」 ===');
    await clickMode('collab');
    assert(await isOpen('backupConfirmOverlay'), 'バックアップ確認が出る');
    await press('#backupCancelBtn');
    s = await getState();
    assert(s.mode === 'off' && !s.isPublic && await countCalls('enableShare') === 0, 'やめると公開されない');
    await clickMode('collab');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(WAIT_MS);
    s = await getState();
    assert(s.mode === 'off' && !await isOpen('backupConfirmOverlay'), 'Escでもやめられる');

    console.log('\n=== Test 3: オフ → 共同編集を一度に ===');
    await clickMode('collab');
    await press('#backupNoBtn');
    s = await getState();
    const url = s.shareId;
    assert(s.mode === 'collab' && s.isPublic && s.allowCollab && !!url, '共有と編集許可が一度にオンになる');
    assert(s.bg === 'rgb(217, 115, 13)', 'ボタンの色がオレンジ: ' + s.bg);

    assert(s.label === '共同編集中' && s.linkShown, '「共同編集中」と表示し、リンクボタンが出る');

    console.log('\n=== Test 4: 共同編集 ⇔ 共有でURLが変わらない ===');
    await clickMode('share');
    s = await getState();
    assert(s.mode === 'share' && s.isPublic && !s.allowCollab, '閲覧のみの共有に変わる');
    assert(s.bg === 'rgb(26, 115, 232)', 'ボタンの色が青: ' + s.bg);
    assert(s.shareId === url, 'URLは同じ');
    assert(s.label === '共有中' && s.linkShown, '「共有中」と表示し、リンクボタンも残る');
    await clickMode('collab');
    await press('#backupYesBtn');
    s = await getState();
    assert(s.mode === 'collab' && s.shareId === url, '共同編集に戻してもURLは同じ');
    assert(s.pages === 3, '「はい」でバックアップが1つ作られる');

    console.log('\n=== Test 5: 共有画面との連動 ===');
    await page.evaluate(() => window.showShareDialog(1));
    await page.waitForTimeout(WAIT_MS);
    assert(await page.$eval('#collabToggleInput', el => el.checked), '共有画面でも共同編集がオン');
    await press('.share-toggle-slider--collab');
    s = await getState();
    assert(s.mode === 'share', '共有画面で共同編集を切ると共有ボタンも「共有」になる');
    await press('.share-toggle-slider--collab');
    await press('#backupCancelBtn');
    assert(!await page.$eval('#collabToggleInput', el => el.checked), '共有画面でも「やめる」でオフのまま');
    await press('#shareCloseBtn');

    console.log('\n=== Test 6: マップ切り替え ===');
    await page.evaluate(() => window.switchToMap(2));
    await page.waitForTimeout(WAIT_MS);
    assert((await getState()).mode === 'off', '共有していないマップでは「オフ」');
    await page.evaluate(() => window.switchToMap(1));
    await page.waitForTimeout(WAIT_MS);
    assert((await getState()).mode === 'share', '共有中のマップに戻ると「共有」');

    console.log('\n=== Test 7: オフの確認 ===');
    const nodesBefore = (await getState()).nodes;
    await clickMode('off');
    assert(await isOpen('shareOffConfirmOverlay'), 'オフの確認が出る');
    await page.keyboard.press('Tab');
    assert((await getState()).nodes === nodesBefore, '確認中のキー操作でマップが編集されない');
    // 文章を押すと、操作先が確認画面の外へ外れる
    await page.click('#shareOffConfirmOverlay .collab-modal-desc');
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab']) await page.keyboard.press(key);
    assert(await page.evaluate(() => !!document.activeElement.closest('#shareOffConfirmOverlay')), 'Tab は確認画面の中だけを回る');
    await page.click('#shareOffConfirmOverlay .collab-modal-desc');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Backspace');
    assert((await getState()).nodes === nodesBefore, '文章を押したあとのキー操作でもマップが編集されない');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(WAIT_MS);
    assert(!await isOpen('shareOffConfirmOverlay') && (await getState()).mode === 'share', '文章を押したあとでも Esc で閉じ、共有が続く');
    await clickMode('off');
    await press('#shareOffNoBtn');
    assert((await getState()).mode === 'share', '「やめる」で共有が続く');

    console.log('\n=== Test 7b: 共有画面のスイッチとキー操作 ===');
    await page.evaluate(() => window.showShareDialog(1));
    await page.waitForTimeout(WAIT_MS);
    await page.click('#shareOverlay .share-card-title');
    for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab']) await page.keyboard.press(key);
    assert((await getState()).nodes === nodesBefore, '共有画面を開いている間の Tab でノードが増えない');
    await press('#shareOverlay .share-toggle-row .share-toggle-slider');
    assert(await isOpen('shareOffConfirmOverlay'), 'スイッチでオフにするときも確認が出る');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(WAIT_MS);
    assert(!await isOpen('shareOffConfirmOverlay') && await isOpen('shareOverlay'), 'Esc は手前の確認だけを閉じる');
    assert(await page.$eval('#shareToggleInput', el => el.checked && !el.disabled) && (await getState()).mode === 'share', 'やめると、共有もスイッチもオンのまま');
    await page.keyboard.press('Escape');
    assert(!await isOpen('shareOverlay'), 'もう一度 Esc で共有画面が閉じる');
    await page.click('.node.root');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(WAIT_MS);
    assert((await getState()).nodes === nodesBefore + 1, '閉じたあとは、いつもどおり Tab でノードを足せる');
    await page.keyboard.press('Escape');

    console.log('\n=== Test 8: 通信失敗時は実際の状態を表示し続ける ===');
    await page.evaluate(() => {
        window._origDisable = window._supa.disableShare;
        window._supa.disableShare = () => Promise.reject(new Error('テスト用の失敗'));
    });
    await clickMode('off');
    await press('#shareOffYesBtn');
    s = await getState();
    assert(s.mode === 'share' && s.isPublic, '解除に失敗したら「共有」のまま');
    assert((await page.$eval('#toast', el => el.textContent)).includes('失敗'), '失敗が通知される');
    await page.evaluate(() => { window._supa.disableShare = window._origDisable; });

    console.log('\n=== Test 9: オフ → 再共有で新しいURL ===');
    await clickMode('off');
    await press('#shareOffYesBtn');
    s = await getState();
    assert(s.mode === 'off' && !s.isPublic && !await page.$('#ownerShareBanner'), 'オフになり上部の帯も消える');
    await clickMode('share');
    s = await getState();
    assert(s.mode === 'share' && !!s.shareId && s.shareId !== url, '再共有で新しいURLになる');

    console.log('\n=== Test 9b: 画面幅を変えても重ならない ===');
    await clickMode('collab');
    await press('#backupNoBtn');
    await page.waitForTimeout(1500); // 参加者アイコンが出るまで待つ
    for (const rightOpen of [false, true]) {
        if (rightOpen) await page.evaluate(() => window.openRightSidebar());
        for (const width of rightOpen ? [1440, 1920] : [1100, 1280, 1440, 1920]) {
            await page.setViewportSize({ width, height: 900 });
            await page.waitForTimeout(400);
            const hits = await page.evaluate(() => {
                const ids = ['canvasFloatBtns', 'shareControl', 'canvasStarBtn', 'collabAvatars', 'leftSidebar'];
                const rects = ids.map(id => document.getElementById(id).getBoundingClientRect());
                const out = [];
                rects.forEach((a, i) => rects.forEach((b, j) => {
                    if (i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) out.push(ids[i] + '×' + ids[j]);
                }));
                return out;
            });
            assert(hits.length === 0, '幅' + width + (rightOpen ? '（右の一覧を開いた状態）' : '') + 'で重なりなし ' + hits.join(','));
        }
    }

    console.log('\n=== Test 10: ゲストとローカル版には出ない ===');
    const guest = await (await browser.newContext()).newPage();
    await guest.goto(CLOUD_URL + '?share=mockshare-collab');
    await guest.waitForTimeout(1500);
    assert(!await guest.isVisible('#shareControl'), '共同編集ゲストには表示されない');
    const local = await (await browser.newContext()).newPage();
    await local.goto(BASE_URL);
    await local.waitForTimeout(WAIT_MS);
    assert(!await local.$('#shareControl'), 'ローカル版には存在しない');
    assert(await local.isVisible('#verticalModeControl'), 'ローカル版の縦書きモードは残っている');

    await browser.close();
    console.log('\nPassed: ' + pass + '/' + (pass + fail));
    if (fail > 0) process.exit(1);
})();
