// クラウド版: 開いているマップの画面と、手元に保存された内容を合わせる。
//
// 手元の内容は、ほかのタブの編集や「最新の取り込み」で、画面の知らないうちに新しくなることがある。
// - 画面で編集していなければ、新しい内容を画面に取り込む
// - 画面でも編集していたら、画面の編集を別のマップに分ける（上書きしない）
import { getEditingText, startEditing } from '../editing.js';
import { saveState } from '../history.js';
import { appInitialized, updatePageTitle, updateUrlParam } from '../init.js';
import { findNode } from '../nodes.js';
import { selectNode } from '../selection.js';
import { pickNextPage } from '../sidebar-left/archive.js';
import { createNewMap, switchToMap } from '../sidebar-left/crud.js';
import { resetSidebarHistory } from '../sidebar-left/history-clipboard.js';
import { renderMapList } from '../sidebar-left/render.js';
import { clearSidebarSelection } from '../sidebar-left/selection.js';
import { mapDragState } from '../sidebar-left/state.js';
import {
    currentMapId,
    editingNodeId,
    lastSelectedNodeId,
    mindMapData,
    selectedNodeIds,
    setCurrentMapId,
    setEditingNodeId,
    setMindMapData,
    setSelectedRelationId,
    setUndoHistory,
    setUndoIndex
} from '../state.js';
import {
    findMetaById,
    getMetaList,
    getSavedData,
    hasUnsavedTree,
    isSharedReadonly,
    loadMapData,
    markMapOpened,
    setLastActiveId
} from '../storage.js';
import { showToast } from '../utils.js';
import { fingerprint } from './cloud-version.js';
import { isCollabActiveFor, renderPreservingEditing } from './collab-engine.js';
import { showConflictNotice } from './conflict-notice.js';
import { listColorKeys, readColorText } from './local-cache.js';
import { createLocalCopy } from './map-fork.js';

var RETRY_MS = 500;   // 操作中で取り込めないとき、次に試すまでの時間
var retryTimer = null;
var openMeta = null;  // 開いているマップの最後に分かっている名前・置き場所
var isPointerDown = false;
var isComposing = false;

// 本物の保存アダプターがある、自分のマップの画面か
function isOwnScreen() {
    return !!(window._supa && window._supa.refreshUserData) && !window._isReadOnly && !window._collabGuest && !isSharedReadonly();
}

// 中身が同じか。色などの付随情報（_ で始まる項目）は別に保存しているので比べない
function isSameTree(a, b) {
    if (!a || !b) return a === b;
    return fingerprint(stripExtras(a)) === fingerprint(stripExtras(b));
}

function stripExtras(data) {
    var result = {};
    Object.keys(data).forEach(function(key) { if (key.charAt(0) !== '_') result[key] = data[key]; });
    return result;
}

// ========================================
// 書き込む前の確認（storage.js の saveToLocalStorage から呼ばれる）
// ========================================

// 画面の編集を新しいマップに分け、画面もそちらへ移す（続けて編集できるように）。できなければ false
function splitScreenEdits() {
    var originalId = currentMapId;
    var copy;
    try {
        copy = createLocalCopy(originalId, mindMapData, openMeta);
    } catch(e) {
        console.error('[open-map] copy failed', e);
        showToast('⚠️ 保存できませんでした。この端末の保存容量が足りない可能性があります', 5000);
        return false;
    }
    moveScreenTo(copy.id);
    notifySplit(originalId, copy.id, copy.name);
    return true;
}

window._guardMapWrite = function(isTreeChanged) {
    if (!isOwnScreen() || isCollabActiveFor(currentMapId)) return true;
    var metaList = getMetaList();
    if (metaList.length === 0) return true;
    var meta = findMetaById(currentMapId);
    if (!meta) {
        // ほかの画面で削除された。編集していれば別のマップとして残す
        if (!isTreeChanged || window._supa.wasDeletedHere(currentMapId)) return false;
        return splitScreenEdits();
    }
    openMeta = meta;
    var saved = getSavedData();
    if (!isTreeChanged || !saved) return true;
    var stored = loadMapData(currentMapId);
    if (!stored || isSameTree(stored, saved) || isSameTree(stored, mindMapData)) return true;
    return splitScreenEdits();
};

