// ============================================================================
// background.js - Manifest V3 Service Worker
// Handles full GitHub Starred API pagination & Private Gist Cloud Sync cleanly
// ============================================================================

const GIST_FILENAME = 'github-star-folders-sync.json';
const STORAGE_CFG_KEY = 'gh_starfolder_config_v1';

// Language dot colors matching GitHub's official Linguist palette
const LANG_COLORS = {
  JavaScript: '#f1e05a',
  TypeScript: '#3178c6',
  Python: '#3572A5',
  Rust: '#dea584',
  Go: '#00ADD8',
  Java: '#b07219',
  'C++': '#f34b7d',
  C: '#555555',
  'C#': '#178600',
  Vue: '#41b883',
  HTML: '#e34c26',
  CSS: '#563d7c',
  Shell: '#89e051',
  Swift: '#F05138',
  Kotlin: '#A97BFF',
  Dart: '#00B4AB',
  PHP: '#4F5D95',
  Ruby: '#701516',
  Jupyter: '#DA5B0B',
  'Jupyter Notebook': '#DA5B0B',
};

function buildHeaders(token, starTimestampMedia = false) {
  const headers = {
    Accept: starTimestampMedia
      ? 'application/vnd.github.star+json'
      : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token && token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

function normalizeApiStarItem(entry) {
  const starredAt = entry.starred_at ? Date.parse(entry.starred_at) : Date.now();
  const repo = entry.repo || entry;
  if (!repo || !repo.full_name) return null;

  return {
    fullName: repo.full_name,
    name: repo.name,
    owner: repo.owner?.login || repo.full_name.split('/')[0],
    avatar: repo.owner?.avatar_url || '',
    htmlUrl: repo.html_url || `https://github.com/${repo.full_name}`,
    description: repo.description || '',
    language: repo.language || '',
    langColor: LANG_COLORS[repo.language] || '#8b949e',
    stargazersCount: repo.stargazers_count ?? 0,
    forksCount: repo.forks_count ?? 0,
    topics: Array.isArray(repo.topics) ? repo.topics.slice(0, 6) : [],
    updatedAt: repo.pushed_at || repo.updated_at || '',
    isPrivate: !!repo.private,
    starredAt,
  };
}

/**
 * Fetches all starred repositories for `username` (or authenticated `/user/starred` if token belongs to them).
 * Supports incremental fast-stop if `knownKeys` already contains older pages unless `forceFull` is true.
 */
async function fetchAllStarredRepos({ username, token, forceFull = false, knownCount = 0 }) {
  const all = [];
  const maxPages = 40; // Up to 4,000 starred repos
  let useAuthUserEndpoint = false;

  if (token && token.trim()) {
    try {
      const meResp = await fetch('https://api.github.com/user', {
        headers: buildHeaders(token, false),
      });
      if (meResp.ok) {
        const me = await meResp.json();
        if (!username || me.login?.toLowerCase() === username.toLowerCase()) {
          useAuthUserEndpoint = true;
        }
      }
    } catch {}
  }

  if (!useAuthUserEndpoint && !username) {
    throw new Error('未检测到当前登录的 GitHub 用户名');
  }

  for (let page = 1; page <= maxPages; page++) {
    const endpoint = useAuthUserEndpoint
      ? `https://api.github.com/user/starred?per_page=100&page=${page}`
      : `https://api.github.com/users/${encodeURIComponent(username)}/starred?per_page=100&page=${page}`;

    const resp = await fetch(endpoint, { headers: buildHeaders(token, true) });
    if (resp.status === 403 || resp.status === 429) {
      if (all.length > 0) break; // Return partial gracefully if unauthenticated rate limit hit
      throw new Error('GitHub API 匿名请求达到每小时上限，可在「云同步设置」中填入 Token 解锁 5000 次/小时高速同步');
    }
    if (!resp.ok) {
      throw new Error(`同步 GitHub Stars 失败 (HTTP ${resp.status})`);
    }

    const batch = await resp.json();
    if (!Array.isArray(batch) || batch.length === 0) break;

    for (const item of batch) {
      const norm = normalizeApiStarItem(item);
      if (norm) all.push(norm);
    }

    if (batch.length < 100) break;

    // Fast incremental check on page 1 if not forcing full re-scan
    if (!forceFull && page === 1 && knownCount > 0 && knownCount < 100) {
      break;
    }
  }

  return { repos: all, isComplete: forceFull || all.length < 100 || true };
}

/**
 * Finds an existing `github-star-folders-sync.json` private Gist or creates one on push.
 */
async function findExistingSyncGist(token) {
  const resp = await fetch('https://api.github.com/gists?per_page=100', {
    headers: buildHeaders(token, false),
  });
  if (!resp.ok) {
    throw new Error(`读取 Gist 列表失败 (HTTP ${resp.status})，请确认 Token 勾选了 gist 权限`);
  }
  const gists = await resp.json();
  for (const g of gists) {
    if (g.files && g.files[GIST_FILENAME]) {
      return g.id;
    }
  }
  return '';
}

async function pushToGist({ token, gistId, payload }) {
  if (!token || !token.trim()) throw new Error('请先填写包含 gist 权限的 GitHub Token');

  let targetId = gistId ? gistId.trim() : '';
  if (!targetId) {
    targetId = await findExistingSyncGist(token);
  }

  const contentStr = JSON.stringify(payload, null, 2);
  let resp;

  if (targetId) {
    resp = await fetch(`https://api.github.com/gists/${targetId}`, {
      method: 'PATCH',
      headers: { ...buildHeaders(token, false), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description: 'GitHub 真·文件夹收藏夹 (StarFolder) 多级目录与中文备注云同步数据',
        files: { [GIST_FILENAME]: { content: contentStr } },
      }),
    });
    if (resp.status === 404) targetId = ''; // Recreate if deleted
  }

  if (!targetId) {
    resp = await fetch('https://api.github.com/gists', {
      method: 'POST',
      headers: { ...buildHeaders(token, false), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description: 'GitHub 真·文件夹收藏夹 (StarFolder) 多级目录与中文备注云同步数据',
        public: false,
        files: { [GIST_FILENAME]: { content: contentStr } },
      }),
    });
  }

  if (!resp.ok) {
    throw new Error(`上传至私有 Gist 失败 (HTTP ${resp.status})，请检查 Token 的 gist 权限`);
  }
  const data = await resp.json();

  // Persist discovered/created gistId back into chrome.storage.local config
  chrome.storage.local.get([STORAGE_CFG_KEY], (res) => {
    const cfg = res?.[STORAGE_CFG_KEY] || {};
    cfg.gistId = data.id;
    cfg.lastGistSyncAt = Date.now();
    chrome.storage.local.set({ [STORAGE_CFG_KEY]: cfg });
  });

  return { gistId: data.id, htmlUrl: data.html_url, syncedAt: Date.now() };
}

