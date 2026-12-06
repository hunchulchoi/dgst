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

describe('AI search citations in comments', () => {
  const pasted =
    '사용할 수 있습니다. [1] (https://www.samsung.com/sec/intelligent-eyewear/), [2] (https://www.youtube.com/watch?v=vD4BDwBipxs&t=25)\n\n• 호환 모델: 아이폰 13 이후 [1] (https://kbench.com/?q=node/283311)';

  it('shows citations as short links without embeds or long addresses', async () => {
    const { viewComment } = await import('../src/lib/util/embeder.js');
    const rendered = viewComment(pasted);

    expect(rendered).toBe(
      '사용할 수 있습니다. <a href="https://www.samsung.com/sec/intelligent-eyewear/" target="_blank" rel="noopener noreferrer">[1]</a>, <a href="https://www.youtube.com/watch?v=vD4BDwBipxs&amp;t=25" target="_blank" rel="noopener noreferrer">[2]</a><br /><br />• 호환 모델: 아이폰 13 이후 <a href="https://kbench.com/?q=node/283311" target="_blank" rel="noopener noreferrer">[1]</a>'
    );
  });

  it('shows citations as short links inside markdown comments', async () => {
    const { viewComment } = await import('../src/lib/util/embeder.js');
    const rendered = viewComment(
      '**요약**\n- 항목 [1] (https://www.youtube.com/watch?v=vD4BDwBipxs)'
    );

    expect(rendered).toContain('<strong>요약</strong>');
    expect(rendered).toContain(
      '<a href="https://www.youtube.com/watch?v=vD4BDwBipxs" target="_blank" rel="noopener noreferrer">[1]</a>'
    );
    expect(rendered).not.toContain('<iframe');
    expect(rendered).not.toContain('>https://');
  });

  it('still embeds and links addresses written outside citations', async () => {
    const { viewComment } = await import('../src/lib/util/embeder.js');
    const rendered = viewComment(
      '영상 https://youtu.be/abc123xyz89 출처 [1] (https://example.com/a) 링크 https://example.com/post'
    );

    expect(rendered).toContain('src="https://www.youtube.com/embed/abc123xyz89"');
    expect(rendered).toContain('>https://example.com/post</a>');
    expect(rendered).toContain(
      '<a href="https://example.com/a" target="_blank" rel="noopener noreferrer">[1]</a>'
    );
  });

  it('leaves citation links out of the link preview search', async () => {
    const { stripCitations } = await import('../src/lib/util/citationPaste.js');
    expect(stripCitations(pasted)).not.toContain('https://');
  });
});
