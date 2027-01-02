// 全マップの検索（部分一致・表記ゆれ・絞り込み・移動・アーカイブ・キー操作）のテスト
const { chromium } = require('playwright');
const { BASE_URL, CLOUD_URL, CMD } = require('./helpers');

let pass = 0, fail = 0;
function assert(cond, msg) {
    if (cond) { pass++; console.log('  ✅ ' + msg); }
    else { fail++; console.log('  ❌ FAIL: ' + msg); }
}

const WAIT_MS = 300;
const INPUT = '#mapSearchInput';
const SHORTCUT = CMD + '+Alt+KeyF';

// 1: 開いているマップ / 2: フォルダの中（深い枝は閉じてある） / 3: アーカイブ済み / 4: 名前だけ一致 / 5: 特殊な文字
function seed(page) {
    return page.evaluate(() => {
        const n = (id, text, children) => ({ id, text, children: children || [] });
        const maps = [
            [{ id: 1, name: '企画メモ' }, [n('a1', '進め方', [n('a2', '初回見積の作成')]), n('a3', '見積 ABC社')]],
            [{ id: 2, name: '定例会', folderId: 11 }, [n('b1', '宿題', [n('b2', '至急', [n('b3', '見積書を送る')])]),
                ...Array.from({ length: 30 }, (_, i) => n('f' + i, '項目' + i))]],
            [{ id: 3, name: '古い案件', archived: true }, [n('c1', '見積の控え')]],
            [{ id: 4, name: '見積一覧' }, [n('d1', '別の話')]],
            [{ id: 5, name: '文字' }, [n('e1', '<b>太字</b>タグ'), n('e2', 'ＡＢＣ商事'), n('e3', 'ｶﾞｲﾄﾞ'), n('e4', '見\u200b出し')]],
        ];
        const meta = maps.map(([m], i) => Object.assign({ type: 'page', folderId: null, order: i, createdAt: '',
            updatedAt: '2026-01-0' + (9 - i) }, m));
        meta.push({ id: 10, name: '顧客', type: 'folder', order: 0, parentFolderId: null },
            { id: 11, name: 'TP', type: 'folder', order: 0, parentFolderId: 10 });
        localStorage.setItem('mindmap-meta', JSON.stringify(meta));
        maps.forEach(([m, children]) => localStorage.setItem('mindmap-data-' + m.id,
            JSON.stringify({ root: n('root', m.name, children) })));
        localStorage.setItem('mindmap-node-collapse-2', JSON.stringify({ b1: true, b2: true }));
        localStorage.setItem('mindmap-id-counter', '40');
        localStorage.setItem('mindmap-last-active-id', '1');
        localStorage.setItem('mindmap-migrated-v4', '1');
        localStorage.setItem('mindmap-pending-sync', '{}');
    });
}

function helpers(page) {
    const h = {
        wait: () => page.waitForTimeout(WAIT_MS),
        search: async (text) => { await page.fill(INPUT, text); await h.wait(); },
        nodes: () => page.$$eval('.search-node', els => els.map(e => e.dataset.nodeId).join(',')),
        maps: () => page.$$eval('.search-map', els => els.map(e => e.dataset.mapId).join(',')),
        count: () => page.$eval('.search-count', e => e.textContent),
        marks: () => page.$$eval('.search-results mark', els => els.map(e => e.textContent).join(',')),
        visible: sel => page.isVisible(sel),
        current: () => page.evaluate(() => window.getCurrentMapId()),
        selected: () => page.evaluate(() => Array.from(window.getSelectedNodeIds()).join(',')),
        focused: () => page.evaluate(() => document.activeElement.id),
        nodeCount: () => page.evaluate(() => JSON.stringify(window.getMindMapData()).split('"id"').length - 1),
        pick: async (id) => { await page.click('.search-node[data-node-id="' + id + '"]'); await h.wait(); },
    };
    return h;
}

async function open(browser, url) {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    await page.goto(url);
    await page.waitForTimeout(800);
    if (url === CLOUD_URL) {
        await page.fill('#loginEmail', 'test@example.com');
        await page.fill('#loginPassword', 'test1234');
        await page.click('#loginBtn');
        await page.waitForTimeout(1200);
    }
    await seed(page);
    await page.goto(url);
    await page.waitForSelector('.node', { state: 'attached' });
    await page.waitForTimeout(700);
    return page;
}

