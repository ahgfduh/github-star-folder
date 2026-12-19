// ============================================================================
// popup.js - Toolbar Instant Search Across Multi-Level Folders & Chinese Notes
// ============================================================================

(async function () {
  const store = new window.StarFolderStore();
  await store.load();

  const counts = store.computeFolderCounts();
  document.getElementById('st-total').textContent = counts.direct.ALL;
  document.getElementById('st-unfiled').textContent = counts.direct.ROOT;
  document.getElementById('st-filed').textContent = counts.direct.ALL - counts.direct.ROOT;

  document.getElementById('btn-open-stars').addEventListener('click', () => {
    const owner = store.state.ownerLogin;
    const url = owner
      ? `https://github.com/${encodeURIComponent(owner)}?tab=stars`
      : 'https://github.com/stars';
    chrome.tabs.create({ url });
  });

  const allRepos = store.getAllReposJoined();
  const resultsEl = document.getElementById('pop-results');
  const searchEl = document.getElementById('pop-search');

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function renderList(q) {
    if (allRepos.length === 0) {
      resultsEl.innerHTML = `<div class="empty">首次安装后，请点击右上角「打开收藏夹主页」，插件将自动同步你的全部 GitHub Star 仓库！</div>`;
      return;
    }

    const kw = q.trim().toLowerCase();
    let list = allRepos;
    if (kw) {
      list = allRepos.filter((r) =>
        [r.fullName, r.alias, r.note, r.description, r.language].join(' ').toLowerCase().includes(kw)
      );
    } else {
      // Show annotated / filed items first when idle
      list = [...allRepos].sort((a, b) => {
        const aScore = (a.alias || a.note ? 2 : 0) + (a.folderId ? 1 : 0);
        const bScore = (b.alias || b.note ? 2 : 0) + (b.folderId ? 1 : 0);
        return bScore - aScore || (b.starredAt || 0) - (a.starredAt || 0);
      });
    }

    const top = list.slice(0, 30);
    if (top.length === 0) {
      resultsEl.innerHTML = `<div class="empty">未找到包含「${esc(q)}」的收藏或备注</div>`;
      return;
    }

    resultsEl.innerHTML = top.map((r) => {
      const fPath = r.folderId ? `📁 ${store.getFolderPathString(r.folderId)}` : '📥 未归档大厅';
      return `
        <a class="item" href="${esc(r.htmlUrl || ('https://github.com/' + r.fullName))}" target="_blank">
          <div class="item-top">
            <span class="repo-name">${esc(r.fullName)}</span>
            ${r.alias ? `<span class="alias-pill">🏷 ${esc(r.alias)}</span>` : ''}
          </div>
          <div class="folder-path">${esc(fPath)}${r.language ? ` · ${esc(r.language)}` : ''}</div>
          ${r.note ? `<div class="note-txt">📝 ${esc(r.note)}</div>` : ''}
        </a>
      `;
    }).join('');
  }

  searchEl.addEventListener('input', () => renderList(searchEl.value));
  renderList('');
})();
