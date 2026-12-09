import path from 'node:path';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const apply = process.argv.includes('--apply');
const requiredEnvironment = [
  'DATABASE_URL',
  'MINIO_ENDPOINT',
  'MINIO_ACCESS_KEY',
  'MINIO_SECRET_KEY',
  'MINIO_BUCKET'
];

for (const name of requiredEnvironment) {
  if (!process.env[name]) throw new Error(`${name} environment variable is required`);
}

const endpointValue = process.env.MINIO_ENDPOINT;
const endpoint = new URL(
  /^[a-z][a-z\d+.-]*:\/\//i.test(endpointValue) ? endpointValue : `http://${endpointValue}`
);
const [bucket, ...prefixParts] = process.env.MINIO_BUCKET.split('/').filter(Boolean);
const objectPrefix = prefixParts.join('/');
const s3 = new S3Client({
  endpoint: endpoint.origin,
  region: process.env.MINIO_REGION || 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY,
    secretAccessKey: process.env.MINIO_SECRET_KEY
  }
});
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL })
});

/** @param {AsyncIterable<Uint8Array | Buffer>} stream */
async function streamBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** @param {string} photo */
function profileObjectKey(photo) {
  if (!photo.startsWith('/images/profiles/')) return null;
  const sourceKey = photo.slice('/images/'.length);
  const parsed = path.posix.parse(sourceKey);
  return `${parsed.dir}/${parsed.name}.animated.webp`;
}

/** @param {string} key */
function withPrefix(key) {
  return objectPrefix ? `${objectPrefix}/${key}` : key;
}

const users = await prisma.user.findMany({
  where: { photo: { startsWith: '/images/profiles/' } },
  select: { id: true, photo: true }
});
let converted = 0;
let skipped = 0;
let failed = 0;

for (const user of users) {
  if (!user.photo) continue;
  const destinationKey = profileObjectKey(user.photo);
  if (!destinationKey) {
    skipped += 1;
    continue;
  }
  const destinationPhoto = `/images/${destinationKey}`;

  try {
    if (!apply) {
      console.log(
        JSON.stringify({
          action: 'would-convert',
          userId: user.id,
          from: user.photo,
          to: destinationPhoto
        })
      );
      converted += 1;
      continue;
    }

    const sourceKey = user.photo.slice('/images/'.length);
    const [source, sourceStat] = await Promise.all([
      s3.send(new GetObjectCommand({ Bucket: bucket, Key: withPrefix(sourceKey) })),
      s3.send(new HeadObjectCommand({ Bucket: bucket, Key: withPrefix(sourceKey) }))
    ]);
    const sharp = (await import('sharp')).default;
    const body = await sharp(
      await streamBuffer(/** @type {AsyncIterable<Uint8Array>} */ (source.Body)),
      { animated: true }
    )
      .rotate()
      .webp({ quality: 85, effort: 4 })
      .toBuffer();
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: withPrefix(destinationKey),
        Body: body,
        ContentLength: body.length,
        ContentType: 'image/webp',
        Metadata: {
          'original-filename': sourceStat.Metadata?.['original-filename'] || '',
          uploader: 'profile-animation-migration',
          'uploaded-at': new Date().toISOString()
        }
      })
    );
    await prisma.user.updateMany({
      where: { id: user.id, photo: user.photo },
      data: { photo: destinationPhoto }
    });
    converted += 1;
    console.log(
      JSON.stringify({
        action: 'converted',
        userId: user.id,
        from: user.photo,
        to: destinationPhoto
      })
    );
  } catch (error) {
    failed += 1;
    console.error(
      JSON.stringify({ action: 'failed', userId: user.id, photo: user.photo, error: String(error) })
    );
  }
}

await prisma.$disconnect();
console.log(
  JSON.stringify({
    status: failed ? 'completed-with-failures' : 'complete',
    apply,
    converted,
    skipped,
    failed
  })
);
process.exitCode = failed ? 1 : 0;
