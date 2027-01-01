// クラウド版: マップの中身をクラウドへ送る。
//
// 「前回そろえたときから、ほかの画面で変わっていない」場合だけ上書きする。
// 変わっていたら、手元の編集を別のマップに分けて、どちらの編集も残す（map-fork.js）
import { fingerprint, isSameStar, noteSending, readBase, setBase, starOf } from './cloud-version.js';
import { findLocalMeta, readMapContent, setLocalStar, writeMapContent } from './local-cache.js';
import { forkMap } from './map-fork.js';
import { PENDING, clearPending, getPending, markPending } from './pending-store.js';

var MAX_ATTEMPTS = 6;        // 確認と送信をくり返す上限（超えたら、あとで送り直す）
var LOCK_TIMEOUT_MS = 15000; // ほかのタブの送信を待つ上限
var DUPLICATE_KEY = '23505'; // 同じIDの行がすでにある

// 同じマップの送信を、タブをまたいで1件ずつにする
function withMapLock(uuid, run) {
    if (!navigator.locks) return run();
    var controller = new AbortController();
    var timer = setTimeout(function() { controller.abort(); }, LOCK_TIMEOUT_MS);
    var started = false;
    return navigator.locks.request('mindmap-save-' + uuid, { signal: controller.signal }, function() {
        started = true;
        clearTimeout(timer);
        return run();
    }).catch(function(err) {
        clearTimeout(timer);
        if (started) throw err;
        return run(); // ほかのタブが止まっていて順番が来ない。送る直前の確認があるので、そのまま送ってよい
    });
}

// 共同編集に参加中の画面は、全員の編集がそろっているのでそのまま上書きする（従来どおり）
function isInCollab(localId) {
    var engine = window._collabEngine;
    return !!(engine && engine.isActiveFor && engine.isActiveFor(localId));
}

// 手元の今の内容。印と中身を同時に読み、送信中に次の編集が入ったことを見分けられるようにする
function readLocal(localId, fallbackData) {
    var meta = findLocalMeta(localId, 'page');
    var token = getPending(PENDING.CONTENT, localId);
    if (!meta || !token) return null;
    var data = readMapContent(localId, meta) || fallbackData;
    if (!data) return null;
    return { meta: meta, token: token, data: data, hash: fingerprint(data), star: starOf(data) };
}

function checked(result) {
    if (result.error) throw result.error;
    return result.data;
}

function finish(localId, local, updatedAt) {
    setBase(localId, local.data, updatedAt);
    clearPending(PENDING.CONTENT, localId, local.token);
}

// 条件に合うときだけ上書きする。更新日時を返す（合わなければ null）
async function updateContent(db, uuid, data, expectedUpdatedAt) {
    var query = db.from('maps').update({ data: data }).eq('id', uuid);
    if (expectedUpdatedAt) query = query.eq('updated_at', expectedUpdatedAt);
    var rows = checked(await query.select('id, updated_at'));
    return rows.length > 0 ? rows[0].updated_at : null;
}

// クラウドに無いマップを作る。同時に作られていたら null
async function insertMap(db, target, local) {
    var result = await db.from('maps').insert({
        id: target.uuid,
        user_id: target.userId,
        name: local.meta.name,
        data: local.data,
        folder_id: local.meta.folderId ? target.toFolderUuid(local.meta.folderId) : null
    }).select('id, updated_at');
    if (result.error && result.error.code === DUPLICATE_KEY) return null;
    return checked(result)[0].updated_at;
}

// お気に入りは、手元で変えたときだけ手元を優先する
function settleStar(localId, localStar, baseStar, cloudStar) {
    var isLocalUntouched = isSameStar(localStar, baseStar);
    if (isLocalUntouched && !isSameStar(localStar, cloudStar)) setLocalStar(localId, cloudStar);
    return isLocalUntouched || isSameStar(localStar, cloudStar);
}

