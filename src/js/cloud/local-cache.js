// クラウド版: 手元（localStorage）にあるマップの控えと、クラウドの内容を突き合わせる
//
// 大事な決まり:
// - 一度付けた番号（ローカルID）は変えない。別のタブが同じ番号でマップを開いているため、
//   付け直すと、そのタブの編集が別のマップに保存されてしまう
// - まだ送れていない変更と、読み込みの最中に変わったものは、手元の内容を残す
import { BASE_KEY_PREFIX, fingerprint, readBase, setBase } from './cloud-version.js';
import { PENDING, getPending } from './pending-store.js';

export var MAP_KEY_PREFIX = 'mindmap-supabase-map-';
export var FOLDER_KEY_PREFIX = 'mindmap-supabase-folder-';
var META_KEY = 'mindmap-meta';
var COUNTER_KEY = 'mindmap-id-counter';
var DATA_KEY_PREFIX = 'mindmap-data-';
var COLLAPSE_KEY_PREFIX = 'mindmap-node-collapse-';

// ノードの色: 手元では別々のキー、クラウドでは data の中の項目として保存する
var DECORATIONS = [
    { prefix: 'mindmap-node-grayout-',   field: '_grayout' },
    { prefix: 'mindmap-node-highlight-', field: '_highlight' },
    { prefix: 'mindmap-node-cyan-',      field: '_cyan' },
    { prefix: 'mindmap-node-green-',     field: '_green' },
    { prefix: 'mindmap-node-pink-',      field: '_pink' },
    { prefix: 'mindmap-node-redtext-',   field: '_redtext' }
];

var PAGE_FIELDS = ['name', 'folderId', 'starred', 'starOrder', 'isPublic', 'shareId', 'allowCollab', 'archived'];
var FOLDER_FIELDS = ['name', 'order', 'parentFolderId'];

export function readMetaList() {
    try {
        return JSON.parse(localStorage.getItem(META_KEY) || '[]') || [];
    } catch(e) {
        return [];
    }
}

// 書き込めなければ例外になる
export function writeMetaList(metaList) {
    localStorage.setItem(META_KEY, JSON.stringify(metaList));
}

export function hasLocalContent(localId) {
    return localStorage.getItem(DATA_KEY_PREFIX + localId) !== null;
}

export function findLocalMeta(localId, type) {
    return readMetaList().find(function(m) { return m.id === localId && m.type === type; }) || null;
}

// クラウドへ送る形（色とお気に入りを含めた data）を手元の控えから組み立てる。無ければ null
export function readMapContent(localId, meta) {
    var data;
    try { data = JSON.parse(localStorage.getItem(DATA_KEY_PREFIX + localId)); } catch(e) { return null; }
    if (!data) return null;
    DECORATIONS.forEach(function(d) {
        try {
            data[d.field] = JSON.parse(localStorage.getItem(d.prefix + localId) || '{}') || {};
        } catch(e) {
            data[d.field] = {};
        }
    });
    data._starred = !!meta.starred;
    data._starOrder = meta.starOrder || 0;
    return data;
}

function listKeys(prefix) {
    var keys = [];
    for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        if (key && key.indexOf(prefix) === 0) keys.push(key);
    }
    return keys;
}

// 「クラウドのID → 手元の番号」の対応表
function readIdTable(prefix, metaById) {
    var table = {};
    listKeys(prefix).forEach(function(key) {
        var localId = parseInt(key.slice(prefix.length), 10);
        var uuid = localStorage.getItem(key);
        if (!localId || !uuid) return;
        // 同じIDに番号が2つ付いていたら、一覧に載っているほうを使う
        if (!(uuid in table) || (metaById[localId] && !metaById[table[uuid]])) table[uuid] = localId;
    });
    return table;
}

// このマップの色を保存しているキー
export function listColorKeys(localId) {
    return DECORATIONS.map(function(d) { return d.prefix + localId; });
}

export function readColorText(localId) {
    return listColorKeys(localId).map(function(key) {
        var text = localStorage.getItem(key);
        return text === '{}' ? '' : text || '';
    }).join('\n');
}

