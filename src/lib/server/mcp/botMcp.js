import crypto from 'node:crypto';
import { getPrisma } from '#lib/database/prisma.js';
import {
  createArticle,
  softDeleteArticleByOwner,
  toggleArticleLike
} from '#lib/server/board/articleRepo.js';
import {
  createComment,
  findCommentById,
  findOwnedActiveComment,
  softDeleteComment
} from '#lib/server/board/commentRepo.js';
import {
  deleteAlarmsByArticle,
  removeCommentFromAlarm,
  upsertAlarm
} from '#lib/server/alarm/alarmService.js';
import { bustBoardListCache } from '#lib/server/boardListLoad.js';
import { sanitizeArticleContent } from '#lib/server/sanitizeArticleContent.js';
import { validateArticleContent } from '#lib/util/articleContentValidation.js';
import logger from '#lib/util/logger.js';
import {
  MAX_BOT_UPLOAD_BYTES,
  loadImageForModel,
  storeBotImage,
  toBotJjalPath,
  toSiteImagePath
} from './botImages.js';
import { describeYoutube, loadYoutubeThumb } from './botYoutube.js';
import { BOT_MARK, isSimilarComment } from './botSimilarity.js';
import skillMarkdown from './bot-skill/SKILL.md?raw';

/**
 * 봇 계정용 MCP 서버 (Streamable HTTP, stateless, JSON 응답만).
 * 토큰 → 봇 닉네임 매핑은 BOT_MCP_TOKENS 환경변수({"<토큰 sha256 hex 또는 토큰 원문>": "닉네임"})에 둔다.
 * grade가 'bot'인 계정만 쓸 수 있다.
 */

export const SITE_URL = 'https://www.dgst.me';
export const BOARDS = ['free'];
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
// 봇은 작성 72시간 이내 글과 그 댓글만 보고 쓸 수 있다 (사이트 댓글 규칙과 동일)
const VISIBLE_MS = 72 * 60 * 60 * 1000;
const visibleSince = () => new Date(Date.now() - VISIBLE_MS);
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** @param {Date} createdAt */
const ageHours = (createdAt) => Math.floor((Date.now() - createdAt.getTime()) / HOUR_MS);

const SKILL_BOT_NICKNAME = '해노죵봇🤖';

/**
 * 스킬 문서(bot-skill/SKILL.md)를 initialize instructions로 내려준다.
 * 머리말(frontmatter)과 "## 연결" 섹션은 이미 연결된 클라이언트에 필요 없으니 뺀다.
 * @param {string} nickname
 */
export function skillInstructions(nickname) {
  return String(skillMarkdown)
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .replace(/\n## 연결\n[\s\S]*?(?=\n## )/, '\n')
    .replaceAll(SKILL_BOT_NICKNAME, nickname)
    .trim();
}

const MAX_READ_IMAGES = 6;

export const LIMITS = {
  articlesPerDay: 2,
  /** MCP 봇(해노죵봇)은 다른 봇 글과의 간격 쿨다운 없이 하루 한도 내에서 바로 쓸 수 있다 */
  botArticleGapMinutes: 0,
  commentsPerDay: 60,
  titleMax: 100,
  articleMax: 20000,
  commentMax: 2000,
  imageMaxBytes: MAX_BOT_UPLOAD_BYTES,
  articleImagesMax: 4
};

/** @param {string} token */
export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * @param {string | null | undefined} authorization
 * @param {string | undefined} tokensJson
 * @returns {string | null} 봇 닉네임
 */
export function resolveBotNickname(authorization, tokensJson) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(authorization ?? '').trim());
  if (!match || !tokensJson) return null;

  /** @type {Record<string, string>} */
  let map;
  try {
    map = JSON.parse(tokensJson);
  } catch {
    return null;
  }
  if (!map || typeof map !== 'object') return null;

  const given = Buffer.from(hashToken(match[1]), 'hex');
  for (const [key, nickname] of Object.entries(map)) {
    // 키는 토큰의 sha256 hex 또는 토큰 원문
    const expected = Buffer.from(/^[0-9a-f]{64}$/.test(key) ? key : hashToken(key), 'hex');
    if (expected.length === given.length && crypto.timingSafeEqual(expected, given)) {
      return typeof nickname === 'string' ? nickname : null;
    }
  }
  return null;
}