// 元のマップがクラウドの内容に置きかわったあと、お気に入りだけ手元で変えていれば続けて送る
function keepStarChange(localId, local, base, row) {
    if (settleStar(localId, local.star, base.star, starOf(row.data))) return;
    markPending(PENDING.CONTENT, localId);
}

// 手元では編集していなかった → クラウドの内容を取り込む
function adoptCloud(localId, local, base, row) {
    writeMapContent(localId, row.data);
    setBase(localId, row.data, row.updated_at);
    clearPending(PENDING.CONTENT, localId);
    keepStarChange(localId, local, base, row);
    if (window._onMapContentReplaced) window._onMapContentReplaced(localId);
}

// 両方で編集していた → 手元の編集を別のマップに分ける
function splitEdits(localId, local, base, row) {
    var copy = forkMap(localId, row);
    keepStarChange(localId, local, base, row);
    if (window._onMapForked) window._onMapForked({ originalId: localId, copyId: copy.id, copyName: copy.name });
    return copy.id;
}

// クラウドの今の内容と比べて、次にどうするかを決める
function resolve(localId, local, base, row) {
    var cloudHash = row.data ? fingerprint(row.data) : null;
    var isKnown = !row.data || cloudHash === base.hash || cloudHash === local.hash || base.sent.indexOf(cloudHash) !== -1;
    if (isKnown) {
        // ほかの画面で中身は変わっていない（名前の変更・共有の切り替え・返事が届かなかった送信など）
        var isStarSettled = !row.data || settleStar(localId, local.star, base.star, starOf(row.data));
        if (cloudHash === local.hash && isStarSettled) finish(localId, { data: row.data, token: local.token }, row.updated_at);
        return { expected: row.updated_at };
    }
    if (local.hash === base.hash) { adoptCloud(localId, local, base, row); return {}; }
    return { copyId: splitEdits(localId, local, base, row) };
}

// target: { localId, uuid, userId, toFolderUuid, isDeleted, fallbackData }
// 手元の編集を別のマップに分けたときは、その番号を返す
async function push(db, target) {
    var localId = target.localId;
    var expected = null;
    var copyId = null;
    for (var i = 0; i < MAX_ATTEMPTS; i++) {
        var local = readLocal(localId, target.fallbackData);
        // 削除済み、またはほかのタブが送り終えた
        if (!local || target.isDeleted()) { clearPending(PENDING.CONTENT, localId); return copyId; }

        var base = readBase(localId); // noteSending の前に読む（今から送る内容を「送信済み」に含めない）
        var inCollab = isInCollab(localId);
        if (!inCollab && !base.sent.length && base.hash === local.hash && isSameStar(base.star, local.star)) {
            clearPending(PENDING.CONTENT, localId, local.token); // 元に戻したなどで、送るものが無い
            return copyId;
        }

        noteSending(localId, local.hash);
        var updatedAt = null;
        if (inCollab) updatedAt = await updateContent(db, target.uuid, local.data, null);
        else if (expected || base.updatedAt) updatedAt = await updateContent(db, target.uuid, local.data, expected || base.updatedAt);
        if (updatedAt) { finish(localId, local, updatedAt); return copyId; }

        var rows = checked(await db.from('maps').select('id, data, updated_at').eq('id', target.uuid));
        // 確認している間に次の編集が入った・削除された → 手元を読み直す
        if (getPending(PENDING.CONTENT, localId) !== local.token || target.isDeleted()) continue;
        if (rows.length === 0) {
            // ほかの画面で削除され、手元でも編集していない → 作り直さない
            if (base.hash === local.hash && !base.sent.length) { clearPending(PENDING.CONTENT, localId); return copyId; }
            updatedAt = await insertMap(db, target, local);
            if (updatedAt) { finish(localId, local, updatedAt); return copyId; }
            continue;
        }
        var next = resolve(localId, local, base, rows[0]);
        expected = next.expected || null;
        copyId = next.copyId || copyId;
    }
    throw new Error('Map was not saved: it kept changing');
}

export function uploadMap(db, target) {
    return withMapLock(target.uuid, function() { return push(db, target); });
}
