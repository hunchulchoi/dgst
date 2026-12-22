<script>
  import { onDestroy, onMount } from 'svelte';
  import {
    $createLineBreakNode as createLineBreakNode,
    $createParagraphNode as createParagraphNode,
    $createTextNode as createTextNode,
    $getNodeByKey as getNodeByKey,
    $getRoot as getRoot,
    $getSelection as getSelection,
    $insertNodes as insertNodes,
    $isDecoratorNode as isDecoratorNode,
    $isElementNode as isElementNode,
    $isRangeSelection as isRangeSelection,
    BEFORE_INPUT_COMMAND,
    COMMAND_PRIORITY_HIGH,
    COMMAND_PRIORITY_LOW,
    DecoratorNode,
    FORMAT_ELEMENT_COMMAND,
    FORMAT_TEXT_COMMAND,
    PASTE_COMMAND,
    createEditor
  } from 'lexical';
  import {
    $generateHtmlFromNodes as generateHtmlFromNodes,
    $generateNodesFromDOM as generateNodesFromDOM
  } from '@lexical/html';
  import {
    $createHeadingNode as createHeadingNode,
    $createQuoteNode as createQuoteNode,
    HeadingNode,
    QuoteNode,
    registerRichText
  } from '@lexical/rich-text';
  import {
    INSERT_ORDERED_LIST_COMMAND,
    INSERT_UNORDERED_LIST_COMMAND,
    ListItemNode,
    ListNode,
    registerList
  } from '@lexical/list';
  import { createEmptyHistoryState, registerHistory } from '@lexical/history';
  import {
    $createLinkNode as createLinkNode,
    $toggleLink as toggleLink,
    LinkNode
  } from '@lexical/link';
  import {
    $patchStyleText as patchStyleText,
    $setBlocksType as setBlocksType
  } from '@lexical/selection';
  import { mergeRegister } from '@lexical/utils';
  import { swalFire } from '#lib/util/swal.js';
  import { encodeMultipartFormData } from '#lib/util/multipartFormData.js';
  import { extractPastedUrl, readClipboardImageFiles, readPasteData } from '#lib/util/pasteData.js';
  import { citationsToMarkdownLinks, splitCitationText } from '#lib/util/citationPaste.js';
  import { reportClientError } from '#lib/util/reportClientPageError.js';
  import { createLexicalEditorFailureDetails } from '#lib/util/lexicalErrorDetails.js';
  import {
    readBrowserImageDimensions,
    resolveClientImageCompressionPlan
  } from '#lib/util/clientImageCompression.js';
  import {
    BOARD_UPLOAD_CHUNK_BYTES,
    BOARD_UPLOAD_CHUNK_THRESHOLD_BYTES,
    BOARD_UPLOAD_MAX_BYTES,
    BOARD_UPLOAD_MAX_MB,
    BOARD_UPLOAD_SOURCE_MAX_BYTES,
    BOARD_UPLOAD_SOURCE_MAX_MB
  } from '#lib/util/uploadLimits.js';
  import { retryOnNetworkError } from '#lib/util/uploadRetry.js';

  let {
    uploadPlus,
    uploadMinus,
    editorData = $bindable(),
    onTitleUpdate,
    onLoadingChange,
    onUploadStatusChange = undefined,
    insertUrlFromTitle = $bindable(/** @type {string | null} */ (null)),
    disableVideoCompression = false
  } = $props();

  /** @type {HTMLDivElement | null} */
  let editorElement = null;
  /** @type {HTMLInputElement | null} */
  let fileInput = null;
  /** @type {import('lexical').LexicalEditor | null} */
  let editor = null;
  /** @type {string} */
  let lastSyncedEditorData = '';
  /** @type {any} */
  let ffmpeg = null;
  /** @type {typeof import('@ffmpeg/util').fetchFile | null} */
  let fetchFile = null;
  /** @type {Promise<void> | null} */
  let ffmpegLoadPromise = null;
  /** @type {Record<string, unknown>} */
  let lastFfmpegLoadDetails = {};
  /** @type {Record<string, unknown> | null} */
  let lastServerVideoCompressionContext = null;
  /** @type {any} */
  let heic2any = null;
  /** @type {(() => void) | null} */
  let unregister = null;
  let loading = $state(false);
  let uploadStatusText = $state('처리 중...');
  let selectedUploadAccept = $state('image/*');
  let removeVideoAudio = $state(false);
  let extractVideoAudio = $state(false);
  let isRecording = $state(false);
  /** @type {MediaRecorder | null} */
  let mediaRecorder = null;
  /** @type {Blob[]} */
  let recordedAudioChunks = [];
  /** @type {MediaStream | null} */
  let recordingStream = null;
  let isComposing = false;
  let editorFailureAlertShown = false;
  const FFMPEG_CORE_BASE_URL = 'https://unpkg.com/@ffmpeg/core@0.12.9/dist/esm';
  const CLIENT_VIDEO_MAX_EDGE = 720;
  const CLIENT_VIDEO_BITRATE = 800_000;
  const CLIENT_AUDIO_BITRATE = 64_000;
  const CLIENT_AUDIO_SAMPLE_RATE = 44100;
  const CLIENT_VIDEO_FRAME_RATE = 24;
  const DEFAULT_SERVER_VIDEO_COMPRESSION_REASON = 'ios-safari-webcodecs-preflight';

  /** @param {unknown} value */
  function getErrorMessage(value) {
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && 'message' in value) {
      return String(/** @type {{ message?: unknown }} */ (value).message ?? '');
    }
    return String(value ?? '');
  }

  /** @param {unknown} value */
  function isLexicalFailure(value) {
    const message = getErrorMessage(value);
    return /lexical/i.test(message);
  }

  /** @param {string} text */
  function setUploadStatus(text) {
    uploadStatusText = text;
    onUploadStatusChange?.(text);
  }

  /** @param {File | Blob} file */
  function isPdfFile(file) {
    return (
      file.type === 'application/pdf' ||
      (file instanceof File && file.name.toLowerCase().endsWith('.pdf'))
    );
  }

  /** @param {File | Blob} file */
  function getUploadKind(file) {
    if (isPdfFile(file)) return 'PDF';
    if (file.type.startsWith('audio/')) return '음성';
    if (file.type.startsWith('video/')) return '동영상';
    if (file.type.startsWith('image/')) return '이미지';
    return '파일';
  }

  /** @param {number} milliseconds */
  function formatDuration(milliseconds) {
    const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes <= 0) return `${seconds}초`;
    return `${minutes}분 ${seconds}초`;
  }

  /**
   * @param {number} progress
   * @param {number} startedAt
   */
  function getVideoCompressionStatus(progress, startedAt) {
    const normalizedProgress = Math.min(0.99, Math.max(0, progress));
    const percent = Math.round(normalizedProgress * 100);
    const elapsed = Date.now() - startedAt;
    const elapsedText = formatDuration(elapsed);

    if (normalizedProgress <= 0.01) {
      return `동영상 압축 중... ${percent}% · 경과 ${elapsedText}`;
    }

    const remaining = elapsed * ((1 - normalizedProgress) / normalizedProgress);
    return `동영상 압축 중... ${percent}% · 경과 ${elapsedText} · 남은 시간 약 ${formatDuration(remaining)}`;
  }

  /**
   * @param {number} sourceWidth
   * @param {number} sourceHeight
   */
  function getConstrainedVideoSize(sourceWidth, sourceHeight) {
    const width = Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : 640;
    const height = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : 360;
    const scale = Math.min(1, CLIENT_VIDEO_MAX_EDGE / Math.max(width, height));
    return {
      width: Math.max(2, Math.round((width * scale) / 2) * 2),
      height: Math.max(2, Math.round((height * scale) / 2) * 2)
    };
  }

  function getClientCapabilityDetails() {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const connection =
      nav && 'connection' in nav
        ? /** @type {{ effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean }} */ (
            nav.connection
          )
        : undefined;
    const deviceMemory =
      nav && 'deviceMemory' in nav
        ? /** @type {{ deviceMemory?: number }} */ (nav).deviceMemory
        : undefined;

    return {
      online: nav?.onLine,
      hardwareConcurrency: nav?.hardwareConcurrency,
      deviceMemory,
      connectionEffectiveType: connection?.effectiveType,
      connectionDownlink: connection?.downlink,
      connectionRtt: connection?.rtt,
      saveData: connection?.saveData,
      crossOriginIsolated: globalThis.crossOriginIsolated,
      webAssembly: typeof WebAssembly !== 'undefined',
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
      worker: typeof Worker !== 'undefined'
    };
  }

  function getClientDeviceDetails() {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    return {
      userAgent: nav?.userAgent,
      platform: nav?.platform,
      vendor: nav?.vendor,
      language: nav?.language,
      languages: nav?.languages ? Array.from(nav.languages) : undefined,
      maxTouchPoints:
        nav && 'maxTouchPoints' in nav
          ? Number(/** @type {{ maxTouchPoints?: unknown }} */ (nav).maxTouchPoints)
          : undefined,
      viewport:
        typeof window !== 'undefined'
          ? {
              width: window.innerWidth,
              height: window.innerHeight,
              devicePixelRatio: window.devicePixelRatio,
              visualViewportWidth: window.visualViewport?.width,
              visualViewportHeight: window.visualViewport?.height,
              visualViewportScale: window.visualViewport?.scale
            }
          : undefined
    };
  }

  async function getWebCodecsCapabilityDetails() {
    const videoEncoder = typeof VideoEncoder !== 'undefined';
    const videoDecoder = typeof VideoDecoder !== 'undefined';
    const audioEncoder = typeof AudioEncoder !== 'undefined';
    const videoConfig = {
      codec: 'avc1.42E01E',
      width: 640,
      height: 360,
      bitrate: 1_000_000,
      framerate: 30
    };
    const avcMimeType = 'video/mp4; codecs="avc1.42E01E"';
    /** @type {boolean | undefined} */
    let avcEncoderSupported;
    /** @type {string | undefined} */
    let avcEncoderError;

    if (videoEncoder && typeof VideoEncoder.isConfigSupported === 'function') {
      try {
        const support = await VideoEncoder.isConfigSupported(videoConfig);
        avcEncoderSupported = support.supported;
      } catch (error) {
        avcEncoderError = getErrorMessage(error);
      }
    }

    return {
      videoEncoder,
      videoDecoder,
      audioEncoder,
      avcMimeType,
      avcEncoderSupported,
      avcEncoderError
    };
  }

  function isIOSLikeClient() {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const ua = nav?.userAgent || '';
    const platform = nav?.platform || '';
    const maxTouchPoints =
      nav && 'maxTouchPoints' in nav
        ? Number(/** @type {{ maxTouchPoints?: unknown }} */ (nav).maxTouchPoints)
        : 0;
    return (
      /iPad|iPhone|iPod/i.test(`${ua} ${platform}`) ||
      (platform === 'MacIntel' && maxTouchPoints > 1)
    );
  }

  function isSafariLikeClient() {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    return /safari/i.test(ua) && !/(chrome|chromium|crios|fxios|edg|edgios|android)/i.test(ua);
  }

  /** @param {File} file */
  function shouldUseServerVideoCompression(file) {
    return file.type.startsWith('video/') && (isIOSLikeClient() || isSafariLikeClient());
  }

  /**
   * @param {File} file
   * @param {string} reason
   * @param {Record<string, unknown>} [extra]
   */
  async function createServerVideoCompressionContext(
    file,
    reason = DEFAULT_SERVER_VIDEO_COMPRESSION_REASON,
    extra = {}
  ) {
    return {
      reason: reason || 'ios-safari-webcodecs-preflight',
      fileName: file.name,
      fileType: file.type,
      fileSize: file.size,
      fileSizeMB: Number((file.size / (1024 * 1024)).toFixed(2)),
      client: getClientCapabilityDetails(),
      device: getClientDeviceDetails(),
      webCodecs: await getWebCodecsCapabilityDetails(),
      ...extra
    };
  }

  /**
   * @param {File} file
   * @param {Record<string, unknown>} [serverCompressVideoContext]
   */
  async function reportServerVideoCompressionSelected(file, serverCompressVideoContext) {
    const defaultServerCompressVideoDetails = {
      reason: 'ios-safari-webcodecs-preflight'
    };
    const details = serverCompressVideoContext ?? {
      ...defaultServerCompressVideoDetails,
      ...(await createServerVideoCompressionContext(file, DEFAULT_SERVER_VIDEO_COMPRESSION_REASON))
    };
    reportClientError(new Error('Server video compression selected'), {
      level: 'warn',
      type: 'lexical-video-server-compression-selected',
      message: 'Lexical video will be compressed on the server',
      pathname: typeof location !== 'undefined' ? location.pathname : undefined,
      href: typeof location !== 'undefined' ? location.href : undefined,
      search: typeof location !== 'undefined' ? location.search : undefined,
      importTarget: '#lib/components/LexicalEditor.svelte',
      phase: 'video-compression-preflight',
      details
    });
  }

  /**
   * @param {typeof import('@ffmpeg/util').toBlobURL} toBlobURL
   * @param {string} url
   * @param {string} mimeType
   * @param {Record<string, unknown>} loadDetails
   */
  async function loadFfmpegCoreBlobUrl(toBlobURL, url, mimeType, loadDetails) {
    const startedAt = performance.now();
    /** @type {{ total?: number; received?: number; done?: boolean }} */
    const latest = {};
    const blobUrl = await toBlobURL(url, mimeType, true, (progress) => {
      latest.total = progress.total;
      latest.received = progress.received;
      latest.done = progress.done;
    });

    const key = url.endsWith('.wasm') ? 'wasm' : url.endsWith('.worker.js') ? 'coreWorker' : 'core';
    loadDetails[`${key}Url`] = url;
    loadDetails[`${key}DownloadMs`] = Math.round(performance.now() - startedAt);
    loadDetails[`${key}Bytes`] = latest.received;
    loadDetails[`${key}TotalBytes`] = latest.total;
    loadDetails[`${key}DownloadDone`] = latest.done;
    return blobUrl;
  }

  /** @param {number} bytes */
  function formatMegabytes(bytes) {
    const mb = bytes / (1024 * 1024);
    return `${mb >= 10 ? Math.ceil(mb) : mb.toFixed(1)}MB`;
  }

  /** @param {number} bytes */
  function formatFileSize(bytes) {
    if (bytes < 1024 * 1024) {
      return `${Math.max(1, Math.ceil(bytes / 1024))}KB`;
    }
    return formatMegabytes(bytes);
  }

  /** @param {File | Blob} file */
  function createUploadTooLargeError(file) {
    return Object.assign(
      new Error(
        `Upload file is too large after preparation: ${file.size} bytes / ${formatMegabytes(file.size)}`
      ),
      {
        name: 'UploadTooLargeError',
        fileSize: file.size
      }
    );
  }

  /** @param {File[]} files */
  function findOriginalFileOverSourceLimit(files) {
    return files.find((file) => file.size > BOARD_UPLOAD_SOURCE_MAX_BYTES);
  }

  /** @param {File} file */
  async function showOriginalFileTooLargeAlert(file) {
    await swalFire({
      icon: 'error',
      title: '파일이 너무 큽니다',
      text: `${file.name}은(는) ${formatMegabytes(file.size)}입니다. 압축 전 원본은 ${BOARD_UPLOAD_SOURCE_MAX_MB}MB 이하만 처리할 수 있어요. 압축 뒤 파일은 ${BOARD_UPLOAD_MAX_MB}MB 이하여야 합니다.`,
      confirmButtonText: '확인'
    });
  }

  /**
   * @param {File | Blob} file
   * @param {string} responseText
   */
  function createServerUploadLimitError(file, responseText) {
    return Object.assign(
      new Error(
        `Server upload body limit exceeded: ${file.size} bytes / ${formatMegabytes(file.size)}`
      ),
      {
        name: 'ServerUploadLimitError',
        fileSize: file.size,
        responseText,
        serverLimitExceeded: true
      }
    );
  }

  /** @param {unknown} error */
  function isUploadTooLargeError(error) {
    return (
      error instanceof Error &&
      (error.name === 'UploadTooLargeError' || error.name === 'ServerUploadLimitError')
    );
  }

  /** @param {unknown} error */
  function getUploadTooLargeText(error) {
    const fileSize =
      error && typeof error === 'object' && 'fileSize' in error
        ? Number(/** @type {{ fileSize?: unknown }} */ (error).fileSize)
        : 0;
    const sizeText = Number.isFinite(fileSize) && fileSize > 0 ? formatMegabytes(fileSize) : '';
    if (error instanceof Error && error.name === 'ServerUploadLimitError') {
      return `파일은 ${sizeText || '선택한 크기'}인데 서버 업로드 제한에 걸렸습니다. 잠시 후 다시 시도해 주세요.`;
    }
    return `압축 후에도 파일이 ${sizeText ? `${sizeText}로 ` : ''}너무 큽니다. ${BOARD_UPLOAD_MAX_MB}MB 이하 파일만 업로드할 수 있어요.`;
  }

  /** @extends {DecoratorNode<null>} */
  class HtmlBlockNode extends DecoratorNode {
    /** @param {string} html @param {string=} key */
    constructor(html, key) {
      super(key);
      this.__html = html;
    }

    static getType() {
      return 'html-block';
    }

    /** @param {HtmlBlockNode} node */
    static clone(node) {
      return new HtmlBlockNode(node.__html, node.__key);
    }

    static importDOM() {
      return {
        div: () => ({
          conversion: (/** @type {HTMLElement} */ element) => {
            if (element.getAttribute('data-lexical-html-block') !== 'true') return null;
            return { node: new HtmlBlockNode(element.innerHTML) };
          },
          priority: /** @type {2} */ (2)
        })
      };
    }

    /** @param {import('lexical').SerializedLexicalNode & { html?: string }} serializedNode */
    static importJSON(serializedNode) {
      return new HtmlBlockNode(serializedNode.html || '');
    }

    // DecoratorNode defaults to inline, which wrapped this block in a <p> on export
    // (<p><div>…</div></p>). The browser re-parses that into empty <p> siblings, and
    // each save/load cycle added two more blank lines around media.
    isInline() {
      return false;
    }

    exportJSON() {
      return {
        type: 'html-block',
        version: 1,
        html: this.__html
      };
    }

    createDOM() {
      const dom = document.createElement('div');
      dom.setAttribute('data-lexical-html-block', 'true');
      dom.setAttribute('contenteditable', 'false');
      dom.style.maxWidth = '100%';
      dom.innerHTML = this.__html;

      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'lexical-html-block__delete';
      deleteButton.setAttribute('aria-label', '미디어 삭제');
      deleteButton.textContent = '×';
      deleteButton.addEventListener('pointerdown', (event) => event.preventDefault());
      deleteButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const nodeKey = this.getKey();
        editor?.update(() => {
          const node = getNodeByKey(nodeKey);
          if (node instanceof HtmlBlockNode) node.remove();
        });
      });
      dom.append(deleteButton);
      return dom;
    }

    /** @param {HtmlBlockNode} previousNode @param {HTMLElement} dom */
    updateDOM(previousNode, dom) {
      if (previousNode.__html !== this.__html) {
        dom.innerHTML = this.__html;
      }
      return false;
    }

    exportDOM() {
      const element = document.createElement('div');
      element.setAttribute('data-lexical-html-block', 'true');
      element.innerHTML = this.__html;
      return { element };
    }

    decorate() {
      return null;
    }
  }

  /** @param {string} value */
  function escapeHtml(value) {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  /** @param {string} url */
  function safeHostname(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }

  /** @param {string} str */
  function decodeHtmlEntities(str) {
    try {
      const txt = document.createElement('textarea');
      txt.innerHTML = String(str ?? '');
      return txt.value;
    } catch {
      return String(str ?? '');
    }
  }

  /** @param {string} url */
  function isMediaUrl(url) {
    return (
      url.includes('youtube.com') ||
      url.includes('youtu.be') ||
      url.includes('instagram.com') ||
      url.includes('tv.naver.com') ||
      /\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(url)
    );
  }

  /** @param {string} url */
  function getYouTubeEmbed(url) {
    let videoId = null;
    let width = '560';
    let height = '315';
    let isShorts = false;

    if (url.includes('youtube.com/shorts/') || url.includes('/shorts/')) {
      videoId = url.match(/\/shorts\/([\w-]+)/)?.[1] || null;
      width = '320';
      height = '560';
      isShorts = true;
    } else if (url.includes('youtube.com/embed/')) {
      videoId = url.match(/youtube\.com\/embed\/([\w-]+)/)?.[1] || null;
    } else if (url.includes('youtube.com/watch')) {
      videoId = url.match(/[?&]v=([^&]+)/)?.[1] || null;
    } else if (url.includes('youtu.be/')) {
      videoId = url.match(/youtu\.be\/([\w-]+)/)?.[1] || null;
    }

    return videoId
      ? { src: `https://www.youtube.com/embed/${videoId}`, width, height, isShorts }
      : null;
  }

  /** @param {import('lexical').LexicalNode} node */
  function canAppendToRoot(node) {
    if (isElementNode(node)) return !node.isInline();
    if (isDecoratorNode(node)) return !node.isInline();
    return false;
  }

  /** @param {import('lexical').LexicalNode[]} nodes */
  function normalizeGeneratedNodesForRoot(nodes) {
    /** @type {import('lexical').LexicalNode[]} */
    const normalized = [];
    /** @type {ReturnType<typeof createParagraphNode> | null} */
    let paragraph = null;

    function flushParagraph() {
      if (paragraph && paragraph.getChildrenSize() > 0) {
        normalized.push(paragraph);
      }
      paragraph = null;
    }

    for (const node of nodes) {
      if (canAppendToRoot(node)) {
        flushParagraph();
        normalized.push(node);
        continue;
      }

      if (!paragraph) paragraph = createParagraphNode();
      paragraph.append(node);
    }

    flushParagraph();
    return normalized;
  }

  function syncEditorData() {
    const currentEditor = editor;
    if (!currentEditor) return;
    currentEditor.read(() => {
      lastSyncedEditorData = generateHtmlFromNodes(currentEditor);
      editorData = lastSyncedEditorData;
    });
  }

  export function getEditorHtml() {
    syncEditorData();
    return lastSyncedEditorData;
  }

  function collectLexicalEditorStateDetails() {
    const currentEditor = editor;
    if (!currentEditor) return { editorPresent: false };

    /** @type {Record<string, unknown>} */
    const details = {
      editorPresent: true,
      editorNamespace: currentEditor._config?.namespace,
      editorEditable: currentEditor.isEditable()
    };

    try {
      currentEditor.getEditorState().read(() => {
        const root = getRoot();
        const selection = getSelection();
        details.lexicalRootChildren = root.getChildrenSize();
        details.lexicalRootTextLength = root.getTextContent().length;
        details.lexicalRootTextPreview = root.getTextContent().slice(0, 500);
        details.lexicalSelectionType = selection?.constructor?.name ?? 'none';
        details.lexicalSelectionTextLength = isRangeSelection(selection)
          ? selection.getTextContent().length
          : undefined;
      });
    } catch (snapshotError) {
      details.lexicalSnapshotError =
        snapshotError instanceof Error ? snapshotError.message : String(snapshotError);
    }

    return details;
  }

  /**
   * @param {unknown} error
   * @param {string} phase
   * @param {Record<string, unknown>} [eventDetails]
   */
  async function notifyEditorFailure(error, phase, eventDetails = {}) {
    const details = createLexicalEditorFailureDetails({
      error,
      phase,
      editorData,
      lastSyncedEditorData,
      isComposing,
      rootElement: editorElement,
      editorStateDetails: collectLexicalEditorStateDetails(),
      eventDetails
    });

    reportClientError(error, {
      type: phase === 'lexical-editor-init' ? 'lexical-editor-init-error' : 'lexical-editor-error',
      message: 'Lexical 에디터 초기화 실패',
      pathname: typeof location !== 'undefined' ? location.pathname : undefined,
      href: typeof location !== 'undefined' ? location.href : undefined,
      search: typeof location !== 'undefined' ? location.search : undefined,
      importTarget: '#lib/components/LexicalEditor.svelte',
      phase,
      details
    });

    if (editorFailureAlertShown) return;
    editorFailureAlertShown = true;
    await swalFire({
      icon: 'error',
      title: '에디터 초기화 실패',
      text: '에디터를 불러오지 못했습니다. 페이지를 새로고침해 주세요.',
      confirmButtonText: '확인'
    });
  }

  /** @param {ErrorEvent} event */
  function handleWindowError(event) {
    const error = event.error ?? event.message;
    if (!isLexicalFailure(error)) return;
    void notifyEditorFailure(error, 'lexical-editor-window-error', {
      eventMessage: event.message,
      eventFilename: event.filename,
      eventLineno: event.lineno,
      eventColno: event.colno
    });
  }

  /** @param {PromiseRejectionEvent} event */
  function handleUnhandledRejection(event) {
    const error = event.reason;
    if (!isLexicalFailure(error)) return;
    void notifyEditorFailure(error, 'lexical-editor-unhandled-rejection', {
      rejectionReasonType: typeof event.reason,
      rejectionReasonString: String(event.reason ?? '')
    });
  }

  /** @param {HTMLElement} root */
  function preserveMediaHtmlBlocks(root) {
    const candidates = Array.from(
      root.querySelectorAll('.og-card-blot, img, video, audio, iframe, blockquote.instagram-media')
    );
    const preserved = new Set();

    for (const candidate of candidates) {
      if (!(candidate instanceof HTMLElement)) continue;
      if (!candidate.isConnected) continue;
      if (candidate.closest('[data-lexical-html-block="true"]')) continue;

      const block = candidate.closest('.og-card-blot') || candidate;
      if (!(block instanceof HTMLElement)) continue;
      if (!block.parentNode) continue;
      if (preserved.has(block)) continue;

      const wrapper = document.createElement('div');
      wrapper.setAttribute('data-lexical-html-block', 'true');
      wrapper.innerHTML = block.outerHTML;
      block.replaceWith(wrapper);
      preserved.add(block);
    }
  }

  /** @param {string} value */
  function setEditorHtml(value) {
    const currentEditor = editor;
    if (!currentEditor) return;
    if ((value || '') === lastSyncedEditorData) return;

    currentEditor.update(() => {
      const root = getRoot();
      root.clear();
      if (value) {
        const parser = new DOMParser();
        const dom = parser.parseFromString(value, 'text/html');
        preserveMediaHtmlBlocks(dom.body);
        const nodes = generateNodesFromDOM(currentEditor, dom);
        root.append(...normalizeGeneratedNodesForRoot(nodes));
      }
      if (root.getChildrenSize() === 0) {
        root.append(createParagraphNode());
      }
      lastSyncedEditorData = value || '';
    });
  }

  /** @param {string} html */
  function createHtmlBlockNode(html) {
    return new HtmlBlockNode(html);
  }

  /** @param {string} html */
  function insertHtmlBlock(html) {
    if (!editor) return;
    editor.update(() => {
      insertNodes([
        createHtmlBlockNode(html.replace(/>\s+</g, '><').trim()),
        createParagraphNode()
      ]);
    });
  }

  async function ensureFfmpegLoaded() {
    if (ffmpeg && fetchFile) return;

    if (!ffmpegLoadPromise) {
      const loadStartedAt = performance.now();
      /** @type {Record<string, unknown>} */
      const loadDetails = {
        phase: 'start',
        loadTimeoutMs: 60000,
        ...getClientCapabilityDetails()
      };
      lastFfmpegLoadDetails = loadDetails;

      ffmpegLoadPromise = (async () => {
        loadDetails.phase = 'importing-modules';
        const importStartedAt = performance.now();
        const [{ FFmpeg }, ffmpegUtil] = await Promise.all([
          import('@ffmpeg/ffmpeg'),
          import('@ffmpeg/util')
        ]);
        loadDetails.importMs = Math.round(performance.now() - importStartedAt);

        loadDetails.phase = 'downloading-core-assets';
        const coreURL = await loadFfmpegCoreBlobUrl(
          ffmpegUtil.toBlobURL,
          `${FFMPEG_CORE_BASE_URL}/ffmpeg-core.js`,
          'text/javascript',
          loadDetails
        );
        const wasmURL = await loadFfmpegCoreBlobUrl(
          ffmpegUtil.toBlobURL,
          `${FFMPEG_CORE_BASE_URL}/ffmpeg-core.wasm`,
          'application/wasm',
          loadDetails
        );

        loadDetails.phase = 'constructing-ffmpeg';
        fetchFile = ffmpegUtil.fetchFile;
        ffmpeg = new FFmpeg();

        loadDetails.phase = 'loading-core';
        const coreLoadStartedAt = performance.now();
        await ffmpeg.load({ coreURL, wasmURL });
        loadDetails.coreLoadMs = Math.round(performance.now() - coreLoadStartedAt);
        loadDetails.phase = 'loaded';
        loadDetails.totalLoadMs = Math.round(performance.now() - loadStartedAt);
      })().finally(() => {
        ffmpegLoadPromise = null;
      });
    }

    await ffmpegLoadPromise;
  }

  /**
   * @param {File} file
   * @param {{quality?: number}} options
   * @returns {Promise<File | Blob>}
   */
  async function convertToWebP(file, options = {}) {
    const fileSizeMB = file.size / (1024 * 1024);
    const lowerType = (file.type || '').toLowerCase();
    const lowerName = (file.name || '').toLowerCase();

    if (
      fileSizeMB <= 1 ||
      lowerType === 'image/gif' ||
      lowerType.includes('image/heic') ||
      lowerType.includes('image/heif') ||
      lowerName.endsWith('.heic') ||
      lowerName.endsWith('.heif')
    ) {
      return file;
    }

    const dims = await readBrowserImageDimensions(file);
    const plan = resolveClientImageCompressionPlan({
      width: dims?.width ?? 0,
      height: dims?.height ?? 0,
      fileSizeBytes: file.size,
      maxWidthOrHeight: 2560,
      minPreservedWidth: 1400
    });
    if (plan.action === 'bypass') {
      return file;
    }

    const imageCompression = (await import('browser-image-compression')).default;
    const compressionOptions = {
      // Mobile photos can exceed the request-body limit before the server-side Sharp fallback
      // gets a chance to run. Cap the client payload first; the server still applies its
      // canonical 1400px width limit to the uploaded WebP.
      maxSizeMB: 8,
      maxWidthOrHeight: plan.maxWidthOrHeight,
      useWebWorker: true,
      initialQuality: options.quality || 0.85
    };

    try {
      const webp = await imageCompression(file, { ...compressionOptions, fileType: 'image/webp' });
      // Older iOS Safari can return PNG bytes for a requested WebP encode. Do not relabel that
      // payload as WebP: it both hides the failure and can send a huge original-size image.
      if (webp.type === 'image/webp') return webp;
      console.warn('WebP encoding unsupported; retrying upload image as JPEG');
    } catch (error) {
      console.warn('WebP encoding failed; retrying upload image as JPEG', error);
    }

    // JPEG is broadly supported on iOS and is substantially smaller than PNG for camera photos.
    return imageCompression(file, { ...compressionOptions, fileType: 'image/jpeg' });
  }

  /** @param {File} file */
  async function convertHeicToJpeg(file) {
    const lowerType = (file.type || '').toLowerCase();
    const lowerName = (file.name || '').toLowerCase();
    const isHeic =
      lowerType.includes('image/heic') ||
      lowerType.includes('image/heif') ||
      lowerName.endsWith('.heic') ||
      lowerName.endsWith('.heif');

    if (!isHeic) return file;

    if (!heic2any) {
      heic2any = (await import('heic2any')).default;
    }

    const converted = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.8 });
    const jpgBlob = Array.isArray(converted) ? converted[0] : converted;
    const baseName = file.name.replace(/\.(heic|heif)$/i, '') || 'image';
    return new File([jpgBlob], `${baseName}.jpg`, { type: 'image/jpeg' });
  }

  /** @param {File} file */
  async function compressVideoWithWebCodecs(file) {
    const capability = await getWebCodecsCapabilityDetails();
    if (
      !capability.videoEncoder ||
      (!removeVideoAudio && !capability.audioEncoder) ||
      capability.avcEncoderSupported !== true
    ) {
      return file;
    }

    try {
      setUploadStatus('WebCodecs 압축 준비 중...');
      const { Input, Output, Conversion, ALL_FORMATS, BlobSource, BufferTarget, Mp4OutputFormat } =
        await import('mediabunny');

      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      try {
        const videoTrack = await input.getPrimaryVideoTrack();
        if (!videoTrack) return file;

        const audioTrack = removeVideoAudio ? null : await input.getPrimaryAudioTrack();
        const sourceWidth = await videoTrack.getDisplayWidth();
        const sourceHeight = await videoTrack.getDisplayHeight();
        const { width, height } = getConstrainedVideoSize(sourceWidth, sourceHeight);
        const target = new BufferTarget();
        const output = new Output({
          format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
          target
        });

        const conversion = await Conversion.init({
          input,
          output,
          tracks: 'primary',
          video: {
            width,
            height,
            fit: 'contain',
            frameRate: CLIENT_VIDEO_FRAME_RATE,
            codec: 'avc',
            bitrate: CLIENT_VIDEO_BITRATE,
            forceTranscode: true,
            keyFrameInterval: 3,
            hardwareAcceleration: 'prefer-hardware'
          },
          audio: removeVideoAudio
            ? { discard: true }
            : audioTrack
              ? {
                  codec: 'aac',
                  bitrate: CLIENT_AUDIO_BITRATE,
                  sampleRate: CLIENT_AUDIO_SAMPLE_RATE,
                  numberOfChannels: 2,
                  forceTranscode: true
                }
              : undefined,
          showWarnings: false
        });

        if (!conversion.isValid) {
          reportClientError(new Error('Mediabunny conversion is invalid'), {
            level: 'warn',
            type: 'lexical-video-webcodecs-skipped',
            message: 'Mediabunny WebCodecs conversion is invalid',
            pathname: typeof location !== 'undefined' ? location.pathname : undefined,
            href: typeof location !== 'undefined' ? location.href : undefined,
            search: typeof location !== 'undefined' ? location.search : undefined,
            importTarget: '#lib/components/LexicalEditor.svelte',
            phase: 'video-webcodecs-preflight',
            details: {
              reason: 'mediabunny-conversion-invalid',
              fileName: file.name,
              fileType: file.type,
              fileSize: file.size,
              fileSizeMB: Number((file.size / (1024 * 1024)).toFixed(2)),
              discardedTrackCount: conversion.discardedTracks.length,
              webCodecs: capability
            }
          });
          return file;
        }

        const compressionStartedAt = Date.now();
        conversion.onProgress = (progress) => {
          setUploadStatus(
            getVideoCompressionStatus(progress, compressionStartedAt).replace(
              '동영상 압축 중',
              'WebCodecs 압축 중'
            )
          );
        };

        await conversion.execute();
        const buffer = target.buffer;
        if (!buffer || buffer.byteLength <= 0) {
          lastServerVideoCompressionContext = await createServerVideoCompressionContext(
            file,
            'webcodecs-produced-empty-buffer'
          );
          return file;
        }

        const blob = new Blob([buffer], { type: 'video/mp4' });
        if (blob.size <= 0 || blob.size >= file.size) {
          lastServerVideoCompressionContext = await createServerVideoCompressionContext(
            file,
            'webcodecs-not-smaller-than-original',
            {
              webCodecsOutputBytes: blob.size
            }
          );
          return file;
        }

        const compressedFile = new File([blob], file.name.replace(/\.[^.]+$/, '.mp4'), {
          type: 'video/mp4'
        });
        reportClientError(new Error('WebCodecs video compressed'), {
          level: 'info',
          type: 'lexical-video-webcodecs-compressed',
          message: 'Lexical video compressed with WebCodecs',
          pathname: typeof location !== 'undefined' ? location.pathname : undefined,
          href: typeof location !== 'undefined' ? location.href : undefined,
          search: typeof location !== 'undefined' ? location.search : undefined,
          importTarget: '#lib/components/LexicalEditor.svelte',
          phase: 'video-webcodecs-compression',
          details: {
            originalBytes: file.size,
            compressedBytes: compressedFile.size,
            sourceWidth,
            sourceHeight,
            width,
            height,
            frameRate: CLIENT_VIDEO_FRAME_RATE,
            videoBitrate: CLIENT_VIDEO_BITRATE,
            audioBitrate: audioTrack ? CLIENT_AUDIO_BITRATE : undefined,
            hasAudioTrack: Boolean(audioTrack),
            removeVideoAudio,
            webCodecs: capability
          }
        });
        return compressedFile;
      } finally {
        input.dispose();
      }
    } catch (error) {
      console.warn('WebCodecs video compression failed; using server fallback:', error);
      reportClientError(error, {
        type: 'lexical-video-webcodecs-failed',
        message: 'WebCodecs video compression failed; using server fallback',
        pathname: typeof location !== 'undefined' ? location.pathname : undefined,
        href: typeof location !== 'undefined' ? location.href : undefined,
        search: typeof location !== 'undefined' ? location.search : undefined,
        importTarget: '#lib/components/LexicalEditor.svelte',
        phase: 'video-webcodecs-compression',
        details: {
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          fileSizeMB: Number((file.size / (1024 * 1024)).toFixed(2)),
          webCodecs: capability
        }
      });
      lastServerVideoCompressionContext = await createServerVideoCompressionContext(
        file,
        'webcodecs-compression-failed',
        {
          errorName: error instanceof Error ? error.name : undefined,
          errorMessage: getErrorMessage(error)
        }
      );
      return file;
    }
  }

  /** @param {File} file */
  async function compressVideo(file) {
    try {
      setUploadStatus('동영상 압축 준비 중...');
      await Promise.race([
        ensureFfmpegLoaded(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('FFmpeg load timeout')), 60000)
        )
      ]);

      if (!ffmpeg || !fetchFile) return file;

      setUploadStatus('동영상 압축 중... 0%');
      await ffmpeg.writeFile('input.mp4', await fetchFile(file));
      const compressionStartedAt = Date.now();
      const audioArgs = removeVideoAudio ? ['-an'] : ['-c:a', 'aac', '-b:a', '64k'];
      const progressHandler = (/** @type {{ progress?: number }} */ event) => {
        if (typeof event.progress !== 'number' || !Number.isFinite(event.progress)) return;
        setUploadStatus(getVideoCompressionStatus(event.progress, compressionStartedAt));
      };

      ffmpeg.on?.('progress', progressHandler);
      try {
        await ffmpeg.exec([
          '-i',
          'input.mp4',
          '-vf',
          "scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2",
          '-c:v',
          'libx264',
          '-b:v',
          '800k',
          '-maxrate',
          '1000k',
          '-bufsize',
          '1600k',
          '-crf',
          '30',
          '-preset',
          'medium',
          ...audioArgs,
          '-pix_fmt',
          'yuv420p',
          'output.mp4'
        ]);
      } finally {
        ffmpeg.off?.('progress', progressHandler);
      }

      setUploadStatus('동영상 압축 마무리 중...');
      const data = await ffmpeg.readFile('output.mp4');
      const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
      const blob = new Blob([/** @type {BlobPart} */ (bytes)], { type: 'video/mp4' });
      if (blob.size <= 0 || blob.size >= file.size) {
        lastServerVideoCompressionContext = await createServerVideoCompressionContext(
          file,
          'client-ffmpeg-not-smaller-than-original',
          {
            ffmpegOutputBytes: blob.size,
            ffmpegLoad: lastFfmpegLoadDetails,
            removeVideoAudio
          }
        );
        return file;
      }
      return new File([blob], file.name.replace(/\.[^.]+$/, '.mp4'), { type: 'video/mp4' });
    } catch (error) {
      console.warn('Lexical video compression failed; uploading original file:', error);
      reportClientError(error, {
        type: 'lexical-video-compression-failed',
        message: 'Lexical video compression failed; uploading original file',
        pathname: typeof location !== 'undefined' ? location.pathname : undefined,
        href: typeof location !== 'undefined' ? location.href : undefined,
        search: typeof location !== 'undefined' ? location.search : undefined,
        importTarget: '#lib/components/LexicalEditor.svelte',
        phase: 'video-compression',
        details: {
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          fileSizeMB: Number((file.size / (1024 * 1024)).toFixed(2)),
          ffmpegLoad: lastFfmpegLoadDetails,
          client: getClientCapabilityDetails(),
          removeVideoAudio
        }
      });
      lastServerVideoCompressionContext = await createServerVideoCompressionContext(
        file,
        'client-ffmpeg-compression-failed',
        {
          errorName: error instanceof Error ? error.name : undefined,
          errorMessage: getErrorMessage(error),
          ffmpegLoad: lastFfmpegLoadDetails,
          removeVideoAudio
        }
      );
      return file;
    }
  }

  /** @param {File} file */
  async function extractAudioFromVideo(file) {
    try {
      setUploadStatus('동영상에서 음성 추출 준비 중...');
      await Promise.race([
        ensureFfmpegLoaded(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('FFmpeg load timeout')), 60000)
        )
      ]);

      if (!ffmpeg || !fetchFile) return file;

      setUploadStatus('동영상에서 음성 추출 중... 0%');
      await ffmpeg.writeFile('input.mp4', await fetchFile(file));
      const compressionStartedAt = Date.now();
      const progressHandler = (/** @type {{ progress?: number }} */ event) => {
        if (typeof event.progress !== 'number' || !Number.isFinite(event.progress)) return;
        setUploadStatus(
          getVideoCompressionStatus(event.progress, compressionStartedAt).replace(
            '동영상 압축 중',
            '음성 추출 중'
          )
        );
      };

      ffmpeg.on?.('progress', progressHandler);
      try {
        await ffmpeg.exec(['-i', 'input.mp4', '-vn', '-c:a', 'aac', '-b:a', '96k', 'output.m4a']);
      } finally {
        ffmpeg.off?.('progress', progressHandler);
      }

      setUploadStatus('음성 추출 마무리 중...');
      const data = await ffmpeg.readFile('output.m4a');
      const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
      const blob = new Blob([/** @type {BlobPart} */ (bytes)], { type: 'audio/mp4' });
      if (blob.size <= 0) {
        lastServerVideoCompressionContext = await createServerVideoCompressionContext(
          file,
          'client-ffmpeg-audio-extraction-empty-output',
          {
            ffmpegLoad: lastFfmpegLoadDetails,
            extractVideoAudio
          }
        );
        return file;
      }
      return new File([blob], file.name.replace(/\.[^.]+$/, '.m4a'), { type: 'audio/mp4' });
    } catch (error) {
      console.warn('Lexical video audio extraction failed; using server fallback:', error);
      reportClientError(error, {
        type: 'lexical-video-audio-extraction-failed',
        message: 'Lexical video audio extraction failed; using server fallback',
        pathname: typeof location !== 'undefined' ? location.pathname : undefined,
        href: typeof location !== 'undefined' ? location.href : undefined,
        search: typeof location !== 'undefined' ? location.search : undefined,
        importTarget: '#lib/components/LexicalEditor.svelte',
        phase: 'video-audio-extraction',
        details: {
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          fileSizeMB: Number((file.size / (1024 * 1024)).toFixed(2)),
          ffmpegLoad: lastFfmpegLoadDetails,
          client: getClientCapabilityDetails(),
          extractVideoAudio
        }
      });
      lastServerVideoCompressionContext = await createServerVideoCompressionContext(
        file,
        'client-ffmpeg-audio-extraction-failed',
        {
          errorName: error instanceof Error ? error.name : undefined,
          errorMessage: getErrorMessage(error),
          ffmpegLoad: lastFfmpegLoadDetails,
          extractVideoAudio
        }
      );
      return file;
    }
  }

  /** @param {File} file */
  async function prepareUploadFile(file) {
    if (file.type.startsWith('image/')) {
      setUploadStatus('이미지 변환 중...');
      let prepared = await convertHeicToJpeg(file);
      if (prepared.type !== 'image/webp') {
        const converted = await convertToWebP(prepared, { quality: 0.85 });
        if (converted !== prepared) {
          const base = prepared.name.replace(/\.[^.]+$/, '') || 'image';
          const isWebp = converted.type === 'image/webp';
          prepared = new File([converted], `${base}.${isWebp ? 'webp' : 'jpg'}`, {
            type: isWebp ? 'image/webp' : 'image/jpeg'
          });
        }
      }
      return prepared;
    }

    if (file.type.startsWith('video/')) {
      if (disableVideoCompression) return file;
      if (extractVideoAudio) {
        if (shouldUseServerVideoCompression(file)) {
          const serverCompressVideoContext =
            lastServerVideoCompressionContext ??
            (await createServerVideoCompressionContext(file, 'ios-safari-audio-extraction'));
          lastServerVideoCompressionContext = serverCompressVideoContext;
          setUploadStatus('동영상 음성은 서버에서 추출합니다...');
          await reportServerVideoCompressionSelected(file, serverCompressVideoContext);
          return file;
        }
        return extractAudioFromVideo(file);
      }
      if (shouldUseServerVideoCompression(file)) {
        const webCodecsFile = await compressVideoWithWebCodecs(file);
        if (webCodecsFile !== file) return webCodecsFile;
        const serverCompressVideoContext =
          lastServerVideoCompressionContext ??
          (await createServerVideoCompressionContext(
            file,
            'ios-safari-webcodecs-failed-or-skipped'
          ));
        lastServerVideoCompressionContext = serverCompressVideoContext;
        setUploadStatus('동영상은 서버에서 압축합니다...');
        await reportServerVideoCompressionSelected(file, serverCompressVideoContext);
        return file;
      }
      return compressVideo(file);
    }

    return file;
  }

  function stopRecordingStream() {
    recordingStream?.getTracks().forEach((track) => track.stop());
    recordingStream = null;
  }

  function getRecordedAudioMimeType() {
    if (typeof MediaRecorder === 'undefined') return 'audio/webm';
    if (MediaRecorder.isTypeSupported?.('audio/webm;codecs=opus')) return 'audio/webm;codecs=opus';
    if (MediaRecorder.isTypeSupported?.('audio/mp4')) return 'audio/mp4';
    return 'audio/webm';
  }

  /** @param {string} mimeType */
  function getRecordedAudioExtension(mimeType) {
    return mimeType.includes('mp4') ? 'm4a' : 'webm';
  }

  async function startAudioRecording() {
    if (isRecording) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      await swalFire({
        icon: 'error',
        title: '녹음 불가',
        text: '이 브라우저에서는 음성 녹음을 사용할 수 없습니다.',
        confirmButtonText: '확인'
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = getRecordedAudioMimeType();
      const recorder = new MediaRecorder(stream);
      recordedAudioChunks = [];
      recordingStream = stream;
      mediaRecorder = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordedAudioChunks.push(event.data);
      };

      recorder.onstop = () => {
        const recordedType = recorder.mimeType || mimeType;
        const blob = new Blob(recordedAudioChunks, { type: recordedType });
        recordedAudioChunks = [];
        mediaRecorder = null;
        isRecording = false;
        stopRecordingStream();

        if (blob.size <= 0) return;
        const extension = getRecordedAudioExtension(recordedType);
        const file = new File([blob], `recorded-audio-${Date.now()}.${extension}`, {
          type: recordedType
        });
        void uploadAndInsertFiles([file]);
      };

      recorder.start();
      isRecording = true;
      setUploadStatus('음성 녹음 중...');
    } catch (error) {
      console.error('Audio recording failed:', error);
      isRecording = false;
      mediaRecorder = null;
      stopRecordingStream();
      await swalFire({
        icon: 'error',
        title: '녹음 실패',
        text: '마이크 권한을 확인한 뒤 다시 시도해 주세요.',
        confirmButtonText: '확인'
      });
    }
  }

  function stopAudioRecording() {
    if (!isRecording || !mediaRecorder) return;
    mediaRecorder.stop();
  }

  function toggleAudioRecording() {
    if (isRecording) {
      stopAudioRecording();
      return;
    }
    void startAudioRecording();
  }

  /** @param {File[]} files */
  async function chooseVideoUploadMode(files) {
    if (!files.some((file) => file.type.startsWith('video/'))) {
      removeVideoAudio = false;
      extractVideoAudio = false;
      return true;
    }

    const result = await swalFire({
      icon: 'question',
      title: '동영상 업로드 방식',
      input: 'radio',
      inputOptions: {
        normal: '영상+음성',
        mute: '음성제거',
        audioOnly: '음성만'
      },
      inputValue: 'normal',
      showCancelButton: true,
      confirmButtonText: '업로드',
      cancelButtonText: '취소',
      inputValidator: (value) => (value ? undefined : '업로드 방식을 선택해 주세요.')
    });

    if (result.isDismissed) return false;

    const mode = String(result.value || 'normal');
    removeVideoAudio = mode === 'mute';
    extractVideoAudio = mode === 'audioOnly';
    return true;
  }

  /**
   * @param {string} url
   * @param {Blob | string} body
   * @param {string} contentType
   * @returns {Promise<{ ok: boolean, status: number, text: () => Promise<string>, json: () => Promise<any> }>}
   */
  function sendUploadRequest(url, body, contentType) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.addEventListener('load', () => {
        const responseText = xhr.responseText;
        resolve({
          ok: xhr.status >= 200 && xhr.status < 300,
          status: xhr.status,
          text: async () => responseText,
          json: async () => JSON.parse(responseText)
        });
      });
      xhr.addEventListener('error', () => reject(new Error('Upload network request failed')));
      xhr.addEventListener('abort', () => reject(new Error('Upload request was aborted')));
      xhr.send(body);
    });
  }

  function createUploadId() {
    return (
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
    );
  }

  /**
   * Cloudflare drops request bodies over 100MB, so large files go up in chunks
   * and the server joins them before the normal upload processing.
   * @param {File} file
   * @param {FormData} formData
   */
  async function postChunkedUpload(file, formData) {
    const uploadId = createUploadId();
    const totalChunks = Math.ceil(file.size / BOARD_UPLOAD_CHUNK_BYTES);
    const kind = getUploadKind(file);

    for (let index = 0; index < totalChunks; index++) {
      setUploadStatus(`${kind} 업로드 중... ${Math.round((index / totalChunks) * 100)}%`);
      const start = index * BOARD_UPLOAD_CHUNK_BYTES;
      const chunk = file.slice(start, Math.min(start + BOARD_UPLOAD_CHUNK_BYTES, file.size));
      const params = new URLSearchParams({
        uploadId,
        index: String(index),
        totalChunks: String(totalChunks),
        totalSize: String(file.size),
        name: file.name,
        type: file.type
      });

      let response = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          response = await sendUploadRequest(
            `/board/upload/chunk?${params}`,
            chunk,
            'application/octet-stream'
          );
          // Retry only network errors and server-side failures.
          if (response.ok || response.status < 500) break;
        } catch (error) {
          if (attempt === 3) throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }
      if (!response) throw new Error('Chunk upload failed');
      if (!response.ok) return response;
    }

    setUploadStatus(`${kind} 처리 중...`);
    /** @type {Record<string, string>} */
    const fields = {};
    for (const [name, value] of formData.entries()) {
      if (typeof value === 'string') fields[name] = value;
    }
    return retryOnNetworkError(() =>
      sendUploadRequest(
        '/board/upload/complete',
        JSON.stringify({ uploadId, fields }),
        'application/json'
      )
    );
  }

  /**
   * Safari can omit FormData's boundary. Encode body and header together.
   * @param {FormData} formData
   */
  function postUploadFormData(formData) {
    const upload = formData.get('upload');
    if (upload instanceof File && upload.size > BOARD_UPLOAD_CHUNK_THRESHOLD_BYTES) {
      return postChunkedUpload(upload, formData);
    }
    const multipart = encodeMultipartFormData(formData);
    // 모바일 연결이 본문 전송 중 끊기면(499) 한두 번 더 시도한다.
    return retryOnNetworkError(() =>
      sendUploadRequest('/board/upload', multipart.body, multipart.contentType)
    );
  }

  /** @param {File[]} files */
  async function uploadAndInsertFiles(files) {
    if (!editor || files.length === 0) return;
    const originalFileOverLimit = findOriginalFileOverSourceLimit(files);
    if (originalFileOverLimit) {
      await showOriginalFileTooLargeAlert(originalFileOverLimit);
      return;
    }
    if (!(await chooseVideoUploadMode(files))) return;
    loading = true;
    /** @type {File | null} */
    let failedUploadFile = null;

    try {
      for (const file of files) {
        uploadPlus?.();
        failedUploadFile = file;
        lastServerVideoCompressionContext = null;
        try {
          setUploadStatus(`${getUploadKind(file)} 준비 중...`);
          const preparedFile = await prepareUploadFile(file);
          const willServerCompressVideo =
            file.type.startsWith('video/') && preparedFile === file && !disableVideoCompression;
          // 서버 압축용 원본은 300MB까지 보내고, 압축 뒤 100MB 제한은 서버가 확인한다.
          if (!willServerCompressVideo && preparedFile.size > BOARD_UPLOAD_MAX_BYTES) {
            throw createUploadTooLargeError(preparedFile);
          }

          const insertAsAudio =
            preparedFile.type.startsWith('audio/') ||
            (file.type.startsWith('video/') && extractVideoAudio);
          const preparedUploadKind = insertAsAudio ? '음성' : getUploadKind(preparedFile);
          setUploadStatus(`${preparedUploadKind} 업로드 중...`);
          const shouldAskServerToCompressVideo = willServerCompressVideo;
          const formData = new FormData();
          formData.append('upload', preparedFile);
          if (shouldAskServerToCompressVideo) {
            formData.set('serverCompressVideo', 'true');
            if (removeVideoAudio) formData.set('removeVideoAudio', 'true');
            if (extractVideoAudio) formData.set('extractVideoAudio', 'true');
            const serverCompressVideoContext =
              lastServerVideoCompressionContext ??
              (await createServerVideoCompressionContext(
                file,
                'client-compression-did-not-produce-upload-file'
              ));
            formData.set(
              'serverCompressVideoReason',
              String(serverCompressVideoContext.reason ?? 'unknown')
            );
            formData.set(
              'serverCompressVideoClient',
              JSON.stringify({
                client: serverCompressVideoContext.client,
                device: serverCompressVideoContext.device,
                removeVideoAudio,
                extractVideoAudio
              })
            );
            formData.set(
              'serverCompressVideoWebCodecs',
              JSON.stringify(serverCompressVideoContext.webCodecs ?? null)
            );
          }

          const response = await postUploadFormData(formData);

          if (!response.ok) {
            if (response.status === 413) {
              const responseText = await response.text().catch(() => '');
              throw createServerUploadLimitError(preparedFile, responseText);
            }
            throw new Error(`Upload failed: ${response.status}`);
          }

          const data = await response.json();
          const url = data.url;
          if (typeof url !== 'string') {
            throw new Error('Upload response has no url');
          }

          if (insertAsAudio) {
            insertHtmlBlock(
              `<audio src="${escapeHtml(url)}" controls style="max-width: 100%; width: 100%; display: block; margin: 1em 0;"></audio>`
            );
          } else if (preparedFile.type.startsWith('video/')) {
            insertHtmlBlock(
              `<video src="${escapeHtml(url)}" controls style="max-width: 100%; height: auto; display: block; margin: 1em 0;"></video>`
            );
          } else if (isPdfFile(preparedFile)) {
            const pageCount = Number(data.pageCount);
            const pageLabel =
              Number.isInteger(pageCount) && pageCount > 0 ? `${pageCount}페이지` : '페이지 확인됨';
            const previewUrl =
              typeof data.previewUrl === 'string' && data.previewUrl ? data.previewUrl : '';
            const cover = previewUrl
              ? `<img src="${escapeHtml(previewUrl)}" alt="${escapeHtml(preparedFile.name)} 첫 페이지" class="pdf-attachment__cover" width="160">`
              : `<span class="pdf-attachment__cover pdf-attachment__cover--fallback">PDF</span>`;
            insertHtmlBlock(
              `<a href="${escapeHtml(url)}" target="dgst_out_link" rel="noopener noreferrer" class="pdf-attachment">${cover}<span class="pdf-attachment__body"><strong class="pdf-attachment__name">${escapeHtml(preparedFile.name)}</strong><span class="pdf-attachment__meta">PDF · ${formatFileSize(preparedFile.size)} · ${pageLabel}</span><span class="pdf-attachment__action">PDF 열기</span></span></a>`
            );
          } else {
            insertHtmlBlock(
              `<img src="${escapeHtml(url)}" alt="" style="max-width: 100%; height: auto; display: block; margin: 1em 0;">`
            );
          }
        } finally {
          uploadMinus?.();
        }
      }
      failedUploadFile = null;
      syncEditorData();
    } catch (error) {
      console.error('Lexical upload failed:', error);
      const uploadFailureType = failedUploadFile?.type.startsWith('image/')
        ? 'lexical-image-upload-failed'
        : failedUploadFile?.type.startsWith('video/')
          ? 'lexical-video-upload-failed'
          : failedUploadFile?.type.startsWith('audio/')
            ? 'lexical-audio-upload-failed'
            : 'lexical-file-upload-failed';
      reportClientError(error, {
        type: uploadFailureType,
        message: 'Lexical file upload failed',
        pathname: typeof location !== 'undefined' ? location.pathname : undefined,
        href: typeof location !== 'undefined' ? location.href : undefined,
        search: typeof location !== 'undefined' ? location.search : undefined,
        importTarget: '#lib/components/LexicalEditor.svelte',
        phase: 'file-upload',
        details: {
          // 운영 알림(텔레그램)에 쓰이는 사진 정보
          file: failedUploadFile
            ? {
                name: failedUploadFile.name,
                size: failedUploadFile.size,
                type: failedUploadFile.type
              }
            : undefined,
          ...(error && typeof error === 'object' && 'serverLimitExceeded' in error
            ? {
                serverLimitExceeded: true,
                fileSize: Number(/** @type {{ fileSize?: unknown }} */ (error).fileSize ?? 0),
                responseText: String(
                  /** @type {{ responseText?: unknown }} */ (error).responseText ?? ''
                ).slice(0, 500)
              }
            : {})
        }
      });
      const isTooLarge = isUploadTooLargeError(error);
      await swalFire({
        icon: 'error',
        title: isTooLarge ? '파일이 너무 큽니다' : '업로드 실패',
        text: isTooLarge ? getUploadTooLargeText(error) : '파일 업로드에 실패했습니다.',
        confirmButtonText: '확인'
      });
    } finally {
      loading = false;
      removeVideoAudio = false;
      extractVideoAudio = false;
      setUploadStatus('처리 중...');
    }
  }

  /** @param {'image' | 'video' | 'audio' | 'pdf'} kind */
  function openFilePicker(kind) {
    const accept =
      kind === 'image'
        ? 'image/*'
        : kind === 'audio'
          ? 'audio/*'
          : kind === 'pdf'
            ? 'application/pdf,.pdf'
            : 'video/*';
    selectedUploadAccept = accept;
    if (fileInput) {
      fileInput.accept = accept;
    }
    fileInput?.click();
  }

  /** @param {Event} event */
  async function handleFileChange(event) {
    const target = /** @type {HTMLInputElement} */ (event.currentTarget);
    const files = target.files ? Array.from(target.files) : [];
    target.value = '';
    await uploadAndInsertFiles(files);
  }

  async function addLink() {
    if (!editor) return;
    const url = prompt('URL을 입력하세요:', 'https://');
    if (url === null) return;
    editor.update(() => {
      toggleLink(url || null);
    });
    syncEditorData();
  }

  async function addMediaUrl() {
    const url = prompt('URL을 입력하세요:', 'https://');
    if (!url?.trim()) return;
    const value = url.trim();
    if (isMediaUrl(value)) {
      await insertMediaUrl(value);
    } else {
      await createOGCard(value);
    }
  }

  /** @param {Record<string, string>} style */
  function applyTextStyle(style) {
    editor?.update(() => {
      const selection = getSelection();
      if (isRangeSelection(selection)) {
        patchStyleText(selection, style);
      }
    });
    syncEditorData();
  }

  /** @param {Event & { currentTarget: HTMLInputElement }} event */
  function handleTextColor(event) {
    applyTextStyle({ color: event.currentTarget.value });
  }

  /** @param {Event & { currentTarget: HTMLInputElement }} event */
  function handleTextBackground(event) {
    applyTextStyle({ 'background-color': event.currentTarget.value });
  }

  /** @param {'left' | 'center' | 'right'} alignment */
  function formatAlignment(alignment) {
    editor?.dispatchCommand(FORMAT_ELEMENT_COMMAND, alignment);
  }

  /** @param {string} url */
  function createInstagramCard(url) {
    const cleanUrl = url.split('?')[0];
    const isReel = cleanUrl.includes('/reel/');
    insertHtmlBlock(`
      <div class="og-card-blot border rounded my-2 shadow text-decoration-none" data-url="${escapeHtml(cleanUrl)}" contenteditable="false" style="display: block; margin: 8px 0; max-width: 500px; width: 100%;">
        <a href="${escapeHtml(cleanUrl)}" target="dgst_out_link" rel="noopener noreferrer" style="text-decoration: none; color: inherit; display: block; border: 1px solid var(--bs-border-color); border-radius: 8px; margin: 8px 0; max-width: 100%; background: transparent; cursor: pointer; overflow: hidden; padding: 0;">
          <div aria-label="Instagram preview" style="height: 140px; display: flex; align-items: center; justify-content: center; background: radial-gradient(circle at 30% 107%, #fdf497 0%, #fdf497 5%, #fd5949 45%, #d6249f 60%, #285aeb 90%); color: white; font-size: 18px; font-weight: 800; letter-spacing: 0.02em;">Instagram</div>
          <div data-og-title style="font-weight: 700; font-size: 14px; line-height: 1.25; margin: 12px 16px 2px; color: var(--bs-body-color);">Instagram ${isReel ? 'Reel' : 'Post'}</div>
          <div data-og-description style="color: var(--bs-secondary-color); font-size: 12px; line-height: 1.35; margin: 0 16px 2px; opacity: 0.9;">View this post on Instagram</div>
          <div data-og-site style="color: var(--bs-secondary-color); font-size: 12px; display: flex; align-items: center; font-weight: 600; margin: 0 16px 4px;">Instagram</div>
          <div style="color: var(--bs-primary); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin: 0 16px 10px;">${escapeHtml(cleanUrl)}</div>
        </a>
      </div>
    `);
  }

  /** @param {string} url */
  async function createOGCard(url) {
    if (!editor) return;
    loading = true;
    onLoadingChange?.(true);

    try {
      const response = await fetch('/api/og', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });

      if (!response.ok) throw new Error(`OG request failed: ${response.status}`);

      const ogData = await response.json();
      if (ogData.title && !ogData.fallback) onTitleUpdate?.(decodeHtmlEntities(ogData.title));
      const siteName = ogData.siteName || safeHostname(url);
      const image = ogData.image
        ? `<img src="${escapeHtml(ogData.image)}" alt="" style="width: 100%; height: 200px; object-fit: cover; display: block; margin: 0; border: 0;">`
        : '';

      insertHtmlBlock(`
        <div class="og-card-blot border rounded my-2 shadow text-decoration-none" data-url="${escapeHtml(url)}" contenteditable="false" style="display: block; margin: 8px 0; max-width: 500px; width: 100%;">
          <a href="${escapeHtml(url)}" target="dgst_out_link" rel="noopener noreferrer" style="text-decoration: none; color: inherit; display: block; border: 1px solid var(--bs-border-color); border-radius: 8px; margin: 8px 0; max-width: 100%; background: transparent; cursor: pointer; overflow: hidden; padding: 0;">
            ${image}
            <div data-og-title style="font-weight: 700; font-size: 14px; line-height: 1.25; margin: 12px 16px 2px; color: var(--bs-body-color);">${escapeHtml(ogData.title || url)}</div>
            <div data-og-description style="color: var(--bs-secondary-color); font-size: 12px; line-height: 1.35; margin: 0 16px 2px; opacity: 0.9;">${escapeHtml(ogData.description || '')}</div>
            <div data-og-site style="color: var(--bs-secondary-color); font-size: 12px; display: flex; align-items: center; font-weight: 600; margin: 0 16px 4px;">${escapeHtml(siteName)}</div>
            <div style="color: var(--bs-primary); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin: 0 16px 10px;">${escapeHtml(url)}</div>
          </a>
        </div>
      `);
    } catch (error) {
      console.error('Lexical OG card failed:', error);
      insertHtmlBlock(
        `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`
      );
    } finally {
      loading = false;
      onLoadingChange?.(false);
      syncEditorData();
    }
  }

  /** @param {string} url */
  async function insertMediaUrl(url) {
    if (!editor) return;

    const youtube = getYouTubeEmbed(url);
    /** @type {{ lines?: string[]; durationLabel?: string } | null} */
    let youtubeSummary = null;

    if (youtube) {
      try {
        onLoadingChange?.(true);
        const ogTask =
          onTitleUpdate && typeof onTitleUpdate === 'function'
            ? fetch('/api/og', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url })
              })
                .then(async (response) => {
                  if (!response.ok) return;
                  const ogData = await response.json();
                  if (ogData.title && !ogData.fallback) {
                    onTitleUpdate(decodeHtmlEntities(ogData.title));
                  }
                })
                .catch((error) => {
                  console.error('Lexical media title load failed:', error);
                })
            : Promise.resolve();

        const summaryTask = fetch('/api/og/youtube-summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
          signal: AbortSignal.timeout(10_000)
        })
          .then(async (response) => {
            if (!response.ok) return null;
            const data = await response.json();
            if (Array.isArray(data?.lines) && data.lines.length > 0) {
              return {
                lines: data.lines,
                durationLabel: typeof data.durationLabel === 'string' ? data.durationLabel : ''
              };
            }
            return null;
          })
          .catch(() => null);

        const [, summary] = await Promise.all([ogTask, summaryTask]);
        youtubeSummary = summary;
      } finally {
        onLoadingChange?.(false);
      }

      const className = youtube.isShorts ? ' class="youtube-shorts-embed"' : '';
      const widthStyle = youtube.isShorts ? '100%' : `${youtube.width}px`;
      const maxWidthStyle = youtube.isShorts ? '320px' : '100%';
      const summaryAttr = youtubeSummary?.lines?.length
        ? ` data-yt-summary="${escapeHtml(youtubeSummary.lines.join(' / '))}"`
        : '';
      const durationAttr =
        youtubeSummary?.lines?.length && youtubeSummary.durationLabel
          ? ` data-yt-duration="${escapeHtml(youtubeSummary.durationLabel)}"`
          : '';
      const iframeHtml = `<iframe${className} src="${escapeHtml(youtube.src)}"${summaryAttr}${durationAttr} width="${youtube.width}" height="${youtube.height}" frameborder="0" allowfullscreen="true" style="max-width: ${maxWidthStyle}; width: ${widthStyle}; aspect-ratio: ${youtube.width} / ${youtube.height}; height: auto; display: block; margin: 0 auto; border: none; padding: 0;"></iframe>`;

      editor.update(() => {
        /** @type {import('lexical').LexicalNode[]} */
        const nodes = [createHtmlBlockNode(iframeHtml.replace(/>\s+</g, '><').trim())];
        if (youtubeSummary?.lines?.length) {
          const quote = createQuoteNode();
          const header = createTextNode(
            youtubeSummary.durationLabel
              ? `🎬 유튜브 요약 (${youtubeSummary.durationLabel})`
              : '🎬 유튜브 요약'
          );
          header.setFormat('bold');
          quote.append(header);
          for (const line of youtubeSummary.lines) {
            quote.append(createLineBreakNode(), createTextNode(`• ${line}`));
          }
          nodes.push(quote);
        }
        nodes.push(createParagraphNode());
        insertNodes(nodes);
      });
    } else if (url.includes('instagram.com')) {
      createInstagramCard(url);
    } else if (url.match(/\.(mp4|webm|ogg|mov)(\?.*)?$/i)) {
      insertHtmlBlock(
        `<video src="${escapeHtml(url)}" controls style="max-width: 100%; height: auto; display: block; margin: 1em 0;"></video>`
      );
    } else if (url.includes('tv.naver.com')) {
      const id = url.match(/tv\.naver\.com\/v\/([\w-]+)/)?.[1] || null;
      if (id) {
        insertHtmlBlock(
          `<iframe src="https://tv.naver.com/embed/${escapeHtml(id)}" width="544" height="306" frameborder="0" allowfullscreen="true" style="max-width: 100%; width: 544px; aspect-ratio: 544 / 306; height: auto; display: block; margin: 0 auto; border: none; padding: 0;"></iframe>`
        );
      } else {
        await createOGCard(url);
        return;
      }
    } else {
      await createOGCard(url);
      return;
    }

    syncEditorData();
  }

  let lastImagePasteTime = 0;

  /** @param {ClipboardEvent | InputEvent | KeyboardEvent} event */
  function handlePaste(event) {
    if (!editor) return false;

    const { files, text: pastedText } = readPasteData(event);
    if (files.length > 0) {
      lastImagePasteTime = Date.now();
      event.preventDefault();
      void uploadAndInsertFiles(files);
      return true;
    }

    const text = pastedText.trim();
    if (!text) {
      // Mobile (e.g. Galaxy) paste: clipboardData/dataTransfer in event has no files synchronously.
      // Fall back to reading images via async Clipboard API.
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.read === 'function') {
        if (Date.now() - lastImagePasteTime < 600) {
          event.preventDefault();
          return true;
        }
        lastImagePasteTime = Date.now();
        event.preventDefault();
        void (async () => {
          try {
            const clipboardFiles = await readClipboardImageFiles();
            if (clipboardFiles.length > 0) {
              await uploadAndInsertFiles(clipboardFiles);
            }
          } catch (e) {
            console.warn('Clipboard image read failed:', e);
          }
        })();
        return true;
      }
      return false;
    }

    const pastedUrl = extractPastedUrl(text);
    if (pastedUrl) {
      event.preventDefault();
      if (isMediaUrl(pastedUrl)) {
        void insertMediaUrl(pastedUrl);
      } else {
        void createOGCard(pastedUrl);
      }
      return true;
    }

    const isMarkdown =
      /^(#|##|###|- |\* |\d+\. |> |`|\[.*\]\(.*\)|_{1,2}\w+_{1,2}|\*{1,2}\w+\*{1,2})/m.test(text);

    if (isMarkdown && text.includes('\n')) {
      event.preventDefault();
      void insertPastedMarkdown(text);
      return true;
    }

    const citationParts = splitCitationText(pastedText);
    if (citationParts) {
      event.preventDefault();
      insertCitationText(citationParts);
      return true;
    }

    // Lexical's default rich-text paste ignores InputEvent.dataTransfer/data.
    if (event.type !== 'beforeinput') return false;
    event.preventDefault();
    const selection = getSelection();
    if (isRangeSelection(selection)) selection.insertRawText(pastedText);
    return true;
  }

  /**
   * AI 검색 답변의 "[1] (https://…)" 출처를 짧은 "[1]" 링크로 넣는다.
   * @param {NonNullable<ReturnType<typeof splitCitationText>>} parts
   */
  function insertCitationText(parts) {
    editor?.update(() => {
      for (const part of parts) {
        const selection = getSelection();
        if (!isRangeSelection(selection)) return;
        if (part.type === 'text') {
          selection.insertRawText(part.text);
          continue;
        }
        const link = createLinkNode(part.url, { target: '_blank', rel: 'noopener noreferrer' });
        link.append(createTextNode(part.label));
        selection.insertNodes([link]);
        link.selectNext(0, 0);
      }
    });
    syncEditorData();
  }

  /** @param {string} text */
  async function insertPastedMarkdown(text) {
    const { marked } = await import('marked');
    const html = await marked.parse(citationsToMarkdownLinks(text));
    insertHtmlBlock(html);
    syncEditorData();
  }

  /** @param {InputEvent} event */
  function handleBeforeInput(event) {
    if (event.isComposing) return false;
    if (
      event.inputType.startsWith('insertFromPaste') ||
      (event.inputType === 'insertReplacementText' && !event.data) ||
      readPasteData(event).files.length > 0 ||
      (event.inputType === 'insertText' && Boolean(extractPastedUrl(event.data || '')))
    ) {
      return handlePaste(event);
    }
    return false;
  }

  /** @param {DragEvent} event */
  function handleDragOver(event) {
    if ((event.dataTransfer?.files.length ?? 0) === 0) return;
    event.preventDefault();
  }

  /** @param {DragEvent} event */
  async function handleDrop(event) {
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length === 0) return;
    event.preventDefault();
    await uploadAndInsertFiles(files);
  }

  /** @param {'h1' | 'h2'} level */
  function toggleHeading(level) {
    editor?.update(() => {
      const selection = getSelection();
      if (isRangeSelection(selection)) {
        setBlocksType(selection, () => createHeadingNode(level));
      }
    });
  }

  function toggleQuote() {
    editor?.update(() => {
      const selection = getSelection();
      if (isRangeSelection(selection)) {
        setBlocksType(selection, () => createQuoteNode());
      }
    });
  }

  function toggleCodeBlock() {
    editor?.update(() => {
      const selection = getSelection();
      const code = isRangeSelection(selection) ? selection.getTextContent() : '';
      insertNodes([
        createHtmlBlockNode(
          `<pre class="language-plaintext"><code class="language-plaintext">${escapeHtml(code)}</code></pre>`
        ),
        createParagraphNode()
      ]);
    });
    syncEditorData();
  }

  onMount(() => {
    try {
      if (!editorElement) return;

      window.addEventListener('error', handleWindowError);
      window.addEventListener('unhandledrejection', handleUnhandledRejection);

      editor = createEditor({
        namespace: 'dgst-lexical-editor',
        nodes: [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, HtmlBlockNode],
        onError(error) {
          console.error('Lexical editor error:', error);
          void notifyEditorFailure(error, 'lexical-editor-runtime');
        },
        theme: {
          paragraph: 'lexical-paragraph',
          text: {
            bold: 'lexical-text-bold',
            code: 'lexical-text-code',
            italic: 'lexical-text-italic',
            strikethrough: 'lexical-text-strike'
          }
        }
      });

      editor.setRootElement(editorElement);

      unregister = mergeRegister(
        registerRichText(editor),
        registerList(editor),
        registerHistory(editor, createEmptyHistoryState(), 300),
        editor.registerCommand(PASTE_COMMAND, handlePaste, COMMAND_PRIORITY_HIGH),
        editor.registerCommand(BEFORE_INPUT_COMMAND, handleBeforeInput, COMMAND_PRIORITY_HIGH),
        editor.registerUpdateListener(() => {
          if (isComposing) return;
          syncEditorData();
        }),
        editor.registerCommand(
          FORMAT_TEXT_COMMAND,
          () => {
            setTimeout(syncEditorData, 0);
            return false;
          },
          COMMAND_PRIORITY_LOW
        )
      );

      editorElement.addEventListener('dragover', handleDragOver);
      editorElement.addEventListener('drop', handleDrop);
      editorElement.addEventListener('compositionstart', () => {
        isComposing = true;
      });
      editorElement.addEventListener('compositionend', () => {
        isComposing = false;
        setTimeout(syncEditorData, 0);
      });

      setEditorHtml(editorData || '');
      syncEditorData();
    } catch (error) {
      console.error('Lexical editor init failed:', error);
      void notifyEditorFailure(error, 'lexical-editor-init');
    }
  });

  onDestroy(() => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    }
    unregister?.();
    unregister = null;
    if (editorElement) {
      editorElement.removeEventListener('dragover', handleDragOver);
      editorElement.removeEventListener('drop', handleDrop);
    }
    if (isRecording && mediaRecorder) {
      mediaRecorder.onstop = null;
      mediaRecorder.stop();
      mediaRecorder = null;
      isRecording = false;
    }
    stopRecordingStream();
    editor?.setRootElement(null);
    editor = null;
  });

  export function focusEditor() {
    editor?.focus();
  }

  /** @param {File[]} files */
  export function insertFiles(files) {
    return uploadAndInsertFiles(files);
  }

  $effect(() => {
    if (!editor) return;
    if ((editorData || '') === lastSyncedEditorData) return;
    setEditorHtml(editorData || '');
  });

  $effect(() => {
    if (!insertUrlFromTitle || !editor) return;
    const url = insertUrlFromTitle;
    insertUrlFromTitle = null;
    void insertMediaUrl(url);
  });
