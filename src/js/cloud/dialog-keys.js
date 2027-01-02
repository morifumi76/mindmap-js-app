// クラウド版: 確認画面などが手前に出ている間、キー操作をその画面の中だけにとどめる。
// （画面の文章を押したあとなど、操作先が画面の外にあるときも、裏のマップを編集させない）

var openDialogs = []; // 重なって開いているときは、一番後ろ（＝手前に見えている画面）だけが受け取る

function getFocusables(overlay) {
    return Array.from(overlay.querySelectorAll('button, input')).filter(function(el) {
        return !el.disabled && el.offsetParent !== null;
    });
}

// Tab で、画面の中の部品を順番に回る
function moveFocus(overlay, isBack) {
    var items = getFocusables(overlay);
    if (items.length === 0) return;
    var at = items.indexOf(document.activeElement);
    var next = at === -1 ? (isBack ? items.length - 1 : 0) : (at + (isBack ? -1 : 1) + items.length) % items.length;
    items[next].focus();
}

// ほかのキー操作の処理より先に受け取れるよう、window の capture で受ける
window.addEventListener('keydown', function(e) {
    var dialog = openDialogs[openDialogs.length - 1];
    if (!dialog) return;
    var isInside = dialog.overlay.contains(e.target);
    if (e.key === 'Tab') {
        e.preventDefault();
        moveFocus(dialog.overlay, e.shiftKey);
    } else if (e.key === 'Escape' && dialog.onEscape && !e.isComposing) {
        e.preventDefault();
        dialog.onEscape();
    } else if (isInside) {
        return; // 文字入力やボタンの操作はそのまま通す（裏へは stopAtDialog で止める）
    }
    e.stopPropagation();
}, true);

function stopAtDialog(e) {
    e.stopPropagation();
}

// 画面を開いたときに呼ぶ。閉じるときは戻り値の関数を呼ぶ。
// onEscape: Esc を押したときの処理（無ければ Esc では閉じない）
export function holdKeys(overlay, onEscape) {
    var dialog = { overlay: overlay, onEscape: onEscape };
    openDialogs.push(dialog);
    overlay.addEventListener('keydown', stopAtDialog);
    return function release() {
        openDialogs = openDialogs.filter(function(d) { return d !== dialog; });
        overlay.removeEventListener('keydown', stopAtDialog);
    };
}
