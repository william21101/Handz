import {
  getLevelConfig,
  type SanitizedGameView,
  type Seat,
  type SeatInfo,
} from '@handz/shared';
import { SEAT_FULL_NAMES, getDummySeat } from './tableUtils';

export interface TurnBannerProps {
  view: SanitizedGameView;
  seats: Record<Seat, SeatInfo>;
  /** Optional override text (useful for guided tutorial steps) */
  customText?: string;
  /** Render inline inside a parent flex strip without extra vertical padding */
  embedded?: boolean;
}

function getSeatDisplayName(seat: Seat, seats: Record<Seat, SeatInfo>): string {
  const info = seats[seat];
  if (info?.nickname) return info.nickname;
  return SEAT_FULL_NAMES[seat];
}

/**
 * Quiet editorial single-line turn cue supporting all 10 Handz levels.
 */
export function TurnBanner({
  view,
  seats,
  customText,
  embedded = false,
}: TurnBannerProps) {
  const dummySeat = view.dummySeat ?? getDummySeat(view.contract);
  const isPlayingDummy =
    view.phase === 'playing' &&
    view.canAct &&
    dummySeat !== null &&
    view.currentTurn === dummySeat &&
    view.viewerSeat !== dummySeat;

  const config = getLevelConfig(view.level);

  let text = customText ?? '';
  let accent: 'action' | 'dummy' | 'waiting' | 'scored' = 'waiting';

  if (!text) {
    if (view.phase === 'scored' && view.score) {
      accent = 'scored';
      text = view.score.made
        ? `Contract made (${view.score.tricksWon}/${view.score.targetTricks})`
        : `Down ${view.score.undertricks}`;
    } else if (view.phase === 'bidding') {
      if (view.canAct) {
        accent = 'action';
        if (config.factSheetMode === 'reveal_action') {
          text = 'Your turn — Bid, Pass, or Reveal';
        } else if (config.allowDoubleRedouble) {
          text = 'Your turn — Bid, Double, or Pass';
        } else if (config.auctionKind === 'level_strain') {
          text = 'Your turn — Bid a contract or Pass';
        } else {
          text = 'Your turn — Bid a level or Pass';
        }
      } else {
        const who = getSeatDisplayName(view.currentTurn, seats);
        text = `${who} is bidding…`;
      }
    } else if (view.phase === 'choose_strain') {
      if (view.canAct) {
        accent = 'action';
        text = 'Choose your trump suit or No Trump';
      } else {
        const who = getSeatDisplayName(view.currentTurn, seats);
        text = `${who} is choosing trump…`;
      }
    } else if (view.phase === 'playing') {
      if (isPlayingDummy && dummySeat) {
        accent = 'dummy';
        text = `Play from Dummy (${SEAT_FULL_NAMES[dummySeat]})`;
      } else if (view.canAct) {
        accent = 'action';
        text = view.currentTrick.length === 0 ? 'Your lead' : 'Your turn';
      } else {
        const isDummyTurn = dummySeat !== null && view.currentTurn === dummySeat;
        const declarerName = view.contract
          ? getSeatDisplayName(view.contract.declarer, seats)
          : getSeatDisplayName(view.currentTurn, seats);
        const turnName = getSeatDisplayName(view.currentTurn, seats);
        text = isDummyTurn
          ? `${declarerName} is playing Dummy…`
          : `${turnName} is thinking…`;
      }
    }
  } else {
    accent = view.canAct ? (isPlayingDummy ? 'dummy' : 'action') : 'waiting';
  }

  const isPlayerAction = accent === 'action' || accent === 'dummy';

  return (
    <div
      className={
        embedded
          ? 'flex min-w-0 items-center justify-center'
          : 'flex shrink-0 justify-center px-3 pt-1.5 pb-0.5'
      }
      aria-live="polite"
    >
      <div
        data-testid="turn-banner"
        data-turn-state={accent}
        className={`inline-flex max-w-full items-center gap-2 text-xs font-semibold sm:text-sm ${
          isPlayerAction
            ? 'text-[var(--hz-text)]'
            : accent === 'scored'
              ? 'text-[var(--hz-highlight)]'
              : 'text-[var(--hz-text-muted)]'
        }`}
      >
        <span className="truncate">{text}</span>
      </div>
    </div>
  );
}
