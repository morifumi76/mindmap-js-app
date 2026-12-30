// 検索: マップ名とノードの文字から、部分一致で探す（画面には触れない）
import { currentMapId, mindMapData } from '../state.js';
import { getMapDataKey, getMetaList } from '../storage.js';

// 1文字と、それに続く濁点・半濁点などの結合文字をひとまとまりとして扱う
// （半角の「ｶﾞ」や分解された「か゛」を「ガ」「が」と同じに見なすため）
var CHAR_UNIT = /[\s\S](?:[\u0300-\u036f\u3099\u309a\uff9e\uff9f])*/gu;
var ZERO_WIDTH = /\u200b/g; // 改行の入力時に紛れ込む、目に見えない文字

function normalizeUnit(unit) {
    return unit.replace(ZERO_WIDTH, '').normalize('NFKC').toLowerCase();
}

// 大文字小文字・全角半角の違いをそろえる。map は「そろえた後の位置 → 元の文字の範囲」
function normalizeWithMap(text) {
    var normalized = '';
    var map = [];
    var offset = 0;
    (text.match(CHAR_UNIT) || []).forEach(function(unit) {
        var n = normalizeUnit(unit);
        for (var i = 0; i < n.length; i++) map.push({ start: offset, end: offset + unit.length });
        normalized += n;
        offset += unit.length;
    });
    return { text: normalized, map: map };
}

function normalize(text) {
    return (text.match(CHAR_UNIT) || []).map(normalizeUnit).join('');
}

// 空白（全角も可）で区切った語に分ける
export function parseTerms(query) {
    return normalize(query).split(/\s+/).filter(Boolean);
}

function matchesAll(normalizedText, terms) {
    return terms.every(function(t) { return normalizedText.indexOf(t) !== -1; });
}

// 元の文字のうち、色を付ける範囲を重なりなしの昇順で返す
export function findRanges(text, terms) {
    var n = normalizeWithMap(text);
    var ranges = [];
    terms.forEach(function(term) {
        var at = n.text.indexOf(term);
        while (at !== -1) {
            ranges.push({ start: n.map[at].start, end: n.map[at + term.length - 1].end });
            at = n.text.indexOf(term, at + term.length);
        }
    });
    ranges.sort(function(a, b) { return a.start - b.start; });
    return ranges.reduce(function(merged, r) {
        var last = merged[merged.length - 1];
        if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
        else merged.push({ start: r.start, end: r.end });
        return merged;
    }, []);
}

function flatten(root) {
    var result = [];
    (function walk(node, path) {
        var text = String(node.text || '').replace(ZERO_WIDTH, '');
        result.push({ id: node.id, text: text, path: path, normalized: normalize(text) });
        // 中心テーマはマップ名とほぼ同じなので、親の表示には含めない
        var childPath = node.id === 'root' ? path : path.concat(text);
        (node.children || []).forEach(function(child) { walk(child, childPath); });
    })(root, []);
    return result;
}

// 保存データが変わっていないマップは、前回読み取った結果を使い回す
var cache = {}; // { マップID: { raw, nodes } }

function getNodes(mapId) {
    if (String(mapId) === String(currentMapId)) return flatten(mindMapData.root);
    var raw = null;
    try { raw = localStorage.getItem(getMapDataKey(mapId)); } catch(e) {}
    if (!raw) return [];
    if (cache[mapId] && cache[mapId].raw === raw) return cache[mapId].nodes;
    var nodes = [];
    try {
        var data = JSON.parse(raw);
        if (data && data.root) nodes = flatten(data.root);
    } catch(e) {
        console.error('[search] マップを読み取れませんでした', mapId, e);
    }
    cache[mapId] = { raw: raw, nodes: nodes };
    return nodes;
}

function getFolderPath(metaList, folderId) {
    var names = [];
    var id = folderId;
    // 親子関係が壊れて循環していても止まるよう、段数に上限を設ける
    for (var i = 0; id && i < metaList.length; i++) {
        var folder = metaList.find(function(m) { return String(m.id) === String(id); });
        if (!folder) break;
        names.unshift(folder.name);
        id = folder.parentFolderId;
    }
    return names.join(' / ');
}

// 戻り値の count は、マップ名とノードの一致を合わせた件数
function searchMap(meta, terms, metaList) {
    var nameHit = matchesAll(normalize(meta.name || ''), terms);
    var nodes = getNodes(meta.id).filter(function(n) {
        if (!matchesAll(n.normalized, terms)) return false;
        return !(nameHit && n.id === 'root' && n.text === meta.name); // マップ名との二重表示を避ける
    });
    return {
        id: meta.id,
        name: meta.name || '',
        archived: !!meta.archived,
        updatedAt: meta.updatedAt || '',
        folderPath: getFolderPath(metaList, meta.folderId),
        nodes: nodes,
        count: nodes.length + (nameHit ? 1 : 0)
    };
}

function sumCount(maps) {
    return maps.reduce(function(sum, m) { return sum + m.count; }, 0);
}

export function searchMaps(terms, includeArchived) {
    var metaList = getMetaList();
    var hits = metaList.filter(function(m) { return m.type === 'page'; })
        .map(function(m) { return searchMap(m, terms, metaList); })
        .filter(function(r) { return r.count > 0; })
        .sort(function(a, b) { return b.updatedAt.localeCompare(a.updatedAt); });
    var archived = hits.filter(function(r) { return r.archived; });
    var maps = includeArchived ? hits : hits.filter(function(r) { return !r.archived; });
    return { maps: maps, count: sumCount(maps), archivedCount: sumCount(archived) };
}
