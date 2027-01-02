
// ========================================
// Utility Functions
// ========================================

export // state.js から移動（このファイルでしか使われないモジュール内部状態）
let nodeIdCounter = 0;

// 末尾に乱数を付ける。連番と時刻だけだと、共同編集中に別の画面（連番はページごとに1から）が
// 同じミリ秒にノードを作ったとき ID が重なり、片方のノードが消える事故が起きていた
export function generateId() {
    return 'node_' + (++nodeIdCounter) + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

export function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

// HTMLエスケープ（innerHTML に本文や属性の値を流し込む前の無害化）
export function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// HTMLエスケープしつつ改行を <br> に変換（ノード本文の複数行表示用）
export function escapeHtmlWithBreaks(s) {
    return escapeHtml(s).replace(/\n/g, '<br>');
}

// リンクとして開いてよいURLか（javascript: などを開かせない）
export function isWebUrl(url) {
    return typeof url === 'string' && /^https?:\/\//i.test(url);
}

// action: { label, onClick } を渡すと、押せるボタンを右に付ける（「元に戻す」など）
export function showToast(message, duration, action) {
    duration = duration || 2000;
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.toggle('toast--action', !!action);
    if (action) {
        const btn = document.createElement('button');
        btn.className = 'toast-action-btn';
        btn.textContent = action.label;
        btn.addEventListener('click', function() {
            toast.classList.remove('show', 'toast--action');
            action.onClick();
        });
        toast.appendChild(btn);
    }
    toast.classList.add('show');
    clearTimeout(toast._tid);
    toast._tid = setTimeout(function() {
        toast.classList.remove('show', 'toast--action');
    }, duration);
}

// ----------------------------------------------------------------------
// 日本語IME（変換）まわりのキーガード
// ----------------------------------------------------------------------
// 日本語IMEで「変換確定」のEnterを押したとき、本来は確定だけしたいのに
// 「送信／編集終了」処理まで一緒に発火してしまう問題を防ぐためのヘルパー。
//
// 3層の判定で誤発火を防ぐ：
//   1) e.isComposing が true       … 変換中
//   2) e.keyCode === 229          … 古いブラウザ互換（IME変換のキーコード）
//   3) compositionend 直後のEnter  … Safari 等で keydown が compositionend
//                                    の後に発火し isComposing=false になる
//                                    ケース。時刻差で判定（50ms以内）。
//
// 使い方:
//   element.addEventListener('keydown', function(e) {
//       if (e.key === 'Enter') {
//           if (isImeRelatedKey(e)) return; // ← 変換確定のEnterは無視
//           // ここから送信処理 …
//       }
//   });
// ----------------------------------------------------------------------
var _lastCompositionEndAt = 0;
// document レベルで compositionend を追跡（個々の入力欄で listener を貼る必要なし）
document.addEventListener('compositionend', function() {
    _lastCompositionEndAt = Date.now();
}, true);

export function isImeRelatedKey(e) {
    if (!e) return false;
    if (e.isComposing) return true;
    if (e.keyCode === 229) return true; // 互換性のため
    // composition 終了直後（同一イベントループ）に発火した Enter も IME確定の影響と見なす
    if (Date.now() - _lastCompositionEndAt < 50) return true;
    return false;
}
