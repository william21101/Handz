import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RANKS,
  baselineBot,
  createDeck,
  type BotStrategy,
  type Card,
  type Seat,
  type Suit,
} from '@handz/shared';
import { LocalGameController } from '../LocalGameController';

const passOnlyBot: BotStrategy = {
  ...baselineBot,
  name: 'pass-only-test',
  chooseBid: () => 'P',
};

function fullSuit(suit: Suit): Card[] {
  return RANKS.map((rank) => ({ suit, rank }));
}

function makeAllSpadesSouthHands(): Record<Seat, Card[]> {
  return {
    S: fullSuit('S'),
    N: fullSuit('H'),
    E: fullSuit('D'),
    W: fullSuit('C'),
  };
}

function makeSingletonDummyHands(): Record<Seat, Card[]> {
  // W holds 12 Clubs + 1 Spade (wait: give W all 13 Diamonds except 1 in N so W MUST lead D!)
  const diamonds = fullSuit('D');
  const spades = fullSuit('S');
  const hearts = fullSuit('H');
  const clubs = fullSuit('C');

  // N has exactly 1 Diamond (2D) and 12 Hearts -> when W leads a Diamond, N has 1 legal card!
  const nHand: Card[] = [diamonds[0]!, ...hearts.slice(0, 12)];
  // W has the other 12 Diamonds + 2H -> force W to lead a Diamond via custom bot or all Diamonds
  // Even simpler: give W 12 Diamonds + 12? Wait: 13 cards each!
  // Give W 12 Diamonds (3..A) + 2H, and S 13 Spades, E 13 Clubs -> W leads a Diamond with a test bot!
  const wHand: Card[] = [...diamonds.slice(1), hearts[12]!];
  const sHand: Card[] = [...spades];
  const eHand: Card[] = [...clubs];
  return { N: nHand, E: eHand, S: sHand, W: wHand };
}

function card(suit: Suit, rank: Card['rank']): Card {
  return { suit, rank };
}

function makeHandsFromFixed(
  fixed: Partial<Record<Seat, Card[]>>,
): Record<Seat, Card[]> {
  const used = new Set<string>();
  const hands: Record<Seat, Card[]> = { N: [], E: [], S: [], W: [] };
  for (const seat of ['N', 'E', 'S', 'W'] as const) {
    for (const c of fixed[seat] ?? []) {
      const key = `${c.suit}:${c.rank}`;
      if (used.has(key)) {
        throw new Error(`Duplicate card ${key} in test deal`);
      }
      used.add(key);
      hands[seat].push(c);
    }
  }
  const remaining = createDeck().filter((c) => !used.has(`${c.suit}:${c.rank}`));
  let cursor = 0;
  for (const seat of ['N', 'E', 'S', 'W'] as const) {
    while (hands[seat].length < 13) {
      hands[seat].push(remaining[cursor++]!);
    }
  }
  return hands;
}

function playToScored(ctrl: LocalGameController, botMs = 100, pauseMs = 500): void {
  let safety = 0;
  while (ctrl.getSnapshot().view.phase !== 'scored' && safety < 300) {
    safety += 1;
    const snap = ctrl.getSnapshot();
    if (snap.isTrickPaused) {
      vi.advanceTimersByTime(pauseMs);
      continue;
    }
    if (snap.view.canAct && snap.view.legalCards.length > 0) {
      ctrl.playCard(snap.view.legalCards[0]!);
    } else {
      vi.advanceTimersByTime(botMs);
    }
  }
}