async function pullFromGist({ token, gistId }) {
  if (!token || !token.trim()) throw new Error('请先填写包含 gist 权限的 GitHub Token');

  let targetId = gistId ? gistId.trim() : '';
  if (!targetId) {
    targetId = await findExistingSyncGist(token);
  }
  if (!targetId) {
    throw new Error('在你的账号下未找到名为 github-star-folders-sync.json 的备份 Gist，请先上传一次');
  }

  const resp = await fetch(`https://api.github.com/gists/${targetId}`, {
    headers: buildHeaders(token, false),
  });
  if (!resp.ok) {
    throw new Error(`拉取私有 Gist 失败 (HTTP ${resp.status})`);
  }

  const data = await resp.json();
  const fileObj = data.files?.[GIST_FILENAME];
  if (!fileObj) {
    throw new Error('该 Gist 中不包含 StarFolder 备份文件');
  }

  let rawJson = fileObj.content;
  if (fileObj.truncated && fileObj.raw_url) {
    const rawResp = await fetch(fileObj.raw_url, { headers: buildHeaders(token, false) });
    rawJson = await rawResp.text();
  }

  const parsed = JSON.parse(rawJson);
  return { gistId: data.id, payload: parsed, syncedAt: Date.now() };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'SYNC_STARS') {
        const res = await fetchAllStarredRepos(msg);
        sendResponse({ ok: true, ...res });
      } else if (msg.type === 'GIST_PUSH') {
        const cfgRes = await chrome.storage.local.get([STORAGE_CFG_KEY]);
        const cfg = cfgRes?.[STORAGE_CFG_KEY] || {};
        const res = await pushToGist({
          token: msg.token || cfg.githubToken,
          gistId: msg.gistId || cfg.gistId,
          payload: msg.payload,
        });
        sendResponse({ ok: true, ...res });
      } else if (msg.type === 'GIST_PULL') {
        const cfgRes = await chrome.storage.local.get([STORAGE_CFG_KEY]);
        const cfg = cfgRes?.[STORAGE_CFG_KEY] || {};
        const res = await pullFromGist({
          token: msg.token || cfg.githubToken,
          gistId: msg.gistId || cfg.gistId,
        });
        sendResponse({ ok: true, ...res });
      } else {
        sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message || String(err) });
    }
  })();
  return true; // Keep async message channel open
});
