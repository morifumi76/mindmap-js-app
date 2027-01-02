// クラウド版: 共同編集エンジン
// ----------------------------------------
// Supabase Realtime（Broadcast + Presence）でノード操作を「操作単位」で同期する。
// マップ全体JSONの上書き合戦（消し合い事故）を避けるため、共同編集中の同期は
// すべてこのエンジン経由のイベント（add / text / del / move の4種）で行う。
//
// 仕組みの要点:
// - 送信側: saveState() 後に「前回同期時のツリー」と「現在のツリー」を差分比較して
//   操作イベントを導出する（どの操作経路＝ペースト・複製・取り込みでも漏れなく拾える）
// - 受信側: イベントを自分の mindMapData に適用して再描画。編集中なら編集状態を保持する
// - Undo: 共同編集中は「自分の操作ログ＋逆操作」方式（相手の操作は巻き戻さない）
// - 通信部分は window._supa（storage-supabase.js）に集約。ローカル版では
//   window._supa が存在しないため、このモジュールは一切動作しない
import { deepClone, showToast } from '../utils.js';
import {
    currentMapId,
    editingNodeId,
    getNodeCyanState,
    getNodeGrayoutState,
    getNodeGreenState,
    getNodeHighlightState,
    getNodePinkState,
    getNodeRedTextState,
    mindMapData,
    setEditingNodeId,
    setNodeCyanState,
    setNodeGrayoutState,
    setNodeGreenState,
    setNodeHighlightState,
    setNodePinkState,
    setNodeRedTextState
} from '../state.js';
import { findMetaById, getMapDataKey, isSharedReadonly } from '../storage.js';
import { render } from '../render.js';
import { isValidOp, isValidTree, toSafePeer } from './remote-data.js';

// 色状態（6種）の取得・設定関数の対応表。色の同期イベント（t:'color'）で使う
var COLOR_KINDS = {
    grayout:   { get: getNodeGrayoutState,   set: setNodeGrayoutState },
    highlight: { get: getNodeHighlightState, set: setNodeHighlightState },
    cyan:      { get: getNodeCyanState,      set: setNodeCyanState },
    green:     { get: getNodeGreenState,     set: setNodeGreenState },
    pink:      { get: getNodePinkState,      set: setNodePinkState },
    redtext:   { get: getNodeRedTextState,   set: setNodeRedTextState }
};

// ---- セッション状態 ----
var session = null; // { shareId, isOwner, handle, clientId, nickname, color, mapLocalId }
var lastSyncedTree = null;   // 前回同期時点のツリー（差分の基準）
var lastSyncedExtras = null; // 前回同期時点の色5種＋関連線（JSON文字列で保持）
var reconnectTimer = null;   // 自前の再接続タイマー
var undoStack = [];          // 自分の操作ログ [{ops, inverses}]
var redoStack = [];
var MAX_OP_LOG = 100;
var applyingRemote = false;  // 受信イベント適用中は差分送信しない
var textDebounceTimers = {}; // nodeId → タイマー（入力中の300msデバウンス送信）
var TEXT_DEBOUNCE_MS = 300;
var guestSaveTimer = null;   // ゲストのDB保存デバウンス
var GUEST_SAVE_MS = 800;
var presencePeers = {};      // clientId → { name, color, editing }
var tickTimer = null;
var lastPresenceEditing = null;
var reconnectBannerEl = null;

// ---- 最新状態の受け渡し（参加直後・スリープ復帰・ずれ検知時） ----
// 画面を開いてから部屋に入るまでの間や、スリープ中に届いた操作は受け取れない。
// そのままだと古いツリーのまま編集・保存して他の人の変更を巻き戻してしまうため、
// 参加済みの人から「最新のツリー全体」を受け取って追いつく（sync-req → sync-state）
var SYNC_REPLY_WAIT_MS = 5000;  // 最新状態の返事を待つ時間（誰もいなければ返事は来ない）
var HASH_INTERVAL_MS = 4000;    // ツリーの一致確認（指紋の送信）間隔
var QUIET_MS = 1500;            // 直近にこの時間内の操作があれば一致確認しない（通信中の差を誤検知しないため）
var MISMATCH_LIMIT = 2;         // 連続でこの回数ずれていたら最新状態を取り直す
var syncRequest = null;         // { id, log: [{ op, own }], timer } 返事待ちの要求
var lastOpAt = 0;               // 最後に操作を送受信した時刻（自分の時計）
var mismatchCounts = {};        // 相手のclientId → 連続不一致回数
var hashTimer = null;

// 参加者の色パレット（重複しにくい順番で割り当て）
var COLLAB_COLORS = ['#d9730d', '#0b6e99', '#0f7b6c', '#6940a5', '#ad1a72', '#e03e3e', '#dfab01', '#37352f'];