function contentFingerprint(localId) {
    return (localStorage.getItem(DATA_KEY_PREFIX + localId) || '') + '\n' + readColorText(localId);
}

function metaFingerprint(meta) {
    var fields = meta.type === 'folder' ? FOLDER_FIELDS : PAGE_FIELDS;
    return JSON.stringify(fields.map(function(f) { return meta[f] || null; }));
}

// 手元の今の状態。未送信の印とクラウドの版の控えも含めるので、
// 読み込みの最中に保存が終わった場合も「変わった」と分かる
function currentState(meta) {
    if (meta.type === 'folder') {
        return { meta: metaFingerprint(meta) + getPending(PENDING.FOLDER, meta.id), content: '' };
    }
    return {
        meta: metaFingerprint(meta) + getPending(PENDING.META, meta.id),
        content: [contentFingerprint(meta.id), getPending(PENDING.CONTENT, meta.id),
            localStorage.getItem(BASE_KEY_PREFIX + meta.id)].join('\n')
    };
}

// 手元の今の状態を控える（読み込みの最中に変わったかどうかを見分けるため）
export function takeSnapshot() {
    var snapshot = {};
    readMetaList().forEach(function(m) { snapshot[m.id] = currentState(m); });
    return snapshot;
}

function createIdAllocator(metaList) {
    var max = parseInt(localStorage.getItem(COUNTER_KEY), 10) || 0;
    metaList.forEach(function(m) { max = Math.max(max, m.id || 0); });
    [MAP_KEY_PREFIX, FOLDER_KEY_PREFIX].forEach(function(prefix) {
        listKeys(prefix).forEach(function(key) { max = Math.max(max, parseInt(key.slice(prefix.length), 10) || 0); });
    });
    return {
        next: function() { return ++max; },
        save: function() { try { localStorage.setItem(COUNTER_KEY, String(max)); } catch(e) {} }
    };
}

// 新しいマップの番号を1つ取る
export function allocateLocalId() {
    var ids = createIdAllocator(readMetaList());
    var id = ids.next();
    ids.save();
    return id;
}

// マップの中身（色・折りたたみを含む）を別の番号へ写す。中身を書き込めなければ例外になる
export function copyMapContent(fromId, toId, tree) {
    var text = tree ? JSON.stringify(tree) : localStorage.getItem(DATA_KEY_PREFIX + fromId);
    if (!text) throw new Error('No local content to copy');
    var extras = DECORATIONS.map(function(d) { return d.prefix; }).concat(COLLAPSE_KEY_PREFIX);
    try {
        localStorage.setItem(DATA_KEY_PREFIX + toId, text);
        extras.forEach(function(prefix) {
            var value = localStorage.getItem(prefix + fromId);
            if (value !== null) localStorage.setItem(prefix + toId, value);
        });
    } catch(e) {
        [DATA_KEY_PREFIX].concat(extras).forEach(function(prefix) { localStorage.removeItem(prefix + toId); });
        throw e;
    }
}

// お気に入りの状態だけを書き換える
export function setLocalStar(localId, star) {
    var metaList = readMetaList();
    metaList.forEach(function(m) {
        if (m.id === localId) { m.starred = star[0]; m.starOrder = star[1]; }
    });
    try { writeMetaList(metaList); } catch(e) {}
}

function writeOrRemove(key, value) {
    if (value === null) { localStorage.removeItem(key); return; }
    // 容量不足などで書けなかったときに古い内容を残すと、それを最新と思って編集してしまうので消す
    try { localStorage.setItem(key, value); } catch(e) { localStorage.removeItem(key); }
}

export function writeMapContent(localId, data) {
    DECORATIONS.forEach(function(d) {
        writeOrRemove(d.prefix + localId, data && data[d.field] ? JSON.stringify(data[d.field]) : null);
    });
    writeOrRemove(DATA_KEY_PREFIX + localId, data ? JSON.stringify(data) : null);
}

