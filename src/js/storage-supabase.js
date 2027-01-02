// ========================================
// クラウド版用 保存アダプター（Storage Adapter for Cloud）
// ----------------------------------------
// Supabase（保存・ログイン・共有）の実装を1ファイルに集約。
// esbuild で IIFE バンドルされ、API を window._supa として公開する。
//
// 同じ契約（window._supa にぶら下がる関数群）でローカル版を作る場合は
// src/js/storage-local.js として別途実装し、ビルド時に出し分ける。
// ========================================

import { createClient } from '@supabase/supabase-js';
import { fingerprint, setBase } from './cloud/cloud-version.js';
import { fetchChanges } from './cloud/fetch-maps.js';
import {
    FOLDER_KEY_PREFIX,
    MAP_KEY_PREFIX,
    applyCloudData,
    clearLocalMaps,
    findLocalMeta,
    readMapContent,
    readMetaList,
    takeSnapshot
} from './cloud/local-cache.js';
import { uploadMap } from './cloud/map-upload.js';
import {
    PENDING,
    clearAllPending,
    clearPending,
    getPending,
    hasAnyPending,
    listPending,
    markPending
} from './cloud/pending-store.js';

const SUPABASE_URL = 'https://aobeqireuzbovcrgbzqj.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFvYmVxaXJldXpib3ZjcmdienFqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM3MzYyMzAsImV4cCI6MjA4OTMxMjIzMH0.xecJ7YzpVmxnf1W16WulhJKEF0c-QKLFrMk0KUxRMTA';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const MIGRATED_KEY = 'mindmap-migrated-supabase';
// ログインが切れているとき。成功扱いにせず、印を残して送り直しの対象にする
const NOT_SIGNED_IN = 'Not signed in';
const OWNER_KEY    = 'mindmap-supabase-owner'; // 手元の控えがどのアカウントのものか

// クライアント側で UUID v4 を生成（通信中断でも UUID が保持されるよう、insert 前に確定させるため）
function generateUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        const r = Math.random() * 16 | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

// ---- Auth ----
async function login(email, password) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data.user;
}

async function logout() {
    await supabase.auth.signOut();
}

async function getCurrentUser() {
    const { data: { user } } = await supabase.auth.getUser();
    return user;
}

function onAuthStateChange(callback) {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
        callback(session ? session.user : null, event);
    });
    return () => subscription.unsubscribe();
}

