<script>
  import { Badge, Button, Col, Icon, InputGroup, Row } from '#lib/components/ui/index.js';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { boardListPath } from '#lib/util/boardPaths.js';
  import { page } from '$app/state';
  import { browser } from '$app/env';
  import { scale } from 'svelte/transition';

  import { ko } from 'date-fns/locale';
  import { formatIso9075Safe, formatRelativeTime } from '#lib/util/formatRelativeTime.js';

  import imageCompression from 'browser-image-compression';
  import { resolveClientImageCompressionPlan } from '#lib/util/clientImageCompression.js';
  import { swalFire } from '#lib/util/swal.js';
  import { loadOptionalClientModule } from '#lib/util/loadOptionalClientModule.js';

  import { alarmCount } from '#lib/util/store.js';
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import BoardList from '#lib/components/board_list.svelte';
  import BilliardsReplayPlayer from '#lib/components/BilliardsReplayPlayer.svelte';
  import SeotdaReplayPlayer from '#lib/components/SeotdaReplayPlayer.svelte';
  import AttachmentMedia from '#lib/components/AttachmentMedia.svelte';
  import OGPreview from '#lib/components/OGPreview.svelte';
  import sanitizeHtml from 'sanitize-html';
  import { isOnlyOneEmoji } from '#lib/util/emoji.js';
  import { linkifyPlainUrls } from '#lib/util/linkifyPlainUrls.js';
  import { stripCitations } from '#lib/util/citationPaste.js';
  import { repairOgCardHtmlEntities } from '#lib/util/ogCardHtmlRepair.js';
  import { imageThumbnailUrl } from '#lib/util/imageThumbnail.js';
  import {
    isAttachmentPasteEvent,
    readClipboardImageFiles,
    readPasteData
  } from '#lib/util/pasteData.js';

  import {
    createWebpUploadFile,
    isPdfAttachment,
    isVideoAttachment
  } from '#lib/util/attachmentMedia.js';
  import {
    applyAttachmentImageSizing,
    shouldApplyAttachmentImageSizing
  } from '#lib/util/attachmentImageSizing.js';

  import {
    clampViewerScale,
    computeFitScale,
    shouldCloseViewerOnStageClick,
    shouldHandleViewerZoomWheel,
    shouldOpenAttachmentImageViewer,
    VIEWER_MAX_SCALE
  } from '#lib/util/attachmentImageViewer.js';

  /** @type {typeof import('#lib/util/embeder.js') | null} */
  let embeder = $state(null);
  /** @typedef {{ Embeds?: { process: () => void } }} InstagramEmbed */
  /** @type {InstagramEmbed | undefined} */
  const instgrm = browser
    ? /** @type {Window & { instgrm?: InstagramEmbed }} */ (window).instgrm
    : undefined;

  // Svelte 5 Runes - Props
  let { data } = $props();
  const article = $derived(data.article ?? null);
  const sessionUser = $derived(data.session?.user ?? null);

  const boardId = $derived(page.params.boardId ?? 'free');
  const articleId = $derived(page.params.articleId ?? '');
  const pageNo = $derived(page.params.pageNo ?? '1');
  const alarmId = $derived(page.url.searchParams.get('alarm') ?? '');

  // 애니메이션 관련 상태
  let likeAnimation = $state(false);
  let commentLikeAnimations = $state(new Set());
  let imageViewerOpen = $state(false);
  let imageViewerSrc = $state('');
  let imageViewerAlt = $state('');
  let imageViewerScale = $state(1);
  let imageViewerMinScale = $state(1);
  let imageViewerNaturalWidth = $state(0);
  let imageViewerNaturalHeight = $state(0);
  /** @type {HTMLDivElement | null} */
  let imageViewerStageEl = $state(null);
  /** @type {HTMLDivElement | null} */
  let commentSectionEl = $state(null);

  // 댓글 좋아요 애니메이션 함수
  /** @param {string} commentId */
  function triggerLikeAnimation(commentId) {
    commentLikeAnimations.add(commentId);
    setTimeout(() => {
      commentLikeAnimations.delete(commentId);
    }, 1000);
  }

  function closeImageViewer() {
    imageViewerOpen = false;
    imageViewerSrc = '';
    imageViewerAlt = '';
    imageViewerScale = 1;
    imageViewerMinScale = 1;
    imageViewerNaturalWidth = 0;
    imageViewerNaturalHeight = 0;
  }

  /** @param {HTMLImageElement} img */
  function openAttachmentImageViewer(img) {
    if (!browser || !shouldOpenAttachmentImageViewer(img)) return;

    imageViewerSrc = img.currentSrc || img.src;
    imageViewerAlt = img.alt || '';
    imageViewerNaturalWidth = img.naturalWidth || 0;
    imageViewerNaturalHeight = img.naturalHeight || 0;
    imageViewerMinScale = computeFitScale(img, window.innerWidth, window.innerHeight);
    imageViewerScale = imageViewerMinScale;
    imageViewerOpen = true;

    setTimeout(() => {
      imageViewerStageEl?.scrollTo({ top: 0, left: 0 });
    }, 0);
  }

  /** @param {WheelEvent} event */
  function handleViewerWheel(event) {
    if (!shouldHandleViewerZoomWheel(event)) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.12 : 0.9;
    imageViewerScale = clampViewerScale(
      imageViewerScale * factor,
      imageViewerMinScale,
      VIEWER_MAX_SCALE
    );
  }

  function zoomViewerIn() {
    imageViewerScale = clampViewerScale(
      imageViewerScale * 1.15,
      imageViewerMinScale,
      VIEWER_MAX_SCALE
    );
  }

  function zoomViewerOut() {
    imageViewerScale = clampViewerScale(
      imageViewerScale * 0.87,
      imageViewerMinScale,
      VIEWER_MAX_SCALE
    );
  }

  function resetViewerZoom() {
    imageViewerScale = imageViewerMinScale;
    imageViewerStageEl?.scrollTo({ top: 0, left: 0 });
  }

  /** @param {MouseEvent} event */
  function handleViewerBackdropClick(event) {
    if (shouldCloseViewerOnStageClick(/** @type {Element | null} */ (event.target))) {
      closeImageViewer();
    }
  }

  /** @param {KeyboardEvent} event */
  function handleViewerBackdropKeydown(event) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      closeImageViewer();
    }
  }

  function like() {
    likeAnimation = true;
    fetch(`/board/${boardId}/${articleId}/like`, { method: 'POST' })
      .then((res) => res.json())
      .then((d) => {
        articleLike = d.like;
        articleLiked = d.liked;
        void refreshBoardList();
        setTimeout(() => {
          likeAnimation = false;
        }, 600);
      });
  }

  /** @param {string} commentId */
  async function likeComment(commentId) {
    try {
      const response = await fetch(`/board/${boardId}/${articleId}/like/${commentId}`, {
        method: 'POST'
      });
      const updatedComment = await response.json();

      // 개별 댓글만 업데이트
      commentData = commentData.map((comment) => {
        if (comment._id === commentId) {
          return {
            ...comment,
            like: updatedComment.like,
            liked: updatedComment.liked
          };
        }
        return comment;
      });

      // 좋아요 애니메이션 트리거
      triggerLikeAnimation(commentId);
    } catch (error) {
      console.error('댓글 좋아요 실패:', error);
    }
  }

  async function comments() {
    console.log('🔄 댓글 새로고침 시작:', `/board/${boardId}/${articleId}/comment`);
    try {
      const res = await fetch(`/board/${boardId}/${articleId}/comment`);
      console.log('✅ 댓글 응답:', res.status);
      const d = await res.json();
      console.log('📝 댓글 데이터:', d.length, '개');
      // $state 직접 업데이트
      commentData = d;
      void refreshBoardList();
      await tick();
      if (!browser) return;
      window.dispatchEvent(new CustomEvent('dgst:normalize-mobile-layout-width'));
    } catch (err) {
      console.error('❌ 댓글 새로고침 실패:', err);
    }
  }

  /** @param {string | null | undefined} commentId */
  function scrollToCreatedComment(commentId) {
    if (!browser || !commentId) return;
    const el = document.getElementById(`cmt${commentId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  }

  async function scrollToCommentSectionStartAfterRender() {
    if (!browser) return;
    await tick();
    await new Promise((resolve) => requestAnimationFrame(resolve));

    const topCommentHeadingEl = document.querySelector('.top-comment-heading-bar');
    const target = topCommentHeadingEl ?? commentSectionEl;
    if (!target) return;

    const top = target.getBoundingClientRect().top + window.scrollY - 12;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  async function refreshCommentsFromToolbar() {
    await comments();
    await scrollToCommentSectionStartAfterRender();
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
    } catch {
      alarmCount.set(0);
    }
  }

  /** 아래 목록만 갱신한 결과. 다른 글로 옮기거나 load가 다시 돌면 버린다. */
  let refreshedList = $state.raw(/** @type {Record<string, any> | null} */ (null));
  const listData = $derived(refreshedList ? { ...data, ...refreshedList } : data);
  let listRequestNo = 0;

  $effect.pre(() => {
    void data;
    listRequestNo += 1;
    refreshedList = null;
  });

  async function refreshBoardList() {
    const requestNo = ++listRequestNo;
    try {
      const response = await fetch(
        `/api/board/${boardId}/list?page=${Number(listData.pageNo) || 1}`,
        { headers: { Accept: 'application/json' } }
      );
      if (!response.ok) return;
      const body = await response.json();
      // 늦게 온 응답과 빈 목록(DB 일시 장애)은 화면의 목록을 지우지 않는다
      if (requestNo !== listRequestNo || !body.articles?.length) return;
      refreshedList = { ...body, listLoadDegraded: undefined };
    } catch {
      // 목록은 보조 정보라 실패해도 그대로 둔다
    }
  }

  /** 새 알림이 오면(뱃지 숫자가 늘면) 아래 목록도 같이 갱신한다 */
  let lastAlarmCount = /** @type {number | null} */ (null);
  $effect(() => {
    const count = $alarmCount;
    if (count !== null && lastAlarmCount !== null && count > lastAlarmCount) {
      untrack(() => void refreshBoardList());
    }
    lastAlarmCount = count;
  });

  async function list() {
    const currentPageNo = Number(pageNo) || 1;

    // The root layout preserves the current vertical position through navigation, animates
    // to the top after the list renders, and applies a hard fallback for older browsers.
    await goto(resolve(/** @type {any} */ (boardListPath(boardId, currentPageNo))), {
      replace: true,
      reset: false
    });
    if (browser) {
      window.dispatchEvent(new CustomEvent('dgst:normalize-mobile-layout-width'));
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

  /** @param {string} currentUrl @param {File | null} file */
  function replaceAttachmentObjectUrl(currentUrl, file) {
    if (currentUrl.startsWith('blob:')) window.URL.revokeObjectURL(currentUrl);
    return file ? window.URL.createObjectURL(file) : '';
  }

  /** @param {'reply' | 'comment'} target */
  function getCommentImageTarget(target) {
    return target === 'reply' ? reCommentImage : commentImage;
  }

  /**
   * @param {'reply' | 'comment'} target
   * @param {File | null} file
   */
  function setCommentImageTarget(target, file) {
    if (target === 'reply') {
      reCommentImage = file;
    } else {
      commentImage = file;
    }
  }

  /** @param {File} file */
  function hasAttachmentExtension(file) {
    return /\.[^./\\]+$/.test(file.name);
  }

  /** @param {File | null} file @param {HTMLInputElement | null} [input] */
  function rejectAttachmentWithoutExtension(file, input = null) {
    if (!file || hasAttachmentExtension(file)) return false;
    if (input) input.value = '';
    void toast('확장자가 있는 이미지·영상·음성·PDF 파일만 첨부할 수 있습니다.', 'error');
    return true;
  }

  /** @param {'comment' | 'reply' | 'edit'} target @param {string} url */
  function appendCommentAudio(target, url) {
    const audioHtml = `<audio src="${escapeHtml(url)}" controls style="max-width: 100%; width: 100%; display: block; margin: 0.5em 0;"></audio>`;
    if (target === 'reply') {
      reCommentContent = `${reCommentContent.trim() ? `${reCommentContent.trim()}\n` : ''}${audioHtml}`;
      return;
    }
    if (target === 'edit') {
      editCommentContent = `${editCommentContent.trim() ? `${editCommentContent.trim()}\n` : ''}${audioHtml}`;
      return;
    }
    commentContent = `${commentContent.trim() ? `${commentContent.trim()}\n` : ''}${audioHtml}`;
  }

  /** @param {File} file @param {'comment' | 'reply' | 'edit'} target */
  async function uploadCommentAudioFile(file, target = 'comment') {
    commentLoadingMessage = '음성을 업로드 중입니다...';
    commentLoading = true;

    try {
      const formData = new FormData();
      formData.append('upload', file);
      const response = await fetch('/board/upload', {
        method: 'POST',
        body: formData,
        credentials: 'include'
      });

      if (!response.ok) throw new Error(`Audio upload failed: ${response.status}`);
      const body = await response.json();
      const url = body?.url;
      if (typeof url !== 'string') throw new Error('Audio upload response has no url');
      appendCommentAudio(target, url);
    } catch (error) {
      console.error('댓글 음성 업로드 실패:', error);
      toast('음성 업로드에 실패했습니다.', 'error');
    } finally {
      commentLoading = false;
    }
  }

  let lastCommentImagePasteTime = 0;

  /**
   * @param {ClipboardEvent | InputEvent | Event} event
   * @param {HTMLImageElement} el
   * @param {'reply' | 'comment'} [target='comment']
   */
  async function preview(event, el, target = 'comment') {
    if (event.type === 'paste' || event.type === 'beforeinput') {
      if (!isAttachmentPasteEvent(/** @type {ClipboardEvent | InputEvent} */ (event))) return;
      const syncData = readPasteData(/** @type {ClipboardEvent | InputEvent} */ (event));
      let file = syncData.files[0] ?? null;

      if (!file) {
        if (syncData.text.trim()) return;

        if (Date.now() - lastCommentImagePasteTime < 600) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        lastCommentImagePasteTime = Date.now();

        const clipboardFiles = await readClipboardImageFiles();
        file = clipboardFiles[0] ?? null;
      } else {
        lastCommentImagePasteTime = Date.now();
        event.preventDefault();
      }

      if (!file) return;
      if (rejectAttachmentWithoutExtension(file)) return;

      if (file.type.startsWith('image') || file.type.startsWith('video') || isPdfAttachment(file)) {
        setCommentImageTarget(target, file);
      } else if (file.type.startsWith('audio')) {
        await uploadCommentAudioFile(file, target);
        return;
      } else return;
    } else {
      const file = /** @type {HTMLInputElement} */ (event.target).files?.[0] ?? null;

      if (rejectAttachmentWithoutExtension(file, /** @type {HTMLInputElement} */ (event.target)))
        return;

      if (file?.type.startsWith('audio')) {
        await uploadCommentAudioFile(file, target);
        return;
      }
      setCommentImageTarget(target, file);
    }

    const selectedImage = getCommentImageTarget(target);
    if (selectedImage && (isVideoAttachment(selectedImage) || isPdfAttachment(selectedImage))) {
      if (target === 'reply') {
        reCommentVideoPreviewUrl = replaceAttachmentObjectUrl(
          reCommentVideoPreviewUrl,
          selectedImage
        );
      } else {
        commentVideoPreviewUrl = replaceAttachmentObjectUrl(commentVideoPreviewUrl, selectedImage);
      }
      el.src = '';
      el.classList.add('d-none');
      return;
    }

    if (target === 'reply') {
      reCommentVideoPreviewUrl = replaceAttachmentObjectUrl(reCommentVideoPreviewUrl, null);
    } else {
      commentVideoPreviewUrl = replaceAttachmentObjectUrl(commentVideoPreviewUrl, null);
    }
    if (selectedImage) {
      el.src = window.URL.createObjectURL(selectedImage);
    }

    el.onload = async (evt) => {
      commentLoadingMessage = '이미지를 업로드 중입니다...';
      commentLoading = true;

      //console.log('commentImage.type', commentImage.type)

      const currentImage = getCommentImageTarget(target);
      if (
        currentImage &&
        !currentImage.type.endsWith('gif') &&
        !currentImage.type.endsWith('webp')
      ) {
        const fileSizeMB = currentImage.size / (1024 * 1024);
        // 1MB 이하는 변환하지 않고 원본 유지
        if (fileSizeMB > 1) {
          const plan = resolveClientImageCompressionPlan({
            width: el.naturalWidth,
            height: el.naturalHeight,
            fileSizeBytes: currentImage.size,
            maxWidthOrHeight: 800,
            minPreservedWidth: 800
          });
          if (plan.action === 'compress') {
            try {
              const webp = await imageCompression(currentImage, {
                maxSizeMB: 10,
                maxWidthOrHeight: plan.maxWidthOrHeight,
                useWebWorker: true,
                fileType: 'image/webp',
                initialQuality: 0.85
              });
              setCommentImageTarget(target, createWebpUploadFile(webp, currentImage.name));
            } catch (error) {
              console.error('[browser-image-compression] 댓글 이미지 변환 실패:', error);
              // 변환 실패 시 원본 사용
            }
          }
        } else {
          console.log(
            '[browser-image-compression] 1MB 이하 댓글 이미지는 원본 유지:',
            fileSizeMB.toFixed(2),
            'MB'
          );
        }
      }

      // WebP 변환 시 이미 회전이 적용됨

      applyAttachmentImageMaxHeight(el);
      el.classList.remove('d-none');

      commentLoading = false;
    };
  }

  /** @param {Event} evt */
  function handleCommentImageChange(evt) {
    if (previewEl) void preview(evt, previewEl);
  }

  /** @param {ClipboardEvent | InputEvent} evt */
  function handleCommentPaste(evt) {
    if (previewEl) void preview(evt, previewEl);
  }

  /** @param {Event} evt */
  function handleReplyImageChange(evt) {
    if (rePreviewEl) void preview(evt, rePreviewEl, 'reply');
  }

  /** @param {ClipboardEvent | InputEvent} evt */
  function handleReplyPaste(evt) {
    if (rePreviewEl) void preview(evt, rePreviewEl, 'reply');
  }

  let reCommentDiv = $state(/** @type {HTMLDivElement | null} */ (null));
  let reCommentContent = $state('');
  let reCommentImage = $state(/** @type {File | null} */ (null));
  let reCommentVideoPreviewUrl = $state('');
  /** @type {HTMLImageElement | null} */
  let rePreviewEl = $state(null);
  /** @type {HTMLInputElement | null} */
  let reCommentImageEl = $state(null);
  /** @type {HTMLTextAreaElement | null} */
  let reCommentTextareaEl = $state(null);

  /** @type {HTMLDivElement | HTMLSpanElement | null} */
  let commentDiv = $state(/** @type {HTMLDivElement | HTMLSpanElement | null} */ (null));
  let commentContent = $state('');
  let commentImage = $state(/** @type {File | null} */ (null));
  let commentVideoPreviewUrl = $state('');
  /** @type {HTMLImageElement | null} */
  let previewEl = $state(null);
  /** @type {HTMLInputElement | null} */
  let commentImageEl = $state(null);

  let commentLoading = $state(false);
  let commentLoadingMessage = $state('댓글 저장 중...');
  let commentAudioRecordingTarget = $state(
    /** @type {'comment' | 'reply' | 'edit' | null} */ (null)
  );
  /** @type {MediaRecorder | null} */
  let commentAudioRecorder = null;
  /** @type {Blob[]} */
  let commentAudioChunks = [];
  /** @type {MediaStream | null} */
  let commentAudioStream = null;

  // 댓글 수정 관련 상태
  let editingCommentId = $state('');
  let editCommentContent = $state('');
  let editCommentImage = $state(/** @type {File | null} */ (null));
  let editCommentVideoPreviewUrl = $state('');
  let editExistingAttachment = $state('');
  let editCommentRemoveImage = $state(false);
  /** @type {HTMLImageElement | null} */
  let editPreviewEl = $state(null);
  /** @type {HTMLInputElement | null} */
  let editCommentImageEl = $state(null);

  /** @param {string | undefined} [parentCommentId] */
  async function writeComment(parentCommentId) {
    if (commentLoading) {
      return;
    }

    const content = parentCommentId
      ? (reCommentTextareaEl?.value ?? reCommentContent).trim()
      : commentContent.trim();

    if (!content) {
      toast('내용을 입력하세요', 'warning');
      return;
    }

    const hasImage = parentCommentId ? Boolean(reCommentImage) : Boolean(commentImage);
    commentLoadingMessage = hasImage ? '이미지를 업로드 중입니다...' : '댓글 저장 중...';
    commentLoading = true;

    try {
      const formData = new FormData();

      if (!parentCommentId) {
        formData.append('content', content);
        if (commentImage) formData.append('image', commentImage);
      } else {
        formData.append('content', content);
        formData.append('parentCommentId', parentCommentId);
        if (reCommentImage) formData.append('image', reCommentImage);
      }

      const res = await fetch(`/board/${boardId}/${articleId}/comment`, {
        method: 'POST',
        body: formData
      });

      if (res.status !== 201) {
        let message = '저장 중 오류가 발생했습니다.';
        try {
          const body = await res.json();
          if (body?.message) message = body.message;
        } catch {
          /* empty */
        }
        toast(message, 'error');
        return;
      }

      let createdCommentBody = /** @type {{ id?: string } | null} */ (null);
      try {
        createdCommentBody = await res.json();
      } catch {
        /* empty */
      }
      const createdCommentId = createdCommentBody?.id;

      commentContent = '';
      commentImage = null;
      commentVideoPreviewUrl = replaceAttachmentObjectUrl(commentVideoPreviewUrl, null);
      if (commentImageEl) commentImageEl.value = '';
      if (previewEl) {
        previewEl.src = '';
        previewEl.classList.add('d-none');
      }

      visibleReply = '';
      reCommentContent = '';
      if (parentCommentId) {
        reCommentImage = null;
        reCommentVideoPreviewUrl = replaceAttachmentObjectUrl(reCommentVideoPreviewUrl, null);
        if (reCommentImageEl) reCommentImageEl.value = '';
        if (rePreviewEl) {
          rePreviewEl.src = '';
          rePreviewEl.classList.add('d-none');
        }
      }

      toast('저장 되었습니다.', 'success');
      await comments();
      scrollToCreatedComment(createdCommentId);
      await refreshUnreadAlarmCount();
    } catch (error) {
      console.error('❌ 댓글 저장 실패:', error);
      toast(error instanceof Error ? error.message : '저장 중 오류가 발생했습니다.', 'error');
    } finally {
      commentLoading = false;
    }
  }

  /** @param {string} commentId */
  async function deleteComment(commentId) {
    const result = await swalFire({
      title: '삭제 하시겠습니까?',
      text: '삭제 하시겠습니까?',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#3085d6',
      cancelButtonColor: '#d33',
      confirmButtonText: '삭제'
    });

    if (result.isConfirmed) {
      commentLoadingMessage = '댓글 삭제 중...';
      commentLoading = true;

      fetch(`/board/${boardId}/${articleId}/comment`, {
        method: 'DELETE',
        body: JSON.stringify({ commentId })
      })
        .then(async (res) => {
          if (res.status !== 200) {
            const { message } = await res.json();
            await toast(message, 'error');
            return;
          }

          const _message = await res.text();

          await toast(_message || '삭제 되었습니다.', 'success');

          commentLoading = false;
          comments();
        })
        .catch(async (err) => {
          console.error(err);

          await toast(err.message ?? '삭제 중 오류가 발생했습니다.', 'error');
        })
        .finally(() => {
          commentLoading = false;
        });
    }
  }

  // 댓글 수정 시작
  /** @param {{ id?: string; _id?: string; content: string; image?: string }} comment */
  function startEditComment(comment) {
    editingCommentId = commentKey(comment);
    editCommentContent = comment.content;
    editCommentImage = null;
    editCommentRemoveImage = false;
    editExistingAttachment = comment.image ?? '';
    editCommentVideoPreviewUrl =
      isVideoAttachment(comment.image) || isPdfAttachment(comment.image)
        ? (comment.image ?? '')
        : '';

    // DOM이 업데이트된 후 미리보기 설정
    setTimeout(() => {
      if (editPreviewEl) {
        if (comment.image && !isVideoAttachment(comment.image) && !isPdfAttachment(comment.image)) {
          editPreviewEl.src = comment.image;
          editPreviewEl.classList.remove('d-none');
        } else {
          editPreviewEl.src = '';
          editPreviewEl.classList.add('d-none');
        }
      }
    }, 0);
  }

  // 댓글 수정 취소
  function cancelEditComment() {
    editingCommentId = '';
    editCommentContent = '';
    editCommentImage = null;
    editCommentRemoveImage = false;
    editExistingAttachment = '';
    editCommentVideoPreviewUrl = replaceAttachmentObjectUrl(editCommentVideoPreviewUrl, null);
    if (editCommentImageEl) editCommentImageEl.value = '';
    if (editPreviewEl) {
      editPreviewEl.src = '';
      editPreviewEl.classList.add('d-none');
    }
  }

  function stopCommentAudioStream() {
    commentAudioStream?.getTracks().forEach((track) => track.stop());
    commentAudioStream = null;
  }

  function getCommentAudioMimeType() {
    if (typeof MediaRecorder === 'undefined') return 'audio/webm';
    if (MediaRecorder.isTypeSupported?.('audio/webm;codecs=opus')) return 'audio/webm;codecs=opus';
    if (MediaRecorder.isTypeSupported?.('audio/mp4')) return 'audio/mp4';
    return 'audio/webm';
  }

  /** @param {string} mimeType */
  function getCommentAudioExtension(mimeType) {
    return mimeType.includes('mp4') ? 'm4a' : 'webm';
  }

  /** @param {'comment' | 'reply' | 'edit'} target */
  async function startCommentAudioRecording(target) {
    if (commentAudioRecorder) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      toast('이 브라우저에서는 음성 녹음을 사용할 수 없습니다.', 'error');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = getCommentAudioMimeType();
      const recorder = new MediaRecorder(stream);
      commentAudioChunks = [];
      commentAudioStream = stream;
      commentAudioRecorder = recorder;
      commentAudioRecordingTarget = target;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) commentAudioChunks.push(event.data);
      };

      recorder.onstop = () => {
        const recordedType = recorder.mimeType || mimeType;
        const blob = new Blob(commentAudioChunks, { type: recordedType });
        const uploadTarget = commentAudioRecordingTarget ?? target;
        commentAudioChunks = [];
        commentAudioRecorder = null;
        commentAudioRecordingTarget = null;
        stopCommentAudioStream();

        if (blob.size <= 0) return;
        const extension = getCommentAudioExtension(recordedType);
        const file = new File([blob], `comment-recorded-audio-${Date.now()}.${extension}`, {
          type: recordedType
        });
        void uploadCommentAudioFile(file, uploadTarget);
      };

      recorder.start();
      commentLoadingMessage = '음성 녹음 중...';
    } catch (error) {
      console.error('댓글 음성 녹음 실패:', error);
      commentAudioRecorder = null;
      commentAudioRecordingTarget = null;
      stopCommentAudioStream();
      toast('마이크 권한을 확인한 뒤 다시 시도해 주세요.', 'error');
    }
  }

  function stopCommentAudioRecording() {
    commentAudioRecorder?.stop();
  }

  /** @param {'comment' | 'reply' | 'edit'} target */
  function toggleCommentAudioRecording(target) {
    if (commentAudioRecorder && commentAudioRecordingTarget === target) {
      stopCommentAudioRecording();
      return;
    }
    if (commentAudioRecorder) return;
    void startCommentAudioRecording(target);
  }

  // 댓글 수정 저장
  async function saveEditComment() {
    // 중복 클릭 방지
    if (commentLoading) {
      console.log('⚠️ 이미 댓글 수정 저장 중입니다.');
      return;
    }

    if (!editCommentContent.trim()) {
      toast('내용을 입력하세요', 'warning');
      return;
    }

    commentLoadingMessage = editCommentImage ? '이미지를 업로드 중입니다...' : '댓글 저장 중...';
    commentLoading = true;

    const formData = new FormData();
    formData.append('content', editCommentContent);
    formData.append('commentId', editingCommentId);
    if (editCommentRemoveImage) {
      formData.append('removeImage', 'true');
    }

    // 새 이미지가 있으면 추가, 없으면 기존 이미지 유지
    if (editCommentImage) {
      formData.append('image', editCommentImage);
    }

    try {
      const response = await fetch(`/board/${boardId}/${articleId}/comment`, {
        method: 'PUT',
        body: formData
      });

      if (response.status !== 200) {
        const { message } = await response.json();
        toast(message || '댓글 수정 중 오류가 발생했습니다.', 'error');
        return;
      }

      toast('댓글이 수정되었습니다.', 'success');

      const editedCommentId = editingCommentId;
      cancelEditComment();
      await comments();
      scrollToCreatedComment(editedCommentId);
    } catch (error) {
      console.error('댓글 수정 실패:', error);

      toast('댓글 수정 중 오류가 발생했습니다.', 'error');
    } finally {
      commentLoading = false;
    }
  }

  // 댓글 이미지 삭제
  function removeEditCommentImage() {
    editCommentImage = null;
    editCommentRemoveImage = true;
    editExistingAttachment = '';
    editCommentVideoPreviewUrl = replaceAttachmentObjectUrl(editCommentVideoPreviewUrl, null);
    if (editCommentImageEl) editCommentImageEl.value = '';
    if (editPreviewEl) {
      editPreviewEl.src = '';
      editPreviewEl.classList.add('d-none');
    }
  }

  let lastEditCommentImagePasteTime = 0;

  // 댓글 이미지 미리보기
  /**
   * @param {ClipboardEvent | InputEvent | Event} event
   * @param {HTMLImageElement} el
   */
  async function previewEditImage(event, el) {
    if (event.type === 'paste' || event.type === 'beforeinput') {
      if (!isAttachmentPasteEvent(/** @type {ClipboardEvent | InputEvent} */ (event))) return;
      const syncData = readPasteData(/** @type {ClipboardEvent | InputEvent} */ (event));
      let file = syncData.files[0] ?? null;

      if (!file) {
        if (syncData.text.trim()) return;

        if (Date.now() - lastEditCommentImagePasteTime < 600) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        lastEditCommentImagePasteTime = Date.now();

        const clipboardFiles = await readClipboardImageFiles();
        file = clipboardFiles[0] ?? null;
      } else {
        lastEditCommentImagePasteTime = Date.now();
        event.preventDefault();
      }

      if (!file) return;
      if (rejectAttachmentWithoutExtension(file)) return;
      if (file.type.startsWith('image') || file.type.startsWith('video') || isPdfAttachment(file)) {
        editCommentImage = file;
        editCommentRemoveImage = false;
      } else if (file.type.startsWith('audio')) {
        void uploadCommentAudioFile(file, 'edit');
        return;
      } else return;
    } else {
      const input = /** @type {HTMLInputElement | null} */ (event.target);
      const file = input?.files?.[0] ?? null;
      if (rejectAttachmentWithoutExtension(file, input)) return;
      if (file?.type.startsWith('audio')) {
        void uploadCommentAudioFile(file, 'edit');
        return;
      }
      editCommentImage = file;
      if (editCommentImage) {
        editCommentRemoveImage = false;
      }
    }

    if (
      editCommentImage &&
      (isVideoAttachment(editCommentImage) || isPdfAttachment(editCommentImage))
    ) {
      editCommentVideoPreviewUrl = replaceAttachmentObjectUrl(
        editCommentVideoPreviewUrl,
        editCommentImage
      );
      editExistingAttachment = '';
      el.src = '';
      el.classList.add('d-none');
      return;
    }

    editCommentVideoPreviewUrl = replaceAttachmentObjectUrl(editCommentVideoPreviewUrl, null);
    if (editCommentImage) {
      el.src = window.URL.createObjectURL(editCommentImage);
    }

    el.onload = async () => {
      commentLoadingMessage = '이미지를 업로드 중입니다...';
      commentLoading = true;

      try {
        if (
          editCommentImage &&
          !editCommentImage.type.endsWith('gif') &&
          !editCommentImage.type.endsWith('webp')
        ) {
          const fileSizeMB = editCommentImage.size / (1024 * 1024);
          // 1MB 이하는 변환하지 않고 원본 유지
          if (fileSizeMB > 1) {
            const plan = resolveClientImageCompressionPlan({
              width: el.naturalWidth,
              height: el.naturalHeight,
              fileSizeBytes: editCommentImage.size,
              maxWidthOrHeight: 800,
              minPreservedWidth: 800
            });
            if (plan.action === 'compress') {
              try {
                const webp = await imageCompression(editCommentImage, {
                  maxSizeMB: 10,
                  maxWidthOrHeight: plan.maxWidthOrHeight,
                  useWebWorker: true,
                  fileType: 'image/webp',
                  initialQuality: 0.85
                });
                editCommentImage = createWebpUploadFile(webp, editCommentImage.name);
              } catch (error) {
                console.error('[browser-image-compression] 댓글 이미지 변환 실패:', error);
                // 변환 실패 시 원본 사용
              }
            }
          } else {
            console.log(
              '[browser-image-compression] 1MB 이하 댓글 이미지는 원본 유지:',
              fileSizeMB.toFixed(2),
              'MB'
            );
          }
        }

        // WebP 변환 시 이미 회전이 적용됨

        applyAttachmentImageMaxHeight(el);
        el.classList.remove('d-none');
      } finally {
        commentLoading = false;
      }
    };
  }

  /** @param {Event} evt */
  function handleEditImageChange(evt) {
    if (editPreviewEl) previewEditImage(evt, editPreviewEl);
  }

  /** @param {ClipboardEvent | InputEvent} evt */
  function handleEditPaste(evt) {
    if (editPreviewEl) void previewEditImage(evt, editPreviewEl);
  }

  /** @param {string} articleId */
  async function remove(articleId) {
    const result = await swalFire({
      icon: 'warning',
      title: '삭제 하시겠습니까?',
      text: '삭제 하시겠습니까?',
      showCancelButton: true,
      confirmButtonColor: '#3085d6',
      cancelButtonColor: '#d33',
      confirmButtonText: '삭제'
    });

    if (!result.isConfirmed) return;

    try {
      const res = await fetch(`/board/${boardId}/${articleId}/delete`, {
        method: 'DELETE',
        body: JSON.stringify({ articleId })
      });

      if (res.status !== 200) {
        const { message } = await res.json();
        await toast(message, 'error');
        return;
      }

      await toast('삭제되었습니다', 'success');
      list();
    } catch (err) {
      console.error(err);
      await toast(err instanceof Error ? err.message : '삭제 중 오류가 발생했습니다.', 'error');
    }
  }

  /** @param {string} articleId */
  function edit(articleId) {
    goto(resolve(`board/${boardId}/write/${articleId}`));
  }

  /** @param {Event} e */
  function handleAttachmentImageLoad(e) {
    const img = /** @type {HTMLImageElement | null} */ (e.currentTarget);
    if (img) applyAttachmentImageMaxHeight(img);
  }

  function write() {
    goto(resolve(`board/${boardId}/write`));
  }

  /**
   * page 이동
   * @param pageNo {number}
   */
  function gopage(pageNo) {
    goto(resolve(`board/${boardId}/${pageNo}?v=${new Date().getSeconds()}`), {
      refreshAll: true
    });
  }

  /** OG 카드 썸네일 등 레이아웃 고정 이미지는 제외 */
  /** @param {unknown} img */
  function isBoardAttachmentImage(img) {
    return img instanceof HTMLImageElement && shouldApplyAttachmentImageSizing(img);
  }

  /**
   * @param {HTMLImageElement} img
   */
  function applyAttachmentImageMaxHeight(img) {
    if (!isBoardAttachmentImage(img)) return;
    applyAttachmentImageSizing(img.style, img);
    img.dataset.attachmentImage = 'true';
    img.style.cursor = 'zoom-in';
    if (img.dataset.viewerBound !== 'true') {
      img.dataset.viewerBound = 'true';
      img.addEventListener('click', () => openAttachmentImageViewer(img));
    }
  }

  /**
   * @param {ParentNode} [root]
   */
  function applyAttachmentImagesIn(root = document) {
    root.querySelectorAll('.article-content img, .comment-section img').forEach((img) => {
      if (!(img instanceof HTMLImageElement)) return;
      if (img.complete && img.naturalWidth > 0) {
        applyAttachmentImageMaxHeight(img);
      } else {
        img.addEventListener('load', () => applyAttachmentImageMaxHeight(img), { once: true });
      }
    });
  }

  /**
   * Swal toast 메시지 표시
   * @param {string} message - 표시할 메시지
   * @param {string} type - 메시지 타입 ('success', 'error', 'warning', 'info', 'primary')
   */
  /**
   * @param {string} message
   * @param {'success' | 'error' | 'danger' | 'warning' | 'info' | 'primary'} [type='primary']
   */
  async function toast(message, type = 'primary') {
    // type을 Swal icon으로 매핑
    /** @type {Record<'success' | 'error' | 'danger' | 'warning' | 'info' | 'primary', 'success' | 'error' | 'warning' | 'info'>} */
    const iconMap = {
      success: 'success',
      error: 'error',
      danger: 'error',
      warning: 'warning',
      info: 'info',
      primary: 'success' // 기본값은 success
    };

    const icon = iconMap[type] || 'success';

    if (type === 'error') {
      // error 타입은 일반 모달로 표시
      return await swalFire({
        icon: 'error',
        title: message,
        confirmButtonColor: '#3085d6',
        confirmButtonText: '확인'
      });
    } else {
      // 그 외 타입은 toast로 표시
      return await swalFire({
        icon,
        title: message,
        toast: true,
        timer: 1000,
        timerProgressBar: true,
        showConfirmButton: false,
        position: 'center'
      });
    }
  }

  /** 게시글 열람 시 알림 읽음 + 헤더 뱃지 갱신 (SSR blocking 제거) */
  $effect(() => {
    if (!browser || !articleId || !data.session?.user?.email) return;

    let cancelled = false;

    fetch('/api/alarm/mark-read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ articleId, alarmId: alarmId || undefined })
    })
      .then((res) => (res.ok ? res.json() : { count: 0 }))
      .then((body) => {
        if (!cancelled) alarmCount.set(body.count ?? 0);
      })
      .catch(() => {
        if (!cancelled) alarmCount.set(0);
      });

    return () => {
      cancelled = true;
    };
  });

  let visibleReply = $state('');

  /** @param {{ id?: string; _id?: string }} comment */
  function commentKey(comment) {
    return comment.id ?? comment._id ?? '';
  }

  /** @param {{ id?: string; _id?: string }} comment */
  function openReply(comment) {
    const id = commentKey(comment);
    visibleReply = visibleReply === id ? '' : id;
    reCommentContent = '';
    reCommentImage = null;
    reCommentVideoPreviewUrl = replaceAttachmentObjectUrl(reCommentVideoPreviewUrl, null);
    if (reCommentImageEl) reCommentImageEl.value = '';
    if (rePreviewEl) {
      rePreviewEl.src = '';
      rePreviewEl.classList.add('d-none');
    }
  }

  // 댓글 데이터를 $state로 관리
  let commentData = $state(/** @type {Array<any>} */ ([]));
  let initialCommentLoading = $state(true);
  let articleLike = $state(0);
  let articleLiked = $state(false);

  $effect.pre(() => {
    commentData = article?.comments ?? [];
    articleLike = article?.like ?? 0;
    articleLiked = article?.liked ?? false;
  });

  $effect(() => {
    console.log('🔄 게시글 상세 페이지 - articleId:', articleId);
    console.log('📝 게시글:', article?.title);
    console.log('💬 댓글 수:', article?.comments?.length);
  });

  $effect(() => {
    if (!browser || !imageViewerOpen) return;

    const scrollY = window.scrollY;
    const root = document.documentElement;
    const previousRootOverflow = root.style.overflow;
    const previousOverflow = document.body.style.overflow;
    const previousPosition = document.body.style.position;
    const previousTop = document.body.style.top;
    const previousWidth = document.body.style.width;

    /** @param {KeyboardEvent} event */
    const handleKeydown = (event) => {
      if (event.key === 'Escape') {
        closeImageViewer();
      }
    };

    const handleResize = () => {
      const nextMinScale = computeFitScale(
        {
          naturalWidth: imageViewerNaturalWidth,
          naturalHeight: imageViewerNaturalHeight
        },
        window.innerWidth,
        window.innerHeight
      );
      imageViewerMinScale = nextMinScale;
      imageViewerScale = clampViewerScale(imageViewerScale, nextMinScale, VIEWER_MAX_SCALE);
    };

    root.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${scrollY}px`;
    document.body.style.width = '100%';
    window.addEventListener('keydown', handleKeydown);
    window.addEventListener('resize', handleResize);

    return () => {
      root.style.overflow = previousRootOverflow;
      document.body.style.overflow = previousOverflow;
      document.body.style.position = previousPosition;
      document.body.style.top = previousTop;
      document.body.style.width = previousWidth;
      window.scrollTo(0, scrollY);
      window.removeEventListener('keydown', handleKeydown);
      window.removeEventListener('resize', handleResize);
    };
  });

  // 댓글 내용에서 URL 추출하는 함수
  /** @param {string} text */
  function extractUrls(text) {
    const urlRegex =
      /https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b(?:[-a-zA-Z0-9()@:%_\+.~#?&\/=]*)/g;
    return text.match(urlRegex) || [];
  }

  // 게시물 내용에서 URL 추출하는 함수
  /** @param {string} htmlContent */
  function extractUrlsFromArticle(htmlContent) {
    // HTML 태그를 제거하고 텍스트만 추출
    const textContent = htmlContent.replace(/<[^>]*>/g, '');
    const urls = extractUrls(textContent);
    console.log('게시물에서 추출된 URLs:', urls);
    return urls;
  }

  // 게시물 내용을 처리하는 함수 (URL 제거하고 HTML 정리)
  /** @param {string} htmlContent */
  function processArticleContent(htmlContent) {
    // sanitize-html 설정에서 인스타그램 임베드 허용
    return sanitizeHtml(htmlContent, {
      allowedTags: [
        'p',
        'br',
        'strong',
        'em',
        'u',
        's',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'ul',
        'ol',
        'li',
        'blockquote',
        'a',
        'img',
        'video',
        'audio',
        'iframe',
        'div',
        'span',
        'pre',
        'code'
      ],
      allowedAttributes: {
        blockquote: ['class', 'data-instgrm-permalink', 'style'],
        iframe: [
          'src',
          'width',
          'height',
          'class',
          'frameborder',
          'allow',
          'allowfullscreen',
          'style',
          'position',
          'loading',
          'data-yt-summary',
          'data-yt-duration'
        ],
        video: ['src', 'controls', 'style', 'width', 'height'],
        audio: ['src', 'controls', 'style'],
        a: ['href', 'target', 'rel'],
        img: ['src', 'alt', 'width', 'height', 'style', 'loading', 'decoding', 'fetchpriority'],
        div: ['class', 'style', 'position'],
        span: ['style', 'class'],
        pre: ['class'],
        code: ['class']
      },
      transformTags: {
        img: /** @type {(tagName: string, attribs: Record<string, string>) => { tagName: string, attribs: Record<string, string> }} */ (
          (() => {
            let articleImgIndex = 0;
            return (tagName, attribs) => {
              const index = articleImgIndex++;
              const priority =
                index < 2
                  ? { decoding: 'async', loading: 'eager', fetchpriority: 'high' }
                  : { decoding: 'async' };
              return {
                tagName,
                attribs: { ...attribs, ...priority }
              };
            };
          })()
        ),
        iframe:
          /** @type {(tagName: string, attribs: Record<string, string>) => { tagName: string, attribs: Record<string, string> }} */ (
            (tagName, attribs) => ({
              tagName,
              attribs: { loading: 'lazy', ...attribs }
            })
          )
      },
      allowedStyles: {
        '*': {
          'text-align': [/^left$/, /^right$/, /^center$/, /^justify$/],
          color: [
            /^#(?:[0-9a-fA-F]{3,4}){1,2}$/,
            /^rgb\(/,
            /^rgba\(/,
            /^hsl\(/,
            /^hsla\(/,
            /^[a-z]+$/
          ],
          'background-color': [
            /^#(?:[0-9a-fA-F]{3,4}){1,2}$/,
            /^rgb\(/,
            /^rgba\(/,
            /^hsl\(/,
            /^hsla\(/,
            /^[a-z]+$/
          ],
          'font-size': [/^\d+(?:px|em|rem|%)$/],
          width: [/^\d+(?:px|em|rem|%)$/],
          height: [/^\d+(?:px|em|rem|%)$/],
          'max-width': [/^\d+(?:px|em|rem|%)$/],
          'aspect-ratio': [/.*/],
          margin: [/.*/],
          display: [/.*/],
          position: [/.*/],
          top: [/.*/],
          left: [/.*/],
          'padding-bottom': [/.*/]
        }
      }
    });
  }

  /** 게시글 본문은 저장 시 정화되고, 표시 전 `processArticleContent()`로 한 번 더 정화한다. */
  /** @param {string} content */
  function getTrustedArticleBodyHtml(content) {
    return linkifyPlainUrls(
      processArticleContent(
        repairOgCardHtmlEntities(content.replace(/<p>\s*<br\s*\/?>(\s|\u00A0)*<\/p>/g, '<br>'))
      )
    );
  }

  /** 댓글 렌더러는 markdown/embed 변환 후 sanitize-html을 거친 문자열만 반환한다. */
  /** @param {string | null | undefined} content */
  function getTrustedCommentHtml(content) {
    if (!embeder) return null;
    return embeder.viewComment(String(content ?? ''));
  }

  onMount(async () => {
    const moduleContext = {
      pathname: page.url.pathname,
      routeId: page.route.id ?? undefined,
      component: 'board-article'
    };
    embeder = await loadOptionalClientModule(() => import('#lib/util/embeder.js'), {
      ...moduleContext,
      importTarget: '#lib/util/embeder.js',
      operation: 'load-comment-renderer'
    });
    await tick();
    initialCommentLoading = false;

    // 인스타그램 임베드 처리
    setTimeout(() => {
      console.log('인스타그램 임베드 확인:', document.querySelector('blockquote.instagram-media'));
      if (document.querySelector('blockquote.instagram-media')) {
        console.log('인스타그램 임베드 처리 시작');
        if (typeof instgrm !== 'undefined' && instgrm.Embeds) {
          instgrm.Embeds.process();
          console.log('인스타그램 임베드 처리 완료');
        } else {
          console.log('instgrm 객체를 찾을 수 없음');
        }
      }
    }, 1000);

    // 추가로 3초 후에도 다시 시도
    setTimeout(() => {
      if (document.querySelector('blockquote.instagram-media')) {
        console.log('인스타그램 임베드 재처리 시도');
        if (typeof instgrm !== 'undefined' && instgrm.Embeds) {
          instgrm.Embeds.process();
        }
      }
    }, 3000);

    console.log('url', page.url);

    const hash = page.url.searchParams.get('a');

    if (hash) {
      const el = document.querySelector(`#${hash}`);
      setTimeout(
        () => el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }),
        500
      );
    }

    // Quill ql-syntax 코드 하이라이트 적용 (PrismJS)
    setTimeout(async () => {
      if (typeof document !== 'undefined') {
        if (!document.querySelector('.ql-syntax')) return;
        const prismModule = await loadOptionalClientModule(() => import('prismjs'), {
          ...moduleContext,
          importTarget: 'prismjs',
          operation: 'load-code-highlighter'
        });
        if (!prismModule) return;
        const { default: Prism } = prismModule;
        /** @type {any} */ (globalThis).Prism = Prism;
        /** @type {any} */ (window).Prism = Prism;
        // Keep dependencies ordered; Vite needs literal import paths.
        const grammars = [
          {
            target: 'prismjs/components/prism-clike.js',
            // @ts-ignore prism component side-effect imports
            load: () => import('prismjs/components/prism-clike.js')
          },
          {
            target: 'prismjs/components/prism-javascript.js',
            // @ts-ignore prism component side-effect imports
            load: () => import('prismjs/components/prism-javascript.js')
          },
          {
            target: 'prismjs/components/prism-css.js',
            // @ts-ignore prism component side-effect imports
            load: () => import('prismjs/components/prism-css.js')
          },
          {
            target: 'prismjs/components/prism-markup.js',
            // @ts-ignore prism component side-effect imports
            load: () => import('prismjs/components/prism-markup.js')
          }
        ];
        for (const grammar of grammars) {
          const loaded = await loadOptionalClientModule(grammar.load, {
            ...moduleContext,
            importTarget: grammar.target,
            operation: 'load-code-highlighter'
          });
          if (!loaded) return;
        }

        const qlBlocks = /** @type {NodeListOf<HTMLElement>} */ (
          document.querySelectorAll('.ql-syntax')
        );
        qlBlocks.forEach((block) => {
          if (!block.dataset.highlighted) {
            block.dataset.highlighted = 'true';
            const text = block.textContent || '';

            // 언어 자동 추론 (간단한 휴리스틱)
            let lang = 'javascript';
            if (
              text.includes('{') &&
              text.includes('}') &&
              (text.includes(';') || text.includes(':'))
            ) {
              if (
                !text.includes('function') &&
                !text.includes('const') &&
                !text.includes('=>') &&
                !text.includes('let ')
              ) {
                lang = 'css';
              }
            }
            if (
              text.includes('<html') ||
              text.includes('</div>') ||
              text.includes('</scr' + 'ipt>') ||
              text.includes('</p>')
            ) {
              lang = 'markup';
            }

            // 코드 블록 변환 및 하이라이트
            block.classList.remove('ql-syntax');
            block.classList.add(`language-${lang}`);

            block.innerHTML = `<code class="language-${lang}"></code>`;
            // textContent로 주입하여 XSS 방지
            // @ts-ignore
            block.querySelector('code').textContent = text;

            try {
              // @ts-ignore
              Prism.highlightElement(block.querySelector('code'));
            } catch (e) {
              console.warn('Prism highlighting failed:', e);
            }
          }
        });
      }
    }, 100);

    applyAttachmentImagesIn(document);
  });

  onDestroy(() => {
    if (commentAudioRecorder) {
      commentAudioRecorder.onstop = null;
      commentAudioRecorder.stop();
      commentAudioRecorder = null;
      commentAudioRecordingTarget = null;
    }
    stopCommentAudioStream();
  });

  $effect(() => {
    if (!browser || !data.article?._id) return;
    const articleId = data.article._id;
    void articleId;
    queueMicrotask(() => applyAttachmentImagesIn(document));
  });
</script>

<svelte:head>
  <!-- <script defer src="https://platform.instagram.com/en_US/embeds.js"></script> -->
  <style>
    .article-header {
      row-gap: 0.35rem;
    }

    .article-header .article-title {
      line-height: 1.35;
      margin-bottom: 0.15rem;
    }

    .article-header .article-meta,
    .article-header .article-stats {
      font-size: 0.875rem;
      line-height: 1.45;
    }

    .article-header .article-author {
      margin-right: 0.5rem;
    }

    .article-header .article-date {
      display: inline-block;
    }

    .article-header .article-stat {
      display: inline-flex;
      align-items: center;
      gap: 0.15rem;
      white-space: nowrap;
    }

    .image img {
      max-width: 100% !important;
      max-height: 50vh !important;
    }

    .card-text img {
      max-width: 100%;
    }

    .article-content .seotda-share-card {
      position: relative;
      width: min(100%, 760px);
      margin: 0 auto;
      overflow: hidden;
      border: 2px solid #d8b24c;
      border-radius: 1.25rem;
      background:
        radial-gradient(circle at 50% 25%, rgba(62, 167, 112, 0.42), transparent 38%),
        linear-gradient(145deg, #123f30, #071f19 72%);
      color: #f8f1d4;
      box-shadow: 0 18px 45px rgba(0, 0, 0, 0.32);
    }

    .article-content .seotda-share-card::before {
      content: '';
      position: absolute;
      inset: 0;
      pointer-events: none;
      background-image: repeating-linear-gradient(
        115deg,
        transparent 0 18px,
        rgba(255, 255, 255, 0.018) 18px 20px
      );
    }

    .article-content .seotda-share-banner {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      padding: 0.9rem 1.1rem;
      border-bottom: 1px solid rgba(235, 201, 98, 0.42);
      background: rgba(0, 0, 0, 0.24);
    }

    .article-content .seotda-share-banner span {
      color: #d9bd6b;
      font-size: 0.72rem;
      font-weight: 800;
      letter-spacing: 0.16em;
    }

    .article-content .seotda-share-banner strong {
      color: #ffd75e;
      font-size: clamp(1.35rem, 5vw, 2rem);
      text-shadow: 0 0 18px rgba(255, 211, 78, 0.48);
    }

    .article-content .seotda-share-card.is-loss .seotda-share-banner strong {
      color: #ff8b8b;
      text-shadow: 0 0 18px rgba(255, 86, 86, 0.42);
    }

    .article-content .seotda-share-note {
      position: relative;
      margin: 0.8rem 1rem 0;
      padding: 0.65rem 0.8rem;
      border-radius: 0.75rem;
      background: rgba(255, 255, 255, 0.09);
      color: #fff;
      text-align: center;
    }

    .article-content .seotda-share-table {
      position: relative;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
      gap: 0.75rem;
      padding: 1rem;
    }

    .article-content .seotda-share-seat {
      min-width: 0;
      padding: 0.65rem;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 0.9rem;
      background: rgba(0, 0, 0, 0.2);
      text-align: center;
      transition: transform 0.2s ease;
    }

    .article-content .seotda-share-seat.is-winner {
      border-color: #ffd75e;
      background: rgba(116, 82, 8, 0.38);
      animation: seotdaShareWinner 1.6s ease-in-out 0.8s 2;
    }

    .article-content .seotda-share-seat.is-folded:not(.is-winner) {
      opacity: 0.58;
      filter: grayscale(0.55);
    }

    .article-content .seotda-share-seat-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.35rem;
      margin-bottom: 0.55rem;
      font-size: 0.78rem;
    }

    .article-content .seotda-share-seat-head strong {
      color: #fff;
      font-size: 0.95rem;
    }

    .article-content .seotda-share-seat-head span {
      color: #c9d8d0;
      white-space: nowrap;
    }

    .article-content .seotda-share-cards {
      display: flex;
      justify-content: center;
      gap: 0.35rem;
      min-height: 84px;
      perspective: 600px;
    }

    .article-content .seotda-share-cards img,
    .article-content .seotda-share-card-back {
      display: block;
      width: clamp(48px, 9vw, 66px);
      height: auto;
      aspect-ratio: 2 / 3;
      border: 1px solid rgba(255, 255, 255, 0.5);
      border-radius: 0.45rem;
      object-fit: cover;
      box-shadow: 0 5px 13px rgba(0, 0, 0, 0.36);
      backface-visibility: hidden;
      animation: seotdaShareFlip 0.62s cubic-bezier(0.2, 0.75, 0.25, 1) both;
    }

    .article-content .seotda-share-cards > :nth-child(2) {
      animation-delay: 0.18s;
    }

    .article-content .seotda-share-card-back {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: repeating-linear-gradient(45deg, #8a1919 0 7px, #4b0b0b 7px 14px);
      color: #f4d77a;
      font-size: 1.35rem;
      font-weight: 900;
    }

    .article-content .seotda-share-hand {
      width: fit-content;
      max-width: 100%;
      margin: 0.55rem auto 0;
      padding: 0.2rem 0.55rem;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.11);
      color: #fff3bf;
      font-size: 0.76rem;
      font-weight: 800;
    }

    .article-content .seotda-share-ddaeng-layer {
      position: relative;
      z-index: 1;
      display: grid;
      justify-items: center;
      width: min(calc(100% - 2rem), 22rem);
      margin: -0.35rem auto 1rem;
      padding: 0.85rem 1rem;
      overflow: hidden;
      border: 2px solid #ffd75e;
      border-radius: 1rem;
      background:
        radial-gradient(circle at 50% 0, rgba(255, 215, 94, 0.3), transparent 52%),
        linear-gradient(145deg, rgba(49, 91, 58, 0.98), rgba(7, 30, 23, 0.98));
      color: #fff7d6;
      text-align: center;
      box-shadow: 0 0 30px rgba(255, 201, 55, 0.3);
      animation: seotdaShareDdaeng 0.56s cubic-bezier(0.2, 0.82, 0.25, 1.18) 0.7s both;
    }

    .article-content .seotda-share-ddaeng-sparks {
      color: #ffd75e;
      font-size: 1rem;
      letter-spacing: 0.3rem;
    }

    .article-content .seotda-share-ddaeng-label {
      color: #d9bd6b;
      font-size: 0.66rem;
      font-weight: 900;
      letter-spacing: 0.16em;
    }

    .article-content .seotda-share-ddaeng-layer > strong {
      color: #ffd75e;
      font-size: clamp(1.7rem, 7vw, 2.45rem);
      line-height: 1.15;
      text-shadow: 0 0 18px rgba(255, 215, 94, 0.45);
    }

    .article-content .seotda-share-ddaeng-layer > div {
      display: flex;
      gap: 0.45rem;
      width: 100%;
      margin-top: 0.55rem;
    }

    .article-content .seotda-share-ddaeng-layer b {
      flex: 1;
      padding: 0.4rem;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 0.6rem;
      background: rgba(0, 0, 0, 0.2);
      color: #ffe58f;
      font-size: 0.76rem;
    }

    .article-content .seotda-share-actions {
      position: relative;
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 0.4rem;
      padding: 0 1rem 1rem;
    }

    .article-content .seotda-share-action {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      max-width: 100%;
      padding: 0.3rem 0.55rem;
      overflow: hidden;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 999px;
      background: rgba(0, 0, 0, 0.25);
      color: #dbe9e2;
      font-size: 0.72rem;
      text-overflow: ellipsis;
      white-space: nowrap;
      animation: seotdaShareChip 0.45s ease-out both;
    }

    .article-content .seotda-share-action:nth-child(2) {
      animation-delay: 0.12s;
    }

    .article-content .seotda-share-action:nth-child(3) {
      animation-delay: 0.24s;
    }

    .article-content .seotda-share-action:nth-child(4) {
      animation-delay: 0.36s;
    }

    .article-content .seotda-share-action:nth-child(5) {
      animation-delay: 0.48s;
    }

    @keyframes seotdaShareFlip {
      from {
        opacity: 0;
        transform: rotateY(90deg) translateY(8px);
      }
      to {
        opacity: 1;
        transform: rotateY(0) translateY(0);
      }
    }

    @keyframes seotdaShareWinner {
      0%,
      100% {
        transform: translateY(0);
        box-shadow: 0 0 0 rgba(255, 215, 94, 0);
      }
      50% {
        transform: translateY(-5px);
        box-shadow: 0 0 24px rgba(255, 215, 94, 0.45);
      }
    }

    @keyframes seotdaShareChip {
      from {
        opacity: 0;
        transform: translateY(12px) scale(0.85);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }

    @keyframes seotdaShareDdaeng {
      from {
        opacity: 0;
        transform: translateY(16px) scale(0.75) rotate(-2deg);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1) rotate(0);
      }
    }

    @media (max-width: 575.98px) {
      .article-content .seotda-share-table {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 0.5rem;
        padding: 0.75rem;
      }

      .article-content .seotda-share-seat {
        padding: 0.5rem;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .article-content .seotda-share-cards img,
      .article-content .seotda-share-card-back,
      .article-content .seotda-share-seat.is-winner,
      .article-content .seotda-share-ddaeng-layer,
      .article-content .seotda-share-action {
        animation: none;
      }
    }

    /* OG 카드: 링크 밑줄 제거 및 색상 상속 */
    .article-content .og-card-blot a,
    .article-content .og-card-blot a:link,
    .article-content .og-card-blot a:visited,
    .article-content .og-card-blot a:hover,
    .article-content .og-card-blot a:active,
    .article-content .og-card-blot a * {
      text-decoration: none !important;
      border-bottom: 0 !important;
      color: inherit !important;
    }

    /* OGPreview 카드: 링크 전체를 클릭 가능하게 하고 밑줄 제거 */
    .article-content .og-preview a,
    .article-content .og-preview a:link,
    .article-content .og-preview a:visited,
    .article-content .og-preview a:hover,
    .article-content .og-preview a:active,
    .article-content .og-preview a * {
      text-decoration: none !important;
      border-bottom: 0 !important;
      color: inherit !important;
      pointer-events: auto !important;
      cursor: pointer !important;
      display: block !important;
    }

    /* OGBlot 카드: 상단 이미지를 패딩 없이 꽉 차게, 본문 연하게, URL 파란색 + ellipsis */
    .article-content .og-card-blot {
      max-width: 500px !important;
      width: 100% !important;
      border: 1px solid var(--bs-border-color) !important;
      border-radius: 1rem !important;
      box-shadow: 0 14px 34px rgba(0, 0, 0, 0.28) !important;
      overflow: hidden !important;
      background-color: var(--bs-body-bg) !important;
      margin: 0.75rem 0 !important;
    }
    .article-content .og-card-blot a {
      border: 0 !important;
      border-radius: inherit !important;
      padding: 0 !important;
      display: block !important;
      cursor: pointer !important;
      margin: 0 !important;
      overflow: hidden !important;
    }

    /* OGPreview 카드도 동일하게 강제 적용 (주석 카드) */
    .article-content .og-preview {
      border: 1px solid var(--bs-border-color) !important;
      border-radius: 1rem !important;
      box-shadow: 0 14px 34px rgba(0, 0, 0, 0.28) !important;
      padding: 0 !important;
      overflow: hidden !important;
      background-color: var(--bs-body-bg) !important;
    }
    .article-content .og-preview > a {
      display: block !important;
    }
    .article-content .og-preview img {
      width: 100% !important;
      height: 200px !important;
      object-fit: cover !important;
      display: block !important;
      margin: 0 !important;
      border: 0 !important;
    }
    .article-content .og-preview .og-body h6 {
      line-height: 1.25 !important;
      margin-bottom: 4px !important;
      font-weight: 700 !important;
    }
    .article-content .og-preview .og-body p {
      line-height: 1.35 !important;
      margin-bottom: 6px !important;
      color: var(--bs-secondary-color) !important;
      opacity: 0.9 !important;
    }
    .article-content .og-preview .og-url {
      white-space: nowrap !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
    }
    .article-content .og-card-blot a > img {
      width: 100% !important;
      height: 180px !important;
      object-fit: cover !important;
      display: block !important;
      margin: 0 !important;
      border-radius: 0 !important;
    }
    .article-content .og-card-blot a > :not(img) {
      display: block;
      padding: 0 16px;
    }
    /* 제목 (첫 번째 div) */
    .article-content .og-card-blot a > div:nth-of-type(1) {
      color: var(--bs-body-color) !important;
      font-weight: 700 !important;
      font-size: 14px !important;
      line-height: 1.35 !important;
      margin-bottom: 2px !important;
      margin-top: 12px !important;
    }
    /* 설명 (두 번째 div) */
    .article-content .og-card-blot a > div:nth-of-type(2) {
      color: var(--bs-secondary-color) !important;
      opacity: 0.9 !important;
      font-size: 12px !important;
      line-height: 1.5 !important;
      margin-bottom: 2px !important;
    }
    /* URL (마지막 div) */
    .article-content .og-card-blot a > div:last-child {
      color: var(--bs-primary) !important;
      white-space: nowrap !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
      font-size: 11px !important;
      padding-top: 0 !important;
      padding-bottom: 10px !important;
    }

    /* 밑줄 강제 제거 (요소 전체, u/ins 포함) */
    .article-content .og-card-blot *,
    .article-content .og-card-blot u,
    .article-content .og-card-blot ins {
      text-decoration: none !important;
      border-bottom: 0 !important;
    }

    /* 에디터는 문단 간격이 0이다. Bootstrap의 p 아래 여백(1rem)이 남으면 줄바꿈이 더 벌어져 보인다. */
    .article-content > p {
      margin: 0;
    }

    .article-content img {
      max-width: 100%;
      height: auto;
      display: block;
      margin: 0.5rem 0;
    }

    .article-content .og-preview img,
    .article-content .og-card-blot a > img {
      max-height: none;
    }

    .article-content video {
      max-width: 100%;
      height: auto;
      display: block;
      margin: 0.5rem 0;
    }

    .article-content audio {
      max-width: 100%;
      width: 100%;
      display: block;
      margin: 0.5rem 0;
    }

    .article-content iframe[src*='youtube.com/embed'] {
      margin-left: 0 !important;
      margin-right: auto !important;
    }

    @media (max-width: 767.98px) {
      .article-content iframe.youtube-shorts-embed,
      .comment-section :global(iframe.youtube-shorts-embed),
      .comment-section :global(.youtube-shorts-wrapper) {
        width: 100% !important;
        max-width: 100% !important;
      }
    }

    .card-text a {
      pointer-events: auto !important;
      cursor: pointer !important;
    }

    figure {
      max-width: 100% !important;
    }

    @keyframes likeBounce {
      0%,
      100% {
        transform: scale(1);
      }
      25% {
        transform: scale(1.3);
      }
      50% {
        transform: scale(0.9);
      }
    }

    .like-animation {
      animation: likeBounce 0.6s ease;
    }
  </style>

  <script>
    window.onload = function () {};
  </script>
</svelte:head>

<main class="container board-page-inset my-md-5">
  <!-- 댓글 수정 modal -->
  <!-- <div class="d-flex justify-content-center align-item-center w-100 p-0 m-0">
    <Button color="danger" onclick={commentModalToggle}>Open Modal</Button>
    <Modal body header="Modal title" isOpen={commentModalOpen} fullscreen={true}
       class="d-flex justify-content-center align-item-start w-100 p-0 m-0 border-danger" style="height: 500px">
      Lorem ipsum dolor sit amet, consectetur adipisicing elit, sed do eiusmod
      tempor incididunt ut labore et dolore magna aliqua.
    </Modal>
  </div>-->

  {#if article}
    <Row class="mt-4 shadow rounded-bottom-4 p-1 m-0">
      <Row class="article-header border-bottom border-secondary-subtle pt-2 pb-2 px-2 m-0 gy-1">
        <Col xs="12" class="px-0">
          <h5
            class="article-title mb-0 !text-[1.3rem] max-md:!text-[1.4rem] !leading-[1.45] font-semibold"
          >
            {#if data.billiardsReplay}<span aria-label="당구 리플레이">🎱</span>{/if}
            {#if data.seotdaReplay}<span aria-label="섯다 리플레이">🎴</span>{/if}
            {article.title}
          </h5>
        </Col>
        <Col md="6" xs="8" class="px-0 article-meta text-secondary">
          <span class="article-author">{article.nickname}</span>
          <span class="article-date text-muted">
            {formatIso9075Safe(article.createdAt, { timeZone: page.data.timeZone })}
          </span>
        </Col>
        <Col class="text-end text-muted article-stats" md="6" xs="4">
          <span class="article-stat"><Icon class="pe-1" name="eye" />{article.read}</span>
          <span class="article-stat ms-2"
            ><Icon class="text-success pe-1" name="hand-thumbs-up" />{article.like}</span
          >
        </Col>
      </Row>
      <Row class="py-3 px-2 mx-0">
        <div class="text-break px-2 article-content max-w-full dgst-rich-text">
          {#if data.billiardsReplay}
            <BilliardsReplayPlayer replay={data.billiardsReplay} />
          {/if}
          {#if data.seotdaReplay}
            <SeotdaReplayPlayer replay={data.seotdaReplay} />
          {:else}
            <!-- eslint-disable-next-line svelte/no-at-html-tags -- article HTML is sanitized on write and sanitized again before render -->
            {@html getTrustedArticleBodyHtml(article.content)}
          {/if}
        </div>
      </Row>
      <Row class="mb-3 mx-0">
        <Col xs="12" class="px-2">
          <!--프로필-->
          <div class="article-author-panel rounded-3">
            <Row class="g-2 d-flex align-items-center m-0">
              <Col xs="auto">
                <img
                  alt=""
                  class="article-author-photo"
                  src={data.photo || '/icons/unknown-person-icon-4.jpg'}
                  width="100"
                  height="100"
                  loading="lazy"
                  decoding="async"
                />
              </Col>
              <Col>
                <div class="article-author-body">
                  <div class="article-author-name fw-semibold">{article.nickname}</div>
                  <div class="text-muted pt-2">
                    <pre class="article-author-intro mb-0">{data.introduction}</pre>
                  </div>
                </div>
              </Col>
            </Row>
          </div>
        </Col>
      </Row>
      <Row class="mx-0">
        <!--버튼-->
        <Col class="article-toolbar text-end pe-md-3 p-xs-0 m-xs-0">
          {#if article.mine}
            <Button
              size="lg"
              color="danger"
              onclick={() => remove(article._id)}
              class="article-action-btn"
            >
              <Icon name="trash" />
              <span class="article-action-label">삭제</span>
            </Button>
            <Button
              size="lg"
              color="success"
              onclick={() => edit(article._id)}
              class="article-action-btn"
            >
              <Icon name="pencil" />
              <span class="article-action-label">수정</span>
            </Button>
          {/if}
          <Button
            size="lg"
            color="primary"
            onclick={like}
            class="article-action-btn px-3 {likeAnimation ? 'like-animation' : ''}"
            disabled={articleLiked}
          >
            <Icon name={articleLiked ? 'hand-thumbs-up-fill' : 'hand-thumbs-up'} />
            {articleLike || ''}
          </Button>
          <Button size="lg" color="secondary" onclick={list} class="article-action-btn">
            <Icon name="list" />
            <span class="article-action-label">목록</span>
          </Button>
        </Col>
        <div class="comment-section-anchor" bind:this={commentSectionEl}></div>
        <Row
          class="comment-heading-bar top-comment-heading-bar my-3 bg-warning-subtle p-2 rounded-3 mb-1 mx-2 align-items-center"
        >
          <!--리플-->
          <Col class="d-flex align-items-center gap-2 flex-wrap">
            <Icon name="chat" />
            <span>의견남기기</span>
            <Badge color="primary">{commentData.length}</Badge>
          </Col>
          <Col
            class="text-end article-comment-refresh d-flex align-items-center justify-content-end"
          >
            <Button
              class="comment-toolbar-btn fw-bolder"
              onclick={refreshCommentsFromToolbar}
              outline
              size="lg"
            >
              <Icon name="arrow-repeat" />
            </Button>
          </Col>
        </Row>
      </Row>

      <Row class="comment-section mb-5 mx-0 px-2">
        {#if initialCommentLoading}
          <div class="comment-initial-loading text-muted py-3 px-1">댓글을 준비하고 있습니다</div>
        {:else if !embeder}
          <div class="text-muted py-3 px-1" role="status">
            댓글 서식을 불러오지 못해 원문으로 표시합니다.
            <button type="button" class="btn btn-link btn-sm" onclick={() => location.reload()}>
              새로고침
            </button>
          </div>
        {/if}

        {#each commentData as comment (commentKey(comment))}
          <Row
            class="comment-item pt-3 pb-2 border-bottom border-gray-subtle mx-0"
            id="cmt{comment.id}"
          >
            {#if comment.parentCommentNickname}
              <Col xs="auto" class="m-0 pe-1">
                <Icon name="arrow-return-right" class="text-success" />
              </Col>
            {/if}

            <Col class="p-0 m-0">
              <Row class="mx-0 align-items-start">
                <Col xs="12" class="comment-item-header p-0 m-0 mb-2">
                  <div class="d-flex align-items-center gap-2">
                    <img
                      alt=""
                      class="comment-avatar rounded-circle flex-shrink-0"
                      src={imageThumbnailUrl(
                        comment.photo || '/icons/unknown-person-icon-4.jpg',
                        80
                      )}
                      width="40"
                      height="40"
                      loading="lazy"
                      decoding="async"
                    />
                    <div class="comment-meta">
                      <div
                        class="comment-nickname-line font-semibold !text-[1.05rem] !leading-snug"
                      >
                        {comment.nickname}
                      </div>

                      <div class="comment-time-line !text-[0.9375rem] !leading-snug text-muted">
                        {formatRelativeTime(comment.createdAt, { locale: ko, addSuffix: true })}
                      </div>
                    </div>
                  </div>
                </Col>

                <Col xs="12" class="p-0 min-w-0">
                  <Row class="mx-0">
                    <Col class="text-break p-0 m-0" style="max-width: 98%">
                      {#if editingCommentId === commentKey(comment)}
                        <!-- 댓글 수정 모드 -->
                        <div class="border p-3 rounded-4 shadow-sm bg-light position-relative">
                          {#if commentLoading}
                            <div
                              class="position-absolute top-0 start-0 w-100 h-100 d-flex align-items-center justify-content-center rounded-4"
                              style="z-index: 1000; background-color: rgba(255, 255, 255, 0.50);"
                            >
                              <div class="text-center">
                                <div class="spinner-border text-primary" role="status">
                                  <span class="visually-hidden">Loading...</span>
                                </div>
                                <div class="mt-2 fw-bold">{commentLoadingMessage}</div>
                              </div>
                            </div>
                          {/if}

                          <!-- 이미지 업로드 -->
                          <InputGroup class="comment-attachment-group mb-2">
                            <input
                              type="file"
                              bind:this={editCommentImageEl}
                              onchange={handleEditImageChange}
                              accept="image/*,video/*,audio/*,application/pdf,.pdf"
                              class="comment-file-input form-control"
                              aria-label="댓글 이미지, 동영상 또는 음성 파일 첨부"
                            />
                            <Button
                              color={commentAudioRecordingTarget === 'edit'
                                ? 'danger'
                                : 'secondary'}
                              outline
                              onclick={() => toggleCommentAudioRecording('edit')}
                              class="comment-form-btn"
                              disabled={commentLoading && commentAudioRecordingTarget !== 'edit'}
                            >
                              <Icon
                                name={commentAudioRecordingTarget === 'edit'
                                  ? 'stop-fill'
                                  : 'mic-fill'}
                              />
                              {commentAudioRecordingTarget === 'edit' ? '녹음 중지' : '음성 녹음'}
                            </Button>
                            {#if editPreviewEl && editPreviewEl.src}
                              <Button
                                color="danger"
                                outline
                                onclick={removeEditCommentImage}
                                class="comment-form-btn"
                              >
                                <Icon name="trash" />
                                이미지 삭제
                              </Button>
                            {/if}
                          </InputGroup>

                          <!-- 이미지 미리보기 -->
                          <div class="mb-2">
                            <img
                              src={isVideoAttachment(editExistingAttachment) ||
                              isPdfAttachment(editExistingAttachment)
                                ? ''
                                : editExistingAttachment}
                              class:d-none={!editExistingAttachment ||
                                isVideoAttachment(editExistingAttachment) ||
                                isPdfAttachment(editExistingAttachment)}
                              class="comment-upload-preview"
                              bind:this={editPreviewEl}
                              alt="댓글 이미지 미리보기"
                              style="max-width: 100%"
                            />
                            {#if editCommentVideoPreviewUrl}
                              <AttachmentMedia
                                src={editCommentVideoPreviewUrl}
                                video={isVideoAttachment(
                                  editCommentImage ?? editExistingAttachment
                                )}
                                pdf={isPdfAttachment(editCommentImage ?? editExistingAttachment)}
                                fileName={editCommentImage?.name}
                                fileSize={editCommentImage?.size}
                                tallAttachmentSize
                                ariaLabel="댓글 동영상 미리보기"
                                videoStyle="max-width: 100%"
                              />
                            {/if}
                          </div>

                          <!-- 댓글 내용 입력 -->
                          <InputGroup class="comment-write-group">
                            <textarea
                              bind:value={editCommentContent}
                              onpaste={handleEditPaste}
                              onbeforeinput={handleEditPaste}
                              class="form-control border border-gray rounded-start-3"
                              rows="3"
                              placeholder="댓글 내용을 입력하세요"
                            ></textarea>
                            <Button
                              color="success"
                              onclick={saveEditComment}
                              class="comment-form-btn z-2"
                              disabled={commentLoading}
                            >
                              <Icon name="check" />
                              저장
                            </Button>
                            <Button
                              color="secondary"
                              onclick={cancelEditComment}
                              class="comment-form-btn z-2"
                              disabled={commentLoading}
                            >
                              <Icon name="x" />
                              취소
                            </Button>
                          </InputGroup>
                        </div>
                      {:else}
                        <!-- 일반 댓글 표시 모드 -->
                        {#if comment.state === 'write' && comment.image}
                          <Row class="pb-3 mx-0">
                            <Col class="p-0 ps-1 m-0">
                              <AttachmentMedia
                                src={comment.image}
                                tallAttachmentSize
                                alt="리플 짤"
                                ariaLabel="리플 동영상"
                                onimageload={handleAttachmentImageLoad}
                              />
                            </Col>
                          </Row>
                        {/if}

                        {#if isOnlyOneEmoji(comment.content)}
                          <div class="comment-content-wrap dgst-rich-text">
                            <div class="comment-body-line">
                              {#if comment.parentCommentNickname}
                                <span class="comment-mention text-bg-secondary rounded-2">
                                  <span class="text-warning">@</span>{comment.parentCommentNickname}
                                </span>
                              {/if}
                              <span class="comment-single-emoji">{comment.content}</span>
                            </div>
                          </div>
                        {:else if comment.state !== 'write'}
                          <div class="comment-content-wrap text-muted dgst-rich-text">
                            <em>{comment.content}</em>
                          </div>
                        {:else}
                          <div class="comment-content-wrap dgst-rich-text">
                            <div class="comment-body-line">
                              {#if comment.parentCommentNickname}
                                <span class="comment-mention text-bg-secondary rounded-2">
                                  <span class="text-warning">@</span>{comment.parentCommentNickname}
                                </span>
                              {/if}
                              <span
                                class="comment-text"
                                bind:this={commentDiv}
                                data-comment-id={commentKey(comment)}
                              >
                                {#if embeder}
                                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- comment HTML comes from embeder.viewComment() after sanitize-html -->
                                  {@html getTrustedCommentHtml(comment.content)}
                                {:else}
                                  {comment.content}
                                {/if}
                              </span>
                            </div>

                            <!-- 마크다운일 때는 출처 등이 OG 카드로 도배되는 것을 막기 위해 렌더링 생략 -->
                            <!-- 일반 글이더라도 URL이 여러개면 OG 폭탄 방지를 위해 첫번째 링크만 OG 렌더링 -->
                            {#if embeder && !embeder.isMarkdownContent(comment.content)}
                              {#each extractUrls(stripCitations(comment.content)).slice(0, 1) as url (url)}
                                {#if !url.includes('youtube.com') && !url.includes('youtu.be')}
                                  <OGPreview {url} />
                                {/if}
                              {/each}
                            {/if}
                          </div>
                        {/if}
                      {/if}
                    </Col>
                  </Row>
                </Col>
              </Row>

              {#if sessionUser?.nickname && comment.state === 'write'}
                <Row
                  class="mt-2 comment-actions-row {comment.parentCommentId
                    ? 'comment-actions-row-reply'
                    : ''}"
                >
                  <Col class="comment-actions text-end pe-2 m-0">
                    {#if comment.mine}
                      <Button
                        onclick={() => deleteComment(commentKey(comment))}
                        outline
                        color="danger"
                        class="comment-action-btn"
                      >
                        <Icon name="trash" />
                        삭제
                      </Button>
                      <Button
                        onclick={() => startEditComment(comment)}
                        outline
                        color="primary"
                        class="comment-action-btn"
                        disabled={editingCommentId !== ''}
                      >
                        <Icon name="pencil" />
                        수정
                      </Button>
                    {/if}
                    <Button
                      onclick={() => likeComment(commentKey(comment))}
                      outline
                      color="primary"
                      disabled={comment.liked}
                      class="comment-action-btn comment-like-btn {commentLikeAnimations.has(
                        commentKey(comment)
                      )
                        ? 'like-animation'
                        : ''}"
                    >
                      <Icon name={comment.liked ? 'hand-thumbs-up-fill' : 'hand-thumbs-up'} />
                      {comment.like || ''}
                    </Button>
                    <Button
                      onclick={() => openReply(comment)}
                      outline
                      color="info"
                      class="comment-action-btn"
                    >
                      <Icon name="chat-square-dots" />
                      답글
                    </Button>
                  </Col>
                </Row>
              {/if}
            </Col>
          </Row>

          <!-- 대댓글 -->
          {#if visibleReply === commentKey(comment)}
            <div
              transition:scale
              class="mt-2 mx-0 border-bottom border-secondary-subtle bg-secondary bg-opacity-25"
            >
              <div
                class="border p-3 mb-2 rounded-4 shadow-sm position-relative"
                bind:this={reCommentDiv}
              >
                {#if commentLoading}
                  <div
                    class="position-absolute top-0 start-0 w-100 h-100 d-flex align-items-center justify-content-center rounded-4"
                    style="z-index: 1000; background-color: rgba(255, 255, 255, 0.75);"
                  >
                    <div class="text-center">
                      <div class="spinner-border text-primary" role="status">
                        <span class="visually-hidden">Loading...</span>
                      </div>
                      <div class="mt-2 fw-bold">{commentLoadingMessage}</div>
                    </div>
                  </div>
                {/if}
                <InputGroup class="comment-attachment-group mb-2">
                  <input
                    type="file"
                    bind:this={reCommentImageEl}
                    onchange={handleReplyImageChange}
                    accept="image/*,video/*,audio/*,application/pdf,.pdf"
                    class="comment-file-input form-control"
                    aria-label="댓글 이미지, 동영상 또는 음성 파일 첨부"
                  />
                  <Button
                    color={commentAudioRecordingTarget === 'reply' ? 'danger' : 'secondary'}
                    outline
                    onclick={() => toggleCommentAudioRecording('reply')}
                    disabled={commentLoading && commentAudioRecordingTarget !== 'reply'}
                    class="comment-form-btn"
                  >
                    <Icon
                      name={commentAudioRecordingTarget === 'reply' ? 'stop-fill' : 'mic-fill'}
                    />
                    {commentAudioRecordingTarget === 'reply' ? '녹음 중지' : '음성 녹음'}
                  </Button>
                </InputGroup>

                <div>
                  <img
                    src=""
                    class="d-none comment-upload-preview"
                    bind:this={rePreviewEl}
                    alt="리플 이미지 첨부 미리보기"
                    style="max-width: 100%"
                  />
                  {#if reCommentVideoPreviewUrl}
                    <AttachmentMedia
                      src={reCommentVideoPreviewUrl}
                      video={isVideoAttachment(reCommentImage)}
                      pdf={isPdfAttachment(reCommentImage)}
                      fileName={reCommentImage?.name}
                      fileSize={reCommentImage?.size}
                      tallAttachmentSize
                      ariaLabel="리플 동영상 미리보기"
                      videoStyle="max-width: 100%"
                    />
                  {/if}
                </div>

                <InputGroup class="comment-write-group">
                  <textarea
                    bind:value={reCommentContent}
                    bind:this={reCommentTextareaEl}
                    onpaste={handleReplyPaste}
                    onbeforeinput={handleReplyPaste}
                    class="form-control border border-gray rounded-start-3"
                    rows="3"
                  ></textarea>
                  <Button
                    color="primary"
                    outline
                    onclick={() => writeComment(commentKey(comment))}
                    disabled={commentLoading}
                    class="comment-form-btn"
                  >
                    <Icon name="pencil-fill" />
                    등록
                  </Button>
                </InputGroup>
              </div>
            </div>
          {/if}
        {/each}

        <!--목록 끝-->

        {#if commentData?.length}
          <Row
            class="comment-heading-bar my-3 bg-warning-subtle p-2 rounded-3 mb-1 mx-0 align-items-center"
          >
            <!--리플-->
            <Col class="d-flex align-items-center gap-2 flex-wrap">
              <Icon name="chat" />
              <span>의견남기기</span>
              <Badge color="primary">{commentData.length}</Badge>
            </Col>
            <Col
              class="text-end d-flex align-items-center justify-content-end article-comment-refresh"
            >
              <Button
                class="comment-toolbar-btn fw-bolder"
                onclick={refreshCommentsFromToolbar}
                outline
              >
                <Icon name="arrow-repeat" />
              </Button>
            </Col>
          </Row>
        {/if}

        <!-- 댓글 입력 -->
        {#if sessionUser?.nickname}
          <div class="border p-3 rounded-4 shadow-sm mt-3 position-relative" bind:this={commentDiv}>
            {#if commentLoading}
              <div
                class="position-absolute top-0 start-0 w-100 h-100 d-flex align-items-center justify-content-center rounded-4"
                style="z-index: 1000; background-color: rgba(255, 255, 255, 0.50); left: 0; right: 0; top: 0; bottom: 0;"
              >
                <div class="text-center">
                  <div class="spinner-border text-primary" role="status">
                    <span class="visually-hidden">Loading...</span>
                  </div>
                  <div class="mt-2 fw-bold">{commentLoadingMessage}</div>
                </div>
              </div>
            {/if}
            <InputGroup class="comment-attachment-group mb-2">
              <input
                type="file"
                bind:this={commentImageEl}
                onchange={handleCommentImageChange}
                accept="image/*,video/*,audio/*,application/pdf,.pdf"
                class="comment-file-input form-control"
                aria-label="댓글 이미지, 동영상 또는 음성 파일 첨부"
              />
              <Button
                color={commentAudioRecordingTarget === 'comment' ? 'danger' : 'secondary'}
                outline
                onclick={() => toggleCommentAudioRecording('comment')}
                disabled={commentLoading && commentAudioRecordingTarget !== 'comment'}
                class="comment-form-btn"
              >
                <Icon name={commentAudioRecordingTarget === 'comment' ? 'stop-fill' : 'mic-fill'} />
                {commentAudioRecordingTarget === 'comment' ? '녹음 중지' : '음성 녹음'}
              </Button>
            </InputGroup>
            <div>
              <img
                src=""
                class="img-thumbnail d-none me-2 comment-upload-preview"
                bind:this={previewEl}
                alt="리플 이미지 첨부 미리보기"
                style="max-width: 100%"
              />
              {#if commentVideoPreviewUrl}
                <AttachmentMedia
                  src={commentVideoPreviewUrl}
                  video={isVideoAttachment(commentImage)}
                  pdf={isPdfAttachment(commentImage)}
                  fileName={commentImage?.name}
                  fileSize={commentImage?.size}
                  tallAttachmentSize
                  ariaLabel="댓글 동영상 미리보기"
                  videoStyle="max-width: 100%"
                />
              {/if}
            </div>
            <InputGroup class="comment-write-group">
              <textarea
                bind:value={commentContent}
                onpaste={handleCommentPaste}
                onbeforeinput={handleCommentPaste}
                class="form-control border border-gray rounded-start-3"
                rows="3"
              ></textarea>
              <Button
                color="primary"
                outline
                onclick={() => writeComment()}
                class="comment-form-btn z-2"
                disabled={commentLoading}
              >
                <Icon name="pencil-fill" />
                등록
              </Button>
            </InputGroup>
          </div>
        {/if}
      </Row>

      <Row class="mx-0 mb-3">
        <!--버튼-->
        <Col class="article-toolbar text-end pe-1">
          {#if article.mine}
            <Button
              size="lg"
              class="article-action-btn"
              color="danger"
              onclick={() => remove(article._id)}
            >
              <Icon name="trash" />
              <span class="article-action-label">삭제</span>
            </Button>
            <Button
              size="lg"
              class="article-action-btn"
              color="success"
              onclick={() => edit(article._id)}
            >
              <Icon name="pencil" />
              <span class="article-action-label">수정</span>
            </Button>
          {/if}
          <Button
            size="lg"
            class="article-action-btn px-3 fw-semibold"
            color="primary"
            onclick={write}
          >
            <Icon name="pencil-fill" class="pe-1" />
            <span class="article-action-label">글쓰기</span>
          </Button>
          <Button size="lg" class="article-action-btn" color="secondary" onclick={list}>
            <Icon name="list" />
            <span class="article-action-label">목록</span>
          </Button>
        </Col>
      </Row>

      {#if imageViewerOpen}
        <div
          class="image-viewer"
          role="dialog"
          aria-modal="true"
          aria-label="이미지 확대 보기"
          tabindex="-1"
        >
          <div class="image-viewer__toolbar" data-image-viewer-toolbar="true">
            <span class="image-viewer__zoom">{Math.round(imageViewerScale * 100)}%</span>
            <Button color="secondary" outline size="sm" onclick={zoomViewerOut}>
              <Icon name="dash" />
            </Button>
            <Button color="secondary" outline size="sm" onclick={resetViewerZoom}>
              <Icon name="arrows-fullscreen" />
            </Button>
            <Button color="secondary" outline size="sm" onclick={zoomViewerIn}>
              <Icon name="plus" />
            </Button>
            <Button color="danger" size="sm" onclick={closeImageViewer}>
              <Icon name="x-lg" />
            </Button>
          </div>

          <div
            class="image-viewer__stage"
            bind:this={imageViewerStageEl}
            role="button"
            tabindex="0"
            aria-label="이미지 뷰어 닫기"
            onwheel={handleViewerWheel}
            onclick={handleViewerBackdropClick}
            onkeydown={handleViewerBackdropKeydown}
          >
            <div class="image-viewer__canvas">
              <img
                src={imageViewerSrc}
                alt={imageViewerAlt}
                class="image-viewer__image"
                draggable="false"
                style={imageViewerNaturalWidth
                  ? `width:${Math.max(1, Math.round(imageViewerNaturalWidth * imageViewerScale))}px;height:auto;max-width:none;`
                  : 'width:auto;height:auto;max-width:none;'}
              />
            </div>
          </div>
        </div>
      {/if}
    </Row>
  {:else}
    <Row class="mt-4 shadow rounded-bottom-4 p-4 m-0">
      <Col xs="12" class="text-center text-muted">게시글을 찾을 수 없습니다.</Col>
    </Row>
  {/if}

  <!-- 목록-->
  <Row class="mt-4 shadow rounded-4 p-1 m-0">
    <BoardList data={listData} {write} {boardId} session={data.session} />
  </Row>
</main>

<style>
  /* 글 상세 글쓴이 프로필 박스 (main > .row.mt-4 > :nth-child(3) .article-author-panel) */
  .article-author-panel {
    width: 100%;
    padding: 0.65rem 0.85rem;
    background-color: var(--bs-body-bg);
  }

  .article-author-body {
    color: var(--bs-body-color);
  }

  .article-author-name {
    font-size: 1rem;
    line-height: 1.35;
  }

  .article-author-intro {
    white-space: pre-line;
    font-family: inherit;
    font-size: inherit;
  }

  .article-author-photo {
    width: 100px;
    height: 100px;
    object-fit: cover;
    display: block;
  }

  /* 글 상세 액션 버튼 — 터치 영역·글씨 확대 */
  :global(.article-toolbar) {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.45rem;
  }

  :global(.article-toolbar .article-action-btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0.45rem 1rem !important;
    font-size: 1rem !important;
    line-height: 1.35 !important;
  }

  :global(.article-comment-refresh .comment-toolbar-btn) {
    padding: 0.45rem 0.9rem !important;
    font-size: 1rem !important;
    min-width: 2.75rem;
    min-height: 2.75rem;
  }

  @media (max-width: 767.98px) {
    :global(.article-toolbar) {
      row-gap: 0.625rem;
      column-gap: 0.875rem;
    }

    :global(.article-toolbar .article-action-btn) {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      min-width: 44px;
      padding: 0.5rem 0.75rem !important;
      font-size: 1.05rem !important;
    }

    :global(.article-toolbar .article-action-label) {
      display: none;
    }

    :global(.article-comment-refresh .comment-toolbar-btn) {
      min-height: 44px;
      min-width: 44px;
      padding: 0.5rem 1rem !important;
      font-size: 1.05rem !important;
    }
  }

  :global(.comment-item-header) {
    margin-bottom: 0.5rem;
  }

  .comment-avatar {
    width: 40px;
    height: 40px;
    object-fit: cover;
  }

  .image-viewer {
    position: fixed;
    inset: 0;
    z-index: 2000;
    background: rgba(15, 18, 24, 0.92);
    display: flex;
    flex-direction: column;
  }

  .image-viewer__toolbar {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 0.5rem;
    padding: 0.85rem 1rem;
    background: linear-gradient(to bottom, rgba(15, 18, 24, 0.95), rgba(15, 18, 24, 0.4));
    backdrop-filter: blur(8px);
  }

  .image-viewer__zoom {
    min-width: 4rem;
    text-align: right;
    color: rgba(255, 255, 255, 0.9);
    font-size: 0.95rem;
    font-variant-numeric: tabular-nums;
  }

  .image-viewer__stage {
    flex: 1 1 auto;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 1rem;
  }

  .image-viewer__canvas {
    min-width: 100%;
    min-height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .image-viewer__image {
    display: block;
    user-select: none;
    -webkit-user-drag: none;
    box-shadow: 0 14px 40px rgba(0, 0, 0, 0.35);
  }

  .comment-meta {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    line-height: 1.35;
  }

  .comment-content-wrap {
    padding: 0 0.25rem;
  }

  .comment-body-line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.35rem;
    line-height: 1.55;
  }

  :global(.dgst-rich-text .comment-single-emoji) {
    display: inline-block;
    font-size: 1em !important;
    line-height: 1 !important;
    zoom: 4.5;
  }

  .comment-mention {
    display: inline-block;
    flex-shrink: 0;
    font-size: 0.8125rem !important;
    line-height: 1.4;
    padding: 0.2rem 0.5rem !important;
    margin: 0;
    vertical-align: baseline;
  }

  .comment-text {
    display: inline;
    line-height: 1.55;
    margin: 0;
    min-width: 0;
    flex: 1 1 auto;
  }

  .comment-text :global(p) {
    display: inline;
    margin: 0;
    line-height: inherit;
  }

  .comment-text :global(p:last-child) {
    margin-bottom: 0;
  }

  .comment-text :global(.markdown-body) {
    display: inline;
    line-height: 1.55;
  }

  .comment-text :global(.markdown-body :is(ul, ol)) {
    list-style-position: inside;
    padding-left: 0;
  }

  .comment-text :global(.markdown-body > * + *) {
    margin-top: 0.35rem;
  }

  .comment-text :global(.markdown-body > :first-child) {
    display: inline;
  }

  /* 댓글 버튼 — 터치 영역 확대 */
  :global(.comment-section .comment-action-btn),
  :global(.comment-section .comment-form-btn),
  :global(.comment-section .comment-toolbar-btn) {
    padding: 0.4rem 0.85rem;
    font-size: 0.875rem;
    line-height: 1.25;
  }

  :global(.comment-section) {
    --reply-comment-indent: 1.75rem;
    --reply-comment-mobile-indent: 1.5rem;
    width: 100%;
    max-width: min(48rem, 100%);
    margin-right: auto !important;
  }

  :global(.comment-heading-bar) {
    width: 100%;
    max-width: min(48rem, 100%);
    margin-right: auto !important;
  }

  :global(.comment-actions) {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    justify-content: flex-end;
    align-items: center;
  }

  :global(.comment-actions-row-reply) {
    margin-left: calc(-1 * var(--reply-comment-indent));
    width: calc(100% + var(--reply-comment-indent));
  }

  :global(.comment-section .comment-attachment-group) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-start;
    gap: 0.45rem;
    width: 100%;
  }

  :global(.comment-section .comment-file-input) {
    flex: 0 1 18rem;
    max-width: min(18rem, 55vw);
    min-width: min(13rem, 100%);
  }

  :global(.comment-section .comment-write-group) {
    display: flex;
    flex-wrap: nowrap;
    align-items: stretch;
    gap: 0;
    width: 100%;
    max-width: min(44rem, 100%);
  }

  :global(.comment-section .comment-write-group textarea) {
    flex: 1 1 auto;
    width: 1%;
    min-width: 0;
  }

  :global(.comment-section .comment-write-group .comment-form-btn) {
    align-self: stretch;
    width: auto;
    min-width: 6.25rem;
    white-space: nowrap;
  }

  :global(.comment-section .comment-form-btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    gap: 0.25rem;
    min-width: 4.75rem;
    white-space: nowrap;
  }

  @media (max-width: 767.98px) {
    :global(.comment-section .comment-action-btn),
    :global(.comment-section .comment-form-btn),
    :global(.comment-section .comment-toolbar-btn) {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      min-width: 44px;
      padding: 0.5rem 1rem !important;
      font-size: 0.9375rem !important;
    }

    :global(.comment-section .input-group .comment-form-btn) {
      min-width: 4.75rem;
      padding: 0.5rem 0.75rem !important;
    }

    :global(.comment-section .comment-attachment-group) {
      flex-wrap: nowrap;
      gap: 0.4rem;
    }

    :global(.comment-section .comment-file-input) {
      flex: 1 1 auto;
      max-width: min(14rem, 58vw);
      min-width: 0;
    }

    :global(.comment-section .comment-write-group) {
      max-width: 100%;
    }

    :global(.comment-section .comment-write-group textarea) {
      font-size: 16px;
    }

    :global(.comment-actions) {
      gap: 0.45rem;
      justify-content: flex-end;
    }

    :global(.comment-actions-row-reply) {
      margin-left: calc(-1 * var(--reply-comment-mobile-indent));
      width: calc(100% + var(--reply-comment-mobile-indent));
    }
  }

  /* 댓글 좋아요 애니메이션 */
  :global(.comment-like-btn) {
    position: relative;
    transition: all 0.3s ease;
    overflow: hidden;
  }

  :global(.comment-like-btn.like-animation) {
    animation: likePulse 0.6s ease-in-out;
    transform: scale(1.2);
    background-color: #ff6b6b !important;
    color: white !important;
    border-color: #ff6b6b !important;
  }

  @keyframes likePulse {
    0% {
      transform: scale(1);
      box-shadow: 0 0 0 0 rgba(255, 107, 107, 0.7);
    }
    50% {
      transform: scale(1.3);
      box-shadow: 0 0 0 10px rgba(255, 107, 107, 0);
    }
    100% {
      transform: scale(1.2);
      box-shadow: 0 0 0 0 rgba(255, 107, 107, 0);
    }
  }

  /* 하트 파티클 효과 */
  :global(.comment-like-btn.like-animation::before) {
    content: '❤️';
    position: absolute;
    top: -20px;
    left: 50%;
    transform: translateX(-50%);
    font-size: 20px;
    animation: heartFloat 1s ease-out forwards;
    pointer-events: none;
    z-index: 1000;
  }

  :global(.comment-like-btn.like-animation::after) {
    content: '✨';
    position: absolute;
    top: -15px;
    left: 30%;
    transform: translateX(-50%);
    font-size: 16px;
    animation: sparkleFloat 1s ease-out 0.2s forwards;
    pointer-events: none;
    z-index: 1000;
  }

  @keyframes heartFloat {
    0% {
      opacity: 1;
      transform: translateX(-50%) translateY(0) scale(0.5);
    }
    50% {
      opacity: 1;
      transform: translateX(-50%) translateY(-30px) scale(1.2);
    }
    100% {
      opacity: 0;
      transform: translateX(-50%) translateY(-60px) scale(1);
    }
  }

  @keyframes sparkleFloat {
    0% {
      opacity: 1;
      transform: translateX(-50%) translateY(0) scale(0.3);
    }
    50% {
      opacity: 1;
      transform: translateX(-50%) translateY(-25px) scale(1);
    }
    100% {
      opacity: 0;
      transform: translateX(-50%) translateY(-50px) scale(0.8);
    }
  }

  /* 호버 효과 */
  :global(.comment-like-btn:hover:not(:disabled)) {
    transform: scale(1.05);
    box-shadow: 0 4px 8px rgba(0, 123, 255, 0.3);
  }

  :global(.comment-like-btn:disabled) {
    opacity: 0.6;
    cursor: not-allowed;
  }

  /* 좋아요 버튼 아이콘 애니메이션 */
  :global(.comment-like-btn.like-animation svg) {
    animation: iconBounce 0.6s ease-in-out;
  }

  @keyframes iconBounce {
    0%,
    100% {
      transform: rotate(0deg);
    }
    25% {
      transform: rotate(-10deg);
    }
    75% {
      transform: rotate(10deg);
    }
  }
</style>
