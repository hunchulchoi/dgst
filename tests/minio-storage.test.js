// @ts-nocheck -- Constructor mocks intentionally implement only the exercised S3 surface.
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  S3Client: vi.fn()
}));

vi.mock('$app/env/private', () => ({
  MINIO_ENDPOINT: 'https://minio.example.com:9443',
  MINIO_ACCESS_KEY: 'access',
  MINIO_SECRET_KEY: 'secret',
  MINIO_BUCKET: 'local/dgst',
  MINIO_REGION: 'ap-northeast-2'
}));

vi.mock('@aws-sdk/client-s3', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    S3Client: mocks.S3Client
  };
});

describe('MinIO storage', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.S3Client.mockImplementation(
      class {
        send = mocks.send;
      }
    );
  });

  it('parses endpoint configuration and preserves upload audit metadata', async () => {
    mocks.send.mockResolvedValue({ ETag: '"etag"' });
    const { putUploadObject } = await import('../src/lib/server/minioStorage.js');

    const res = await putUploadObject({
      key: 'jjal/2026/7/30/stored.webp',
      body: Buffer.from('image'),
      contentType: 'image/webp',
      originalFileName: '한글 원본.jpg',
      uploader: 'person@example.com',
      uploadedAt: new Date('2026-07-30T01:02:03.000Z')
    });

    expect(res).toEqual({ etag: '"etag"' });
    expect(mocks.S3Client).toHaveBeenCalledWith({
      endpoint: 'https://minio.example.com:9443',
      region: 'ap-northeast-2',
      forcePathStyle: true,
      credentials: {
        accessKeyId: 'access',
        secretAccessKey: 'secret'
      }
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const cmd = mocks.send.mock.calls[0][0];
    expect(cmd.input).toEqual(
      expect.objectContaining({
        Bucket: 'local',
        Key: 'dgst/jjal/2026/7/30/stored.webp',
        Body: expect.any(Buffer),
        ContentLength: 5,
        ContentType: 'image/webp',
        Metadata: {
          'original-filename': encodeURIComponent('한글 원본.jpg'),
          uploader: encodeURIComponent('person@example.com'),
          'uploaded-at': '2026-07-30T01:02:03.000Z'
        }
      })
    );
  });

  it('returns decoded metadata and a partial stream for range downloads', async () => {
    const stream = Readable.from([Buffer.from('partial-bytes')]);
    mocks.send
      .mockResolvedValueOnce({
        ContentLength: 100,
        ETag: '"etag"',
        LastModified: new Date('2026-07-30T01:02:03.000Z'),
        ContentType: 'video/mp4',
        Metadata: {
          'original-filename': encodeURIComponent('원본 영상.mp4'),
          uploader: encodeURIComponent('person@example.com'),
          'uploaded-at': '2026-07-30T01:02:03.000Z'
        }
      })
      .mockResolvedValueOnce({ Body: stream });
    const { getUploadObject } = await import('../src/lib/server/minioStorage.js');

    const result = await getUploadObject('jjal/video.mp4', { offset: 10, length: 20 });

    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.send.mock.calls[0][0].input).toEqual({
      Bucket: 'local',
      Key: 'dgst/jjal/video.mp4'
    });
    expect(mocks.send.mock.calls[1][0].input).toEqual({
      Bucket: 'local',
      Key: 'dgst/jjal/video.mp4',
      Range: 'bytes=10-29'
    });
    expect(result).toMatchObject({
      stream,
      size: 100,
      contentType: 'video/mp4',
      originalFileName: '원본 영상.mp4',
      uploader: 'person@example.com',
      uploadedAt: '2026-07-30T01:02:03.000Z'
    });
  });

  it('normalizes S3 404 errors with code=NotFound for callers', async () => {
    const err = Object.assign(new Error('NotFound'), {
      name: 'NotFound',
      $metadata: { httpStatusCode: 404 }
    });
    mocks.send.mockRejectedValue(err);
    const { statUploadObject } = await import('../src/lib/server/minioStorage.js');

    await expect(statUploadObject('jjal/missing.png')).rejects.toMatchObject({ code: 'NotFound' });
  });
});