async function testFind(page, h) {
    console.log('\n=== Test 1: 部分一致と結果の表示 ===');
    await h.search('見積');
    assert(!await h.visible('#mapList') && await h.visible('#searchResults'), '一覧が検索結果に変わる');
    assert(await h.nodes() === 'a2,a3,b3', '全マップのノードから見つかる');
    assert(await h.maps() === '1,2,4', 'マップ名だけの一致も出る');
    assert(await h.count() === '4件（3マップ）', '件数が出る');
    assert(await h.marks() === '見積,見積,見積,見積', '該当の文字に色が付く');
    const row = await page.$eval('[data-node-id="b3"]', e => e.textContent);
    assert(row === '宿題 › 至急 › 見積書を送る', '親ノードが一緒に出る');
    assert((await page.$eval('.search-map[data-map-id="2"]', e => e.textContent)).includes('顧客 / TP'), 'フォルダの場所が出る');

    console.log('\n=== Test 2: 表記ゆれ・絞り込み・特殊な文字 ===');
    await h.search('abc');
    assert(await h.nodes() === 'a3,e2' && await h.marks() === 'ABC,ＡＢＣ', '大文字小文字・全角半角を区別しない');
    await h.search('ガイド');
    assert(await h.nodes() === 'e3' && await h.marks() === 'ｶﾞｲﾄﾞ', '半角カナの濁点もまとめて一致する');
    await h.search('見積　abc');
    assert(await h.nodes() === 'a3', '空白（全角も可）で両方を含むものに絞れる');
    await h.search('<b>');
    assert(await h.nodes() === 'e1' && !await page.$('.search-node b'), 'タグはただの文字として扱う');
    await h.search('見出し');
    assert(await h.nodes() === 'e4', '見えない文字が混ざっていても見つかる');
    await h.search('存在しない言葉');
    assert(await h.count() === '見つかりませんでした', '無いときの表示');
    await h.search('  ');
    assert(await h.visible('#mapList'), '空白だけなら一覧のまま');

    console.log('\n=== Test 3: アーカイブ ===');
    await h.search('見積');
    assert(await page.textContent('.search-archive-hint') === 'アーカイブに1件あります', 'アーカイブにある件数を知らせる');
    await page.click('.search-archive-toggle');
    await h.wait();
    assert(await h.nodes() === 'a2,a3,b3,c1', 'チェックを入れると含める');
    await page.click('.search-archive-toggle');
    await h.wait();
    assert(await h.nodes() === 'a2,a3,b3', 'チェックを外すと除く');
    await page.click('.search-archive-hint');
    await h.wait();
    assert(await h.nodes() === 'a2,a3,b3,c1', '「アーカイブに○件あります」を押しても含められる');
    await page.click('.search-archive-toggle');
}

async function testJump(page, h) {
    console.log('\n=== Test 4: 結果を選んで移動 ===');
    await h.pick('b3');
    assert(await h.current() === 2 && await h.selected() === 'b3', 'マップが開き、ノードが選択される');
    const offset = await page.evaluate(() => {
        const mid = r => [r.left + r.width / 2, r.top + r.height / 2];
        const n = mid(document.querySelector('.node[data-id="b3"]').getBoundingClientRect());
        const c = mid(document.getElementById('canvasContainer').getBoundingClientRect());
        return Math.max(Math.abs(n[0] - c[0]), Math.abs(n[1] - c[1]));
    });
    assert(offset < 2, '閉じた枝が開き、画面の中央に出る（ずれ ' + offset.toFixed(1) + 'px）');
    assert(await h.visible('#searchResults') && await h.maps() === '1,2,4', '結果は同じ並びのまま残る');
    await h.pick('a2');
    assert(await h.current() === 1 && await h.maps() === '1,2,4', '続けて別の結果へ移っても並びが変わらない');
    await page.keyboard.press('Escape');
    await h.wait();
    assert(await h.visible('#mapList') && await page.inputValue(INPUT) === '', '開いたあとの Esc で一覧に戻る');

    console.log('\n=== Test 5: 編集した内容 ===');
    await page.dblclick('.node[data-id="a3"]');
    await page.keyboard.press(CMD + '+A');
    await page.keyboard.type('請求の件');
    await page.keyboard.press(SHORTCUT);
    await h.wait();
    assert(await h.focused() === 'mapSearchInput', '編集中でもショートカットで検索欄に移る');
    await page.keyboard.type('請求');
    await h.wait();
    assert(await h.nodes() === 'a3', '直前に編集した内容も見つかる');
}

