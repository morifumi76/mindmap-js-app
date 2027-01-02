// クラウド版: 共有ダイアログ（共有リンクの発行・解除・共同編集の許可）
import { showToast } from '../utils.js';
import { holdKeys } from './dialog-keys.js';
import { confirmCollabStart, confirmShareOff } from './share-confirm.js';
import { SHARE_MODE, describeShareError, getShareMode, startCollab, startSharing, stopCollab, stopSharing } from './share-mode.js';
import { buildShareUrl, initShareLinkButton } from './share-link.js';
import { initShareMenu } from './share-menu.js';

// ---- Share dialog ----
var ERROR_TOAST_MS = 5000;
var shareDialogTargetId = null; // showShareDialog で開いたマップのID
var releaseKeys = null;         // 開いている間、キー操作を止めておくのをやめる関数

function closeShareDialog() {
    document.getElementById('shareOverlay').classList.remove('show');
    if (releaseKeys) releaseKeys();
    releaseKeys = null;
}

// 通信が終わるまで、スイッチを押せないようにする
function lockWhile(input, promise) {
    input.disabled = true;
    var unlock = function() { input.disabled = false; };
    promise.then(unlock, unlock);
}

export function initShareDialog() {
    var overlay     = document.getElementById('shareOverlay');
    var closeBtn    = document.getElementById('shareCloseBtn');
    var toggleInput = document.getElementById('shareToggleInput');
    var urlBox      = document.getElementById('shareUrlBox');
    var urlInput    = document.getElementById('shareUrlInput');
    var copyBtn     = document.getElementById('shareUrlCopyBtn');
    var collabInput = document.getElementById('collabToggleInput');
    if (!overlay) return;

    if (closeBtn) {
        closeBtn.addEventListener('click', closeShareDialog);
    }

    if (copyBtn) {
        copyBtn.addEventListener('click', function() {
            if (!urlInput.value) return;
            navigator.clipboard.writeText(urlInput.value).then(function() {
                if (typeof showToast === 'function') showToast('URLをコピーしました');
            });
        });
    }

    if (toggleInput) {
        toggleInput.addEventListener('change', function() {
            var mapId = shareDialogTargetId; // 開いたダイアログの対象マップIDを使用
            if (!mapId) return;
            if (toggleInput.checked) {
                lockWhile(toggleInput, startSharing(mapId).then(function(shareId) {
                    setShareUrl(shareId, urlInput, urlBox);
                    setCollabRowVisible(true, false);
                }).catch(function(err) {
                    toggleInput.checked = false;
                    showToast(describeShareError('共有の設定に失敗しました', err), ERROR_TOAST_MS);
                }));
            } else {
                lockWhile(toggleInput, confirmShareOff().then(function(ok) {
                    if (!ok) { toggleInput.checked = true; return; }
                    return stopSharing(mapId);
                }).then(function() {
                    if (getShareMode(mapId) !== SHARE_MODE.OFF) return; // 「やめる」を選んだ
                    urlBox.classList.remove('show');
                    urlInput.value = '';
                    setCollabRowVisible(false, false);
                }).catch(function(err) {
                    toggleInput.checked = true;
                    // 共同編集だけ先にOFFになっている場合があるため、実際の状態に合わせる
                    setCollabRowVisible(true, getShareMode(mapId) === SHARE_MODE.COLLAB);
                    showToast(describeShareError('共有の解除に失敗しました', err), ERROR_TOAST_MS);
                }));
            }
        });
    }

    if (collabInput) {
        collabInput.addEventListener('change', function() {
            var mapId = shareDialogTargetId;
            if (!mapId) return;
            if (collabInput.checked) {
                // お守りバックアップ確認 → その後 allow_collab = true
                lockWhile(collabInput, confirmCollabStart(mapId).then(function(ok) {
                    if (!ok) { collabInput.checked = false; return; }
                    return startCollab(mapId).then(function() {
                        showToast('共同編集を開始しました');
                    });
                }).catch(function(err) {
                    collabInput.checked = false;
                    showToast(describeShareError('共同編集の設定に失敗しました', err), ERROR_TOAST_MS);
                }));
            } else {
                lockWhile(collabInput, stopCollab(mapId).then(function() {
                    showToast('共同編集を終了しました');
                }).catch(function(err) {
                    collabInput.checked = true;
                    showToast(describeShareError('共同編集の解除に失敗しました', err), ERROR_TOAST_MS);
                }));
            }
        });
    }

    initShareMenu();
    initShareLinkButton();
}

function setShareUrl(shareId, urlInput, urlBox) {
    urlInput.value = buildShareUrl(shareId);
    urlBox.classList.add('show');
}

// 共同編集トグル行の表示/状態を切り替える
function setCollabRowVisible(visible, checked) {
    var collabRow = document.getElementById('shareCollabRow');
    var collabInput = document.getElementById('collabToggleInput');
    if (collabRow) collabRow.classList.toggle('show', !!visible);
    if (collabInput) collabInput.checked = !!checked;
}

// Called from sidebar-left.js share action
window.showShareDialog = function(localId) {
    if (!window._supa) { if (typeof showToast === 'function') showToast('ログインが必要です'); return; }
    var overlay     = document.getElementById('shareOverlay');
    var toggleInput = document.getElementById('shareToggleInput');
    var urlBox      = document.getElementById('shareUrlBox');
    var urlInput    = document.getElementById('shareUrlInput');
    if (!overlay) return;
    shareDialogTargetId = localId; // トグルハンドラが参照するIDをセット
    // Reset
    if (toggleInput) toggleInput.checked = false;
    if (urlBox) urlBox.classList.remove('show');
    if (urlInput) urlInput.value = '';
    setCollabRowVisible(false, false);
    if (toggleInput) toggleInput.disabled = true; // 今の状態が分かるまで切り替えさせない
    window._supa.getShareInfo(localId).then(function(info) {
        if (shareDialogTargetId !== localId) return; // 待っている間に別のマップで開き直された
        if (toggleInput) toggleInput.disabled = false;
        if (info && info.is_public && info.share_id) {
            if (toggleInput) toggleInput.checked = true;
            setShareUrl(info.share_id, urlInput, urlBox);
            setCollabRowVisible(true, !!info.allow_collab);
        }
    }).catch(function(err) {
        console.error('[share-dialog] load failed', err);
        if (shareDialogTargetId !== localId) return;
        closeShareDialog();
        showToast('⚠️ 共有の状態を確認できませんでした。時間をおいてもう一度お試しください', ERROR_TOAST_MS);
    });
    overlay.classList.add('show');
    if (!releaseKeys) releaseKeys = holdKeys(overlay, closeShareDialog);
};
