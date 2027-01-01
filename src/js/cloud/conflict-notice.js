// クラウド版: 編集を別のマップに分けたときのお知らせ。
// 見逃すと「編集が消えた」と思ってしまうので、閉じるまで表示し続ける。
// 要素はローカル版のHTMLに残さないよう動的に生成する（owner-banner.js と同じ方針）

function getContainer() {
    var box = document.getElementById('conflictNotices');
    if (box) return box;
    box = document.createElement('div');
    box.id = 'conflictNotices';
    box.className = 'conflict-notices';
    box.setAttribute('role', 'status');
    document.body.appendChild(box);
    return box;
}

function createButton(label, className, onClick) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
}

// opts: { copyName, openLabel, onOpen }
export function showConflictNotice(opts) {
    var notice = document.createElement('div');
    notice.className = 'conflict-notice';
    var text = document.createElement('p');
    text.className = 'conflict-notice-text';
    text.textContent = 'ほかの画面でも編集されていたため、この画面の編集を「' + opts.copyName
        + '」という別のマップに分けました。どちらの内容も残っています。';
    var close = function() { notice.remove(); };
    var actions = document.createElement('div');
    actions.className = 'conflict-notice-actions';
    actions.appendChild(createButton(opts.openLabel, 'conflict-notice-open', function() { close(); opts.onOpen(); }));
    actions.appendChild(createButton('閉じる', 'conflict-notice-close', close));
    notice.appendChild(text);
    notice.appendChild(actions);
    getContainer().appendChild(notice);
}
