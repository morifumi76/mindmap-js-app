// クラウド版: 共有状態を変える前の確認ダイアログ（お守りバックアップ / 共有オフ / アーカイブ）
import { renderMapList } from '../sidebar-left/render.js';
import { duplicateMapToFolder } from '../sidebar-left/history-clipboard.js';
import { findMetaById } from '../storage.js';
import { showToast } from '../utils.js';

// 確認ダイアログを開き、押されたボタンの値を返す。Esc は cancelValue 扱い。
// choices: { ボタンの要素ID: 返す値 }
function askChoice(overlayId, choices, cancelValue) {
    var overlay = document.getElementById(overlayId);
    if (!overlay) return Promise.resolve(cancelValue);
    return new Promise(function(resolve) {
        function finish(value) {
            overlay.classList.remove('show');
            overlay.removeEventListener('click', onClick);
            overlay.removeEventListener('keydown', onKeyDown);
            resolve(value);
        }
        function onClick(e) {
            var btn = e.target.closest('button');
            if (btn && Object.prototype.hasOwnProperty.call(choices, btn.id)) finish(choices[btn.id]);
        }
        function onKeyDown(e) {
            // 確認中のキー操作で、背後のマップが編集されないようにする
            e.stopPropagation();
            if (e.key === 'Escape') finish(cancelValue);
        }
        overlay.addEventListener('click', onClick);
        overlay.addEventListener('keydown', onKeyDown);
        overlay.classList.add('show');
        var firstBtn = overlay.querySelector('button');
        if (firstBtn) firstBtn.focus();
    });
}

// 「{マップ名}_バックアップ_YYYY-MM-DD」で複製する（非公開で作成）
function createBackup(mapId) {
    var meta = findMetaById(mapId);
    if (!meta) return;
    var d = new Date();
    var dateStr = d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0');
    duplicateMapToFolder(mapId, meta.folderId || null, meta.name + '_バックアップ_' + dateStr);
    renderMapList();
    showToast('バックアップを保存しました');
}

// 共同編集を始める前の確認。続けるなら true（「はい」なら複製も作る）、やめるなら false
export function confirmCollabStart(mapId) {
    return askChoice('backupConfirmOverlay', {
        backupYesBtn: 'backup',
        backupNoBtn: 'skip',
        backupCancelBtn: 'cancel'
    }, 'cancel').then(function(choice) {
        if (choice === 'cancel') return false;
        if (choice === 'backup') createBackup(mapId);
        return true;
    });
}

// 共有をオフにする前の確認。オフにするなら true
export function confirmShareOff() {
    return askChoice('shareOffConfirmOverlay', {
        shareOffYesBtn: true,
        shareOffNoBtn: false
    }, false);
}

// 共有中のマップをアーカイブする前の確認。'off'（共有を切る）/ 'keep'（共有したまま）/ 'cancel' を返す
export function confirmArchiveShared(sharedCount) {
    document.getElementById('archiveShareCount').textContent = sharedCount;
    return askChoice('archiveShareConfirmOverlay', {
        archiveShareOffBtn: 'off',
        archiveShareKeepBtn: 'keep',
        archiveShareCancelBtn: 'cancel'
    }, 'cancel');
}
