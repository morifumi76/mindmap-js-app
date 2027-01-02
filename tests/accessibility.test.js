// 使いやすさのテスト: 見出しのキー操作・狭い画面でのボタンの重なり・文字の濃さ・読み上げ用の名前
const { chromium } = require('playwright');
const { BASE_URL, CLOUD_URL } = require('./helpers');

const MIN_TEXT_CONTRAST = 4.5; // 小さい文字の読みやすさの目安（WCAG AA）
let pass = 0, fail = 0;
function assert(cond, msg) {
    if (cond) { pass++; console.log('  ✅ ' + msg); }
    else { fail++; console.log('  ❌ FAIL: ' + msg); }
}

function seed(page) {
    return page.evaluate(() => {
        const mk = (id, name, extra) => Object.assign({ id, name, type: 'page', folderId: null, order: id,
            createdAt: '', updatedAt: '2026-01-0' + id }, extra);
        const metas = [mk(1, 'マップ1'), mk(2, 'マップ2'), mk(3, 'しまった1', { archived: true }), mk(4, 'しまった2', { archived: true })];
        localStorage.setItem('mindmap-meta', JSON.stringify(metas));
        metas.forEach(m => localStorage.setItem('mindmap-data-' + m.id,
            JSON.stringify({ root: { id: 'root', text: m.name, children: [] } })));
        localStorage.setItem('mindmap-id-counter', '10');
        localStorage.setItem('mindmap-last-active-id', '1');
        localStorage.setItem('mindmap-migrated-v4', '1');
        localStorage.removeItem('mindmap-archive-open');
        localStorage.setItem('mindmap-pending-sync', '{}');
    });
}

async function open(browser, url) {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 800 } })).newPage();
    page.on('dialog', d => d.accept());
    await page.goto(url);
    await page.waitForTimeout(800);
    if (url === CLOUD_URL) {
        await page.fill('#loginEmail', 'test@example.com');
        await page.fill('#loginPassword', 'test1234');
        await page.click('#loginBtn');
        await page.waitForTimeout(1200);
    }
    await seed(page);
    await page.goto(url.split('?')[0]);
    await page.waitForSelector('.node', { state: 'attached' });
    await page.waitForTimeout(600);
    return page;
}

async function testHeaderKeys(page) {
    console.log('\n=== アーカイブの見出しのキー操作 ===');
    const press = async key => { await page.keyboard.press(key); await page.waitForTimeout(200); };
    const focused = () => page.evaluate(() => document.activeElement.id);
    const expanded = () => page.getAttribute('#archiveHeader', 'aria-expanded');
    const state = () => page.evaluate(() => window.getCurrentMapId() + '/' + document.querySelectorAll('.node').length +
        '/' + JSON.parse(localStorage.getItem('mindmap-meta')).length);
    await page.click('#mapList .map-item[data-map-id="1"]');
    await press('ArrowDown');
    assert((await state()).startsWith('2/'), '↓ で次のマップに移る');
    await press('ArrowDown');
    assert(await focused() === 'archiveHeader', '最後のマップで ↓ を押すとアーカイブの見出しに移る');
    const before = await state();
    await press('Enter');
    assert(await expanded() === 'true' && await focused() === 'archiveHeader', 'Enter で開き、見出しにとどまる');
    await press('Meta+Backspace');
    await press('Delete');
    await press('Tab');
    await page.focus('#archiveHeader');
    assert(await state() === before, '見出しにいる間のキーで、マップやノードは増減しない');
    await press(' ');
    assert(await expanded() === 'false', 'スペースで閉じる');
    await press('ArrowRight');
    assert(await expanded() === 'true', '→ で開く');
    await press('ArrowDown');
    const archivedId = (await state()).split('/')[0];
    assert(['3', '4'].includes(archivedId), '↓ でアーカイブの中のマップに移る: ' + archivedId);
    await press('ArrowUp');
    assert(await focused() === 'archiveHeader', '↑ で見出しに戻る');
    await press('ArrowUp');
    assert((await state()).startsWith('2/') && await focused() !== 'archiveHeader', '↑ で上のマップに戻る');
    await page.click('#privHeader');
    assert(await page.getAttribute('#privHeader', 'aria-expanded') === 'false' && await focused() !== 'privHeader',
        'マウスで押したときは、キー操作を見出しに残さない');
    await page.click('#privHeader');
    await page.focus('#archiveHeader');
    await page.click('.node.root');
    assert(await focused() !== 'archiveHeader', 'ノードを押すと、見出しから離れる');
}

