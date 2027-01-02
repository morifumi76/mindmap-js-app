// 左の一覧: 欄の見出し（お気に入り・プライベート・アーカイブ）。クリックでもキーでも開閉できる
import { moveToListItem } from './list-move.js';

var HEADER_CLASS = 'map-section-header';

// options: { id, label, isOpen, onToggle }
export function createSectionHeader(options) {
    var header = document.createElement('div');
    header.id = options.id;
    header.className = HEADER_CLASS + ' map-section-header--collapsible';
    header.innerHTML = '<span class="map-section-toggle" aria-hidden="true">' + (options.isOpen ? '▼' : '►') + '</span> ';
    header.appendChild(document.createTextNode(options.label));
    header.title = options.isOpen ? '折りたたむ' : '展開';
    header.tabIndex = 0;
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', String(options.isOpen));
    header.addEventListener('click', function() {
        // マウスで押したあとのキー操作は、今までどおりマップや一覧に届ける
        header.blur();
        options.onToggle();
    });
    header.addEventListener('keydown', function(e) { onHeaderKeyDown(e, header, options); });
    return header;
}

// 見出しにいる間のキーは、選択中のマップやノードには届けない（誤って削除・追加しないため）
function onHeaderKeyDown(e, header, options) {
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var isToggle = e.key === 'Enter' || e.key === ' ' ||
        (e.key === 'ArrowRight' && !options.isOpen) || (e.key === 'ArrowLeft' && options.isOpen);
    if (isToggle) {
        e.preventDefault();
        if (!e.repeat) options.onToggle();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        moveFromHeader(header, e.key === 'ArrowDown');
    } else if (e.key === 'Escape') {
        header.blur();
    }
}

function moveFromHeader(header, isDown) {
    var rows = Array.from(document.querySelectorAll('#mapList .map-item, #' + header.id));
    var next = rows[rows.indexOf(header) + (isDown ? 1 : -1)];
    if (!next) return;
    header.blur();
    moveToListItem(next);
}

// 矢印キーの移動がアーカイブの見出しをまたぐなら、見出しに止まって true を返す
// （next が無い＝一覧の最後で ↓ を押したときも、下に見出しがあれば止まる）
export function stopAtArchiveHeader(current, next) {
    var header = document.getElementById('archiveHeader');
    if (!header) return false;
    var isAfter = function(el) {
        return !!(header.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    };
    if (isAfter(current) === (next ? isAfter(next) : true)) return false;
    header.focus();
    return true;
}

// 一覧を描き直しても、見出しにいた場合は同じ見出しにとどまる。戻り値を描き直したあとに呼ぶ
export function keepHeaderFocus() {
    var active = document.activeElement;
    var id = active && active.classList.contains(HEADER_CLASS) ? active.id : null;
    return function restore() {
        var header = id && document.getElementById(id);
        if (header) header.focus({ preventScroll: true });
    };
}

// 見出しの外をマウスで押したら、キー操作を見出しから離す
export function leaveHeader(target) {
    var active = document.activeElement;
    if (active && active.classList.contains(HEADER_CLASS) && !active.contains(target)) active.blur();
}
