// 左の一覧: キー操作で1つの項目へ移る（選んで、マップなら開く）
import { findMetaById } from '../storage.js';
import { switchToMap } from './crud.js';
import { clearSidebarSelection, updateSidebarSelectionDisplay } from './selection.js';
import { sbState, sidebarSelectedIds } from './state.js';

// お気に入り登録ページは2箇所にあるので、移動していた側の欄の項目を見える位置へ出す
function scrollToItem(id, inFav) {
    var candidates = Array.from(document.querySelectorAll('#mapList .map-item[data-map-id="' + id + '"]'));
    var target = candidates.find(function(el) { return (el.dataset.inFav === 'true') === inFav; }) || candidates[0];
    if (target) target.scrollIntoView({ block: 'nearest' });
}

export function moveToListItem(item) {
    var id = String(item.dataset.mapId);
    var inFav = item.dataset.inFav === 'true';
    window.sidebarNavigationMode = true;
    clearSidebarSelection();
    sidebarSelectedIds.add(id);
    sbState.lastSelectedId = id;
    sbState.anchorId = id;
    sbState.lastSelectedInFav = inFav;
    updateSidebarSelectionDisplay();

    var meta = findMetaById(id);
    if (meta && meta.type === 'page') {
        switchToMap(meta.id);
        // マップ切替でリストが再描画されるため、要素を探し直す
        setTimeout(function() { scrollToItem(id, inFav); }, 0);
    } else {
        item.scrollIntoView({ block: 'nearest' });
    }
}