// 参加者ID（自分が送った操作を自分で受け取らないための識別子）は、画面を開くたびに新しく作る。
// 以前は sessionStorage に保存して使い回していたが、Chrome の「タブを複製」等では
// sessionStorage ごとコピーされるため、2つのタブが同じIDになり、お互いの操作を
// 「自分の操作」と誤認して無視 → 片方が古いツリーのまま保存して階層が巻き戻る事故が起きていた
function makeClientId() {
    return 'c' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function isCollabActive() {
    return !!session;
}

// このマップの共同編集に参加中か（オーナー側）
export function isCollabActiveFor(mapId) {
    return !!session && session.isOwner && String(session.mapLocalId) === String(mapId);
}

export function getCollabSession() {
    return session;
}

// ========================================
// ツリー操作ヘルパー
// ========================================

// id → { node, parent, index } の索引を作る
function indexTree(root) {
    var idx = {};
    (function walk(n, parent, i) {
        idx[n.id] = { node: n, parentId: parent ? parent.id : null, index: i };
        for (var k = 0; k < n.children.length; k++) walk(n.children[k], n, k);
    })(root, null, 0);
    return idx;
}

function findInTree(root, nodeId) {
    var found = null;
    (function walk(n, parent, i) {
        if (found) return;
        if (n.id === nodeId) { found = { node: n, parent: parent, index: i }; return; }
        for (var k = 0; k < n.children.length; k++) walk(n.children[k], n, k);
    })(root, null, 0);
    return found;
}

// ========================================
// 差分検出（前回同期ツリー vs 現在ツリー → 操作イベント列）
// ========================================
function diffTrees(oldRoot, newRoot) {
    var oldIdx = indexTree(oldRoot);
    var newIdx = indexTree(newRoot);
    var ops = [];       // 送信する操作
    var inverses = [];  // 対応する逆操作（自分のUndo用）

    // 追加: 新にあって旧にないノード。親も新規なら親側のサブツリー送信に含まれるので
    // 「親が既存ノード」のものだけをトップレベル追加として送る
    for (var id in newIdx) {
        if (oldIdx[id]) continue;
        var e = newIdx[id];
        if (e.parentId && !oldIdx[e.parentId] && e.parentId !== 'root') continue; // 親ごと追加される
        ops.push({ t: 'add', parentId: e.parentId, index: e.index, node: deepClone(e.node) });
        inverses.push({ t: 'del', nodeId: id });
    }

    // 削除: 旧にあって新にないノード（親が残っているものだけトップレベル削除）
    for (id in oldIdx) {
        if (newIdx[id]) continue;
        e = oldIdx[id];
        if (e.parentId && !newIdx[e.parentId] && e.parentId !== 'root') continue;
        ops.push({ t: 'del', nodeId: id });
        inverses.push({ t: 'add', parentId: e.parentId, index: e.index, node: deepClone(e.node) });
    }

    // 移動・テキスト・リンク変更: 両方に存在するノード
    for (id in newIdx) {
        if (!oldIdx[id]) continue;
        var o = oldIdx[id], n = newIdx[id];
        if (o.node.text !== n.node.text) {
            ops.push({ t: 'text', nodeId: id, text: n.node.text });
            inverses.push({ t: 'text', nodeId: id, text: o.node.text });
        }
        // ハイパーリンクの設定・変更・削除も同期する
        if (JSON.stringify(o.node.hyperlink || null) !== JSON.stringify(n.node.hyperlink || null)) {
            ops.push({ t: 'link', nodeId: id, hyperlink: n.node.hyperlink ? deepClone(n.node.hyperlink) : null });
            inverses.push({ t: 'link', nodeId: id, hyperlink: o.node.hyperlink ? deepClone(o.node.hyperlink) : null });
        }
        if (o.parentId !== n.parentId) {
            ops.push({ t: 'move', nodeId: id, parentId: n.parentId, index: n.index });
            inverses.push({ t: 'move', nodeId: id, parentId: o.parentId, index: o.index });
        } else if (o.parentId === n.parentId && o.index !== n.index) {
            // 同じ親内の並び替え: 生存兄弟同士の相対順が変わった場合のみ move 扱い
            // （兄弟の追加・削除によるインデックスずれは移動ではない）
            if (siblingOrderChanged(oldIdx, newIdx, id, n.parentId)) {
                ops.push({ t: 'move', nodeId: id, parentId: n.parentId, index: n.index });
                inverses.push({ t: 'move', nodeId: id, parentId: o.parentId, index: o.index });
            }
        }
    }
    return { ops: ops, inverses: inverses };
}

// 同一親内で、新旧どちらにも存在する兄弟の相対順が変わったかを判定する
function siblingOrderChanged(oldIdx, newIdx, nodeId, parentId) {
    function survivors(idx) {
        var arr = [];
        for (var id in idx) {
            if (idx[id].parentId === parentId && oldIdx[id] && newIdx[id]) {
                arr.push({ id: id, index: idx[id].index });
            }
        }
        arr.sort(function(a, b) { return a.index - b.index; });
        return arr.map(function(x) { return x.id; });
    }
    var oldOrder = survivors(oldIdx);
    var newOrder = survivors(newIdx);
    return oldOrder.indexOf(nodeId) !== newOrder.indexOf(nodeId);
}

// ========================================
// 操作イベントの適用（受信側・逆操作の適用にも使う）
// 削除済みノードへの操作は仕様どおり黙って無視する
// ========================================
function applyOp(root, op) {
    if (op.t === 'add') {
        if (findInTree(root, op.node.id)) return false; // 重複追加は無視
        var parent = op.parentId ? findInTree(root, op.parentId) : null;
        var parentNode = parent ? parent.node : root;
        if (op.parentId && !parent) return false; // 親が消えていたら無視
        var idx = Math.min(Math.max(op.index || 0, 0), parentNode.children.length);
        parentNode.children.splice(idx, 0, deepClone(op.node));
        return true;
    }
    if (op.t === 'del') {
        var r = findInTree(root, op.nodeId);
        if (!r || !r.parent) return false;
        r.parent.children.splice(r.index, 1);
        return true;
    }
    if (op.t === 'text') {
        r = findInTree(root, op.nodeId);
        if (!r) return false;
        r.node.text = op.text;
        return true;
    }
    if (op.t === 'move') {
        r = findInTree(root, op.nodeId);
        if (!r || !r.parent) return false;
        var dest = op.parentId ? findInTree(root, op.parentId) : null;
        var destNode = dest ? dest.node : root;
        if (op.parentId && !dest) return false;
        // 自分の子孫への移動はツリーを壊すため無視
        if (findInTree(r.node, destNode.id)) return false;
        r.parent.children.splice(r.index, 1);
        var di = Math.min(Math.max(op.index || 0, 0), destNode.children.length);
        destNode.children.splice(di, 0, r.node);
        return true;
    }
    if (op.t === 'link') {
        r = findInTree(root, op.nodeId);
        if (!r) return false;
        if (op.hyperlink) r.node.hyperlink = deepClone(op.hyperlink);
        else delete r.node.hyperlink;
        return true;
    }
    return false;
}

// ========================================
// 全操作共通の適用（受信・Undo・Redoで使用）。
// ツリー系は mindMapData と lastSyncedTree の両方へ、色・関連線は状態ストアへ適用する
// ========================================
function applyOpEverywhere(op) {
    if (op.t === 'color') {
        var kind = COLOR_KINDS[op.kind];
        if (!kind) return false;
        kind.set(deepClone(op.state || {}));
        if (lastSyncedExtras) lastSyncedExtras[op.kind] = JSON.stringify(op.state || {});
        return true;
    }
    if (op.t === 'rel') {
        mindMapData.relations = deepClone(op.relations || []);
        if (lastSyncedExtras) lastSyncedExtras.relations = JSON.stringify(op.relations || []);
        return true;
    }
    var changed = applyOp(mindMapData.root, op);
    if (changed) applyOp(lastSyncedTree, op); // 相手の変更は自分の差分に含めない
    return changed;
}

// 色5種＋関連線の現在値をJSON文字列のスナップショットとして集める
function collectExtras() {
    var extras = {};
    for (var kind in COLOR_KINDS) {
        extras[kind] = JSON.stringify(COLOR_KINDS[kind].get() || {});
    }
    extras.relations = JSON.stringify((mindMapData && mindMapData.relations) || []);
    return extras;
}

// ========================================
// 編集状態を保ったまま再描画する
// 受信イベントの適用は自分の編集中にも起こるため、編集テキストとフォーカスを退避・復元する
// ========================================
export function renderPreservingEditing() {
    var editId = editingNodeId;
    var draftText = null;
    var caret = null;
    if (editId) {
        var el = document.querySelector('[data-id="' + editId + '"] .node-text');
        if (el) {
            draftText = el.innerText;
            caret = getCaretOffsets(el);
        }
    }
    render();
    if (editId && findInTree(mindMapData.root, editId)) {
        var nodeEl = document.querySelector('[data-id="' + editId + '"]');
        var textEl = nodeEl ? nodeEl.querySelector('.node-text') : null;
        if (textEl) {
            if (draftText !== null) textEl.innerText = draftText;
            nodeEl.classList.add('editing');
            nodeEl.style.width = 'auto';
            textEl.contentEditable = 'true';
            textEl.focus();
            // 選択範囲・キャレット位置を元に戻す（新規ノードの「新しいノード」全選択を保たないと、
            // 相手の操作が届いた瞬間に打った文字が既定テキストの後ろに付け足されてしまう）
            setCaretOffsets(textEl, caret);
        }
    } else if (editId) {
        // 編集中のノードが相手の操作で消えた → 編集状態を破棄
        setEditingNodeId(null);
    }
    decorateEditingOutlines();
}

// 要素内の選択範囲を「先頭からの文字数」で取り出す（選択が要素外なら null）
function getCaretOffsets(el) {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    var r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
    function offsetOf(container, offset) {
        var pre = document.createRange();
        pre.selectNodeContents(el);
        pre.setEnd(container, offset);
        return pre.toString().length;
    }
    return { start: offsetOf(r.startContainer, r.startOffset), end: offsetOf(r.endContainer, r.endOffset) };
}

// 文字数で表した選択範囲を要素内に復元する（不明なときはキャレットを末尾へ）
function setCaretOffsets(el, caret) {
    var range = document.createRange();
    range.selectNodeContents(el);
    if (caret) {
        var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        var pos = 0, node, startSet = false;
        while ((node = walker.nextNode())) {
            var len = node.textContent.length;
            if (!startSet && caret.start <= pos + len) { range.setStart(node, caret.start - pos); startSet = true; }
            if (startSet && caret.end <= pos + len) { range.setEnd(node, caret.end - pos); break; }
            pos += len;
        }
        if (!startSet) range.collapse(false);
    } else {
        range.collapse(false);
    }
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
}

// ========================================
// 送信側: saveState() 後の差分検出 → Broadcast
// ========================================
function onLocalSave() {
    if (!session || applyingRemote || !mindMapData || !mindMapData.root) return;
    if (!lastSyncedTree) {
        lastSyncedTree = deepClone(mindMapData.root);
        lastSyncedExtras = collectExtras();
        return;
    }
    var d = sendPendingDiff();
    if (!d) return;
    undoStack.push({ ops: d.ops, inverses: d.inverses });
    if (undoStack.length > MAX_OP_LOG) undoStack.shift();
    redoStack = [];
    persistAfterOwnEdit();
}

// 前回同期ツリーとの差分を操作イベントとして送り、同期基準を更新する。送ったものが無ければ null
function sendPendingDiff() {
    var d = diffTrees(lastSyncedTree, mindMapData.root);

    // 色（5種）・関連線の変更も操作イベントとして拾う
    var extras = collectExtras();
    for (var kind in COLOR_KINDS) {
        if (lastSyncedExtras[kind] !== extras[kind]) {
            d.ops.push({ t: 'color', kind: kind, state: JSON.parse(extras[kind]) });
            d.inverses.push({ t: 'color', kind: kind, state: JSON.parse(lastSyncedExtras[kind]) });
        }
    }
    if (lastSyncedExtras.relations !== extras.relations) {
        d.ops.push({ t: 'rel', relations: JSON.parse(extras.relations) });
        d.inverses.push({ t: 'rel', relations: JSON.parse(lastSyncedExtras.relations) });
    }

    if (d.ops.length === 0) return null;
    for (var i = 0; i < d.ops.length; i++) sendOwnOp(d.ops[i]);
    lastSyncedTree = deepClone(mindMapData.root);
    lastSyncedExtras = extras;
    return d;
}

// 自分の操作を送信する（最新状態の返事待ち中は、返事に含まれない可能性があるので控えておく）
function sendOwnOp(op) {
    op.sender = session.clientId;
    op.ts = Date.now();
    session.handle.sendOp(op);
    lastOpAt = Date.now();
    if (syncRequest) syncRequest.log.push({ op: deepClone(op), own: true });
}

// 入力中のテキストを300msデバウンスでライブ送信する（1文字ごとに送らない）。
// lastSyncedTree は更新しない＝編集確定時の差分で最終テキストが正しく確定・Undo記録される
function onEditingInput(e) {
    if (!session) return;
    var textEl = e.target && e.target.closest ? e.target.closest('.node-text[contenteditable="true"]') : null;
    if (!textEl) return;
    var nodeEl = textEl.closest('.node');
    if (!nodeEl) return;
    var nodeId = nodeEl.dataset.id;
    clearTimeout(textDebounceTimers[nodeId]);
    textDebounceTimers[nodeId] = setTimeout(function() {
        delete textDebounceTimers[nodeId];
        if (!session) return;
        var el = document.querySelector('[data-id="' + nodeId + '"] .node-text');
        if (!el) return;
        var text = el.innerText.replace(/\u200B/g, '');
        session.handle.sendOp({ t: 'text', nodeId: nodeId, text: text, sender: session.clientId, ts: Date.now(), live: true });
        lastOpAt = Date.now();
    }, TEXT_DEBOUNCE_MS);
}

// ========================================
// 受信側
// ========================================
function onRemoteOp(op) {
    if (!session || !isValidOp(op) || op.sender === session.clientId) return;
    // イベントが届いた＝接続は生きている。切断バナーが出ていたら復旧処理を行う
    noteConnectionAlive();
    // 制御メッセージ（最新状態の受け渡し・一致確認）はツリーに適用しない
    if (op.t === 'sync-req') { replyStateSync(op); return; }
    if (op.t === 'sync-state') { adoptStateSync(op); return; }
    if (op.t === 'hash') { onRemoteHash(op); return; }
    lastOpAt = Date.now();
    if (syncRequest) syncRequest.log.push({ op: deepClone(op), own: false });
    applyingRemote = true;
    try {
        // 自分が編集中のノードへのライブテキストは適用しない（後勝ち: 自分の確定が勝つ）
        if (!(op.t === 'text' && op.live && editingNodeId === op.nodeId)) {
            var changed = applyOpEverywhere(op);
            if (changed) {
                renderPreservingEditing();
                persistAfterRemoteOp();
            }
        }
    } finally {
        applyingRemote = false;
    }
}

// ========================================
// 永続化（設計: 直近に編集した人だけが保存する）
// ========================================
function persistAfterOwnEdit() {
    if (session.isOwner) {
        // オーナーは既存の自動保存（storage.js → sync.js のデバウンス）に乗る。ここでは何もしない
        return;
    }
    // ゲストは share_id 経由でデバウンス保存。
    // 色状態（メモリ上）は data の _grayout 等へマージして保存する（オーナーの保存形式と同じ）
    clearTimeout(guestSaveTimer);
    guestSaveTimer = setTimeout(function() {
        guestSaveTimer = null;
        if (!session) return;
        var data = deepClone(mindMapData);
        data._grayout   = deepClone(getNodeGrayoutState());
        data._highlight = deepClone(getNodeHighlightState());
        data._cyan      = deepClone(getNodeCyanState());
        data._green     = deepClone(getNodeGreenState());
        data._pink      = deepClone(getNodePinkState());
        data._redtext   = deepClone(getNodeRedTextState());
        delete data._collapse; // 折りたたみは各自ローカル（DBに保存しない）
        window._supa.updateSharedMapData(session.shareId, data).catch(function() {});
    }, GUEST_SAVE_MS);
}

function persistAfterRemoteOp() {
    // 受信オペでは DB 保存しない（直近編集者が保存する方式）。
    // ただしオーナーはローカルコピーだけ最新化しておく（離脱時フラッシュが古いデータを送らないように）
    if (session.isOwner && currentMapId && !isSharedReadonly()) {
        try { localStorage.setItem(getMapDataKey(currentMapId), JSON.stringify(mindMapData)); } catch (e) {}
    }
}

// ========================================
// プレゼンス（参加者リスト・編集中ノード）
// ========================================
function onPresenceSync(state) {
    presencePeers = {};
    for (var key in state) {
        var metas = state[key];
        if (metas && metas.length > 0) presencePeers[key] = toSafePeer(metas[metas.length - 1]);
    }
    // ニックネーム未入力のゲスト: 既存の「ゲストN」の最大値+1 で自動採番する（初回同期時のみ）
    if (session && session.autoName) {
        session.autoName = false;
        var maxN = 0;
        for (var k in presencePeers) {
            if (k === session.clientId) continue;
            var m = /^ゲスト(\d+)$/.exec(presencePeers[k].name || '');
            if (m && parseInt(m[1], 10) > maxN) maxN = parseInt(m[1], 10);
        }
        session.nickname = 'ゲスト' + (maxN + 1);
        try { sessionStorage.setItem('collab-nickname', session.nickname); } catch (e) {}
        session.handle.updatePresence({ name: session.nickname, color: session.color, editing: null });
    }
    renderAvatars();
    decorateEditingOutlines();
}

function renderAvatars() {
    var box = document.getElementById('collabAvatars');
    if (!session) { if (box) box.remove(); return; }
    if (!box) {
        box = document.createElement('div');
        box.id = 'collabAvatars';
        box.className = 'collab-avatars';
        document.body.appendChild(box);
    }
    box.innerHTML = '';
    var row = document.createElement('div');
    row.className = 'collab-avatar-row';
    var keys = Object.keys(presencePeers);
    for (var i = 0; i < keys.length; i++) {
        var p = presencePeers[keys[i]];
        var av = document.createElement('div');
        av.className = 'collab-avatar';
        av.style.background = p.color || '#999';
        av.textContent = (p.name || '?').charAt(0);
        av.title = p.name || '';
        row.appendChild(av);
    }
    box.appendChild(row);
    // 共同編集ONの表示はオーナー画面上部の共有状態バナー（owner-banner.js）が担う
}

// 「誰がどのノードを編集中か」の色枠＋名前ラベルを描画する
function decorateEditingOutlines() {
    document.querySelectorAll('.collab-editing-label').forEach(function(el) { el.remove(); });
    document.querySelectorAll('.node[data-collab-outline]').forEach(function(el) {
        el.style.boxShadow = '';
        el.removeAttribute('data-collab-outline');
    });
    if (!session) return;
    for (var key in presencePeers) {
        if (key === session.clientId) continue;
        var p = presencePeers[key];
        if (!p.editing) continue;
        var nodeEl = document.querySelector('.node[data-id="' + p.editing + '"]');
        if (!nodeEl) continue;
        nodeEl.style.boxShadow = '0 0 0 2px ' + (p.color || '#999');
        nodeEl.setAttribute('data-collab-outline', '1');
        var label = document.createElement('div');
        label.className = 'collab-editing-label';
        label.textContent = p.name || '';
        label.style.background = p.color || '#999';
        nodeEl.appendChild(label);
    }
}

// 定期処理: 自分の編集中ノードをPresenceへ反映＋色枠の再描画（render で消えるため）
function tick() {
    if (!session) return;
    var editing = editingNodeId || null;
    if (editing !== lastPresenceEditing) {
        lastPresenceEditing = editing;
        session.handle.updatePresence({
            name: session.nickname,
            color: session.color,
            editing: editing
        });
    }
    decorateEditingOutlines();
}

// ========================================
// 接続状態（再接続バナーと自前の再接続管理）
// Supabase側の自動復帰でSUBSCRIBED通知が再発火しないケースがあるため、
// ①切断検知後は3秒ごとにチャンネルへ入り直す ②イベント受信も「復旧の証拠」として扱う
// ========================================
function onStatusChange(status) {
    if (!session) return;
    if (status === 'SUBSCRIBED') {
        // 初回参加: 読み込みから参加までの間に他の人が行った操作を取り戻す
        if (!session.joinedOnce) {
            session.joinedOnce = true;
            requestStateSync(null);
        }
        handleRecovered();
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        session.hadDisconnect = true;
        showReconnectBanner();
        scheduleReconnect();
    }
}

// 切断後にイベントが届いた場合も復旧扱いにする（バナー消去＋最新データ取得）
function noteConnectionAlive() {
    if (session && session.hadDisconnect) handleRecovered();
}

function handleRecovered() {
    if (!session) return;
    hideReconnectBanner();
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (!session.hadDisconnect) return;
    session.hadDisconnect = false;
    // 切断中に取りこぼした操作を埋めるため、DBから最新データを取り直してから同期を再開する
    window._supa.fetchSharedMap(session.shareId).then(function(result) {
        if (!result || !result.data || !session || !isValidTree(result.data.root)) return;
        applyingRemote = true;
        try {
            mindMapData.root = deepClone(result.data.root);
            if (result.data.relations) mindMapData.relations = deepClone(result.data.relations);
            hydrateColorsFromData(result.data);
            lastSyncedTree = deepClone(mindMapData.root);
            lastSyncedExtras = collectExtras();
            renderPreservingEditing();
        } finally {
            applyingRemote = false;
        }
        // DBは保存のデバウンス分だけ遅れることがあるため、参加中の人からも最新状態をもらう
        requestStateSync(null);
    }).catch(function() {});
}

// ========================================
// 最新状態の受け渡しと一致確認
// ========================================

// 参加中の誰か（to=null）または特定の相手に、最新のツリー全体を要求する
function requestStateSync(target) {
    if (!session) return;
    if (syncRequest) clearTimeout(syncRequest.timer);
    var id = session.clientId + '-' + Date.now().toString(36);
    syncRequest = {
        id: id,
        log: [],
        timer: setTimeout(function() { syncRequest = null; }, SYNC_REPLY_WAIT_MS)
    };
    session.handle.sendOp({ t: 'sync-req', reqId: id, to: target || null, sender: session.clientId, ts: Date.now() });
}

// 要求に応じて、自分が送受信済みのツリー（同期基準）を返す。
// 編集中の未確定テキストなどは含めない（確定時に通常の差分で届く）
function replyStateSync(req) {
    if (req.to && req.to !== session.clientId) return;
    if (!lastSyncedTree) return;
    session.handle.sendOp({
        t: 'sync-state', reqId: req.reqId, to: req.sender, sender: session.clientId, ts: Date.now(),
        root: deepClone(lastSyncedTree),
        extras: deepClone(lastSyncedExtras)
    });
}

// 受け取った最新状態を採用する（複数人から返事が来ても最初の1通だけ）。
// 要求後に送受信した操作は返事に含まれていない可能性があるため、上から適用し直す。
// 自分の操作は相手に届いていない可能性もあるので、採用後に差分として送り直す（重複は相手側で無視される）
function adoptStateSync(msg) {
    if (!syncRequest || msg.reqId !== syncRequest.id || msg.to !== session.clientId || !msg.root) return;
    var log = syncRequest.log;
    clearTimeout(syncRequest.timer);
    syncRequest = null;
    applyingRemote = true;
    try {
        mindMapData.root = deepClone(msg.root);
        lastSyncedTree = deepClone(msg.root);
        if (msg.extras) {
            for (var kind in COLOR_KINDS) {
                if (msg.extras[kind] !== undefined) COLOR_KINDS[kind].set(JSON.parse(msg.extras[kind]));
            }
            if (msg.extras.relations !== undefined) mindMapData.relations = JSON.parse(msg.extras.relations);
        }
        lastSyncedExtras = collectExtras();
        for (var i = 0; i < log.length; i++) {
            if (log[i].own) applyOwnOpLocally(log[i].op);
            else applyOpEverywhere(log[i].op);
        }
        renderPreservingEditing();
        persistAfterRemoteOp();
    } finally {
        applyingRemote = false;
    }
    mismatchCounts = {};
    sendPendingDiff();
}

// 自分の操作を、同期基準（lastSyncedTree）には入れずに手元のツリーだけへ適用する
function applyOwnOpLocally(op) {
    if (op.t === 'color') {
        var kind = COLOR_KINDS[op.kind];
        if (kind) kind.set(deepClone(op.state || {}));
        return;
    }
    if (op.t === 'rel') { mindMapData.relations = deepClone(op.relations || []); return; }
    applyOp(mindMapData.root, op);
}

// ---- 一致確認（安全網）----
// 数秒ごとに「同期済みツリーの指紋」を送り合い、ずれが続いていたら、より古い側が最新状態を取り直す。
// 古い側の判定は「最後に操作を送受信してからの経過時間」（各自の時計で測るのでPC間の時計のずれに強い）
function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function(k) {
        return JSON.stringify(k) + ':' + stableStringify(v[k]);
    }).join(',') + '}';
}

