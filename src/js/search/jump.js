// 検索: 結果を選んだときに、そのマップを開いてノードを画面の中央に出す
import { finishEditing } from '../editing.js';
import { findNode } from '../nodes.js';
import { render, updateView } from '../render.js';
import { selectNode } from '../selection.js';
import { switchToMap } from '../sidebar-left/crud.js';
import { currentMapId, editingNodeId, getNodeCollapseState, setNodeCollapseState, viewState } from '../state.js';

// 閉じている枝の中にあるノードを見えるようにする（親をすべて開く）
function expandAncestors(nodeId) {
    var state = getNodeCollapseState();
    var changed = false;
    var found = findNode(nodeId);
    while (found && found.parent) {
        if (state[found.parent.id]) {
            delete state[found.parent.id];
            changed = true;
        }
        found = findNode(found.parent.id);
    }
    if (!changed) return;
    setNodeCollapseState(state);
    render();
}

function centerNode(nodeId) {
    var nodeEl = document.querySelector('.node[data-id="' + nodeId + '"]');
    var container = document.getElementById('canvasContainer');
    if (!nodeEl || !container) return;
    var n = nodeEl.getBoundingClientRect();
    var c = container.getBoundingClientRect();
    viewState.panX += (c.left + c.width / 2) - (n.left + n.width / 2);
    viewState.panY += (c.top + c.height / 2) - (n.top + n.height / 2);
    updateView();
}

// 開けたら true。ノードが見つからない（結果が古い）ときは false
export function jumpToNode(mapId, nodeId) {
    if (editingNodeId) finishEditing();
    switchToMap(mapId);
    if (String(currentMapId) !== String(mapId) || !findNode(nodeId)) return false;
    expandAncestors(nodeId);
    selectNode(nodeId);
    centerNode(nodeId);
    // 押したボタンに操作先が残ると、次の Enter で同じ結果をもう一度開いてしまう
    if (document.activeElement) document.activeElement.blur();
    return true;
}
