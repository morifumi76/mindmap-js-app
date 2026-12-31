// テスト用 Supabase モックアダプター
// 本物の storage-supabase.js と同じ契約（window._supa）を、ネットワーク通信なしで実装する。
// クラウド版 app-init.js の glue（認証フロー・同期・共有・保存ステータス）を
// テストするためのもので、BUILD_TEST=1 のときだけ dist/test.html に組み込まれる。
//
// テスト用アカウント: test@example.com / test1234
// 共有マップ: shareId 'mockshare-valid' のみ有効
(function() {
    'use strict';

    var SESSION_KEY = 'mock-supa-session';
    var authCallbacks = [];

    // テストからの検証用: アダプターへの呼び出し履歴
    window._supaMockCalls = [];
    function record(fn, args) {
        window._supaMockCalls.push({ fn: fn, args: Array.prototype.slice.call(args) });
    }

    function getSession() {
        try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch (e) { return null; }
    }

    function fireAuthChange(user, event) {
        // 本物の onAuthStateChange と同様に非同期で通知する
        setTimeout(function() {
            authCallbacks.forEach(function(cb) { cb(user, event); });
        }, 0);
    }

    // 共有状態（enableShare/disableShare で変化）
    var shares = {};      // localId → shareId
    var collabFlags = {}; // localId → allow_collab
    var shareCounter = 0; // 本物と同様「ONのたびに新しいIDを発行」を再現するための連番

    // ---- サーバー再現モード用ヘルパー ----
    function isCollabMapId(localId) {
        try {
            var meta = JSON.parse(localStorage.getItem('mindmap-meta') || '[]');
            for (var i = 0; i < meta.length; i++) {
                if (String(meta[i].id) === String(localId)) return meta[i].shareId === 'mockshare-collab';
            }
        } catch (e) {}
        return false;
    }
    function serverModeLoad() {
        try {
            var meta = JSON.parse(localStorage.getItem('mindmap-meta') || '[]');
            var pending = JSON.parse(localStorage.getItem('mindmap-pending-sync') || '{}');
            for (var i = 0; i < meta.length; i++) {
                if (meta[i].shareId !== 'mockshare-collab') continue;
                var key = 'mindmap-data-' + meta[i].id;
                if (pending[String(meta[i].id)]) {
                    // 未同期分のリプレイ（本物の replayPendingSyncs 相当）
                    localStorage.setItem('mock-collab-map-data', localStorage.getItem(key));
                    delete pending[String(meta[i].id)];
                    localStorage.setItem('mindmap-pending-sync', JSON.stringify(pending));
                }
                var server = localStorage.getItem('mock-collab-map-data');
                if (server) localStorage.setItem(key, server);
            }
        } catch (e) {}
    }

    window._supa = {
        login: function(email, password) {
            record('login', arguments);
            if (email === 'test@example.com' && password === 'test1234') {
                var user = { id: 'mock-user-1', email: email };
                localStorage.setItem(SESSION_KEY, JSON.stringify(user));
                fireAuthChange(user, 'SIGNED_IN');
                return Promise.resolve(user);
            }
            return Promise.reject(new Error('Invalid login credentials'));
        },

        logout: function() {
            record('logout', arguments);
            localStorage.removeItem(SESSION_KEY);
            fireAuthChange(null, 'SIGNED_OUT');
            return Promise.resolve();
        },

        getCurrentUser: function() {
            return Promise.resolve(getSession());
        },

        onAuthStateChange: function(callback) {
            authCallbacks.push(callback);
            return function() {
                var i = authCallbacks.indexOf(callback);
                if (i !== -1) authCallbacks.splice(i, 1);
            };
        },

        updatePassword: function() {
            record('updatePassword', arguments);
            return Promise.resolve({});
        },

        isInviteHash: function() {
            var hash = window.location.hash;
            return hash.indexOf('type=invite') !== -1 || hash.indexOf('type=signup') !== -1;
        },

        // 新規ユーザー扱い（クラウドにデータなし）。ローカルの初期化フローに任せる。
        // サーバー再現モード（localStorage 'mock-server-mode' = '1'、ストレステスト用）では
        // 本物と同じく「未同期分をサーバーへリプレイ → サーバーの最新データで手元を上書き」を行う
        loadUserData: function() {
            record('loadUserData', arguments);
            if (localStorage.getItem('mock-server-mode') === '1') serverModeLoad();
            return Promise.resolve(false);
        },

        saveMap: function(localId) {
            record('saveMap', arguments);
            // 本物のアダプター（storage-supabase.js の saveMap）と同じく、保存成功時に
            // 未同期マーカーを消す。消さないと未同期マップが2つ以上あるとき
            // sync.js のチェーン処理が「保存→まだ未同期がある→保存→…」と永久ループする
            try {
                var p = JSON.parse(localStorage.getItem('mindmap-pending-sync') || '{}');
                delete p[String(localId)];
                localStorage.setItem('mindmap-pending-sync', JSON.stringify(p));
            } catch (e) {}
            // サーバー再現モード: 共同編集マップの保存は共有側のDB行（mock-collab-map-data）と同じ行に書く
            if (localStorage.getItem('mock-server-mode') === '1' && isCollabMapId(localId) && arguments[2]) {
                try { localStorage.setItem('mock-collab-map-data', JSON.stringify(arguments[2])); } catch (e) {}
            }
            return Promise.resolve();
        },
        // 名前・フォルダだけの保存（中身は渡されない）
        saveMapMeta: function() {
            record('saveMapMeta', arguments);
            return Promise.resolve();
        },
        resendPending: function() {
            record('resendPending', arguments);
            return Promise.resolve(true);
        },
        deleteMap: function(localId) {
            record('deleteMap', arguments);
            return Promise.resolve();
        },
        saveFolder: function(localId) {
            record('saveFolder', arguments);
            return Promise.resolve();
        },
        deleteFolder: function(localId) {
            record('deleteFolder', arguments);
            return Promise.resolve();
        },

        setMapsArchived: function() {
            record('setMapsArchived', arguments);
            return Promise.resolve();
        },

        enableShare: function(localId) {
            record('enableShare', arguments);
            shareCounter++;
            var shareId = 'mockshare-' + localId + '-' + shareCounter;
            shares[localId] = shareId;
            return Promise.resolve(shareId);
        },
        disableShare: function(localId) {
            record('disableShare', arguments);
            delete shares[localId];
            return Promise.resolve();
        },
        getShareInfo: function(localId) {
            return Promise.resolve(
                shares[localId]
                    ? { is_public: true, share_id: shares[localId], allow_collab: !!collabFlags[localId] }
                    : { is_public: false, share_id: null, allow_collab: false }
            );
        },

        fetchSharedMap: function(shareId) {
            record('fetchSharedMap', arguments);
            if (shareId === 'mockshare-valid') {
                return Promise.resolve({
                    name: '共有テストマップ',
                    is_public: true,
                    allow_collab: false,
                    data: { root: { id: 'root', text: '共有された中心テーマ', children: [
                        { id: 'shared1', text: '共有ノード1', children: [] }
                    ] } }
                });
            }
            if (shareId === 'mockshare-collab') {
                // 共同編集ONの共有マップ。データは localStorage の collab ストア（オーナーの
                // updateSharedMapData / saveMap で更新される）を優先し、無ければ初期データを返す
                var stored = null;
                try { stored = JSON.parse(localStorage.getItem('mock-collab-map-data')); } catch (e) {}
                return Promise.resolve({
                    name: '共同編集テストマップ',
                    is_public: true,
                    allow_collab: true,
                    data: stored || { root: { id: 'root', text: '共同編集の中心テーマ', children: [
                        { id: 'collab1', text: '共同ノード1', children: [] }
                    ] } }
                });
            }
            return Promise.resolve(null);
        },

        setCollabEnabled: function(localId, on) {
            record('setCollabEnabled', arguments);
            collabFlags[localId] = !!on;
            return Promise.resolve();
        },

        updateSharedMapData: function(shareId, data) {
            record('updateSharedMapData', arguments);
            try { localStorage.setItem('mock-collab-map-data', JSON.stringify(data)); } catch (e) {}
            return Promise.resolve();
        },

        // Realtimeモック: BroadcastChannel で同一ブラウザ内のタブ間通信を再現する。
        // presence は join/update/leave のメッセージ交換で各クライアントが名簿を維持する
        collabJoin: function(shareId, opts) {
            record('collabJoin', [shareId]);
            var bc = new BroadcastChannel('mock-collab-' + shareId);
            var roster = {}; // clientId → presence state
            var myKey = opts.clientId;

            function emitPresence() {
                if (!opts.onPresence) return;
                var state = {};
                for (var k in roster) state[k] = [roster[k]];
                opts.onPresence(state);
            }

            bc.onmessage = function(ev) {
                // テスト用: PCスリープ等による「通知なしの受信停止」を再現（window._mockSleep = true）
                if (window._mockSleep) return;
                var msg = ev.data || {};
                if (msg.kind === 'op') {
                    if (opts.onOp) opts.onOp(msg.payload);
                } else if (msg.kind === 'end') {
                    if (opts.onEnd) opts.onEnd();
                } else if (msg.kind === 'presence') {
                    roster[msg.key] = msg.state;
                    emitPresence();
                    // 新入りに自分の presence を知らせる（hello への返信）
                    if (msg.hello) {
                        bc.postMessage({ kind: 'presence', key: myKey, state: roster[myKey] });
                    }
                } else if (msg.kind === 'presence-leave') {
                    delete roster[msg.key];
                    emitPresence();
                }
            };

            // 参加: 自分を名簿に載せ、既存メンバーへ hello を送る
            roster[myKey] = opts.presence || {};
            setTimeout(function() {
                if (opts.onStatus) opts.onStatus('SUBSCRIBED');
                bc.postMessage({ kind: 'presence', key: myKey, state: roster[myKey], hello: true });
                emitPresence();
            }, 0);

            return {
                sendOp: function(op) { if (!window._mockSleep) bc.postMessage({ kind: 'op', payload: op }); },
                sendEnd: function() { bc.postMessage({ kind: 'end' }); },
                updatePresence: function(p) {
                    roster[myKey] = p;
                    bc.postMessage({ kind: 'presence', key: myKey, state: p });
                    emitPresence();
                },
                leave: function() {
                    bc.postMessage({ kind: 'presence-leave', key: myKey });
                    bc.close();
                }
            };
        },

        migrateFromLocalStorage: function() {
            record('migrateFromLocalStorage', arguments);
            return Promise.resolve({ migrated: 0 });
        },

        getSupabaseMapId: function(localId) {
            return 'mock-uuid-' + localId;
        },

        // 移行ダイアログを出さない（移行済み扱い）
        isMigrated: function() { return true; }
    };
})();
