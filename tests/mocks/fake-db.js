'use strict';
// テスト用の小さなデータベース。所有者の確認・更新日時の自動更新・フォルダの参照チェックを再現する
const clone = (v) => JSON.parse(JSON.stringify(v));

// 指定された列だけを返す
function pick(row, columns) {
    if (!columns || columns === '*') return row;
    const result = {};
    columns.split(',').map(c => c.trim()).forEach(c => { result[c] = row[c] === undefined ? null : row[c]; });
    return result;
}

const pickGiven = (values, keys) => Object.fromEntries(Object.entries(values).filter(([k]) => keys.includes(k)));

function createDb() {
    const tables = { maps: [], folders: [] };
    let clock = Date.parse('2026-01-01T00:00:00Z');
    let seq = 0;
    const now = () => new Date(clock += 1000).toISOString();
    const db = {
        tables,
        writes: [],           // 書き込みの記録（op, table, values）
        shouldFail: () => false, // (query) => true で通信エラーにする
        beforeReply: null,    // (query) => Promise 返事を遅らせる
        loseReply: () => false, // (query) => true で、処理は済んだのに返事だけ届かない状態にする
        run
    };

    function hasBadReference(table, values) {
        const ref = table === 'maps' ? values.folder_id : values.parent_folder_id;
        return !!ref && !tables.folders.some(f => f.id === ref);
    }

    function insertRow(query) {
        const base = query.table === 'maps'
            ? { is_public: false, share_id: null, allow_collab: false, archived: false, folder_id: null }
            : { sort_order: 0, parent_folder_id: null };
        const row = Object.assign({ id: 'gen-' + (++seq), created_at: now(), updated_at: now() }, base, clone(query.values));
        tables[query.table].push(row);
        return row;
    }

    function run(query) {
        const ok = (data) => ({ data: clone(data), error: null });
        const ng = (message, code) => ({ data: null, error: { message, code } });
        if (db.shouldFail(query)) return ng('temporary failure', '500');
        const isMine = (r) => r.user_id === query.userId;
        // 共有中のマップは誰でも見られ、共同編集中なら誰でも中身を保存できる（本物の権限設定と同じ）
        const isShared = (r) => !!r.is_public && !!r.share_id;
        const isOpen = { select: isShared, update: (r) => isShared(r) && !!r.allow_collab };
        const canUse = (r) => isMine(r) || !!(isOpen[query.op] && isOpen[query.op](r));
        const rows = tables[query.table].filter(r => canUse(r) && query.filters.every(([k, vs]) => vs.includes(r[k])));
        if (query.op === 'select') {
            if (query.order) {
                const [key, asc] = query.order;
                rows.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (asc ? 1 : -1));
            }
            const found = rows.map(r => pick(r, query.columns));
            return query.single ? (found[0] ? ok(found[0]) : ng('no rows')) : ok(found);
        }
        db.writes.push({ op: query.op, table: query.table, values: query.values && clone(query.values) });
        if (query.op === 'delete') {
            tables[query.table] = tables[query.table].filter(r => !rows.includes(r));
            return ok([]);
        }
        if (hasBadReference(query.table, query.values)) return ng('foreign key violation', '23503');
        if (query.op === 'update') {
            // 持ち主以外が変えられるのは中身だけ（ほかの項目は黙って元のまま）
            rows.forEach(r => Object.assign(r, clone(isMine(r) ? query.values : pickGiven(query.values, ['data'])), { updated_at: now() }));
            return ok(rows);
        }
        if (query.values.user_id !== query.userId) return ng('row-level security', '42501');
        const existing = query.op === 'upsert' && tables[query.table].find(r => r.id === query.values.id);
        if (query.op === 'insert' && tables[query.table].some(r => r.id === query.values.id)) return ng('duplicate key', '23505');
        if (!existing) return ok(query.single ? insertRow(query) : [insertRow(query)]);
        if (!isMine(existing)) return ng('row-level security', '42501');
        return ok([Object.assign(existing, clone(query.values), { updated_at: now() })]);
    }
    return db;
}

// ブラウザ（context）からの問い合わせを、このデータベースにつなぐ
async function attachDb(context, db) {
    await context.route('**/__db', async (route) => {
        const query = JSON.parse(route.request().postData());
        const result = db.run(query);
        if (db.beforeReply) await db.beforeReply(query);
        if (db.loseReply(query)) { await route.abort().catch(() => {}); return; }
        await route.fulfill({ json: result }).catch(() => {}); // 返事の前にページが閉じた場合
    });
}

module.exports = { createDb, attachDb };
