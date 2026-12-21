import { devices, expect, test } from '@playwright/test';
import { sanitizeArticleContent } from '../src/lib/server/sanitizeArticleContent.js';

const editorSelector = '.lexical-editor__content[contenteditable="true"]';

/** @param {import('@playwright/test').Page} page @param {{ initialHtml?: string }} [options] */
async function gotoSmokeEditor(page, options = {}) {
  const path = options.initialHtml
    ? `/__smoke/lexical-editor?initialHtml=${encodeURIComponent(options.initialHtml)}`
    : '/__smoke/lexical-editor';
  const response = await page.goto(path);
  expect(response?.status()).toBe(200);

  const editor = page.locator(editorSelector);
  await expect(editor).toBeVisible();
  await expect(page.locator('.lexical-toolbar')).toBeVisible();
  await expect(page.locator('.swal2-container')).toHaveCount(0);

  return editor;
}

/** @param {import('@playwright/test').Page} page @param {string[]} snippets */
async function expectSyncedEditorHtmlToContain(page, snippets) {
  const html = page.locator('[data-testid="editor-html"]');
  for (const snippet of snippets) {
    await expect(html).toContainText(snippet);
  }
}

/** @param {import('@playwright/test').Page} page @param {string} url */
async function mockUpload(page, url) {
  await page.route(
    '**/board/upload',
    async (/** @type {import('@playwright/test').Route} */ route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ url })
      });
    }
  );
}

/** @param {import('@playwright/test').Page} page */
async function mockOG(page) {
  await page.route('**/api/og', async (/** @type {import('@playwright/test').Route} */ route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        title: 'Smoke OG Title',
        description: 'Smoke OG Description',
        siteName: 'Smoke Site',
        image: '/og/smoke.png'
      })
    });
  });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ name: string; mimeType: string; bytes: number[] }} file
 */
async function pasteFile(page, { name, mimeType, bytes }) {
  await page.locator(editorSelector).click();
  await page.evaluate(
    (
      /** @type {{ selector: string; name: string; mimeType: string; bytes: number[] }} */ {
        selector,
        name,
        mimeType,
        bytes
      }
    ) => {
      const editor = document.querySelector(selector);
      if (!editor) throw new Error('Smoke editor not found');

      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], name, { type: mimeType }));
      editor.dispatchEvent(
        new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: data
        })
      );
    },
    { selector: editorSelector, name, mimeType, bytes }
  );
}

/** @param {import('@playwright/test').Page} page @param {string} text */
async function pasteText(page, text) {
  await page.locator(editorSelector).click();
  await page.evaluate(
    (/** @type {{ selector: string; text: string }} */ { selector, text }) => {
      const editor = document.querySelector(selector);
      if (!editor) throw new Error('Smoke editor not found');

      const data = new DataTransfer();
      data.setData('text/plain', text);
      editor.dispatchEvent(
        new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: data
        })
      );
    },
    { selector: editorSelector, text }
  );
}

test('Lexical editor smoke route mounts and syncs typed content', async ({ page }) => {
  const editor = await gotoSmokeEditor(page);

  await editor.click();
  await page.keyboard.type('hello lexical smoke');

  await expect(editor).toContainText('hello lexical smoke');
  await expect(page.locator('[data-testid="editor-html"]')).toContainText('hello lexical smoke');
});

test('Lexical editor mounts with saved media html initial content', async ({ page }) => {
  const editor = await gotoSmokeEditor(page, {
    initialHtml:
      '<p>before</p><div class="og-card-blot" data-url="https://example.com" contenteditable="false"><a href="https://example.com">Example</a></div><p><img src="/favicon.png" alt="saved image"></p><p>after</p>'
  });

  await expect(editor).toContainText('before');
  await expect(page.locator('[data-testid="editor-html"]')).toContainText('og-card-blot');
  await expect(page.locator('[data-testid="editor-html"]')).toContainText('saved image');
});

test('Lexical editor mounts with saved audio html initial content', async ({ page }) => {
  const editor = await gotoSmokeEditor(page, {
    initialHtml: '<p>before</p><audio src="/audio/test.mp3" controls></audio><p>after</p>'
  });

  await expect(editor).toContainText('before');
  await expect(page.locator('[data-testid="editor-html"]')).toContainText('audio');
});