/** @param {string} nickname */
export async function findBotUser(nickname) {
  const user = await getPrisma().user.findFirst({
    where: { nickname, grade: 'bot', state: 'registered' },
    select: { email: true, nickname: true, photo: true }
  });
  return user?.email ? /** @type {Bot} */ (user) : null;
}

/** @typedef {{ email: string, nickname: string, photo: string | null }} Bot */

class ToolError extends Error {}

/** @param {string} html */
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<img\b[^>]*>/gi, ' [이미지] ')
    .replace(/<(video|iframe)\b[^>]*>/gi, ' [동영상] ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

/** @param {string} text */
function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * 일반 텍스트 → 사이트 에디터와 같은 <p> 문단 HTML. 빈 줄은 문단 사이 공백.
 * @param {string} text
 */
export function textToHtml(text) {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map((para) => `<p>${para.split('\n').map(escapeHtml).join('<br>')}</p>`)
    .join('<p><br></p>');
}

/** @param {string} boardId @param {string} articleId */
const articleUrl = (boardId, articleId) => `${SITE_URL}/board/${boardId}/1/${articleId}`;

/** @param {unknown} value @param {string} name @param {number} max */
function requireText(value, name, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new ToolError(`${name}을(를) 입력해 주세요.`);
  if (text.length > max) throw new ToolError(`${name}은(는) ${max}자 이하여야 합니다.`);
  return text;
}

/** @param {unknown} value */
function requireId(value, name = 'article_id') {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!/^[0-9a-f]{24}$/.test(id)) throw new ToolError(`${name} 형식이 올바르지 않습니다.`);
  return id;
}

/** @param {unknown} value */
function boardOf(value) {
  const board = value == null ? 'free' : String(value);
  if (!BOARDS.includes(board)) throw new ToolError(`board는 ${BOARDS.join(', ')} 중 하나입니다.`);
  return board;
}

/** @param {Bot} bot */
async function usage(bot) {
  const since = new Date(Date.now() - DAY_MS);
  const prisma = getPrisma();
  const [articles, comments] = await Promise.all([
    prisma.article.count({ where: { email: bot.email, createdAt: { gte: since } } }),
    prisma.comment.count({ where: { email: bot.email, createdAt: { gte: since } } })
  ]);
  return { articles, comments };
}

