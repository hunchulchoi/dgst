import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const articlePage = readFileSync(
  'src/routes/board/[boardId=boardId]/[[pageNo=integer]]/[articleId]/+page.svelte',
  'utf8'
);
const editor = readFileSync('src/lib/components/LexicalEditor.svelte', 'utf8');

describe('article paragraph spacing', () => {
  it('shows Enter-created paragraphs with the same zero gap as the editor', () => {
    expect(editor).toMatch(/:global\(\.lexical-paragraph\)\s*\{\s*margin:\s*0;/);
    expect(articlePage).toMatch(/\.article-content > p\s*\{\s*margin:\s*0;/);
  });
});
