// クラウド版: 共同編集の相手から届いた内容の検査。
//
// 共同編集には URL を知っていれば誰でも参加でき、どんな内容でも送れる。
// アプリが送るはずのない形のものは、画面や手元のデータに入れる前に捨てる。

var UNSAFE_ID_CHARS = /[\s"'<>&\\]/; // 画面の部品を壊せる文字（アプリが作るIDには入らない）
var MAX_ID_LENGTH = 200;
var MAX_DEPTH = 500;       // これより深い階層は、表示の処理が止まってしまう
var MAX_NAME_LENGTH = 20;  // 入力欄の上限と同じ
var DEFAULT_COLOR = '#999';
var EXTRA_KINDS = ['grayout', 'highlight', 'cyan', 'green', 'pink', 'redtext'];

function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

// 値なし（null・undefined）か、check に合うもの
function isMissingOr(value, check) {
    return value === null || value === undefined || check(value);
}

function isText(value) {
    return typeof value === 'string';
}

export function isValidId(id) {
    return isText(id) && id.length > 0 && id.length <= MAX_ID_LENGTH
        && !UNSAFE_ID_CHARS.test(id) && !(id in {}); // 「constructor」など、特別な意味を持つ名前も除く
}

function isValidLink(link) {
    return isObject(link) && isText(link.url);
}

function isValidNode(node, depth) {
    return depth <= MAX_DEPTH && isObject(node) && isValidId(node.id) && isText(node.text)
        && Array.isArray(node.children) && isMissingOr(node.hyperlink, isValidLink)
        && node.children.every(function(child) { return isValidNode(child, depth + 1); });
}

export function isValidTree(root) {
    return isValidNode(root, 0) && root.id === 'root';
}

function isValidRelation(rel) {
    return isObject(rel) && isValidId(rel.id) && isValidId(rel.fromNodeId) && isValidId(rel.toNodeId)
        && isMissingOr(rel.label, isText) && isMissingOr(rel.controlPoint, isObject);
}

function isValidRelations(relations) {
    return Array.isArray(relations) && relations.every(isValidRelation);
}

function isValidJson(text, check) {
    try {
        return isText(text) && check(JSON.parse(text));
    } catch (e) {
        return false;
    }
}

function isValidExtras(extras) {
    return isObject(extras)
        && isMissingOr(extras.relations, function(text) { return isValidJson(text, isValidRelations); })
        && EXTRA_KINDS.every(function(kind) {
            return isMissingOr(extras[kind], function(text) { return isValidJson(text, isObject); });
        });
}

// 操作の種類ごとの検査
var OP_CHECKS = {
    add: function(op) { return isMissingOr(op.parentId, isValidId) && isValidNode(op.node, 0); },
    del: function(op) { return isValidId(op.nodeId); },
    text: function(op) { return isValidId(op.nodeId) && isText(op.text); },
    move: function(op) { return isValidId(op.nodeId) && isMissingOr(op.parentId, isValidId); },
    link: function(op) { return isValidId(op.nodeId) && isMissingOr(op.hyperlink, isValidLink); },
    color: function(op) { return EXTRA_KINDS.indexOf(op.kind) !== -1 && isMissingOr(op.state, isObject); },
    rel: function(op) { return isMissingOr(op.relations, isValidRelations); },
    'sync-req': function(op) { return isText(op.reqId) && isMissingOr(op.to, isValidId); },
    'sync-state': function(op) { return isValidTree(op.root) && isMissingOr(op.extras, isValidExtras); },
    hash: function(op) { return isText(op.h) && typeof op.age === 'number'; }
};

// 届いた操作が、アプリの送る形になっているか
export function isValidOp(op) {
    return isObject(op) && isText(op.t) && Object.prototype.hasOwnProperty.call(OP_CHECKS, op.t)
        && isValidId(op.sender) && OP_CHECKS[op.t](op);
}

// 参加者の情報を、表示してよい形に整える
export function toSafePeer(peer) {
    var source = isObject(peer) ? peer : {};
    return {
        name: isText(source.name) ? source.name.slice(0, MAX_NAME_LENGTH) : '',
        color: isText(source.color) && /^#[0-9a-f]{3,8}$/i.test(source.color) ? source.color : DEFAULT_COLOR,
        editing: isValidId(source.editing) ? source.editing : null
    };
}
