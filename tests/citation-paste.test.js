import { describe, expect, it } from 'vitest';
import { citationsToMarkdownLinks, splitCitationText } from '../src/lib/util/citationPaste.js';

describe('AI search citation paste', () => {
  it('splits "[n] (url)" citations out of pasted text', () => {
    expect(
      splitCitationText(
        '사용할 수 있습니다. [1] (https://www.samsung.com/sec/a/), [2] (https://www.youtube.com/watch?v=vD4&t=25)\n다음 줄'
      )
    ).toEqual([
      { type: 'text', text: '사용할 수 있습니다. ' },
      { type: 'citation', label: '[1]', url: 'https://www.samsung.com/sec/a/' },
      { type: 'text', text: ', ' },
      { type: 'citation', label: '[2]', url: 'https://www.youtube.com/watch?v=vD4&t=25' },
      { type: 'text', text: '\n다음 줄' }
    ]);
  });

  it('leaves text without citations alone', () => {
    expect(splitCitationText('그냥 글 [1] 그리고 (https://example.com)')).toBeNull();
    expect(splitCitationText('[1]\n(https://example.com)')).toBeNull();
  });

  it('turns citations into markdown links', () => {
    expect(citationsToMarkdownLinks('- 항목 [1] (https://example.com/a)')).toBe(
      '- 항목 [\\[1\\]](https://example.com/a)'
    );
  });
});