async function updatePassword(newPassword) {
    const { data, error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
    return data;
}

// 招待リンクか判定（URLハッシュに type=invite が含まれる）
function isInviteHash() {
    var hash = window.location.hash;
    return hash.indexOf('type=invite') !== -1 || hash.indexOf('type=signup') !== -1;
}

// ---- ID mapping helpers ----
function getSupabaseMapId(localId) {
    return localStorage.getItem(MAP_KEY_PREFIX + localId);
}
function setSupabaseMapId(localId, uuid) {
    localStorage.setItem(MAP_KEY_PREFIX + localId, uuid);
}
function getSupabaseFolderId(localId) {
    return localStorage.getItem(FOLDER_KEY_PREFIX + localId);
}
function setSupabaseFolderId(localId, uuid) {
    localStorage.setItem(FOLDER_KEY_PREFIX + localId, uuid);
}

// ---- 未送信の変更を送り直す ----
// 前回クラウドに届かなかった変更（オフライン・タブを閉じた等）を送る。
// 1件失敗しても残りは続ける。失敗したものは印が残るので、次の機会にまた送る。
// 全部送れたら true
let resendInFlight = null;

function resendPending() {
    if (!resendInFlight) {
        resendInFlight = resendAll().finally(() => { resendInFlight = null; });
    }
    return resendInFlight;
}

async function resendAll() {
    if (!hasAnyPending()) return true;
    if (!await getCurrentUser()) return false;
    // フォルダ → マップの順（マップは入れ先のフォルダが先に必要）
    for (const id of sortParentsFirst(listPending(PENDING.FOLDER))) {
        const meta = findLocalMeta(id, 'folder');
        if (!meta) { clearPending(PENDING.FOLDER, id); continue; }
        await tryResend(() => saveFolder(id, meta.name, meta.order || 0, meta.parentFolderId));
    }
    for (const id of listPending(PENDING.CONTENT)) {
        const meta = findLocalMeta(id, 'page');
        const data = meta && readMapContent(id, meta);
        if (!data) { clearPending(PENDING.CONTENT, id); continue; }
        await tryResend(() => saveMap(id, meta.name, data, meta.folderId));
    }
    for (const id of listPending(PENDING.META)) {
        const meta = findLocalMeta(id, 'page');
        if (!meta) { clearPending(PENDING.META, id); continue; }
        await tryResend(() => saveMapMeta(id, meta.name, meta.folderId));
    }
    return !hasAnyPending();
}

async function tryResend(send) {
    try { await send(); } catch(e) { console.warn('[sync] resend failed', e); }
}

// 親フォルダが子より先に来るように並べる
function sortParentsFirst(folderIds) {
    const metaList = readMetaList();
    const depthOf = (id) => {
        let depth = 0;
        let meta = metaList.find(m => m.id === id);
        while (meta && meta.parentFolderId && depth < metaList.length) {
            const parentId = meta.parentFolderId;
            meta = metaList.find(m => m.id === parentId);
            depth++;
        }
        return depth;
    };
    return folderIds.slice().sort((a, b) => depthOf(a) - depthOf(b));
}

// ---- Load all user data from Supabase into localStorage ----
async function loadUserData() {
    const user = await getCurrentUser();
    if (!user) return false;

    // 別のアカウントの控えが残っていたら混ざらないように片付ける
    const owner = localStorage.getItem(OWNER_KEY);
    if (owner && owner !== user.id) {
        clearLocalMaps();
        clearAllPending();
    }
    try { localStorage.setItem(OWNER_KEY, user.id); } catch(e) {}

    // 前回の未送信分を先に送って Supabase へ追いつかせる。送れなかったものは手元の内容を残す
    try { await resendPending(); } catch(e) {}

    const before = takeSnapshot();
    const [{ data: folders, error: fErr }, { data: maps, error: mErr }] = await Promise.all([
        supabase.from('folders').select('*').eq('user_id', user.id).order('sort_order'),
        supabase.from('maps').select('*').eq('user_id', user.id).order('updated_at', { ascending: false })
    ]);
    if (fErr) throw fErr;
    if (mErr) throw mErr;

    // New user with no data
    if (folders.length === 0 && maps.length === 0) return false;

    const pages = applyCloudData(folders, maps, before).filter(m => m.type === 'page');
    try { localStorage.setItem('mindmap-migrated-v4', '1'); } catch(e) {}
    settleOpenMap(pages);
    return true;
}

// ---- 開いたまま最新を取り込む ----
// opts.skipContentOf: 共同編集中のマップ（中身は画面のほうが新しい）
// opts.canApply: 反映する直前に呼び、false なら反映しない（手元の別の保存と重なったとき）
// 戻り値: 反映したら true
async function refreshUserData(opts) {
    const user = await getCurrentUser();
    if (!user || localStorage.getItem(OWNER_KEY) !== user.id) return false;
    try { await resendPending(); } catch(e) {}

    const before = takeSnapshot();
    const { folders, maps } = await fetchChanges(supabase, user.id, opts.skipContentOf);
    // 何も返らないのはログインが切れたときなど。手元の一覧を空にしない
    if (folders.length === 0 && maps.length === 0) return false;
    if (localStorage.getItem(OWNER_KEY) !== user.id || !opts.canApply()) return false;
    const isAlive = (row) => !deletedHere.uuids.has(row.id);
    applyCloudData(folders.filter(isAlive), maps.filter(isAlive), before);
    return true;
}

// 最後に開いていたマップ・URLの ?id= が削除済みなら、開けるマップに直す
function settleOpenMap(pages) {
    const exists = (id) => pages.some(m => m.id === id);
    try {
        if (!exists(parseInt(localStorage.getItem('mindmap-last-active-id'), 10))) {
            const first = pages.find(m => !m.archived) || pages[0];
            if (first) localStorage.setItem('mindmap-last-active-id', String(first.id));
        }
        const url = new URL(window.location.href);
        const requested = url.searchParams.get('id');
        if (requested !== null && !exists(parseInt(requested, 10))) {
            url.searchParams.delete('id');
            window.history.replaceState(null, '', url.toString());
        }
    } catch(e) {}
}

// ---- Save map to Supabase ----
const mapSaves = {};                   // localId → 送信中の保存（終わるのを待つためのもの）
let folderSaves = Promise.resolve();   // フォルダの保存は1件ずつ順番に送る

// 送信の成否にかかわらず、終わるのを待つ
function settled(promise) {
    return Promise.resolve(promise).then(() => {}, () => {});
}

function saveMap(localId, name, data, localFolderId) {
    // 印は通信前に付ける（途中でタブを閉じても、次に開いたとき送り直せるように）。
    // 実際に送る内容は、送る直前に手元から読む（map-upload.js）
    if (!getPending(PENDING.CONTENT, localId)) markPending(PENDING.CONTENT, localId);
    const request = sendMap(localId, data, localFolderId);
    mapSaves[localId] = settled(request);
    return request;
}

async function sendMap(localId, data, localFolderId) {
    // 新規マップは UUID をクライアント側で先に発行してから保存。
    // こうすると通信中断・タブクローズで insert が中断されても、
    // 次回の送り直しで同じ UUID を使うため重複行が発生しない。
    let uuid = getSupabaseMapId(localId);
    if (!uuid) {
        uuid = generateUuid();
        setSupabaseMapId(localId, uuid);
    }

    const user = await getCurrentUser();
    if (!user) throw new Error(NOT_SIGNED_IN);
    if (localFolderId && getPending(PENDING.FOLDER, localFolderId)) await folderSaves;

    const copyId = await uploadMap(supabase, {
        localId,
        uuid,
        userId: user.id,
        fallbackData: data,
        toFolderUuid: getSupabaseFolderId,
        isDeleted: () => deletedHere.uuids.has(uuid)
    });
    if (copyId) await saveLocalMap(copyId); // ほかの画面の編集と分けた分も、続けて保存する
}

// 手元にある内容でマップを保存する
async function saveLocalMap(localId) {
    const meta = findLocalMeta(localId, 'page');
    const data = meta && readMapContent(localId, meta);
    if (data) await saveMap(localId, meta.name, data, meta.folderId);
}

// 共同編集を終えた直後に呼ぶ。最後に保存したのがゲストでも「ほかの画面の編集」とみなさないよう、
// クラウドの今の内容を「そろっている内容」として控え、画面の内容と違えば画面のほうを送る
async function trustCloudVersion(localId) {
    const uuid = getSupabaseMapId(localId);
    const meta = findLocalMeta(localId, 'page');
    if (!uuid || !meta) return;
    const { data: rows, error } = await supabase.from('maps').select('id, data, updated_at').eq('id', uuid);
    if (error) throw error;
    if (rows.length === 0 || !rows[0].data) return;
    setBase(localId, rows[0].data, rows[0].updated_at);
    const local = readMapContent(localId, meta);
    if (local && fingerprint(local) !== fingerprint(rows[0].data)) await saveLocalMap(localId);
}

// マップの名前と入っているフォルダだけを保存する。
// 中身（data 列）は送らないので、ほかの画面で進んだ編集を上書きしない
async function saveMapMeta(localId, name, localFolderId) {
    const token = markPending(PENDING.META, localId);
    const user = await getCurrentUser();
    if (!user) throw new Error(NOT_SIGNED_IN);
    await mapSaves[localId]; // 作成直後の名前変更: 作成の保存が終わってから送る
    if (localFolderId && getPending(PENDING.FOLDER, localFolderId)) await folderSaves;

    const uuid = getSupabaseMapId(localId);
    let isInCloud = false;
    if (uuid) {
        const { data: updated, error } = await supabase.from('maps').update({
            name,
            folder_id: localFolderId ? getSupabaseFolderId(localFolderId) : null
        }).eq('id', uuid).select('id');
        if (error) throw error;
        isInCloud = updated.length > 0;
    }

    // クラウドにまだ無いマップは、中身ごと保存する
    if (!isInCloud) {
        const meta = findLocalMeta(localId, 'page');
        const data = meta && readMapContent(localId, meta);
        if (data) await saveMap(localId, name, data, localFolderId);
    }
    clearPending(PENDING.META, localId, token);
}

// ---- Delete map from Supabase ----
// この画面で削除したもの。送信中の保存や最新の取り込みと重なっても、復活させないために覚えておく
const deletedHere = { uuids: new Set(), localIds: new Set() };

function wasDeletedHere(localId) {
    return deletedHere.localIds.has(String(localId));
}

async function deleteMap(localId) {
    deletedHere.localIds.add(String(localId));
    const uuid = getSupabaseMapId(localId);
    if (!uuid) return;
    deletedHere.uuids.add(uuid);
    await supabase.from('maps').delete().eq('id', uuid);
    localStorage.removeItem(MAP_KEY_PREFIX + localId);
}

// ---- Save folder to Supabase ----
// parentLocalId: 親フォルダの番号（トップレベルなら null）。省略すると階層が外れるので必ず渡す
function saveFolder(localId, name, sortOrder, parentLocalId) {
    const token = markPending(PENDING.FOLDER, localId);
    // UUID は送信前に確定させる（送り直しで同じフォルダが2つできるのを防ぐ）
    if (!getSupabaseFolderId(localId)) setSupabaseFolderId(localId, generateUuid());
    const request = folderSaves.then(() => sendFolder(localId, name, sortOrder, parentLocalId, token));
    folderSaves = settled(request);
    return request;
}

async function sendFolder(localId, name, sortOrder, parentLocalId, token) {
    const user = await getCurrentUser();
    if (!user) throw new Error(NOT_SIGNED_IN);
    const { error } = await supabase.from('folders').upsert({
        id: getSupabaseFolderId(localId),
        user_id: user.id,
        name,
        sort_order: sortOrder || 0,
        parent_folder_id: parentLocalId ? (getSupabaseFolderId(parentLocalId) || null) : null
    });
    if (error) throw error;
    clearPending(PENDING.FOLDER, localId, token);
}

// ---- Delete folder from Supabase ----
async function deleteFolder(localId) {
    const uuid = getSupabaseFolderId(localId);
    if (!uuid) return;
    deletedHere.uuids.add(uuid);
    await supabase.from('folders').delete().eq('id', uuid);
    localStorage.removeItem(FOLDER_KEY_PREFIX + localId);
}

// ---- Archive ----
const ARCHIVE_CHUNK_SIZE = 50; // 1回の通信で更新する件数（URLが長くなりすぎるのを防ぐ）

// アーカイブ状態をまとめて更新する。マップの中身（data 列）には触れないので、
// 共同編集中のゲストの編集を上書きしない
async function setMapsArchived(localIds, archived) {
    const uuids = localIds.map(getSupabaseMapId);
    if (uuids.some(uuid => !uuid)) throw new Error('Map not synced to Supabase yet');
    for (let i = 0; i < uuids.length; i += ARCHIVE_CHUNK_SIZE) {
        const chunk = uuids.slice(i, i + ARCHIVE_CHUNK_SIZE);
        const { data, error } = await supabase.from('maps').update({ archived: !!archived }).in('id', chunk).select('id');
        if (error) throw error;
        if (data.length !== chunk.length) throw new Error('Some maps were not updated');
    }
}

// ---- Share ----
const SHARE_ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SHARE_ID_LENGTH = 16;

// 番号を推測して開かれないよう、推測しにくい乱数で作る
function generateShareId() {
    const numbers = crypto.getRandomValues(new Uint32Array(SHARE_ID_LENGTH));
    return Array.from(numbers, n => SHARE_ID_CHARS[n % SHARE_ID_CHARS.length]).join('');
}

// 共有の設定を変える。ログインが切れていると、エラーにならずに「0件」や「設定は元のまま」で
// 返ってくるので、実際に変わったことを値で確かめる（公開されたままなのに「オフ」と表示されるのを防ぐ）
async function updateShareSettings(uuid, values) {
    const { data, error } = await supabase.from('maps').update(values).eq('id', uuid).select('is_public, share_id, allow_collab');
    if (error) throw error;
    const isChanged = data.length === 1 && Object.keys(values).every(key => data[0][key] === values[key]);
    if (!isChanged) throw Object.assign(new Error('Map was not updated'), { code: 'NOT_UPDATED' });
}

async function enableShare(localId) {
    const uuid = getSupabaseMapId(localId);
    if (!uuid) throw new Error('Map not synced to Supabase yet');
    const shareId = generateShareId();
    // 編集の許可が残ったまま公開しないよう、同時に下ろす
    await updateShareSettings(uuid, { is_public: true, share_id: shareId, allow_collab: false });
    return shareId;
}

async function disableShare(localId) {
    const uuid = getSupabaseMapId(localId);
    if (!uuid) return;
    await updateShareSettings(uuid, { is_public: false });
}

// 調べられなかったときは例外にする（「共有していない」と取り違えないように）
async function getShareInfo(localId) {
    const uuid = getSupabaseMapId(localId);
    if (!uuid) return null;
    const { data, error } = await supabase.from('maps').select('is_public, share_id, allow_collab').eq('id', uuid).single();
    if (error) throw error;
    return data;
}

// 共有リンクの番号に合うマップを1件だけ受け取る（ログイン不要）。見つからなければ null。
// 表を直接読まず、番号を確かめる関数を通す（docs/notes/20270102_share-access-db-change.md）
async function fetchSharedMap(shareId) {
    const { data, error } = await supabase.rpc('get_shared_map', { p_share_id: shareId });
    if (error) throw error;
    return (data && data[0]) || null;
}

// ---- Collaboration（共同編集）----

// 共同編集フラグの切り替え（オーナーのみ。RLS上ゲストからは変更不可）
async function setCollabEnabled(localId, on) {
    const uuid = getSupabaseMapId(localId);
    if (!uuid) throw new Error('Map not synced to Supabase yet');
    await updateShareSettings(uuid, { allow_collab: !!on });
}

// ゲスト用のデータ保存（ログイン不要）。
// 番号が合い、共同編集ONのマップの data 列だけを、データベース側の関数が更新する
async function updateSharedMapData(shareId, data) {
    const { data: isSaved, error } = await supabase.rpc('save_shared_map', { p_share_id: shareId, p_data: data });
    if (error) throw error;
    if (!isSaved) throw new Error('Shared map was not updated');
}

// Realtimeチャンネル（部屋）に参加する。1マップ = 1チャンネル（map:{share_id}）。
// Broadcast でノード操作イベントを送受信し、Presence で参加者リストを共有する。
// 戻り値のハンドルで送信・プレゼンス更新・退室を行う
function collabJoin(shareId, opts) {
    const channel = supabase.channel('map:' + shareId, {
        config: {
            broadcast: { self: false },
            presence: { key: opts.clientId }
        }
    });
    channel.on('broadcast', { event: 'op' }, (msg) => {
        if (opts.onOp) opts.onOp(msg.payload);
    });
    channel.on('broadcast', { event: 'end' }, () => {
        if (opts.onEnd) opts.onEnd();
    });
    channel.on('presence', { event: 'sync' }, () => {
        if (opts.onPresence) opts.onPresence(channel.presenceState());
    });
    channel.subscribe((status) => {
        if (opts.onStatus) opts.onStatus(status);
        if (status === 'SUBSCRIBED' && opts.presence) {
            channel.track(opts.presence);
        }
    });
    return {
        sendOp: (op) => channel.send({ type: 'broadcast', event: 'op', payload: op }),
        sendEnd: () => channel.send({ type: 'broadcast', event: 'end', payload: {} }),
        updatePresence: (p) => channel.track(p),
        leave: () => supabase.removeChannel(channel)
    };
}

// ---- Migration from localStorage to Supabase ----
async function migrateFromLocalStorage() {
    const user = await getCurrentUser();
    if (!user) return;
    if (localStorage.getItem(MIGRATED_KEY)) return;

    let metaList;
    try { metaList = JSON.parse(localStorage.getItem('mindmap-meta') || '[]'); } catch(e) { metaList = []; }

    const folders = metaList.filter(m => m.type === 'folder');
    const pages   = metaList.filter(m => m.type === 'page');

    // 親フォルダが子より先に登録されるようトポロジカルソート
    const folderMap = {};
    folders.forEach(f => folderMap[f.id] = f);
    const sortedFolders = [];
    const visited = new Set();
    function visitFolder(f) {
        if (visited.has(f.id)) return;
        visited.add(f.id);
        if (f.parentFolderId && folderMap[f.parentFolderId]) visitFolder(folderMap[f.parentFolderId]);
        sortedFolders.push(f);
    }
    folders.forEach(f => visitFolder(f));

    for (const f of sortedFolders) {
        const parentUuid = f.parentFolderId ? (getSupabaseFolderId(f.parentFolderId) || null) : null;
        const { data: newF, error } = await supabase.from('folders').insert({
            user_id: user.id,
            name: f.name,
            sort_order: f.order || 0,
            parent_folder_id: parentUuid
        }).select().single();
        if (!error && newF) setSupabaseFolderId(f.id, newF.id);
    }

    for (const p of pages) {
        let mapData = null;
        try { mapData = JSON.parse(localStorage.getItem('mindmap-data-' + p.id)); } catch(e) {}
        const supabaseFolderId = p.folderId ? getSupabaseFolderId(p.folderId) : null;
        const { data: newMap, error } = await supabase.from('maps').insert({
            user_id: user.id,
            name: p.name,
            data: mapData,
            folder_id: supabaseFolderId
        }).select().single();
        if (!error && newMap) setSupabaseMapId(p.id, newMap.id);
    }

    localStorage.setItem(MIGRATED_KEY, '1');
}

// ---- Expose to window ----
window._supa = {
    login,
    logout,
    getCurrentUser,
    onAuthStateChange,
    updatePassword,
    isInviteHash,
    loadUserData,
    refreshUserData,
    resendPending,
    saveMap,
    saveMapMeta,
    trustCloudVersion,
    deleteMap,
    wasDeletedHere,
    saveFolder,
    deleteFolder,
    setMapsArchived,
    enableShare,
    disableShare,
    getShareInfo,
    fetchSharedMap,
    setCollabEnabled,
    updateSharedMapData,
    collabJoin,
    migrateFromLocalStorage,
    getSupabaseMapId,
    isMigrated: () => !!localStorage.getItem(MIGRATED_KEY)
};
