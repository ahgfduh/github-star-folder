// ============================================================================
// content.js - GitHub StarFolder Content Script (v1.0.1 - Hardened Single-Instance)
// Mounts the True Multi-Level Folder Drag-and-Drop Explorer on GitHub Stars pages
// and injects Quick-Archive + Chinese Note popover on Repository detail pages.
// ============================================================================

(function () {
  if (window.__GH_STARFOLDER_LOADED__) return;
  window.__GH_STARFOLDER_LOADED__ = true;

  const { FOLDER_ICONS } = window.STARFOLDER_CONSTANTS;
  const store = new window.StarFolderStore();

  const UI = {
    isMounting: false,
    mountingStartedAt: 0,
    isMountingRepoWidget: false,
    currentFolderId: null, // null = 📥 未归档大厅 (Root), '__ALL__' = 全部总览, 'fld_xxx' = specific folder
    expandedFolders: new Set(),
    selectedRepos: new Set(), // canonical fullName strings
    lastClickedRepo: null,
    searchQuery: '',
    globalSearch: true,       // When typing search text, search across all folders by default!
    langFilter: '',
    widescreen: false,
    isSyncingApi: false,
    pendingRenderAfterDrag: false,
    dragState: null,          // { kind: 'REPOS', repos: [...] } | { kind: 'FOLDER', folderId: '...' }
    hoverExpandTimer: null,
    nativeElements: [],
    appContainer: null,
    layoutObserver: null,
  };

  function isExtensionContextAlive() {
    try {
      return typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  /**
   * Resilient MV3 sendMessage wrapper:
   * - Detects sleeping Service Worker and retries once after 350ms to wake it up.
   * - Enforces timeout so UI.isSyncingApi can NEVER hang indefinitely.
   */
  async function safeSendMessage(payload, timeoutMs = 15000) {
    if (!isExtensionContextAlive()) {
      return { ok: false, contextInvalidated: true, error: '扩展刚刚已更新，请按 F5 刷新当前页面' };
    }

    const attempt = () => new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, timedOut: true, error: '后台服务响应超时' });
        }
      }, timeoutMs);

      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chrome.runtime?.lastError) {
            const msg = chrome.runtime.lastError.message || '后台连接失败';
            resolve({ ok: false, retryable: /receiving end|port closed/i.test(msg), error: msg });
            return;
          }
          resolve(resp || { ok: false, error: '无响应' });
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          const msg = err?.message || String(err);
          resolve({
            ok: false,
            contextInvalidated: /context invalidated/i.test(msg),
            retryable: /receiving end|port closed/i.test(msg),
            error: msg,
          });
        }
      }
    });

    const first = await attempt();
    if (!first.ok && first.retryable && isExtensionContextAlive()) {
      await new Promise((r) => setTimeout(r, 350));
      return attempt();
    }
    return first;
  }

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function parseCompactNumber(txt) {
    const m = String(txt || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*([km])?/i);
    if (!m) return 0;
    const val = parseFloat(m[1]);
    const unit = (m[2] || '').toLowerCase();
    if (unit === 'k') return Math.round(val * 1000);
    if (unit === 'm') return Math.round(val * 1000000);
    return Math.round(val) || 0;
  }

  function getLoggedInUser() {
    return document.querySelector('meta[name="user-login"]')?.getAttribute('content')?.trim() || '';
  }

  // --------------------------------------------------------------------------
  // ROUTE DETECTION & GITHUB HOTWIRE TURBO SPA NAVIGATION HOOKS
  // --------------------------------------------------------------------------
  function detectPageType() {
    if (window.__STARFOLDER_DEMO_MODE__) {
      return { type: 'STARS_PAGE', username: 'demo-user' };
    }
    const url = new URL(window.location.href);
    const pathParts = url.pathname.split('/').filter(Boolean);
    const loginUser = getLoggedInUser();

    // Case 1: https://github.com/<username>?tab=stars
    if (pathParts.length === 1 && url.searchParams.get('tab') === 'stars') {
      const profileUser = pathParts[0];
      if (!loginUser || profileUser.toLowerCase() === loginUser.toLowerCase()) {
        return { type: 'STARS_PAGE', username: profileUser };
      }
      return { type: 'OTHER_USER_STARS', username: profileUser };
    }

    // Case 2: https://github.com/stars or https://github.com/stars/ or https://github.com/stars/<loginUser>
    if (pathParts[0] === 'stars') {
      if (pathParts.length === 1) {
        return { type: 'STARS_PAGE', username: loginUser };
      }
      if (pathParts.length === 2 && (!loginUser || pathParts[1].toLowerCase() === loginUser.toLowerCase())) {
        return { type: 'STARS_PAGE', username: pathParts[1] };
      }
    }

    // Case 3: Repository Detail Page https://github.com/<owner>/<repo>
    const reserved = new Set([
      'settings', 'notifications', 'explore', 'marketplace', 'pulls',
      'issues', 'codespaces', 'orgs', 'organizations', 'users', 'stars',
      'trending', 'collections', 'topics', 'events', 'sponsors', 'login', 'signup',
    ]);
    if (pathParts.length >= 2 && !reserved.has(pathParts[0].toLowerCase())) {
      const nwo = document.querySelector('meta[name="octolytics-dimension-repository_nwo"]')?.content
        || `${pathParts[0]}/${pathParts[1]}`;
      if (document.querySelector('#repository-container-header, ul.pagehead-actions')) {
        return { type: 'REPO_DETAIL', fullName: nwo };
      }
    }

    return { type: 'OTHER' };
  }

  // --------------------------------------------------------------------------
  // SCRAPE CURRENT DOM CARDS (SUPPORTS 2026 GITHUB OCTICON-STAR SPAN & LEGACY)
  // --------------------------------------------------------------------------
  function extractMetricCount(card, linkSelector, svgSelector) {
    if (!card) return 0;
    const link = card.querySelector(linkSelector);
    if (link) {
      const n = parseCompactNumber(link.textContent);
      if (n > 0) return n;
    }
    // 2026 GitHub Stars DOM puts star count in a <span> next to <svg class="octicon-star"> inside .f6
    const svgs = card.querySelectorAll(svgSelector);
    for (const svg of svgs) {
      // Ignore Star/Unstar action buttons or forms in the top-right of the card!
      if (svg.closest('button, form, summary, .BtnGroup')) continue;
      const container = svg.closest('a, span') || svg.parentElement;
      if (container) {
        const n = parseCompactNumber(container.textContent);
        if (n > 0) return n;
      }
    }
    return 0;
  }

  function scrapeDomStarredRepos(rootEl, baseOrderTime = Date.now()) {
    const scope = rootEl || document;
    const scraped = [];
    const seen = new Set();

    const anchors = scope.querySelectorAll('.col-12.d-block h3 a, #user-starred-repos h3 a, [data-hpc] h3 a, h3 a[href]');
    anchors.forEach((a, idx) => {
      if (a.closest('#gh-starfolder-app')) return;
      const href = a.getAttribute('href') || '';
      const parts = href.split('?')[0].split('/').filter(Boolean);
      if (parts.length !== 2) return;
      if (parts[0] === 'stars' || parts[0] === 'users' || parts[0] === 'orgs') return;

      // Walk up to the full repository item row (must contain the .f6 metadata bar or border-bottom)
      const card = a.closest('div.border-bottom, li.Box-row, div.col-12.d-block, li') || a.parentElement?.parentElement?.parentElement;
      if (!card) return;

      const fullName = `${parts[0]}/${parts[1]}`;
      const lower = fullName.toLowerCase();
      if (seen.has(lower)) return;
      seen.add(lower);

      const descEl = card.querySelector('p[itemprop="description"], p.color-fg-muted');
      const langEl = card.querySelector('[itemprop="programmingLanguage"]');
      const langDot = card.querySelector('.repo-language-color');

      const stargazersCount = extractMetricCount(
        card,
        `a[href="/${fullName}/stargazers"], a[href$="/stargazers"]`,
        '.f6 svg.octicon-star, .f6 svg[aria-label="star"], svg.octicon-star'
      );
      const forksCount = extractMetricCount(
        card,
        `a[href="/${fullName}/forks"], a[href$="/forks"], a[href$="/network/members"]`,
        '.f6 svg.octicon-repo-forked, .f6 svg[aria-label="fork"], svg.octicon-repo-forked'
      );

      const timeEl = card.querySelector('relative-time');

      scraped.push({
        fullName,
        owner: parts[0],
        name: parts[1],
        avatar: `https://github.com/${parts[0]}.png?size=40`,
        htmlUrl: `https://github.com/${fullName}`,
        description: descEl ? descEl.textContent.trim() : '',
        language: langEl ? langEl.textContent.trim() : '',
        langColor: langDot?.style?.backgroundColor || '#8b949e',
        stargazersCount,
        forksCount,
        updatedAt: timeEl?.getAttribute('datetime') || '',
        starredAt: baseOrderTime - idx * 1000,
      });
    });

    return scraped;
  }

  /**
   * Zero-Token Same-Origin HTML Pagination Crawler!
   * Follows GitHub's `.paginate-container a` ("Next") pages directly using browser session cookies.
   * Completely immune to `api.github.com` 60-req/hr anonymous rate limit AND includes private stars!
   * Returns `{ repos, isComplete }` where `isComplete` is true ONLY when pagination finished cleanly.
   */
  async function crawlSameOriginStarPages(startDoc, maxExtraPages = 30) {
    const collected = [];
    let currDoc = startDoc;
    let pageIdx = 1;
    const baseTime = Date.now();
    let isComplete = true;

    const findNextUrl = (doc) => {
      const links = doc.querySelectorAll('.paginate-container a[href], [data-test-selector="pagination"] a[href]');
      for (const a of links) {
        const txt = a.textContent.trim().toLowerCase();
        if (txt === 'next' || txt === '下一页' || a.getAttribute('rel') === 'next') {
          return a.href || new URL(a.getAttribute('href'), window.location.origin).href;
        }
      }
      return '';
    };

    let nextUrl = findNextUrl(currDoc);
    while (nextUrl && pageIdx <= maxExtraPages) {
      try {
        const resp = await fetch(nextUrl, {
          credentials: 'same-origin',
          headers: { Accept: 'text/html' },
        });
        if (!resp.ok) {
          isComplete = false;
          break;
        }
        const html = await resp.text();
        currDoc = new DOMParser().parseFromString(html, 'text/html');
        const batch = scrapeDomStarredRepos(currDoc, baseTime - pageIdx * 100000);
        if (batch.length === 0) break;
        collected.push(...batch);
        nextUrl = findNextUrl(currDoc);
        pageIdx++;
      } catch {
        isComplete = false;
        break;
      }
    }
    if (nextUrl && pageIdx > maxExtraPages) {
      isComplete = false;
    }
    return { repos: collected, isComplete };
  }

  function hasNativeStarsListLoaded(scope) {
    const root = scope || document;
    return !!(
      root.querySelector('#user-starred-repos')
      || root.querySelector('.js-starred-repos-search-results')
      || root.querySelector('.col-12.d-block h3 a')
      || root.querySelector('.blankslate')
    );
  }

  function collectNativeChildren(targetParent) {
    const nativeChildren = [];
    Array.from(targetParent.children).forEach((ch) => {
      if (ch.id === 'gh-starfolder-app') return;
      // Keep GitHub's profile tab navigation bar (Overview / Repositories / Projects / Stars) visible
      if (ch.classList.contains('UnderlineNav') || ch.tagName === 'NAV' || ch.querySelector?.('.UnderlineNav-body')) {
        return;
      }
      nativeChildren.push(ch);
    });

    // Also catch any standalone Lists container if rendered outside targetParent (e.g. /stars route)
    document.querySelectorAll('#profile-lists-container, #user-lists-container').forEach((el) => {
      if (!targetParent.contains(el) && !nativeChildren.includes(el)) {
        nativeChildren.push(el);
      }
    });
    return nativeChildren;
  }

  // --------------------------------------------------------------------------
  // MOUNT EXPLORER ON GITHUB STARS PAGE (STRICT SINGLE-INSTANCE + SELF-HEALING!)
  // --------------------------------------------------------------------------
  async function mountStarsExplorer(username) {
    // Watchdog: auto-reset stale mounting lock if an unexpected error ever stalled > 5s
    if (UI.isMounting && Date.now() - UI.mountingStartedAt > 5000) {
      UI.isMounting = false;
    }

    const existingEl = document.getElementById('gh-starfolder-app');
    if (UI.isMounting || (existingEl && existingEl.isConnected)) {
      if (existingEl && existingEl.isConnected) {
        UI.appContainer = existingEl;
        // Reconcile native children in case GitHub Turbo lazily injected Lists(0) or starred list
        if (existingEl.parentElement) {
          UI.nativeElements = collectNativeChildren(existingEl.parentElement);
          applyViewModeVisibility();
        }
      }
      return;
    }

    UI.isMounting = true;
    UI.mountingStartedAt = Date.now();
    try {
      await store.load();
      if (username) store.state.ownerLogin = username;

      // Re-check after await in case DOM or URL changed
      if (detectPageType().type !== 'STARS_PAGE') return;
      const already = document.getElementById('gh-starfolder-app');
      if (already && already.isConnected) {
        UI.appContainer = already;
        return;
      }

      // Mount directly inside .Layout-main (above both native Lists(0) box AND #user-starred-repos!)
      const targetParent = document.querySelector('#DemoMountRoot')
        || document.querySelector('.Layout-main')
        || document.querySelector('turbo-frame#user-starred-repos')?.parentElement
        || document.querySelector('#user-starred-repos')?.parentElement
        || document.querySelector('main');

      if (!targetParent) return;

      // Scrape currently rendered native DOM cards BEFORE hiding native list
      const domRepos = scrapeDomStarredRepos(targetParent);
      if (domRepos.length > 0) {
        store.upsertRepos(domRepos, false);
        await store.saveState(false);
      }

      // Remove any orphaned duplicate app containers defensively
      document.querySelectorAll('#gh-starfolder-app').forEach((n) => n.remove());

      const nativeChildren = collectNativeChildren(targetParent);
      UI.nativeElements = nativeChildren;

      const app = document.createElement('div');
      app.id = 'gh-starfolder-app';

      if (nativeChildren.length > 0) {
        targetParent.insertBefore(app, nativeChildren[0]);
      } else {
        targetParent.appendChild(app);
      }
      UI.appContainer = app;

      ensureDragGhost();
      bindDelegatedAppEvents(app);
      applyViewModeVisibility();
      renderApp();

      // Observe targetParent so if GitHub Turbo swaps or injects native nodes, we immediately self-heal!
      if (UI.layoutObserver) {
        UI.layoutObserver.disconnect();
      }
      UI.layoutObserver = new MutationObserver(() => {
        if (detectPageType().type !== 'STARS_PAGE') return;
        const curr = document.getElementById('gh-starfolder-app');
        if (!curr || !curr.isConnected) {
          checkAndMount();
          return;
        }
        if (curr.parentElement) {
          UI.nativeElements = collectNativeChildren(curr.parentElement);
          applyViewModeVisibility();
        }
      });
      UI.layoutObserver.observe(targetParent, { childList: true });

      // Trigger full multi-page GitHub Starred sync in background (auto-prunes unstarred repos!)
      if (!window.__STARFOLDER_DEMO_MODE__) {
        triggerFullStarSync(username, false);
      }
    } finally {
      UI.isMounting = false;
    }
  }

  function applyViewModeVisibility() {
    const isNative = store.config.viewMode === 'native';
    (UI.nativeElements || []).forEach((el) => {
      if (el.id !== 'gh-starfolder-app') {
        el.classList.toggle('gh-sf-hide-native', !isNative);
      }
    });
    document.body.classList.toggle('gh-sf-widescreen', !isNative && UI.widescreen);
  }

  async function triggerFullStarSync(username, forceFull = false) {
    if (UI.isSyncingApi) return;

    const user = username || store.state.ownerLogin || getLoggedInUser();
    if (!user && !store.config.githubToken) return;

    UI.isSyncingApi = true;
    renderTopStatusOnly();

    try {
      const knownCount = Object.keys(store.state.repoCache).length;
      const resp = await safeSendMessage({
        type: 'SYNC_STARS',
        username: user,
        token: store.config.githubToken,
        forceFull: true, // Always fetch complete list so unstarred repos are accurately pruned!
        knownCount,
      });

      if (resp && resp.contextInvalidated) {
        if (forceFull) showToast('⚠️ 插件刚已更新，请按 F5 刷新网页即可恢复同步');
      } else if (resp && resp.ok && Array.isArray(resp.repos)) {
        const shouldReplace = !!resp.isComplete;
        const beforeCount = Object.keys(store.state.repoCache).length;
        store.upsertRepos(resp.repos, shouldReplace);
        store.state.lastStarSyncAt = Date.now();
        await store.saveState(false);

        // Clean any unstarred repos from active selection
        for (const sel of Array.from(UI.selectedRepos)) {
          if (!store.state.repoCache[sel.toLowerCase()]) UI.selectedRepos.delete(sel);
        }

        if (forceFull) {
          const removed = shouldReplace ? Math.max(0, beforeCount - resp.repos.length) : 0;
          showToast(removed > 0
            ? `✅ 已同步 ${resp.repos.length} 个收藏，并自动清理了 ${removed} 个已取消星标的项目`
            : `✅ 已完整同步全部 ${resp.repos.length} 个 GitHub Star 仓库`);
        }
      } else {
        // Fallback: Same-Origin HTML Multi-Page Crawler (Zero Token needed, immune to api.github.com limit & SW sleep!)
        const domReady = hasNativeStarsListLoaded(document);
        const currentDomRepos = scrapeDomStarredRepos(document);
        const crawlRes = await crawlSameOriginStarPages(document, 30);
        const combined = [...currentDomRepos, ...crawlRes.repos];

        if (domReady && (combined.length > 0 || crawlRes.isComplete)) {
          const shouldReplace = crawlRes.isComplete && domReady;
          const beforeCount = Object.keys(store.state.repoCache).length;
          store.upsertRepos(combined, shouldReplace);
          store.state.lastStarSyncAt = Date.now();
          await store.saveState(false);

          for (const sel of Array.from(UI.selectedRepos)) {
            if (!store.state.repoCache[sel.toLowerCase()]) UI.selectedRepos.delete(sel);
          }

          if (forceFull) {
            const removed = shouldReplace ? Math.max(0, beforeCount - combined.length) : 0;
            showToast(removed > 0
              ? `✅ 网页直连同步 ${combined.length} 个收藏，并自动清理了 ${removed} 个已取消星标的项目`
              : `✅ 已通过网页直连完整同步 ${combined.length} 个收藏及最新星星数`);
          }
        } else if (resp && !resp.ok && forceFull) {
          showToast(`⚠️ ${resp.error}`);
        }
      }
    } catch (e) {
      if (forceFull) showToast(`⚠️ 同步失败: ${e.message}`);
    } finally {
      UI.isSyncingApi = false;
      if (UI.dragState) {
        UI.pendingRenderAfterDrag = true;
      } else {
        renderApp();
      }
    }
  }

  function renderTopStatusOnly() {
    const btn = document.getElementById('sf-btn-sync-stars');
    if (btn) {
      btn.textContent = UI.isSyncingApi ? '⏳ 正在拉取全部收藏...' : '🔄 刷新全部 Star';
      btn.disabled = UI.isSyncingApi;
    }
  }

  function ensureDragGhost() {
    let ghost = document.getElementById('sf-drag-ghost');
    if (!ghost) {
      ghost = document.createElement('div');
      ghost.id = 'sf-drag-ghost';
      document.body.appendChild(ghost);
    }
    return ghost;
  }

  // --------------------------------------------------------------------------
  // FILTERING & SORTING CURRENT VIEW REPOSITORIES
  // --------------------------------------------------------------------------
  function getVisibleReposAndLanguages() {
    const allRepos = store.getAllReposJoined();

    const langCounts = {};
    for (const r of allRepos) {
      if (r.language) langCounts[r.language] = (langCounts[r.language] || 0) + 1;
    }
    const languages = Object.entries(langCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([lang, cnt]) => ({ lang, cnt }));

    const q = UI.searchQuery.trim().toLowerCase();

    const filtered = allRepos.filter((r) => {
      if (q && UI.globalSearch) {
        // Search across all folders + root
      } else if (UI.currentFolderId === '__ALL__') {
        // Virtual 'All Stars' overview
      } else {
        if ((r.folderId || null) !== (UI.currentFolderId || null)) return false;
      }

      if (UI.langFilter && r.language !== UI.langFilter) return false;

      if (q) {
        const hay = [
          r.fullName,
          r.alias,
          r.note,
          r.description,
          r.language,
          ...(r.topics || []),
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sortBy = store.config.sortBy || 'starred';
    filtered.sort((a, b) => {
      if (sortBy === 'stars') return (b.stargazersCount || 0) - (a.stargazersCount || 0);
      if (sortBy === 'updated') return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      if (sortBy === 'name') return (a.alias || a.name || '').localeCompare(b.alias || b.name || '', 'zh-CN');
      return (b.starredAt || 0) - (a.starredAt || 0);
    });

    return { filtered, languages };
  }

  // --------------------------------------------------------------------------
  // PERSISTENT EVENT DELEGATION ON APP CONTAINER (ZERO LOST CLICKS!)
  // --------------------------------------------------------------------------
  function bindDelegatedAppEvents(app) {
    if (app.__sfDelegatedBound) return;
    app.__sfDelegatedBound = true;

    // CRITICAL FIX: Temporarily disable parent card `draggable` when pressing down
    // on ANY interactive button, input, checkbox, or link so Chromium NEVER swallows
    // button clicks as accidental 1px card drags!
    app.addEventListener('pointerdown', (e) => {
      const interactive = e.target.closest('button, a, input, select, textarea, label, [data-edit-note], [data-quick-move], [data-move-root]');
      if (interactive) {
        const draggableParent = interactive.closest('[draggable="true"]');
        if (draggableParent) {
          draggableParent.setAttribute('draggable', 'false');
          const restore = () => {
            draggableParent.setAttribute('draggable', 'true');
            window.removeEventListener('pointerup', restore, true);
            window.removeEventListener('pointercancel', restore, true);
          };
          window.addEventListener('pointerup', restore, true);
          window.addEventListener('pointercancel', restore, true);
        }
      }
    }, true);

    // Unified Delegated Click Handler for all buttons & cards!
    app.addEventListener('click', async (e) => {
      const t = e.target;

      // 1. Switch back from Native view
      if (t.closest('#sf-btn-back-folder')) {
        store.config.viewMode = 'folder';
        await store.saveConfig();
        renderApp();
        return;
      }

      // 2. Topbar actions
      if (t.closest('#sf-btn-new-folder')) {
        const pid = (UI.currentFolderId && UI.currentFolderId !== '__ALL__') ? UI.currentFolderId : null;
        openFolderModal({ mode: 'create', parentId: pid });
        return;
      }
      if (t.closest('#sf-tree-add-root')) {
        e.stopPropagation();
        openFolderModal({ mode: 'create', parentId: null });
        return;
      }
      if (t.closest('#sf-btn-new-subfolder')) {
        openFolderModal({ mode: 'create', parentId: UI.currentFolderId });
        return;
      }
      if (t.closest('#sf-btn-gist-sync')) {
        openGistSyncModal();
        return;
      }
      if (t.closest('#sf-btn-sync-stars')) {
        triggerFullStarSync(store.state.ownerLogin || getLoggedInUser(), true);
        return;
      }
      if (t.closest('#sf-btn-widescreen')) {
        UI.widescreen = !UI.widescreen;
        applyViewModeVisibility();
        renderApp();
        return;
      }
      if (t.closest('#sf-btn-toggle-native')) {
        store.config.viewMode = 'native';
        await store.saveConfig();
        renderApp();
        return;
      }

      // 3. Chinese Alias & Note Button (OR clicking existing alias badge / note box!)
      const editNoteBtn = t.closest('[data-edit-note]');
      if (editNoteBtn) {
        e.preventDefault();
        e.stopPropagation();
        const fn = editNoteBtn.getAttribute('data-edit-note');
        if (fn) openRepoNoteModal(fn);
        return;
      }

      // 4. Quick Move & Return-to-Root buttons
      const quickMoveBtn = t.closest('[data-quick-move]');
      if (quickMoveBtn) {
        e.preventDefault();
        e.stopPropagation();
        const fn = quickMoveBtn.getAttribute('data-quick-move');
        if (fn) openMoveDestinationModal([fn]);
        return;
      }

      const moveRootBtn = t.closest('[data-move-root]');
      if (moveRootBtn) {
        e.preventDefault();
        e.stopPropagation();
        const fn = moveRootBtn.getAttribute('data-move-root');
        if (fn) await executeCutMoveRepos([fn], null);
        return;
      }

      // 5. Folder Edit / Delete buttons
      const editFolderBtn = t.closest('[data-edit-folder]');
      if (editFolderBtn) {
        e.preventDefault();
        e.stopPropagation();
        openFolderModal({ mode: 'edit', folderId: editFolderBtn.getAttribute('data-edit-folder') });
        return;
      }

      const delFolderBtn = t.closest('[data-del-folder]');
      if (delFolderBtn) {
        e.preventDefault();
        e.stopPropagation();
        const folder = store.state.folders[delFolderBtn.getAttribute('data-del-folder')];
        if (folder) openDissolveFolderModal(folder);
        return;
      }

      // 6. Tree expand/collapse arrow
      const expandArrow = t.closest('[data-toggle-expand]');
      if (expandArrow) {
        const fid = expandArrow.getAttribute('data-toggle-expand');
        if (fid) {
          e.stopPropagation();
          if (UI.expandedFolders.has(fid)) UI.expandedFolders.delete(fid);
          else UI.expandedFolders.add(fid);
          renderApp();
          return;
        }
      }

      // 7. Jump badge
      const jumpBadge = t.closest('[data-jump-folder]');
      if (jumpBadge) {
        e.stopPropagation();
        const raw = jumpBadge.getAttribute('data-jump-folder');
        UI.searchQuery = '';
        navigateToFolder(raw === 'ROOT' ? null : raw);
        return;
      }

      // 8. Batch Dock actions
      if (t.closest('#sf-batch-move-btn')) {
        openMoveDestinationModal(Array.from(UI.selectedRepos));
        return;
      }
      if (t.closest('#sf-batch-to-root')) {
        await executeCutMoveRepos(Array.from(UI.selectedRepos), null);
        return;
      }
      if (t.closest('#sf-batch-clear')) {
        UI.selectedRepos.clear();
        renderApp();
        return;
      }

      // 9. Repo Checkbox click (supports Shift+Click range selection!)
      const repoChk = t.closest('[data-repo-check]');
      if (repoChk) {
        e.stopPropagation();
        const fn = repoChk.getAttribute('data-repo-check');
        handleRepoSelectionToggle(fn, repoChk.checked, e.shiftKey);
        return;
      }

      // 10. Folder navigation (Sidebar tree node, Breadcrumb, or Folder Card)
      const folderCard = t.closest('[data-folder-card]');
      if (folderCard && !t.closest('button')) {
        navigateToFolder(folderCard.getAttribute('data-folder-card'));
        return;
      }

      const navEl = t.closest('[data-nav-folder]');
      if (navEl && !t.closest('button')) {
        const raw = navEl.getAttribute('data-nav-folder');
        navigateToFolder(raw === 'ROOT' ? null : raw);
        return;
      }

      // 11. Ctrl/Cmd + Click or Shift + Click on repo card blank area
      const repoCard = t.closest('[data-repo-card]');
      if (repoCard && !t.closest('a, button, input, select, textarea')) {
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          e.preventDefault();
          const fn = repoCard.getAttribute('data-repo-card');
          const willSelect = e.shiftKey ? true : !UI.selectedRepos.has(fn);
          handleRepoSelectionToggle(fn, willSelect, e.shiftKey);
        }
      }
    });
  }

  function handleRepoSelectionToggle(fullName, checked, shiftKey) {
    const visibleRepos = UI.lastRenderedRepos || [];
    if (shiftKey && UI.lastClickedRepo) {
      const names = visibleRepos.map((r) => r.fullName);
      const i1 = names.indexOf(UI.lastClickedRepo);
      const i2 = names.indexOf(fullName);
      if (i1 !== -1 && i2 !== -1) {
        const [lo, hi] = i1 < i2 ? [i1, i2] : [i2, i1];
        for (let k = lo; k <= hi; k++) {
          if (checked) UI.selectedRepos.add(names[k]);
          else UI.selectedRepos.delete(names[k]);
        }
        UI.lastClickedRepo = fullName;
        renderApp();
        return;
      }
    }
    if (checked) UI.selectedRepos.add(fullName);
    else UI.selectedRepos.delete(fullName);
    UI.lastClickedRepo = fullName;
    renderApp();
  }

  // --------------------------------------------------------------------------
  // FULL DECLARATIVE RENDER OF STARFOLDER EXPLORER
  // --------------------------------------------------------------------------
  function renderApp() {
    let app = UI.appContainer;
    if (!app || !app.isConnected) {
      app = document.getElementById('gh-starfolder-app');
      UI.appContainer = app;
    }
    if (!app) return;

    bindDelegatedAppEvents(app);
    applyViewModeVisibility();

    if (store.config.viewMode === 'native') {
      app.innerHTML = `
        <div class="sf-topbar" style="border-radius:10px;">
          <div class="sf-topbar-left">
            <span class="sf-brand-pill">📁 GitHub 真·文件夹模式已暂时收起</span>
            <span style="font-size:12.5px;color:var(--sf-fg-muted);">当前显示 GitHub 原生平铺列表</span>
          </div>
          <button type="button" class="sf-btn sf-btn-primary" id="sf-btn-back-folder">📁 切回真·文件夹收藏夹</button>
        </div>
      `;
      return;
    }

    const counts = store.computeFolderCounts();
    const { filtered, languages } = getVisibleReposAndLanguages();
    UI.lastRenderedRepos = filtered;

    const isSearchingGlobal = UI.searchQuery.trim() && UI.globalSearch;
    const childFolders = (!isSearchingGlobal && UI.currentFolderId !== '__ALL__')
      ? store.getChildFolders(UI.currentFolderId)
      : [];
    const breadcrumbs = (UI.currentFolderId && UI.currentFolderId !== '__ALL__')
      ? store.getBreadcrumbPath(UI.currentFolderId)
      : [];
    const allVisibleSelected = filtered.length > 0 && filtered.every((r) => UI.selectedRepos.has(r.fullName));

    app.innerHTML = `
      <!-- Top Command Bar -->
      <div class="sf-topbar">
        <div class="sf-topbar-left">
          <span class="sf-brand-pill">📁 真·文件夹收藏夹</span>
          <span style="font-size:12.5px;color:var(--sf-fg-muted);">
            共 <b>${counts.direct.ALL}</b> 个收藏 · 未归档 <b>${counts.direct.ROOT}</b> · 已归入文件夹 <b>${counts.direct.ALL - counts.direct.ROOT}</b>
          </span>
        </div>

        <div class="sf-topbar-actions">
          <button type="button" class="sf-btn sf-btn-primary" id="sf-btn-new-folder">➕ 新建文件夹</button>
          <button type="button" class="sf-btn sf-btn-accent" id="sf-btn-gist-sync">☁️ Gist 云同步 / 备份</button>
          <button type="button" class="sf-btn" id="sf-btn-sync-stars" ${UI.isSyncingApi ? 'disabled' : ''}>
            ${UI.isSyncingApi ? '⏳ 正在拉取全部收藏...' : '🔄 刷新全部 Star'}
          </button>
          <button type="button" class="sf-btn" id="sf-btn-widescreen" title="隐藏左侧个人头像栏，宽屏管理文件夹">
            ${UI.widescreen ? '⇤ 恢复侧栏' : '⇔ 宽屏展开'}
          </button>
          <button type="button" class="sf-btn" id="sf-btn-toggle-native" title="临时查看 GitHub 原生列表">原生视图</button>
        </div>
      </div>

      <!-- Search & Filter Bar -->
      <div class="sf-filterbar">
        <div class="sf-search-wrap">
          <span class="sf-search-icon">🔍</span>
          <input
            type="text"
            class="sf-search-input"
            id="sf-search-input"
            placeholder="搜索仓库名、简介、编程语言，或你填写的【中文别名 / 备注】..."
            value="${escHtml(UI.searchQuery)}"
          />
        </div>

        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;color:var(--sf-fg-muted);cursor:pointer;">
          <input type="checkbox" id="sf-chk-global-search" ${UI.globalSearch ? 'checked' : ''} />
          搜索时跨所有文件夹
        </label>

        <select class="sf-select" id="sf-select-lang">
          <option value="">全部语言</option>
          ${languages.map((l) => `<option value="${escHtml(l.lang)}" ${UI.langFilter === l.lang ? 'selected' : ''}>${escHtml(l.lang)} (${l.cnt})</option>`).join('')}
        </select>

        <select class="sf-select" id="sf-select-sort">
          <option value="starred" ${store.config.sortBy === 'starred' ? 'selected' : ''}>按收藏时间</option>
          <option value="stars" ${store.config.sortBy === 'stars' ? 'selected' : ''}>按 Star 数最多</option>
          <option value="updated" ${store.config.sortBy === 'updated' ? 'selected' : ''}>按最近更新</option>
          <option value="name" ${store.config.sortBy === 'name' ? 'selected' : ''}>按名称/中文别名</option>
        </select>
      </div>

      <!-- Two-Pane Explorer Body -->
      <div class="sf-body">
        <aside class="sf-sidebar">
          <div
            class="sf-tree-item ${UI.currentFolderId === null && !isSearchingGlobal ? 'active' : ''}"
            data-drop-folder="ROOT"
            data-nav-folder="ROOT"
            title="所有未放进文件夹的收藏都在这里；拖进下方文件夹后就会从这里消失"
          >
            <div class="sf-tree-left">
              <span style="font-size:15px;">📥</span>
              <span class="sf-tree-name">未归档大厅 (根目录)</span>
            </div>
            <span class="sf-count-pill">${counts.direct.ROOT}</span>
          </div>

          <div
            class="sf-tree-item ${UI.currentFolderId === '__ALL__' ? 'active' : ''}"
            data-nav-folder="__ALL__"
            title="跨所有文件夹查看全部收藏"
          >
            <div class="sf-tree-left">
              <span style="font-size:15px;">🗂</span>
              <span class="sf-tree-name">全部收藏总览</span>
            </div>
            <span class="sf-count-pill">${counts.direct.ALL}</span>
          </div>

          <div class="sf-sidebar-section-title">
            <span>多级收藏文件夹</span>
            <button type="button" class="sf-icon-mini" id="sf-tree-add-root" title="在根目录新建文件夹">➕</button>
          </div>

          <div id="sf-tree-container">
            ${renderFolderTreeHTML(null, 0, counts)}
          </div>
        </aside>

        <section class="sf-main">
          <div class="sf-breadcrumb-bar">
            <div class="sf-breadcrumbs">
              ${isSearchingGlobal ? `
                <span class="sf-crumb current">🔍 全局搜索结果（共匹配 ${filtered.length} 项）</span>
              ` : UI.currentFolderId === '__ALL__' ? `
                <span class="sf-crumb current">🗂 全部收藏总览（${filtered.length} 项）</span>
              ` : `
                <span
                  class="sf-crumb ${UI.currentFolderId === null ? 'current' : ''}"
                  data-nav-folder="ROOT"
                  data-drop-folder="ROOT"
                >📥 未归档大厅</span>
                ${breadcrumbs.map((b, idx) => `
                  <span class="sf-crumb-sep">/</span>
                  <span
                    class="sf-crumb ${idx === breadcrumbs.length - 1 ? 'current' : ''}"
                    data-nav-folder="${b.id}"
                    data-drop-folder="${b.id}"
                  >${escHtml(b.icon)} ${escHtml(b.name)}</span>
                `).join('')}
              `}
            </div>

            <div style="display:flex;align-items:center;gap:10px;">
              ${UI.currentFolderId && UI.currentFolderId !== '__ALL__' && !isSearchingGlobal ? `
                <button type="button" class="sf-btn" id="sf-btn-new-subfolder" style="padding:3px 10px;font-size:12px;">
                  ➕ 在此新建子文件夹
                </button>
              ` : ''}
              ${filtered.length > 0 ? `
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;cursor:pointer;color:var(--sf-fg-muted);">
                  <input type="checkbox" id="sf-chk-select-all" ${allVisibleSelected ? 'checked' : ''} />
                  全选本页 (${filtered.length})
                </label>
              ` : ''}
            </div>
          </div>

          ${childFolders.length > 0 ? `
            <div>
              <div style="font-size:12px;font-weight:700;color:var(--sf-fg-muted);margin-bottom:8px;">
                文件夹 (${childFolders.length}) — 直接将下方项目拖入文件夹即可移入并从当前位置清除
              </div>
              <div class="sf-folders-grid">
                ${childFolders.map((f) => {
                  const subCnt = store.getChildFolders(f.id).length;
                  const itemCnt = counts.recursive[f.id] || 0;
                  return `
                    <div
                      class="sf-folder-card"
                      draggable="true"
                      data-folder-card="${f.id}"
                      data-drop-folder="${f.id}"
                    >
                      <div class="sf-folder-card-left">
                        <span class="sf-folder-icon">${escHtml(f.icon)}</span>
                        <div class="sf-folder-meta">
                          <div class="sf-folder-title" title="${escHtml(f.name)}">${escHtml(f.name)}</div>
                          <div class="sf-folder-sub">
                            ${itemCnt} 个项目${subCnt > 0 ? ` · ${subCnt} 个子文件夹` : ''}
                          </div>
                        </div>
                      </div>
                      <div class="sf-folder-ops">
                        <button type="button" class="sf-icon-mini" data-edit-folder="${f.id}" title="重命名/换图标">✏️</button>
                        <button type="button" class="sf-icon-mini" data-del-folder="${f.id}" title="解散文件夹">🗑</button>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}

          <div>
            ${filtered.length === 0 ? renderEmptyStateHTML(isSearchingGlobal, childFolders.length) : `
              <div style="font-size:12px;font-weight:700;color:var(--sf-fg-muted);margin-bottom:8px;">
                ${UI.currentFolderId === null && !isSearchingGlobal
                  ? `待归档仓库 (${filtered.length}) — 按住卡片拖入上方或左侧文件夹（支持勾选 / Shift 多选批量拖拽）`
                  : `仓库列表 (${filtered.length})`}
              </div>
              <div class="sf-repos-list">
                ${filtered.map((repo) => renderRepoCardHTML(repo, isSearchingGlobal || UI.currentFolderId === '__ALL__')).join('')}
              </div>
            `}
          </div>
        </section>
      </div>

      ${UI.selectedRepos.size > 0 ? `
        <div class="sf-batch-dock">
          <span style="font-size:13px;font-weight:700;color:var(--sf-accent);">
            ☑ 已选 ${UI.selectedRepos.size} 个仓库（可直接按住任一已选卡片批量拖拽）
          </span>
          <button type="button" class="sf-btn sf-btn-primary" id="sf-batch-move-btn">📁 批量转移到文件夹...</button>
          ${UI.currentFolderId !== null ? `
            <button type="button" class="sf-btn" id="sf-batch-to-root">↩ 移回未归档大厅</button>
          ` : ''}
          <button type="button" class="sf-btn" id="sf-batch-clear">✖ 取消选择</button>
        </div>
      ` : ''}
    `;

    bindPerRenderInputAndDragEvents(app, filtered);
  }

  function renderFolderTreeHTML(parentId, depth, counts) {
    const children = store.getChildFolders(parentId);
    if (children.length === 0) {
      return depth === 0
        ? `<div style="padding:10px 12px;font-size:12px;color:var(--sf-fg-muted);">暂无文件夹，点击上方「➕ 新建文件夹」开始归纳</div>`
        : '';
    }

    return children.map((f) => {
      const subChildren = store.getChildFolders(f.id);
      const hasSub = subChildren.length > 0;
      const expanded = UI.expandedFolders.has(f.id);
      const isActive = UI.currentFolderId === f.id && !(UI.searchQuery.trim() && UI.globalSearch);
      const padLeft = 8 + depth * 15;

      return `
        <div class="sf-tree-node-wrap">
          <div
            class="sf-tree-item ${isActive ? 'active' : ''}"
            style="padding-left:${padLeft}px;"
            draggable="true"
            data-tree-folder="${f.id}"
            data-nav-folder="${f.id}"
            data-drop-folder="${f.id}"
          >
            <div class="sf-tree-left">
              <span class="sf-tree-arrow" data-toggle-expand="${hasSub ? f.id : ''}">
                ${hasSub ? (expanded ? '▾' : '▸') : '·'}
              </span>
              <span>${escHtml(f.icon)}</span>
              <span class="sf-tree-name" title="${escHtml(f.name)}">${escHtml(f.name)}</span>
            </div>
            <span class="sf-count-pill">${counts.recursive[f.id] || 0}</span>
          </div>
          ${hasSub && expanded ? renderFolderTreeHTML(f.id, depth + 1, counts) : ''}
        </div>
      `;
    }).join('');
  }

  function renderEmptyStateHTML(isSearching, hasSubfolders) {
    if (isSearching || UI.langFilter) {
      return `
        <div class="sf-empty-state">
          <div style="font-size:32px;">🔍</div>
          <h3>没有找到匹配的收藏仓库</h3>
          <p style="font-size:13px;">试试清空搜索词或切换语言筛选条件</p>
        </div>
      `;
    }
    if (UI.currentFolderId === null) {
      return `
        <div class="sf-empty-state">
          <div style="font-size:36px;">✨</div>
          <h3>太清爽了！未归档大厅已全部整理完毕</h3>
          <p style="font-size:13px;">所有收藏项目都已归入各自的多级文件夹中，外面不再有任何杂乱堆积。</p>
        </div>
      `;
    }
    return `
      <div class="sf-empty-state">
        <div style="font-size:34px;">📂</div>
        <h3>${hasSubfolders ? '当前层级暂无直接存放的仓库' : '这个文件夹还是空的'}</h3>
        <p style="font-size:13px;">从「📥 未归档大厅」或其他目录把仓库拖进来，就会自动转移到这里</p>
      </div>
    `;
  }

  function renderRepoCardHTML(repo, showLocationBadge) {
    const isSelected = UI.selectedRepos.has(repo.fullName);
    const locText = repo.folderId ? `📁 ${store.getFolderPathString(repo.folderId)}` : '📥 未归档大厅';

    return `
      <div
        class="sf-repo-card ${isSelected ? 'selected' : ''}"
        draggable="true"
        data-repo-card="${escHtml(repo.fullName)}"
      >
        <input
          type="checkbox"
          class="sf-repo-check"
          data-repo-check="${escHtml(repo.fullName)}"
          ${isSelected ? 'checked' : ''}
          title="勾选多选（按住 Shift 点击可连续框选多行）"
        />

        <div class="sf-repo-content">
          <div class="sf-repo-header">
            <div class="sf-repo-title-group">
              ${repo.avatar ? `<img class="sf-repo-avatar" src="${escHtml(repo.avatar)}" alt="" loading="lazy" />` : ''}
              <a class="sf-repo-link" href="${escHtml(repo.htmlUrl || ('https://github.com/' + repo.fullName))}" target="_blank" rel="noopener">
                ${escHtml(repo.fullName)}
              </a>
              ${repo.alias ? `
                <span class="sf-alias-badge" style="cursor:pointer;" data-edit-note="${escHtml(repo.fullName)}" title="点击修改中文别名与备注">
                  🏷 ${escHtml(repo.alias)}
                </span>
              ` : ''}
              ${showLocationBadge ? `
                <span class="sf-folder-loc-badge" data-jump-folder="${escHtml(repo.folderId || 'ROOT')}" title="点击跳转到所在文件夹">
                  ${escHtml(locText)}
                </span>
              ` : ''}
            </div>

            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="sf-btn" style="padding:2px 9px;font-size:12px;" data-edit-note="${escHtml(repo.fullName)}">
                ✏️ ${repo.alias || repo.note ? '改备注' : '中文备注'}
              </button>
              <button type="button" class="sf-btn" style="padding:2px 9px;font-size:12px;" data-quick-move="${escHtml(repo.fullName)}">
                📁 移至...
              </button>
              ${repo.folderId ? `
                <button type="button" class="sf-btn" style="padding:2px 8px;font-size:12px;" data-move-root="${escHtml(repo.fullName)}" title="移出文件夹，退回未归档大厅">
                  ↩
                </button>
              ` : ''}
            </div>
          </div>

          ${repo.description ? `<div class="sf-repo-desc">${escHtml(repo.description)}</div>` : ''}

          ${repo.note ? `
            <div class="sf-note-box" style="cursor:pointer;" data-edit-note="${escHtml(repo.fullName)}" title="点击修改备注">
              <span>📝 <b>备注：</b>${escHtml(repo.note)}</span>
            </div>
          ` : ''}

          <div class="sf-repo-footer">
            <div class="sf-repo-stats">
              ${repo.language ? `
                <span><span class="sf-lang-dot" style="background:${escHtml(repo.langColor || '#8b949e')};"></span>${escHtml(repo.language)}</span>
              ` : ''}
              <span>★ ${(repo.stargazersCount || 0).toLocaleString()}</span>
              ${repo.forksCount ? `<span>⑂ ${repo.forksCount.toLocaleString()}</span>` : ''}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // PER-RENDER INPUTS & DRAG-AND-DROP BINDINGS
  // --------------------------------------------------------------------------
  function bindPerRenderInputAndDragEvents(app, visibleRepos) {
    const searchInput = app.querySelector('#sf-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        UI.searchQuery = e.target.value;
        renderApp();
        const nextInput = UI.appContainer?.querySelector('#sf-search-input');
        if (nextInput) {
          nextInput.focus();
          nextInput.setSelectionRange(pos, pos);
        }
      });
    }

    app.querySelector('#sf-chk-global-search')?.addEventListener('change', (e) => {
      UI.globalSearch = e.target.checked;
      renderApp();
    });
    app.querySelector('#sf-select-lang')?.addEventListener('change', (e) => {
      UI.langFilter = e.target.value;
      renderApp();
    });
    app.querySelector('#sf-select-sort')?.addEventListener('change', async (e) => {
      store.config.sortBy = e.target.value;
      await store.saveConfig();
      renderApp();
    });

    app.querySelector('#sf-chk-select-all')?.addEventListener('change', (e) => {
      if (e.target.checked) {
        visibleRepos.forEach((r) => UI.selectedRepos.add(r.fullName));
      } else {
        visibleRepos.forEach((r) => UI.selectedRepos.delete(r.fullName));
      }
      renderApp();
    });

    // Dragging Repo Cards (Single or Multi-Select Batch!)
    app.querySelectorAll('[data-repo-card]').forEach((card) => {
      const fn = card.getAttribute('data-repo-card');
      card.addEventListener('dragstart', (e) => {
        const batch = UI.selectedRepos.has(fn) ? Array.from(UI.selectedRepos) : [fn];
        UI.dragState = { kind: 'REPOS', repos: batch };
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', JSON.stringify(UI.dragState));

        const ghost = ensureDragGhost();
        ghost.textContent = batch.length > 1
          ? `📦 批量转移已选的 ${batch.length} 个仓库`
          : `📦 转移 ${fn}`;
        e.dataTransfer.setDragImage(ghost, 18, 18);
      });

      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        UI.dragState = null;
        clearAllDropHighlights();
        if (UI.pendingRenderAfterDrag) {
          UI.pendingRenderAfterDrag = false;
          renderApp();
        }
      });
    });

    // Dragging Folders into Folders (Infinite Nested Hierarchy!)
    app.querySelectorAll('[data-folder-card], [data-tree-folder]').forEach((fEl) => {
      const fid = fEl.getAttribute('data-folder-card') || fEl.getAttribute('data-tree-folder');
      if (!fid) return;

      fEl.addEventListener('dragstart', (e) => {
        e.stopPropagation();
        const folder = store.state.folders[fid];
        if (!folder) return;
        UI.dragState = { kind: 'FOLDER', folderId: fid };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', JSON.stringify(UI.dragState));

        const ghost = ensureDragGhost();
        ghost.textContent = `${folder.icon} 移动文件夹「${folder.name}」`;
        e.dataTransfer.setDragImage(ghost, 18, 18);
      });

      fEl.addEventListener('dragend', () => {
        UI.dragState = null;
        clearAllDropHighlights();
        if (UI.pendingRenderAfterDrag) {
          UI.pendingRenderAfterDrag = false;
          renderApp();
        }
      });
    });

    // Drop Targets: Folder Cards, Tree Nodes, Breadcrumbs & Root Hall
    app.querySelectorAll('[data-drop-folder]').forEach((dropEl) => {
      const rawTarget = dropEl.getAttribute('data-drop-folder');
      const targetFolderId = rawTarget === 'ROOT' ? null : rawTarget;

      dropEl.addEventListener('dragover', (e) => {
        const drag = UI.dragState;
        if (!drag) return;

        if (drag.kind === 'FOLDER') {
          if (drag.folderId === targetFolderId) return;
          if (targetFolderId && store.isDescendantOrSelf(targetFolderId, drag.folderId)) return;
        }

        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';

        if (!dropEl.classList.contains('sf-drop-hover')) {
          clearAllDropHighlights();
          dropEl.classList.add('sf-drop-hover');

          clearTimeout(UI.hoverExpandTimer);
          if (targetFolderId && dropEl.hasAttribute('data-tree-folder') && !UI.expandedFolders.has(targetFolderId)) {
            if (store.getChildFolders(targetFolderId).length > 0) {
              UI.hoverExpandTimer = setTimeout(() => {
                UI.expandedFolders.add(targetFolderId);
                renderApp();
              }, 520);
            }
          }
        }
      });

      dropEl.addEventListener('dragleave', (e) => {
        if (!dropEl.contains(e.relatedTarget)) {
          dropEl.classList.remove('sf-drop-hover');
        }
      });

      dropEl.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearAllDropHighlights();
        clearTimeout(UI.hoverExpandTimer);

        let drag = UI.dragState;
        if (!drag) {
          try {
            drag = JSON.parse(e.dataTransfer.getData('text/plain'));
          } catch {}
        }
        UI.dragState = null;
        if (!drag) return;

        if (drag.kind === 'REPOS' && Array.isArray(drag.repos)) {
          await executeCutMoveRepos(drag.repos, targetFolderId);
        } else if (drag.kind === 'FOLDER' && drag.folderId) {
          const moved = store.moveFolder(drag.folderId, targetFolderId);
          if (moved) {
            if (targetFolderId) UI.expandedFolders.add(targetFolderId);
            await store.saveState();
            renderApp();
            const fName = store.state.folders[drag.folderId]?.name || '';
            const destName = targetFolderId ? store.state.folders[targetFolderId]?.name : '根目录';
            showToast(`📁 已将文件夹「${fName}」移动至「${destName}」`);
          }
        }
      });
    });
  }

  function clearAllDropHighlights() {
    document.querySelectorAll('.sf-drop-hover').forEach((el) => el.classList.remove('sf-drop-hover'));
  }

  function navigateToFolder(folderId) {
    UI.currentFolderId = folderId;
    UI.selectedRepos.clear();

    if (folderId && folderId !== '__ALL__') {
      store.getBreadcrumbPath(folderId).forEach((b) => UI.expandedFolders.add(b.id));
    }
    renderApp();
  }

  async function executeCutMoveRepos(repoNames, targetFolderId) {
    const movedCount = store.moveReposToFolder(repoNames, targetFolderId);
    UI.selectedRepos.clear();
    await store.saveState();
    renderApp();

    if (movedCount > 0) {
      const destLabel = targetFolderId
        ? `${store.state.folders[targetFolderId]?.icon || '📁'} ${store.getFolderPathString(targetFolderId)}`
        : '📥 未归档大厅';
      showToast(`✅ 已将 ${movedCount} 个仓库转移至「${destLabel}」（原位置已移除）`, async () => {
        const undone = store.undoLastMove();
        if (undone > 0) {
          await store.saveState();
          renderApp();
          showToast(`↩ 已撤回 ${undone} 个仓库的移动`);
        }
      });
    }
  }

  // --------------------------------------------------------------------------
  // MODALS: CHINESE ALIAS & NOTE, CREATE/EDIT FOLDER, DISSOLVE, MOVE, GIST SYNC
  // --------------------------------------------------------------------------
  function closeActiveModal() {
    document.querySelectorAll('.sf-modal-mask').forEach((m) => m.remove());
  }

  function buildFlatFolderOptionsHTML(selectedId = null, excludeBranchId = null) {
    const lines = [`<option value="" ${!selectedId ? 'selected' : ''}>📥 未归档大厅（根目录）</option>`];
    const walk = (pid, depth) => {
      for (const f of store.getChildFolders(pid)) {
        if (excludeBranchId && store.isDescendantOrSelf(f.id, excludeBranchId)) continue;
        const prefix = '　'.repeat(depth) + (depth > 0 ? '└ ' : '');
        lines.push(`<option value="${f.id}" ${selectedId === f.id ? 'selected' : ''}>${prefix}${escHtml(f.icon)} ${escHtml(f.name)}</option>`);
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return lines.join('');
  }

  /**
   * Dedicated Crisp Modal for Chinese Alias & Detailed Note
   * Immune to background API sync re-renders and card drag events!
   */
  function openRepoNoteModal(fullName) {
    closeActiveModal();
    const key = String(fullName || '').trim().toLowerCase();
    const cached = store.state.repoCache[key] || { fullName };
    const meta = store.getRepoMeta(fullName) || { folderId: null, alias: '', note: '' };

    const mask = document.createElement('div');
    mask.className = 'sf-modal-mask';
    mask.innerHTML = `
      <div class="sf-modal" style="max-width:500px;">
        <h3>✏️ 设置中文别名与用途备注</h3>
        <div style="padding:8px 12px;background:var(--sf-bg-subtle);border:1px solid var(--sf-border-muted);border-radius:8px;margin-bottom:14px;">
          <div style="font-size:13.5px;font-weight:700;color:var(--sf-accent);">${escHtml(cached.fullName || fullName)}</div>
          ${cached.description ? `<div style="font-size:12px;color:var(--sf-fg-muted);margin-top:4px;line-height:1.45;">原简介：${escHtml(cached.description)}</div>` : ''}
        </div>

        <div style="font-size:12.5px;font-weight:600;margin-bottom:6px;">🏷 中文别名（醒目显示在英文仓库标题旁）</div>
        <input
          type="text"
          id="sf-note-modal-alias"
          class="sf-search-input"
          style="padding-left:12px;margin-bottom:14px;"
          placeholder="例如：网页转 Markdown 爬虫神器 / 本地大模型推理框架"
          value="${escHtml(meta.alias || '')}"
        />

        <div style="font-size:12.5px;font-weight:600;margin-bottom:6px;">📝 详细用途备注（支持随时按中文关键词全局秒搜）</div>
        <textarea
          id="sf-note-modal-note"
          rows="3"
          class="sf-search-input"
          style="padding-left:12px;margin-bottom:16px;font-family:inherit;resize:vertical;"
          placeholder="写下这个项目是解决什么问题的、怎么用，以后再多收藏也不怕忘..."
        >${escHtml(meta.note || '')}</textarea>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            ${(meta.alias || meta.note) ? `<button type="button" class="sf-btn sf-btn-danger" id="sf-note-modal-clear">清空备注</button>` : ''}
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="sf-btn" id="sf-note-modal-cancel">取消 (Esc)</button>
            <button type="button" class="sf-btn sf-btn-primary" id="sf-note-modal-save">💾 保存备注 (Enter)</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(mask);

    const aliasInput = mask.querySelector('#sf-note-modal-alias');
    const noteInput = mask.querySelector('#sf-note-modal-note');
    aliasInput?.focus();
    aliasInput?.select();

    const saveAndClose = async (aliasVal, noteVal) => {
      store.setRepoNoteAndAlias(fullName, aliasVal, noteVal);
      await store.saveState();
      closeActiveModal();
      renderApp();
      showToast(aliasVal || noteVal
        ? `✅ 已保存「${aliasVal || fullName}」的中文备注`
        : `🗑 已清空「${fullName}」的备注`);
    };

    mask.querySelector('#sf-note-modal-cancel').addEventListener('click', closeActiveModal);
    mask.addEventListener('click', (e) => { if (e.target === mask) closeActiveModal(); });

    mask.querySelector('#sf-note-modal-clear')?.addEventListener('click', () => saveAndClose('', ''));
    mask.querySelector('#sf-note-modal-save').addEventListener('click', () => {
      saveAndClose(aliasInput.value, noteInput.value);
    });

    aliasInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveAndClose(aliasInput.value, noteInput.value);
      } else if (e.key === 'Escape') {
        closeActiveModal();
      }
    });
    noteInput.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        saveAndClose(aliasInput.value, noteInput.value);
      } else if (e.key === 'Escape') {
        closeActiveModal();
      }
    });
  }

  function openFolderModal({ mode = 'create', parentId = null, folderId = null }) {
    closeActiveModal();
    const editingFolder = mode === 'edit' ? store.state.folders[folderId] : null;
    let chosenIcon = editingFolder ? editingFolder.icon : '📁';

    const mask = document.createElement('div');
    mask.className = 'sf-modal-mask';
    mask.innerHTML = `
      <div class="sf-modal">
        <h3>${mode === 'edit' ? '✏️ 编辑文件夹' : '➕ 新建收藏文件夹'}</h3>
        <div style="font-size:12.5px;color:var(--sf-fg-muted);margin-bottom:6px;">选择文件夹图标</div>
        <div class="sf-icon-picker">
          ${FOLDER_ICONS.map((ic) => `<span class="sf-icon-choice ${ic === chosenIcon ? 'selected' : ''}" data-pick-icon="${ic}">${ic}</span>`).join('')}
        </div>

        <div style="font-size:12.5px;color:var(--sf-fg-muted);margin-bottom:6px;">文件夹名称</div>
        <input
          type="text"
          id="sf-modal-fname"
          class="sf-search-input"
          style="padding-left:12px;margin-bottom:14px;"
          placeholder="例如：AI 大模型工具 / 前端组件库 / 爬虫与自动化"
          value="${escHtml(editingFolder ? editingFolder.name : '')}"
        />

        <div style="font-size:12.5px;color:var(--sf-fg-muted);margin-bottom:6px;">所属上级位置（支持无限多级嵌套）</div>
        <select id="sf-modal-fparent" class="sf-select" style="width:100%;margin-bottom:18px;padding:7px 10px;">
          ${buildFlatFolderOptionsHTML(mode === 'edit' ? editingFolder.parentId : parentId, editingFolder?.id)}
        </select>

        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button type="button" class="sf-btn" id="sf-modal-cancel">取消</button>
          <button type="button" class="sf-btn sf-btn-primary" id="sf-modal-confirm">
            ${mode === 'edit' ? '保存修改' : '立即创建'}
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(mask);

    const nameInput = mask.querySelector('#sf-modal-fname');
    nameInput?.focus();

    mask.querySelectorAll('[data-pick-icon]').forEach((el) => {
      el.addEventListener('click', () => {
        chosenIcon = el.getAttribute('data-pick-icon');
        mask.querySelectorAll('[data-pick-icon]').forEach((x) => x.classList.remove('selected'));
        el.classList.add('selected');
      });
    });

    mask.querySelector('#sf-modal-cancel').addEventListener('click', closeActiveModal);
    mask.addEventListener('click', (e) => { if (e.target === mask) closeActiveModal(); });

    const submit = async () => {
      const name = nameInput.value.trim();
      if (!name) {
        nameInput.focus();
        return;
      }
      const chosenParent = mask.querySelector('#sf-modal-fparent').value || null;
      if (mode === 'edit' && editingFolder) {
        store.renameFolder(editingFolder.id, name, chosenIcon);
        store.moveFolder(editingFolder.id, chosenParent);
      } else {
        const created = store.createFolder(name, chosenParent, chosenIcon);
        if (chosenParent) UI.expandedFolders.add(chosenParent);
        UI.expandedFolders.add(created.id);
      }
      await store.saveState();
      closeActiveModal();
      renderApp();
    };

    mask.querySelector('#sf-modal-confirm').addEventListener('click', submit);
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
      else if (e.key === 'Escape') closeActiveModal();
    });
  }

  function openDissolveFolderModal(folder) {
    closeActiveModal();
    const mask = document.createElement('div');
    mask.className = 'sf-modal-mask';
    mask.innerHTML = `
      <div class="sf-modal">
        <h3>🗑 解散文件夹「${escHtml(folder.icon)} ${escHtml(folder.name)}」</h3>
        <p style="font-size:13px;line-height:1.6;color:var(--sf-fg-muted);margin-bottom:18px;">
          解散该文件夹<b>不会取消你在 GitHub 上的任何 Star 收藏</b>。文件夹内的项目将安全退回到上级目录或「未归档大厅」。
        </p>
        <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">
          <button type="button" class="sf-btn" id="sf-dis-cancel">取消</button>
          <button type="button" class="sf-btn sf-btn-danger" id="sf-dis-confirm">确认解散（内部项目退回上级/根目录）</button>
        </div>
      </div>
    `;
    document.body.appendChild(mask);

    mask.querySelector('#sf-dis-cancel').addEventListener('click', closeActiveModal);
    mask.addEventListener('click', (e) => { if (e.target === mask) closeActiveModal(); });
    mask.querySelector('#sf-dis-confirm').addEventListener('click', async () => {
      const nextNav = folder.parentId || null;
      const released = store.deleteFolder(folder.id, 'parent');
      if (UI.currentFolderId === folder.id || !store.state.folders[UI.currentFolderId]) {
        UI.currentFolderId = nextNav;
      }
      await store.saveState();
      closeActiveModal();
      renderApp();
      showToast(`✅ 已解散文件夹「${folder.name}」，${released} 个仓库已退回`);
    });
  }

  function openMoveDestinationModal(repoNames) {
    closeActiveModal();
    const mask = document.createElement('div');
    mask.className = 'sf-modal-mask';
    mask.innerHTML = `
      <div class="sf-modal">
        <h3>📁 转移 ${repoNames.length} 个仓库到指定文件夹</h3>
        <p style="font-size:12.5px;color:var(--sf-fg-muted);margin-bottom:10px;">
          选择目标文件夹后，这些仓库会从当前位置移出并转入目标文件夹：
        </p>
        <select id="sf-move-target-select" class="sf-select" style="width:100%;padding:8px 10px;margin-bottom:14px;font-size:13.5px;">
          ${buildFlatFolderOptionsHTML(UI.currentFolderId === '__ALL__' ? null : UI.currentFolderId)}
        </select>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <button type="button" class="sf-btn" id="sf-move-quick-new">➕ 快速新建文件夹</button>
          <div style="display:flex;gap:8px;">
            <button type="button" class="sf-btn" id="sf-move-cancel">取消</button>
            <button type="button" class="sf-btn sf-btn-primary" id="sf-move-confirm">确认转移</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(mask);

    mask.querySelector('#sf-move-cancel').addEventListener('click', closeActiveModal);
    mask.addEventListener('click', (e) => { if (e.target === mask) closeActiveModal(); });
    mask.querySelector('#sf-move-quick-new').addEventListener('click', async () => {
      const name = prompt('输入新文件夹名称（将建在当前选中目录下）：');
      if (!name || !name.trim()) return;
      const pid = mask.querySelector('#sf-move-target-select').value || null;
      const created = store.createFolder(name.trim(), pid, '📁');
      await store.saveState();
      mask.querySelector('#sf-move-target-select').innerHTML = buildFlatFolderOptionsHTML(created.id);
    });
    mask.querySelector('#sf-move-confirm').addEventListener('click', async () => {
      const destId = mask.querySelector('#sf-move-target-select').value || null;
      closeActiveModal();
      await executeCutMoveRepos(repoNames, destId);
    });
  }

  function openGistSyncModal() {
    closeActiveModal();
    const cfg = store.config;
    const lastSyncStr = cfg.lastGistSyncAt
      ? new Date(cfg.lastGistSyncAt).toLocaleString('zh-CN')
      : '尚未进行云同步';

    const mask = document.createElement('div');
    mask.className = 'sf-modal-mask';
    mask.innerHTML = `
      <div class="sf-modal" style="max-width:520px;">
        <h3>☁️ 私有 Gist 云同步与本地备份</h3>
        <p style="font-size:12.5px;color:var(--sf-fg-muted);line-height:1.55;margin-bottom:12px;">
          你的所有多级文件夹结构与中文备注默认实时保存在本地浏览器中。配置 GitHub Token 后，可一键加密备份到你的<b>私有 Gist</b>，跨电脑无缝同步，同时解锁 5000 次/小时高速拉取全部私有/公开 Star！
        </p>

        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
          <span style="font-size:12.5px;font-weight:600;">GitHub Personal Access Token (需勾选 gist 权限)</span>
          <a href="https://github.com/settings/tokens/new?scopes=gist,read:user&description=GitHub-StarFolder-Sync" target="_blank" style="font-size:12px;color:var(--sf-accent);">
            🔑 一键前往 GitHub 生成 Token ↗
          </a>
        </div>
        <input
          type="password"
          id="sf-gist-token"
          class="sf-search-input"
          style="padding-left:12px;margin-bottom:10px;"
          placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
          value="${escHtml(cfg.githubToken || '')}"
        />

        <div style="font-size:12px;color:var(--sf-fg-muted);margin-bottom:10px;">
          私有 Gist ID（留空即可，首次上传会自动创建或自动查找已有备份）：
          <input
            type="text"
            id="sf-gist-id"
            class="sf-search-input"
            style="padding-left:10px;margin-top:4px;"
            placeholder="自动识别 github-star-folders-sync.json"
            value="${escHtml(cfg.gistId || '')}"
          />
        </div>

        <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;margin-bottom:14px;cursor:pointer;">
          <input type="checkbox" id="sf-gist-auto" ${cfg.autoGistSync ? 'checked' : ''} />
          每次移动文件夹或修改中文备注后自动后台同步到私有 Gist
        </label>

        <div id="sf-gist-status" style="font-size:12px;color:var(--sf-fg-muted);margin-bottom:14px;">
          上次云同步：${escHtml(lastSyncStr)}
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;padding-bottom:14px;border-bottom:1px solid var(--sf-border-muted);margin-bottom:14px;">
          <button type="button" class="sf-btn sf-btn-primary" id="sf-btn-gist-push">☁️ 上传本地目录到云端</button>
          <button type="button" class="sf-btn sf-btn-accent" id="sf-btn-gist-pull">📥 从云端拉取恢复到本地</button>
          <button type="button" class="sf-btn" id="sf-btn-save-cfg">仅保存配置</button>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <div style="display:flex;gap:8px;">
            <button type="button" class="sf-btn" id="sf-btn-export-json">💾 导出 JSON 文件</button>
            <button type="button" class="sf-btn" id="sf-btn-import-json">📂 导入 JSON 文件</button>
            <input type="file" id="sf-file-import" accept=".json" style="display:none;" />
          </div>
          <button type="button" class="sf-btn" id="sf-gist-close">关闭</button>
        </div>
      </div>
    `;
    document.body.appendChild(mask);

    const readFormCfg = async () => {
      store.config.githubToken = mask.querySelector('#sf-gist-token').value.trim();
      store.config.gistId = mask.querySelector('#sf-gist-id').value.trim();
      store.config.autoGistSync = mask.querySelector('#sf-gist-auto').checked;
      await store.saveConfig();
    };

    const statusEl = mask.querySelector('#sf-gist-status');

    mask.querySelector('#sf-gist-close').addEventListener('click', closeActiveModal);
    mask.addEventListener('click', (e) => { if (e.target === mask) closeActiveModal(); });

    mask.querySelector('#sf-btn-save-cfg').addEventListener('click', async () => {
      await readFormCfg();
      statusEl.textContent = '✅ 配置已保存！';
      showToast('✅ 云同步配置已保存');
    });

    mask.querySelector('#sf-btn-gist-push').addEventListener('click', async () => {
      await readFormCfg();
      statusEl.textContent = '⏳ 正在加密上传至私有 Gist...';
      try {
        const resp = await safeSendMessage({
          type: 'GIST_PUSH',
          token: store.config.githubToken,
          gistId: store.config.gistId,
          payload: store.exportSyncPayload(),
        }, 20000);
        if (!resp || !resp.ok) throw new Error(resp?.error || '上传失败');
        store.config.gistId = resp.gistId;
        store.config.lastGistSyncAt = resp.syncedAt;
        await store.saveConfig();
        mask.querySelector('#sf-gist-id').value = resp.gistId;
        statusEl.textContent = `✅ 上传成功！Gist ID: ${resp.gistId}`;
        showToast('☁️ 已成功备份到你的私有 GitHub Gist');
      } catch (err) {
        statusEl.textContent = `❌ ${err.message}`;
      }
    });

    mask.querySelector('#sf-btn-gist-pull').addEventListener('click', async () => {
      await readFormCfg();
      statusEl.textContent = '⏳ 正在从私有 Gist 拉取数据...';
      try {
        const resp = await safeSendMessage({
          type: 'GIST_PULL',
          token: store.config.githubToken,
          gistId: store.config.gistId,
        }, 20000);
        if (!resp || !resp.ok) throw new Error(resp?.error || '拉取失败');
        store.importSyncPayload(resp.payload, 'overwrite');
        store.config.gistId = resp.gistId;
        store.config.lastGistSyncAt = resp.syncedAt;
        await store.saveState(false);
        await store.saveConfig();
        mask.querySelector('#sf-gist-id').value = resp.gistId;
        statusEl.textContent = '✅ 已从云端成功恢复所有多级文件夹与中文备注！';
        renderApp();
        showToast('📥 已从私有 Gist 恢复全部收藏目录与备注');
      } catch (err) {
        statusEl.textContent = `❌ ${err.message}`;
      }
    });

    mask.querySelector('#sf-btn-export-json').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(store.exportSyncPayload(), null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `github-starfolder-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    const fileInput = mask.querySelector('#sf-file-import');
    mask.querySelector('#sf-btn-import-json').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const parsed = JSON.parse(reader.result);
          store.importSyncPayload(parsed, 'merge');
          await store.saveState();
          renderApp();
          statusEl.textContent = '✅ JSON 备份导入成功！';
          showToast('📂 已成功导入合并 JSON 备份文件');
        } catch (err) {
          statusEl.textContent = `❌ 导入失败: ${err.message}`;
        }
      };
      reader.readAsText(file);
    });
  }

  // --------------------------------------------------------------------------
  // REPOSITORY DETAIL PAGE QUICK-ARCHIVE & CHINESE NOTE WIDGET
  // --------------------------------------------------------------------------
  async function mountRepoDetailWidget(fullName) {
    const existing = document.getElementById('sf-repo-detail-widget');
    if (UI.isMountingRepoWidget || (existing && existing.isConnected)) return;
    const actionList = document.querySelector('ul.pagehead-actions');
    if (!actionList) return;

    UI.isMountingRepoWidget = true;
    try {
      await store.load();
      if (document.getElementById('sf-repo-detail-widget')) return;

      const li = document.createElement('li');
      li.id = 'sf-repo-detail-widget';
      li.className = 'sf-repo-page-btn-wrap';
      actionList.prepend(li);

      const renderWidget = () => {
        const meta = store.getRepoMeta(fullName);
        const folderPath = meta?.folderId && store.state.folders[meta.folderId]
          ? `${store.state.folders[meta.folderId].icon} ${store.getFolderPathString(meta.folderId)}`
          : null;

        li.innerHTML = `
          <button type="button" class="sf-btn ${folderPath ? 'sf-btn-accent' : ''}" id="sf-repo-pop-trigger" style="font-size:12px;padding:3px 10px;">
            ${folderPath ? `📁 已归入: ${escHtml(folderPath)}` : '📁 归入收藏文件夹'}
            ${meta?.alias ? ` · 🏷 ${escHtml(meta.alias)}` : ''}
          </button>
        `;

        li.querySelector('#sf-repo-pop-trigger').addEventListener('click', (e) => {
          e.stopPropagation();
          const existingPop = li.querySelector('.sf-repo-popover');
          if (existingPop) {
            existingPop.remove();
            return;
          }
          openRepoPopover(li, fullName, renderWidget);
        });
      };

      renderWidget();

      // Listen for native GitHub Unstar clicks on this repository page so unstarred repos
      // disappear from all StarFolder folders immediately!
      if (!actionList.__sfUnstarBound) {
        actionList.__sfUnstarBound = true;
        actionList.addEventListener('click', (e) => {
          const btn = e.target.closest('button[type="submit"], button[aria-label*="Unstar"], button[data-ga-click*="unstar"]');
          if (!btn) return;
          const form = btn.closest('form');
          const action = form?.getAttribute('action') || '';
          const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
          const isUnstar = /\/unstar(?:$|\?)/i.test(action)
            || aria.includes('unstar')
            || !!btn.closest('.starring-container.on .starred');

          if (isUnstar) {
            setTimeout(async () => {
              await store.load();
              const removed = store.removeRepos([fullName]);
              if (removed > 0) {
                await store.saveState();
                renderWidget();
                showToast('🗑 已取消星标，并自动从收藏文件夹中移除');
              }
            }, 350);
          }
        }, true);
      }
    } finally {
      UI.isMountingRepoWidget = false;
    }
  }

  function openRepoPopover(containerLi, fullName, onUpdated) {
    const meta = store.getRepoMeta(fullName) || { folderId: null, alias: '', note: '' };
    const pop = document.createElement('div');
    pop.className = 'sf-repo-popover';
    pop.innerHTML = `
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;">📁 归入真·文件夹并添加中文备注</div>
      <div style="font-size:11.5px;color:var(--sf-fg-muted);margin-bottom:4px;">选择存放文件夹</div>
      <div style="display:flex;gap:6px;margin-bottom:10px;">
        <select id="sf-pop-folder" class="sf-select" style="flex:1;">
          ${buildFlatFolderOptionsHTML(meta.folderId)}
        </select>
        <button type="button" class="sf-btn" id="sf-pop-newf" title="新建文件夹" style="padding:3px 8px;">➕</button>
      </div>

      <div style="font-size:11.5px;color:var(--sf-fg-muted);margin-bottom:4px;">中文别名（醒目显示）</div>
      <input
        type="text"
        id="sf-pop-alias"
        class="sf-search-input"
        style="padding-left:10px;margin-bottom:8px;"
        placeholder="例如：开源本地知识库问答"
        value="${escHtml(meta.alias || '')}"
      />

      <div style="font-size:11.5px;color:var(--sf-fg-muted);margin-bottom:4px;">用途备注</div>
      <textarea
        id="sf-pop-note"
        rows="2"
        class="sf-search-input"
        style="padding-left:10px;margin-bottom:10px;font-family:inherit;"
        placeholder="记录这个项目的亮点或使用场景..."
      >${escHtml(meta.note || '')}</textarea>

      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="sf-btn" id="sf-pop-close" style="padding:3px 10px;font-size:12px;">关闭</button>
        <button type="button" class="sf-btn sf-btn-primary" id="sf-pop-save" style="padding:3px 12px;font-size:12px;">💾 保存归档</button>
      </div>
    `;
    containerLi.appendChild(pop);

    pop.addEventListener('click', (e) => e.stopPropagation());
    pop.querySelector('#sf-pop-close').addEventListener('click', () => pop.remove());

    pop.querySelector('#sf-pop-newf').addEventListener('click', async () => {
      const name = prompt('新建文件夹名称：');
      if (!name || !name.trim()) return;
      const pid = pop.querySelector('#sf-pop-folder').value || null;
      const created = store.createFolder(name.trim(), pid, '📁');
      await store.saveState();
      pop.querySelector('#sf-pop-folder').innerHTML = buildFlatFolderOptionsHTML(created.id);
    });

    pop.querySelector('#sf-pop-save').addEventListener('click', async () => {
      const fid = pop.querySelector('#sf-pop-folder').value || null;
      const alias = pop.querySelector('#sf-pop-alias').value.trim();
      const note = pop.querySelector('#sf-pop-note').value.trim();

      const desc = document.querySelector('meta[name="description"]')?.content || '';
      const parts = fullName.split('/');
      store.upsertRepos([{
        fullName,
        owner: parts[0],
        name: parts[1],
        avatar: `https://github.com/${parts[0]}.png?size=40`,
        htmlUrl: `https://github.com/${fullName}`,
        description: desc.replace(/^GitHub - [^:]+:\s*/i, ''),
      }], false);

      store.moveReposToFolder([fullName], fid);
      store.setRepoNoteAndAlias(fullName, alias, note);
      await store.saveState();
      pop.remove();
      onUpdated();
      showToast(`✅ 已归档至「${store.getFolderPathString(fid)}」`);
    });
  }

  // --------------------------------------------------------------------------
  // TOAST NOTIFICATION WITH OPTIONAL 1-CLICK UNDO
  // --------------------------------------------------------------------------
  let toastTimer = null;
  function showToast(message, onUndo = null) {
    document.querySelectorAll('.sf-toast').forEach((t) => t.remove());
    const toast = document.createElement('div');
    toast.className = 'sf-toast';
    toast.innerHTML = `
      <span>${escHtml(message)}</span>
      ${onUndo ? `<button type="button" class="sf-btn sf-btn-accent" id="sf-toast-undo" style="padding:2px 9px;font-size:12px;">↩ 撤回</button>` : ''}
    `;
    document.body.appendChild(toast);

    if (onUndo) {
      toast.querySelector('#sf-toast-undo')?.addEventListener('click', () => {
        clearTimeout(toastTimer);
        toast.remove();
        onUndo();
      });
    }

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.remove(), 4200);
  }

  // --------------------------------------------------------------------------
  // INITIALIZE & LISTEN FOR GITHUB TURBO SPA PAGE TRANSITIONS
  // --------------------------------------------------------------------------
  let lastCheckedUrl = window.location.href;

  function unmountStarsExplorer() {
    if (UI.layoutObserver) {
      UI.layoutObserver.disconnect();
      UI.layoutObserver = null;
    }
    document.querySelectorAll('#gh-starfolder-app').forEach((n) => n.remove());
    document.querySelectorAll('.gh-sf-hide-native').forEach((el) => el.classList.remove('gh-sf-hide-native'));
    document.body.classList.remove('gh-sf-widescreen');
    UI.appContainer = null;
    UI.nativeElements = [];
  }

  function checkAndMount() {
    const ctx = detectPageType();
    if (ctx.type === 'STARS_PAGE') {
      mountStarsExplorer(ctx.username);
    } else {
      if (UI.appContainer || document.getElementById('gh-starfolder-app')) {
        unmountStarsExplorer();
      }
      if (ctx.type === 'REPO_DETAIL') {
        mountRepoDetailWidget(ctx.fullName);
      }
    }
  }

  // Real-time multi-tab sync: if user unstars or archives a repo in another GitHub tab,
  // refresh this Stars tab automatically without needing reload!
  if (isExtensionContextAlive() && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[window.STARFOLDER_CONSTANTS.STORAGE_DATA_KEY] || changes[window.STARFOLDER_CONSTANTS.STORAGE_CFG_KEY]) {
        if (detectPageType().type === 'STARS_PAGE' && UI.appContainer && UI.appContainer.isConnected && !UI.dragState) {
          store.load().then(() => renderApp()).catch(() => {});
        }
      }
    });
  }

  document.addEventListener('turbo:load', checkAndMount);
  document.addEventListener('turbo:render', checkAndMount);
  document.addEventListener('turbo:frame-load', checkAndMount);
  window.addEventListener('popstate', () => setTimeout(checkAndMount, 60));

  // Self-heal & refresh when switching back to an open GitHub Stars tab
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const ctx = detectPageType();
      if (ctx.type === 'STARS_PAGE') {
        checkAndMount();
        if (!UI.isSyncingApi && Date.now() - (store.state.lastStarSyncAt || 0) > 15000) {
          triggerFullStarSync(ctx.username, false);
        }
      }
    }
  });

  setInterval(() => {
    if (window.location.href !== lastCheckedUrl) {
      lastCheckedUrl = window.location.href;
      checkAndMount();
    } else if (detectPageType().type === 'STARS_PAGE') {
      const appEl = document.getElementById('gh-starfolder-app');
      if (!appEl || !appEl.isConnected) {
        // Re-mount automatically if GitHub lazy turbo-frame swapped out the Stars container!
        checkAndMount();
      } else if (appEl.parentElement) {
        UI.nativeElements = collectNativeChildren(appEl.parentElement);
        applyViewModeVisibility();
      }
    }
  }, 600);

  checkAndMount();
})();
