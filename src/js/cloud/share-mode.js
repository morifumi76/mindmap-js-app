// クラウド版: 共有状態（オフ / 共有 / 共同編集）の切り替え処理
// 共有ダイアログと右上の共有ボタンの両方から使う共通ロジック（画面部品には触らない）
import { renderMapList } from '../sidebar-left/render.js';
import { trackStateWrite } from '../sidebar-left/cloud-sync.js';
import { findMetaById, getMapDataKey, getMetaList, saveMetaList, saveToLocalStorage } from '../storage.js';
import { broadcastCollabEnd, isCollabActiveFor, stopCollabSession } from './collab-engine.js';
import { PENDING, getPending } from './pending-store.js';
import { flushSupabaseSyncImmediate } from './sync.js';

export var SHARE_MODE = { OFF: 'off', SHARE: 'share', COLLAB: 'collab' };

// 手元のメタ情報から、マップの現在の共有状態を返す
export function getShareMode(mapId) {
    var meta = mapId ? findMetaById(mapId) : null;
    if (!meta || !meta.isPublic) return SHARE_MODE.OFF;
    return meta.allowCollab ? SHARE_MODE.COLLAB : SHARE_MODE.SHARE;
}

// 切り替えの通信を見守る。失敗したときは、返事だけが届かず実際には切り替わっていることもあるので、
// クラウドの今の状態を取り込んで表示を合わせる（live-refresh.js）
function trackShareWrite(promise) {
    return trackStateWrite(promise).catch(function(err) {
        if (window._onMapOpened) window._onMapOpened();
        throw err;
    });
}

// 失敗したときの案内文
export function describeShareError(message, err) {
    var isNotUpdated = !!err && err.code === 'NOT_UPDATED';
    return '⚠️ ' + message + (isNotUpdated ? '。ログインが切れている可能性があります。画面を再読み込みしてください' : '');
}

function updateLocalShareMeta(mapId, isPublic, shareId, allowCollab) {
    var metaList = getMetaList();
    for (var i = 0; i < metaList.length; i++) {
        if (metaList[i].id === mapId) {
            metaList[i].isPublic = isPublic;
            metaList[i].shareId = shareId;
            metaList[i].allowCollab = !!allowCollab;
            break;
        }
    }
    saveMetaList(metaList);
    // マップ名の色・共有中の帯・共有ボタンを即時反映
    renderMapList();
}

// 共有を始める前に、マップ本体がクラウドに保存されている状態にする
function ensureMapSaved(mapId) {
    saveToLocalStorage();
    return flushSupabaseSyncImmediate().then(function() {
        if (window._supa.getSupabaseMapId(mapId) && !getPending(PENDING.CONTENT, mapId)) return;
        var meta = findMetaById(mapId);
        var raw = localStorage.getItem(getMapDataKey(mapId));
        if (!meta || !raw) throw new Error('共有するマップのデータがありません');
        return window._supa.saveMap(mapId, meta.name, JSON.parse(raw), meta.folderId);
    });
}

// 閲覧専用の共有を開始し、共有IDを返す。
// すでに共有中（別の端末でONにした場合など）なら配布済みURLを保つため同じIDを使い、
// オフからの開始では毎回新しいIDを発行する（古いURLは無効になる＝流出対策）
export function startSharing(mapId) {
    return trackShareWrite(enableSharing(mapId));
}

function enableSharing(mapId) {
    return ensureMapSaved(mapId).then(function() {
        return window._supa.getShareInfo(mapId);
    }).then(function(info) {
        // 編集許可が残ったまま公開してしまわないよう、先に必ず下ろす
        var ready = info && info.allow_collab ? stopCollab(mapId) : Promise.resolve();
        return ready.then(function() {
            if (info && info.is_public && info.share_id) return info.share_id;
            return window._supa.enableShare(mapId);
        });
    }).then(function(shareId) {
        updateLocalShareMeta(mapId, true, shareId, false);
        return shareId;
    });
}

// 共有を終了する。共同編集も必ずOFFへ戻す（消し忘れ事故の防止）
export function stopSharing(mapId) {
    return trackShareWrite(stopCollab(mapId).then(function() {
        return window._supa.disableShare(mapId);
    }).then(function() {
        updateLocalShareMeta(mapId, false, null, false);
    }));
}

// 共有中のマップで共同編集を許可する（URLは変わらない）
export function startCollab(mapId) {
    return trackShareWrite(window._supa.setCollabEnabled(mapId, true).then(function() {
        var meta = findMetaById(mapId);
        updateLocalShareMeta(mapId, true, meta ? meta.shareId : null, true);
    }));
}

// 共同編集をOFFにする:
// 編集の許可を下ろせたことを確かめてから、ゲストへ終了を知らせて自分も退室する
// （先に退室すると、許可を下ろせなかったときも終わったように見えてしまう）
export function stopCollab(mapId) {
    var wasInSession = isCollabActiveFor(mapId);
    return trackShareWrite(window._supa.setCollabEnabled(mapId, false).then(function() {
        if (isCollabActiveFor(mapId)) {
            broadcastCollabEnd();
            stopCollabSession();
        }
        var meta = findMetaById(mapId);
        updateLocalShareMeta(mapId, !!(meta && meta.isPublic), meta ? meta.shareId : null, false);
        // 最後に保存したのがゲストでも、次の自分の編集が「食い違い」と判断されないようにする
        if (wasInSession && window._supa.trustCloudVersion) {
            return window._supa.trustCloudVersion(mapId).catch(function() {}); // 共有の切り替え自体は済んでいる
        }
    }));
}
