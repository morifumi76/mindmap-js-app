// クラウド版: 「手元の編集は、クラウドのどの内容をもとにしているか」の控え
//
// 保存する直前にクラウドの今の内容とこの控えを比べ、違っていれば
// 「ほかの画面で更新された」と判断する。
// 更新日時だけでは、名前の変更や共有の切り替えでも変わってしまうため、中身の指紋で比べる。

export var BASE_KEY_PREFIX = 'mindmap-supabase-base-';
var MAX_SENT = 10; // 送ったが返事を受け取れていない内容を、いくつまで覚えておくか

// お気に入りは中身の変更とみなさない（別に扱う）
var STAR_FIELDS = ['_starred', '_starOrder'];

function isEmptyValue(value) {
    return !value || (typeof value === 'object' && Object.keys(value).length === 0);
}

// 項目の並び順に左右されない文字列にする（データベースは項目を並べ替えて返すため）。
// 色や関連線は「空」と「項目なし」を同じとみなす
function toCanonicalText(value, isTop) {
    if (Array.isArray(value)) {
        return '[' + value.map(function(v) { return toCanonicalText(v); }).join(',') + ']';
    }
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().filter(function(key) {
            if (value[key] === undefined) return false;
            if (!isTop) return true;
            if (STAR_FIELDS.indexOf(key) !== -1) return false;
            return !((key === 'relations' || key.charAt(0) === '_') && isEmptyValue(value[key]));
        }).map(function(key) {
            return JSON.stringify(key) + ':' + toCanonicalText(value[key]);
        }).join(',') + '}';
    }
    return value === undefined ? 'null' : JSON.stringify(value);
}

// 中身の指紋（53ビットのハッシュ＋長さ）
export function fingerprint(data) {
    var text = toCanonicalText(data, true);
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < text.length; i++) {
        var ch = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + '-' + text.length;
}

export function starOf(data) {
    return [!!(data && data._starred), (data && data._starOrder) || 0];
}

// { hash, updatedAt, star, sent }。控えが無ければ sent だけの空の形
export function readBase(localId) {
    var base = null;
    try { base = JSON.parse(localStorage.getItem(BASE_KEY_PREFIX + localId)); } catch(e) {}
    base = base || {};
    base.sent = base.sent || [];
    return base;
}

function writeBase(localId, base) {
    try {
        localStorage.setItem(BASE_KEY_PREFIX + localId, JSON.stringify(base));
    } catch(e) {
        // 古い控えを残すと判断を誤るので消す（控えなし＝安全側の「どちらも残す」になる）
        localStorage.removeItem(BASE_KEY_PREFIX + localId);
    }
}

// 手元とクラウドがそろった（クラウドの中身が data、更新日時が updatedAt）
export function setBase(localId, data, updatedAt) {
    writeBase(localId, { hash: fingerprint(data), updatedAt: updatedAt, star: starOf(data), sent: [] });
}

// 送る直前に呼ぶ。返事を受け取る前にタブが閉じても、次に開いたとき
// クラウドにあるのが自分の送った内容だと分かるようにする
export function noteSending(localId, hash) {
    var base = readBase(localId);
    base.sent = base.sent.filter(function(h) { return h !== hash; }).concat(hash).slice(-MAX_SENT);
    writeBase(localId, base);
}

export function isSameStar(a, b) {
    return !!a && !!b && a[0] === b[0] && a[1] === b[1];
}
