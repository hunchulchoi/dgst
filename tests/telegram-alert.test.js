import { describe, expect, it, vi } from 'vitest';

import { formatBytesForAlert, sendTelegramAlert } from '../src/lib/server/telegramAlert.js';

const env = { TELEGRAM_BOT_TOKEN: 'tkn', TELEGRAM_CHAT_ID: '-100123' };

describe('sendTelegramAlert', () => {
  it('does nothing when the bot token or chat id is missing', async () => {
    const fetchImpl = vi.fn();
    const result = await sendTelegramAlert({ key: 'a', text: 'hi', fetchImpl, env: {} });
    expect(result).toBe('skipped-disabled');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('posts the message to the Telegram sendMessage API', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const result = await sendTelegramAlert({
      key: 'a',
      text: '사진 업로드 실패',
      fetchImpl,
      env: { ...env, TELEGRAM_MESSAGE_THREAD_ID: '7' }
    });
    expect(result).toBe('sent');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.telegram.org/bottkn/sendMessage');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      chat_id: '-100123',
      message_thread_id: 7,
      text: '사진 업로드 실패'
    });
  });

  it('suppresses repeats of the same key inside the dedupe window', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const first = await sendTelegramAlert({ key: 'dup', text: 'x', fetchImpl, env, now: 1000 });
    const second = await sendTelegramAlert({ key: 'dup', text: 'x', fetchImpl, env, now: 2000 });
    const later = await sendTelegramAlert({
      key: 'dup',
      text: 'x',
      fetchImpl,
      env,
      now: 1000 + 11 * 60 * 1000
    });
    expect([first, second, later]).toEqual(['sent', 'skipped-duplicate', 'sent']);
  });

  it('reports failures without throwing', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'));
    await expect(
      sendTelegramAlert({ key: 'err', text: 'x', fetchImpl, env, now: 5 })
    ).resolves.toBe('failed');
  });
});

describe('formatBytesForAlert', () => {
  it('formats sizes for the alert text', () => {
    expect(formatBytesForAlert(1789370)).toBe('1.71MB');
    expect(formatBytesForAlert(545274)).toBe('532KB');
    expect(formatBytesForAlert(undefined)).toBe('알 수 없음');
  });
});