test('Lexical editor wraps saved top-level inline html initial content', async ({ page }) => {
  const editor = await gotoSmokeEditor(page, {
    initialHtml:
      '<p></p><div><img src="/images/jjal/2026/7/7/8pljdvk9_image_1783422625196.webp" alt="" style="max-width:100%;display:block;margin:1em 0" /></div><span>꽃좀 보자</span><p></p>'
  });

  await expect(editor).toContainText('꽃좀 보자');
  await expect(page.locator('.swal2-container')).toHaveCount(0);
  await expect(page.locator('[data-testid="editor-html"]')).toContainText('꽃좀 보자');
});

test('Lexical editor renders Enter-created paragraphs with normal line spacing', async ({
  page
}) => {
  const editor = await gotoSmokeEditor(page);

  await editor.click();
  await page.keyboard.type('first line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second line');

  const paragraphGap = await page.locator(editorSelector).evaluate((root) => {
    const paragraphs = Array.from(root.querySelectorAll('p'));
    if (paragraphs.length < 2) throw new Error('Expected at least two paragraphs');

    const firstRect = paragraphs[0].getBoundingClientRect();
    const secondRect = paragraphs[1].getBoundingClientRect();
    return secondRect.top - firstRect.bottom;
  });

  expect(paragraphGap).toBeLessThanOrEqual(2);
});

test('Lexical editor mobile toolbar wraps and media buttons show icons only', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoSmokeEditor(page);

  await expect(page.getByRole('button', { name: '이미지 업로드' })).toHaveText('🏞️');
  await expect(page.getByRole('button', { name: '동영상 업로드' })).toHaveText('🎞️');
  await expect(page.getByRole('button', { name: '음성 파일 업로드' })).toHaveText('🎧');
  await expect(page.getByRole('button', { name: '음성 녹음 시작' })).toHaveText('🎙️');
  await expect(page.locator('.lexical-toolbar')).toHaveCSS('flex-wrap', 'wrap');
});

test('Lexical editor uploads selected images and inserts image html', async ({ page }) => {
  await mockUpload(page, '/uploads/smoke-selected-image.png');
  await gotoSmokeEditor(page);

  await page.locator('input[type="file"]').setInputFiles({
    name: 'selected-image.png',
    mimeType: 'image/png',
    buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  });

  await expectSyncedEditorHtmlToContain(page, ['<img', '/uploads/smoke-selected-image.png']);
  await expect(page.locator('[data-testid="editor-uploads"]')).toHaveText('0');
});

test('Lexical editor uploads pasted images and inserts image html', async ({ page }) => {
  await mockUpload(page, '/uploads/smoke-pasted-image.png');
  await gotoSmokeEditor(page);

  await pasteFile(page, {
    name: 'pasted-image.png',
    mimeType: 'image/png',
    bytes: [137, 80, 78, 71, 13, 10, 26, 10]
  });

  await expectSyncedEditorHtmlToContain(page, ['<img', '/uploads/smoke-pasted-image.png']);
  await expect(page.locator('[data-testid="editor-uploads"]')).toHaveText('0');
});

const citationPaste =
  '사용할 수 있습니다. [1] (https://www.samsung.com/sec/intelligent-eyewear/), [2] (https://www.youtube.com/watch?v=vD4BDwBipxs&t=25)\n\n• 호환 모델: 아이폰 13 이후 [1] (https://kbench.com/?q=node/283311)\n끝 문장';

/** @param {import('@playwright/test').Page} page @param {import('@playwright/test').Locator} editor */
async function expectCompactCitations(page, editor) {
  await expect(editor.locator('a')).toHaveCount(3);
  await expect(editor.locator('a').nth(1)).toHaveText('[2]');
  await expect(editor.locator('a').nth(1)).toHaveAttribute(
    'href',
    'https://www.youtube.com/watch?v=vD4BDwBipxs&t=25'
  );
  await expect(editor).not.toContainText('https://');
  await expect(editor.locator('a')).toHaveText(['[1]', '[2]', '[1]']);
  expect(await editor.evaluate((root) => /** @type {HTMLElement} */ (root).innerText)).toBe(
    '사용할 수 있습니다. [1], [2]\n\n• 호환 모델: 아이폰 13 이후 [1]\n끝 문장'
  );
  await expectSyncedEditorHtmlToContain(page, ['https://kbench.com/?q=node/283311']);
}