function buildFolderMeta(row, localId, localMeta, keepLocal, folderIds) {
    var parentId = row.parent_folder_id ? (folderIds[row.parent_folder_id] || null) : null;
    return {
        id: localId,
        name: keepLocal ? localMeta.name : row.name,
        type: 'folder',
        order: (keepLocal ? localMeta.order : row.sort_order) || 0,
        parentFolderId: keepLocal ? (localMeta.parentFolderId || null) : parentId,
        createdAt: row.created_at,
        updatedAt: row.created_at,
        // 未分類は廃止済み。残っていれば cleanupDefaultFolders() が片付けられるよう印を付ける
        isDefault: row.name === '未分類' ? true : undefined
    };
}

function buildPageMeta(row, localId, localMeta, keep, folderIds) {
    // 中身を取り寄せていない行（変わっていない）は、お気に入りも手元のまま
    var data = 'data' in row ? row.data || {} : { _starred: localMeta.starred, _starOrder: localMeta.starOrder };
    var place = keep.place ? localMeta : {
        name: row.name,
        folderId: row.folder_id ? (folderIds[row.folder_id] || null) : null
    };
    var star = keep.star ? localMeta : { starred: data._starred, starOrder: data._starOrder };
    var state = keep.state ? localMeta : {
        isPublic: row.is_public, shareId: row.share_id, allowCollab: row.allow_collab, archived: row.archived
    };
    return {
        id: localId,
        name: place.name,
        type: 'page',
        folderId: place.folderId || null,
        order: 0,
        createdAt: row.created_at,
        updatedAt: keep.content ? localMeta.updatedAt : row.updated_at,
        isPublic: state.isPublic,
        shareId: state.shareId,
        allowCollab: !!state.allowCollab,
        archived: !!state.archived,
        starred: !!star.starred,
        starOrder: star.starOrder || 0
    };
}

// クラウドに無いものを手元に残すか: まだ送れていない／一度も送ったことがない／読み込み中に作られた
function shouldKeepMissing(meta, before) {
    if (!before[meta.id]) return true;
    var now = currentState(meta);
    if (before[meta.id].meta !== now.meta || before[meta.id].content !== now.content) return true;
    if (meta.type === 'folder') {
        return !!getPending(PENDING.FOLDER, meta.id) || !localStorage.getItem(FOLDER_KEY_PREFIX + meta.id);
    }
    return !!getPending(PENDING.CONTENT, meta.id) || !localStorage.getItem(MAP_KEY_PREFIX + meta.id);
}

// 一覧から外れたマップ・フォルダの控えを片付ける
function removeOrphans(keepIds) {
    var prefixes = [DATA_KEY_PREFIX, COLLAPSE_KEY_PREFIX, MAP_KEY_PREFIX, FOLDER_KEY_PREFIX, BASE_KEY_PREFIX]
        .concat(DECORATIONS.map(function(d) { return d.prefix; }));
    prefixes.forEach(function(prefix) {
        listKeys(prefix).forEach(function(key) {
            if (!keepIds[key.slice(prefix.length)]) localStorage.removeItem(key);
        });
    });
}

// クラウドの中身を手元へ書く。同じ内容なら書き直さない（開いている画面を無駄に作り直さないため）
function storeCloudContent(row, localId, localMeta) {
    var local = localMeta && readMapContent(localId, localMeta);
    var isSame = !!local && !!row.data && fingerprint(local) === fingerprint(row.data);
    if (!isSame) writeMapContent(localId, row.data);
    setBase(localId, row.data, row.updated_at);
}

// この行の中身を取り寄せる必要があるか（前回そろえたときから更新されていれば必要）
export function needsContent(row, localId) {
    return !localId || readBase(localId).updatedAt !== row.updated_at || !hasLocalContent(localId);
}

// 「クラウドのID → 手元の番号」の対応表（マップ）
export function readMapIds() {
    var byId = {};
    readMetaList().forEach(function(m) { byId[m.id] = m; });
    return readIdTable(MAP_KEY_PREFIX, byId);
}