function treeFingerprint() {
    var extras = {};
    for (var k in lastSyncedExtras) extras[k] = JSON.parse(lastSyncedExtras[k]);
    var str = stableStringify({ root: lastSyncedTree, extras: extras });
    var h = 5381;
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return h.toString(36) + ':' + str.length;
}

// 一致確認をしてよい「静かな」状態か。未確定の入力がある間（ライブ送信中の文字は同期基準に入らない）や
// 直近に操作があった間は、一時的な差を誤検知しないよう確認しない
function isQuiet() {
    return !syncRequest && !hasUncommittedDraft() && Date.now() - lastOpAt > QUIET_MS;
}

// 編集中のノードに、まだ確定していない入力があるか（編集状態に入っただけなら false）
function hasUncommittedDraft() {
    if (!editingNodeId || !lastSyncedTree) return false;
    var el = document.querySelector('[data-id="' + editingNodeId + '"] .node-text');
    var synced = findInTree(lastSyncedTree, editingNodeId);
    if (!el || !synced) return false;
    return el.innerText.replace(/\u200B/g, '') !== synced.node.text;
}

function hashTick() {
    // 裏に回っているタブは送らない（通信量の節約。表示に戻った時点で onWakeUp が最新状態をもらう）
    if (!session || !lastSyncedTree || !isQuiet() || document.visibilityState === 'hidden') return;
    session.handle.sendOp({ t: 'hash', h: treeFingerprint(), age: Date.now() - lastOpAt, sender: session.clientId, ts: Date.now() });
}

