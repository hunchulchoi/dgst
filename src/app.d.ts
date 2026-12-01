// See https://kit.svelte.dev/docs/types#app
// for information about these interfaces
import type { DefaultSession, Session } from '@auth/core/types';

type DgstUserFields = {
  nickname?: string | null;
  introduction?: string | null;
  introduce?: string | null;
  photo?: string | null;
  grade?: string | null;
  state?: string | null;
};

declare module '@auth/core/types' {
  interface Session {
    user?: DefaultSession['user'] & DgstUserFields;
  }

  interface User extends DgstUserFields {}
}

declare global {
  namespace App {
    interface Error {
      message?: string;
      errorId?: string;
      fingerprint?: string;
      interruptedFetch?: boolean;
    }
    interface Locals {
      getSession: () => Promise<Session | null>;
      auth: () => Promise<Session | null>;
      /** 파일을 받아 저장한 요청 (느린 응답 로그에서 업로드로 구분) */
      fileUpload?: boolean;
    }
    interface PageData {
      session: Session | null;
      kakaoEnabled?: boolean;
      gamesHidden?: boolean;
      isBlueDgstHost?: boolean;
      timeZone: string;
      hasTimeZoneCookie: boolean;
    }
    // interface Platform {}
  }
}

export {};