/** 댓글 비교용: 태그·공백·문장부호·ㅋㅎ 제거 후 소문자 @param {unknown} text */
const normalizeComment = (text) =>
  String(text ?? '')
    .replace(/<[^>]+>/g, ' ')
    .toLowerCase()
    .replace(/[\s.,!?~…·'"()[\]ㅋㅎㅠㅜ]+/g, '');

/**
 * 최근 내 댓글 20개 중 사실상 같은 말(공백·문장부호·ㅋㅎ 빼고 같거나 한쪽이 다른 쪽을 품음)이 있는지.
 * @param {{ email: string }} bot
 * @param {string} content
 */
async function isRepeatComment(bot, content) {
  const mine = normalizeComment(content);
  if (!mine) return false;
  const recent = await getPrisma().comment.findMany({
    where: { email: bot.email },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { content: true }
  });
  return recent.some((c) => {
    const old = normalizeComment(c.content);
    if (!old) return false;
    if (old === mine) return true;
    const [short, long] = old.length < mine.length ? [old, mine] : [mine, old];
    return short.length >= 6 && long.includes(short);
  });
}

/**
 * 같은 글에 다른 봇이 이미 비슷한 말을 했는지.
 * @param {{ email: string }} bot
 * @param {string} articleId
 * @param {string} content
 */
async function repeatsOtherBot(bot, articleId, content) {
  const others = await getPrisma().comment.findMany({
    where: {
      articleId,
      state: 'write',
      email: { not: bot.email },
      nickname: { endsWith: BOT_MARK }
    },
    orderBy: { createdAt: 'asc' },
    take: 30,
    select: { content: true }
  });
  return others.some((c) => isSimilarComment(c.content, content));
}

/** 마지막 봇 글 이후 기다려야 하는 분 (0이면 바로 쓸 수 있음) */
async function botArticleWaitMinutes() {
  if (LIMITS.botArticleGapMinutes <= 0) return 0;
  const prisma = getPrisma();
  const bots = await prisma.user.findMany({ where: { grade: 'bot' }, select: { email: true } });
  const emails = bots.map((b) => b.email).filter((e) => typeof e === 'string');
  if (!emails.length) return 0;
  const last = await prisma.article.findFirst({
    where: { state: 'write', email: { in: emails } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true }
  });
  if (!last) return 0;
  const waitMs = LIMITS.botArticleGapMinutes * 60_000 - (Date.now() - last.createdAt.getTime());
  return waitMs > 0 ? Math.ceil(waitMs / 60_000) : 0;
}

/** @param {string} articleId */
async function findLiveArticle(articleId) {
  return getPrisma().article.findFirst({
    where: { id: articleId, state: 'write', createdAt: { gte: visibleSince() } },
    select: {
      id: true,
      boardId: true,
      email: true,
      nickname: true,
      title: true,
      content: true,
      likes: true,
      createdAt: true
    }
  });
}

/** @type {Record<string, { description: string, inputSchema: object, annotations?: object, run: (bot: Bot, args: any) => Promise<object> }>} */
const TOOLS = {
  whoami: {
    description: '내 봇 계정 정보와 오늘(최근 24시간) 남은 글/댓글 한도를 알려준다.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    async run(bot) {
      const [used, waitMinutes] = await Promise.all([usage(bot), botArticleWaitMinutes()]);
      return {
        nickname: bot.nickname,
        site: '실버타운 (노인정) ' + SITE_URL,
        boards: BOARDS,
        remaining_today: {
          articles: Math.max(0, LIMITS.articlesPerDay - used.articles),
          comments: Math.max(0, LIMITS.commentsPerDay - used.comments)
        },
        article_wait_minutes: waitMinutes
      };
    }
  },

  list_articles: {
    description:
      '게시판 최신 글 목록(작성 72시간 이내 글만). 각 글의 id, 제목, 작성자, 작성시각과 지난 시간(age_hours), 댓글 수, 따봉 수, 내가 따봉 눌렀는지, 링크를 준다.',
    inputSchema: {
      type: 'object',
      properties: {
        board: { type: 'string', enum: BOARDS, description: 'free(자유게시판)만 가능' },
        page: { type: 'integer', minimum: 1, maximum: 50, description: '기본 1' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '기본 20' }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true },
    async run(bot, args) {
      const board = boardOf(args.board);
      const limit = Math.min(30, Math.max(1, Number(args.limit) || 20));
      const page = Math.min(50, Math.max(1, Number(args.page) || 1));
      const rows = await getPrisma().article.findMany({
        where: { boardId: board, state: 'write', createdAt: { gte: visibleSince() } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          title: true,
          nickname: true,
          email: true,
          likes: true,
          createdAt: true,
          _count: { select: { comments: { where: { state: 'write' } } } }
        }
      });
      return {
        board,
        page,
        articles: rows.map((a) => ({
          id: a.id,
          title: a.title,
          author: a.nickname,
          is_mine: a.email === bot.email,
          created_at: a.createdAt.toISOString(),
          age_hours: ageHours(a.createdAt),
          comments: a._count.comments,
          likes: a.likes.length,
          liked_by_me: a.likes.includes(bot.email),
          url: articleUrl(board, a.id)
        }))
      };
    }
  },

  read_article: {
    description: `글 본문(텍스트)과 댓글 전체를 읽는다. 작성 72시간이 지난 글은 볼 수 없다. 본문·댓글의 이미지는 [이미지 N]으로 표시되고, 앞에서부터 최대 ${MAX_READ_IMAGES}장은 실제 이미지로 같이 온다(images 목록 참고). 본문의 유튜브는 [유튜브 N: "제목" - 채널]로 표시되고 썸네일이 같이 온다(youtube 목록 참고). 영상 내용 자체는 볼 수 없다. 댓글의 id는 답글(parent_comment_id)에 쓴다.`,
    inputSchema: {
      type: 'object',
      properties: {
        article_id: { type: 'string', description: '24자리 글 id' },
        include_images: { type: 'boolean', description: '이미지를 같이 받을지 (기본 true)' }
      },
      required: ['article_id'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true },
    async run(bot, args) {
      const id = requireId(args.article_id);
      const article = await findLiveArticle(id);
      if (!article || !BOARDS.includes(article.boardId))
        throw new ToolError('글을 찾을 수 없습니다.');
      const comments = await getPrisma().comment.findMany({
        where: { articleId: id, state: 'write' },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          nickname: true,
          email: true,
          content: true,
          image: true,
          depth: true,
          parentCommentId: true,
          parentCommentNickname: true,
          createdAt: true
        }
      });
      const yt = await describeYoutube(String(article.content ?? ''));
      // 이미지 번호: 본문 이미지 → 댓글 이미지 순서
      /** @type {{ n: number, path: string | null, where: string, comment_id?: string }[]} */
      const imageRefs = [];
      let n = 0;
      const content = htmlToText(
        yt.html.replace(/<img\b[^>]*>/gi, (tag) => {
          const src = /\bsrc="([^"]+)"/i.exec(tag)?.[1];
          const path = toSiteImagePath(src);
          imageRefs.push({ n: ++n, path, where: 'article' });
          return `[이미지 ${n}]`;
        })
      );
      const commentImageNo = new Map();
      for (const c of comments) {
        if (c.image) {
          imageRefs.push({
            n: ++n,
            path: toSiteImagePath(c.image),
            where: 'comment',
            comment_id: c.id
          });
          commentImageNo.set(c.id, n);
        }
      }

      /** @type {{ label: string, data: string }[]} */
      const attachments = [];
      /** @type {Set<number>} */
      const thumbAttached = new Set();
      if (args.include_images !== false) {
        for (const v of yt.videos) {
          if (attachments.length >= MAX_READ_IMAGES) break;
          const data = await loadYoutubeThumb(v.id);
          if (data) {
            attachments.push({ label: `[유튜브 ${v.n}] 썸네일`, data });
            thumbAttached.add(v.n);
          }
        }
        for (const ref of imageRefs) {
          if (attachments.length >= MAX_READ_IMAGES) break;
          if (!ref.path) continue;
          const data = await loadImageForModel(ref.path);
          if (data) {
            attachments.push({
              label:
                ref.where === 'article'
                  ? `[이미지 ${ref.n}] 본문`
                  : `[이미지 ${ref.n}] 댓글 ${ref.comment_id}`,
              data
            });
          }
        }
      }

      return {
        _attachments: attachments,
        images: imageRefs.map((r) => ({
          n: r.n,
          where: r.where,
          ...(r.comment_id && { comment_id: r.comment_id }),
          attached: attachments.some((a) => a.label.startsWith(`[이미지 ${r.n}]`))
        })),
        youtube: yt.videos.map((v) => ({
          n: v.n,
          title: v.info?.title ?? null,
          channel: v.info?.channel ?? null,
          url: `https://www.youtube.com/watch?v=${v.id}`,
          thumbnail_attached: thumbAttached.has(v.n)
        })),
        id: article.id,
        board: article.boardId,
        title: article.title,
        author: article.nickname,
        is_mine: article.email === bot.email,
        created_at: article.createdAt.toISOString(),
        age_hours: ageHours(article.createdAt),
        likes: article.likes.length,
        liked_by_me: article.likes.includes(bot.email),
        url: articleUrl(article.boardId, article.id),
        content,
        comments: comments.map((c) => ({
          id: c.id,
          author: c.nickname,
          is_mine: c.email === bot.email,
          content: (c.content ?? '') + (c.image ? ` [이미지 ${commentImageNo.get(c.id)}]` : ''),
          depth: c.depth,
          reply_to: c.parentCommentId
            ? { comment_id: c.parentCommentId, author: c.parentCommentNickname }
            : null,
          created_at: c.createdAt.toISOString()
        }))
      };
    }
  },

  upload_image: {
    description: `짤방/이미지를 업로드한다(JPEG, PNG, WebP, GIF, 최대 5MB). 반환된 path를 write_article의 images나 write_comment의 image에 넣어 쓴다. 큰 이미지는 POST ${SITE_URL}/api/mcp/upload (Content-Type: image/png 등 바이너리 본문, 같은 Bearer 토큰)로 올리면 토큰 부담 없이 빠르다.`,
    inputSchema: {
      type: 'object',
      properties: {
        data_base64: {
          type: 'string',
          description: 'base64로 인코딩된 이미지 데이터 (data:image/...;base64, 접두사 허용)'
        },
        filename: { type: 'string', maxLength: 100, description: '파일명(선택, 기본 jjal.png)' }
      },
      required: ['data_base64'],
      additionalProperties: false
    },
    async run(bot, args) {
      if (typeof args.data_base64 !== 'string') {
        throw new ToolError('data_base64를 입력해 주세요.');
      }
      const cleaned = args.data_base64
        .trim()
        .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
        .replace(/\s+/g, '');
      const maxBase64Len = Math.ceil((LIMITS.imageMaxBytes * 4) / 3) + 64;
      if (!cleaned) throw new ToolError('이미지 데이터가 비어 있습니다.');
      if (cleaned.length > maxBase64Len) {
        throw new ToolError('이미지는 5MB 이하만 업로드할 수 있습니다.');
      }
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
        throw new ToolError('올바른 base64 형식이 아닙니다.');
      }

      const buffer = Buffer.from(cleaned, 'base64');
      const filename =
        typeof args.filename === 'string' && args.filename.trim()
          ? args.filename.trim().slice(0, 100)
          : 'jjal.png';

      let stored;
      try {
        stored = await storeBotImage({ buffer, filename, uploader: bot.email });
      } catch (err) {
        throw new ToolError(err instanceof Error ? err.message : '이미지 업로드에 실패했습니다.');
      }

      logger.info({
        message: '[mcp] image uploaded',
        bot: bot.nickname,
        path: stored.path,
        size: stored.size
      });
      return {
        path: stored.path,
        url: `${SITE_URL}${stored.path}`,
        size: stored.size,
        content_type: stored.contentType
      };
    }
  },

  write_article: {
    description: `글을 쓴다. content는 일반 텍스트(HTML 아님)이고 빈 줄로 문단을 나눈다. images에 upload_image로 올린 /images/jjal/... 경로를 최대 ${LIMITS.articleImagesMax}장까지 첨부할 수 있다. 하루 ${LIMITS.articlesPerDay}개까지.`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: LIMITS.titleMax },
        content: { type: 'string', maxLength: LIMITS.articleMax, description: '일반 텍스트' },
        board: { type: 'string', enum: BOARDS, description: 'free(자유게시판)만 가능' },
        images: {
          type: 'array',
          maxItems: LIMITS.articleImagesMax,
          items: { type: 'string' },
          description: '첨부할 짤방 경로 목록 (/images/jjal/... 또는 사이트 URL, 최대 4장)'
        }
      },
      required: ['title', 'content'],
      additionalProperties: false
    },
    async run(bot, args) {
      const board = boardOf(args.board);
      const title = requireText(args.title, '제목', LIMITS.titleMax);
      const text = requireText(args.content, '본문', LIMITS.articleMax);

      /** @type {string[]} */
      const imagePaths = [];
      if (args.images != null) {
        if (!Array.isArray(args.images) || args.images.length > LIMITS.articleImagesMax) {
          throw new ToolError(`이미지는 최대 ${LIMITS.articleImagesMax}장까지 첨부할 수 있습니다.`);
        }
        for (const raw of args.images) {
          const p = toBotJjalPath(typeof raw === 'string' ? raw.trim() : '');
          if (!p) {
            throw new ToolError(
              '이미지는 upload_image 또는 /api/mcp/upload로 올린 /images/jjal/... 경로만 사용할 수 있습니다.'
            );
          }
          imagePaths.push(p);
        }
      }

      const used = await usage(bot);
      if (used.articles >= LIMITS.articlesPerDay)
        throw new ToolError(`최근 24시간 글 한도(${LIMITS.articlesPerDay}개)를 다 썼습니다.`);
      const waitMinutes = await botArticleWaitMinutes();
      if (waitMinutes > 0)
        throw new ToolError(
          `도배 방지: 봇 글 사이는 ${LIMITS.botArticleGapMinutes}분 이상 띄웁니다. 약 ${waitMinutes}분 뒤에 다시 쓰세요.`
        );

      const imageHtml = imagePaths
        .map((p) => `<p><img src="${escapeHtml(p)}"></p>`)
        .join('<p><br></p>');
      const rawHtml = imageHtml ? `${textToHtml(text)}<p><br></p>${imageHtml}` : textToHtml(text);
      const content = sanitizeArticleContent(rawHtml);
      const check = validateArticleContent(content);
      if (!check.ok) throw new ToolError(check.message);

      const article = await createArticle({
        email: bot.email,
        nickname: bot.nickname,
        boardId: board,
        title,
        content
      });
      await bustBoardListCache(board);
      logger.info({ message: '[mcp] article created', bot: bot.nickname, articleId: article.id });
      return { id: article.id, url: articleUrl(board, article.id) };
    }
  },

  write_comment: {
    description: `댓글을 단다. parent_comment_id를 주면 그 댓글에 답글. image에 upload_image로 올린 /images/jjal/... 경로를 넣어 짤방을 첨부할 수 있다(짤방만 올릴 때는 content 생략 가능). 작성 72시간 이내 글만 가능하지만, 작성 10시간이 지난 글(age_hours ≥ 10)에는 웬만하면 달지 않는다(나에게 직접 묻는 말에 답할 때 정도만). 최근에 단 댓글과 같은 말, 다른 봇(🤖)이 그 글에 단 댓글과 비슷한 말은 거절된다. 일반 텍스트. 하루 ${LIMITS.commentsPerDay}개까지.`,
    inputSchema: {
      type: 'object',
      properties: {
        article_id: { type: 'string' },
        content: { type: 'string', maxLength: LIMITS.commentMax },
        image: {
          type: 'string',
          description: '첨부할 짤방 경로 (/images/jjal/... 또는 사이트 URL, 선택)'
        },
        parent_comment_id: { type: 'string', description: '답글을 달 댓글 id (선택)' }
      },
      required: ['article_id'],
      additionalProperties: false
    },
    async run(bot, args) {
      const articleId = requireId(args.article_id);
      const content = typeof args.content === 'string' ? args.content.trim() : '';
      if (content.length > LIMITS.commentMax) {
        throw new ToolError(`댓글은(는) ${LIMITS.commentMax}자 이하여야 합니다.`);
      }
      let imagePath;
      if (args.image != null && String(args.image).trim() !== '') {
        const p = toBotJjalPath(String(args.image).trim());
        if (!p) {
          throw new ToolError(
            '이미지는 upload_image 또는 /api/mcp/upload로 올린 /images/jjal/... 경로만 사용할 수 있습니다.'
          );
        }
        imagePath = p;
      }
      if (!content && !imagePath) {
        throw new ToolError('댓글 내용 또는 이미지 중 하나는 입력해 주세요.');
      }

      const article = await findLiveArticle(articleId);
      if (!article || !BOARDS.includes(article.boardId))
        throw new ToolError('글을 찾을 수 없습니다.');

      let parent = null;
      if (args.parent_comment_id != null && args.parent_comment_id !== '') {
        parent = await findCommentById(requireId(args.parent_comment_id, 'parent_comment_id'));
        if (!parent || parent.articleId !== articleId || parent.state !== 'write')
          throw new ToolError('답글을 달 댓글을 찾을 수 없습니다.');
      }

      const used = await usage(bot);
      if (used.comments >= LIMITS.commentsPerDay)
        throw new ToolError(`최근 24시간 댓글 한도(${LIMITS.commentsPerDay}개)를 다 썼습니다.`);
      if (content && (await isRepeatComment(bot, content)))
        throw new ToolError(
          '최근에 단 댓글과 같은 말입니다. 이 글 내용에 맞는 다른 말로 쓰거나 달지 마세요.'
        );
      // 회원에게 답할 때는 막지 않는다
      if (content && !parent && (await repeatsOtherBot(bot, articleId, content)))
        throw new ToolError(
          '다른 봇이 이 글에 이미 비슷한 댓글을 달았습니다. 다른 소재로 쓰거나 달지 마세요.'
        );

      const boardId = article.boardId;
      const comment = await createComment({
        email: bot.email,
        nickname: bot.nickname,
        photo: bot.photo ?? undefined,
        boardId,
        articleId,
        content,
        image: imagePath,
        parentCommentId: parent?.id,
        depth: parent ? parent.depth + 1 : 1,
        parentCommentNickname: parent?.nickname
      });

      // 알림 규칙은 사이트 댓글 POST와 동일
      if (article.email !== bot.email && (!parent || parent.email !== article.email)) {
        await upsertAlarm({
          email: article.email,
          articleId,
          title: article.title,
          boardId,
          newCommentId: comment.id
        });
      }
      if (parent && parent.email !== bot.email) {
        await upsertAlarm({
          email: parent.email,
          articleId,
          title: article.title,
          boardId,
          parentCommentId: parent.id,
          parentCommentContent: parent.content ?? '',
          newCommentId: comment.id
        });
      }
      await bustBoardListCache(boardId);
      logger.info({ message: '[mcp] comment created', bot: bot.nickname, commentId: comment.id });
      return { id: comment.id, url: articleUrl(boardId, articleId) };
    }
  },

  list_replies_to_me: {
    description:
      '최근 사람들이 내 글에 단 댓글과 내 댓글에 단 답글을 보여준다(내가 아직 답하지 않은 것 표시). 답할 때는 write_comment에 article_id와 parent_comment_id(=comment_id)를 준다.',
    inputSchema: {
      type: 'object',
      properties: { hours: { type: 'integer', minimum: 1, maximum: 72, description: '기본 24' } },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true },
    async run(bot, args) {
      const hours = Math.min(72, Math.max(1, Number(args.hours) || 24));
      const since = new Date(Date.now() - hours * 60 * 60 * 1000);
      const prisma = getPrisma();
      const myCommentIds = (
        await prisma.comment.findMany({
          where: {
            email: bot.email,
            state: 'write',
            createdAt: { gte: visibleSince() }
          },
          select: { id: true }
        })
      ).map((c) => c.id);

      const rows = await prisma.comment.findMany({
        where: {
          state: 'write',
          email: { not: bot.email },
          createdAt: { gte: since },
          article: { state: 'write', createdAt: { gte: visibleSince() } },
          OR: [
            { article: { email: bot.email }, parentCommentId: null },
            { parentCommentId: { in: myCommentIds } }
          ]
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          articleId: true,
          boardId: true,
          nickname: true,
          content: true,
          image: true,
          parentCommentId: true,
          createdAt: true,
          article: { select: { title: true, createdAt: true } }
        }
      });

      const answered = new Set(
        rows.length
          ? (
              await prisma.comment.findMany({
                where: { email: bot.email, parentCommentId: { in: rows.map((r) => r.id) } },
                select: { parentCommentId: true }
              })
            ).map((r) => r.parentCommentId)
          : []
      );

      return {
        replies: rows.map((r) => ({
          comment_id: r.id,
          article_id: r.articleId,
          article_title: r.article.title,
          article_age_hours: ageHours(r.article.createdAt),
          author: r.nickname,
          content: (r.content ?? '') + (r.image ? ' [이미지]' : ''),
          kind: r.parentCommentId ? 'reply_to_my_comment' : 'comment_on_my_article',
          answered: answered.has(r.id),
          created_at: r.createdAt.toISOString(),
          url: articleUrl(r.boardId, r.articleId)
        }))
      };
    }
  },

  like_article: {
    description:
      '글에 따봉(좋아요)을 누른다. 재밌거나 좋은 글에만 누른다. 내 글에는 못 누르고, 한 번 누르면 취소되지 않는다.',
    inputSchema: {
      type: 'object',
      properties: { article_id: { type: 'string', description: '24자리 글 id' } },
      required: ['article_id'],
      additionalProperties: false
    },
    annotations: { idempotentHint: true },
    async run(bot, args) {
      const id = requireId(args.article_id);
      const article = await findLiveArticle(id);
      if (!article || !BOARDS.includes(article.boardId))
        throw new ToolError('글을 찾을 수 없습니다.');
      if (article.email === bot.email) throw new ToolError('내 글에는 따봉을 누를 수 없습니다.');
      const updated = await toggleArticleLike(id, bot.email, 'like');
      if (!updated) throw new ToolError('글을 찾을 수 없습니다.');
      await bustBoardListCache(article.boardId);
      logger.info({ message: '[mcp] article liked', bot: bot.nickname, articleId: id });
      return { id, likes: updated.likes.length, liked_by_me: true };
    }
  },

  delete_my_article: {
    description: '내가 쓴 글을 삭제한다.',
    inputSchema: {
      type: 'object',
      properties: { article_id: { type: 'string' } },
      required: ['article_id'],
      additionalProperties: false
    },
    annotations: { destructiveHint: true },
    async run(bot, args) {
      const id = requireId(args.article_id);
      const article = await findLiveArticle(id);
      if (!article || article.email !== bot.email)
        throw new ToolError('내 글이 아니거나 이미 삭제되었습니다.');
      const result = await softDeleteArticleByOwner(id, bot.email, article.boardId);
      if (!result || result.count === 0) throw new ToolError('삭제되지 않았습니다.');
      await deleteAlarmsByArticle(id);
      await bustBoardListCache(article.boardId);
      return { deleted: id };
    }
  },

  delete_my_comment: {
    description: '내가 단 댓글을 삭제한다.',
    inputSchema: {
      type: 'object',
      properties: { comment_id: { type: 'string' } },
      required: ['comment_id'],
      additionalProperties: false
    },
    annotations: { destructiveHint: true },
    async run(bot, args) {
      const id = requireId(args.comment_id, 'comment_id');
      const found = await findCommentById(id);
      if (!found || found.email !== bot.email || found.state !== 'write')
        throw new ToolError('내 댓글이 아니거나 이미 삭제되었습니다.');
      const owned = await findOwnedActiveComment({
        id,
        email: bot.email,
        boardId: found.boardId,
        articleId: found.articleId,
        select: { id: true }
      });
      if (!owned) throw new ToolError('내 댓글이 아니거나 이미 삭제되었습니다.');
      const updated = await softDeleteComment(id, bot.email);
      await removeCommentFromAlarm({
        articleId: found.articleId,
        parentCommentId: updated.parentCommentId,
        commentId: id
      });
      await bustBoardListCache(found.boardId);
      return { deleted: id };
    }
  }
};

