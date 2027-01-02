// オーナー画面の共有状態バナーのテスト
// 開いているマップの共有がONの間、上のボタン列の下に帯（青=閲覧専用共有 / オレンジ=共同編集）を
// 重ねて表示し、ほかの部品の位置は動かさないことを検証する（対象: dist/test.html + Supabaseモック）
const { chromium } = require('playwright');
const { CLOUD_URL } = require('./helpers');

let pass = 0, fail = 0;
function assert(cond, msg) {
    if (cond) { pass++; console.log('  ✅ ' + msg); }
    else { fail++; console.log('  ❌ FAIL: ' + msg); }
}

(async () => {
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(CLOUD_URL).origin });
    const page = await ctx.newPage();

    // ---- セットアップ: ログインしてマップを2つ用意（切替テスト用） ----
    await page.goto(CLOUD_URL);
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.reload();
    await page.waitForTimeout(1000);
    await page.fill('#loginEmail', 'test@example.com');
    await page.fill('#loginPassword', 'test1234');
    await page.click('#loginBtn');
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
        localStorage.setItem('mindmap-meta', JSON.stringify([
            { id: 1, name: '共有するマップ', type: 'page', folderId: null, order: 0, createdAt: '', updatedAt: '' },
            { id: 2, name: '共有しないマップ', type: 'page', folderId: null, order: 1, createdAt: '', updatedAt: '' }
        ]));
        localStorage.setItem('mindmap-data-1', JSON.stringify(
            { root: { id: 'root', text: '中心1', children: [] } }));
        localStorage.setItem('mindmap-data-2', JSON.stringify(
            { root: { id: 'root', text: '中心2', children: [] } }));
        localStorage.setItem('mindmap-id-counter', '2');
        localStorage.setItem('mindmap-last-active-id', '1');
        localStorage.setItem('mindmap-migrated-v4', '1');
    });
    await page.reload();
    await page.waitForSelector('.node', { state: 'attached', timeout: 10000 });
    await page.waitForTimeout(800);

    // ========================================
    // Test 1: 共有OFFではバナーが出ない
    // ========================================
    console.log('\n=== Test 1: 共有OFF時はバナーなし ===');
    // 画面の部品の上端の位置（共有の前後で変わらないことを確かめる）
    const getTops = () => page.evaluate(() => ['.canvas-container', '.left-sidebar', '.sidebar', '.canvas-float-btns',
        '.canvas-star-btn', '.share-control', '.node.root'].map(sel => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return sel + ':' + Math.round(r.top) + '/' + Math.round(r.height);
    }).join(' '));
    const topsBefore = await getTops();
    let banner = await page.$('#ownerShareBanner');
    assert(!banner, '共有OFFのマップではバナーが表示されない');
    let bodyMode = await page.$eval('body', el => el.classList.contains('owner-share-mode'));
    assert(!bodyMode, 'body に owner-share-mode クラスが付かない');

    // ========================================
    // Test 2: 共有ON → 青バナー表示＋レイアウト調整
    // ========================================
    console.log('\n=== Test 2: 共有ONで青バナー ===');
    await page.evaluate(() => window.showShareDialog(1));
    await page.waitForTimeout(600);
    await page.click('#shareOverlay .share-toggle-row .share-toggle-slider');
    await page.waitForTimeout(600);

    banner = await page.$('#ownerShareBanner');
    assert(!!banner, '共有ONでバナーが表示される');
    const blueText = await page.$eval('#ownerShareBanner', el => el.textContent);
    assert(blueText.includes('localhost') && blueText.includes('で公開されています'), 'バナー文言が閲覧専用共有を示す: ' + blueText);
    const blueBg = await page.$eval('#ownerShareBanner', el => getComputedStyle(el).backgroundColor);
    assert(blueBg === 'rgba(214, 231, 250, 0.35)', '帯が薄い青: ' + blueBg);
    bodyMode = await page.$eval('body', el => el.classList.contains('owner-share-mode'));
    assert(bodyMode, 'body に owner-share-mode クラスが付く');
    assert(await getTops() === topsBefore, '共有を始めても、画面の部品が動かない: ' + await getTops());
    // 帯がボタンや左右のサイドバーに重ならない
    const getOverlaps = () => page.evaluate(() => {
        const b = document.getElementById('ownerShareBanner').getBoundingClientRect();
        return ['.left-sidebar', '.sidebar', '.canvas-float-btns', '.canvas-star-btn', '.share-control-btn.share-menu-btn', '.collab-avatars'].filter(sel => {
            const el = document.querySelector(sel), r = el && el.getBoundingClientRect();
            return r && r.width > 0 && r.left < b.right - 1 && r.right > b.left + 1 && r.top < b.bottom && r.bottom > b.top;
        }).join(',');
    });
    assert(await getOverlaps() === '', '帯がほかの部品に重ならない: ' + await getOverlaps());

    // ========================================
    // Test 2b: 右上の「リンクをコピー」ボタン
    // ========================================
    console.log('\n=== Test 2b: 共有中のリンクをコピー ===');
    const dialogUrl = await page.$eval('#shareUrlInput', el => el.value);
    assert(/\/share\/[^/]+$/.test(dialogUrl), '共有ダイアログに共有URLが出ている: ' + dialogUrl);
    const openLink = await page.$eval('.owner-share-open', el => ({ href: el.href, target: el.target, text: el.textContent }));
    assert(openLink.href === dialogUrl && openLink.target === '_blank' && openLink.text.includes('サイトを表示'), '帯の「サイトを表示」が共有URLを別のタブで開く');
    const getLabel = () => page.$eval('#shareLinkBtn', el => el.textContent);
    assert(await getLabel() === '🔗リンクをコピー', '右上に「リンクをコピー」が出る: ' + await getLabel());
    await page.click('#shareCloseBtn');
    await page.waitForTimeout(200);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.click('#shareLinkBtn');
    await page.waitForTimeout(300);
    let clip = await page.evaluate(() => navigator.clipboard.readText());
    assert(clip === dialogUrl, '共有ダイアログと同じURLがコピーされる: ' + clip);
    assert(await page.evaluate(() => {
        const r = document.querySelector('.owner-share-text').getBoundingClientRect();
        return !document.elementFromPoint(r.left + 5, r.top + 5).closest('#ownerShareBanner');
    }), '帯の下にあるものを、そのまま操作できる');
    const [site] = await Promise.all([ctx.waitForEvent('page'), page.click('.owner-share-open')]);
    assert(site.url() === dialogUrl, '押すと公開ページが開く: ' + site.url());
    await site.close();
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.waitForTimeout(300);
    assert(await getOverlaps() === '', '幅が狭い画面でも重ならない: ' + await getOverlaps());
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.waitForTimeout(300);
    const toastText = await page.$eval('#toast', el => el.textContent);
    assert(toastText === '共有リンクをコピーしました', 'トーストが出る: ' + toastText);
    let copiedLabel = await page.$eval('#shareLinkBtn', el => el.textContent);
    assert(copiedLabel === '✓コピーしました', 'ボタンが「✓ コピーしました」に変わる: ' + copiedLabel);
    await page.waitForTimeout(2200);
    copiedLabel = await page.$eval('#shareLinkBtn', el => el.textContent);
    assert(copiedLabel === '🔗リンクをコピー', '2秒後に「リンクをコピー」へ戻る: ' + copiedLabel);
    await page.evaluate(() => window.showShareDialog(1));
    await page.waitForTimeout(600);

    // ========================================
    // Test 3: 共同編集ON → オレンジバナーに変化
    // ========================================
    console.log('\n=== Test 3: 共同編集ONでオレンジバナー ===');
    await page.click('.share-toggle-slider--collab');
    await page.waitForTimeout(400);
    await page.click('#backupNoBtn'); // お守りバックアップは「いいえ」
    await page.waitForTimeout(800);

    const collabText = await page.$eval('#ownerShareBanner', el => el.textContent);
    assert(collabText.includes('共同編集できます'), 'バナー文言が共同編集を示す: ' + collabText);
    assert(await getTops() === topsBefore, '共同編集を始めても、画面の部品が動かない');
    const orangeBg = await page.$eval('#ownerShareBanner', el => getComputedStyle(el).backgroundColor);
    assert(orangeBg === 'rgba(253, 226, 200, 0.35)', '帯が薄いオレンジ: ' + orangeBg);

    // 共同編集中でも同じURLがコピーできる（共有ダイアログを閉じてから押す）
    await page.click('#shareCloseBtn');
    await page.waitForTimeout(200);
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await page.click('#shareLinkBtn');
    await page.waitForTimeout(300);
    clip = await page.evaluate(() => navigator.clipboard.readText());
    assert(clip === dialogUrl, '共同編集中でも同じ共有URLがコピーされる: ' + clip);
    await page.evaluate(() => window.showShareDialog(1));
    await page.waitForTimeout(600);

    // ========================================
    // Test 4: 旧仕様の「共同編集中」文字ラベルが存在しない
    // ========================================
    console.log('\n=== Test 4: 旧ラベルの廃止 ===');
    const oldLabel = await page.$('.collab-status-label');
    assert(!oldLabel, 'アバター下の「共同編集中」文字ラベルは表示されない');

    // ========================================
    // Test 5: 共有していないマップに切り替えるとバナーが消える
    // ========================================
    console.log('\n=== Test 5: マップ切替でバナー連動 ===');
    await page.click('#shareCloseBtn');
    await page.waitForTimeout(300);
    await page.evaluate(() => window.switchToMap(2));
    await page.waitForTimeout(800);

    banner = await page.$('#ownerShareBanner');
    assert(!banner, '共有OFFのマップに切替でバナーが消える');
    bodyMode = await page.$eval('body', el => el.classList.contains('owner-share-mode'));
    assert(!bodyMode, 'owner-share-mode クラスも外れる');

    // 共有中のマップに戻すとオレンジバナーが復活する
    await page.evaluate(() => window.switchToMap(1));
    await page.waitForTimeout(800);
    banner = await page.$('#ownerShareBanner');
    assert(!!banner, '共有中のマップに戻るとバナーが再表示される');
    const backBg = await page.$eval('#ownerShareBanner', el => getComputedStyle(el).backgroundColor);
    assert(backBg === 'rgba(253, 226, 200, 0.35)', '共同編集ONの状態（オレンジ）が維持される: ' + backBg);

    // ========================================
    // Test 6: 共有OFFでバナーが消える
    // ========================================
    console.log('\n=== Test 6: 共有OFFでバナー解除 ===');
    await page.evaluate(() => window.showShareDialog(1));
    await page.waitForTimeout(600);
    await page.click('#shareOverlay .share-toggle-row .share-toggle-slider'); // OFF
    await page.waitForTimeout(200);
    await page.click('#shareOffYesBtn');
    await page.waitForTimeout(800);

    banner = await page.$('#ownerShareBanner');
    assert(!banner, '共有OFFでバナーが消える');
    bodyMode = await page.$eval('body', el => el.classList.contains('owner-share-mode'));
    assert(!bodyMode, 'owner-share-mode クラスも外れる');
    assert(await getTops() === topsBefore, 'オフにしても、画面の部品が動かない');

    // ========================================
    // Summary
    // ========================================
    console.log('\n==================');
    console.log('Passed: ' + pass + '/' + (pass + fail));
    if (fail > 0) {
        console.log('FAILED: ' + fail);
        process.exit(1);
    }
    console.log('ALL TESTS PASSED ✅');
    await browser.close();
})();
