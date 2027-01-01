// クラウド版: 両方の画面で編集されていたとき、手元の編集を別のマップに分ける
// （元のマップにはクラウドの最新の内容を入れる。どちらの編集も失わない）
import { setBase } from './cloud-version.js';
import { allocateLocalId, copyMapContent, readMetaList, writeMapContent, writeMetaList } from './local-cache.js';
import { PENDING, clearPending, markPending } from './pending-store.js';

function pad(n) {
    return String(n).padStart(2, '0');
}

function buildCopyName(name) {
    var d = new Date();
    return (name || '無題のマップ') + '_手元の編集_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
        + '_' + pad(d.getHours()) + pad(d.getMinutes());
}

// 手元の編集を、同じフォルダの新しいマップとして残す。
// tree を渡すと、その内容を中身にする（画面上の編集がまだ書き込まれていないとき）。
// knownMeta は、元のマップがほかの画面で削除されて一覧に無いときの名前と置き場所。
// 共有やお気に入りは引き継がない
export function createLocalCopy(localId, tree, knownMeta) {
    var metaList = readMetaList();
    var source = metaList.find(function(m) { return m.id === localId; }) || knownMeta;
    var hasFolder = !!source && metaList.some(function(m) { return m.type === 'folder' && m.id === source.folderId; });
    var copyId = allocateLocalId();
    var now = new Date().toISOString();
    copyMapContent(localId, copyId, tree); // 書き込めなければここで例外になり、元の内容は変わらない
    var copy = {
        id: copyId, name: buildCopyName(source && source.name), type: 'page',
        folderId: hasFolder ? source.folderId : null, order: 0,
        createdAt: now, updatedAt: now,
        isPublic: false, shareId: null, allowCollab: false, archived: false, starred: false, starOrder: 0
    };
    writeMetaList(metaList.concat(copy));
    markPending(PENDING.CONTENT, copyId);
    return copy;
}

// 手元の編集を別のマップに分けて、元のマップをクラウドの最新の内容にする
export function forkMap(localId, cloud) {
    var copy = createLocalCopy(localId);
    writeMapContent(localId, cloud.data);
    setBase(localId, cloud.data, cloud.updated_at);
    clearPending(PENDING.CONTENT, localId);
    return copy;
}
