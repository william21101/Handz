import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { BidCall, Card, SanitizedGameView, Strain } from '@handz/shared';
import { GameTable } from '../components/table/GameTable';
import { TutorialCoach } from '../components/tutorial/TutorialCoach';
import {
  TUTORIAL_LESSONS,
  TUTORIAL_SEATS,
  appendTutorialBidToView,
  appendTutorialPlayToView,
  isTutorialBidAccepted,
  isTutorialCardAccepted,
  isTutorialStrainAccepted,
} from '../components/tutorial/tutorialData';
import { useAppStore } from '../store/useAppStore';

export function TutorialPage() {
  const navigate = useNavigate();
  const prefs = useAppStore((s) => s.prefs);
  const updatePrefs = useAppStore((s) => s.updatePrefs);

  const [lessonIdx, setLessonIdx] = useState(0);
  const [stepIdx, setStepIdx] = useState(0);
  const [status, setStatus] = useState<
    'prompt' | 'hint' | 'step_complete' | 'course_complete'
  >('prompt');
  const [previewView, setPreviewView] = useState<SanitizedGameView | null>(null);

  const lesson = TUTORIAL_LESSONS[lessonIdx] ?? TUTORIAL_LESSONS[0]!;
  const step = lesson.steps[stepIdx] ?? lesson.steps[0]!;
  const activeView = previewView ?? step.view;

  const handleSelectLesson = (idx: number) => {
    setLessonIdx(idx);
    setStepIdx(0);
    setStatus('prompt');
    setPreviewView(null);
  };

  const handleCompleteStep = (nextPreview?: SanitizedGameView) => {
    if (nextPreview) setPreviewView(nextPreview);
    const isLastStep = stepIdx >= lesson.steps.length - 1;
    const isLastLesson = lessonIdx >= TUTORIAL_LESSONS.length - 1;
    setStatus(isLastStep && isLastLesson ? 'course_complete' : 'step_complete');
  };

  const handlePlayCard = (card: Card) => {
    if (status === 'step_complete' || status === 'course_complete') return;
    if (isTutorialCardAccepted(step, card)) {
      handleCompleteStep(appendTutorialPlayToView(step.view, card));
    } else {
      setStatus('hint');
    }
  };

  const handleMakeBid = (bid: BidCall) => {
    if (status === 'step_complete' || status === 'course_complete') return;
    if (isTutorialBidAccepted(step, bid)) {
      handleCompleteStep(appendTutorialBidToView(step.view, bid));
    } else {
      setStatus('hint');
    }
  };

  const handleChooseStrain = (strain: Strain) => {
    if (status === 'step_complete' || status === 'course_complete') return;
    if (isTutorialStrainAccepted(step, strain)) {
      handleCompleteStep();
    } else {
      setStatus('hint');
    }
  };

  const handleNext = () => {
    setPreviewView(null);
    setStatus('prompt');
    if (stepIdx < lesson.steps.length - 1) {
      setStepIdx((s) => s + 1);
    } else if (lessonIdx < TUTORIAL_LESSONS.length - 1) {
      setLessonIdx((l) => l + 1);
      setStepIdx(0);
    }
  };

  const handleRestartCourse = () => {
    setLessonIdx(0);
    setStepIdx(0);
    setStatus('prompt');
    setPreviewView(null);
  };

  return (
    <GameTable
      view={activeView}
      seats={TUTORIAL_SEATS}
      prefs={prefs}
      onChangePrefs={updatePrefs}
      onMakeBid={handleMakeBid}
      onChooseStrain={handleChooseStrain}
      onPlayCard={handlePlayCard}
      onExit={() => navigate('/')}
      showHelp={false}
      highlightedCards={
        status === 'prompt' || status === 'hint'
          ? (step.expected.highlightedCards ?? [])
          : []
      }
      customBannerText={
        status === 'course_complete'
          ? 'Tutorial complete — ready to play!'
          : status === 'step_complete'
            ? 'Step complete — continue when ready'
            : undefined
      }
      headerExtra={
        <span className="rounded-full border border-[var(--hz-border)] bg-[var(--hz-surface-subtle)] px-2.5 py-0.5 text-xs font-semibold text-[var(--hz-text-secondary)]">
          Tutorial · {lesson.shortTitle}
        </span>
      }
      overlay={
        <TutorialCoach
          lessonIndex={lessonIdx}
          stepIndex={stepIdx}
          status={status}
          onSelectLesson={handleSelectLesson}
          onNext={handleNext}
          onRestartCourse={handleRestartCourse}
          onFinishToSolo={() => navigate('/play?mode=bidding&level=1')}
        />
      }
    />
  );
}