describe('LocalGameController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('plays a complete Solo Quick Play hand with trick pause, dummy control, skipTrickPause, and single stats recording', () => {
    const onHandScored = vi.fn();
    const ctrl = new LocalGameController({
      mode: 'quick',
      nickname: 'Alex',
      seed: 12345,
      timings: { botMoveMs: 100, trickPauseMs: 500 },
      onHandScored,
    });

    const initial = ctrl.getSnapshot();
    expect(initial.mode).toBe('quick');
    expect(initial.view.phase).toBe('playing');
    expect(initial.view.contract?.declarer).toBe('S');
    expect(initial.seats.S.nickname).toBe('Alex');
    expect(initial.view.dummyRevealed).toBe(false);
    expect(initial.canUndoTrick).toBe(false);
    expect(initial.sessionScore).toEqual({ ns: 0, ew: 0, handsPlayed: 0 });
    expect(initial.handHistory).toHaveLength(0);

    // West bot leads opening card after 100ms
    vi.advanceTimersByTime(100);
    const afterLead = ctrl.getSnapshot();
    expect(afterLead.view.currentTrick).toHaveLength(1);
    expect(afterLead.view.currentTrick[0]?.seat).toBe('W');
    expect(afterLead.view.dummyRevealed).toBe(true);
    // Declarer (South) controls Dummy (North) — bot must NOT auto-play North
    expect(afterLead.view.currentTurn).toBe('N');
    expect(afterLead.view.canAct).toBe(true);
    expect(afterLead.view.legalCards.length).toBeGreaterThan(0);

    // Advance extra time without human action: North must still wait for human!
    vi.advanceTimersByTime(1000);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('N');
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);

    // Play North's card (human controlling dummy)
    const dummyCard = ctrl.getSnapshot().view.legalCards[0]!;
    ctrl.playCard(dummyCard);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(2);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('E');

    // East bot plays after 100ms
    vi.advanceTimersByTime(100);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(3);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('S');
    expect(ctrl.getSnapshot().view.canAct).toBe(true);

    // South plays 4th card -> enters completed-trick pause showing all 4 cards
    const southCard = ctrl.getSnapshot().view.legalCards[0]!;
    ctrl.playCard(southCard);
    const paused = ctrl.getSnapshot();
    expect(paused.isTrickPaused).toBe(true);
    expect(paused.view.currentTrick).toHaveLength(4);
    expect(paused.view.canAct).toBe(false);
    expect(paused.view.nsTricks + paused.view.ewTricks).toBe(1);

    // Clicking skipTrickPause clears the 4-card trick immediately
    ctrl.skipTrickPause();
    const afterSkip = ctrl.getSnapshot();
    expect(afterSkip.isTrickPaused).toBe(false);
    expect(afterSkip.view.currentTrick).toHaveLength(0);

    // Drive the remaining 12 tricks to completion
    playToScored(ctrl, 100, 500);

    const finalSnap = ctrl.getSnapshot();
    expect(finalSnap.view.phase).toBe('scored');
    expect(finalSnap.view.score).not.toBeNull();
    expect(finalSnap.view.allHands).not.toBeNull();
    expect(finalSnap.view.completedTricks).toHaveLength(13);
    expect(finalSnap.view.nsTricks + finalSnap.view.ewTricks).toBe(13);
    expect(onHandScored).toHaveBeenCalledTimes(1);
    expect(finalSnap.sessionScore.handsPlayed).toBe(1);
    expect(finalSnap.sessionScore.ns).toBe(finalSnap.view.score!.nsDelta);
    expect(finalSnap.sessionScore.ew).toBe(finalSnap.view.score!.ewDelta);
    expect(finalSnap.handHistory).toHaveLength(1);
    expect(finalSnap.handHistory[0]?.seed).toBe(finalSnap.view.seed);

    // Replaying the same deal preserves seed/dealNumber and does NOT re-record stats
    const originalSeed = finalSnap.view.seed;
    const originalDealNumber = finalSnap.view.dealNumber;
    ctrl.replayHand();
    const replayed = ctrl.getSnapshot();
    expect(replayed.view.phase).toBe('playing');
    expect(replayed.view.seed).toBe(originalSeed);
    expect(replayed.view.dealNumber).toBe(originalDealNumber);
    expect(replayed.view.nsTricks).toBe(0);
    expect(replayed.view.ewTricks).toBe(0);

    // Play the replayed deal to completion and confirm stats/session/history are not double-counted
    playToScored(ctrl, 100, 500);
    expect(ctrl.getSnapshot().view.phase).toBe('scored');
    expect(onHandScored).toHaveBeenCalledTimes(1);
    expect(ctrl.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrl.getSnapshot().handHistory).toHaveLength(1);

    ctrl.dispose();
  });

  it('completes a Solo Handz Bidding auction, strain pick, and full play', () => {
    const onHandScored = vi.fn();
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 1,
      seed: 999,
      dealer: 'S',
      bot: passOnlyBot,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
      onHandScored,
    });

    expect(ctrl.getSnapshot().view.phase).toBe('bidding');
    expect(ctrl.getSnapshot().view.currentTurn).toBe('S');
    expect(ctrl.getSnapshot().view.canAct).toBe(true);

    // Human bids 2; W, N, E bots pass automatically
    ctrl.makeBid('2');
    expect(ctrl.getSnapshot().view.auction).toHaveLength(1);

    vi.advanceTimersByTime(50); // W passes
    vi.advanceTimersByTime(50); // N passes
    vi.advanceTimersByTime(50); // E passes -> choose_strain

    const strainSnap = ctrl.getSnapshot();
    expect(strainSnap.view.phase).toBe('choose_strain');
    expect(strainSnap.view.canAct).toBe(true);
    expect(strainSnap.view.highestBid).toEqual({ seat: 'S', level: 2, doubled: 'none' });

    // Human picks Spades
    ctrl.chooseStrain('S');
    const playSnap = ctrl.getSnapshot();
    expect(playSnap.view.phase).toBe('playing');
    expect(playSnap.view.contract).toEqual({
      level: 2,
      strain: 'S',
      declarer: 'S',
      doubled: 'none',
      vulnerable: false,
    });
    expect(playSnap.view.currentTurn).toBe('W');

    playToScored(ctrl, 50, 200);

    expect(ctrl.getSnapshot().view.phase).toBe('scored');
    expect(onHandScored).toHaveBeenCalledTimes(1);

    ctrl.dispose();
  });

  it('records negative net pointsDelta when South goes down and accumulates sessionScore/handHistory across hands', () => {
    const onHandScored = vi.fn();
    // Give E/W all 13 Clubs and Diamonds while S bids an impossible 7NT (must go down!)
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 3,
      seed: 404,
      dealer: 'S',
      hands: {
        N: fullSuit('H'),
        E: fullSuit('D'),
        S: fullSuit('S'),
        W: fullSuit('C'),
      },
      bot: passOnlyBot,
      timings: { botMoveMs: 20, trickPauseMs: 50 },
      onHandScored,
    });

    // Bid 7 and pick NT: West leads Clubs and runs all 13 Clubs -> South goes down 13!
    ctrl.makeBid('7');
    vi.advanceTimersByTime(20);
    vi.advanceTimersByTime(20);
    vi.advanceTimersByTime(20);
    expect(ctrl.getSnapshot().view.phase).toBe('choose_strain');
    ctrl.chooseStrain('NT');

    playToScored(ctrl, 20, 50);

    const scored1 = ctrl.getSnapshot();
    expect(scored1.view.phase).toBe('scored');
    expect(scored1.view.score?.made).toBe(false);
    expect(scored1.view.score?.nsDelta).toBe(0);
    expect(scored1.view.score?.ewDelta).toBeGreaterThan(0);

    expect(onHandScored).toHaveBeenCalledTimes(1);
    const firstArg = onHandScored.mock.calls[0]![0];
    expect(firstArg.made).toBe(false);
    expect(firstArg.pointsDelta).toBe(
      scored1.view.score!.nsDelta - scored1.view.score!.ewDelta,
    );
    expect(firstArg.pointsDelta).toBeLessThan(0);

    expect(scored1.sessionScore).toEqual({
      ns: 0,
      ew: scored1.view.score!.ewDelta,
      handsPlayed: 1,
    });
    expect(scored1.handHistory).toHaveLength(1);

    // Advance to hand 2 and finish it
    ctrl.nextHand();
    expect(ctrl.getSnapshot().view.dealNumber).toBe(2);
    // Pass-only bot means if S bids 1 (when turn reaches S), S declares
    let guard = 0;
    while (ctrl.getSnapshot().view.phase === 'bidding' && guard < 10) {
      guard += 1;
      if (ctrl.getSnapshot().view.canAct) {
        ctrl.makeBid('1');
      } else {
        vi.advanceTimersByTime(20);
      }
    }
    if (ctrl.getSnapshot().view.phase === 'choose_strain') {
      ctrl.chooseStrain('NT');
    }
    playToScored(ctrl, 20, 50);

    const scored2 = ctrl.getSnapshot();
    expect(scored2.view.phase).toBe('scored');
    expect(scored2.sessionScore.handsPlayed).toBe(2);
    expect(scored2.handHistory).toHaveLength(2);
    expect(scored2.sessionScore.ns).toBe(
      scored1.view.score!.nsDelta + scored2.view.score!.nsDelta,
    );
    expect(scored2.sessionScore.ew).toBe(
      scored1.view.score!.ewDelta + scored2.view.score!.ewDelta,
    );

    ctrl.dispose();
  });

  it('supports undoTrick mid-trick and after trick completion, and replayFromTrick without double-counting', () => {
    const onHandScored = vi.fn();
    const ctrl = new LocalGameController({
      mode: 'quick',
      seed: 12345,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
      onHandScored,
    });

    // Before human has played in Trick 1, cannot undo
    expect(ctrl.getSnapshot().canUndoTrick).toBe(false);
    vi.advanceTimersByTime(50); // W leads
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);
    expect(ctrl.getSnapshot().canUndoTrick).toBe(false);

    // Human plays North's card (mid-trick 1) -> canUndoTrick becomes true
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(2);
    expect(ctrl.getSnapshot().canUndoTrick).toBe(true);

    // Undo mid-trick rewinds to start of Trick 1
    ctrl.undoTrick();
    expect(ctrl.getSnapshot().view.completedTricksCount).toBe(0);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(0);
    expect(ctrl.getSnapshot().canUndoTrick).toBe(false);
    expect(ctrl.getSnapshot().errorToast?.message).toContain('Rewound to Trick 1');

    // Play Trick 1 to completion (into trick pause)
    vi.advanceTimersByTime(50); // W leads
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!); // N
    vi.advanceTimersByTime(50); // E
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!); // S -> trick 1 paused
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    expect(ctrl.getSnapshot().canUndoTrick).toBe(true);

    // Undo during trick pause clears pause and rewinds to Trick 1 start
    ctrl.undoTrick();
    expect(ctrl.getSnapshot().isTrickPaused).toBe(false);
    expect(ctrl.getSnapshot().view.completedTricksCount).toBe(0);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(0);

    // Play the entire deal to scored
    playToScored(ctrl, 50, 200);
    expect(ctrl.getSnapshot().view.phase).toBe('scored');
    expect(onHandScored).toHaveBeenCalledTimes(1);
    expect(ctrl.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrl.getSnapshot().handHistory).toHaveLength(1);

    // Replay from Trick 4 (0-based trickIndex = 3)
    ctrl.replayFromTrick(3);
    const rewound = ctrl.getSnapshot();
    expect(rewound.view.phase).toBe('playing');
    expect(rewound.view.completedTricksCount).toBe(3);
    expect(rewound.view.currentTrick).toHaveLength(0);
    expect(rewound.view.nsTricks + rewound.view.ewTricks).toBe(3);
    expect(rewound.errorToast?.message).toContain('Replaying from Trick 4');

    // Finish the replayed deal — must NOT double-count stats/sessionScore/handHistory
    playToScored(ctrl, 50, 200);
    expect(ctrl.getSnapshot().view.phase).toBe('scored');
    expect(onHandScored).toHaveBeenCalledTimes(1);
    expect(ctrl.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrl.getSnapshot().handHistory).toHaveLength(1);

    ctrl.dispose();
  });

  it('allows declarer to claim remaining tricks when guaranteed to win all remaining tricks', () => {
    const onHandScored = vi.fn();
    const ctrl = new LocalGameController({
      mode: 'quick',
      seed: 777,
      hands: makeAllSpadesSouthHands(),
      timings: { botMoveMs: 50, trickPauseMs: 200 },
      onHandScored,
    });

    // Play Trick 1: W leads Club, N discards Heart, E discards Diamond, S ruffs with Spade
    vi.advanceTimersByTime(50); // W leads
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!); // N
    vi.advanceTimersByTime(50); // E
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!); // S wins Trick 1
    ctrl.skipTrickPause();

    // At the start of Trick 2, South holds 12 trumps and opponents hold 0 trumps
    const beforeClaim = ctrl.getSnapshot();
    expect(beforeClaim.view.phase).toBe('playing');
    expect(beforeClaim.view.completedTricksCount).toBe(1);
    expect(beforeClaim.view.currentTrick).toHaveLength(0);
    expect(beforeClaim.view.canClaimRemaining).toBe(true);

    ctrl.claimTricks();

    const afterClaim = ctrl.getSnapshot();
    expect(afterClaim.view.phase).toBe('scored');
    expect(afterClaim.view.nsTricks).toBe(13);
    expect(afterClaim.view.ewTricks).toBe(0);
    expect(afterClaim.view.completedTricks).toHaveLength(13);
    expect(afterClaim.view.score?.made).toBe(true);
    expect(afterClaim.sessionScore.handsPlayed).toBe(1);
    expect(afterClaim.handHistory).toHaveLength(1);
    expect(onHandScored).toHaveBeenCalledTimes(1);
    expect(afterClaim.errorToast?.message).toContain('claimed');

    ctrl.dispose();
  });

  it('auto-plays singletons when enabled and cancels cleanly when disabled or paused', () => {
    const diamondLeadBot: BotStrategy = {
      ...baselineBot,
      name: 'diamond-lead-test',
      chooseCard: (view) =>
        view.legalCards.find((c) => c.suit === 'D') ?? view.legalCards[0]!,
    };

    const ctrl = new LocalGameController({
      mode: 'quick',
      seed: 88,
      hands: makeSingletonDummyHands(),
      autoPlaySingletons: true,
      bot: diamondLeadBot,
      timings: { botMoveMs: 50, trickPauseMs: 200, singletonPlayMs: 120 },
    });

    // W leads a Diamond -> N (Dummy, controlled by South) has ONLY 1 Diamond (2D)
    vi.advanceTimersByTime(50);
    const afterLead = ctrl.getSnapshot();
    expect(afterLead.view.currentTurn).toBe('N');
    expect(afterLead.view.legalCards).toHaveLength(1);
    expect(afterLead.view.currentTrick).toHaveLength(1);

    // Before singletonPlayMs elapses, singleton is not yet played
    vi.advanceTimersByTime(60);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);

    // Turning autoPlaySingletons off cancels the pending timer
    ctrl.setAutoPlaySingletons(false);
    vi.advanceTimersByTime(200);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('N');

    // Turning autoPlaySingletons back on schedules and plays the singleton cleanly
    ctrl.setAutoPlaySingletons(true);
    vi.advanceTimersByTime(120);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(2);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('E');

    ctrl.dispose();
  });

  it('provides coach hints across bidding, choose_strain, and playing phases', () => {
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 2,
      seed: 999,
      dealer: 'S',
      bot: passOnlyBot,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    // Bidding phase hint when South can act
    ctrl.requestHint();
    expect(ctrl.getSnapshot().errorToast?.tone).toBe('info');
    expect(ctrl.getSnapshot().errorToast?.message).toContain('Coach:');

    // Placing a bid immediately clears the stale coach hint toast
    ctrl.makeBid('1');
    expect(ctrl.getSnapshot().errorToast).toBeNull();

    // Request hint while waiting on W (not South's turn)
    ctrl.requestHint();
    expect(ctrl.getSnapshot().errorToast?.message).toContain('Wait for your turn');

    // Advance W, N, E passes -> choose_strain phase
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    expect(ctrl.getSnapshot().view.phase).toBe('choose_strain');

    ctrl.requestHint();
    expect(ctrl.getSnapshot().errorToast?.tone).toBe('info');
    expect(ctrl.getSnapshot().errorToast?.message).toContain('Coach: Choose');

    // Choosing a strain immediately clears the coach hint toast
    ctrl.chooseStrain('S');
    expect(ctrl.getSnapshot().errorToast).toBeNull();

    // W leads -> playing phase hint for Dummy (North)
    vi.advanceTimersByTime(50);
    expect(ctrl.getSnapshot().view.phase).toBe('playing');
    expect(ctrl.getSnapshot().view.canAct).toBe(true);

    ctrl.requestHint();
    expect(ctrl.getSnapshot().errorToast?.tone).toBe('info');
    expect(ctrl.getSnapshot().errorToast?.message).toContain('Coach:');

    // Playing a card immediately clears the coach hint toast
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!);
    expect(ctrl.getSnapshot().errorToast).toBeNull();

    ctrl.dispose();
  });

  it('redeals cleanly on 4 consecutive passes in Solo Bidding mode', () => {
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 1,
      seed: 77,
      dealer: 'S',
      bot: passOnlyBot,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    ctrl.makeBid('P');
    vi.advanceTimersByTime(50); // W passes
    vi.advanceTimersByTime(50); // N passes
    vi.advanceTimersByTime(50); // E passes -> all-pass redeal!

    const afterRedeal = ctrl.getSnapshot();
    expect(afterRedeal.view.dealNumber).toBe(2);
    expect(afterRedeal.view.dealer).toBe('W');
    expect(afterRedeal.view.phase).toBe('bidding');
    expect(afterRedeal.errorToast?.message).toContain('dealing hand #2');

    ctrl.dispose();
  });

  it('cancels all pending timers and stops emitting after dispose()', () => {
    const listener = vi.fn();
    const ctrl = new LocalGameController({
      mode: 'quick',
      seed: 42,
      timings: { botMoveMs: 100, trickPauseMs: 500 },
    });
    ctrl.subscribe(listener);

    // West bot timer is pending; dispose immediately before it fires
    ctrl.dispose();
    vi.advanceTimersByTime(5000);

    expect(listener).not.toHaveBeenCalled();
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(0);
  });

  it('resumes bot lead cleanly after pause() -> resume() (React StrictMode cycle)', () => {
    const listener = vi.fn();
    const ctrl = new LocalGameController({
      mode: 'quick',
      seed: 12345,
      timings: { botMoveMs: 100, trickPauseMs: 500 },
    });
    ctrl.subscribe(listener);

    // Simulate StrictMode cleanup -> remount
    ctrl.pause();
    vi.advanceTimersByTime(500);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(0);

    ctrl.resume();
    vi.advanceTimersByTime(100);

    const afterLead = ctrl.getSnapshot();
    expect(afterLead.view.currentTrick).toHaveLength(1);
    expect(afterLead.view.currentTrick[0]?.seat).toBe('W');
    expect(afterLead.view.dummyRevealed).toBe(true);
    expect(listener).toHaveBeenCalled();

    ctrl.dispose();
  });

  it('transfers declarer play to the human when Partner Bot (North) wins the auction', () => {
    const northWinsBot: BotStrategy = {
      ...baselineBot,
      name: 'north-wins-test',
      chooseBid: (view) =>
        view.currentTurn === 'N' && view.highestBid === null ? '1S' : 'P',
    };

    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 4,
      seed: 321,
      dealer: 'S',
      bot: northWinsBot,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    // S passes -> W passes -> N bids 1S -> E passes -> S passes -> W passes
    ctrl.makeBid('P');
    vi.advanceTimersByTime(50); // W passes
    vi.advanceTimersByTime(50); // N bids 1S
    vi.advanceTimersByTime(50); // E passes
    ctrl.makeBid('P');
    vi.advanceTimersByTime(50); // W passes -> auction ends, N won

    const playSnap = ctrl.getSnapshot();
    expect(playSnap.view.phase).toBe('playing');
    expect(playSnap.view.contract?.declarer).toBe('S');
    expect(playSnap.view.dummySeat).toBe('N');
    expect(playSnap.view.currentTurn).toBe('W');
    expect(playSnap.errorToast?.message).toContain('Partner won the auction');

    // W leads -> N (Dummy) is revealed and human (S) can act for N!
    vi.advanceTimersByTime(50);
    const afterLead = ctrl.getSnapshot();
    expect(afterLead.view.currentTurn).toBe('N');
    expect(afterLead.view.canAct).toBe(true);
    expect(afterLead.view.dummyRevealed).toBe(true);

    ctrl.dispose();
  });

  it('uses Level 9 Coach hint copy for Takeout Double (X), Stayman 2C, and strong 2C opening', () => {
    // 1. Level 9 Takeout Double over opponent's 1H opening
    const takeoutHands = makeHandsFromFixed({
      E: [
        card('H', 14), card('H', 13), card('H', 12), card('H', 11), card('H', 10),
        card('D', 14), card('C', 14),
        card('S', 3), card('S', 2), card('D', 5), card('D', 4), card('C', 4), card('C', 2),
      ],
      S: [
        card('S', 14), card('S', 13), card('S', 12), card('S', 4),
        card('H', 2),
        card('D', 13), card('D', 12), card('D', 7), card('D', 6),
        card('C', 9), card('C', 8), card('C', 7), card('C', 6),
      ],
    });

    const takeoutCtrl = new LocalGameController({
      mode: 'bidding',
      level: 9,
      seed: 9001,
      dealer: 'E',
      hands: takeoutHands,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    // East opens 1H -> South's turn
    vi.advanceTimersByTime(50);
    expect(takeoutCtrl.getSnapshot().view.auction[0]?.bid).toBe('1H');
    expect(takeoutCtrl.getSnapshot().view.currentTurn).toBe('S');

    takeoutCtrl.requestHint();
    expect(takeoutCtrl.getSnapshot().errorToast?.message).toBe(
      'Coach: Takeout Double (X) — 12+ HCP with support for unbid suits; asks Partner to bid their best suit.',
    );
    expect(takeoutCtrl.getSnapshot().hintCard).toBeNull();
    takeoutCtrl.dispose();

    // 2. Level 9 Stayman 2C after Partner opens 1NT
    const staymanHands = makeHandsFromFixed({
      N: [
        card('S', 14), card('S', 12), card('S', 5), card('S', 2),
        card('H', 13), card('H', 11), card('H', 4),
        card('D', 13), card('D', 12), card('D', 3),
        card('C', 11), card('C', 6), card('C', 5),
      ],
      E: [
        card('S', 8), card('S', 7), card('S', 6),
        card('H', 9), card('H', 7), card('H', 6), card('H', 5),
        card('D', 9), card('D', 8), card('D', 4),
        card('C', 10), card('C', 8), card('C', 2),
      ],
      S: [
        card('S', 13), card('S', 11), card('S', 9), card('S', 3),
        card('H', 12), card('H', 8), card('H', 2),
        card('D', 14), card('D', 7), card('D', 6),
        card('C', 9), card('C', 4), card('C', 3),
      ],
    });

    const staymanCtrl = new LocalGameController({
      mode: 'bidding',
      level: 9,
      seed: 9002,
      dealer: 'N',
      hands: staymanHands,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    // North opens 1NT, East passes -> South's turn
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    expect(staymanCtrl.getSnapshot().view.auction[0]?.bid).toBe('1NT');
    expect(staymanCtrl.getSnapshot().view.currentTurn).toBe('S');

    staymanCtrl.requestHint();
    expect(staymanCtrl.getSnapshot().errorToast?.message).toBe(
      'Coach: Bid 2♣ (Stayman) — asks Partner if they hold a 4-card major.',
    );
    expect(staymanCtrl.getSnapshot().hintCard).toBeNull();
    staymanCtrl.dispose();

    // 3. Level 9 strong artificial 2C opening (22+ HCP)
    const strong2CHands = makeHandsFromFixed({
      S: [
        card('S', 14), card('S', 13), card('S', 12), card('S', 11), card('S', 5),
        card('H', 14), card('H', 13), card('H', 12), card('H', 4),
        card('D', 14), card('D', 3),
        card('C', 5), card('C', 2),
      ],
    });

    const strong2CCtrl = new LocalGameController({
      mode: 'bidding',
      level: 9,
      seed: 9003,
      dealer: 'S',
      hands: strong2CHands,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    strong2CCtrl.requestHint();
    expect(strong2CCtrl.getSnapshot().errorToast?.message).toBe(
      'Coach: Open 2♣ — artificial strong forcing opening (22+ HCP).',
    );
    expect(strong2CCtrl.getSnapshot().hintCard).toBeNull();
    strong2CCtrl.dispose();
  });

  it('sets hintCard during play hints and clears it on card play, undo, and toast auto-dismiss', () => {
    const ctrl = new LocalGameController({
      mode: 'quick',
      seed: 12345,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    expect(ctrl.getSnapshot().hintCard).toBeNull();

    // W leads opening card -> N (Dummy, controlled by South) to act
    vi.advanceTimersByTime(50);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('N');
    expect(ctrl.getSnapshot().view.canAct).toBe(true);

    // Request hint -> hintCard set to a legal card
    ctrl.requestHint();
    const afterHint = ctrl.getSnapshot();
    expect(afterHint.hintCard).not.toBeNull();
    expect(afterHint.view.legalCards).toContainEqual(afterHint.hintCard);

    // Toast auto-dismiss (5200ms) also clears hintCard
    vi.advanceTimersByTime(5200);
    expect(ctrl.getSnapshot().errorToast).toBeNull();
    expect(ctrl.getSnapshot().hintCard).toBeNull();

    // Request hint again and play the recommended card -> clears hintCard immediately
    ctrl.requestHint();
    const hintedDummyCard = ctrl.getSnapshot().hintCard;
    expect(hintedDummyCard).not.toBeNull();
    ctrl.playCard(hintedDummyCard!);
    expect(ctrl.getSnapshot().hintCard).toBeNull();
    expect(ctrl.getSnapshot().errorToast).toBeNull();

    // Advance East -> South's turn -> request hint -> undoTrick clears hintCard
    vi.advanceTimersByTime(50);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('S');
    ctrl.requestHint();
    expect(ctrl.getSnapshot().hintCard).not.toBeNull();
    ctrl.undoTrick();
    expect(ctrl.getSnapshot().hintCard).toBeNull();

    ctrl.dispose();
  });
});
