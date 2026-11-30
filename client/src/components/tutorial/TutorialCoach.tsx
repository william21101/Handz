import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  CheckCircle2,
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
 * Clean floating tutorial coach card positioned to keep the table unobstructed.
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
  const lesson = lessons[lessonIndex] ?? lessons[0];
  if (!lesson) return null;
  const step: TutorialStep | undefined =
    lesson.steps[stepIndex] ?? lesson.steps[0];
  if (!step) return null;

  const isLastStepInLesson = stepIndex >= lesson.steps.length - 1;
  const isLastLesson = lessonIndex >= lessons.length - 1;

  return (
    <div
      data-testid="tutorial-coach"
      className="pointer-events-none fixed inset-x-0 bottom-3 z-30 flex justify-center px-3 sm:bottom-5 sm:right-5 sm:left-auto sm:justify-end sm:px-0"
    >
      <motion.aside
        layout
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.16 }}
        aria-label={`Tutorial Lesson ${lesson.number}: ${lesson.title}`}
        className="pointer-events-auto w-full max-w-sm rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface-elevated)] p-4 shadow-[var(--hz-sheet-shadow)] sm:w-[340px]"
      >
        {/* Lesson indicator + selector dots */}
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[var(--hz-text-muted)]">
            Lesson {lesson.number} of {lessons.length} · Step {stepIndex + 1}/
            {lesson.steps.length}
          </span>
          <div className="flex items-center gap-1" role="tablist" aria-label="Lessons">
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
        </div>

        <h3 className="font-editorial text-lg font-bold text-[var(--hz-text)]">
          {status === 'course_complete' ? 'Ready to play' : step.headline}
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-[var(--hz-text-secondary)]">
          {status === 'course_complete'
            ? 'You covered following suit, trumping, controlling Dummy, Fact Sheets & HCP, strain bidding, Doubles, and Level 8 Reveal — you’re ready for all 9 Handz levels.'
            : step.instruction}
        </p>

        <AnimatePresence mode="wait">
          {status === 'hint' && (
            <motion.div
              key="hint"
              initial={{ opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="mt-2.5 flex items-start gap-2 rounded-xl bg-[var(--hz-accent-soft)] px-3 py-2 text-xs text-[var(--hz-text)]"
            >
              <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--hz-accent)]" />
              <span>{feedbackText || step.hintOnWrongAction}</span>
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
      </motion.aside>
    </div>
  );
}
