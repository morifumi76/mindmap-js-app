// クラウド版: 右上の共有ボタン（プルダウンで オフ / 共有 / 共同編集 を選ぶ）
// 今開いているマップの共有状態を表示し、選んだ状態へ切り替える
import { currentMapId } from '../state.js';
import { updateFloatBtnsPosition } from '../sidebar-right.js';
import { showToast } from '../utils.js';
import { confirmCollabStart, confirmShareOff } from './share-confirm.js';
import { SHARE_MODE, describeShareError, getShareMode, startCollab, startSharing, stopCollab, stopSharing } from './share-mode.js';

var MODE_LABELS = { off: '共有', share: '共有中', collab: '共同編集中' };
var ERROR_TOAST_MS = 5000;
var isSwitching = false; // 切り替え中の連打防止

export function updateShareMenu() {
    var control = document.getElementById('shareControl');
    if (!control) return;
    var mode = getShareMode(currentMapId);
    var menuBtn = document.getElementById('shareMenuBtn');
    menuBtn.disabled = isSwitching;
    control.querySelectorAll('.share-menu-item').forEach(function(item) {
        item.setAttribute('aria-checked', String(item.dataset.mode === mode));
    });
    if (control.dataset.mode === mode) return;
    control.dataset.mode = mode; // 色とリンクボタンの表示は CSS がこの値で切り替える
    menuBtn.querySelector('.share-menu-label').textContent = MODE_LABELS[mode];
    updateFloatBtnsPosition(); // ボタンの幅が変わるので、左のツールバーと重ならないよう再配置
}

// 目的の状態へ切り替える。確認で「やめる」を選んだら false を返す
function changeMode(mapId, from, to) {
    if (to === SHARE_MODE.OFF) {
        return confirmShareOff().then(function(ok) {
            return ok && stopSharing(mapId).then(function() { return true; });
        });
    }
    if (to === SHARE_MODE.SHARE) {
        var change = from === SHARE_MODE.COLLAB ? stopCollab(mapId) : startSharing(mapId);
        return change.then(function() { return true; });
    }
    // 確認で「やめる」を選んだときに公開だけ済んでしまわないよう、確認を先に行う
    return confirmCollabStart(mapId).then(function(ok) {
        if (!ok) return false;
        var shared = from === SHARE_MODE.OFF ? startSharing(mapId) : Promise.resolve();
        return shared.then(function() { return startCollab(mapId); }).then(function() { return true; });
    });
}

function getDoneMessage(from, to) {
    if (to === SHARE_MODE.OFF) return '共有をオフにしました';
    if (to === SHARE_MODE.COLLAB) return '共同編集を開始しました';
    return from === SHARE_MODE.COLLAB ? '共同編集を終了しました（閲覧のみの共有中）' : '共有を開始しました';
}

function onModeClick(to) {
    var mapId = currentMapId;
    var from = getShareMode(mapId);
    if (isSwitching || !window._supa || !mapId || from === to) return;
    isSwitching = true;
    updateShareMenu();
    changeMode(mapId, from, to).then(function(changed) {
        if (changed) showToast(getDoneMessage(from, to));
    }).catch(function(err) {
        console.error('[share-menu] switch failed', err);
        showToast(describeShareError('共有の切り替えに失敗しました', err), ERROR_TOAST_MS);
    }).then(function() {
        isSwitching = false;
        updateShareMenu();
    });
}

function setMenuOpen(open) {
    var menu = document.getElementById('shareMenu');
    var menuBtn = document.getElementById('shareMenuBtn');
    menu.classList.toggle('show', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    if (open) {
        menu.querySelector('[aria-checked="true"]').focus();
    } else {
        // 続けてキーを押したときに、ボタンが押されずマップの操作へ戻るようにする
        menuBtn.blur();
        if (menu.contains(document.activeElement)) document.activeElement.blur();
    }
}

function isMenuOpen() {
    return document.getElementById('shareMenu').classList.contains('show');
}

// メニューを開いている間のキー操作（背後のマップには伝えない）
function onMenuKeyDown(e) {
    if (!isMenuOpen()) return;
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        setMenuOpen(false);
        return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    var items = Array.from(document.querySelectorAll('.share-menu-item'));
    var step = e.key === 'ArrowDown' ? 1 : -1;
    var next = (items.indexOf(document.activeElement) + step + items.length) % items.length;
    items[next].focus();
}

export function initShareMenu() {
    var control = document.getElementById('shareControl');
    if (!control) return;
    document.getElementById('shareMenuBtn').addEventListener('click', function(e) {
        e.stopPropagation();
        setMenuOpen(!isMenuOpen());
    });
    document.getElementById('shareMenu').addEventListener('click', function(e) {
        e.stopPropagation();
        var item = e.target.closest('.share-menu-item');
        if (!item) return;
        setMenuOpen(false);
        onModeClick(item.dataset.mode);
    });
    control.addEventListener('keydown', onMenuKeyDown);
    // メニューの外を押したら閉じる（キャンバス側で伝播が止められても届くよう capture で受ける）
    document.addEventListener('mousedown', function(e) {
        if (isMenuOpen() && !control.contains(e.target)) setMenuOpen(false);
    }, true);
    updateShareMenu();
}
