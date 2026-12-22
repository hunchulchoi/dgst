export const UPLOAD_NETWORK_ERROR_MESSAGE = 'Upload network request failed';

/**
 * 네트워크 단계에서 끊긴 업로드만 다시 시도한다. 서버 응답(4xx/5xx)이나
 * 사용자 중단은 재시도하지 않는다.
 *
 * @template T
 * @param {() => Promise<T>} send
 * @param {{ attempts?: number, baseDelayMs?: number, wait?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<T>}
 */
export async function retryOnNetworkError(send, options = {}) {
  const attempts = options.attempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const wait =
    options.wait ??
    ((/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      const isNetworkError =
        error instanceof Error && error.message === UPLOAD_NETWORK_ERROR_MESSAGE;
      if (!isNetworkError || attempt >= attempts) throw error;
      await wait(attempt * baseDelayMs);
    }
  }
}
