import sharp from 'sharp';
import { getUploadObject, putUploadObject, statUploadObject } from '#lib/server/minioStorage.js';
import logger from '#lib/util/logger.js';

/** 봇에게 보여줄 이미지: 사이트에 올라간 이미지(/images/...)만, 긴 변 1024px JPEG로 줄여서. */

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_BOT_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_PIXELS = 25_000_000;
const MAX_UPLOAD_WIDTH = 1400;
const ALLOWED_UPLOAD_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif']);
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * 본문 HTML의 <img src>에서 사이트 이미지 경로만 뽑는다. 외부 이미지는 받지 않는다.
 * @param {string} html
 * @returns {string[]}
 */
export function siteImagePaths(html) {
  /** @type {string[]} */
  const out = [];
  for (const m of String(html ?? '').matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)) {
    const src = toSiteImagePath(m[1]);
    if (src && !out.includes(src)) out.push(src);
  }
  return out;
}

/**
 * @param {string | null | undefined} src
 * @returns {string | null}
 */
export function toSiteImagePath(src) {
  const p = String(src ?? '').replace(/^https:\/\/(www\.)?dgst\.me/, '');
  return SITE_IMAGE_PATH.test(p) && !p.includes('..') ? p : null;
}

/**
 * 봇이 글·댓글에 첨부할 수 있는 짤방 경로(/images/jjal/...)만 허용한다.
 * @param {string | null | undefined} src
 * @returns {string | null}
 */
export function toBotJjalPath(src) {
  const p = toSiteImagePath(src);
  return p && p.startsWith('/images/jjal/') ? p : null;
}

// File names may be Korean (e.g. 스크린샷_...webp), so allow any letter, not just \w.
const SITE_IMAGE_PATH = /^\/images\/[\p{L}\p{N}\p{M}_\-./%()+~]+$/u;

/**
 * Storage key for a site image path. The site decodes %-escapes in the URL
 * before looking up the object, so do the same here.
 * @param {string} imagePath /images/... 경로
 */
export function imageObjectKey(imagePath) {
  const raw = imagePath.replace(/^\/images\//, '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * @param {import('node:stream').Readable} stream
 * @param {number} limit
 */
async function readAll(stream, limit) {
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > limit) {
      stream.destroy();
      throw new Error('image too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * @param {string} imagePath /images/... 경로
 * @returns {Promise<string | null>} base64 JPEG
 */
export async function loadImageForModel(imagePath) {
  const key = imageObjectKey(imagePath);
  try {
    const stat = await statUploadObject(key);
    if (!stat.contentType.startsWith('image/') || stat.size > MAX_IMAGE_BYTES) return null;
    const { stream } = await getUploadObject(key, undefined, stat);
    const buf = await readAll(stream, MAX_IMAGE_BYTES);
    const jpeg = await sharp(buf, { animated: false })
      .rotate()
      .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return jpeg.toString('base64');
  } catch (err) {
    logger.warn({
      message: '[mcp] image load failed',
      imagePath,
      errorMessage: err instanceof Error ? err.message : String(err)
    });
    return null;
  }
}

/**
 * 봇이 업로드한 이미지를 검증하고 WebP(최대 폭 1400px, 애니메이션 유지)로 정화해 MinIO에 저장한다.
 * @param {{ buffer: Buffer, filename?: string, uploader: string }} input
 * @returns {Promise<{ path: string, size: number, contentType: string }>}
 */
export async function storeBotImage({ buffer, filename = 'jjal.png', uploader }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('이미지 파일이 비어 있습니다.');
  }
  if (buffer.length > MAX_BOT_UPLOAD_BYTES) {
    throw new Error('이미지는 5MB 이하만 업로드할 수 있습니다.');
  }

  let meta;
  try {
    meta = await sharp(buffer, { animated: true, limitInputPixels: MAX_UPLOAD_PIXELS }).metadata();
  } catch {
    throw new Error('유효한 이미지 파일(JPEG, PNG, WebP, GIF)이 아닙니다.');
  }
  if (!meta.format || !ALLOWED_UPLOAD_FORMATS.has(meta.format) || !meta.width || !meta.height) {
    throw new Error('지원하지 않는 이미지 형식입니다. (JPEG, PNG, WebP, GIF만 가능)');
  }

  const webp = await sharp(buffer, { animated: true, limitInputPixels: MAX_UPLOAD_PIXELS })
    .rotate()
    .resize({ width: MAX_UPLOAD_WIDTH, withoutEnlargement: true })
    .webp({ quality: 85, effort: 4 })
    .toBuffer();

  const now = new Date();
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  const year = kst.getUTCFullYear();
  const month = kst.getUTCMonth() + 1;
  const day = kst.getUTCDate();

  const emailPrefix = uploader.substring(0, 8).replace(/[^a-zA-Z0-9]/g, '') || 'bot';
  const rawBase = String(filename || 'jjal')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]+$/, '');
  const safeBase = rawBase.substring(0, 10).replace(/[^a-zA-Z0-9가-힣]/g, '_') || 'jjal';
  const fileName = `${emailPrefix}_${safeBase}_${now.getTime()}.webp`;
  const key = `jjal/${year}/${month}/${day}/${fileName}`;

  await putUploadObject({
    key,
    body: webp,
    contentType: 'image/webp',
    originalFileName: fileName,
    uploader,
    uploadedAt: now
  });

  return {
    path: `/images/${key}`,
    size: webp.length,
    contentType: 'image/webp'
  };
}
