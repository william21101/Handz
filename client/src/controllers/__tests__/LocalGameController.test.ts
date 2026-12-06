import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RANKS,
  baselineBot,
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
    expect(initial.view.seed).toBeNull();
    expect(initial.view.contract?.declarer).toBe('S');
    expect(initial.seats.S.nickname).toBe('Alex');
    expect(initial.view.dummyRevealed).toBe(false);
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

    // Replaying the same deal preserves seed/dealNumber (masked until scored) and does NOT re-record stats
    const originalSeed = finalSnap.view.seed;
    expect(originalSeed).toBe(12345);
    const originalDealNumber = finalSnap.view.dealNumber;
    ctrl.replayHand();
    const replayed = ctrl.getSnapshot();
    expect(replayed.view.phase).toBe('playing');
    expect(replayed.view.seed).toBeNull();
    expect(replayed.view.dealNumber).toBe(originalDealNumber);
    expect(replayed.view.nsTricks).toBe(0);
    expect(replayed.view.ewTricks).toBe(0);

    // Play the replayed deal to completion and confirm seed matches originalSeed and stats/session/history are not double-counted
    playToScored(ctrl, 100, 500);
    expect(ctrl.getSnapshot().view.phase).toBe('scored');
    expect(ctrl.getSnapshot().view.seed).toBe(originalSeed);
    expect(onHandScored).toHaveBeenCalledTimes(1);
    expect(ctrl.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrl.getSnapshot().handHistory).toHaveLength(1);

    ctrl.dispose();
  });

  it('completes a Solo Handz Bidding auction, strain pick, and full play', () => {
    const onHandScored = vi.fn();
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 2,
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
      level: 4,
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

  it('supports replayFromTrick without double-counting stats or handHistory', () => {
    const onHandScored = vi.fn();
    const ctrl = new LocalGameController({
      mode: 'quick',
      seed: 12345,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
      onHandScored,
    });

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
    expect(rewound.view.seed).toBeNull();
    expect(rewound.view.completedTricksCount).toBe(3);
    expect(rewound.view.currentTrick).toHaveLength(0);
    expect(rewound.view.nsTricks + rewound.view.ewTricks).toBe(3);
    expect(rewound.errorToast?.message).toContain('Replaying from Trick 4');

    // Finish the replayed deal — must NOT double-count stats/sessionScore/handHistory
    playToScored(ctrl, 50, 200);
    expect(ctrl.getSnapshot().view.phase).toBe('scored');
    expect(ctrl.getSnapshot().view.seed).toBe(12345);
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

  it('redeals cleanly on 4 consecutive passes in Solo Bidding mode', () => {
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 2,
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
      level: 5,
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

  it('avoids double-wait after trick pause when a bot leads the next trick', () => {
    // South plays 1NT with default normal timings (botMoveMs: 450, trickPauseMs: 1300)
    // W holds all Clubs, N all Hearts, E all Diamonds, S all Spades -> W wins Trick 1!
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 4,
      seed: 515,
      dealer: 'S',
      animationSpeed: 'normal',
      hands: {
        S: fullSuit('S'),
        N: fullSuit('H'),
        E: fullSuit('D'),
        W: fullSuit('C'),
      },
      bot: passOnlyBot,
    });

    ctrl.makeBid('1');
    vi.advanceTimersByTime(450); // W passes
    vi.advanceTimersByTime(450); // N passes
    vi.advanceTimersByTime(450); // E passes
    ctrl.chooseStrain('NT');

    // Opening lead from W uses full botMoveMs (450ms)
    vi.advanceTimersByTime(440);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(0);
    vi.advanceTimersByTime(10);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);
    expect(ctrl.getSnapshot().view.currentTrick[0]?.seat).toBe('W');

    // N plays Heart, E plays Diamond (450ms), S plays Spade -> W wins Trick 1
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!);
    vi.advanceTimersByTime(450);
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!);

    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(4);

    // Wait full trickPauseMs (1300ms): trick clears
    vi.advanceTimersByTime(1299);
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    vi.advanceTimersByTime(1);
    const cleared = ctrl.getSnapshot();
    expect(cleared.isTrickPaused).toBe(false);
    expect(cleared.view.currentTrick).toHaveLength(0);
    expect(cleared.view.currentTurn).toBe('W');

    // W must lead Trick 2 within <= 60ms (NOT stacking another 450ms botMoveMs!)
    vi.advanceTimersByTime(60);
    const afterLead = ctrl.getSnapshot();
    expect(afterLead.view.currentTrick).toHaveLength(1);
    expect(afterLead.view.currentTrick[0]?.seat).toBe('W');

    // Complete Trick 2 and verify skipTrickPause also leads within <= 60ms
    ctrl.playCard(afterLead.view.legalCards[0]!); // N
    vi.advanceTimersByTime(450); // E
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!); // S -> W wins Trick 2
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);

    ctrl.skipTrickPause();
    expect(ctrl.getSnapshot().isTrickPaused).toBe(false);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(0);

    vi.advanceTimersByTime(60);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);
    expect(ctrl.getSnapshot().view.currentTrick[0]?.seat).toBe('W');

    ctrl.dispose();
  });

  it('uses adaptive short delays for trivial bot actions while keeping normal pacing on real decisions', () => {
    // 1. Forced pass during bidding (legalBids.length === 1 after bid of 7)
    const bidCtrl = new LocalGameController({
      mode: 'bidding',
      level: 4,
      seed: 601,
      dealer: 'S',
      animationSpeed: 'normal',
      bot: passOnlyBot,
    });

    bidCtrl.makeBid('7');
    expect(bidCtrl.getSnapshot().view.auction).toHaveLength(1);

    // Trivial forced pass should fire at ~90ms, not 450ms
    vi.advanceTimersByTime(80);
    expect(bidCtrl.getSnapshot().view.auction).toHaveLength(1);
    vi.advanceTimersByTime(15); // 95ms -> W passed
    expect(bidCtrl.getSnapshot().view.auction).toHaveLength(2);
    vi.advanceTimersByTime(95); // N passed
    expect(bidCtrl.getSnapshot().view.auction).toHaveLength(3);
    vi.advanceTimersByTime(95); // E passed -> choose_strain
    expect(bidCtrl.getSnapshot().view.phase).toBe('choose_strain');
    bidCtrl.dispose();

    // Real bidding decision (after bid of 2, legalBids.length > 1) still uses full 450ms
    const realBidCtrl = new LocalGameController({
      mode: 'bidding',
      level: 4,
      seed: 602,
      dealer: 'S',
      animationSpeed: 'normal',
      bot: passOnlyBot,
    });
    realBidCtrl.makeBid('2');
    vi.advanceTimersByTime(250);
    expect(realBidCtrl.getSnapshot().view.auction).toHaveLength(1);
    vi.advanceTimersByTime(200); // 450ms total
    expect(realBidCtrl.getSnapshot().view.auction).toHaveLength(2);
    realBidCtrl.dispose();

    // 2. Singleton follow-suit play (legalCards.length === 1) uses ~90ms instead of 450ms
    const diamonds = fullSuit('D');
    const spades = fullSuit('S');
    const hearts = fullSuit('H');
    const clubs = fullSuit('C');
    // W has 12 Diamonds + 1 Heart, E has 1 Diamond (2D) + 12 Clubs -> when W leads Diamond, E has 1 legal card!
    const diamondLeadBot: BotStrategy = {
      ...baselineBot,
      name: 'diamond-lead-adaptive',
      chooseCard: (view) =>
        view.legalCards.find((c) => c.suit === 'D') ?? view.legalCards[0]!,
    };
    const playCtrl = new LocalGameController({
      mode: 'quick',
      seed: 603,
      animationSpeed: 'normal',
      hands: {
        W: [...diamonds.slice(1), hearts[12]!],
        E: [diamonds[0]!, ...clubs.slice(0, 12)],
        N: [...hearts.slice(0, 12), clubs[12]!],
        S: [...spades],
      },
      bot: diamondLeadBot,
    });

    // W opening lead is a real decision (13 cards) -> 450ms
    vi.advanceTimersByTime(250);
    expect(playCtrl.getSnapshot().view.currentTrick).toHaveLength(0);
    vi.advanceTimersByTime(200);
    expect(playCtrl.getSnapshot().view.currentTrick).toHaveLength(1);
    expect(playCtrl.getSnapshot().view.currentTrick[0]?.card.suit).toBe('D');

    // N (human dummy) discards -> now E has ONLY 1 legal card (2D)
    playCtrl.playCard(playCtrl.getSnapshot().view.legalCards[0]!);
    expect(playCtrl.getSnapshot().view.currentTurn).toBe('E');

    // E plays singleton in ~90ms, far faster than 450ms
    vi.advanceTimersByTime(80);
    expect(playCtrl.getSnapshot().view.currentTrick).toHaveLength(2);
    vi.advanceTimersByTime(15); // 95ms total
    expect(playCtrl.getSnapshot().view.currentTrick).toHaveLength(3);
    expect(playCtrl.getSnapshot().view.currentTurn).toBe('S');

    // 3. Trick 13 (1 card left): play through Trick 12 and confirm bots play Trick 13 in ~90ms
    playCtrl.playCard(playCtrl.getSnapshot().view.legalCards[0]!); // finish Trick 1
    let safety = 0;
    while (
      playCtrl.getSnapshot().view.completedTricksCount < 12 &&
      safety < 200
    ) {
      safety += 1;
      const snap = playCtrl.getSnapshot();
      if (snap.isTrickPaused) {
        playCtrl.skipTrickPause();
      } else if (snap.view.canAct && snap.view.legalCards.length > 0) {
        playCtrl.playCard(snap.view.legalCards[0]!);
      } else {
        vi.advanceTimersByTime(450);
      }
    }
    if (playCtrl.getSnapshot().isTrickPaused) {
      playCtrl.skipTrickPause();
    }
    expect(playCtrl.getSnapshot().view.completedTricksCount).toBe(12);
    // If human leads Trick 13, play human card and confirm following bot plays within 95ms
    if (playCtrl.getSnapshot().view.canAct) {
      playCtrl.playCard(playCtrl.getSnapshot().view.legalCards[0]!);
      expect(playCtrl.getSnapshot().view.currentTrick).toHaveLength(1);
      vi.advanceTimersByTime(95);
      expect(playCtrl.getSnapshot().view.currentTrick).toHaveLength(2);
    }

    playCtrl.dispose();
  });

  it('supports turbo speed mode timings (botMoveMs=40, trickPauseMs=180, singletonPlayMs=40, trivial=15)', () => {
    const diamondLeadBot: BotStrategy = {
      ...baselineBot,
      name: 'turbo-diamond-lead',
      chooseCard: (view) =>
        view.legalCards.find((c) => c.suit === 'D') ?? view.legalCards[0]!,
    };

    const ctrl = new LocalGameController({
      mode: 'quick',
      seed: 707,
      hands: makeSingletonDummyHands(),
      animationSpeed: 'turbo',
      autoPlaySingletons: true,
      bot: diamondLeadBot,
    });

    // W opening lead uses turbo botMoveMs (40ms)
    vi.advanceTimersByTime(35);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(0);
    vi.advanceTimersByTime(5); // 40ms
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('N');

    // N singleton auto-plays at turbo singletonPlayMs (40ms)
    vi.advanceTimersByTime(35);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);
    vi.advanceTimersByTime(5); // 40ms
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(2);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('E');

    // E plays in 40ms (13 cards in hand, off-suit -> real decision)
    vi.advanceTimersByTime(40);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(3);
    expect(ctrl.getSnapshot().view.currentTurn).toBe('S');

    // S plays 4th card -> turbo trickPauseMs is 180ms
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!);
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    vi.advanceTimersByTime(175);
    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    vi.advanceTimersByTime(5); // 180ms
    expect(ctrl.getSnapshot().isTrickPaused).toBe(false);

    // Dynamic setAnimationSpeed('turbo') also applies turbo trivial delay (15ms)
    const bidCtrl = new LocalGameController({
      mode: 'bidding',
      level: 4,
      seed: 708,
      dealer: 'S',
      animationSpeed: 'normal',
      bot: passOnlyBot,
    });
    bidCtrl.setAnimationSpeed('turbo');
    bidCtrl.makeBid('7');
    vi.advanceTimersByTime(15);
    expect(bidCtrl.getSnapshot().view.auction).toHaveLength(2);

    ctrl.dispose();
    bidCtrl.dispose();
  });

  it('auto-claims remaining tricks when a bot declarer has a guaranteed claim and records score/history cleanly', () => {
    const onHandScored = vi.fn();
    const eastBids4SBot: BotStrategy = {
      ...baselineBot,
      name: 'east-4s-bot',
      chooseBid: (view) =>
        view.currentTurn === 'E' && view.highestBid === null ? '4S' : 'P',
    };

    // East holds all 13 Spades, West all 13 Hearts, North all 13 Diamonds, South all 13 Clubs.
    // East declares 4S (both E & W are bots, so East stays declarer).
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 5,
      seed: 808,
      dealer: 'E',
      hands: {
        E: fullSuit('S'),
        W: fullSuit('H'),
        N: fullSuit('D'),
        S: fullSuit('C'),
      },
      bot: eastBids4SBot,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
      onHandScored,
    });

    // E bids 4S -> S passes -> W passes -> N passes -> 4S by East, South on opening lead!
    vi.advanceTimersByTime(50); // E bids 4S
    expect(ctrl.getSnapshot().view.currentTurn).toBe('S');
    ctrl.makeBid('P'); // S passes
    vi.advanceTimersByTime(50); // W passes
    vi.advanceTimersByTime(50); // N passes -> playing phase, South leads

    const startPlay = ctrl.getSnapshot();
    expect(startPlay.view.phase).toBe('playing');
    expect(startPlay.view.contract?.declarer).toBe('E');
    expect(startPlay.view.contract?.strain).toBe('S');
    expect(startPlay.view.currentTurn).toBe('S');

    // Trick 1: S leads Club -> W (dummy, controlled by E) plays Heart -> N plays Diamond -> E ruffs Spade!
    ctrl.playCard(startPlay.view.legalCards[0]!);
    vi.advanceTimersByTime(50); // W
    vi.advanceTimersByTime(50); // N
    vi.advanceTimersByTime(50); // E ruffs and wins Trick 1

    expect(ctrl.getSnapshot().isTrickPaused).toBe(true);
    expect(ctrl.getSnapshot().view.completedTricksCount).toBe(1);

    // Trick 1 pause finishes -> E is on lead between tricks with 12 trumps -> E auto-claims!
    vi.advanceTimersByTime(200);
    expect(ctrl.getSnapshot().isTrickPaused).toBe(false);

    vi.advanceTimersByTime(50);
    const scored = ctrl.getSnapshot();
    expect(scored.view.phase).toBe('scored');
    expect(scored.view.ewTricks).toBe(13);
    expect(scored.view.nsTricks).toBe(0);
    expect(scored.view.completedTricks).toHaveLength(13);
    expect(scored.view.score?.made).toBe(true);
    expect(scored.view.score?.declarerSide).toBe('EW');
    expect(scored.errorToast?.tone).toBe('info');
    expect(scored.errorToast?.message).toBe(
      'East Bot claimed the remaining 12 tricks!',
    );

    expect(scored.sessionScore.handsPlayed).toBe(1);
    expect(scored.sessionScore.ns).toBe(0);
    expect(scored.sessionScore.ew).toBe(scored.view.score!.ewDelta);
    expect(scored.handHistory).toHaveLength(1);
    expect(scored.handHistory[0]?.completedTricks).toHaveLength(13);
    expect(onHandScored).toHaveBeenCalledTimes(1);
    expect(onHandScored).toHaveBeenCalledWith({
      made: false,
      pointsDelta: -scored.view.score!.ewDelta,
      score: scored.view.score,
    });

    // Replaying the hand must not double-count sessionScore or handHistory
    ctrl.replayHand();
    vi.advanceTimersByTime(50); // E bids 4S
    ctrl.makeBid('P');
    vi.advanceTimersByTime(50); // W passes
    vi.advanceTimersByTime(50); // N passes
    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!);
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(200);
    vi.advanceTimersByTime(50);

    expect(ctrl.getSnapshot().view.phase).toBe('scored');
    expect(ctrl.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrl.getSnapshot().handHistory).toHaveLength(1);
    expect(onHandScored).toHaveBeenCalledTimes(1);

    ctrl.dispose();
  });

  it('flushes Trick 13 stats and handHistory if setMode, dispose, nextHand, or replayHand runs during Trick 13 pause', () => {
    const playUntilTrick13Pause = (
      ctrl: LocalGameController,
      botMs = 50,
      pauseMs = 500,
    ) => {
      let safety = 0;
      while (safety < 300) {
        safety += 1;
        const snap = ctrl.getSnapshot();
        if (snap.isTrickPaused && snap.view.completedTricksCount === 13) {
          return;
        }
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
      throw new Error('Did not reach Trick 13 pause');
    };

    // 1. setMode during Trick 13 pause preserves score, history, and onHandScored
    const onScoredSetMode = vi.fn();
    const ctrlSetMode = new LocalGameController({
      mode: 'quick',
      seed: 12345,
      timings: { botMoveMs: 50, trickPauseMs: 500 },
      onHandScored: onScoredSetMode,
    });
    playUntilTrick13Pause(ctrlSetMode);
    expect(ctrlSetMode.getSnapshot().isTrickPaused).toBe(true);
    expect(onScoredSetMode).toHaveBeenCalledTimes(0);

    ctrlSetMode.setMode('bidding', 5, 222);
    expect(onScoredSetMode).toHaveBeenCalledTimes(1);
    expect(ctrlSetMode.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrlSetMode.getSnapshot().handHistory).toHaveLength(1);
    expect(ctrlSetMode.getSnapshot().isTrickPaused).toBe(false);
    ctrlSetMode.dispose();

    // 2. dispose during Trick 13 pause flushes score/history/onHandScored without firing listeners
    const onScoredDispose = vi.fn();
    const disposeListener = vi.fn();
    const ctrlDispose = new LocalGameController({
      mode: 'quick',
      seed: 12345,
      timings: { botMoveMs: 50, trickPauseMs: 500 },
      onHandScored: onScoredDispose,
    });
    playUntilTrick13Pause(ctrlDispose);
    ctrlDispose.subscribe(disposeListener);
    disposeListener.mockClear();

    ctrlDispose.dispose();
    expect(onScoredDispose).toHaveBeenCalledTimes(1);
    expect(ctrlDispose.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrlDispose.getSnapshot().handHistory).toHaveLength(1);
    expect(disposeListener).not.toHaveBeenCalled();

    // Advancing timers after dispose must not double-record
    vi.advanceTimersByTime(2000);
    expect(onScoredDispose).toHaveBeenCalledTimes(1);

    // 3. nextHand & replayHand during Trick 13 pause flush score once and never double-count replay
    const onScoredReplay = vi.fn();
    const ctrlReplay = new LocalGameController({
      mode: 'quick',
      seed: 12345,
      timings: { botMoveMs: 50, trickPauseMs: 500 },
      onHandScored: onScoredReplay,
    });
    playUntilTrick13Pause(ctrlReplay);
    ctrlReplay.replayHand();
    expect(onScoredReplay).toHaveBeenCalledTimes(1);
    expect(ctrlReplay.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrlReplay.getSnapshot().handHistory).toHaveLength(1);

    // Finish the replayed hand and call nextHand during its Trick 13 pause -> must NOT double-count!
    playUntilTrick13Pause(ctrlReplay);
    ctrlReplay.nextHand();
    expect(onScoredReplay).toHaveBeenCalledTimes(1);
    expect(ctrlReplay.getSnapshot().sessionScore.handsPlayed).toBe(1);
    expect(ctrlReplay.getSnapshot().handHistory).toHaveLength(1);

    // Finish Deal #2 and call nextHand during its Trick 13 pause -> increments to 2!
    playUntilTrick13Pause(ctrlReplay);
    ctrlReplay.nextHand();
    expect(onScoredReplay).toHaveBeenCalledTimes(2);
    expect(ctrlReplay.getSnapshot().sessionScore.handsPlayed).toBe(2);
    expect(ctrlReplay.getSnapshot().handHistory).toHaveLength(2);
    ctrlReplay.dispose();
  });

  it('restarts or clears active errorToast cleanly across pause() -> resume() cycles', () => {
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 2,
      seed: 77,
      dealer: 'S',
      bot: passOnlyBot,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    // Trigger 4-pass redeal info toast (default 3200ms TTL)
    ctrl.makeBid('P');
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    expect(ctrl.getSnapshot().errorToast?.message).toContain('dealing hand #2');

    // 1. Short pause -> resume before TTL: toast resumes and auto-dismisses at original TTL
    vi.advanceTimersByTime(1000);
    ctrl.pause();
    vi.advanceTimersByTime(500); // 1500ms elapsed total; still paused so toast stays paused
    expect(ctrl.getSnapshot().errorToast).not.toBeNull();

    ctrl.resume();
    expect(ctrl.getSnapshot().errorToast).not.toBeNull();
    vi.advanceTimersByTime(1699); // 3199ms total -> still visible
    expect(ctrl.getSnapshot().errorToast).not.toBeNull();
    vi.advanceTimersByTime(1); // 3200ms total -> dismissed cleanly!
    expect(ctrl.getSnapshot().errorToast).toBeNull();

    // 2. Long pause exceeding TTL -> resume clears expired toast immediately and notifies listeners
    const ctrl2 = new LocalGameController({
      mode: 'bidding',
      level: 2,
      seed: 78,
      dealer: 'S',
      bot: passOnlyBot,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });
    ctrl2.makeBid('P');
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    expect(ctrl2.getSnapshot().errorToast).not.toBeNull();

    const listener = vi.fn();
    ctrl2.subscribe(listener);

    ctrl2.pause();
    vi.advanceTimersByTime(5000); // Well past 3200ms TTL while paused
    expect(ctrl2.getSnapshot().errorToast).not.toBeNull(); // Did not fire while paused

    listener.mockClear();
    ctrl2.resume();
    expect(ctrl2.getSnapshot().errorToast).toBeNull();
    expect(listener).toHaveBeenCalled();

    ctrl.dispose();
    ctrl2.dispose();
  });

  it('starts Level 1 directly in play with live-decrementing remainingSuits and honors optional contract', () => {
    const hands = makeAllSpadesSouthHands();
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 1,
      hands,
      contract: { level: 3, strain: 'S', declarer: 'S' },
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    const initial = ctrl.getSnapshot();
    expect(initial.mode).toBe('bidding');
    expect(initial.level).toBe(1);
    expect(initial.view.phase).toBe('playing');
    expect(initial.view.contract).toEqual({
      level: 3,
      strain: 'S',
      declarer: 'S',
      doubled: 'none',
      vulnerable: false,
    });
    expect(initial.view.factSheets?.W.hcp).toBeNull();
    expect(initial.view.factSheets?.W.suits).toEqual({ S: 0, H: 0, D: 0, C: 13 });
    expect(initial.view.factSheets?.W.remainingSuits).toEqual({ S: 0, H: 0, D: 0, C: 13 });
    expect(initial.view.factSheets?.N.remainingSuits).toEqual({ S: 0, H: 13, D: 0, C: 0 });
    expect(initial.view.factSheets?.E.remainingSuits).toEqual({ S: 0, H: 0, D: 13, C: 0 });
    expect(initial.view.factSheets?.S.remainingSuits).toEqual({ S: 13, H: 0, D: 0, C: 0 });

    // West leads a Club -> West remainingSuits.C drops from 13 to 12 while initial suits stays 13
    vi.advanceTimersByTime(50);
    const afterLead = ctrl.getSnapshot();
    expect(afterLead.view.factSheets?.W.suits?.C).toBe(13);
    expect(afterLead.view.factSheets?.W.remainingSuits?.C).toBe(12);

    // North plays a Heart, East plays a Diamond, South ruffs with a Spade
    ctrl.playCard(afterLead.view.legalCards[0]!);
    expect(ctrl.getSnapshot().view.factSheets?.N.remainingSuits?.H).toBe(12);

    vi.advanceTimersByTime(50);
    expect(ctrl.getSnapshot().view.factSheets?.E.remainingSuits?.D).toBe(12);

    ctrl.playCard(ctrl.getSnapshot().view.legalCards[0]!);
    expect(ctrl.getSnapshot().view.factSheets?.S.remainingSuits?.S).toBe(12);

    // Replay preserves the explicit Level 1 contract and resets remainingSuits to 13
    ctrl.replayHand();
    const replayed = ctrl.getSnapshot();
    expect(replayed.view.phase).toBe('playing');
    expect(replayed.view.contract?.level).toBe(3);
    expect(replayed.view.contract?.strain).toBe('S');
    expect(replayed.view.factSheets?.W.remainingSuits?.C).toBe(13);

    ctrl.dispose();
  });

  it('loadCustomDeal resets timers, toasts, pausedTrick, and snapshots, then emits and schedules bots', () => {
    const ctrl = new LocalGameController({
      mode: 'bidding',
      level: 2,
      seed: 101,
      dealer: 'S',
      bot: passOnlyBot,
      timings: { botMoveMs: 50, trickPauseMs: 200 },
    });

    // Trigger an active toast on the initial deal
    ctrl.makeBid('P');
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(50);
    expect(ctrl.getSnapshot().errorToast).not.toBeNull();
    expect(ctrl.getSnapshot().view.dealNumber).toBe(2);

    const listener = vi.fn();
    ctrl.subscribe(listener);
    listener.mockClear();

    // Load a Level 1 custom teaching deal with a fixed 2NT contract by South
    const customHands = makeAllSpadesSouthHands();
    ctrl.loadCustomDeal({
      mode: 'bidding',
      level: 1,
      hands: customHands,
      dealer: 'W',
      contract: { level: 2, strain: 'NT', declarer: 'S' },
    });

    const loaded = ctrl.getSnapshot();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(loaded.errorToast).toBeNull();
    expect(loaded.isTrickPaused).toBe(false);
    expect(loaded.mode).toBe('bidding');
    expect(loaded.level).toBe(1);
    expect(loaded.view.dealNumber).toBe(1);
    expect(loaded.view.dealer).toBe('W');
    expect(loaded.view.phase).toBe('playing');
    expect(loaded.view.contract).toEqual({
      level: 2,
      strain: 'NT',
      declarer: 'S',
      doubled: 'none',
      vulnerable: false,
    });
    expect(loaded.view.currentTurn).toBe('W');
    expect(loaded.view.factSheets?.W.remainingSuits?.C).toBe(13);

    // West bot opening lead is scheduled automatically
    vi.advanceTimersByTime(50);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(1);
    expect(ctrl.getSnapshot().view.currentTrick[0]?.seat).toBe('W');

    // Trick 0 snapshot was recorded so replayFromTrick(0) works cleanly
    ctrl.replayFromTrick(0);
    expect(ctrl.getSnapshot().view.currentTrick).toHaveLength(0);
    expect(ctrl.getSnapshot().view.completedTricksCount).toBe(0);

    ctrl.dispose();
  });

  it('shows the Memory Flip toast after Trick 1 on Level 8 (and not on Level 7)', () => {
    const hands = makeAllSpadesSouthHands();

    // Level 7 (Vulnerability) keeps Fact Sheets open after Trick 1 -> no Memory Flip toast
    const ctrl7 = new LocalGameController({
      mode: 'bidding',
      level: 7,
      dealer: 'S',
      hands,
      bot: passOnlyBot,
      timings: { botMoveMs: 25, trickPauseMs: 200 },
    });
    ctrl7.makeBid('1S');
    vi.advanceTimersByTime(25);
    vi.advanceTimersByTime(25);
    vi.advanceTimersByTime(25);
    expect(ctrl7.getSnapshot().view.phase).toBe('playing');
    vi.advanceTimersByTime(25); // W leads
    ctrl7.playCard(ctrl7.getSnapshot().view.legalCards[0]!); // N
    vi.advanceTimersByTime(25); // E
    ctrl7.playCard(ctrl7.getSnapshot().view.legalCards[0]!); // S completes Trick 1
    expect(ctrl7.getSnapshot().errorToast).toBeNull();
    expect(ctrl7.getSnapshot().view.factSheetsFlipped).toBe(false);
    ctrl7.dispose();

    // Level 8 (Memory Flip) flips Fact Sheets hidden and fires the info toast after Trick 1
    const ctrl8 = new LocalGameController({
      mode: 'bidding',
      level: 8,
      dealer: 'S',
      hands,
      bot: passOnlyBot,
      timings: { botMoveMs: 25, trickPauseMs: 200 },
    });
    ctrl8.makeBid('1S');
    vi.advanceTimersByTime(25);
    vi.advanceTimersByTime(25);
    vi.advanceTimersByTime(25);
    expect(ctrl8.getSnapshot().view.phase).toBe('playing');
    vi.advanceTimersByTime(25); // W leads
    ctrl8.playCard(ctrl8.getSnapshot().view.legalCards[0]!); // N
    vi.advanceTimersByTime(25); // E
    ctrl8.playCard(ctrl8.getSnapshot().view.legalCards[0]!); // S completes Trick 1
    expect(ctrl8.getSnapshot().view.factSheetsFlipped).toBe(true);
    expect(ctrl8.getSnapshot().errorToast?.tone).toBe('info');
    expect(ctrl8.getSnapshot().errorToast?.message).toContain(
      'Trick 1 complete — Fact Sheets flipped hidden!',
    );
    ctrl8.dispose();
  });
});