// ========================================
// 画面を別のマップへ移す・お知らせ
// ========================================

// 表示中の内容や入力中の文字はそのままで、編集先だけを切り替える
function moveScreenTo(mapId) {
    setCurrentMapId(mapId);
    setLastActiveId(mapId);
    updateUrlParam(mapId);
    updatePageTitle();
    openMeta = findMetaById(mapId);
    clearSidebarSelection(); // 一覧で元のマップが選ばれたままにならないように
    refreshListSoon();
}

// 描画の途中から呼ばれることがあるので、一覧の描き直しはあとにまわす
function refreshListSoon() {
    setTimeout(function() { syncList(true); }, 0);
}

function notifySplit(originalId, copyId, copyName) {
    var isOnCopy = currentMapId === copyId;
    var targetId = isOnCopy ? originalId : copyId;
    var canOpen = !!findMetaById(targetId);
    showConflictNotice({
        copyName: copyName,
        openLabel: !canOpen ? 'わかりました' : isOnCopy ? '元のマップを開く' : '分けたマップを開く',
        onOpen: function() { if (findMetaById(targetId)) switchToMap(targetId); }
    });
}

// クラウドへ送る直前に食い違いが見つかり、手元の編集が別のマップに分けられた（map-upload.js）
window._onMapForked = function(info) {
    if (appInitialized && currentMapId === info.originalId) {
        var copied = loadMapData(info.copyId);
        if (isSameTree(copied, mindMapData)) {
            moveScreenTo(info.copyId);
            markMapOpened(copied);
        } else {
            syncOpenMap(true);
        }
    }
    notifySplit(info.originalId, info.copyId, info.copyName);
    if (appInitialized) refreshListSoon();
};

window._onMapContentReplaced = function(localId) {
    if (appInitialized && localId === currentMapId) syncOpenMap(true);
};

// ========================================
// 新しい内容を画面に取り込む
// ========================================

// 今、画面を描き直すと操作のじゃまになるか（ドラッグ中・日本語の変換中・メモの入力中など）
function isBusy() {
    if (isPointerDown || isComposing) return true;
    var active = document.activeElement;
    var canvas = document.getElementById('canvasContainer');
    return !editingNodeId && !!active && !!canvas && canvas.contains(active)
        && (active.isContentEditable || active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
}

// 入力中のノードで、まだ確定していない文字があるか
function hasDraft() {
    var node = editingNodeId && findNode(editingNodeId);
    return !!node && getEditingText() !== ((node.node.text || '').trim() || '空のノード');
}

function findTextIn(node, id) {
    if (node.id === id) return node.text;
    for (var i = 0; i < (node.children || []).length; i++) {
        var text = findTextIn(node.children[i], id);
        if (text !== null) return text;
    }
    return null;
}

// 入力中の文字を保ったまま取り込めるか（同じノードがあり、ほかの画面で書きかえられていない）
function canKeepDraft(data) {
    return findTextIn(data.root, editingNodeId) === findNode(editingNodeId).node.text;
}

function retryLater(force) {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function() { syncOpenMap(force); }, RETRY_MS);
}

function adopt(data) {
    var editId = editingNodeId;
    var keepDraft = hasDraft();
    if (!keepDraft) setEditingNodeId(null);
    setMindMapData(data);
    markMapOpened(data);
    setSelectedRelationId(null);
    Array.from(selectedNodeIds).forEach(function(id) { if (!findNode(id)) selectedNodeIds.delete(id); });
    // 取り込む前の状態に「元に戻す」と、ほかの画面の編集を消してしまうので、履歴は作り直す
    setUndoHistory([]);
    setUndoIndex(-1);
    saveState();
    renderPreservingEditing();
    if (selectedNodeIds.size === 0 || !findNode(lastSelectedNodeId)) selectNode('root');
    // 編集状態に入っていただけ（未入力）なら、新しい文字で編集状態に戻す
    if (!keepDraft && editId && findNode(editId)) startEditing(editId);
}