</script>

<main class="lexical-editor">
  <input
    bind:this={fileInput}
    class="d-none"
    type="file"
    accept={selectedUploadAccept}
    multiple
    onchange={handleFileChange}
  />

  <div class="lexical-toolbar" aria-label="에디터 툴바">
    <div
      class="lexical-toolbar__group lexical-toolbar__group--primary"
      aria-label="이미지, 동영상, PDF 삽입"
    >
      <button
        class="lexical-toolbar__button lexical-toolbar__button--media lexical-toolbar__button--media-image"
        type="button"
        aria-label="이미지 업로드"
        title="이미지 업로드"
        onclick={() => openFilePicker('image')}
      >
        <span class="lexical-toolbar__media-icon" aria-hidden="true">🏞️</span>
      </button>
      <button
        class="lexical-toolbar__button lexical-toolbar__button--media lexical-toolbar__button--media-video"
        type="button"
        aria-label="동영상 업로드"
        title="동영상 업로드"
        onclick={() => openFilePicker('video')}
      >
        <span class="lexical-toolbar__media-icon" aria-hidden="true">🎞️</span>
      </button>
      <button
        class="lexical-toolbar__button lexical-toolbar__button--media lexical-toolbar__button--media-pdf"
        type="button"
        aria-label="PDF 업로드"
        title="PDF 업로드 (소독 후 첨부)"
        onclick={() => openFilePicker('pdf')}
      >
        <svg class="pdf-upload-icon" viewBox="0 0 28 32" role="img" aria-hidden="true">
          <path d="M4 1h13l7 7v23H4z" fill="#fff" />
          <path d="M17 1v8h7" fill="#ffd6d6" />
          <rect x="1" y="15" width="26" height="11" rx="3" fill="#d92d20" />
          <text x="14" y="23" text-anchor="middle" fill="#fff" font-size="7" font-weight="800">
            PDF
          </text>
        </svg>
      </button>
      <button
        class="lexical-toolbar__button lexical-toolbar__button--media lexical-toolbar__button--media-audio"
        type="button"
        aria-label="음성 파일 업로드"
        title="음성 파일 업로드"
        onclick={() => openFilePicker('audio')}
      >
        <span class="lexical-toolbar__media-icon" aria-hidden="true">🎧</span>
      </button>
      <button
        class="lexical-toolbar__button lexical-toolbar__button--media lexical-toolbar__button--media-record"
        class:lexical-toolbar__button--recording={isRecording}
        type="button"
        aria-label={isRecording ? '음성 녹음 중지' : '음성 녹음 시작'}
        title={isRecording ? '음성 녹음 중지' : '음성 녹음 시작'}
        onclick={toggleAudioRecording}
      >
        <span class="lexical-toolbar__media-icon" aria-hidden="true">🎙️</span>
      </button>
    </div>

    <div class="lexical-toolbar__group" aria-label="텍스트 서식">
      <button
        class="lexical-toolbar__button lexical-toolbar__button--bold"
        type="button"
        aria-label="굵게"
        title="굵게"
        onclick={() => editor?.dispatchCommand(FORMAT_TEXT_COMMAND, 'bold')}>B</button
      >
      <button
        class="lexical-toolbar__button lexical-toolbar__button--italic"
        type="button"
        aria-label="기울임"
        title="기울임"
        onclick={() => editor?.dispatchCommand(FORMAT_TEXT_COMMAND, 'italic')}>I</button
      >
      <button
        class="lexical-toolbar__button lexical-toolbar__button--underline"
        type="button"
        aria-label="밑줄"
        title="밑줄"
        onclick={() => editor?.dispatchCommand(FORMAT_TEXT_COMMAND, 'underline')}>U</button
      >
      <button
        class="lexical-toolbar__button lexical-toolbar__button--strike"
        type="button"
        aria-label="취소선"
        title="취소선"
        onclick={() => editor?.dispatchCommand(FORMAT_TEXT_COMMAND, 'strikethrough')}>S</button
      >
      <button
        class="lexical-toolbar__button lexical-toolbar__button--code"
        type="button"
        aria-label="인라인 코드"
        title="인라인 코드"
        onclick={() => editor?.dispatchCommand(FORMAT_TEXT_COMMAND, 'code')}>&lt;&gt;</button
      >
    </div>

    <div class="lexical-toolbar__group" aria-label="블록 서식">
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="제목 1"
        title="제목 1"
        onclick={() => toggleHeading('h1')}>H1</button
      >
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="제목 2"
        title="제목 2"
        onclick={() => toggleHeading('h2')}>H2</button
      >
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="글머리 목록"
        title="글머리 목록"
        onclick={() => editor?.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)}>•</button
      >
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="번호 목록"
        title="번호 목록"
        onclick={() => editor?.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)}>1.</button
      >
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="인용"
        title="인용"
        onclick={toggleQuote}>❝</button
      >
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="코드 블록"
        title="코드 블록"
        onclick={toggleCodeBlock}>{`{}`}</button
      >
    </div>

    <div class="lexical-toolbar__group" aria-label="정렬">
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="왼쪽 정렬"
        title="왼쪽 정렬"
        onclick={() => formatAlignment('left')}>≡</button
      >
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="가운데 정렬"
        title="가운데 정렬"
        onclick={() => formatAlignment('center')}>≣</button
      >
      <button
        class="lexical-toolbar__button"
        type="button"
        aria-label="오른쪽 정렬"
        title="오른쪽 정렬"
        onclick={() => formatAlignment('right')}>≡</button
      >
    </div>

    <div class="lexical-toolbar__group" aria-label="색상">
      <label class="lexical-toolbar__color" title="글자색">
        <span>A</span>
        <input type="color" value="#212529" aria-label="글자색" oninput={handleTextColor} />
      </label>
      <label class="lexical-toolbar__color" title="배경색">
        <span>▣</span>
        <input type="color" value="#fff3cd" aria-label="배경색" oninput={handleTextBackground} />
      </label>
    </div>

    <div class="lexical-toolbar__group" aria-label="삽입">
      <button
        class="lexical-toolbar__button lexical-toolbar__button--wide"
        type="button"
        onclick={addLink}>Link</button
      >
      <button
        class="lexical-toolbar__button lexical-toolbar__button--wide"
        type="button"
        onclick={addMediaUrl}>URL</button
      >
    </div>
  </div>

  <div class="lexical-editor__box" class:loading>
    {#if loading}
      <div class="lexical-editor__loading">{uploadStatusText}</div>
    {/if}
    <div
      bind:this={editorElement}
      class="lexical-editor__content"
      contenteditable="true"
      role="textbox"
      aria-multiline="true"
      autocapitalize="off"
      spellcheck="false"
    ></div>
  </div>
</main>

<style>
  .lexical-editor {
    width: 100%;
    max-width: 100%;
    min-width: 0;
  }

  .lexical-toolbar {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.45rem;
    box-sizing: border-box;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 0.45rem;
    border: 1px solid rgba(var(--bs-body-color-rgb), 0.12);
    border-bottom: 0;
    border-radius: 10px 10px 0 0;
    background:
      linear-gradient(
        180deg,
        rgba(var(--bs-body-bg-rgb), 0.96),
        rgba(var(--bs-secondary-bg-rgb), 0.94)
      ),
      var(--bs-secondary-bg);
    box-shadow: inset 0 -1px 0 rgba(var(--bs-body-color-rgb), 0.06);
    scrollbar-width: thin;
    -webkit-overflow-scrolling: touch;
  }

  .lexical-toolbar__group {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 1px;
    min-width: 0;
    padding: 3px;
    border: 1px solid rgba(var(--bs-body-color-rgb), 0.12);
    border-radius: 10px;
    background: rgba(var(--bs-body-bg-rgb), 0.82);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
  }

  .lexical-toolbar__group--primary {
    border-color: rgba(0, 173, 181, 0.4);
    background: linear-gradient(135deg, rgba(0, 173, 181, 0.2), rgba(49, 130, 206, 0.16));
  }

  .lexical-toolbar__button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 2rem;
    min-width: 2rem;
    height: 2rem;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--bs-body-color);
    padding: 0;
    font-size: 0.9rem;
    font-weight: 700;
    line-height: 1;
    transition:
      background-color 120ms ease,
      color 120ms ease,
      transform 120ms ease;
  }

  .lexical-toolbar__button:hover,
  .lexical-toolbar__color:hover {
    background: rgba(var(--bs-primary-rgb), 0.12);
    color: var(--bs-primary);
  }

  .lexical-toolbar__button:active {
    transform: translateY(1px);
  }

  .lexical-toolbar__button:focus-visible,
  .lexical-toolbar__color:focus-within {
    outline: 2px solid rgba(var(--bs-primary-rgb), 0.45);
    outline-offset: 1px;
  }

  .lexical-toolbar__button--wide {
    width: auto;
    min-width: 3rem;
    padding-inline: 0.55rem;
    font-size: 0.82rem;
  }

  .lexical-toolbar__button--media {
    width: 2.35rem;
    min-width: 2.35rem;
    padding: 0;
    color: #fff;
    font-size: 1.08rem;
    font-weight: 900;
  }

  .lexical-toolbar__button--media-image {
    background: linear-gradient(135deg, #00adb5, #3182ce);
    box-shadow:
      0 4px 12px rgba(0, 173, 181, 0.24),
      inset 0 1px 0 rgba(255, 255, 255, 0.22);
  }

  .lexical-toolbar__button--media-image:hover {
    background: linear-gradient(135deg, #00c2cc, #3b8fe5);
    color: #fff;
  }

  .lexical-toolbar__button--media-video {
    background: linear-gradient(135deg, #ff7a1a, #e11d48);
    box-shadow:
      0 4px 12px rgba(225, 29, 72, 0.22),
      inset 0 1px 0 rgba(255, 255, 255, 0.24);
  }

  .lexical-toolbar__button--media-video:hover {
    background: linear-gradient(135deg, #ff922b, #f43f5e);
    color: #fff;
  }

  .lexical-toolbar__button--media-pdf {
    background: linear-gradient(135deg, #b42318, #ef4444);
    box-shadow:
      0 4px 12px rgba(180, 35, 24, 0.24),
      inset 0 1px 0 rgba(255, 255, 255, 0.24);
  }

  .lexical-toolbar__button--media-pdf:hover {
    background: linear-gradient(135deg, #d92d20, #f87171);
    color: #fff;
  }

  .pdf-upload-icon {
    display: block;
    width: 1.35rem;
    height: 1.55rem;
    overflow: visible;
  }

  .lexical-toolbar__button--media-audio {
    background: linear-gradient(135deg, #6b8e23, #0f766e);
    box-shadow:
      0 4px 12px rgba(15, 118, 110, 0.22),
      inset 0 1px 0 rgba(255, 255, 255, 0.24);
  }

  .lexical-toolbar__button--media-audio:hover {
    background: linear-gradient(135deg, #7da329, #12907f);
    color: #fff;
  }

  .lexical-toolbar__button--media-record {
    background: linear-gradient(135deg, #7c3aed, #c026d3);
    box-shadow:
      0 4px 12px rgba(124, 58, 237, 0.22),
      inset 0 1px 0 rgba(255, 255, 255, 0.24);
  }

  .lexical-toolbar__button--media-record:hover,
  .lexical-toolbar__button--recording {
    background: linear-gradient(135deg, #dc2626, #f97316);
    color: #fff;
  }

  .lexical-toolbar__media-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.25rem;
    height: 1.25rem;
    border-radius: 6px;
    font-size: 1.05rem;
    line-height: 1;
  }

  .lexical-toolbar__button--bold {
    font-weight: 900;
  }

  .lexical-toolbar__button--italic {
    font-family: Georgia, serif;
    font-style: italic;
  }

  .lexical-toolbar__button--underline {
    text-decoration: underline;
  }

  .lexical-toolbar__button--strike {
    text-decoration: line-through;
  }

  .lexical-toolbar__button--code {
    font-family:
      ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace;
    font-size: 0.78rem;
  }

  .lexical-toolbar__color {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.2rem;
    flex: 0 0 auto;
    min-width: 2.45rem;
    height: 2rem;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--bs-body-color);
    padding: 0 0.25rem;
    font-size: 0.82rem;
    font-weight: 800;
    line-height: 1;
    cursor: pointer;
  }

  .lexical-toolbar__color input {
    width: 1.05rem;
    height: 1.05rem;
    border: 0;
    padding: 0;
    border-radius: 999px;
    background: transparent;
    cursor: pointer;
  }

  .lexical-editor__box {
    position: relative;
    box-sizing: border-box;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    min-height: 450px;
    /*
     * Do not make the editable area its own vertical scroller. On iOS Safari,
     * a caret after a non-editable image/iframe can make that nested scroller
     * jump back to the media while text is being composed.
     */
    border: 1px solid var(--bs-border-color);
    border-radius: 0 0 10px 10px;
    background: var(--bs-body-bg);
  }

  .lexical-editor__box.loading {
    pointer-events: none;
  }

  .lexical-editor__content {
    box-sizing: border-box;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    min-height: 450px;
    padding: 12px 15px;
    color: var(--bs-body-color);
    background: var(--bs-body-bg);
    font-size: 16px;
    line-height: 1.5;
    outline: none;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  .lexical-editor__content :global(.lexical-paragraph) {
    margin: 0;
  }

  .lexical-editor__content :global(pre) {
    overflow-x: auto;
    border-radius: 6px;
    background: var(--bs-tertiary-bg);
    padding: 0.75rem;
    white-space: pre;
  }

  .lexical-editor__content :global(img),
  .lexical-editor__content :global(video),
  .lexical-editor__content :global(audio),
  .lexical-editor__content :global(iframe) {
    max-width: 100%;
  }

  .lexical-editor__content :global([data-lexical-html-block='true']) {
    position: relative;
    white-space: normal;
  }

  .lexical-editor__content :global(.lexical-html-block__delete) {
    position: absolute;
    z-index: 1;
    top: 0.4rem;
    right: 0.4rem;
    display: grid;
    width: 2.25rem;
    height: 2.25rem;
    place-items: center;
    border: 0;
    border-radius: 999px;
    background: rgba(20, 20, 20, 0.78);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
    color: #fff;
    font-size: 1.65rem;
    line-height: 1;
    touch-action: manipulation;
  }

  @media (max-width: 768px) {
    .lexical-editor__content :global(iframe.youtube-shorts-embed) {
      width: 100% !important;
      max-width: 100% !important;
    }
  }

  .lexical-editor__loading {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.45);
    color: #fff;
    font-weight: 700;
  }

  :global(.lexical-text-bold) {
    font-weight: 700;
  }

  :global(.lexical-text-italic) {
    font-style: italic;
  }

  :global(.lexical-text-code) {
    border-radius: 4px;
    background: var(--bs-tertiary-bg);
    font-family:
      ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace;
    padding: 0.1rem 0.25rem;
  }

  :global(.lexical-text-strike) {
    text-decoration: line-through;
  }

  @media (max-width: 768px) {
    .lexical-toolbar {
      flex-wrap: wrap;
      overflow-x: hidden;
      align-content: flex-start;
    }

    .lexical-editor__box {
      min-height: 400px;
    }

    .lexical-editor__content {
      min-height: 400px;
    }
  }

  @media (max-width: 768px) and (min-height: 800px) {
    .lexical-editor__box {
      min-height: 600px;
    }

    .lexical-editor__content {
      min-height: 600px;
    }
  }
</style>
