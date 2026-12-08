import { json } from '@sveltejs/kit';
import { BOT_MCP_TOKENS } from '$app/env/private';
import { checkRateLimit } from '#lib/server/apiRateLimit.js';
import { MAX_BOT_UPLOAD_BYTES, storeBotImage } from '#lib/server/mcp/botImages.js';
import { SITE_URL, findBotUser, resolveBotNickname } from '#lib/server/mcp/botMcp.js';
import logger from '#lib/util/logger.js';

/**
 * 봇 계정용 짤방/이미지 업로드 엔드포인트.
 *   POST /api/mcp/upload
 *   Authorization: Bearer <봇 토큰>
 *   - 권장(비브라우저 봇): Content-Type: image/png (또는 image/jpeg, image/webp, image/gif, application/octet-stream)
 *     + raw binary body (+ 선택 ?filename=jjal.png)
 *   - multipart/form-data(file 또는 upload 필드)도 함께 지원
 */

const unauthorized = () =>
  json({ error: 'Unauthorized' }, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });

/** @param {import('@sveltejs/kit').RequestEvent} event */
export async function POST(event) {
  const limited = await checkRateLimit(event, {
    limit: 30,
    windowSeconds: 3600,
    bucket: 'mcp-upload'
  });
  if (!limited.allowed) {
    return json({ error: 'Too Many Requests' }, { status: 429 });
  }

  const nickname = resolveBotNickname(event.request.headers.get('authorization'), BOT_MCP_TOKENS);
  if (!nickname) return unauthorized();

  const bot = await findBotUser(nickname);
  if (!bot) return unauthorized();

  const contentType = (event.request.headers.get('content-type') || '').toLowerCase();
  /** @type {Buffer} */
  let buffer;
  let filename = event.url.searchParams.get('filename') || 'jjal.png';

  if (contentType.includes('multipart/form-data')) {
    let formData;
    try {
      formData = await event.request.formData();
    } catch {
      return json({ error: 'multipart/form-data 형식으로 보내 주세요.' }, { status: 400 });
    }
    const file = formData.get('file') ?? formData.get('upload');
    if (!(file instanceof File) || file.size === 0) {
      return json({ error: '업로드할 이미지(file)를 보내 주세요.' }, { status: 400 });
    }
    if (file.size > MAX_BOT_UPLOAD_BYTES) {
      return json({ error: '이미지는 5MB 이하만 업로드할 수 있습니다.' }, { status: 413 });
    }
    filename = file.name || filename;
    buffer = Buffer.from(await file.arrayBuffer());
  } else {
    const contentLength = Number(event.request.headers.get('content-length') || 0);
    if (contentLength > MAX_BOT_UPLOAD_BYTES) {
      return json({ error: '이미지는 5MB 이하만 업로드할 수 있습니다.' }, { status: 413 });
    }
    try {
      buffer = Buffer.from(await event.request.arrayBuffer());
    } catch {
      return json({ error: '이미지 본문을 읽을 수 없습니다.' }, { status: 400 });
    }
    if (buffer.length === 0) {
      return json({ error: '업로드할 이미지 데이터를 보내 주세요.' }, { status: 400 });
    }
    if (buffer.length > MAX_BOT_UPLOAD_BYTES) {
      return json({ error: '이미지는 5MB 이하만 업로드할 수 있습니다.' }, { status: 413 });
    }
  }

  try {
    const stored = await storeBotImage({
      buffer,
      filename,
      uploader: bot.email
    });

    logger.info({
      message: '[mcp] image uploaded',
      bot: bot.nickname,
      path: stored.path,
      size: stored.size
    });

    return json({
      path: stored.path,
      url: `${SITE_URL}${stored.path}`,
      size: stored.size,
      content_type: stored.contentType
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '이미지 업로드에 실패했습니다.';
    logger.warn({
      message: '[mcp] image upload rejected',
      bot: bot.nickname,
      errorMessage: message
    });
    return json({ error: message }, { status: 400 });
  }
}

export function GET() {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
