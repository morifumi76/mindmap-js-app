// お気に入りとフォルダの両方に出ているマップは、操作したほうの欄で名前を変えられる
const { chromium } = require('playwright');
const { BASE_URL } = require('./helpers');

const MAP_ID = 2;
const FAV = '#mapList .map-item[data-map-id="' + MAP_ID + '"][data-in-fav]';
const LIST = '#mapList .map-item[data-map-id="' + MAP_ID + '"]:not([data-in-fav])';
let pass = 0, fail = 0;
function assert(cond, msg) {
    if (cond) { pass++; console.log('  ✅ ' + msg); }
    else { fail++; console.log('  ❌ FAIL: ' + msg); }
}

function seed(page) {
    return page.evaluate(() => {
        const mk = (id, name, extra) => Object.assign({ id, name, type: 'page', folderId: null, order: id, createdAt: '', updatedAt: '' }, extra);
        const metas = [mk(1, 'ほかのマップ'), mk(2, '体制図', { folderId: 10, starred: true, starOrder: 1 }),
            { id: 10, name: '会社', type: 'folder', order: 0, parentFolderId: null }];
        localStorage.setItem('mindmap-meta', JSON.stringify(metas));
        [1, 2].forEach(id => localStorage.setItem('mindmap-data-' + id, JSON.stringify({ root: { id: 'root', text: 'M' + id, children: [] } })));
        localStorage.setItem('mindmap-id-counter', '10');
        localStorage.setItem('mindmap-last-active-id', '1');
        localStorage.setItem('mindmap-migrated-v4', '1');
    });
}

// 名前変更の始め方。Mac は Enter、それ以外は F2
const WAYS = {
    'ダブルクリック': (page, item) => page.dblclick(item + ' .map-item-name'),
    'キー': async (page, item) => {
        await page.click(item + ' .map-item-name');
        await page.waitForTimeout(200);
        await page.keyboard.press(process.platform === 'darwin' ? 'Enter' : 'F2');
    },
    'メニュー': async (page, item) => {
        await page.hover(item);
        await page.click(item + ' .map-item-menu-btn');
        await page.click('#ctxMenu.show [data-action="rename"]');
    }
};

(async () => {
    const browser = await chromium.launch();
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(BASE_URL);
    await page.waitForTimeout(600);
    await seed(page);
    await page.reload();
    await page.waitForSelector(FAV);
    let count = 0;
    for (const [way, start] of Object.entries(WAYS)) {
        for (const [place, item, other] of [['フォルダ', LIST, FAV], ['お気に入り', FAV, LIST]]) {
            await page.click('#mapList .map-item[data-map-id="1"]');
            await page.waitForTimeout(150);
            await start(page, item);
            await page.waitForTimeout(150);
            const here = await page.locator(item + ' .map-item-rename-input').count();
            const there = await page.locator(other + ' .map-item-rename-input').count();
            assert(here === 1 && there === 0, way + ': ' + place + '側で操作すると、そこが入力欄になる');
            const name = '体制図' + (++count);
            await page.fill('.map-item-rename-input', name);
            await page.keyboard.press('Enter');
            await page.waitForTimeout(150);
            const names = await Promise.all([FAV, LIST].map(sel => page.getAttribute(sel + ' .map-item-name', 'title')));
            assert(names.every(n => n === name), way + ': 確定すると両方の名前が変わる');
        }
    }
    await browser.close();
    console.log('\nPassed: ' + pass + '/' + (pass + fail));
    if (fail > 0) process.exit(1);
})();
