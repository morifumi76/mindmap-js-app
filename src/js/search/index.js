// 検索: 検索欄の操作と、一覧 ⇔ 検索結果の切り替え
import { finishEditing } from '../editing.js';
import { openLeftSidebar } from '../sidebar-left/panel.js';
import { LEFT_SIDEBAR_DEFAULT, LEFT_SIDEBAR_KEY, sbState } from '../sidebar-left/state.js';
import { editingNodeId } from '../state.js';
import { isSharedReadonly } from '../storage.js';
import { isImeRelatedKey, showToast } from '../utils.js';
import { jumpToNode } from './jump.js';
import { parseTerms, searchMaps } from './model.js';
import { renderResults } from './view.js';

export var SEARCH_INPUT_ID = 'mapSearchInput';

var includeArchived = false;
var isActive = false;
var mapOrder = []; // 表示中のマップの並び。開くたびに更新日時で並びが変わるのを防ぐ

function byId(id) { return document.getElementById(id); }

// 同じ言葉のまま更新するときは、見ていた並びを保つ
function keepOrder(maps) {
    var rank = function(m) {
        var i = mapOrder.indexOf(m.id);
        return i === -1 ? mapOrder.length : i;
    };
    maps.sort(function(a, b) { return rank(a) - rank(b); });
}

function update(isRefresh) {
    var terms = parseTerms(byId(SEARCH_INPUT_ID).value);
    var box = byId('searchResults');
    isActive = terms.length > 0;
    byId('mapSearchClear').hidden = byId(SEARCH_INPUT_ID).value === '';
    byId('mapList').hidden = isActive;
    box.hidden = !isActive;
    if (!isActive) { box.textContent = ''; mapOrder = []; return; }

    var result = searchMaps(terms, includeArchived);
    if (isRefresh) keepOrder(result.maps);
    mapOrder = result.maps.map(function(m) { return m.id; });
    var scrollTop = isRefresh ? box.scrollTop : 0;
    renderResults(box, result, {
        terms: terms,
        includeArchived: includeArchived,
        onPick: pickResult,
        onToggleArchived: function(checked) {
            includeArchived = checked;
            update(true);
            byId('searchIncludeArchived').focus();
        }
    });
    box.scrollTop = scrollTop;
}

function pickResult(mapId, nodeId) {
    var found = jumpToNode(mapId, nodeId);
    update(true);
    if (!found) showToast('見つかりませんでした。検索結果を更新しました');
}

// マップの一覧が変わったとき（切り替え・名前変更・同期など）に、結果も合わせて更新する
export function refreshSearch() {
    if (isActive) update(true);
}

export function clearSearch() {
    byId(SEARCH_INPUT_ID).value = '';
    includeArchived = false;
    update(false);
}

function focusSearch() {
    if (editingNodeId) finishEditing();
    if (!sbState.isOpen) {
        openLeftSidebar(LEFT_SIDEBAR_DEFAULT);
        try { localStorage.setItem(LEFT_SIDEBAR_KEY, LEFT_SIDEBAR_DEFAULT); } catch(e) {}
    }
    byId(SEARCH_INPUT_ID).focus();
    byId(SEARCH_INPUT_ID).select();
}

// Cmd+Option+F（Windows は Ctrl+Alt+F）。Option 併用で e.key が変わるため物理キーで判定する
function isSearchShortcut(e) {
    var cmd = /Mac/.test(navigator.platform) ? e.metaKey : e.ctrlKey;
    return cmd && e.altKey && !e.shiftKey && e.code === 'KeyF';
}

function onDocumentKeyDown(e) {
    if (!isSearchShortcut(e) || isSharedReadonly()) return;
    // リンク設定・共有の確認など、ほかの画面が手前に出ているときは動かさない
    var active = document.activeElement;
    if (active && active.closest('[role="dialog"], [class*="overlay"], [class*="modal"]')) return;
    e.preventDefault();
    e.stopPropagation();
    focusSearch();
}

// 検索欄 → 結果の順に、操作先を1つ動かす。端では反対側へ回る
function moveFocus(selector, step) {
    var items = [byId(SEARCH_INPUT_ID)].concat(Array.from(byId('searchResults').querySelectorAll(selector)));
    var at = Math.max(items.indexOf(document.activeElement), 0);
    items[(at + step + items.length) % items.length].focus();
}

// 結果が出ている間のキー操作: 矢印で結果を選び、Enter で開く。検索欄での Enter は最初の一致を選ぶだけにする
// （すぐ開くと、続けて押した Enter でマップにノードが増えてしまうため）。
// Tab は検索の中だけを回る（外へ出ると、次の Tab でマップにノードが増えてしまうため）
function onResultKeyDown(e) {
    if (!isActive || isImeRelatedKey(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        moveFocus('.search-map, .search-node', e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Tab') {
        moveFocus('button, input', e.shiftKey ? -1 : 1);
    } else if (e.key === 'Enter' && e.target.id === SEARCH_INPUT_ID) {
        var firstMark = byId('searchResults').querySelector('mark');
        if (firstMark) firstMark.closest('button').focus();
    } else {
        return;
    }
    e.preventDefault();
    e.stopPropagation();
}

// 検索欄・検索結果の中での Esc。変換中の Esc は変換の取り消しなので何もしない
function onSearchKeyDown(e) {
    if (e.key !== 'Escape' || isImeRelatedKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    clearSearch();
    byId(SEARCH_INPUT_ID).blur();
}

// 結果を開いたあと（操作先がノードにあるとき）の Esc
function onIdleEscape(e) {
    if (e.key !== 'Escape' || !isActive || editingNodeId || e.defaultPrevented) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    clearSearch();
}

export function initSearch() {
    var input = byId(SEARCH_INPUT_ID);
    var results = byId('searchResults');
    input.addEventListener('input', function() { update(false); });
    // 一覧の矢印・削除キー操作が、見えていない一覧に効かないようにする
    input.addEventListener('focus', function() {
        window.sidebarNavigationMode = false;
        refreshSearch();
    });
    results.addEventListener('mousedown', function() { window.sidebarNavigationMode = false; });
    [input, results].forEach(function(el) {
        el.addEventListener('keydown', onSearchKeyDown);
        el.addEventListener('keydown', onResultKeyDown);
    });
    byId('mapSearchClear').addEventListener('click', function() {
        clearSearch();
        input.focus();
    });
    document.addEventListener('keydown', onDocumentKeyDown, true);
    document.addEventListener('keydown', onIdleEscape);
}
