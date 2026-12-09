import { Readable } from 'node:stream';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import {
  MINIO_ACCESS_KEY,
  MINIO_BUCKET,
  MINIO_ENDPOINT,
  MINIO_REGION,
  MINIO_SECRET_KEY
} from '$app/env/private';

/** @type {S3Client | undefined} */
let client;

function getConfig() {
  if (!MINIO_ENDPOINT || !MINIO_ACCESS_KEY || !MINIO_SECRET_KEY || !MINIO_BUCKET) {
    throw new Error(
      'MINIO_ENDPOINT, MINIO_ACCESS_KEY, MINIO_SECRET_KEY, MINIO_BUCKET 환경변수가 필요합니다.'
    );
  }

  const endpoint = new URL(
    /^[a-z][a-z\d+.-]*:\/\//i.test(MINIO_ENDPOINT) ? MINIO_ENDPOINT : `http://${MINIO_ENDPOINT}`
  );
  if (endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    throw new Error('MINIO_ENDPOINT에는 호스트와 포트만 지정해야 합니다.');
  }

  const useSSL = endpoint.protocol === 'https:';
  if (!useSSL && endpoint.protocol !== 'http:') {
    throw new Error('MINIO_ENDPOINT는 http 또는 https URL이어야 합니다.');
  }

  const [bucket, ...prefixParts] = MINIO_BUCKET.split('/').filter(Boolean);
  if (!bucket) throw new Error('MINIO_BUCKET에 버킷명을 지정해야 합니다.');
  if (prefixParts.some((part) => part === '.' || part === '..')) {
    throw new Error('MINIO_BUCKET 객체 접두사에 상대 경로를 사용할 수 없습니다.');
  }

  return {
    bucket,
    prefix: prefixParts.join('/'),
    clientOptions: {
      endpoint: endpoint.origin,
      region: MINIO_REGION || 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: MINIO_ACCESS_KEY,
        secretAccessKey: MINIO_SECRET_KEY
      }
    }
  };
}

/** @param {string} key */
function resolveObjectKey(key) {
  const { prefix } = getConfig();
  return prefix ? `${prefix}/${key}` : key;
}

function getClient() {
  if (!client) {
    client = new S3Client(getConfig().clientOptions);
  }
  return client;
}

/**
 * Normalize S3 404/NotFound errors so callers checking `err.code` continue working.
 * @param {unknown} err
 * @returns {never}
 */
function rethrowStorageError(err) {
  if (err && typeof err === 'object') {
    const rec = /** @type {Record<string, any>} */ (err);
    const status = rec.$metadata?.httpStatusCode;
    const name = String(rec.name || rec.Code || '');
    if (
      !rec.code &&
      (status === 404 || name === 'NotFound' || name === 'NoSuchKey' || name === 'NoSuchObject')
    ) {
      rec.code = name || 'NotFound';
    }
  }
  throw err;
}

/** @param {string} value */
function encodeMetadata(value) {
  return encodeURIComponent(value || '');
}

/** @param {unknown} value */
function decodeMetadata(value) {
  if (typeof value !== 'string') return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * @param {Record<string, string | undefined>} metadata
 * @param {string} key
 */
function metadataValue(metadata, key) {
  return metadata?.[key] ?? metadata?.[`x-amz-meta-${key}`] ?? metadata?.[`X-Amz-Meta-${key}`];
}

/**
 * @param {unknown} body
 * @returns {Readable}
 */
function toNodeReadable(body) {
  if (body instanceof Readable) return body;
  if (body && typeof (/** @type {any} */ (body).pipe) === 'function') {
    return /** @type {Readable} */ (body);
  }
  if (body && typeof (/** @type {any} */ (body)[Symbol.asyncIterator]) === 'function') {
    return Readable.from(/** @type {AsyncIterable<any>} */ (body));
  }
  throw new Error('S3 object response did not contain a readable stream');
}

/**
 * @param {{
 *   key: string,
 *   body: Buffer,
 *   contentType: string,
 *   originalFileName: string,
 *   uploader: string,
 *   uploadedAt: Date,
 *   sourceEtag?: string
 * }} upload
 */
export async function putUploadObject(upload) {
  const { bucket } = getConfig();
  /** @type {Record<string, string>} */
  const metadata = {
    'original-filename': encodeMetadata(upload.originalFileName),
    uploader: encodeMetadata(upload.uploader),
    'uploaded-at': upload.uploadedAt.toISOString()
  };
  if (upload.sourceEtag) {
    metadata['source-etag'] = encodeMetadata(upload.sourceEtag);
  }

  try {
    const res = await getClient().send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: resolveObjectKey(upload.key),
        Body: upload.body,
        ContentLength: upload.body.length,
        ContentType: upload.contentType,
        Metadata: metadata
      })
    );
    return { etag: res.ETag };
  } catch (err) {
    rethrowStorageError(err);
  }
}

/**
 * @param {string} key
 * @param {{ offset: number, length: number } | undefined} range
 * @param {Awaited<ReturnType<typeof statUploadObject>>} [knownMetadata]
 */
export async function getUploadObject(key, range, knownMetadata) {
  const { bucket } = getConfig();
  const s3 = getClient();
  const metadata = knownMetadata || (await statUploadObject(key));
  const objectKey = resolveObjectKey(key);

  try {
    const res = await s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        ...(range ? { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` } : {})
      })
    );
    return {
      stream: toNodeReadable(res.Body),
      ...metadata
    };
  } catch (err) {
    rethrowStorageError(err);
  }
}

/** @param {string} key */
export async function statUploadObject(key) {
  const { bucket } = getConfig();
  try {
    const stat = await getClient().send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: resolveObjectKey(key)
      })
    );
    const metadata = stat.Metadata || {};

    return {
      size: stat.ContentLength ?? 0,
      etag: stat.ETag,
      lastModified: stat.LastModified,
      contentType:
        stat.ContentType || metadataValue(metadata, 'content-type') || 'application/octet-stream',
      originalFileName: decodeMetadata(metadataValue(metadata, 'original-filename')),
      uploader: decodeMetadata(metadataValue(metadata, 'uploader')),
      uploadedAt: metadataValue(metadata, 'uploaded-at'),
      sourceEtag: decodeMetadata(metadataValue(metadata, 'source-etag'))
    };
  } catch (err) {
    rethrowStorageError(err);
  }
}
