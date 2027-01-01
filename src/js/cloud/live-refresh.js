// クラウド版: マップを開いたとき・画面に戻ったときに、クラウドの最新を取り込む
import { appInitialized } from '../init.js';
import { getStateWriteCount } from '../sidebar-left/cloud-sync.js';
import { currentMapId } from '../state.js';
import { isCollabActiveFor } from './collab-engine.js';
import { getListText, readOpenColors, syncList, syncOpenMap } from './open-map.js';
import { hasAnyPending } from './pending-store.js';
import { setSaveStatus } from './save-status.js';

var MIN_INTERVAL_MS = 2000;  // 続けて取り込むときの最短の間隔
var MAX_WAIT_MS = 5000;      // 取り込みが終わるのを、共同編集の開始が待つ上限

var startedAt = 0;
var isRunning = false;
var isRequested = false;     // 取り込み中にもう一度頼まれた
var waitTimer = null;

function canRefresh() {
    return appInitialized && !!window._supa && !!window._supa.refreshUserData && navigator.onLine
        && document.visibilityState === 'visible' && !window._isReadOnly && !window._collabGuest;
}

function getCollabMapId() {
    return currentMapId && isCollabActiveFor(currentMapId) ? currentMapId : null;
}

export function requestRefresh() {
    if (!canRefresh()) return;
    if (isRunning) { isRequested = true; return; }
    var wait = startedAt + MIN_INTERVAL_MS - Date.now();
    if (wait <= 0) { refresh(); return; }
    if (waitTimer) return;
    waitTimer = setTimeout(function() {
        waitTimer = null;
        requestRefresh();
    }, wait);
}

function refresh() {
    isRunning = true;
    isRequested = false;
    startedAt = Date.now();
    var collabMapId = getCollabMapId();
    var writeCount = getStateWriteCount();
    var shown = null; // 反映する直前の、一覧と色
    window._supa.refreshUserData({
        skipContentOf: collabMapId,
        canApply: function() {
            // 取得している間に共有・アーカイブの切り替えや共同編集の開始があったら、取り直す
            if (writeCount === null || getStateWriteCount() !== writeCount || getCollabMapId() !== collabMapId) {
                isRequested = true;
                return false;
            }
            shown = { mapId: currentMapId, list: getListText(), colors: readOpenColors() };
            return true;
        }
    }).then(function(isApplied) {
        if (isApplied) showChanges(shown);
        if (!hasAnyPending()) setSaveStatus('saved');
    }).catch(function(err) {
        console.warn('[refresh] failed', err); // 手元の内容のまま使える。次の機会にまた試す
    }).then(function() {
        isRunning = false;
        if (isRequested) requestRefresh();
    });
}

function showChanges(shown) {
    syncList(getListText() !== shown.list);
    syncOpenMap(shown.mapId === currentMapId && readOpenColors() !== shown.colors);
}

window._isRefreshing = function() {
    return (isRunning || !!waitTimer) && Date.now() - startedAt < MAX_WAIT_MS;
};

window._onMapOpened = requestRefresh;
window.addEventListener('focus', requestRefresh);
window.addEventListener('online', requestRefresh);
document.addEventListener('visibilitychange', requestRefresh);
