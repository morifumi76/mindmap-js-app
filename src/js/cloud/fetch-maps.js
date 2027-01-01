// クラウド版: 画面を開いたまま最新の一覧と中身を取得する。
// 通信量を抑えるため、中身（data 列）は前回から更新されたマップの分だけ取り寄せる
import { needsContent, readMapIds } from './local-cache.js';

var MAP_COLUMNS = 'id, name, folder_id, is_public, share_id, allow_collab, archived, created_at, updated_at';
var CONTENT_CHUNK_SIZE = 50; // 1回の通信で取り寄せる件数（URLが長くなりすぎるのを防ぐ）

function checked(result) {
    if (result.error) throw result.error;
    return result.data;
}

async function fetchContents(db, uuids) {
    var contents = {};
    for (var i = 0; i < uuids.length; i += CONTENT_CHUNK_SIZE) {
        var rows = checked(await db.from('maps').select('id, data, updated_at').in('id', uuids.slice(i, i + CONTENT_CHUNK_SIZE)));
        rows.forEach(function(row) { contents[row.id] = row; });
    }
    return contents;
}

// 戻り値: { folders, maps }。中身を取り寄せていないマップの行には data の項目が無い。
// skipContentOf: 共同編集中のマップの番号（画面のほうが新しいので取り寄せない）
export async function fetchChanges(db, userId, skipContentOf) {
    var results = await Promise.all([
        db.from('folders').select('*').eq('user_id', userId).order('sort_order'),
        db.from('maps').select(MAP_COLUMNS).eq('user_id', userId).order('updated_at', { ascending: false })
    ]);
    var folders = checked(results[0]);
    var rows = checked(results[1]);
    var localIds = readMapIds();
    var wanted = rows.filter(function(row) {
        var localId = localIds[row.id];
        return needsContent(row, localId) && !(localId && localId === skipContentOf);
    }).map(function(row) { return row.id; });
    var contents = await fetchContents(db, wanted);
    var maps = rows.map(function(row) {
        return contents[row.id] ? Object.assign({}, row, contents[row.id]) : row;
    }).filter(function(row) { return 'data' in row || localIds[row.id]; }); // 途中で消えた新しい行は除く
    return { folders: folders, maps: maps };
}
