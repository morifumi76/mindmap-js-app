import { editingNodeId, selectedNodeIds, setEditingNodeId } from './state.js';
import { findNode, updateNodeText } from './nodes.js';
import { selectNode } from './selection.js';
import { render } from './render.js';

// ========================================
// Edit Mode
// ========================================

export function startEditing(nodeId) {
    if (window._isReadOnly) return;
    if (editingNodeId === nodeId) return;
    if (editingNodeId) finishEditing();
    setEditingNodeId(nodeId);
    // Select without clearing other selection state, just ensure this node is selected
    if (!selectedNodeIds.has(nodeId)) {
        selectNode(nodeId);
    }
    var nodeEl = document.querySelector('[data-id="' + nodeId + '"]');
    var textEl = nodeEl ? nodeEl.querySelector('.node-text') : null;
    if (textEl) {
        nodeEl.classList.add('editing');
        // Remove fixed width so node grows/shrinks with text in real-time
        nodeEl.style.width = 'auto';
        textEl.contentEditable = 'true';
        textEl.focus();
        var range = document.createRange();
        range.selectNodeContents(textEl);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    }
}

// 編集中のノードの、確定したときに保存される文字（編集中でなければ null）
export function getEditingText() {
    var textEl = editingNodeId && document.querySelector('[data-id="' + editingNodeId + '"] .node-text');
    if (!textEl) return null;
    // <br> を改行に直し、ほかのタグは取り除く
    var tmp = document.createElement('div');
    tmp.innerHTML = textEl.innerHTML.replace(/<br\s*\/?>/gi, '\n');
    return tmp.textContent.replace(/\u200B/g, '').trim() || '空のノード';
}

export function finishEditing() {
    if (!editingNodeId) return;
    var prevEditingId = editingNodeId;
    var nodeEl = document.querySelector('[data-id="' + editingNodeId + '"]');
    var textEl = nodeEl ? nodeEl.querySelector('.node-text') : null;
    var textChanged = false;
    if (textEl) {
        var newText = getEditingText();
        var result = findNode(editingNodeId);
        if (result && result.node.text !== newText) {
            textChanged = true;
        }
        updateNodeText(editingNodeId, newText);
        textEl.contentEditable = 'false';
        nodeEl.classList.remove('editing');
    }
    setEditingNodeId(null);
    // Re-render to recalculate layout when text changed
    if (textChanged) {
        render();
        // Re-select the previously edited node
        selectNode(prevEditingId);
    }
}

