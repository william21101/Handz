import type {
  BidValue,
  Card,
  QuickPhraseId,
  Strain,
} from '@handz/shared';
import type { ToastTone } from '../components/common/Toast';

export type ConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export interface ControllerToast {
  id: string;
  message: string;
  tone?: ToastTone;
}

export interface GameController {
  makeBid: (bid: BidValue) => void;
  chooseStrain: (strain: Strain) => void;
  playCard: (card: Card) => void;
  nextHand: () => void;
  replayHand: () => void;
  skipTrickPause?: () => void;
  claimTricks?: () => void;
  undoTrick?: () => void;
  replayFromTrick?: (trickIndex: number) => void;
  requestHint?: () => void;
  returnToLobby?: () => void;
  sendChat?: (text: string) => void;
  sendQuickPhrase?: (phraseId: QuickPhraseId) => void;
  dispose: () => void;
}