async function testNarrow(page, label) {
    console.log('\n=== 狭い画面でのボタンの重なり（' + label + '） ===');
    for (const width of [1400, 1200, 1060, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(150);
        const overlaps = await page.evaluate(() => {
            const rects = ['#canvasFloatBtns', '#canvasStarBtn', '#shareMenuBtn'].map(sel => {
                const el = document.querySelector(sel);
                return el && el.offsetWidth ? { sel, r: el.getBoundingClientRect() } : null;
            }).filter(Boolean);
            return rects.flatMap((a, i) => rects.slice(i + 1).filter(b => a.r.left < b.r.right && b.r.left < a.r.right &&
                a.r.top < b.r.bottom && b.r.top < a.r.bottom).map(b => a.sel + '×' + b.sel)).join(' ');
        });
        assert(overlaps === '', '幅' + width + 'pxで重ならない ' + overlaps);
    }
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.waitForTimeout(150);
    assert(await page.$eval('#canvasStarBtn', el => el.getBoundingClientRect().top) === 12, '広げると星ボタンは元の位置に戻る');
}

// 背景（親をたどって最初の不透明な色）と文字色の明るさの差を調べる
function findFaintText(page) {
    return page.evaluate(min => {
        const rgb = c => c.match(/[\d.]+/g).map(Number);
        const lum = c => c.slice(0, 3).map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const bgOf = el => {
            for (let e = el; e; e = e.parentElement) {
                const c = rgb(getComputedStyle(e).backgroundColor);
                if (c.length === 3 || c[3] === 1) return c;
            }
            return [255, 255, 255];
        };
        return ['.left-sidebar-header-label', '.left-sidebar-sort-label', '.left-sidebar-new-btn', '.map-section-header',
            '.footer-info-link', '.footer-version', '.sidebar-header-label', '.share-menu-item-desc'].filter(sel => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(bgOf(el))].sort((x, y) => y - x);
            return (a + 0.05) / (b + 0.05) < min;
        }).join(' ');
    }, MIN_TEXT_CONTRAST);
}

async function testNames(page, label) {
    console.log('\n=== 文字の濃さ・読み上げ用の名前（' + label + '） ===');
    const faint = await findFaintText(page);
    assert(faint === '', '薄すぎる文字がない ' + faint);
    const nameless = await page.evaluate(() => Array.from(document.querySelectorAll('button, input, textarea'))
        .filter(el => !el.getAttribute('aria-label') && !el.title && !(el.labels && el.labels.length && el.labels[0].textContent.trim()) &&
            !/[\p{L}]/u.test(el.textContent)).map(el => el.id || el.className).join(' '));
    assert(nameless === '', '名前のないボタンや入力欄がない ' + nameless);
    const broken = await page.evaluate(() => Array.from(document.querySelectorAll('[aria-labelledby]'))
        .filter(el => !document.getElementById(el.getAttribute('aria-labelledby'))).length);
    assert(broken === 0, '画面の名前が正しく結び付いている');
    assert(await page.getAttribute('#toast', 'role') === 'status', 'お知らせが読み上げられる');
}

(async () => {
    const browser = await chromium.launch();
    for (const [label, url] of [['ローカル版', BASE_URL], ['クラウド版', CLOUD_URL]]) {
        const page = await open(browser, url);
        if (label === 'ローカル版') await testHeaderKeys(page);
        await testNarrow(page, label);
        await testNames(page, label);
        await page.close();
    }
    await browser.close();
    console.log('\nPassed: ' + pass + '/' + (pass + fail));
    if (fail > 0) process.exit(1);
})();
