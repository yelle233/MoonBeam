(function () {
  var root = document.documentElement;
  var siteRootMeta = document.querySelector('meta[name="site-root"]');
  var siteRoot = siteRootMeta ? siteRootMeta.getAttribute('content') : './';
  if (!siteRoot.endsWith('/')) siteRoot += '/';

  // Theme initialization & toggle (default: light unless user explicitly chose dark)
  var THEME_KEY = 'moonbeam-site-theme';
  var initialTheme = 'light';
  try {
    if (localStorage.getItem(THEME_KEY) === 'dark') {
      initialTheme = 'dark';
    }
  } catch (_) {}
  root.setAttribute('data-theme', initialTheme);

  var themeBtn = document.getElementById('themeToggle');
  var themeChoices = document.querySelectorAll('[data-theme-choice]');
  function syncThemeLabel(theme) {
    if (themeBtn) {
      var nextLabel = theme === 'light' ? '深色模式' : '浅色模式';
      themeBtn.setAttribute('title', nextLabel);
      themeBtn.setAttribute('aria-label', nextLabel);
    }
    themeChoices.forEach(function (btn) {
      var active = btn.getAttribute('data-theme-choice') === theme;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }
  syncThemeLabel(initialTheme);

  function setTheme(next) {
    root.setAttribute('data-theme', next);
    syncThemeLabel(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (_) {}
  }

  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      setTheme(next);
    });
  }
  themeChoices.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var next = btn.getAttribute('data-theme-choice') === 'dark' ? 'dark' : 'light';
      setTheme(next);
    });
  });

  // Collapsible sidebar groups (VitePress-style)
  document.querySelectorAll('.sidebar-group-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var group = btn.closest('.sidebar-group');
      if (!group) return;
      var collapsed = group.classList.toggle('is-collapsed');
      btn.setAttribute('aria-expanded', String(!collapsed));
    });
  });

  // Mobile sidebar drawer
  var menuBtn = document.getElementById('mobileMenuBtn');
  var sidebar = document.getElementById('docsSidebar');
  var scrim = document.getElementById('sidebarScrim');
  function setSidebarOpen(open) {
    if (!sidebar || !scrim) return;
    sidebar.classList.toggle('open', open);
    scrim.classList.toggle('open', open);
    if (menuBtn) menuBtn.setAttribute('aria-expanded', String(open));
  }
  if (menuBtn) {
    menuBtn.addEventListener('click', function () {
      setSidebarOpen(!sidebar.classList.contains('open'));
    });
  }
  if (scrim) {
    scrim.addEventListener('click', function () {
      setSidebarOpen(false);
    });
  }

  // ScrollSpy for right-hand TOC
  var tocLinks = Array.prototype.slice.call(document.querySelectorAll('.docs-toc a[href^="#"]'));
  if (tocLinks.length > 0 && 'IntersectionObserver' in window) {
    var linkById = new Map();
    var headings = [];
    tocLinks.forEach(function (link) {
      var id = decodeURIComponent(link.getAttribute('href').slice(1));
      var target = document.getElementById(id);
      if (target) {
        linkById.set(id, link);
        headings.push(target);
      }
    });
    if (headings.length > 0) {
      var activate = function (id) {
        tocLinks.forEach(function (el) {
          el.classList.remove('active');
        });
        var active = linkById.get(id);
        if (active) active.classList.add('active');
      };
      activate(headings[0].id);
      var observer = new IntersectionObserver(
        function (entries) {
          var visible = entries
            .filter(function (entry) {
              return entry.isIntersecting;
            })
            .sort(function (a, b) {
              return a.boundingClientRect.top - b.boundingClientRect.top;
            });
          if (visible.length > 0) {
            activate(visible[0].target.id);
          }
        },
        { rootMargin: '-70px 0px -65% 0px', threshold: 0.05 }
      );
      headings.forEach(function (h) {
        observer.observe(h);
      });
    }
  }

  // Code block copy buttons
  document.querySelectorAll('.code-copy-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var wrapper = btn.closest('.code-block');
      var codeEl = wrapper ? wrapper.querySelector('pre code') : null;
      if (!codeEl) return;
      var text = codeEl.textContent || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          var original = btn.textContent;
          btn.textContent = '已复制';
          setTimeout(function () {
            btn.textContent = original;
          }, 1500);
        });
      }
    });
  });

  // Image click lightbox
  var zoomableImages = document.querySelectorAll('.prose figure img, .hero-shot img, .shot-card img');
  if (zoomableImages.length > 0) {
    var lightbox = document.createElement('div');
    lightbox.className = 'lightbox';
    lightbox.setAttribute('role', 'dialog');
    lightbox.setAttribute('aria-label', '图片放大预览');
    var lightImg = document.createElement('img');
    lightbox.appendChild(lightImg);
    document.body.appendChild(lightbox);

    zoomableImages.forEach(function (img) {
      img.addEventListener('click', function () {
        lightImg.src = img.src;
        lightImg.alt = img.alt || '';
        lightbox.classList.add('open');
      });
    });

    lightbox.addEventListener('click', function () {
      lightbox.classList.remove('open');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && lightbox.classList.contains('open')) {
        lightbox.classList.remove('open');
      }
    });
  }

  // Full-text Search Modal (Ctrl+K / /)
  var searchOpenBtn = document.getElementById('searchOpenBtn');
  var searchBackdrop = document.getElementById('searchModal');
  var searchInput = document.getElementById('searchInput');
  var searchResults = document.getElementById('searchResults');
  var searchCloseBtn = document.getElementById('searchCloseBtn');
  var cachedIndex = null;

  function loadIndex() {
    if (cachedIndex) return Promise.resolve(cachedIndex);
    return fetch(siteRoot + 'assets/search-index.json')
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        cachedIndex = Array.isArray(data) ? data : [];
        return cachedIndex;
      })
      .catch(function () {
        return [];
      });
  }

  function renderSearch(query) {
    if (!searchResults) return;
    var q = (query || '').trim().toLowerCase();
    loadIndex().then(function (items) {
      if (!q) {
        var topItems = items.slice(0, 8);
        searchResults.innerHTML = topItems
          .map(function (item) {
            return (
              '<a class="search-hit" href="' +
              siteRoot +
              item.url +
              '">' +
              '<div class="search-hit-title">' +
              escapeHtml(item.title) +
              '</div>' +
              '<div class="search-hit-sub">' +
              escapeHtml(item.category) +
              '</div>' +
              '<div class="search-hit-snippet">' +
              escapeHtml(item.summary || item.text.slice(0, 110)) +
              '</div></a>'
            );
          })
          .join('');
        return;
      }

      var terms = q.split(/\s+/).filter(Boolean);
      var scored = [];
      items.forEach(function (item) {
        var titleLower = item.title.toLowerCase();
        var sectionLower = (item.section || '').toLowerCase();
        var textLower = item.text.toLowerCase();
        var score = 0;
        var ok = terms.every(function (t) {
          var hitTitle = titleLower.indexOf(t) !== -1;
          var hitSec = sectionLower.indexOf(t) !== -1;
          var hitBody = textLower.indexOf(t) !== -1;
          if (hitTitle) score += 10;
          if (hitSec) score += 6;
          if (hitBody) score += 2;
          return hitTitle || hitSec || hitBody;
        });
        if (ok) scored.push({ item: item, score: score });
      });

      scored.sort(function (a, b) {
        return b.score - a.score;
      });

      if (scored.length === 0) {
        searchResults.innerHTML =
          '<div class="search-empty">未找到与 “' + escapeHtml(query) + '” 相关的内容，可尝试搜索“快捷键”“Ollama”“Mermaid”“笔记导出”。</div>';
        return;
      }

      searchResults.innerHTML = scored
        .slice(0, 12)
        .map(function (entry) {
          var item = entry.item;
          var idx = item.text.toLowerCase().indexOf(terms[0]);
          var start = Math.max(0, idx - 28);
          var snippet =
            (start > 0 ? '…' : '') +
            item.text.slice(start, start + 130) +
            (start + 130 < item.text.length ? '…' : '');
          return (
            '<a class="search-hit" href="' +
            siteRoot +
            item.url +
            '">' +
            '<div class="search-hit-title">' +
            escapeHtml(item.section ? item.title + ' · ' + item.section : item.title) +
            '</div>' +
            '<div class="search-hit-sub">' +
            escapeHtml(item.category) +
            '</div>' +
            '<div class="search-hit-snippet">' +
            escapeHtml(snippet) +
            '</div></a>'
          );
        })
        .join('');
    });
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function openSearch() {
    if (!searchBackdrop) return;
    searchBackdrop.classList.add('open');
    renderSearch(searchInput ? searchInput.value : '');
    if (searchInput) {
      setTimeout(function () {
        searchInput.focus();
        searchInput.select();
      }, 20);
    }
  }

  function closeSearch() {
    if (!searchBackdrop) return;
    searchBackdrop.classList.remove('open');
  }

  if (searchOpenBtn) searchOpenBtn.addEventListener('click', openSearch);
  if (searchCloseBtn) searchCloseBtn.addEventListener('click', closeSearch);
  if (searchBackdrop) {
    searchBackdrop.addEventListener('click', function (e) {
      if (e.target === searchBackdrop) closeSearch();
    });
  }
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      renderSearch(searchInput.value);
    });
  }

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (searchBackdrop && searchBackdrop.classList.contains('open')) closeSearch();
      else openSearch();
      return;
    }
    if (
      e.key === '/' &&
      document.activeElement &&
      !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)
    ) {
      e.preventDefault();
      openSearch();
      return;
    }
    if (e.key === 'Escape' && searchBackdrop && searchBackdrop.classList.contains('open')) {
      closeSearch();
    }
  });

  // Live GitHub star count with shared localStorage cache and Shields.io fallback
  var STAR_CACHE_KEY = 'moonbeam-repo-stars-v1';
  var STAR_CACHE_TTL = 10 * 60 * 1000;
  var REPO_API = 'https://api.github.com/repos/yelle233/MoonBeam';
  var SHIELDS_STARS_API = 'https://img.shields.io/github/stars/yelle233/MoonBeam.json';

  function parseStarCount(raw) {
    if (typeof raw === 'number' && isFinite(raw) && raw >= 0) return Math.floor(raw);
    if (typeof raw !== 'string') return null;
    var match = raw.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)([km])?$/);
    if (!match) return null;
    var num = parseFloat(match[1]);
    if (!isFinite(num)) return null;
    if (match[2] === 'k') return Math.round(num * 1000);
    if (match[2] === 'm') return Math.round(num * 1000000);
    return Math.floor(num);
  }

  function formatStarCount(count) {
    if (count >= 1000) return (count / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(count);
  }

  function applyStarCount(count) {
    if (typeof count !== 'number' || !isFinite(count) || count < 0) return;
    var formatted = formatStarCount(count);
    document.querySelectorAll('[data-star-count]').forEach(function (el) {
      el.textContent = formatted;
      var btn = el.closest('.github-star-btn');
      if (btn) {
        btn.classList.add('has-stars');
        var label = '在 GitHub 上为 MoonBeam 点 Star（当前 ' + formatted + ' Stars）';
        btn.setAttribute('title', label);
        btn.setAttribute('aria-label', label);
      }
    });
  }

  function readStarCache() {
    try {
      var raw = localStorage.getItem(STAR_CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      var count = parseStarCount(parsed && parsed.count);
      if (count === null || !parsed.fetchedAt) return null;
      return { count: count, fresh: Date.now() - parsed.fetchedAt < STAR_CACHE_TTL };
    } catch (_) {
      return null;
    }
  }

  function writeStarCache(count) {
    try {
      localStorage.setItem(STAR_CACHE_KEY, JSON.stringify({ count: count, fetchedAt: Date.now() }));
    } catch (_) {}
  }

  (function hydrateStarCount() {
    if (!document.querySelector('[data-star-count]')) return;
    var cached = readStarCache();
    if (cached) {
      applyStarCount(cached.count);
      if (cached.fresh) return;
    }

    fetch(REPO_API, { headers: { Accept: 'application/vnd.github+json' } })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (repo) {
        var count = parseStarCount(repo && repo.stargazers_count);
        if (count !== null) {
          applyStarCount(count);
          writeStarCache(count);
          return true;
        }
        return false;
      })
      .catch(function () {
        return false;
      })
      .then(function (ok) {
        if (ok) return;
        return fetch(SHIELDS_STARS_API)
          .then(function (r) {
            return r.ok ? r.json() : null;
          })
          .then(function (data) {
            var count = parseStarCount(data && (data.value != null ? data.value : data.message));
            if (count !== null) {
              applyStarCount(count);
              writeStarCache(count);
            }
          })
          .catch(function () {});
      });
  })();
})();
