-- 게임 폐쇄형 전환 안내 팝업에 대한 회원의 선택 (applied: 계속 이용 신청, declined: 괜찮습니다)
CREATE TABLE "game_access_requests" (
  "email" TEXT NOT NULL,
  "choice" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "game_access_requests_pkey" PRIMARY KEY ("email"),
  CONSTRAINT "game_access_requests_choice_check" CHECK ("choice" IN ('applied', 'declined'))
);
