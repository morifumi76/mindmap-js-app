// 左サイドバー: マップ・フォルダの名前や置き場所の変更をクラウドへ送る
// 送れなかったときは印が残り、あとで自動的に送り直される（sync.js）

// アーカイブ・共有の切り替えが進行中かどうか。
// 進行中に取得した一覧は切り替え前の状態かもしれないので、取り込みを見送る（cloud/live-refresh.js）
var stateWrites = { active: 0, count: 0 };

export function trackStateWrite(promise) {
    stateWrites.active++;
    stateWrites.count++;
    var done = function() { stateWrites.active--; };
    promise.then(done, done);
    return promise;
}

// 進行中なら null、そうでなければこれまでの回数
export function getStateWriteCount() {
    return stateWrites.active > 0 ? null : stateWrites.count;
}

function retryLater() {
    if (window._supaRetryLater) window._supaRetryLater();
}

// マップの名前と入っているフォルダだけを送る（中身は送らない）
export function syncMapMeta(meta) {
    if (!window._supa) return;
    window._supa.saveMapMeta(meta.id, meta.name, meta.folderId || null).catch(retryLater);
}

export function syncFolder(meta) {
    if (!window._supa) return;
    window._supa.saveFolder(meta.id, meta.name, meta.order || 0, meta.parentFolderId || null).catch(retryLater);
}
