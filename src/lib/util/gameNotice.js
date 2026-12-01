import { swalFire } from '#lib/util/swal.js';

const ENDPOINT = '/api/game-notice';

/** @type {Promise<void> | null} */
let running = null;

/** @param {{ onDeclined?: () => void | Promise<void> }} options */
async function run({ onDeclined }) {
  const status = await fetch(ENDPOINT, { headers: { Accept: 'application/json' } });
  if (!status.ok) return;
  if ((await status.json()).show !== true) return;

  const result = await swalFire({
    icon: 'info',
    title: '게임 폐쇄형 전환 안내',
    html: `<div style="text-align:left;line-height:1.7">
      <p style="margin:0 0 1em">광고도 없고 후원받는 것도 없기 때문에 괜찮긴 하지만, 게임 심의 리스크가 있어서 공개된 게임들을 모두 내리려고 합니다.</p>
      <p style="margin:0 0 1em">앞으로 게임은 <b>원하시는 분에게만 폐쇄형으로 제공</b>합니다. 계속 이용하실 분은 <b>신청</b> 버튼을 눌러 주세요.</p>
      <p style="margin:0 0 1em"><b>금요일(12/4)까지</b> 신청받고, <b>토요일(12/5)부터</b> 신청하신 분만 이용하실 수 있습니다.</p>
      <p style="margin:0"><b>괜찮습니다</b>를 누르시면 바로 게임이 보이지 않고 접속하실 수 없습니다.</p>
    </div>`,
    showCancelButton: true,
    confirmButtonText: '신청',
    cancelButtonText: '괜찮습니다',
    allowOutsideClick: false,
    allowEscapeKey: false
  });

  // 버튼을 누르지 않고 닫힌 경우(다른 팝업이 덮은 경우 등)는 답한 것으로 치지 않는다.
  const choice = result.isConfirmed
    ? 'applied'
    : result.dismiss === 'cancel'
      ? 'declined'
      : undefined;
  if (!choice) return;

  let saved = false;
  try {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ choice })
    });
    saved = response.ok;
  } catch {
    // 아래에서 안내한다.
  }

  if (!saved) {
    await swalFire({
      icon: 'error',
      title: '저장하지 못했습니다',
      text: '잠시 후 새로고침해서 다시 시도해 주세요.',
      confirmButtonText: '확인'
    });
  } else if (choice === 'applied') {
    await swalFire({
      icon: 'success',
      title: '신청되었습니다',
      text: '토요일 이후에도 게임을 계속 이용하실 수 있습니다.',
      confirmButtonText: '확인'
    });
  } else {
    await onDeclined?.();
  }
}

/**
 * 게임 폐쇄형 전환 안내를 회원마다 답할 때까지 한 번 보여준다.
 * @param {{ onDeclined?: () => void | Promise<void> }} [options]
 */
export function promptGameNotice(options = {}) {
  running ??= run(options).finally(() => {
    running = null;
  });
  return running;
}
