// クラウド版: 共有中のマップをアーカイブするときの確認と共有解除
// 左サイドバー（両ビルド共通コード）から window 経由で呼び出す
import { confirmArchiveShared } from './share-confirm.js';
import { stopSharing } from './share-mode.js';

window._archiveSharing = {
    confirm: confirmArchiveShared,
    stop: stopSharing
};