function onRemoteHash(msg) {
    if (!lastSyncedTree || !isQuiet()) return;
    if (msg.h === treeFingerprint()) { mismatchCounts[msg.sender] = 0; return; }
    mismatchCounts[msg.sender] = (mismatchCounts[msg.sender] || 0) + 1;
    if (mismatchCounts[msg.sender] < MISMATCH_LIMIT) return;
    mismatchCounts[msg.sender] = 0;
    var myAge = Date.now() - lastOpAt;
    // 自分の方が長く操作を受け取っていない（＝取りこぼしの可能性が高い）なら相手から取り直す。
    // 同程度なら clientId の大小で片側だけが動く（両者が同時に取り直し合わないように）
    var iAmStaler = myAge > msg.age + QUIET_MS || (Math.abs(myAge - msg.age) <= QUIET_MS && session.clientId > msg.sender);
    if (iAmStaler) requestStateSync(msg.sender);
}

// スリープ復帰・タブ復帰・ネット復帰時は、取りこぼしがあり得るので最新状態をもらう
function onWakeUp() {
    if (document.visibilityState === 'hidden') return;
    if (session) requestStateSync(null);
}

// 3秒ごとにチャンネルへ入り直す（成功すれば onStatus の SUBSCRIBED → handleRecovered が走る）
function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(function() {
        reconnectTimer = null;
        if (!session || !session.hadDisconnect) return;
        try { session.handle.leave(); } catch (e) {}
        session.handle = joinChannel();
        scheduleReconnect(); // 失敗に備えて次回分を予約（成功時は handleRecovered が解除）
    }, 3000);
}

