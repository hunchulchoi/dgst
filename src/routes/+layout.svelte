<script>
  import { ThemeSync } from '#lib/components/ui/index.js';
  import Header from '#lib/components/header.svelte';
  import Footer from '#lib/components/footer.svelte';
  import Memo from '#lib/components/memo.svelte';
  import { blur } from 'svelte/transition';
  import { page } from '$app/state';
  import { updated } from '$app/state';
  import {
    afterNavigate,
    beforeNavigate,
    disableScrollHandling,
    refreshAll
  } from '$app/navigation';
  import { browser } from '$app/env';
  import { onMount } from 'svelte';
  import { resetSignInOnPageShow } from '#lib/util/signIn.ts';
  import {
    reportSlowInitialLoad,
    reportSlowLoad,
    startInitialLoadLongTaskObserver
  } from '#lib/util/logSlowLoad.js';
  import { isExternalSerialPortError, reportClientError } from '#lib/util/reportClientPageError.js';
  import { isInterruptedFetchError } from '#lib/util/fetchErrors.js';
  import { isGameNoticeOpen } from '#lib/util/gameNoticePeriod.js';
  import { isFreeBoardLegacyPath } from '#lib/util/boardPaths.js';
  import { alarmCount, boardListReloadKey, boardListReloading } from '#lib/util/store.js';
  import {
    getClientNavigationContext,
    recordClientNavigationComplete,
    recordClientNavigationStart
  } from '#lib/util/clientNavigationContext.js';
  import '../app.css';

  let { data, children } = $props();

  if (browser) startInitialLoadLongTaskObserver();

  /** @type {number} */
  let navigationStartedAt = 0;

  /** @type {string | undefined} */
  let navigationFromPath;

  /** @type {string | undefined} */
  let navigationToPath;

  /** @type {number | undefined} */
  let mobileLayoutNormalizationFrame;

  /** @type {number | undefined} */
  let mobileLayoutNormalizationTimer;

  /** @type {number | undefined} */
  let boardDetailScrollResetFrame;

  /** @type {number | undefined} */
  let boardDetailScrollResetTimer;

  /** @type {(() => void) | undefined} */
  let cancelNonCriticalInitialWork;

  /** 게시판 목록 → 글 상세 이동 시 blur (beforeNavigate에서 미리 켬 — 첫 클릭부터 적용) */
  let boardListToDetailBlur = $state(false);

  /** @param {string} pathname */
  function isBoardListPath(pathname) {
    return pathname === '/' || /^\/board\/[^/]+(\/\d+)?$/.test(pathname);
  }

  /** @param {string} pathname */
  function isBoardDetailPath(pathname) {
    return /^\/board\/[^/]+\/\d+\/[^/]+$/.test(pathname);
  }

  /**
   * @param {string} fromPathname
   * @param {string} toPathname
   */
  function isBoardDetailNavigation(fromPathname, toPathname) {
    return fromPathname !== toPathname && isBoardDetailPath(toPathname);
  }

  /**
   * @param {string} fromPathname
   * @param {string} toPathname
   */
  function isBoardListNavigation(fromPathname, toPathname) {
    return isBoardListPath(fromPathname) && isBoardListPath(toPathname);
  }

  /**
   * @param {string} fromPathname
   * @param {string} toPathname
   */
  function isBoardDetailToListNavigation(fromPathname, toPathname) {
    return isBoardDetailPath(fromPathname) && isBoardListPath(toPathname);
  }

  const blurTransition = { amount: 40, duration: 400 };

  /** @param {string} pathname */
  function layoutPageKey(pathname) {
    return pathname.split('?')[0];
  }

  /** @param {unknown} value */
  function getErrorMessage(value) {
    if (value instanceof Error) return value.message;
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  /** @param {unknown} value */
  function isStaleBuildError(value) {
    const message = getErrorMessage(value);

    return (
      message.includes('_app/immutable/') ||
      /Failed to fetch dynamically imported module/i.test(message) ||
      /Importing a module script failed/i.test(message) ||
      /error loading dynamically imported module/i.test(message) ||
      /Loading chunk \d+ failed/i.test(message)
    );
  }

  function reloadForFreshBuild() {
    const key = `dgst:fresh-build-reload:${location.pathname}`;
    if (sessionStorage.getItem(key) === '1') return;

    sessionStorage.setItem(key, '1');
    setTimeout(() => {
      location.reload();
    }, 50);
  }

  const pageTransitionBlur = $derived(
    $boardListReloading || boardListToDetailBlur ? blurTransition : undefined
  );

  beforeNavigate(({ from, to, type, willUnload, cancel, shallow }) => {
    if (shallow && type === 'goto') return;

    if (browser && updated.current && !willUnload && to?.url) {
      cancel();
      location.href = to.url.href;
      return;
    }

    navigationStartedAt = performance.now();
    navigationFromPath = from?.url?.pathname;
    navigationToPath = to?.url?.pathname;
    recordClientNavigationStart({
      fromPath: from?.url?.pathname,
      toPath: to?.url?.pathname,
      fromRouteId: from?.route?.id ?? undefined,
      toRouteId: to?.route?.id ?? undefined,
      type
    });

    if (from && to) {
      const entersBoardDetail = isBoardDetailNavigation(from.url.pathname, to.url.pathname);
      const returnsToBoardList = isBoardDetailToListNavigation(from.url.pathname, to.url.pathname);
      boardListToDetailBlur =
        entersBoardDetail ||
        isBoardListNavigation(from.url.pathname, to.url.pathname) ||
        returnsToBoardList;
      if (entersBoardDetail || returnsToBoardList) resetBoardDetailWidth();
    }
  });

  function resetViewportScrollToTop() {
    if (!browser) return;
    const previousScrollBehavior = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = 'auto';
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    document.documentElement.style.scrollBehavior = previousScrollBehavior;
  }

  function scheduleBoardDetailScrollReset() {
    if (!browser) return;

    if (boardDetailScrollResetFrame !== undefined) {
      cancelAnimationFrame(boardDetailScrollResetFrame);
    }
    clearTimeout(boardDetailScrollResetTimer);

    boardDetailScrollResetFrame = requestAnimationFrame(() => {
      boardDetailScrollResetFrame = undefined;
      scrollBoardDetailViewportToTop();
    });
    boardDetailScrollResetTimer = window.setTimeout(() => {
      boardDetailScrollResetTimer = undefined;
      resetBoardDetailViewport();
    }, 500);
  }

  function resetHorizontalScrollPositions() {
    if (!browser) return;
    const scrollContainers = [
      document.documentElement,
      document.body,
      document.querySelector('.app-shell'),
      document.querySelector('.page-transition')
    ];
    for (const element of scrollContainers) {
      if (!(element instanceof HTMLElement)) continue;
      if (element.scrollLeft !== 0) element.scrollLeft = 0;
    }
  }

  function resetBoardDetailViewport() {
    if (!browser) return;
    resetViewportScrollToTop();
    resetBoardDetailWidth();
  }

  function resetBoardDetailWidth() {
    if (!browser) return;
    resetHorizontalScrollPositions();
    if (window.innerWidth <= 768) window.dispatchEvent(new Event('resize'));
  }

  function scrollBoardDetailViewportToTop() {
    if (!browser) return;
    resetBoardDetailWidth();
    window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
  }

  function scheduleMobileLayoutWidthNormalization() {
    if (!browser || window.innerWidth > 768 || mobileLayoutNormalizationFrame !== undefined) return;

    mobileLayoutNormalizationFrame = requestAnimationFrame(() => {
      mobileLayoutNormalizationFrame = undefined;
      resetHorizontalScrollPositions();
      window.scrollTo({ left: 0, top: window.scrollY, behavior: 'auto' });
      window.dispatchEvent(new Event('resize'));
    });
  }

  function normalizeMobileLayoutWidth() {
    scheduleMobileLayoutWidthNormalization();
    clearTimeout(mobileLayoutNormalizationTimer);
    mobileLayoutNormalizationTimer = window.setTimeout(() => {
      mobileLayoutNormalizationTimer = undefined;
      resetHorizontalScrollPositions();
      window.scrollTo({ left: 0, top: window.scrollY, behavior: 'auto' });
      window.dispatchEvent(new Event('resize'));
    }, 180);
  }

  async function syncTimeZoneCookie() {
    const { isValidTimeZone, serializeTimeZoneCookie } =
      await import('#lib/util/formatRelativeTime.js');
    let detectedTimeZone = '';
    try {
      detectedTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    } catch {
      return;
    }
    if (!isValidTimeZone(detectedTimeZone)) return;
    if (data.hasTimeZoneCookie && data.timeZone === detectedTimeZone) return;

    document.cookie = serializeTimeZoneCookie(detectedTimeZone, location.protocol === 'https:');

    if (data.timeZone !== detectedTimeZone) await refreshAll();
  }

  /** @param {unknown} err */
  function ignoreNonCriticalInitialWorkError(err) {
    console.warn('[layout] non-critical initial work skipped:', err);
  }

  async function showGameNotice() {
    if (!data.session?.user?.email || !isGameNoticeOpen()) return;
    const { promptGameNotice } = await import('#lib/util/gameNotice.js');
    await promptGameNotice({
      onDeclined: async () => {
        // 게임 중이었으면 바로 나가고, 아니면 메뉴만 다시 그린다.
        if (/^\/games?(\/|$)/.test(location.pathname)) location.assign('/');
        else await refreshAll();
      }
    });
  }

  /** `load` 이후 idle에만 실행: 초기 HTML·hydration 경로와 경쟁시키지 않는다. */
  function scheduleNonCriticalInitialWork() {
    const run = () => {
      cancelNonCriticalInitialWork = undefined;
      // 비필수 작업: 페이지 이동·새로고침으로 모듈 fetch가 끊기면 Safari가
      // "Importing a module script failed"로 reject한다. 다음 로드 때 다시 하므로 조용히 넘긴다.
      import('#lib/util/kakaoExternalBrowser.js')
        .then(({ promptKakaoExternalBrowser }) => promptKakaoExternalBrowser())
        .catch(ignoreNonCriticalInitialWorkError)
        // 팝업이 서로 덮어쓰지 않게 카카오 안내가 끝난 뒤에 띄운다.
        .then(showGameNotice)
        .catch(ignoreNonCriticalInitialWorkError);
      syncTimeZoneCookie().catch(ignoreNonCriticalInitialWorkError);
    };

    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      cancelNonCriticalInitialWork = () => window.cancelIdleCallback(id);
      return;
    }

    const id = window.setTimeout(run, 0);
    cancelNonCriticalInitialWork = () => window.clearTimeout(id);
  }

  async function refreshUnreadAlarmCount() {
    if (!browser || !data.session?.user?.email) {
      alarmCount.set(0);
      return;
    }

    try {
      const response = await fetch('/api/alarm/unread-count', {
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) return;
      const body = await response.json();
      alarmCount.set(body.count ?? 0);
    } catch (error) {
      if (isInterruptedFetchError(error)) return;

      reportClientError(error, {
        type: 'alarm-unread-count-refresh-error',
        pathname: window.location.pathname,
        href: window.location.href,
        routeId: page.route.id ?? undefined,
        phase: 'after-navigate'
      });
    }
  }

  afterNavigate(({ to, shallow, type }) => {
    if (shallow && type === 'goto') return;

    recordClientNavigationComplete({
      path: to?.url?.pathname,
      routeId: to?.route?.id ?? undefined
    });

    if (
      navigationFromPath &&
      to &&
      (isBoardDetailNavigation(navigationFromPath, to.url.pathname) ||
        isBoardDetailToListNavigation(navigationFromPath, to.url.pathname))
    ) {
      disableScrollHandling();
      scheduleBoardDetailScrollReset();
    }

    if (navigationStartedAt > 0) {
      reportSlowLoad({
        type: 'navigation',
        durationMs: performance.now() - navigationStartedAt,
        pathname: to?.url?.pathname,
        from: navigationFromPath,
        to: navigationToPath ?? to?.url?.pathname
      });
      navigationStartedAt = 0;
    }

    // 레거시 URL 주소창만 `/` 로 교체 — 네트워크·load 재실행 없음
    if (to && isFreeBoardLegacyPath(to.url.pathname)) {
      history.replaceState(history.state, '', `/${to.url.search}`);
    }

    boardListToDetailBlur = false;

    normalizeMobileLayoutWidth();
    void refreshUnreadAlarmCount();
  });

  onMount(() => {
    if (!browser) return;

    /** @param {ErrorEvent} event */
    const handleWindowError = (event) => {
      const navigation = getClientNavigationContext();
      reportClientError(event.error ?? event.message, {
        type: 'window-error',
        message: event.message || 'Unhandled window error',
        pathname: window.location.pathname,
        href: window.location.href,
        search: window.location.search,
        routeId: page.route.id ?? undefined,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        phase: 'window-error',
        component: 'window',
        operation: navigation.operation ?? 'window-error',
        currentPath: navigation.currentPath,
        previousPath: navigation.previousPath,
        details: navigation
      });

      if (isStaleBuildError(event.error ?? event.message)) {
        reloadForFreshBuild();
      }
    };

    /** @param {PromiseRejectionEvent} event */
    const handleUnhandledRejection = (event) => {
      if (isExternalSerialPortError(event.reason)) return;
      if (isInterruptedFetchError(event.reason)) return;

      const navigation = getClientNavigationContext();

      reportClientError(event.reason, {
        type: 'unhandled-rejection',
        message: 'Unhandled promise rejection',
        pathname: window.location.pathname,
        routeId: page.route.id ?? undefined,
        phase: 'unhandledrejection',
        component: 'window',
        operation: navigation.operation ?? 'unhandled-promise-rejection',
        currentPath: navigation.currentPath,
        previousPath: navigation.previousPath,
        details: {
          ...navigation,
          rejectionReasonType: event.reason == null ? String(event.reason) : typeof event.reason
        }
      });

      if (isStaleBuildError(event.reason)) {
        reloadForFreshBuild();
      }
    };

    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    window.addEventListener('dgst:normalize-mobile-layout-width', normalizeMobileLayoutWidth);

    if (isFreeBoardLegacyPath(window.location.pathname)) {
      history.replaceState(history.state, '', `/${window.location.search}`);
    }

    /** @type {(() => void) | undefined} */
    let cancelInitialLoadReport;
    const completeInitialLoad = () => {
      cancelInitialLoadReport = reportSlowInitialLoad(window.location.pathname);
      scheduleNonCriticalInitialWork();
    };

    if (document.readyState === 'complete') {
      completeInitialLoad();
    } else {
      window.addEventListener('load', completeInitialLoad, { once: true });
    }

    return () => {
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
      window.removeEventListener('dgst:normalize-mobile-layout-width', normalizeMobileLayoutWidth);
      window.removeEventListener('load', completeInitialLoad);
      cancelInitialLoadReport?.();
      cancelNonCriticalInitialWork?.();
      if (mobileLayoutNormalizationFrame !== undefined) {
        cancelAnimationFrame(mobileLayoutNormalizationFrame);
      }
      if (boardDetailScrollResetFrame !== undefined) {
        cancelAnimationFrame(boardDetailScrollResetFrame);
      }
      clearTimeout(mobileLayoutNormalizationTimer);
      clearTimeout(boardDetailScrollResetTimer);
    };
  });
</script>

<svelte:window onpageshow={resetSignInOnPageShow} />

<svelte:head>
  <title>{page.data.ogTitle || 'dgst.me'}</title>
  <meta
    name="description"
    content={page.data.ogDescription || '으르신들의 안식처 데게 실버타운입니다.'}
  />

  <meta property="og:type" content={page.data.ogType || 'website'} />

  <meta property="og:url" content={page.data.ogUrl || `https://www.dgst.me${page.url.pathname}`} />

  <meta property="og:title" content={page.data.ogTitle || 'dgst.me'} />

  <meta
    property="og:description"
    content={page.data.ogDescription || '으르신들의 안식처 데게 실버타운입니다.'}
  />
  <meta
    property="og:image"
    content={page.data.ogImage || 'https://www.dgst.me/logo/twitter_header_photo_2.png'}
  />
  <meta property="og:site_name" content="dgst.me" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:url" content={page.data.ogUrl || `https://www.dgst.me${page.url.pathname}`} />

  <meta name="twitter:title" content={page.data.ogTitle || 'dgst.me'} />

  <meta
    name="twitter:description"
    content={page.data.ogDescription || '으르신들의 안식처 데게 실버타운입니다.'}
  />
  <meta
    name="twitter:image"
    content={page.data.ogImage || 'https://www.dgst.me/logo/twitter_header_photo_2.png'}
  />
</svelte:head>

<ThemeSync />
<div class="app-shell" class:blue-dgst-host={data.isBlueDgstHost}>
  <Header
    session={data.session}
    pathname={data.pathname}
    unreadAlarmCount={data.unreadAlarmCount}
    gamesHidden={data.gamesHidden}
  />
  <Memo />
  <!-- 축하 배너는 필요할 때 다시 연결할 수 있도록 컴포넌트를 보존합니다. -->

  {#key `${layoutPageKey(data.pathname)}-${$boardListReloadKey}`}
    <div
      class="page-transition"
      class:page-transition-navigating={boardListToDetailBlur}
      class:page-transition-reloading={$boardListReloading}
      in:blur={pageTransitionBlur}
      out:blur={pageTransitionBlur}
    >
      {@render children()}
    </div>
  {/key}

  <Footer />
</div>

<style>
  .app-shell {
    display: flex;
    width: 100%;
    max-width: 100%;
    min-height: 100vh;
    min-height: 100dvh;
    flex-direction: column;
    overflow-x: hidden;
  }

  .blue-dgst-host {
    --dgst-chrome-bg: #ffd6e7;
  }

  .page-transition {
    flex: 1 0 auto;
    width: 100%;
    max-width: 100%;
    overflow-x: hidden;
    isolation: isolate;
    transition:
      filter 0.16s ease,
      opacity 0.16s ease;
  }

  .page-transition-navigating {
    filter: blur(3px);
    opacity: 0.86;
    pointer-events: none;
  }

  .page-transition-reloading {
    opacity: 0.88;
    pointer-events: none;
  }
</style>