// クラウドから取得した一覧を手元へ反映する。before は取得を始める前の takeSnapshot()。
// data の項目が無い行は「中身は変わっていない」とみなす
export function applyCloudData(folders, maps, before) {
    var localList = readMetaList();
    var localById = {};
    localList.forEach(function(m) { localById[m.id] = m; });
    var folderIds = readIdTable(FOLDER_KEY_PREFIX, localById);
    var mapIds = readIdTable(MAP_KEY_PREFIX, localById);
    var ids = createIdAllocator(localList);

    // 読み込みの最中に手元で削除されたものは、取得した一覧に残っていても戻さない
    function wasDeletedMeanwhile(localId) {
        return !!(localId && before[localId] && !localById[localId]);
    }
    function changedMeanwhile(localId, part) {
        var local = localById[localId];
        if (!local) return false;
        if (!before[localId]) return true;
        return before[localId][part] !== currentState(local)[part];
    }

    var liveFolders = folders.filter(function(f) { return !wasDeletedMeanwhile(folderIds[f.id]); });
    var liveMaps = maps.filter(function(m) { return !wasDeletedMeanwhile(mapIds[m.id]); });
    // 親子関係を引けるよう、先に全フォルダの番号を決める
    liveFolders.forEach(function(f) { if (!folderIds[f.id]) folderIds[f.id] = ids.next(); });
    liveMaps.forEach(function(m) { if (!mapIds[m.id]) mapIds[m.id] = ids.next(); });

    var folderMetas = liveFolders.map(function(f) {
        var id = folderIds[f.id];
        var keep = !!localById[id] && (!!getPending(PENDING.FOLDER, id) || changedMeanwhile(id, 'meta'));
        return buildFolderMeta(f, id, localById[id], keep, folderIds);
    });
    var writes = [];
    var pageMetas = liveMaps.map(function(m) {
        var id = mapIds[m.id];
        var has = !!localById[id];
        var metaChanged = has && changedMeanwhile(id, 'meta');
        var contentPending = has && !!getPending(PENDING.CONTENT, id);
        var keep = {
            content: contentPending || (has && changedMeanwhile(id, 'content')),
            place: contentPending || metaChanged || (has && !!getPending(PENDING.META, id)),
            star: contentPending || metaChanged,
            state: metaChanged
        };
        if (!keep.content && 'data' in m) writes.push({ id: id, row: m });
        return buildPageMeta(m, id, localById[id], keep, folderIds);
    });

    var inCloud = {};
    folderMetas.concat(pageMetas).forEach(function(m) { inCloud[m.id] = true; });
    var kept = localList.filter(function(m) { return !inCloud[m.id] && shouldKeepMissing(m, before); });
    var isFolder = function(m) { return m.type === 'folder'; };
    var isPage = function(m) { return m.type === 'page'; };
    var metaList = folderMetas.concat(kept.filter(isFolder), kept.filter(isPage), pageMetas);

    // 無くなったフォルダを指しているものは、トップレベルに出す
    var folderExists = {};
    metaList.filter(isFolder).forEach(function(m) { folderExists[m.id] = true; });
    metaList.forEach(function(m) {
        var key = isFolder(m) ? 'parentFolderId' : 'folderId';
        if (m[key] && !folderExists[m[key]]) m[key] = null;
    });

    var keepIds = {};
    metaList.forEach(function(m) { keepIds[m.id] = true; });
    removeOrphans(keepIds);
    liveFolders.forEach(function(f) { writeOrRemove(FOLDER_KEY_PREFIX + folderIds[f.id], f.id); });
    liveMaps.forEach(function(m) { writeOrRemove(MAP_KEY_PREFIX + mapIds[m.id], m.id); });
    writes.forEach(function(w) { storeCloudContent(w.row, w.id, localById[w.id]); });
    try { localStorage.setItem(META_KEY, JSON.stringify(metaList)); } catch(e) {}
    ids.save();
    return metaList;
}

// 手元の控えを全部消す（別のアカウントでログインしたとき）。番号の続きだけは残す
export function clearLocalMaps() {
    removeOrphans({});
    localStorage.removeItem(META_KEY);
    localStorage.removeItem('mindmap-last-active-id');
}