// 取得した data の _grayout 等を現在の色状態ストアへ反映する
// （ゲスト=メモリ上の _sharedData、オーナー=localStorage）
function hydrateColorsFromData(data) {
    var mapping = { grayout: '_grayout', highlight: '_highlight', cyan: '_cyan', green: '_green', pink: '_pink', redtext: '_redtext' };
    for (var kind in mapping) {
        if (data[mapping[kind]]) COLOR_KINDS[kind].set(deepClone(data[mapping[kind]]));
    }
}

function showReconnectBanner() {
    if (reconnectBannerEl) return;
    reconnectBannerEl = document.createElement('div');
    reconnectBannerEl.className = 'collab-reconnect-banner';
    reconnectBannerEl.textContent = '接続が切れました。再接続中…';
    document.body.appendChild(reconnectBannerEl);
}

function hideReconnectBanner() {
    if (reconnectBannerEl) { reconnectBannerEl.remove(); reconnectBannerEl = null; }
}

// ========================================
// Undo / Redo（共同編集中: 自分の操作だけを巻き戻す）
// ========================================
export function collabUndo() {
    if (!session || undoStack.length === 0) { showToast('戻す操作がありません'); return; }
    var entry = undoStack.pop();
    applyingRemote = true;
    try {
        // 逆操作を逆順に適用（相手に消されたノード等は黙ってスキップ）
        for (var i = entry.inverses.length - 1; i >= 0; i--) {
            var inv = entry.inverses[i];
            if (applyOpEverywhere(inv)) sendOwnOp(inv);
        }
        renderPreservingEditing();
        persistAfterOwnEditImmediateSafe();
    } finally {
        applyingRemote = false;
    }
    redoStack.push(entry);
    showToast('元に戻しました');
}

