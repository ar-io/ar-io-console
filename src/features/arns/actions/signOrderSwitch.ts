/**
 * TEMPORARY switch for the Phantom warning A/B test. Remove after the test,
 * together with its call in `main.tsx` and its use in `browserOwnerSigner.ts`.
 *
 * The tester clicks one of two links and does nothing else:
 *   …/arns?sign-order=old  → the wallet sees Turbo's presigned transaction (before the fix)
 *   …/arns?sign-order=new  → the wallet signs first (the fix, and the default)
 *
 * The choice lives in sessionStorage, so it survives in-app navigation and
 * stays with that one tab: two links in two tabs are two clean runs.
 *
 * Kept free of imports so `main.tsx` can call it without pulling wallet code
 * into the homepage bundle.
 */
export const SIGN_ORDER_PARAM = 'sign-order';
export const SIGN_ORDER_SESSION_KEY = 'arns-sign-order';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function sessionStore(): StorageLike | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

/** Read `?sign-order=old|new` from the landing URL into this tab's session. */
export function captureSignOrderFromUrl(
  search: string = typeof location === 'undefined' ? '' : location.search,
  storage: StorageLike | undefined = sessionStore(),
): void {
  if (!storage) return;
  const value = new URLSearchParams(search).get(SIGN_ORDER_PARAM);
  try {
    if (value === 'old') {
      storage.setItem(SIGN_ORDER_SESSION_KEY, 'old');
      console.info('[arns] sign order: OLD (wallet sees Turbo presigned)');
    } else if (value === 'new') {
      storage.removeItem(SIGN_ORDER_SESSION_KEY);
      console.info('[arns] sign order: NEW (wallet signs first)');
    }
  } catch {
    // Storage refused (private mode): the default, the fix, applies.
  }
}

/** True only when this tab arrived through the `?sign-order=old` link. */
export function oldSignOrderRequested(
  storage: StorageLike | undefined = sessionStore(),
): boolean {
  try {
    return storage?.getItem(SIGN_ORDER_SESSION_KEY) === 'old';
  } catch {
    return false;
  }
}
