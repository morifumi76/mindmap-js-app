// 検索: 結果一覧の描画
import { currentMapId } from '../state.js';
import { findRanges } from './model.js';

var MAX_ROWS = 200;       // 一度に表示するノードの上限（多すぎると画面が重くなるため）
var LEAD_CHARS = 12;      // 一致した文字の前に残す文字数
var MAX_ANCESTORS = 2;    // 表示する親ノードの数（近い順）
var ANCESTOR_CHARS = 12;  // 親ノード1つあたりの文字数

function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

// 一致した部分だけ <mark> で包む（文字はすべて textContent で入れ、HTMLとして解釈させない）
function appendHighlighted(parent, text, terms) {
    var ranges = findRanges(text, terms);
    var pos = 0;
    if (ranges.length > 0 && ranges[0].start > LEAD_CHARS * 2) {
        pos = ranges[0].start - LEAD_CHARS;
        parent.appendChild(document.createTextNode('…'));
    }
    ranges.forEach(function(r) {
        parent.appendChild(document.createTextNode(text.slice(pos, r.start)));
        parent.appendChild(el('mark', '', text.slice(r.start, r.end)));
        pos = r.end;
    });
    parent.appendChild(document.createTextNode(text.slice(pos)));
}

function shorten(text) {
    var chars = Array.from(text);
    return chars.length > ANCESTOR_CHARS ? chars.slice(0, ANCESTOR_CHARS).join('') + '…' : text;
}

function formatAncestors(path) {
    if (path.length === 0) return '';
    var near = path.slice(-MAX_ANCESTORS).map(shorten);
    if (path.length > MAX_ANCESTORS) near.unshift('…');
    return near.join(' › ') + ' › ';
}

function createResultButton(className, mapId, nodeId, onPick) {
    var btn = el('button', className);
    btn.type = 'button';
    btn.dataset.mapId = mapId;
    btn.dataset.nodeId = nodeId;
    btn.addEventListener('click', function() { onPick(mapId, nodeId); });
    return btn;
}

function createMapHeader(map, terms, onPick) {
    var isCurrent = String(map.id) === String(currentMapId);
    var btn = createResultButton('search-map' + (isCurrent ? ' active' : ''), map.id, 'root', onPick);
    var name = el('span', 'search-map-name', map.archived ? '🗄 ' : '📄 ');
    appendHighlighted(name, map.name, terms);
    btn.appendChild(name);
    if (map.folderPath) btn.appendChild(el('span', 'search-map-folder', map.folderPath));
    btn.title = (map.folderPath ? map.folderPath + ' / ' : '') + map.name;
    return btn;
}

function createNodeRow(map, node, terms, onPick) {
    var btn = createResultButton('search-node', map.id, node.id, onPick);
    var ancestors = formatAncestors(node.path);
    if (ancestors) btn.appendChild(el('span', 'search-node-path', ancestors));
    appendHighlighted(btn, node.text, terms);
    btn.title = node.path.concat(node.text).join(' › ');
    return btn;
}

function createSummary(result, includeArchived, onToggleArchived) {
    var box = el('div', 'search-summary');
    var label = result.count > 0 ? result.count + '件（' + result.maps.length + 'マップ）' : '見つかりませんでした';
    box.appendChild(el('div', 'search-count', label));

    var toggle = el('label', 'search-archive-toggle');
    var input = el('input');
    input.type = 'checkbox';
    input.id = 'searchIncludeArchived';
    input.checked = includeArchived;
    input.addEventListener('change', function() { onToggleArchived(input.checked); });
    toggle.appendChild(input);
    toggle.appendChild(document.createTextNode('アーカイブも含める'));
    box.appendChild(toggle);

    if (!includeArchived && result.archivedCount > 0) {
        box.appendChild(el('div', 'search-archive-hint', 'アーカイブに' + result.archivedCount + '件あります'));
    }
    return box;
}

// opts: { terms, includeArchived, onPick(mapId, nodeId), onToggleArchived(checked) }
export function renderResults(container, result, opts) {
    container.textContent = '';
    container.appendChild(createSummary(result, opts.includeArchived, opts.onToggleArchived));
    var rows = 0;
    var hidden = 0;
    result.maps.forEach(function(map) {
        if (rows >= MAX_ROWS) { hidden += map.count; return; }
        container.appendChild(createMapHeader(map, opts.terms, opts.onPick));
        var shown = map.nodes.slice(0, MAX_ROWS - rows);
        shown.forEach(function(node) { container.appendChild(createNodeRow(map, node, opts.terms, opts.onPick)); });
        rows += Math.max(shown.length, 1);
        hidden += map.nodes.length - shown.length;
    });
    if (hidden > 0) {
        container.appendChild(el('div', 'search-more', 'ほか' + hidden + '件。言葉を足すと絞り込めます'));
    }
}