export function collabRedo() {
    if (!session || redoStack.length === 0) { showToast('やり直す操作がありません'); return; }
    var entry = redoStack.pop();
    applyingRemote = true;
    try {
        for (var i = 0; i < entry.ops.length; i++) {
            var op = entry.ops[i];
            if (applyOpEverywhere(op)) sendOwnOp(op);
        }
        renderPreservingEditing();
        persistAfterOwnEditImmediateSafe();
    } finally {
        applyingRemote = false;
    }
    undoStack.push(entry);
    showToast('やり直しました');
}

// Undo/Redo 直後の保存（オーナーは storage 経由、ゲストはデバウンス保存）
function persistAfterOwnEditImmediateSafe() {
    if (!session) return;
    if (session.isOwner) {
        if (currentMapId && !isSharedReadonly()) {
            try { localStorage.setItem(getMapDataKey(currentMapId), JSON.stringify(mindMapData)); } catch (e) {}
            if (typeof window._supaQueueSync === 'function') window._supaQueueSync(currentMapId);
        }
    } else {
        persistAfterOwnEdit();
    }
}

// ========================================
// セッションの開始・終了
// ========================================

export function startCollabSession(opts) {
    // opts: { shareId, isOwner, nickname, mapLocalId }
    // nickname が空のゲストは presence 同期後に「ゲストN」で自動採番される
    if (session) stopCollabSession();
    var clientId = makeClientId();
    var color = COLLAB_COLORS[Math.abs(hashCode(clientId)) % COLLAB_COLORS.length];
    session = {
        shareId: opts.shareId,
        isOwner: !!opts.isOwner,
        nickname: opts.nickname || 'ゲスト',
        autoName: !opts.nickname,
        color: color,
        clientId: clientId,
        mapLocalId: opts.mapLocalId || null,
        hadDisconnect: false,
        joinedOnce: false,
        handle: null
    };
    lastSyncedTree = (mindMapData && mindMapData.root) ? deepClone(mindMapData.root) : null;
    lastSyncedExtras = collectExtras();
    undoStack = [];
    redoStack = [];
    presencePeers = {};
    session.handle = joinChannel();
    document.addEventListener('input', onEditingInput, true);
    tickTimer = setInterval(tick, 400);
    hashTimer = setInterval(hashTick, HASH_INTERVAL_MS);
    document.addEventListener('visibilitychange', onWakeUp);
    window.addEventListener('online', onWakeUp);
    renderAvatars();
}

