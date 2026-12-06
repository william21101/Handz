import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lightbulb,
  Play,
  RotateCcw,
} from 'lucide-react';
import {
  TUTORIAL_LESSONS,
  type TutorialLesson,
  type TutorialStep,
} from './tutorialData';

export interface TutorialCoachProps {
  lessons?: readonly TutorialLesson[];
  lessonIndex: number;
  stepIndex: number;
  status: 'prompt' | 'hint' | 'step_complete' | 'course_complete';
  feedbackText?: string | null;
  onSelectLesson: (lessonIndex: number) => void;
  onNext: () => void;
  onRestartCourse: () => void;
  onFinishToSolo: () => void;
}

/**
 * Clean floating tutorial coach card positioned to keep the table unobstructed:
 * - On mobile (< sm), adapts to the active lesson zone: anchors at bottom during
 *   Dummy's turn so playable Dummy cards stay uncovered, sits below open Dummy
 *   cards during declarer play, and anchors below the top HUD during bidding.
 * - On tablet/desktop (>= sm), anchors top-right below TopBarHud so the bottom
 *   HandFan and center DummyPanel stay completely unobstructed.
 * - Always offers a Collapse/Expand toggle on both mobile and desktop.
 */
export function TutorialCoach({
  lessons = TUTORIAL_LESSONS,
  lessonIndex,
  stepIndex,
  status,
  feedbackText,
  onSelectLesson,
  onNext,
  onRestartCourse,
  onFinishToSolo,
}: TutorialCoachProps) {
  const [collapsed, setCollapsed] = useState(false);

  // Auto-expand on lesson/step/status transitions so learners never miss hints or Continue prompts
  useEffect(() => {
    setCollapsed(false);
  }, [lessonIndex, stepIndex, status]);

  const lesson = lessons[lessonIndex] ?? lessons[0];
  if (!lesson) return null;
  const step: TutorialStep | undefined =
    lesson.steps[stepIndex] ?? lesson.steps[0];
  if (!step) return null;

  const isLastStepInLesson = stepIndex >= lesson.steps.length - 1;
  const isLastLesson = lessonIndex >= lessons.length - 1;
  const headline = status === 'course_complete' ? 'Ready to play' : step.headline;

  const isDummyTurn =
    step.view.phase === 'playing' &&
    step.view.dummySeat !== null &&
    step.view.currentTurn === step.view.dummySeat;
  const hasVisibleDummy =
    step.view.dummyRevealed &&
    step.view.dummyHand !== null &&
    step.view.dummyHand.length > 0;

  const mobileAnchor: 'bottom' | 'below-dummy' | 'top' = isDummyTurn
    ? 'bottom'
    : hasVisibleDummy
      ? 'below-dummy'
      : 'top';

  const mobilePositionClass =
    mobileAnchor === 'bottom'
      ? 'top-auto bottom-3'
      : mobileAnchor === 'below-dummy'
        ? 'top-[13.25rem] bottom-auto'
        : 'top-[6.25rem] bottom-auto';

  return (
    <div
      data-testid="tutorial-coach"
      data-mobile-anchor={mobileAnchor}
      className={`pointer-events-none fixed inset-x-0 z-20 flex justify-center px-3 ${mobilePositionClass} sm:top-[4.25rem] sm:bottom-auto sm:right-4 sm:left-auto sm:justify-end sm:px-0`}
    >
      <motion.aside
        layout
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16 }}
        aria-label={`Tutorial Lesson ${lesson.number}: ${lesson.title}`}
        data-collapsed={collapsed ? 'true' : 'false'}
        className={`pointer-events-auto w-full max-w-sm rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] shadow-[var(--hz-sheet-shadow)] sm:w-[280px] xl:w-[320px] ${
          collapsed ? 'px-3 py-2' : 'p-3 sm:p-3.5'
        }`}
      >
        {/* Lesson indicator + selector dots + Collapse/Expand toggle */}
        <div
          className={`flex items-center justify-between gap-2 ${
            collapsed ? '' : 'mb-1.5 sm:mb-2'
          }`}
        >
          <div className="min-w-0 flex-1">
            <span className="block truncate text-[11px] font-semibold text-[var(--hz-text-muted)]">
              Lesson {lesson.number} of {lessons.length} · Step {stepIndex + 1}/
              {lesson.steps.length}
            </span>
            {collapsed && (
              <p className="truncate font-editorial text-sm font-bold text-[var(--hz-text)]">
                {headline}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!collapsed && (
              <div
                className="flex items-center gap-1"
                role="tablist"
                aria-label="Lessons"
              >
                {lessons.map((item, idx) => {
                  const active = idx === lessonIndex;
                  const done = idx < lessonIndex || status === 'course_complete';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onSelectLesson(idx)}
                      title={`${item.number}. ${item.title}`}
                      className={`h-1.5 rounded-full transition-all hz-focus-ring ${
                        active
                          ? 'w-5 bg-[var(--hz-accent)]'
                          : done
                            ? 'w-2 bg-[var(--hz-highlight)]'
                            : 'w-2 bg-[var(--hz-border)] hover:bg-[var(--hz-text-muted)]'
                      }`}
                    />
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => setCollapsed((prev) => !prev)}
              aria-expanded={!collapsed}
              aria-label={
                collapsed ? 'Expand tutorial coach' : 'Collapse tutorial coach'
              }
              data-testid="tutorial-coach-toggle"
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--hz-border)] px-2 py-0.5 text-[11px] font-semibold text-[var(--hz-text-secondary)] transition-colors hover:border-[var(--hz-border-strong)] hover:text-[var(--hz-text)] hz-focus-ring"
            >
              {collapsed ? (
                <>
                  Expand
                  <ChevronDown className="h-3 w-3" />
                </>
              ) : (
                <>
                  Collapse
                  <ChevronUp className="h-3 w-3" />
                </>
              )}
            </button>
          </div>
        </div>

        {!collapsed && (
          <>
            <h3 className="font-editorial text-base font-bold text-[var(--hz-text)] sm:text-lg">
              {headline}
            </h3>
            <div
              data-help-kind="rule"
              className="mt-1.5 rounded-lg border-[1.5px] border-[var(--hz-rule-border)] bg-[var(--hz-rule-bg)] px-2.5 py-2 text-[var(--hz-rule-text)]"
            >
              <span className="mb-1 inline-flex items-center gap-1 rounded-full bg-[var(--hz-rule-badge-bg)] px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-[var(--hz-rule-badge-text)]">
                <BookOpen className="h-2.5 w-2.5" aria-hidden="true" />
                RULE
              </span>
              <p className="text-[11px] leading-snug sm:text-xs sm:leading-relaxed">
                {status === 'course_complete'
                  ? 'You covered following suit, trumping, controlling Dummy, Fact Sheets & HCP, strain bidding, Doubles, and Level 9 Reveal — you’re ready for all 10 Handz levels.'
                  : step.instruction}
              </p>
            </div>

            <AnimatePresence mode="wait">
              {status === 'hint' && (
                <motion.div
                  key="hint"
                  data-help-kind="advice"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="mt-2.5 rounded-lg border-[1.5px] border-[var(--hz-advice-border)] bg-[var(--hz-advice-bg)] px-2.5 py-2 text-xs text-[var(--hz-advice-text)]"
                >
                  <span className="mb-1 inline-flex items-center gap-1 rounded-full border border-[var(--hz-advice-border)] bg-[var(--hz-advice-badge-bg)] px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-[var(--hz-advice-badge-text)]">
                    <Lightbulb className="h-2.5 w-2.5" aria-hidden="true" />
                    ADVICE
                  </span>
                  <p className="leading-snug sm:leading-relaxed">
                    {feedbackText || step.hintOnWrongAction}
                  </p>
                </motion.div>
              )}

              {(status === 'step_complete' || status === 'course_complete') && (
                <motion.div
                  key="success"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="mt-2.5 flex items-start gap-2 rounded-xl bg-[var(--hz-success-soft)] px-3 py-2 text-xs text-[var(--hz-text)]"
                >
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hz-success)]" />
                  <span>{feedbackText || step.successMessage}</span>
                </motion.div>
              )}
            </AnimatePresence>

            {(status === 'step_complete' || status === 'course_complete') && (
              <div className="mt-3 flex items-center gap-2">
                {status === 'course_complete' ? (
                  <>
                    <button
                      type="button"
                      onClick={onRestartCourse}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--hz-border-strong)] px-3.5 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Replay
                    </button>
                    <button
                      type="button"
                      onClick={onFinishToSolo}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--hz-accent)] px-4 py-2 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Play Solo
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={onNext}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-[var(--hz-accent)] px-4 py-2 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
                  >
                    {isLastStepInLesson && isLastLesson
                      ? 'Finish'
                      : isLastStepInLesson
                        ? `Next: ${lessons[lessonIndex + 1]?.shortTitle ?? 'Lesson'}`
                        : 'Continue'}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </motion.aside>
    </div>
  );
}
