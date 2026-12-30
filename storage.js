// ============================================================================
// storage.js - True Multi-Level Folder Tree & Cut-and-Move Data Engine
// Shared across Content Script and Extension Toolbar Popup
// ============================================================================

(function () {
  const STORAGE_DATA_KEY = 'gh_starfolder_state_v1';
  const STORAGE_CFG_KEY = 'gh_starfolder_config_v1';
  const GIST_FILENAME = 'github-star-folders-sync.json';

  const FOLDER_ICONS = ['📁', '🤖', '🌐', '🛠', '🎨', '📦', '🚀', '📚', '🎮', '🔒', '⚡', '🧪'];

  function defaultState() {
    return {
      version: 1,
      updatedAt: Date.now(),
      // folderId -> { id, name, parentId: null|string, icon: '📁', order: number, createdAt: number }
      folders: {},
      // repoFullName ("owner/repo" lowercase key -> canonical) ->
      // { fullName, folderId: null|string, alias: string, note: string, updatedAt: number }
      repoMeta: {},
      // Cached GitHub starred repos dictionary (key: lowercase "owner/repo")
      repoCache: {},
      ownerLogin: '',
      lastStarSyncAt: 0,
    };
  }

  function defaultConfig() {
    return {
      githubToken: '',
      gistId: '',
      autoGistSync: false,
      lastGistSyncAt: 0,
      viewMode: 'folder', // 'folder' | 'native'
      layoutStyle: 'list', // 'list' | 'grid'
      sortBy: 'starred',   // 'starred' | 'stars' | 'updated' | 'name'
    };
  }

  // Fallback to window.localStorage when running in standalone test playground outside chrome.storage
  function isChromeStorageAvailable() {
    try {
      return typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id) && !!(chrome.storage && chrome.storage.local);
    } catch {
      return false;
    }
  }

  async function storageGet(key, fallbackFactory) {
    if (isChromeStorageAvailable()) {
      return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(fallbackFactory());
          }
        }, 4000);
        try {
          chrome.storage.local.get([key], (res) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (chrome.runtime?.lastError) {
              resolve(fallbackFactory());
              return;
            }
            resolve(res && res[key] ? { ...fallbackFactory(), ...res[key] } : fallbackFactory());
          });
        } catch {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(fallbackFactory());
          }
        }
      });
    }
    try {
      const raw = localStorage.getItem(key);
      return raw ? { ...fallbackFactory(), ...JSON.parse(raw) } : fallbackFactory();
    } catch {
      return fallbackFactory();
    }
  }

  async function storageSet(key, val) {
    if (isChromeStorageAvailable()) {
      return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }, 4000);
        try {
          chrome.storage.local.set({ [key]: val }, () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
          });
        } catch {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        }
      });
    }
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  function normKey(fullName) {
    return String(fullName || '').trim().toLowerCase();
  }

  class StarFolderStore {
    constructor() {
      this.state = defaultState();
      this.config = defaultConfig();
      this.undoStack = [];
    }

    async load() {
      this.state = await storageGet(STORAGE_DATA_KEY, defaultState);
      this.config = await storageGet(STORAGE_CFG_KEY, defaultConfig);
      this._sanitizeOrphans();
      return this;
    }

    async saveState(triggerAutoSync = true) {
      this.state.updatedAt = Date.now();
      this._sanitizeOrphans();
      await storageSet(STORAGE_DATA_KEY, this.state);

      if (triggerAutoSync && this.config.autoGistSync && this.config.githubToken) {
        this._debouncedAutoGistPush();
      }
    }

    async saveConfig() {
      await storageSet(STORAGE_CFG_KEY, this.config);
    }

    _debouncedAutoGistPush() {
      clearTimeout(this._syncTimer);
      this._syncTimer = setTimeout(() => {
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({ type: 'GIST_PUSH', payload: this.exportSyncPayload() }).catch?.(() => {});
        }
      }, 2200);
    }

    // Ensure no folder has a broken parentId or cycle, and no repo points to a non-existent folder
    _sanitizeOrphans() {
      const folders = this.state.folders || {};
      for (const id of Object.keys(folders)) {
        const f = folders[id];
        if (f.parentId && !folders[f.parentId]) {
          f.parentId = null;
        }
        // Break any accidental cycle
        const visited = new Set([id]);
        let curr = f.parentId;
        while (curr) {
          if (visited.has(curr)) {
            f.parentId = null;
            break;
          }
          visited.add(curr);
          curr = folders[curr]?.parentId || null;
        }
      }

      const meta = this.state.repoMeta || {};
      for (const k of Object.keys(meta)) {
        const m = meta[k];
        if (m.folderId && !folders[m.folderId]) {
          m.folderId = null;
        }
      }
    }

    // ------------------------------------------------------------------------
    // FOLDER TREE OPERATIONS (TRUE INFINITE MULTI-LEVEL HIERARCHY)
    // ------------------------------------------------------------------------
    createFolder(name, parentId = null, icon = '📁') {
      const cleanName = String(name || '').trim();
      if (!cleanName) throw new Error('文件夹名称不能为空');
      if (parentId && !this.state.folders[parentId]) parentId = null;

      const id = 'fld_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
      const siblings = this.getChildFolders(parentId);
      this.state.folders[id] = {
        id,
        name: cleanName,
        parentId: parentId || null,
        icon: icon || '📁',
        order: siblings.length,
        createdAt: Date.now(),
      };
      return this.state.folders[id];
    }

    renameFolder(folderId, newName, newIcon) {
      const f = this.state.folders[folderId];
      if (!f) return null;
      const clean = String(newName || '').trim();
      if (clean) f.name = clean;
      if (newIcon) f.icon = newIcon;
      return f;
    }

    isDescendantOrSelf(candidateId, targetAncestorId) {
      let curr = candidateId;
      const guard = new Set();
      while (curr && !guard.has(curr)) {
        if (curr === targetAncestorId) return true;
        guard.add(curr);
        curr = this.state.folders[curr]?.parentId || null;
      }
      return false;
    }

    moveFolder(folderId, newParentId = null) {
      const f = this.state.folders[folderId];
      if (!f) return false;
      const targetParent = newParentId || null;
      if (targetParent && !this.state.folders[targetParent]) return false;
      if (targetParent && this.isDescendantOrSelf(targetParent, folderId)) {
        return false; // Prevent moving a parent folder into its own subfolder!
      }
      f.parentId = targetParent;
      return true;
    }

    /**
     * Dissolves a folder (and optionally its subfolders), returning contained repos safely
     * to its parent folder (or Root Unfiled Hall if mode === 'to_root').
     */
    deleteFolder(folderId, moveItemsTo = 'parent') {
      const f = this.state.folders[folderId];
      if (!f) return 0;

      const fallbackFolderId = moveItemsTo === 'root' ? null : (f.parentId || null);

      // Collect this folder + all nested descendant folders
      const toRemove = new Set();
      const collect = (id) => {
        toRemove.add(id);
        for (const child of this.getChildFolders(id)) {
          collect(child.id);
        }
      };
      collect(folderId);

      let affectedRepos = 0;
      for (const k of Object.keys(this.state.repoMeta)) {
        const m = this.state.repoMeta[k];
        if (m.folderId && toRemove.has(m.folderId)) {
          m.folderId = fallbackFolderId;
          affectedRepos++;
        }
      }

      for (const id of toRemove) {
        delete this.state.folders[id];
      }
      return affectedRepos;
    }

    getChildFolders(parentId = null) {
      const pid = parentId || null;
      return Object.values(this.state.folders)
        .filter((f) => (f.parentId || null) === pid)
        .sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, 'zh-CN'));
    }

    getBreadcrumbPath(folderId) {
      const path = [];
      let curr = folderId;
      const guard = new Set();
      while (curr && this.state.folders[curr] && !guard.has(curr)) {
        guard.add(curr);
        path.unshift(this.state.folders[curr]);
        curr = this.state.folders[curr].parentId;
      }
      return path;
    }

    getFolderPathString(folderId) {
      if (!folderId || !this.state.folders[folderId]) return '未归档大厅';
      return this.getBreadcrumbPath(folderId).map((f) => f.name).join(' / ');
    }

    // ------------------------------------------------------------------------
    // REPOSITORY CUT-AND-MOVE & CHINESE ALIAS / NOTE OPERATIONS
    // ------------------------------------------------------------------------
    ensureRepoMeta(fullName) {
      const key = normKey(fullName);
      if (!this.state.repoMeta[key]) {
        this.state.repoMeta[key] = {
          fullName: String(fullName).trim(),
          folderId: null,
          alias: '',
          note: '',
          updatedAt: Date.now(),
        };
      }
      return this.state.repoMeta[key];
    }

    /**
     * Moves one or multiple repositories into `targetFolderId` (or `null` for Root Unfiled Hall).
     * Automatically pushes an Undo snapshot so accidental drops can be undone in 1 click!
     */
    moveReposToFolder(fullNames, targetFolderId = null) {
      const validTarget = (targetFolderId && this.state.folders[targetFolderId]) ? targetFolderId : null;
      const prevSnapshot = [];

      for (const fn of fullNames) {
        if (!fn) continue;
        const meta = this.ensureRepoMeta(fn);
        if (meta.folderId !== validTarget) {
          prevSnapshot.push({ fullName: fn, prevFolderId: meta.folderId });
          meta.folderId = validTarget;
          meta.updatedAt = Date.now();
        }
      }

      if (prevSnapshot.length > 0) {
        this.undoStack.push({ type: 'MOVE_REPOS', items: prevSnapshot, at: Date.now() });
        if (this.undoStack.length > 15) this.undoStack.shift();
      }
      return prevSnapshot.length;
    }

    undoLastMove() {
      const last = this.undoStack.pop();
      if (!last || last.type !== 'MOVE_REPOS') return 0;
      for (const item of last.items) {
        const meta = this.ensureRepoMeta(item.fullName);
        const validPrev = (item.prevFolderId && this.state.folders[item.prevFolderId]) ? item.prevFolderId : null;
        meta.folderId = validPrev;
      }
      return last.items.length;
    }

    setRepoNoteAndAlias(fullName, alias, note) {
      const meta = this.ensureRepoMeta(fullName);
      meta.alias = String(alias || '').trim();
      meta.note = String(note || '').trim();
      meta.updatedAt = Date.now();
      return meta;
    }

    getRepoMeta(fullName) {
      return this.state.repoMeta[normKey(fullName)] || null;
    }

    /**
     * Immediately removes unstarred repositories from active repoCache (and resets their folderId)
     * so unstarred items vanish from folders right away.
     */
    removeRepos(fullNames) {
      let removed = 0;
      for (const fn of fullNames || []) {
        if (!fn) continue;
        const k = normKey(fn);
        if (this.state.repoCache[k]) {
          delete this.state.repoCache[k];
          removed++;
        }
        if (this.state.repoMeta[k]) {
          this.state.repoMeta[k].folderId = null;
          this.state.repoMeta[k].updatedAt = Date.now();
        }
      }
      return removed;
    }

    // Merge scraped DOM cards or GitHub REST API items into repoCache
    upsertRepos(repoList, replaceCompleteList = false) {
      const mergeOne = (existing, r) => ({
        ...existing,
        ...r,
        description: r.description || existing.description || '',
        language: r.language || existing.language || '',
        langColor: (r.language ? r.langColor : existing.langColor) || '#8b949e',
        stargazersCount: (r.stargazersCount && r.stargazersCount > 0)
          ? r.stargazersCount
          : (existing.stargazersCount || 0),
        forksCount: (r.forksCount && r.forksCount > 0)
          ? r.forksCount
          : (existing.forksCount || 0),
        // Preserve original starredAt ordering if already known
        starredAt: r.starredAt || existing.starredAt || Date.now(),
        topics: (r.topics && r.topics.length ? r.topics : existing.topics) || [],
      });

      if (replaceCompleteList) {
        const freshKeys = new Set();
        const nextCache = {};
        for (const r of (repoList || [])) {
          if (!r || !r.fullName) continue;
          const k = normKey(r.fullName);
          freshKeys.add(k);
          nextCache[k] = mergeOne(this.state.repoCache[k] || {}, r);
        }
        // Clear folder assignment for repos that were unstarred so counts/meta stay clean
        for (const k of Object.keys(this.state.repoCache)) {
          if (!freshKeys.has(k) && this.state.repoMeta[k]) {
            this.state.repoMeta[k].folderId = null;
          }
        }
        this.state.repoCache = nextCache;
        return freshKeys.size;
      }

      let count = 0;
      for (const r of (repoList || [])) {
        if (!r || !r.fullName) continue;
        const k = normKey(r.fullName);
        this.state.repoCache[k] = mergeOne(this.state.repoCache[k] || {}, r);
        count++;
      }
      return count;
    }

    getAllReposJoined() {
      const list = Object.values(this.state.repoCache);
      return list.map((repo) => {
        const meta = this.state.repoMeta[normKey(repo.fullName)] || {
          folderId: null,
          alias: '',
          note: '',
        };
        const validFolderId = (meta.folderId && this.state.folders[meta.folderId]) ? meta.folderId : null;
        return {
          ...repo,
          folderId: validFolderId,
          alias: meta.alias || '',
          note: meta.note || '',
        };
      });
    }

    /**
     * Computes fast counts map:
     * - directCounts[folderId] (null key => 'ROOT' unfiled hall)
     * - recursiveCounts[folderId] (includes all nested subfolders!)
     */
    computeFolderCounts() {
      const direct = { ROOT: 0, ALL: 0 };
      for (const id of Object.keys(this.state.folders)) {
        direct[id] = 0;
      }

      for (const repo of Object.values(this.state.repoCache)) {
        const meta = this.state.repoMeta[normKey(repo.fullName)];
        const fid = (meta?.folderId && this.state.folders[meta.folderId]) ? meta.folderId : null;
        direct.ALL++;
        if (fid) direct[fid] = (direct[fid] || 0) + 1;
        else direct.ROOT++;
      }

      const recursive = { ...direct };
      const sumRecursive = (fid) => {
        let total = direct[fid] || 0;
        for (const child of this.getChildFolders(fid)) {
          total += sumRecursive(child.id);
        }
        recursive[fid] = total;
        return total;
      };

      for (const top of this.getChildFolders(null)) {
        sumRecursive(top.id);
      }

      return { direct, recursive };
    }

    // ------------------------------------------------------------------------
    // IMPORT / EXPORT & PRIVATE GIST CLOUD SYNC PAYLOAD
    // ------------------------------------------------------------------------
    exportSyncPayload() {
      return {
        app: 'GitHub-StarFolder',
        version: 1,
        exportedAt: Date.now(),
        folders: this.state.folders,
        repoMeta: this.state.repoMeta,
      };
    }

    importSyncPayload(data, mergeMode = 'overwrite') {
      if (!data || typeof data !== 'object' || !data.folders || !data.repoMeta) {
        throw new Error('无效的备份数据格式');
      }
      if (mergeMode === 'overwrite') {
        this.state.folders = data.folders;
        this.state.repoMeta = data.repoMeta;
      } else {
        this.state.folders = { ...this.state.folders, ...data.folders };
        for (const [k, v] of Object.entries(data.repoMeta)) {
          const cur = this.state.repoMeta[k];
          if (!cur || (v.updatedAt || 0) >= (cur.updatedAt || 0)) {
            this.state.repoMeta[k] = v;
          }
        }
      }
      this._sanitizeOrphans();
    }
  }

  window.StarFolderStore = StarFolderStore;
  window.STARFOLDER_CONSTANTS = {
    STORAGE_DATA_KEY,
    STORAGE_CFG_KEY,
    GIST_FILENAME,
    FOLDER_ICONS,
  };
})();
