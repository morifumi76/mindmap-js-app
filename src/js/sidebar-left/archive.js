// 左サイドバー: マップのアーカイブ（一覧から隠してしまっておく）と復元
// アーカイブしても folderId・starred は変えないので、戻すと元のフォルダ・お気に入りに復帰する
import { currentMapId } from '../state.js';
import { findMetaById, getMetaList, saveMetaList } from '../storage.js';
import { showToast } from '../utils.js';
import { trackStateWrite } from './cloud-sync.js';
import { switchToMap } from './crud.js';
import { renderMapList } from './render.js';
import { clearSidebarSelection } from './selection.js';
import { sidebarSelectedIds } from './state.js';

var UNDO_TOAST_MS = 8000; // 「元に戻す」を押せる時間

var MISSING_COLUMN_CODES = ['42703', 'PGRST204']; // データベースに archived 列が無いときのエラー

// 失敗の理由に合わせた案内文（準備不足を通信の問題と取り違えないようにする）
function getFailureMessage(prefix, err) {
    var isNotReady = err && MISSING_COLUMN_CODES.indexOf(err.code) !== -1;
    if (isNotReady) return prefix + '（データベースの準備がまだです）';
    return prefix + (navigator.onLine ? '。時間をおいてもう一度お試しください' : '。通信状態を確認してください');
}

function isPage(meta) {
    return meta.type === 'page';
}

// フォルダ配下（サブフォルダ含む）のページを集める
export function getPagesInFolder(metaList, folderId) {
    var result = [];
    metaList.forEach(function(m) {
        if (isPage(m) && m.folderId === folderId) result.push(m);
        else if (m.type === 'folder' && m.parentFolderId === folderId) {
            result = result.concat(getPagesInFolder(metaList, m.id));
        }
    });
    return result;
}

// 「⋯」を押した項目に対する操作対象のページを返す。
// 複数選択中の項目なら選択全体が対象。フォルダは中のページに展開する
export function getArchiveTargets(targetId, archived) {
    var metaList = getMetaList();
    var isMulti = sidebarSelectedIds.size > 1 && sidebarSelectedIds.has(String(targetId));
    var targets = [];
    metaList.forEach(function(m) {
        var picked = isMulti ? sidebarSelectedIds.has(String(m.id)) : String(m.id) === String(targetId);
        if (picked) targets = targets.concat(isPage(m) ? [m] : getPagesInFolder(metaList, m.id));
    });
    // フォルダとその中のページを両方選んでいるときの重複を除く
    return targets.filter(function(m, i) {
        return !!m.archived === !archived && targets.indexOf(m) === i;
    }).map(function(m) { return m.id; });
}

// 開いていたマップが一覧から消えるときに、代わりに開くマップを選ぶ（使用中のものを優先）
export function pickNextPage(metaList) {
    var pages = metaList.filter(isPage);
    var active = pages.filter(function(m) { return !m.archived; });
    var candidates = active.length > 0 ? active : pages;
    candidates.sort(function(a, b) { return (b.updatedAt || '').localeCompare(a.updatedAt || ''); });
    return candidates[0] || null;
}

function setLocalArchived(ids, archived) {
    var metaList = getMetaList();
    metaList.forEach(function(m) {
        if (ids.indexOf(m.id) !== -1) m.archived = archived;
    });
    saveMetaList(metaList);
}

// 手元に反映してからクラウドへ保存する。保存に失敗したら手元も元に戻す
function applyArchived(ids, archived) {
    setLocalArchived(ids, archived);
    clearSidebarSelection();
    renderMapList();
    if (!window._supa) return Promise.resolve();
    var flushed = window._supaFlushSync ? window._supaFlushSync() : Promise.resolve();
    return trackStateWrite(flushed.then(function() {
        return window._supa.setMapsArchived(ids, archived);
    }).catch(function(err) {
        setLocalArchived(ids, !archived);
        renderMapList();
        throw err;
    }));
}

// 通知に出す呼び方（1件なら名前、複数なら件数）
function describeMaps(ids) {
    var meta = ids.length === 1 ? findMetaById(ids[0]) : null;
    return meta ? '「' + meta.name + '」' : ids.length + '件';
}

// note: 通知に付け足す案内
export function restoreMaps(ids, note) {
    if (ids.length === 0) return Promise.resolve();
    return applyArchived(ids, false).then(function() {
        showToast('📤 ' + describeMaps(ids) + 'を元の場所に戻しました' + (note || ''), note ? 5000 : undefined);
    }).catch(function(err) {
        console.error('[archive] restore failed', err);
        showToast(getFailureMessage('⚠️ 元に戻せませんでした', err), 4000);
    });
}

// 共有中のマップが含まれるときは、共有をどうするか確認する（クラウド版のみ）。
// 戻り値: { ok: 続けるか, isStopped: 共有をオフにしたか }
function settleSharing(ids) {
    var sharedIds = ids.filter(function(id) {
        var meta = findMetaById(id);
        return meta && meta.isPublic;
    });
    if (sharedIds.length === 0 || !window._archiveSharing) return Promise.resolve({ ok: true });
    return window._archiveSharing.confirm(sharedIds.length).then(function(choice) {
        if (choice === 'cancel') return { ok: false };
        if (choice === 'keep') return { ok: true };
        return sharedIds.reduce(function(chain, id) {
            return chain.then(function() { return window._archiveSharing.stop(id); });
        }, Promise.resolve()).then(function() { return { ok: true, isStopped: true }; });
    });
}

export function archiveMaps(ids) {
    if (ids.length === 0) return Promise.resolve();
    var hasRemaining = getMetaList().some(function(m) {
        return isPage(m) && !m.archived && ids.indexOf(m.id) === -1;
    });
    if (!hasRemaining) {
        showToast('⚠️ すべてのマップはアーカイブできません（1つは残してください）', 4000);
        return Promise.resolve();
    }
    return settleSharing(ids).then(function(sharing) {
        if (!sharing.ok) return;
        return applyArchived(ids, true).then(function() {
            // 開いているマップをしまったら、使用中のマップへ切り替える
            if (ids.indexOf(currentMapId) !== -1) switchToMap(pickNextPage(getMetaList()).id);
            showToast('🗄 ' + describeMaps(ids) + 'をアーカイブしました', UNDO_TOAST_MS, {
                label: '元に戻す',
                onClick: function() { restoreMaps(ids, sharing.isStopped ? '（共有はオフのままです）' : ''); }
            });
        });
    }).catch(function(err) {
        console.error('[archive] archive failed', err);
        showToast(getFailureMessage('⚠️ アーカイブできませんでした', err), 4000);
    });
}
