import gameHtml from './game.html?raw';

/** 오락기 본체. 정적 파일로 두면 게임 접속 차단(hooks)을 거치지 않아 여기서 내려준다. */
export function GET() {
  return new Response(gameHtml, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-cache'
    }
  });
}
