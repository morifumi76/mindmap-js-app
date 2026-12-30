// クラウド版: 共有URLの組み立てと「リンクをコピー」ボタン（右上・共有中のみ表示）
import { currentMapId } from '../state.js';
import { findMetaById } from '../storage.js';
import { showToast } from '../utils.js';

var COPIED_LABEL_MS = 2000; // 「✓ コピーしました」を表示しておく時間
var copiedTimerId = null;

// 共有URL（ゲストに送るURL）を組み立てる
export function buildShareUrl(shareId) {
    var base = window.location.origin + window.location.pathname.replace(/\/share\/.*$/, '');
    return base.replace(/\/$/, '') + '/share/' + shareId;
}

// 開いているマップの共有URLを取得する（手元のメタ情報にあればそれを、無ければサーバーに問い合わせ）
function getCurrentShareUrl() {
    var meta = findMetaById(currentMapId);
    if (meta && meta.shareId) return Promise.resolve(buildShareUrl(meta.shareId));
    return window._supa.getShareInfo(currentMapId).then(function(info) {
        if (!info || !info.share_id) throw new Error('共有URLが見つかりません');
        return buildShareUrl(info.share_id);
    });
}

// クリップボードへ書き込む。Safari はサーバー問い合わせを待ってからだと書き込みを拒否するため、
// URL の Promise をそのまま ClipboardItem に渡す（非対応ブラウザは writeText）
function writeUrlToClipboard(urlPromise) {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard && navigator.clipboard.write) {
        var blobPromise = urlPromise.then(function(url) { return new Blob([url], { type: 'text/plain' }); });
        return navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })]);
    }
    return urlPromise.then(function(url) { return navigator.clipboard.writeText(url); });
}

function setCopiedLabel(btn, copied) {
    btn.querySelector('.share-link-icon').textContent = copied ? '✓' : '🔗';
    btn.querySelector('.share-link-label').textContent = copied ? 'コピーしました' : 'リンクをコピー';
}

function copyShareUrl(btn) {
    writeUrlToClipboard(getCurrentShareUrl()).then(function() {
        showToast('共有リンクをコピーしました');
        setCopiedLabel(btn, true);
        clearTimeout(copiedTimerId);
        copiedTimerId = setTimeout(function() { setCopiedLabel(btn, false); }, COPIED_LABEL_MS);
    }).catch(function(err) {
        console.error('[share-link] copy failed', err);
        showToast('リンクのコピーに失敗しました');
    });
}

export function initShareLinkButton() {
    var btn = document.getElementById('shareLinkBtn');
    if (!btn) return;
    btn.addEventListener('click', function(e) {
        e.stopPropagation();
        btn.blur(); // 続けて Enter を押したときに、ボタンが再度押されるのを防ぐ
        copyShareUrl(btn);
    });
}