test('Lexical editor pastes AI search citations as short links', async ({ page }) => {
  const editor = await gotoSmokeEditor(page);
  await pasteText(page, citationPaste);
  await expectCompactCitations(page, editor);

  await page.keyboard.type(' 이어쓰기');
  await expect(editor).toContainText('끝 문장 이어쓰기');
  await expect(editor.locator('a')).toHaveText(['[1]', '[2]', '[1]']);
});

test('Lexical editor pastes AI search citations from a mobile keyboard as short links', async ({
  page
}) => {
  const editor = await gotoSmokeEditor(page);
  await editor.click();
  await page.evaluate(
    ({ selector, text }) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      document.querySelector(selector)?.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertFromPaste',
          dataTransfer: data
        })
      );
    },
    { selector: editorSelector, text: citationPaste }
  );
  await expectCompactCitations(page, editor);
});

test.describe('Android keyboard paste', () => {
  const galaxy = devices['Galaxy S9+'];
  test.use({
    userAgent: galaxy.userAgent,
    viewport: galaxy.viewport,
    deviceScaleFactor: galaxy.deviceScaleFactor,
    isMobile: galaxy.isMobile,
    hasTouch: galaxy.hasTouch
  });

  for (const inputType of ['insertFromPaste', 'insertText']) {
    test(`Lexical editor embeds a mobile YouTube link from ${inputType}`, async ({ page }) => {
      await mockOG(page);
      const editor = await gotoSmokeEditor(page);
      await editor.click();
      await page.evaluate(
        ({ selector, inputType }) => {
          document.querySelector(selector)?.dispatchEvent(
            new InputEvent('beforeinput', {
              bubbles: true,
              cancelable: true,
              inputType,
              data: 'https://youtu.be/dQw4w9WgXc'
            })
          );
        },
        { selector: editorSelector, inputType }
      );
      await expect(editor.locator('iframe')).toHaveCount(1);
      await expectSyncedEditorHtmlToContain(page, ['https://www.youtube.com/embed/dQw4w9WgXc']);
      await expect(editor).not.toContainText('https://youtu.be/dQw4w9WgXc');
    });
  }

  test('Lexical editor handles beforeinput plain text without losing its content', async ({
    page
  }) => {
    const editor = await gotoSmokeEditor(page);
    await editor.click();
    await page.evaluate((selector) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'mobile paste first\nsecond');
      document.querySelector(selector)?.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertFromPaste',
          dataTransfer: data
        })
      );
    }, editorSelector);
    await expectSyncedEditorHtmlToContain(page, ['mobile paste first', 'second']);
  });

  test('Lexical editor uploads an extensionless mobile clipboard image exactly once', async ({
    page
  }) => {
    let uploads = 0;
    await page.route('**/board/upload', async (route) => {
      uploads++;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ url: '/uploads/mobile-paste.png' })
      });
    });
    const editor = await gotoSmokeEditor(page);
    await editor.click();
    await page.evaluate((selector) => {
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'image', {
          type: 'image/png'
        })
      );
      document.querySelector(selector)?.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertFromPaste',
          dataTransfer: data
        })
      );
    }, editorSelector);
    await expect(editor.locator('img[src="/uploads/mobile-paste.png"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="editor-uploads"]')).toHaveText('0');
    expect(uploads).toBe(1);
  });

  test('Lexical editor uploads an image on Galaxy when paste event has empty clipboardData and falls back to navigator.clipboard.read()', async ({
    page
  }) => {
    let uploads = 0;
    await page.route('**/board/upload', async (route) => {
      uploads++;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ url: '/uploads/galaxy-paste.png' })
      });
    });
    const editor = await gotoSmokeEditor(page);
    await editor.click();

    await page.evaluate(() => {
      // @ts-ignore
      navigator.clipboard.read = async () => [
        {
          types: ['image/png'],
          getType: async () =>
            new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' })
        }
      ];
    });

    await page.evaluate((selector) => {
      const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
      // @ts-ignore
      pasteEvent.clipboardData = new DataTransfer();
      document.querySelector(selector)?.dispatchEvent(pasteEvent);
    }, editorSelector);

    await expect(editor.locator('img[src="/uploads/galaxy-paste.png"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="editor-uploads"]')).toHaveText('0');
    expect(uploads).toBe(1);
  });
});

