/**
 * What Domainbox's availability codes mean for somebody who wants the name.
 *
 * Two numbers come back, and both matter. ResultCode says whether the question
 * was answered at all; only then does AvailabilityStatus mean anything. A name
 * is offered for sale on one answer only: 0, given live by the registry. The
 * offline answers (7 and 9) come from yesterday's zone files, so they are shown
 * as "not sure yet" and never as something one can pay for.
 */
export type Verdict =
  | 'available'
  | 'taken'
  /** Free, but the registry asks a special price for it. */
  | 'premium'
  | 'invalid'
  /** Nobody could say right now. Asking again usually helps. */
  | 'unsure';

export const isSuccess = (resultCode: number): boolean => resultCode >= 100 && resultCode < 200;

export function verdictOf(resultCode: number, status: number, premium: boolean): Verdict {
  if (!isSuccess(resultCode)) return 'unsure';
  switch (status) {
    case 0:
      return premium ? 'premium' : 'available';
    case 1: // unavailable
    case 8: // unavailable, looked up offline
    case 10: // unavailable, looked up offline after the registry timed out
    case 11: // free only for whoever holds a related name
    case 12:
      return 'taken';
    case 2:
      return 'invalid';
    default:
      // 3 error, 4 over the limit, 5 not checked, 6 timed out, 7 and 9 offline guesses, 13 held back by the registry
      return 'unsure';
  }
}

export type TransferVerdict = 'ready' | 'locked' | 'too-new' | 'not-registered' | 'here-already' | 'busy' | 'invalid' | 'unsure';

/** CheckTransferAvailability has its own list of numbers. Only 1 means go. */
export function transferVerdictOf(resultCode: number, status: number): TransferVerdict {
  if (!isSuccess(resultCode)) return 'unsure';
  return (
    (
      {
        1: 'ready',
        2: 'invalid',
        3: 'here-already',
        4: 'not-registered',
        5: 'locked',
        6: 'locked',
        7: 'busy',
        8: 'busy',
        9: 'too-new',
        10: 'too-new',
      } as Record<number, TransferVerdict>
    )[status] ?? 'unsure'
  );
}

export const TRANSFER_TEXT: Record<TransferVerdict, string> = {
  ready: 'This name can move here.',
  locked: 'This name is locked. Unlock it where it is registered now, then check again.',
  'too-new': 'This name was registered or moved less than 60 days ago. Registries make everybody wait that long.',
  'not-registered': 'Nobody has this name yet, so there is nothing to move. You can register it.',
  'here-already': 'This name is already registered through DomainBoost.',
  busy: 'This name is being moved or deleted right now.',
  invalid: 'That is not a name that can be moved.',
  unsure: 'The registry did not answer. Try again in a moment.',
};