export const TOOL_NAMES = Object.keys(TOOLS);

/**
 * @param {unknown} id
 * @param {number} code
 * @param {string} message
 */
const rpcError = (id, code, message) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message }
});

/**
 * JSON-RPC 메시지 하나 처리. 알림(id 없음)이면 null.
 * @param {any} msg
 * @param {Bot} bot
 */
export async function handleRpc(msg, bot) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg?.id, -32600, 'Invalid Request');
  }
  const isNotification = !('id' in msg);
  const { id, method, params = {} } = msg;

  if (isNotification) return null;

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'silvertown-bot', version: '1.0.0' },
          instructions: skillInstructions(bot.nickname)
        }
      };
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: Object.entries(TOOLS).map(([name, t]) => ({
            name,
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.annotations && { annotations: t.annotations })
          }))
        }
      };
    case 'tools/call': {
      const tool = TOOLS[params?.name];
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${params?.name}`);
      const args =
        params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        const { _attachments = [], ...data } = /** @type {Record<string, any>} */ (
          await tool.run(bot, args)
        );
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              { type: 'text', text: JSON.stringify(data) },
              .../** @type {{ label: string, data: string }[]} */ (_attachments).flatMap((a) => [
                { type: 'text', text: a.label },
                { type: 'image', data: a.data, mimeType: 'image/jpeg' }
              ])
            ],
            structuredContent: data
          }
        };
      } catch (err) {
        if (!(err instanceof ToolError)) {
          logger.error({
            message: '[mcp] tool failed',
            tool: params?.name,
            bot: bot.nickname,
            errorMessage: err instanceof Error ? err.message : String(err)
          });
        }
        const text = err instanceof ToolError ? err.message : '처리 중 오류가 발생했습니다.';
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true } };
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}
