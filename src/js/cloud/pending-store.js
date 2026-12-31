// クラウド版: 「まだクラウドに届いていない変更」の印を管理する
//
// 変更した時点で印を付け、保存に成功したら消す。印は毎回ちがう値にしておき、
// 「送信を始めたときの印」と同じ場合だけ消す。送信中に次の編集が入ったときに、
// 新しい編集の印まで消してしまわないようにするため。

export var PENDING = {
    CONTENT: 'mindmap-pending-sync',  // マップの中身
    META: 'mindmap-pending-meta',     // マップの名前・入っているフォルダ
    FOLDER: 'mindmap-pending-folder'  // フォルダ（作成・名前・並び順・親フォルダ）
};

var tokenCounter = 0;

function readAll(kind) {
    try {
        return JSON.parse(localStorage.getItem(kind) || '{}') || {};
    } catch(e) {
        return {};
    }
}

function writeAll(kind, all) {
    try { localStorage.setItem(kind, JSON.stringify(all)); } catch(e) {}
}

// 印を付け直す（変更があったとき）。付けた印の値を返す
export function markPending(kind, localId) {
    var all = readAll(kind);
    var token = Date.now().toString(36) + '-' + (++tokenCounter) + '-' + Math.random().toString(36).slice(2, 8);
    all[String(localId)] = token;
    writeAll(kind, all);
    return token;
}

// 今の印を返す（無ければ null）
export function getPending(kind, localId) {
    return readAll(kind)[String(localId)] || null;
}

// 印を消す。token を渡したときは、印が変わっていなければ消す
export function clearPending(kind, localId, token) {
    var all = readAll(kind);
    var key = String(localId);
    if (!(key in all)) return;
    if (token !== undefined && all[key] !== token) return;
    delete all[key];
    writeAll(kind, all);
}

export function listPending(kind) {
    return Object.keys(readAll(kind)).map(Number).filter(Boolean);
}

export function hasAnyPending() {
    return Object.keys(PENDING).some(function(name) {
        return Object.keys(readAll(PENDING[name])).length > 0;
    });
}

export function clearAllPending() {
    Object.keys(PENDING).forEach(function(name) { localStorage.removeItem(PENDING[name]); });
}