// 現在のセッション情報でRealtimeチャンネルへ参加する（初回参加・再接続の共通処理）
function joinChannel() {
    return window._supa.collabJoin(session.shareId, {
        clientId: session.clientId,
        presence: { name: session.nickname, color: session.color, editing: lastPresenceEditing },
        onOp: onRemoteOp,
        onPresence: onPresenceSync,
        onStatus: onStatusChange,
        onEnd: function() { if (window._collabOnEnded) window._collabOnEnded(); }
    });
}

export function stopCollabSession() {
    if (!session) return;
    try { session.handle.leave(); } catch (e) {}
    document.removeEventListener('input', onEditingInput, true);
    document.removeEventListener('visibilitychange', onWakeUp);
    window.removeEventListener('online', onWakeUp);
    clearInterval(tickTimer);
    clearInterval(hashTimer);
    if (syncRequest) clearTimeout(syncRequest.timer);
    syncRequest = null;
    mismatchCounts = {};
    lastOpAt = 0;
    clearTimeout(guestSaveTimer);
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    for (var k in textDebounceTimers) clearTimeout(textDebounceTimers[k]);
    textDebounceTimers = {};
    session = null;
    lastSyncedTree = null;
    lastSyncedExtras = null;
    presencePeers = {};
    hideReconnectBanner();
    var box = document.getElementById('collabAvatars');
    if (box) box.remove();
    decorateEditingOutlines();
}