async function testPickByKeys(page, h) {
    console.log('\n=== Test 5b: キーで結果を選ぶ ===');
    const before = await h.nodeCount();
    const at = () => page.evaluate(() => { const e = document.activeElement; return e.id || e.dataset.mapId + ':' + e.dataset.nodeId; });
    await h.search('見積');
    await page.focus(INPUT);
    await page.keyboard.press('ArrowDown');
    assert(await at() === '1:root', '下矢印で最初の結果へ移る');
    await page.keyboard.press('ArrowUp');
    assert(await at() === 'mapSearchInput', '上矢印で検索欄に戻る');
    await page.keyboard.press('Enter');
    assert(await at() === '1:a2', '検索欄の Enter で最初の一致を選ぶ');
    for (let i = 0; i < 20; i++) await page.keyboard.press('Tab');
    assert(await page.evaluate(() => !!document.activeElement.closest('.map-search, #searchResults')), 'Tab を続けて押しても検索の外へ出ない');
    await page.focus('.search-node[data-node-id="b3"]');
    await page.keyboard.press('Enter');
    await h.wait();
    assert(await h.current() === 2 && await h.selected() === 'b3', 'Enter で開ける');
    assert(await h.nodeCount() > 0, 'マップが表示されている');
    await h.pick('a2');
    assert(await h.nodeCount() === before, 'ノードは増えていない');

    console.log('\n=== Test 5c: 長い文章でも一致した文字が見える ===');
    await page.evaluate(() => {
        const long = 'あいうえお'.repeat(12);
        const n = (id, text, children) => ({ id, text, children: children || [] });
        localStorage.setItem('mindmap-data-4', JSON.stringify({ root: n('root', '見積一覧',
            [n('p1', long, [n('p2', long, [n('p3', long, [n('p4', long + '目印' + long + '合図' + long)])])])]) }));
    });
    await h.search('目印 合図');
    const shown = await page.$$eval('.search-node[data-node-id="p4"] mark', marks => marks.map(m => {
        const r = m.getBoundingClientRect(), box = m.closest('.search-node-text').getBoundingClientRect();
        return m.textContent + (r.top >= box.top - 1 && r.bottom <= box.bottom + 1);
    }).join(','));
    assert(shown === '目印true,合図true', '離れた2つの言葉がどちらも見える: ' + shown);
    await h.search('');
}

async function testKeys(page, h) {
    console.log('\n=== Test 6: 検索欄のキー操作がマップに影響しない ===');
    const before = await h.nodeCount();
    const mapsBefore = await page.evaluate(() => window.getMetaList().length);
    await h.search('');
    await page.click('#mapList .map-item[data-map-id="4"]');
    await h.wait();
    await page.click('#mapList .map-item[data-map-id="1"]');
    await page.click(INPUT);
    await page.keyboard.type('見積x');
    for (const key of ['Backspace', 'Enter', 'Tab', 'Delete', 'ArrowDown', CMD + '+Backspace']) await page.keyboard.press(key);
    await h.wait();
    assert(await h.nodeCount() === before, 'ノードが増えたり消えたりしない');
    assert(await page.evaluate(() => window.getMetaList().length) === mapsBefore, 'マップが消えない');
    assert(await h.current() === 1, '矢印キーでマップが切り替わらない');

    await h.search('見積');
    await page.focus(INPUT);
    await page.keyboard.press('Escape');
    await h.wait();
    assert(await h.visible('#mapList'), '検索欄の Esc で一覧に戻る');
    await h.search('見積');
    await page.click('#mapSearchClear');
    assert(await h.visible('#mapList') && !await h.visible('#mapSearchClear'), '✕ で一覧に戻る');

    await h.search('見積');
    await page.click('#newMapBtn');
    await h.wait();
    assert(await h.visible('#mapList') && await page.inputValue(INPUT) === '', '検索中に新規作成すると一覧に戻る');

    await page.keyboard.press('Escape');
    await page.click('#leftSidebarToggle');
    await page.keyboard.press(SHORTCUT);
    await h.wait();
    assert(await h.visible(INPUT) && await h.focused() === 'mapSearchInput', '一覧を閉じていてもショートカットで開く');
}

async function testMany(page, h) {
    console.log('\n=== Test 7: 件数が多いとき ===');
    await page.evaluate(() => {
        const children = Array.from({ length: 5000 }, (_, i) => ({ id: 'm' + i, text: '大量' + i, children: [] }));
        localStorage.setItem('mindmap-data-4', JSON.stringify({ root: { id: 'root', text: '見積一覧', children } }));
    });
    const ms = await page.evaluate((sel) => {
        const input = document.querySelector(sel);
        const t = performance.now();
        input.value = '大量';
        input.dispatchEvent(new Event('input'));
        return performance.now() - t;
    }, INPUT);
    assert(await h.count() === '5000件（1マップ）', '件数は全部数える');
    assert((await page.$$('.search-node')).length === 200, '表示は200件まで');
    assert((await page.textContent('.search-more')).includes('ほか4800件'), '残りの件数を知らせる');
    assert(ms < 1000, '1秒以内に出る（' + ms.toFixed(0) + 'ms）');
}

(async () => {
    const browser = await chromium.launch();
    for (const [label, url] of [['ローカル版', BASE_URL], ['クラウド版', CLOUD_URL]]) {
        console.log('\n######## ' + label);
        const page = await open(browser, url);
        const h = helpers(page);
        await testFind(page, h);
        if (process.env.SHOT_DIR) { await h.search('見積'); await page.screenshot({ path: process.env.SHOT_DIR + '/search-' + label + '.png' }); }
        await testJump(page, h);
        await testPickByKeys(page, h);
        await testKeys(page, h);
        await testMany(page, h);
        assert(page.errors.length === 0, '画面のエラーが出ていない ' + page.errors.join(' / '));
    }
    await browser.close();
    console.log('\n==================\nPassed: ' + pass + '/' + (pass + fail));
    process.exit(fail > 0 ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
