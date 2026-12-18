<script>
  import { onMount } from 'svelte';
  import sanitizeHtml from 'sanitize-html';

  /** @typedef {{ title: string; description: string; image?: string; favicon?: string; siteName?: string; fallback?: boolean }} OgData */

  let { url } = $props();
  let ogData = $state(/** @type {OgData | null} */ (null));
  let loading = $state(true);
  let error = $state(false);

  const PLAIN_TEXT_SANITIZE_OPTIONS = {
    allowedTags: [],
    allowedAttributes: {}
  };

  const safeTitle = $derived(sanitizeHtml(ogData?.title ?? '', PLAIN_TEXT_SANITIZE_OPTIONS));
  const safeDescription = $derived(
    sanitizeHtml(ogData?.description ?? '', PLAIN_TEXT_SANITIZE_OPTIONS)
  );

  onMount(async () => {
    try {
      const response = await fetch(`/api/og?url=${encodeURIComponent(url)}`);
      if (response.ok) {
        const nextOgData = /** @type {OgData} */ (await response.json());
        if (nextOgData.fallback || !nextOgData.title || !nextOgData.description) {
          error = true;
        } else {
          ogData = nextOgData;
        }
      } else {
        error = true;
      }
    } catch {
      error = true;
    } finally {
      loading = false;
    }
  });
</script>

{#if loading}
  <div class="og-preview border rounded p-3 my-2" style="max-width: 500px;">
    <div class="d-flex align-items-center">
      <div class="spinner-border spinner-border-sm me-3" role="status">
        <span class="visually-hidden">로딩중...</span>
      </div>
      <span class="text-muted">미리보기 로딩중...</span>
    </div>
  </div>
{:else if !error && ogData}
  <!-- OG 미리보기 표시 -->

  <div
    class="og-preview border rounded my-2 shadow overflow-hidden"
    style="max-width: 500px; cursor: pointer; padding: 0; line-height: normal;"
  >
    <a href={url} target="dgst_out_link" rel="noopener noreferrer" class="text-decoration-none">
      {#if ogData.image}
        <img src={ogData.image} class="og-cover" alt="미리보기 이미지" loading="lazy" />
      {/if}
      <div class="og-body p-3">
        <h6
          class="mb-1"
          style="font-size: 14px; font-weight: 700; line-height: 1.25; color: var(--bs-body-color); margin-bottom: 4px;"
        >
          {safeTitle}
        </h6>
        <p
          class="mb-2"
          style="font-size: 12px; line-height: 1.35; color: var(--bs-secondary-color); opacity: 0.9; margin-bottom: 6px;"
        >
          {safeDescription}
        </p>
        <div class="d-flex align-items-center mb-1">
          {#if ogData.favicon}
            <img
              src={ogData.favicon}
              alt="favicon"
              class="me-1"
              style="width: 16px; height: 16px; border-radius: 2px;"
            />
          {/if}
          <small style="color: var(--bs-secondary-color); font-weight: 600;"
            >{ogData.siteName}</small
          >
        </div>
        <small class="og-url text-primary">{url}</small>
      </div>
    </a>
  </div>
{/if}

<style>
  .og-preview:hover {
    background-color: var(--bs-gray-50);
    transition: background-color 0.2s ease;
  }

  .og-preview a {
    color: inherit;
    text-decoration: none;
    display: block;
    pointer-events: auto;
    cursor: pointer;
  }

  .og-preview a:hover {
    color: inherit;
    text-decoration: none;
  }

  .og-cover {
    width: 100%;
    height: 200px;
    object-fit: cover;
    display: block;
    margin: 0 !important;
    border: 0 !important;
  }

  .og-url {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
</style>
