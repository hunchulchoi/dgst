// @ts-nocheck
import { describe, expect, it } from 'vitest';
import { forViewer } from '../src/lib/server/board/viewerJson.js';

const item = {
  id: 'c1',
  content: 'hi',
  email: 'writer@example.com',
  modifiedEmail: 'writer@example.com',
  likes: ['fan@example.com']
};

describe('forViewer', () => {
  it('marks the writer and hides every email', () => {
    expect(forViewer(item, 'writer@example.com')).toEqual({
      id: 'c1',
      content: 'hi',
      mine: true,
      liked: false
    });
    expect(forViewer(item, 'fan@example.com')).toMatchObject({ mine: false, liked: true });
  });

  it.each([undefined, null, ''])('gives visitors (%s) nothing of their own', (viewer) => {
    const out = forViewer({ ...item, email: viewer }, viewer);
    expect(out).toEqual({ id: 'c1', content: 'hi', mine: false, liked: false });
  });
});