// 開いていたマップが、ほかの画面で削除された
function leaveDeletedMap() {
    if (hasDraft() || hasUnsavedTree()) { retryLater(false); return; } // 確定したら別のマップとして残る
    var next = pickNextPage(getMetaList());
    if (next) switchToMap(next.id);
    else createNewMap();
    showToast('開いていたマップがほかの画面で削除されたため、別のマップを開きました', 5000);
}

// force: 中身の木が同じでも描き直す（色が変わったとき）
export function syncOpenMap(force) {
    clearTimeout(retryTimer);
    if (!appInitialized || !currentMapId || !isOwnScreen() || isCollabActiveFor(currentMapId)) return;
    if (getMetaList().length === 0) return; // ログアウトした直後など
    if (isBusy()) { retryLater(force); return; }
    var meta = findMetaById(currentMapId);
    if (!meta) { leaveDeletedMap(); return; }
    openMeta = meta;
    var stored = loadMapData(currentMapId);
    if (!stored || hasUnsavedTree()) return;
    var isChanged = !isSameTree(stored, getSavedData());
    if (!isChanged && !force) return;
    if (hasDraft() && !canKeepDraft(stored)) { retryLater(force); return; }
    adopt(stored);
}

// ========================================
// 一覧の更新
// ========================================
var listRetryTimer = null;

// 一覧の見た目にかかわる部分だけを取り出す（更新日時だけの違いで描き直さないため）
export function getListText(metaList) {
    return JSON.stringify((metaList || getMetaList()).map(function(m) {
        return [m.id, m.type, m.name, m.folderId || m.parentFolderId || null, m.order || 0, !!m.archived,
            !!m.starred, m.starOrder || 0, !!m.isPublic, !!m.allowCollab];
    }));
}

export function syncList(isChanged) {
    if (!appInitialized || !isChanged) return;
    clearTimeout(listRetryTimer);
    // 名前の入力中・ドラッグ中に描き直すと、操作が途中で消えてしまう
    if (document.querySelector('.map-item-rename-input') || mapDragState.draggingId) {
        listRetryTimer = setTimeout(function() { syncList(true); }, RETRY_MS);
        return;
    }
    resetSidebarHistory();
    renderMapList();
    updatePageTitle();
}

// ほかのタブでの変更を、このタブの画面にも反映する
function parseList(text) {
    try { return JSON.parse(text) || []; } catch(e) { return []; }
}

window.addEventListener('storage', function(e) {
    if (!appInitialized || !isOwnScreen() || !e.key) return;
    if (e.key === 'mindmap-meta') {
        syncList(getListText(parseList(e.oldValue)) !== getListText(parseList(e.newValue)));
        if (!findMetaById(currentMapId)) syncOpenMap(false);
    } else if (e.key === 'mindmap-data-' + currentMapId) {
        syncOpenMap(false);
    } else if (listColorKeys(currentMapId).indexOf(e.key) !== -1) {
        syncOpenMap(true);
    }
});

export function readOpenColors() {
    return currentMapId ? readColorText(currentMapId) : '';
}

document.addEventListener('pointerdown', function() { isPointerDown = true; }, true);
['pointerup', 'pointercancel', 'dragend'].forEach(function(type) {
    document.addEventListener(type, function() { isPointerDown = false; }, true);
});
window.addEventListener('blur', function() { isPointerDown = false; });
document.addEventListener('compositionstart', function() { isComposing = true; }, true);
document.addEventListener('compositionend', function() { isComposing = false; }, true);
