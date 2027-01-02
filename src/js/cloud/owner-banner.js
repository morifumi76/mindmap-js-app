// クラウド版: オーナー画面の共有中の帯
// 開いているマップの共有がONの間、上のボタン列のすぐ下に帯を表示して
// 「このマップは今も外部から見られる状態」であることを常に示す。
// 帯はマップの上に重ねて出し、ほかの部品の位置は動かさない（共有を切り替えても画面がずれない）。
// 色は左サイドバーのマップ名の色分けと統一（青=閲覧専用共有 / オレンジ=共同編集ON）。
// ゲスト・閲覧専用ビューには既に専用バナーがあるため、オーナー画面でのみ表示する。
// 要素はローカル版のHTMLに残さないよう動的に生成する（collab-guest-banner と同じ方針）。
import { currentMapId } from '../state.js';
import { getMetaList } from '../storage.js';
import { buildShareUrl } from './share-link.js';
import { updateShareMenu } from './share-menu.js';

export function updateOwnerShareBanner() {
    updateShareMenu(); // 右上の共有ボタンも同じタイミングで同期する
    // クラウド版のオーナー画面のみ対象
    var meta = null;
    if (window._supa && !window._isReadOnly && !window._collabGuest && currentMapId) {
        var list = getMetaList();
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === currentMapId && list[i].type === 'page') {
                meta = list[i];
                break;
            }
        }
    }
    var shared = !!(meta && meta.isPublic);
    var collab = !!(shared && meta.allowCollab);

    var banner = document.getElementById('ownerShareBanner');
    if (!shared) {
        if (banner) banner.remove();
        document.body.classList.remove('owner-share-mode');
        return;
    }
    if (!banner) banner = createBanner();
    banner.className = 'owner-share-banner' + (collab ? ' owner-share-banner--collab' : '');
    banner.querySelector('.owner-share-text').textContent = 'このマップは ' + window.location.host
        + (collab ? ' で公開され、共同編集できます' : ' で公開されています');
    var link = banner.querySelector('.owner-share-open');
    link.hidden = !meta.shareId;
    if (meta.shareId) link.href = buildShareUrl(meta.shareId);
    document.body.classList.add('owner-share-mode');
}

// 帯の本体（状態のお知らせと、公開ページを別のタブで開くリンク）
function createBanner() {
    var banner = document.createElement('div');
    banner.id = 'ownerShareBanner';
    banner.setAttribute('role', 'status');
    var text = document.createElement('span');
    text.className = 'owner-share-text';
    var link = document.createElement('a');
    link.className = 'owner-share-open';
    link.target = '_blank';
    link.rel = 'noopener';
    link.title = '公開されているページを新しいタブで開く';
    link.textContent = '🌐 サイトを表示';
    // 戻ってきて Enter を押したときに、もう一度開いてしまわないようにする
    link.addEventListener('click', function() { link.blur(); });
    banner.appendChild(text);
    banner.appendChild(link);
    document.body.appendChild(banner);
    return banner;
}

// マップ一覧の再描画（マップ切替・共有トグル・初期表示のすべてで走る）から
// 呼び出せるよう window 経由で公開する（storage.js の _supaQueueSync と同じ方式）
window._updateOwnerShareBanner = updateOwnerShareBanner;
