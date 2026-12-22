import logger from '#lib/util/logger.js';

const DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const SEND_TIMEOUT_MS = 5000;
/** @type {Map<string, number>} */
const recentlySent = new Map();

/**
 * 같은 key의 알림은 DEDUPE_WINDOW_MS 동안 한 번만 보낸다 (같은 실패가 반복되어 메시지가 쏟아지지 않게).
 * TELEGRAM_BOT_TOKEN 또는 TELEGRAM_CHAT_ID가 없으면 아무것도 하지 않는다.
 * 전송 실패가 호출자(업로드 응답)에 영향을 주지 않도록 예외를 던지지 않는다.
 *
 * @param {{ key: string, text: string, now?: number, fetchImpl?: typeof fetch, env?: NodeJS.ProcessEnv }} params
 * @returns {Promise<'sent' | 'skipped-disabled' | 'skipped-duplicate' | 'failed'>}
 */
export async function sendTelegramAlert({
  key,
  text,
  now = Date.now(),
  fetchImpl = fetch,
  env = process.env
}) {
  const token = env.TELEGRAM_BOT_TOKEN;
  const chatId = env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return 'skipped-disabled';

  for (const [existingKey, sentAt] of recentlySent) {
    if (now - sentAt > DEDUPE_WINDOW_MS) recentlySent.delete(existingKey);
  }
  if (recentlySent.has(key)) return 'skipped-duplicate';
  recentlySent.set(key, now);

  /** @type {Record<string, unknown>} */
  const body = {
    chat_id: chatId,
    text: text.slice(0, 3800),
    disable_web_page_preview: true
  };
  const threadId = Number(env.TELEGRAM_MESSAGE_THREAD_ID);
  if (Number.isInteger(threadId) && threadId > 0) body.message_thread_id = threadId;

  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
    });
    if (!response.ok) {
      logger.warn({ message: 'telegram alert rejected', status: response.status, key });
      return 'failed';
    }
    return 'sent';
  } catch (error) {
    logger.warn({
      message: 'telegram alert failed',
      key,
      errorMessage: error instanceof Error ? error.message : String(error)
    });
    return 'failed';
  }
}

/** @param {number | undefined} bytes */
export function formatBytesForAlert(bytes) {
  if (!Number.isFinite(bytes)) return '알 수 없음';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)}MB`;
  return `${Math.round(bytes / 1024)}KB`;
}
