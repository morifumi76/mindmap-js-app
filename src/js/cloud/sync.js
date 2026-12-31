// クラウド版: Supabase へのデバウンス同期と離脱時の強制フラッシュ
import { findLocalMeta, readMapContent } from './local-cache.js';
import { PENDING, clearPending, hasAnyPending, listPending, markPending } from './pending-store.js';
import { setSaveStatus, showSaveIndicator } from './save-status.js';

// ========================================
// App Startup: Auth / Share routing / Migration
// (Vanilla JS — loaded after supabase bundle)
// ========================================


var saveDebounceTimer = null;

// ---- Supabase debounced sync (called from storage.js hook) ----
// 保留中の同期対象マップID（フラッシュ時に参照）
var pendingSyncMapId = null;

// デバウンス時間（短いほどデータロスのリスクが減る／長いほど通信回数が減る）
var SAVE_DEBOUNCE_MS = 800;

window._supaQueueSync = function(localId) {
    if (!window._supa) return;
    // 異なる mapId が連続して来た場合、前マップの保留分を先に即時フラッシュする。
    // （以前は debounce タイマーが新マップ用に上書きされて前マップが永久に未同期に
    //   なる不具合があった。複数マップ編集→ステータスが「未保存の変更」のまま残る）
    if (saveDebounceTimer && pendingSyncMapId && pendingSyncMapId !== localId) {
        clearTimeout(saveDebounceTimer);
        var prevId = pendingSyncMapId;
        saveDebounceTimer = null;
        pendingSyncMapId = null;
        doSupabaseSync(prevId); // fire-and-forget。完了時に pending マーカーが消える
    }
    clearTimeout(saveDebounceTimer);
    pendingSyncMapId = localId;
    // 通信前に未同期マーカーを localStorage に書く（同期書き込みなので即座に永続化）
    // → タブを閉じても次回起動時に拾われる
    markPending(PENDING.CONTENT, localId);
    showSaveIndicator('保存中...');
    saveDebounceTimer = setTimeout(function() {
        saveDebounceTimer = null;
        var idToSync = pendingSyncMapId;
        pendingSyncMapId = null;
        doSupabaseSync(idToSync);
    }, SAVE_DEBOUNCE_MS);
};

// 保留中のデバウンス保存を即時実行する（離脱時・マップ切替時・ログアウト時に使用）
// 戻り値: Supabase 保存完了の Promise（保留が無い場合は即解決）
export function flushSupabaseSyncImmediate() {
    if (!saveDebounceTimer) return Promise.resolve();
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
    var idToSync = pendingSyncMapId;
    pendingSyncMapId = null;
    if (!idToSync) return Promise.resolve();
    return doSupabaseSync(idToSync);
}

// 他モジュール（sidebar-left.js など）から呼び出せるよう公開
window._supaFlushSync = flushSupabaseSyncImmediate;

// 1件終わったあと: 未送信の中身が残っていれば続けて送り、無ければ表示を更新する
function continueWithRest(finishedId) {
    var rest = listPending(PENDING.CONTENT).filter(function(id) { return id !== finishedId; });
    if (rest.length > 0) {
        showSaveIndicator('保存中...');
        doSupabaseSync(rest[0]);
    } else {
        setSaveStatus('saved');
    }
}

function doSupabaseSync(localId) {
    if (!window._supa || !localId) return Promise.resolve();
    return window._supa.getCurrentUser().then(function(user) {
        if (!user) { retryLater(); return; }
        var meta = findLocalMeta(localId, 'page');
        var data = meta && readMapContent(localId, meta);
        if (!data) {
            // 削除済みマップ等で対象が無い → 印を片付けて次へ
            clearPending(PENDING.CONTENT, localId);
            continueWithRest(localId);
            return;
        }
        return window._supa.saveMap(localId, meta.name, data, meta.folderId).then(function() {
            continueWithRest(localId);
        });
    }).catch(retryLater);
}

// ---- 送れなかった変更の送り直し ----
var RETRY_MS = 30000;
var retryTimer = null;

// 送信に失敗したとき: 表示を変えて、少し待ってから送り直す
function retryLater() {
    setSaveStatus(navigator.onLine ? 'error' : 'offline');
    if (retryTimer) return;
    retryTimer = setTimeout(function() {
        retryTimer = null;
        resendNow();
    }, RETRY_MS);
}
window._supaRetryLater = retryLater;

// 未送信の変更があれば今すぐ送り直す（起動直後・通信の復帰時・画面に戻ったとき）
export function resendNow() {
    if (!window._supa || !window._supa.resendPending) return;
    if (window._isReadOnly || window._collabGuest || !navigator.onLine || !hasAnyPending()) return;
    if (saveDebounceTimer) return; // 編集の途中。すぐあとの自動保存に任せる
    window._supa.resendPending().then(function(allSent) {
        if (allSent) setSaveStatus('saved');
        else if (!saveDebounceTimer) retryLater();
    }).catch(retryLater);
}

window.addEventListener('online', resendNow);

// ---- 離脱時の強制保存 ----
// タブを閉じる・リロード・別ページ遷移・PC スリープ等で
// デバウンス中の保存が消えないよう即時フラッシュする
window.addEventListener('pagehide', function() { flushSupabaseSyncImmediate(); });

window.addEventListener('beforeunload', function() { flushSupabaseSyncImmediate(); });

document.addEventListener('visibilitychange', function() {
    if (document.visibilityState === 'hidden') flushSupabaseSyncImmediate();
    else resendNow();
});
