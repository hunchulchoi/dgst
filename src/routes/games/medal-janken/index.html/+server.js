import { redirect } from '@sveltejs/kit';

export function GET() {
  // 구버전 iframe 주소도 래퍼 페이지가 아닌 실제 오락기로 보낸다.
  // 이 주소에는 예전 영구 리다이렉트가 캐시된 브라우저가 있어 오락기를 직접 두지 않는다.
  // 영구 캐시를 남기지 않도록 307을 사용한다.
  throw redirect(307, '/games/medal-janken/machine');
}
