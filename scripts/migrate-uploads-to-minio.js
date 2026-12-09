import fs from 'node:fs';
import path from 'node:path';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import mime from 'mime';

const requiredEnvironment = [
  'UPLOAD_PATH',
  'MINIO_ENDPOINT',
  'MINIO_ACCESS_KEY',
  'MINIO_SECRET_KEY',
  'MINIO_BUCKET'
];
for (const name of requiredEnvironment) {
  if (!process.env[name]) throw new Error(`${name} 환경변수가 필요합니다.`);
}

const uploadRoot = path.resolve(process.env.UPLOAD_PATH);
const endpointValue = process.env.MINIO_ENDPOINT;
const endpoint = new URL(
  /^[a-z][a-z\d+.-]*:\/\//i.test(endpointValue) ? endpointValue : `http://${endpointValue}`
);
const [bucket, ...prefixParts] = process.env.MINIO_BUCKET.split('/').filter(Boolean);
const objectPrefix = prefixParts.join('/');
const dryRun = process.env.MINIO_MIGRATION_DRY_RUN === 'true';
const concurrency = Math.max(1, Math.min(8, Number(process.env.MINIO_MIGRATION_CONCURRENCY) || 3));

const s3 = new S3Client({
  endpoint: endpoint.origin,
  region: process.env.MINIO_REGION || 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY,
    secretAccessKey: process.env.MINIO_SECRET_KEY
  }
});

/** @returns {string[]} */
function findFiles() {
  /** @type {string[]} */
  const files = [];
  /** @param {string} directory */
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(entryPath);
      else if (entry.isFile()) files.push(entryPath);
    }
  }
  walk(uploadRoot);
  return files;
}

/** @param {unknown} cause */
function isMissingObject(cause) {
  if (!cause || typeof cause !== 'object') return false;
  const rec = /** @type {Record<string, any>} */ (cause);
  return (
    rec.$metadata?.httpStatusCode === 404 ||
    ['NoSuchKey', 'NotFound', 'NoSuchObject'].includes(String(rec.code ?? '')) ||
    ['NoSuchKey', 'NotFound', 'NoSuchObject'].includes(String(rec.name ?? ''))
  );
}

/** @param {string} filePath */
function objectKey(filePath) {
  const relativePath = path.relative(uploadRoot, filePath).split(path.sep).join('/');
  return objectPrefix ? `${objectPrefix}/${relativePath}` : relativePath;
}

let uploaded = 0;
let skipped = 0;
let completed = 0;
const files = findFiles();

/** @param {string} filePath */
async function migrateFile(filePath) {
  const key = objectKey(filePath);
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    skipped += 1;
  } catch (cause) {
    if (!isMissingObject(cause)) throw cause;
    if (!dryRun) {
      const stat = fs.statSync(filePath);
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: fs.createReadStream(filePath),
          ContentLength: stat.size,
          ContentType: mime.getType(filePath) || 'application/octet-stream',
          Metadata: {
            'original-filename': encodeURIComponent(path.basename(filePath)),
            uploader: encodeURIComponent('legacy-local-import'),
            'uploaded-at': stat.mtime.toISOString()
          }
        })
      );
    }
    uploaded += 1;
  }

  completed += 1;
  if (completed % 25 === 0 || completed === files.length) {
    console.log(JSON.stringify({ completed, total: files.length, uploaded, skipped, dryRun }));
  }
}

for (let index = 0; index < files.length; index += concurrency) {
  await Promise.all(files.slice(index, index + concurrency).map(migrateFile));
}

console.log(JSON.stringify({ status: 'complete', total: files.length, uploaded, skipped, dryRun }));