test('Lexical editor embeds a clipboard YouTube link without duplicate URL text', async ({
  page
}) => {
  await mockOG(page);
  const editor = await gotoSmokeEditor(page);
  await pasteText(page, 'https://youtu.be/dQw4w9WgXc');
  await expect(editor.locator('iframe')).toHaveCount(1);
  await expect(editor).not.toContainText('https://youtu.be/dQw4w9WgXc');
});

test('Lexical editor preserves initial image html when syncing loaded content', async ({
  page
}) => {
  const initialHtml = [
    '<p>before image</p>',
    '<img src="/uploads/existing-image.png" alt="existing" style="max-width: 100%; height: auto; display: block; margin: 1em 0;">',
    '<p>after image</p>'
  ].join('');

  const editor = await gotoSmokeEditor(page, { initialHtml });

  await expect(editor.locator('img[src="/uploads/existing-image.png"]')).toHaveCount(1);
  await expectSyncedEditorHtmlToContain(page, [
    'before image',
    '<img',
    '/uploads/existing-image.png',
    'after image'
  ]);
});

test('Lexical editor uploads selected videos and inserts video html', async ({ page }) => {
  await mockUpload(page, '/uploads/smoke-video.mp4');
  await gotoSmokeEditor(page);

  await page.locator('input[type="file"]').setInputFiles({
    name: 'smoke-video.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from('smoke video')
  });
  await page.getByRole('button', { name: '업로드', exact: true }).click();

  await expectSyncedEditorHtmlToContain(page, ['<video', '/uploads/smoke-video.mp4']);
  await expect(page.locator('[data-testid="editor-uploads"]')).toHaveText('0');
});

test('Lexical editor uploads selected audio and inserts audio html', async ({ page }) => {
  await mockUpload(page, '/uploads/smoke-audio.m4a');
  await gotoSmokeEditor(page);

  await page.locator('input[type="file"]').setInputFiles({
    name: 'smoke-audio.m4a',
    mimeType: 'audio/mp4',
    buffer: Buffer.from('smoke audio')
  });

  await expectSyncedEditorHtmlToContain(page, ['<audio', '/uploads/smoke-audio.m4a']);
  await expect(page.locator('[data-testid="editor-uploads"]')).toHaveText('0');
});

test('Lexical editor creates OG cards from pasted URLs', async ({ page }) => {
  await mockOG(page);
  await gotoSmokeEditor(page);

  await pasteText(page, 'https://example.com/smoke-og');

  const html = page.locator('[data-testid="editor-html"]');
  await expect(html).toContainText('Smoke OG Title');
  await expect(html).toContainText('Smoke OG Description');
  await expect(html).toContainText('Smoke Site');
  await expect(html).toContainText('/og/smoke.png');
  await expect(html).toContainText('https://example.com/smoke-og');
  await expect(page.locator('[data-testid="editor-title"]')).toHaveText('Smoke OG Title');
});

// 저장 → 재진입을 반복해도 미디어 블록 주변 빈 줄이 늘어나면 안 된다 (수정 글 빈줄 누적 회귀).
test('Lexical editor keeps blank lines stable across save and reopen cycles around media', async ({
  page
}) => {
  /** 서버 저장 경로(write +page.server.js)와 같은 변환 */
  const serverRoundTrip = (/** @type {string} */ html) =>
    sanitizeArticleContent(html.replace(/<p>\s*<br\s*\/?>(\s|\u00A0)*<\/p>/g, '<br>'));
  const countBlankLines = (/** @type {string} */ html) => (html.match(/<br\b/gi) || []).length;

  let stored = serverRoundTrip(
    '<p>a</p><iframe src="https://www.youtube.com/embed/abc123" width="560" height="315"></iframe><p><br></p><p>b</p>'
  );
  const counts = [];
  for (let round = 0; round < 4; round += 1) {
    await gotoSmokeEditor(page, { initialHtml: stored });
    const html = (await page.locator('[data-testid="editor-html"]').textContent()) ?? '';
    counts.push(countBlankLines(html));
    stored = serverRoundTrip(html);
  }

  // 첫 저장 이후에는 값이 고정되어야 한다 (이전 버그: 저장할 때마다 +2씩 증가)
  expect(counts[2]).toBe(counts[1]);
  expect(counts[3]).toBe(counts[1]);
});