// オーナーが共同編集を終了するとき: 終了イベントを全員に送ってから退室する
export function broadcastCollabEnd() {
    if (!session) return;
    try { session.handle.sendEnd(); } catch (e) {}
}

function hashCode(str) {
    var h = 0;
    for (var i = 0; i < str.length; i++) {
        h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return h;
}

// ========================================
// オーナーの自動参加ウォッチャー
// 開いているマップが「共有ON＋共同編集ON」なら部屋に入り、
// 別マップへ切り替えたり共同編集がOFFになったら退室する
// ========================================
function ownerWatchTick() {
    if (window._collabGuest || window._isReadOnly) return; // ゲスト・閲覧ビューは対象外
    var meta = currentMapId ? findMetaById(currentMapId) : null;
    var want = !!(meta && meta.isPublic && meta.allowCollab && meta.shareId);
    if (session && session.isOwner) {
        if (!want || String(session.mapLocalId) !== String(currentMapId)) {
            stopCollabSession();
        }
    }
    // 開いた直後の「最新の取り込み」が済んでから参加する（古い内容のまま参加しないため）
    if (!session && want && !(window._isRefreshing && window._isRefreshing())) {
        startCollabSession({
            shareId: meta.shareId,
            isOwner: true,
            nickname: 'オーナー',
            mapLocalId: currentMapId
        });
    }
}

document.addEventListener('DOMContentLoaded', function() {
    if (!window._supa) return; // ローカル版では一切動作しない
    setInterval(ownerWatchTick, 1000);
});

// history.js から参照するフック（共通コード側は window 経由で疎結合にする）
window._collabEngine = {
    isActive: isCollabActive,
    isActiveFor: isCollabActiveFor,
    onLocalSave: onLocalSave,
    undo: collabUndo,
    redo: collabRedo
};
