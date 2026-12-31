// 左サイドバー: マップ・フォルダの名前や置き場所の変更をクラウドへ送る
// 送れなかったときは印が残り、あとで自動的に送り直される（sync.js）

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
