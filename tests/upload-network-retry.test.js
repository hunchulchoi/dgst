import { describe, expect, it, vi } from 'vitest';

import { retryOnNetworkError, UPLOAD_NETWORK_ERROR_MESSAGE } from '../src/lib/util/uploadRetry.js';
import { BOARD_UPLOAD_CHUNK_THRESHOLD_BYTES } from '../src/lib/util/uploadLimits.js';

const noWait = async () => {};

describe('retryOnNetworkError', () => {
  it('returns the first success without waiting', async () => {
    const send = vi.fn().mockResolvedValue('ok');
    const wait = vi.fn(noWait);
    await expect(retryOnNetworkError(send, { wait })).resolves.toBe('ok');
    expect(send).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it('retries network failures and then succeeds', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error(UPLOAD_NETWORK_ERROR_MESSAGE))
      .mockRejectedValueOnce(new Error(UPLOAD_NETWORK_ERROR_MESSAGE))
      .mockResolvedValue('ok');
    const waits = [];
    const wait = async (ms) => {
      waits.push(ms);
    };
    await expect(retryOnNetworkError(send, { attempts: 3, baseDelayMs: 500, wait })).resolves.toBe(
      'ok'
    );
    expect(send).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([500, 1000]);
  });

  it('gives up after the last attempt with the network error', async () => {
    const send = vi.fn().mockRejectedValue(new Error(UPLOAD_NETWORK_ERROR_MESSAGE));
    await expect(retryOnNetworkError(send, { attempts: 3, wait: noWait })).rejects.toThrow(
      UPLOAD_NETWORK_ERROR_MESSAGE
    );
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('does not retry non-network errors', async () => {
    const send = vi.fn().mockRejectedValue(new Error('Upload request was aborted'));
    await expect(retryOnNetworkError(send, { wait: noWait })).rejects.toThrow('aborted');
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('upload chunk threshold', () => {
  it('chunks mid-size files so a dropped mobile connection only retries one piece', () => {
    expect(BOARD_UPLOAD_CHUNK_THRESHOLD_BYTES).toBeLessThanOrEqual(8 * 1024 * 1024);
  });
});
