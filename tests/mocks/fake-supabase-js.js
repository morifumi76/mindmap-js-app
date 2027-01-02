// '@supabase/supabase-js' の代わり（テスト専用）。
// 問い合わせの内容を /__db へ送るだけで、実際のデータはテスト側（tests/mocks/fake-db.js）が持つ。
// そのため、別のブラウザ（＝別の Mac）からも同じデータベースを見られる
const USER_KEY = 'fake-user';

async function send(query) {
    const res = await fetch('/__db', {
        method: 'POST',
        body: JSON.stringify(Object.assign({ userId: localStorage.getItem(USER_KEY) }, query))
    });
    return res.json();
}

function from(table) {
    const query = { table: table, op: 'select', filters: [] };
    const setOp = (op) => (values) => { query.op = op; query.values = values; return builder; };
    const builder = {
        select: (columns) => { query.returning = true; query.columns = columns; return builder; },
        insert: setOp('insert'),
        update: setOp('update'),
        upsert: setOp('upsert'),
        delete: setOp('delete'),
        eq: (key, value) => { query.filters.push([key, [value]]); return builder; },
        in: (key, values) => { query.filters.push([key, values]); return builder; },
        order: (key, opts) => { query.order = [key, !(opts && opts.ascending === false)]; return builder; },
        single: () => { query.single = true; return builder; },
        then: (ok, ng) => send(query).then(ok, ng)
    };
    return builder;
}

const channel = { on: () => channel, subscribe: () => channel, track() {}, send() {}, presenceState: () => ({}) };

function createClient() {
    return {
        auth: {
            getUser: async () => {
                const id = localStorage.getItem(USER_KEY);
                return { data: { user: id ? { id: id } : null } };
            },
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
            signOut: async () => { localStorage.removeItem(USER_KEY); }
        },
        from: from,
        rpc: (name, args) => send({ rpc: name, args: args }),
        channel: () => channel,
        removeChannel() {}
    };
}

module.exports = { createClient };
