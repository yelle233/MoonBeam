(function () {
  const THEME_KEY = 'moonbeam-site-theme';
  const RELEASES_API = 'https://api.github.com/repos/yelle233/MoonBeam/releases/latest';
  const REPO_API = 'https://api.github.com/repos/yelle233/MoonBeam';
  const CONTRIBUTORS_API = 'https://api.github.com/repos/yelle233/MoonBeam/contributors?per_page=30';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const root = document.documentElement;

  let currentTheme = 'light';
  try {
    if (localStorage.getItem(THEME_KEY) === 'dark') currentTheme = 'dark';
  } catch (_) {}

  const themeBtn = document.getElementById('themeToggle');
  const stageImg = document.getElementById('stageImg');
  const stageTitle = document.getElementById('stageTitle');
  const stageViewport = document.getElementById('stageViewport');
  const appFrame = document.getElementById('appFrame');
  const sceneTabs = Array.from(document.querySelectorAll('[data-scene-src]'));

  function sceneSrcFor(tab) {
    if (!tab) return '';
    const darkSrc = tab.getAttribute('data-scene-dark-src');
    if (currentTheme === 'dark' && darkSrc) return darkSrc;
    return tab.getAttribute('data-scene-src') || '';
  }

  function selectScene(tab, animate) {
    if (!tab || !stageImg) return;
    sceneTabs.forEach((item) => {
      const active = item === tab;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', String(active));
    });
    const src = sceneSrcFor(tab);
    const title = tab.getAttribute('data-scene-title') || 'MoonBeam Preview';
    const apply = () => {
      if (src) {
        stageImg.src = src;
        stageImg.alt = title;
      }
      if (stageTitle) stageTitle.textContent = title;
      if (stageViewport) {
        window.setTimeout(() => stageViewport.classList.remove('is-switching'), 80);
      }
    };
    if (animate && !reducedMotion && stageViewport) {
      stageViewport.classList.add('is-switching');
      window.setTimeout(apply, 130);
    } else {
      apply();
    }
  }

  function syncWorkspaceThemeScene() {
    const active = sceneTabs.find((tab) => tab.classList.contains('active'));
    if (active && active.getAttribute('data-scene-key') === 'workspace') {
      selectScene(active, false);
    }
  }

  function applyTheme(theme) {
    currentTheme = theme;
    root.setAttribute('data-theme', theme);
    if (themeBtn) {
      const nextLabel = theme === 'light' ? '深色模式' : '浅色模式';
      themeBtn.setAttribute('title', nextLabel);
      themeBtn.setAttribute('aria-label', nextLabel);
    }
    syncWorkspaceThemeScene();
  }
  applyTheme(currentTheme);

  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const next = currentTheme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch (_) {}
    });
  }

  // Floating transparent-to-frosted navbar and mobile menu
  const topbar = document.querySelector('.topbar');
  const mobileNavToggle = document.getElementById('mobileNavToggle');
  const mobileNavPanel = document.getElementById('mobileNavPanel');

  function updateTopbar() {
    if (!topbar) return;
    topbar.classList.toggle('is-scrolled', window.scrollY >= 24);
  }
  updateTopbar();
  window.addEventListener('scroll', updateTopbar, { passive: true });

  if (mobileNavToggle && topbar) {
    mobileNavToggle.addEventListener('click', () => {
      const open = topbar.classList.toggle('nav-open');
      mobileNavToggle.setAttribute('aria-expanded', String(open));
      mobileNavToggle.setAttribute('aria-label', open ? '关闭导航' : '打开导航');
    });
  }
  if (mobileNavPanel && topbar && mobileNavToggle) {
    mobileNavPanel.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        topbar.classList.remove('nav-open');
        mobileNavToggle.setAttribute('aria-expanded', 'false');
        mobileNavToggle.setAttribute('aria-label', '打开导航');
      });
    });
  }

  // Vertical rolling editorial word reel
  const wordReel = document.getElementById('heroWordReel');
  if (wordReel && !reducedMotion) {
    const reelWords = ['低割裂', '有回声', '归本地', '可扩展'];
    let reelIndex = 0;
    const rotateReel = () => {
      wordReel.classList.add('is-leaving');
      window.setTimeout(() => {
        reelIndex = (reelIndex + 1) % reelWords.length;
        wordReel.textContent = reelWords[reelIndex];
        wordReel.classList.remove('is-leaving');
        wordReel.classList.add('is-entering');
        void wordReel.offsetWidth;
        wordReel.classList.remove('is-entering');
      }, 280);
    };
    window.setInterval(rotateReel, 2600);
  }

  // Showcase scene pills
  sceneTabs.forEach((tab) => {
    tab.addEventListener('click', () => selectScene(tab, true));
  });

  // Gentle elevated-frame tilt on desktop pointers
  if (appFrame && finePointer && !reducedMotion) {
    appFrame.addEventListener('pointermove', (event) => {
      const rect = appFrame.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - 0.5;
      const y = (event.clientY - rect.top) / rect.height - 0.5;
      const rotateX = Math.max(-2, Math.min(2, y * -4));
      const rotateY = Math.max(-2, Math.min(2, x * 4));
      appFrame.style.transform = `perspective(1200px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg)`;
    });
    appFrame.addEventListener('pointerleave', () => {
      appFrame.style.transform = 'perspective(1200px) rotateX(0deg) rotateY(0deg)';
    });
  }

  // Image lightbox
  const lightbox = document.getElementById('lightboxModal');
  const lightboxImg = document.getElementById('lightboxImg');
  function openLightbox() {
    if (!lightbox || !lightboxImg || !stageImg || !stageImg.getAttribute('src')) return;
    lightboxImg.src = stageImg.src;
    lightboxImg.alt = stageImg.alt;
    lightbox.classList.add('open');
    document.body.style.overflow = 'hidden';
  }
  function closeLightbox() {
    if (!lightbox) return;
    lightbox.classList.remove('open');
    document.body.style.overflow = '';
  }
  if (stageViewport) {
    stageViewport.addEventListener('click', openLightbox);
    stageViewport.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openLightbox();
      }
    });
  }
  if (lightbox) lightbox.addEventListener('click', closeLightbox);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeLightbox();
  });

  // Scroll reveal entrances
  const revealItems = Array.from(document.querySelectorAll('.reveal'));
  if ('IntersectionObserver' in window && !reducedMotion) {
    const revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.14, rootMargin: '0px 0px -36px 0px' });
    revealItems.forEach((item) => revealObserver.observe(item));
  } else {
    revealItems.forEach((item) => item.classList.add('is-visible'));
  }

  // Unified three-chapter workbench switcher
  const workbenchTabs = Array.from(document.querySelectorAll('[data-workbench-tab]'));
  const workbenchPanes = Array.from(document.querySelectorAll('[data-workbench-pane]'));
  const workbenchDemos = Array.from(document.querySelectorAll('[data-workbench-demo]'));
  const workbenchOrder = ['reading', 'rhythm', 'studio'];
  let activeWorkbenchChapter = 'reading';

  function setWorkbenchChapter(key) {
    if (!workbenchOrder.includes(key)) return;
    activeWorkbenchChapter = key;
    workbenchTabs.forEach((tab) => {
      const active = tab.getAttribute('data-workbench-tab') === key;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    workbenchPanes.forEach((pane) => {
      pane.classList.toggle('active', pane.getAttribute('data-workbench-pane') === key);
    });
    workbenchDemos.forEach((demo) => {
      demo.classList.toggle('active', demo.getAttribute('data-workbench-demo') === key);
    });
  }

  workbenchTabs.forEach((tab) => {
    tab.addEventListener('click', () => setWorkbenchChapter(tab.getAttribute('data-workbench-tab') || 'reading'));
  });
  document.querySelectorAll('[data-workbench-next]').forEach((button) => {
    button.addEventListener('click', () => {
      const next = workbenchOrder[(workbenchOrder.indexOf(activeWorkbenchChapter) + 1) % workbenchOrder.length];
      setWorkbenchChapter(next);
    });
  });

  // Live selection popover demo
  const selectionDemo = document.getElementById('selectionDemo');
  const popoverOutput = document.getElementById('popoverOutput');
  const popoverTabs = Array.from(document.querySelectorAll('[data-popover-mode]'));
  const highlight = document.getElementById('demoHighlight');
  const popoverTexts = {
    translate: 'scaling factor √dₖ：缩放因子，根号下键向量维度。',
    explain: '除以 √dₖ 是为了避免维度升高时点积过大，使 softmax 输入保持在梯度更稳定的范围。',
    note: '已锚定到本节：注意力缩放与训练稳定性直接相关，可与后续多头机制一起复习。',
    ask: '追问示例：如果键向量维度继续增大，为什么 softmax 会更容易饱和？'
  };
  const popoverModes = ['translate', 'explain', 'note', 'ask'];
  let popoverMode = 'translate';
  let popoverInteracted = false;
  let popoverTimer = 0;
  let typeTimer = 0;

  function renderPopoverText(mode) {
    if (!popoverOutput) return;
    window.clearInterval(typeTimer);
    const text = popoverTexts[mode] || '';
    if (reducedMotion) {
      popoverOutput.textContent = text;
      return;
    }
    let index = 0;
    popoverOutput.textContent = '';
    typeTimer = window.setInterval(() => {
      index += 1;
      popoverOutput.textContent = text.slice(0, index);
      if (index >= text.length) window.clearInterval(typeTimer);
    }, 18);
  }

  function setPopoverMode(mode) {
    popoverMode = mode;
    popoverTabs.forEach((tab) => {
      const active = tab.getAttribute('data-popover-mode') === mode;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    renderPopoverText(mode);
  }

  popoverTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      popoverInteracted = true;
      window.clearInterval(popoverTimer);
      setPopoverMode(tab.getAttribute('data-popover-mode') || 'translate');
    });
  });

  document.querySelectorAll('[data-highlight-color]').forEach((dot) => {
    dot.addEventListener('click', () => {
      popoverInteracted = true;
      window.clearInterval(popoverTimer);
      document.querySelectorAll('[data-highlight-color]').forEach((item) => item.classList.remove('active'));
      dot.classList.add('active');
      if (highlight) {
        highlight.classList.remove('hl-amber', 'hl-green', 'hl-blue', 'hl-rose', 'hl-purple');
        highlight.classList.add(`hl-${dot.getAttribute('data-highlight-color')}`);
      }
    });
  });

  if (selectionDemo && 'IntersectionObserver' in window && !reducedMotion) {
    const popoverObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting && !popoverInteracted && !popoverTimer) {
          popoverTimer = window.setInterval(() => {
            const nextIndex = (popoverModes.indexOf(popoverMode) + 1) % popoverModes.length;
            setPopoverMode(popoverModes[nextIndex]);
          }, 4500);
        } else if (!entry.isIntersecting && popoverTimer) {
          window.clearInterval(popoverTimer);
          popoverTimer = 0;
        }
      });
    }, { threshold: 0.35 });
    popoverObserver.observe(selectionDemo);
  }

  // ReaderDock calendar / outline demo
  const dockDemo = document.getElementById('readerDockDemo');
  const calendarGrid = document.getElementById('calendarGrid');
  const readingDateLabel = document.getElementById('readingDateLabel');
  const readingTotal = document.getElementById('readingTotal');
  const readingBooks = document.getElementById('readingBooks');
  const readingData = {
    2: { total: '共 52 分钟', books: ['Attention Is All You Need'] },
    4: { total: '共 1 小时 24 分钟', books: ['Transformer 精读指南', 'Attention Is All You Need'] },
    9: { total: '共 2 小时 05 分钟', books: ['Rust 异步运行时设计笔记', 'Transformer 精读指南'] },
    15: { total: '共 1 小时 12 分钟', books: ['Transformer 精读指南'] },
    21: { total: '共 58 分钟', books: ['Attention Is All You Need'] },
    28: { total: '共 1 小时 47 分钟', books: ['Rust 异步运行时设计笔记'] }
  };
  const activeDates = Object.keys(readingData).map(Number);
  let activeReadingDate = 4;
  let calendarInteracted = false;
  let calendarTimer = 0;

  function updateReadingDay(day) {
    activeReadingDate = day;
    const data = readingData[day];
    if (!data) return;
    if (readingDateLabel) readingDateLabel.textContent = `12 月 ${day} 日`;
    if (readingTotal) readingTotal.textContent = data.total;
    if (readingBooks) {
      readingBooks.innerHTML = '';
      data.books.forEach((book) => {
        const li = document.createElement('li');
        li.textContent = book;
        readingBooks.appendChild(li);
      });
    }
    if (calendarGrid) {
      calendarGrid.querySelectorAll('.calendar-day').forEach((item) => {
        item.classList.toggle('active', Number(item.getAttribute('data-day')) === day);
      });
    }
  }

  if (calendarGrid) {
    const firstDay = new Date(2026, 11, 1).getDay();
    const leading = (firstDay + 6) % 7;
    for (let i = 0; i < leading; i += 1) {
      const blank = document.createElement('span');
      blank.className = 'calendar-day dim';
      blank.textContent = '·';
      calendarGrid.appendChild(blank);
    }
    for (let day = 1; day <= 31; day += 1) {
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'calendar-day';
      cell.textContent = String(day);
      if (readingData[day]) {
        cell.classList.add('has-reading');
        cell.setAttribute('data-day', String(day));
        cell.setAttribute('aria-label', `12 月 ${day} 日阅读记录`);
        cell.addEventListener('click', () => {
          calendarInteracted = true;
          window.clearInterval(calendarTimer);
          updateReadingDay(day);
        });
      } else {
        cell.disabled = true;
      }
      calendarGrid.appendChild(cell);
    }
    updateReadingDay(activeReadingDate);
  }

  document.querySelectorAll('[data-dock-panel]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.getAttribute('data-dock-panel');
      document.querySelectorAll('[data-dock-panel]').forEach((item) => {
        const active = item === tab;
        item.classList.toggle('active', active);
        item.setAttribute('aria-selected', String(active));
      });
      const calendarPanel = document.getElementById('dockCalendarPanel');
      const outlinePanel = document.getElementById('dockOutlinePanel');
      if (calendarPanel) calendarPanel.classList.toggle('active', target === 'calendar');
      if (outlinePanel) outlinePanel.classList.toggle('active', target === 'outline');
    });
  });

  if (dockDemo && 'IntersectionObserver' in window && !reducedMotion) {
    const calendarObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting && !calendarInteracted && !calendarTimer) {
          calendarTimer = window.setInterval(() => {
            const index = activeDates.indexOf(activeReadingDate);
            updateReadingDay(activeDates[(index + 1) % activeDates.length]);
          }, 3800);
        } else if (!entry.isIntersecting && calendarTimer) {
          window.clearInterval(calendarTimer);
          calendarTimer = 0;
        }
      });
    }, { threshold: 0.32 });
    calendarObserver.observe(dockDemo);
  }

  // Appearance and plugin-market studio
  const studio = document.getElementById('appearanceStudio');
  if (studio) {
    const syncStudioAccent = (accent) => {
      studio.style.setProperty('--studio-accent', accent);
      studio.setAttribute('data-accent', accent);
    };
    syncStudioAccent('#2f5e4e');

    studio.querySelectorAll('.tone-pill[data-tone]').forEach((button) => {
      button.addEventListener('click', () => {
        studio.querySelectorAll('.tone-pill[data-tone]').forEach((item) => item.classList.remove('active'));
        button.classList.add('active');
        studio.setAttribute('data-tone', button.getAttribute('data-tone') || 'ivory');
      });
    });

    studio.querySelectorAll('.accent-swatch').forEach((button) => {
      button.addEventListener('click', () => {
        studio.querySelectorAll('.accent-swatch').forEach((item) => item.classList.remove('active'));
        button.classList.add('active');
        syncStudioAccent(button.getAttribute('data-accent') || '#2f5e4e');
      });
    });

    studio.querySelectorAll('.demo-switch').forEach((button) => {
      button.addEventListener('click', () => {
        button.classList.toggle('active');
      });
    });
  }

  // Cursor-tracking bento spotlight
  if (finePointer) {
    document.querySelectorAll('.bento-card').forEach((card) => {
      card.addEventListener('pointermove', (event) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--mx', `${((event.clientX - rect.left) / rect.width) * 100}%`);
        card.style.setProperty('--my', `${((event.clientY - rect.top) / rect.height) * 100}%`);
      });
    });
  }

  // Count-up stats once visible
  const statNumbers = Array.from(document.querySelectorAll('.ledger-cell strong'));
  const animatedStats = new WeakSet();
  function animateStat(el) {
    if (!el || animatedStats.has(el)) return;
    animatedStats.add(el);
    const target = Number(el.getAttribute('data-target') || '0');
    const suffix = el.getAttribute('data-suffix') || '';
    if (reducedMotion || !Number.isFinite(target)) {
      el.textContent = `${target}${suffix}`;
      return;
    }
    const start = performance.now();
    const duration = 1100;
    const step = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = `${Math.round(target * eased)}${suffix}`;
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  if ('IntersectionObserver' in window) {
    const statObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          animateStat(entry.target);
          statObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.45 });
    statNumbers.forEach((el) => statObserver.observe(el));
  } else {
    statNumbers.forEach(animateStat);
  }

  function updateStat(id, value, suffix) {
    const el = document.getElementById(id);
    if (!el || !Number.isFinite(value) || value <= 0) return;
    el.setAttribute('data-target', String(value));
    el.setAttribute('data-suffix', suffix);
    if (animatedStats.has(el)) el.textContent = `${value}${suffix}`;
  }

  const STAR_CACHE_KEY = 'moonbeam-repo-stars-v1';
  const STAR_CACHE_TTL = 10 * 60 * 1000;
  const SHIELDS_STARS_API = 'https://img.shields.io/github/stars/yelle233/MoonBeam.json';

  function parseStarCount(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
    if (typeof raw !== 'string') return null;
    const cleaned = raw.trim().toLowerCase();
    const match = cleaned.match(/^(\d+(?:\.\d+)?)([km])?$/);
    if (!match) return null;
    const num = Number.parseFloat(match[1]);
    if (!Number.isFinite(num)) return null;
    if (match[2] === 'k') return Math.round(num * 1000);
    if (match[2] === 'm') return Math.round(num * 1000000);
    return Math.floor(num);
  }

  function formatStarCount(count) {
    if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return String(count);
  }

  function applyStarCount(count) {
    if (!Number.isFinite(count) || count < 0) return;
    const formatted = formatStarCount(count);
    document.querySelectorAll('[data-star-count]').forEach((el) => {
      el.textContent = formatted;
      const btn = el.closest('.github-star-btn');
      if (btn) {
        btn.classList.add('has-stars');
        const label = `在 GitHub 上为 MoonBeam 点 Star（当前 ${formatted} Stars）`;
        btn.setAttribute('title', label);
        btn.setAttribute('aria-label', label);
      }
    });
    updateStat('statStars', count, '+');
  }

  function readStarCache() {
    try {
      const raw = localStorage.getItem(STAR_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const count = parseStarCount(parsed && parsed.count);
      if (count === null || !parsed.fetchedAt) return null;
      return { count, fresh: Date.now() - parsed.fetchedAt < STAR_CACHE_TTL };
    } catch (_) {
      return null;
    }
  }

  function writeStarCache(count) {
    try {
      localStorage.setItem(STAR_CACHE_KEY, JSON.stringify({ count, fetchedAt: Date.now() }));
    } catch (_) {}
  }

  async function hydrateStarCount() {
    const cached = readStarCache();
    if (cached) {
      applyStarCount(cached.count);
      if (cached.fresh) return;
    }

    try {
      const response = await fetch(REPO_API, { headers: { Accept: 'application/vnd.github+json' } });
      if (response.ok) {
        const repo = await response.json();
        const count = parseStarCount(repo && repo.stargazers_count);
        if (count !== null) {
          applyStarCount(count);
          writeStarCache(count);
          return;
        }
      }
    } catch (_) {}

    try {
      const response = await fetch(SHIELDS_STARS_API);
      if (response.ok) {
        const data = await response.json();
        const count = parseStarCount(data && (data.value ?? data.message));
        if (count !== null) {
          applyStarCount(count);
          writeStarCache(count);
        }
      }
    } catch (_) {}
  }

  void hydrateStarCount();

  // Collapsible macOS architecture selector
  const macCard = document.getElementById('macCard');
  const macToggleBtn = document.getElementById('macToggleBtn');
  if (macCard && macToggleBtn) {
    macToggleBtn.addEventListener('click', () => {
      const open = macCard.classList.toggle('is-open');
      macToggleBtn.setAttribute('aria-expanded', String(open));
    });
  }

  // OS recommendation and release hydration
  function detectDesktopOs() {
    const platform = (navigator.platform || '').toLowerCase();
    const ua = navigator.userAgent || '';
    if (/android/i.test(ua)) return 'android';
    if (platform.includes('win') || /windows/i.test(ua)) return 'win';
    if (platform.includes('mac') || /macintosh/i.test(ua)) return 'mac';
    if (platform.includes('linux') || /linux/i.test(ua)) return 'linux';
    return 'win';
  }
  const desktopOs = detectDesktopOs();
  const osCard = document.querySelector(`[data-os-card="${desktopOs}"]`);
  if (osCard) osCard.classList.add('is-recommended');

  const heroDlBtn = document.getElementById('heroDownloadBtn');
  const downloadVersion = document.getElementById('downloadVersionTag');
  const RELEASE_CACHE_KEY = 'moonbeam-latest-release-v2';
  const RELEASE_CACHE_TTL = 10 * 60 * 1000;
  const JSDELIVR_PACKAGE_API = 'https://data.jsdelivr.com/v1/packages/gh/yelle233/MoonBeam';
  const JSDELIVR_PACKAGE_JSON = 'https://cdn.jsdelivr.net/gh/yelle233/MoonBeam@main/package.json';
  const LATEST_RELEASE_PAGE = 'https://github.com/yelle233/MoonBeam/releases/latest';

  function normalizeVersionTag(value) {
    if (typeof value !== 'string') return '';
    const match = value.trim().match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
    return match ? `v${match[1]}` : '';
  }

  function compareVersions(a, b) {
    const pa = String(a).replace(/^v/, '').split(/[.-]/);
    const pb = String(b).replace(/^v/, '').split(/[.-]/);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      const na = Number.parseInt(pa[i] || '0', 10);
      const nb = Number.parseInt(pb[i] || '0', 10);
      if (na !== nb) return na - nb;
    }
    return 0;
  }

  function applyReleaseHydration(tag, links) {
    const normalizedTag = normalizeVersionTag(tag);
    if (downloadVersion && normalizedTag) downloadVersion.textContent = normalizedTag;

    const winUrl = links && links.win ? links.win : LATEST_RELEASE_PAGE;
    const macArmUrl = links && links.macArm ? links.macArm : LATEST_RELEASE_PAGE;
    const macX64Url = links && links.macX64 ? links.macX64 : LATEST_RELEASE_PAGE;
    const linuxUrl = links && links.linux ? links.linux : LATEST_RELEASE_PAGE;
    const androidUrl = links && links.android ? links.android : LATEST_RELEASE_PAGE;

    const winCard = document.getElementById('dlWin');
    const macArmLink = document.getElementById('dlMacArm');
    const macX64Link = document.getElementById('dlMacX64');
    const linuxCard = document.getElementById('dlLinux');
    const androidCard = document.getElementById('dlAndroid');
    if (winCard) winCard.setAttribute('href', winUrl);
    if (macArmLink) macArmLink.setAttribute('href', macArmUrl);
    if (macX64Link) macX64Link.setAttribute('href', macX64Url);
    if (linuxCard) linuxCard.setAttribute('href', linuxUrl);
    if (androidCard) androidCard.setAttribute('href', androidUrl);

    if (heroDlBtn) {
      if (desktopOs === 'android') heroDlBtn.setAttribute('href', androidUrl);
      else if (desktopOs === 'win') heroDlBtn.setAttribute('href', winUrl);
      else if (desktopOs === 'mac') heroDlBtn.setAttribute('href', macArmUrl);
      else heroDlBtn.setAttribute('href', linuxUrl);
    }
  }

  function readReleaseCache() {
    try {
      const raw = localStorage.getItem(RELEASE_CACHE_KEY);
      if (!raw) return null;
      const cached = JSON.parse(raw);
      if (!cached || typeof cached !== 'object') return null;
      if (!Number.isFinite(cached.fetchedAt) || Date.now() - cached.fetchedAt >= RELEASE_CACHE_TTL) return null;
      if (!normalizeVersionTag(cached.tag)) return null;
      return cached;
    } catch (_) {
      return null;
    }
  }

  function writeReleaseCache(tag, links) {
    try {
      localStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), tag, links }));
    } catch (_) {}
  }

  function releaseLinksFromAssets(data) {
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const findUrl = (predicate) => {
      const hit = assets.find((asset) =>
        asset &&
        typeof asset.name === 'string' &&
        typeof asset.browser_download_url === 'string' &&
        !/\.blockmap$/i.test(asset.name) &&
        !/\.ya?ml$/i.test(asset.name) &&
        predicate(asset.name)
      );
      return hit ? hit.browser_download_url : null;
    };

    return {
      win: findUrl((name) => /\.exe$/i.test(name)) || LATEST_RELEASE_PAGE,
      macArm:
        findUrl((name) => /arm64.*\.dmg$/i.test(name)) ||
        findUrl((name) => /\.dmg$/i.test(name) && !/(x64|intel|x86_64)/i.test(name)) ||
        LATEST_RELEASE_PAGE,
      macX64:
        findUrl((name) => /(x64|intel|x86_64).*\.dmg$/i.test(name)) ||
        findUrl((name) => /\.dmg$/i.test(name) && !/arm64/i.test(name)) ||
        LATEST_RELEASE_PAGE,
      linux:
        findUrl((name) => /\.deb$/i.test(name)) ||
        findUrl((name) => /\.AppImage$/i.test(name)) ||
        LATEST_RELEASE_PAGE,
      android: findUrl((name) => /\.apk$/i.test(name)) || LATEST_RELEASE_PAGE
    };
  }

  async function fetchGithubRelease() {
    const response = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error(`GitHub release request failed: ${response.status}`);
    const data = await response.json();
    const tag = normalizeVersionTag(data && data.tag_name);
    if (!tag) throw new Error('GitHub release tag missing');
    return { tag, links: releaseLinksFromAssets(data) };
  }

  async function fetchJsDelivrVersion() {
    const response = await fetch(JSDELIVR_PACKAGE_API);
    if (!response.ok) throw new Error(`jsDelivr package request failed: ${response.status}`);
    const data = await response.json();
    const versions = Array.isArray(data.versions) ? data.versions : [];
    const stable = versions
      .map((item) => (item && typeof item.version === 'string' ? item.version : ''))
      .filter((version) => normalizeVersionTag(version) && !version.includes('-'))
      .sort((a, b) => compareVersions(b, a));
    if (!stable.length) throw new Error('jsDelivr versions missing');
    return { tag: normalizeVersionTag(stable[0]), links: null };
  }

  async function fetchPackageJsonVersion() {
    const response = await fetch(JSDELIVR_PACKAGE_JSON);
    if (!response.ok) throw new Error(`package.json request failed: ${response.status}`);
    const data = await response.json();
    const tag = normalizeVersionTag(data && data.version);
    if (!tag) throw new Error('package.json version missing');
    return { tag, links: null };
  }

  async function hydrateLatestRelease() {
    const cached = readReleaseCache();
    if (cached) {
      applyReleaseHydration(cached.tag, cached.links);
      return;
    }

    const sources = [fetchGithubRelease, fetchJsDelivrVersion, fetchPackageJsonVersion];
    for (const source of sources) {
      try {
        const result = await source();
        applyReleaseHydration(result.tag, result.links);
        writeReleaseCache(result.tag, result.links);
        return;
      } catch (_) {}
    }
  }

  void hydrateLatestRelease();

  // Contributor hydration with static SSR fallback
  const fallbackAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  document.querySelectorAll('img').forEach((img) => {
    img.addEventListener('error', () => {
      if (img.src !== fallbackAvatar) img.src = fallbackAvatar;
    }, { once: true });
  });

  const contribList = document.getElementById('contributorsList');
  if (contribList) {
    fetch(CONTRIBUTORS_API, { headers: { Accept: 'application/vnd.github+json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((list) => {
        if (!Array.isArray(list)) return;
        const users = list.filter((user) =>
          user && typeof user.login === 'string' && user.type !== 'Bot' && !/\[bot\]$/i.test(user.login)
        );
        if (users.length === 0) return;
        updateStat('statContributors', users.length, '+');
        contribList.innerHTML = '';
        users.forEach((user) => {
          const link = document.createElement('a');
          link.className = 'contrib-pill';
          link.href = /^https:\/\//i.test(user.html_url || '')
            ? user.html_url
            : `https://github.com/${encodeURIComponent(user.login)}`;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';

          const avatar = document.createElement('img');
          avatar.className = 'contrib-avatar';
          avatar.loading = 'lazy';
          avatar.alt = user.login;
          avatar.src = typeof user.avatar_url === 'string' && /^https:\/\//i.test(user.avatar_url)
            ? `${user.avatar_url}${user.avatar_url.includes('?') ? '&' : '?'}s=48`
            : `https://github.com/${encodeURIComponent(user.login)}.png?size=48`;
          avatar.addEventListener('error', () => {
            if (avatar.src !== fallbackAvatar) avatar.src = fallbackAvatar;
          }, { once: true });

          const name = document.createElement('span');
          name.textContent = `@${user.login}`;
          link.appendChild(avatar);
          link.appendChild(name);
          contribList.appendChild(link);
        });
      })
      .catch(() => {});
  }
})();
