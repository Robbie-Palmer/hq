"use client";

import { Button } from "@hq/ui/button";
import {
  ArrowLeft,
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  ListChecks,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Timer,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import type { CookingOutcome } from "recipe-domain/cook-log";
import { normalizeSlug } from "ts-base/strings";
import { AddTimerPopover } from "@/components/recipes/add-timer-popover";
import { CookingOutcomeDialog } from "@/components/recipes/cooking-outcome-dialog";
import { useCookModeNavigation } from "@/hooks/use-cook-mode-navigation";
import {
  useCookingTimer,
  useCookingTimerCommands,
} from "@/hooks/use-cooking-timers";
import { type CookingTimer, formatCountdown } from "@/lib/cooking/timerStore";
import { isWakeLockSupported } from "@/lib/cooking/wakeLock";
import {
  formatIngredient,
  formatInstructionIngredientToken,
  type IngredientAnnotation,
  resolveIngredientAnnotation,
} from "@/lib/domain/recipe/ingredientDisplay";
import type { InstructionDisplayToken } from "@/lib/domain/recipe/instructionTokens";
import type { IngredientGroupView } from "@/lib/domain/recipe/recipeViews";
import type { MeasurementPreference } from "@/lib/domain/recipe/unit";

/** An instruction token enriched with the id of its global timer (timer tokens only). */
export type CookToken = InstructionDisplayToken & { timerId?: string };

/**
 * One method step for cook mode. `tokens` is null when the recipe has no
 * Cooklang SDK instructions and we fall back to the plain-text step.
 */
export type CookStep = {
  key: string;
  tokens: CookToken[] | null;
  text: string;
};

function progressSegmentColor(index: number, currentStep: number): string {
  if (index < currentStep) return "var(--terracotta)";
  if (index === currentStep) return "var(--butter)";
  return "var(--ink-4)";
}

function timerCircleBackground(state: CookingTimer["state"] | "idle"): string {
  if (state === "running") return "var(--butter)";
  if (state === "completed") return "var(--terracotta)";
  return "var(--card)";
}

function timerStatusLabel(state: CookingTimer["state"] | "idle"): string {
  switch (state) {
    case "idle":
      return "tap start when you're ready";
    case "running":
      return "running";
    case "paused":
      return "paused";
    case "completed":
      return "time's up!";
  }
}

function LeftoverPrompt({
  recipeTitle,
  servings,
  onComplete,
}: Readonly<{
  recipeTitle: string;
  servings: number;
  onComplete: (outcome: CookingOutcome) => void;
}>) {
  const [showOutcome, setShowOutcome] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        aria-label="Track leftovers"
        onClick={() => setShowOutcome(true)}
        className="mt-8 h-auto w-full max-w-md justify-start gap-3 whitespace-normal bg-[var(--paper-warm)] py-3 text-left"
      >
        <Box className="size-5 text-[var(--terracotta)]" />
        <span className="flex-1">
          <span className="rt-display block text-xl">Track leftovers</span>
          <span className="rt-body block text-sm text-[var(--ink-3)]">
            Save portions to your kitchen and finish cooking
          </span>
        </span>
        <ChevronRight className="size-5" />
      </Button>
      {showOutcome && (
        <CookingOutcomeDialog
          recipeTitle={recipeTitle}
          servings={servings}
          onBack={() => setShowOutcome(false)}
          onSave={onComplete}
        />
      )}
    </>
  );
}

function MobileIngredientSheet({
  open,
  onClose,
  children,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}>) {
  if (!open) return null;
  return (
    <div className="absolute inset-0 z-10 md:hidden">
      <button
        type="button"
        aria-label="Close ingredients"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-black/35"
      />
      <div className="absolute inset-x-0 bottom-0 max-h-[70%] overflow-y-auto rounded-t-2xl bg-[var(--paper)] px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-[0_-8px_30px_rgba(31,26,20,0.25)]">
        <div className="mb-3 flex items-center justify-between">
          <span className="rt-mono text-[var(--terracotta)]">
            Ingredients · reference
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label="Close ingredients"
          >
            <X className="size-4" />
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function CookMode({
  recipeSlug,
  recipeTitle,
  servings,
  steps,
  ingredientGroups,
  annotations,
  scale,
  system,
  step,
  onStepChange,
  onExit,
  onComplete,
}: Readonly<{
  recipeSlug: string;
  recipeTitle: string;
  servings: number;
  steps: CookStep[];
  ingredientGroups: IngredientGroupView[];
  annotations: Map<string, IngredientAnnotation>;
  scale: number;
  system: MeasurementPreference;
  step: number;
  onStepChange: (step: number) => void;
  onExit: () => void;
  onComplete: (outcome: CookingOutcome | null) => void;
}>) {
  const {
    clampedStep,
    containerRef,
    current,
    goTo,
    onTouchEnd,
    onTouchStart,
    setShowIngredients,
    showIngredients,
  } = useCookModeNavigation({
    onExit,
    onStepChange,
    recipeSlug,
    recipeTitle,
    step,
    steps,
  });

  // Canonical names of ingredients mentioned in the current step, for
  // highlighting in the reference panel.
  const currentStepIngredients = useMemo(() => {
    const names = new Set<string>();
    if (current?.tokens) {
      for (const token of current.tokens) {
        if (token.type === "ingredient") {
          names.add(normalizeSlug(token.canonicalName));
        }
      }
    }
    return names;
  }, [current]);

  const completionReportedRef = useRef(false);
  const complete = (outcome: CookingOutcome | null) => {
    if (completionReportedRef.current) return;
    completionReportedRef.current = true;
    onComplete(outcome);
  };

  if (!current) return null;

  const currentTimers = (current.tokens ?? []).filter(
    (token): token is CookToken & { type: "timer"; timerId: string } =>
      token.type === "timer" &&
      token.timerId !== undefined &&
      token.durationSeconds !== null,
  );

  // Timer tokens with no resolved duration render as "set a timer" prompts.
  const currentPrompts = (current.tokens ?? []).filter(
    (token): token is CookToken & { type: "timer" } =>
      token.type === "timer" && token.durationSeconds === null,
  );

  // Offer the generic add-timer only when the step has no timer of its own, so
  // it never doubles up with a timer control or a prompt.
  const showAddTimer =
    currentTimers.length === 0 && currentPrompts.length === 0;

  const isLastStep = clampedStep === steps.length - 1;
  const nextStep = isLastStep ? null : steps[clampedStep + 1];

  const ingredientPanel = (
    <IngredientReference
      ingredientGroups={ingredientGroups}
      annotations={annotations}
      scale={scale}
      system={system}
      highlighted={currentStepIngredients}
    />
  );

  return (
    // Native <dialog> for semantics, kept non-modal (`open`, not showModal())
    // so the top layer doesn't paint over the floating timer dock; we manage
    // focus trapping and Escape ourselves. The size/margin/border/padding
    // classes neutralise the UA dialog stylesheet.
    <dialog
      ref={containerRef}
      open
      aria-modal="true"
      aria-label={`Cook mode: ${recipeTitle}`}
      // Programmatically focused on open so arrow-key navigation works immediately.
      tabIndex={-1}
      className="recipe-theme fixed inset-0 z-[60] m-0 flex h-full max-h-none w-full max-w-none flex-col border-0 bg-[var(--paper-warm)] p-0 text-[var(--ink)] outline-none"
    >
      {/* slim cooking-mode chrome */}
      <header className="flex items-center gap-2 border-b border-[var(--line-strong)] bg-[var(--butter-soft)] px-3 py-2 sm:gap-4 sm:px-6">
        <Button
          variant="ghost"
          size="sm"
          onClick={onExit}
          className="shrink-0"
          aria-label="Exit cook mode"
        >
          <ArrowLeft className="size-4" />
          <span className="hidden sm:inline">Exit</span>
        </Button>
        <span className="rt-display min-w-0 flex-1 truncate text-xl text-[var(--terracotta-deep)] sm:text-2xl">
          {recipeTitle}
        </span>
        {isWakeLockSupported() && (
          <span
            className="rt-mono hidden items-center gap-1 text-[var(--ink-3)] sm:flex"
            title="The screen stays awake while cooking"
          >
            <Eye className="size-3.5" />
            awake
          </span>
        )}
        <span className="rt-mono shrink-0 text-[var(--ink-2)]">
          serves {servings}
        </span>
      </header>

      <div className="flex min-h-0 flex-1 md:grid md:grid-cols-[minmax(260px,1fr)_2.2fr]">
        {/* ingredients reference — side panel on desktop */}
        <aside className="hidden overflow-y-auto border-r border-[var(--line-strong)] bg-[var(--paper)] px-6 py-5 md:block">
          <div className="rt-mono mb-3 text-[var(--terracotta)]">
            Ingredients · reference
          </div>
          {ingredientPanel}
          {currentStepIngredients.size > 0 && (
            <div className="rt-mono mt-4 text-[var(--ink-3)]">
              highlighted = used in this step
            </div>
          )}
        </aside>

        {/* the step */}
        <main
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          <div className="flex-1 overflow-y-auto px-5 py-6 sm:px-10 sm:py-8">
            <div className="rt-mono text-[var(--terracotta)]">
              Step {String(clampedStep + 1).padStart(2, "0")} of {steps.length}
            </div>
            <p
              aria-live="polite"
              className="rt-display mt-3 max-w-3xl text-3xl leading-[1.08] text-[var(--ink)] sm:text-4xl lg:text-5xl"
            >
              {current.tokens
                ? current.tokens.map((token, index) => (
                    <StepToken
                      key={`${index}:${token.type}:${token.value}`}
                      token={token}
                      scale={scale}
                      system={system}
                    />
                  ))
                : current.text}
            </p>

            {currentTimers.map((token) => (
              <CookModeTimer
                key={token.timerId}
                timerId={token.timerId}
                label={token.value}
                durationSeconds={token.durationSeconds ?? 0}
                recipeSlug={recipeSlug}
                recipeTitle={recipeTitle}
                stepIndex={clampedStep}
                stepText={current.text}
              />
            ))}

            {(currentPrompts.length > 0 || showAddTimer) && (
              <div className="mt-7 flex flex-wrap items-center gap-2">
                {currentPrompts.map((token, index) => {
                  const promptLabel = token.value.trim();
                  return (
                    <AddTimerPopover
                      key={`prompt-${index}:${token.value}`}
                      defaultLabel={promptLabel}
                      recipeSlug={recipeSlug}
                      recipeTitle={recipeTitle}
                      stepIndex={clampedStep}
                      stepText={current.text}
                      trigger={
                        <Button
                          size="sm"
                          className="bg-[var(--terracotta)] text-white hover:bg-[var(--terracotta-deep)]"
                        >
                          <Timer className="size-4" />
                          {promptLabel
                            ? `Set ${promptLabel} timer`
                            : "Set timer"}
                        </Button>
                      }
                    />
                  );
                })}
                {showAddTimer && (
                  <AddTimerPopover
                    recipeSlug={recipeSlug}
                    recipeTitle={recipeTitle}
                    stepIndex={clampedStep}
                    stepText={current.text}
                    trigger={
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-[var(--ink-2)]"
                      >
                        <Plus className="size-4" />
                        Add timer
                      </Button>
                    }
                  />
                )}
              </div>
            )}
            {isLastStep && (
              <LeftoverPrompt
                recipeTitle={recipeTitle}
                servings={servings}
                onComplete={complete}
              />
            )}
          </div>

          {/* persistent muted preview of the next step; tap to advance */}
          {nextStep && (
            // No aria-label: the rendered "Up next" label and scaled token
            // content are the accessible name, so screen readers announce the
            // same amounts shown on screen at the current scale.
            <button
              type="button"
              onClick={() => goTo(clampedStep + 1)}
              className="flex w-full items-baseline gap-3 border-t border-dashed border-[var(--line-strong)] px-5 py-3 text-left transition-colors hover:bg-[var(--butter-soft)] focus-visible:bg-[var(--butter-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--terracotta)] active:bg-[var(--butter-soft)] sm:px-10"
            >
              <span className="rt-mono shrink-0 text-[var(--terracotta)]">
                Up next
              </span>
              <span className="rt-display line-clamp-2 min-w-0 flex-1 text-lg text-[var(--ink-3)] sm:text-xl">
                {nextStep.tokens
                  ? nextStep.tokens.map((token, index) => (
                      <StepToken
                        key={`${index}:${token.type}:${token.value}`}
                        token={token}
                        scale={scale}
                        system={system}
                      />
                    ))
                  : nextStep.text}
              </span>
            </button>
          )}

          {/* nav */}
          <div className="border-t border-dashed border-[var(--line-strong)] px-4 pt-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-8">
            <div className="mb-1 flex items-center gap-1">
              {steps.map((s, index) => (
                // The visual bar is thin, so pad the button vertically to give
                // it a tappable hit area on touch screens.
                <button
                  key={s.key}
                  type="button"
                  onClick={() => goTo(index)}
                  aria-label={`Go to step ${index + 1}`}
                  aria-current={index === clampedStep ? "step" : undefined}
                  className="flex flex-1 items-center py-3"
                >
                  <span
                    className="w-full rounded-full transition-all"
                    style={{
                      height: index === clampedStep ? 8 : 4,
                      background: progressSegmentColor(index, clampedStep),
                    }}
                  />
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 sm:gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowIngredients(true)}
                className="h-12 md:hidden"
                aria-label="Show ingredients"
              >
                <ListChecks className="size-5" />
              </Button>
              <Button
                variant="outline"
                disabled={clampedStep === 0}
                onClick={() => goTo(clampedStep - 1)}
                className="h-12 flex-1 text-base md:max-w-44"
              >
                <ChevronLeft className="size-5" />
                Prev
              </Button>
              <Button
                onClick={() =>
                  isLastStep ? complete(null) : goTo(clampedStep + 1)
                }
                className="h-12 flex-1 bg-[var(--terracotta)] text-base text-white hover:bg-[var(--terracotta-deep)] md:max-w-44"
              >
                {isLastStep ? (
                  <>
                    Finish <Check className="size-5" />
                  </>
                ) : (
                  <>
                    Next <ChevronRight className="size-5" />
                  </>
                )}
              </Button>
            </div>
          </div>
        </main>
      </div>

      <MobileIngredientSheet
        open={showIngredients}
        onClose={() => setShowIngredients(false)}
      >
        {ingredientPanel}
      </MobileIngredientSheet>
    </dialog>
  );
}

function StepToken({
  token,
  scale,
  system,
}: Readonly<{
  token: CookToken;
  scale: number;
  system: MeasurementPreference;
}>) {
  if (token.type === "ingredient") {
    return (
      <strong className="font-bold text-[var(--terracotta-deep)]">
        {formatInstructionIngredientToken(token, scale, system)}
      </strong>
    );
  }
  if (token.type === "timer") {
    return (
      <em className="not-italic text-[var(--terracotta-deep)] underline decoration-dotted underline-offset-4">
        {token.value}
      </em>
    );
  }
  return <>{token.value}</>;
}

function IngredientReference({
  ingredientGroups,
  annotations,
  scale,
  system,
  highlighted,
}: Readonly<{
  ingredientGroups: IngredientGroupView[];
  annotations: Map<string, IngredientAnnotation>;
  scale: number;
  system: MeasurementPreference;
  highlighted: Set<string>;
}>) {
  return (
    <div className="space-y-4">
      {ingredientGroups.map((group, groupIndex) => (
        <div key={group.name ?? groupIndex}>
          {group.name && (
            <div className="rt-display mb-1 text-lg text-[var(--terracotta)]">
              {group.name}
            </div>
          )}
          <ul className="space-y-0.5">
            {group.items.map((item, itemIndex) => {
              const isUsed =
                highlighted.has(item.ingredient) ||
                highlighted.has(normalizeSlug(item.name));
              return (
                <li
                  key={`${item.ingredient}:${itemIndex}`}
                  className={[
                    "flex items-center gap-2 rounded-md px-2 py-1 text-[0.9375rem]",
                    isUsed
                      ? "bg-[var(--butter-soft)] font-semibold text-[var(--ink)]"
                      : "text-[var(--ink-2)]",
                  ].join(" ")}
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full"
                    style={{
                      background: isUsed ? "var(--terracotta)" : "var(--ink-4)",
                    }}
                  />
                  {formatIngredient(
                    item,
                    scale,
                    system,
                    resolveIngredientAnnotation(item, annotations),
                  )}
                  {isUsed && (
                    <span className="sr-only">(used in this step)</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Large timer control for the current step, bound to the Recipe store. */
function TimerResetButton({
  timerId,
  label,
}: Readonly<{ timerId: string; label: string }>) {
  const { dismiss } = useCookingTimerCommands();
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => dismiss(timerId)}
      aria-label={`Reset ${label} timer`}
    >
      <RotateCcw className="size-4" />
      Reset
    </Button>
  );
}

function CookModeTimerActions({
  state,
  timerId,
  label,
  onStart,
}: Readonly<{
  state: CookingTimer["state"] | "idle";
  timerId: string;
  label: string;
  onStart: () => void;
}>) {
  const { dismiss, extend, pause, resume } = useCookingTimerCommands();
  if (state === "idle") {
    return (
      <Button
        size="sm"
        onClick={onStart}
        className="bg-[var(--terracotta)] text-white hover:bg-[var(--terracotta-deep)]"
      >
        <Play className="size-4" />
        Start
      </Button>
    );
  }
  if (state === "completed") {
    return (
      <Button
        size="sm"
        onClick={() => dismiss(timerId)}
        className="bg-[var(--terracotta)] text-white hover:bg-[var(--terracotta-deep)]"
      >
        Dismiss
      </Button>
    );
  }
  const isRunning = state === "running";
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => (isRunning ? pause(timerId) : resume(timerId))}
      >
        {isRunning ? <Pause className="size-4" /> : <Play className="size-4" />}
        {isRunning ? "Pause" : "Resume"}
      </Button>
      <Button size="sm" variant="outline" onClick={() => extend(timerId)}>
        +1 min
      </Button>
      <TimerResetButton timerId={timerId} label={label} />
    </>
  );
}

function CookModeTimer({
  timerId,
  label,
  durationSeconds,
  recipeSlug,
  recipeTitle,
  stepIndex,
  stepText,
}: Readonly<{
  timerId: string;
  label: string;
  durationSeconds: number;
  recipeSlug: string;
  recipeTitle: string;
  stepIndex: number;
  stepText: string;
}>) {
  const timer = useCookingTimer(timerId);
  const cookingTimers = useCookingTimerCommands();
  const state: CookingTimer["state"] | "idle" = timer?.state ?? "idle";
  const remaining = timer?.remainingSeconds ?? durationSeconds;

  const circleBackground = timerCircleBackground(state);
  const circleClassName = [
    "flex size-32 shrink-0 items-center justify-center rounded-full border-[3px] border-[var(--ink)]",
    state === "completed" ? "rt-timer-attention" : "",
  ].join(" ");

  const start = useCallback(
    () =>
      cookingTimers.start({
        id: timerId,
        recipeSlug,
        recipeTitle,
        label,
        stepIndex,
        stepText,
        durationSeconds,
      }),
    [
      cookingTimers,
      timerId,
      recipeSlug,
      recipeTitle,
      label,
      stepIndex,
      stepText,
      durationSeconds,
    ],
  );

  return (
    <div className="mt-7 flex flex-col items-center gap-4 sm:flex-row sm:items-center sm:gap-6">
      {state === "idle" ? (
        <button
          type="button"
          onClick={start}
          aria-label={`Start ${label} timer`}
          className={[
            circleClassName,
            "cursor-pointer transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--terracotta)] focus-visible:ring-offset-2",
          ].join(" ")}
          style={{ background: circleBackground }}
        >
          <span className="rt-display text-4xl tabular-nums text-[var(--ink-3)] opacity-60">
            {formatCountdown(remaining)}
          </span>
        </button>
      ) : (
        <div
          className={circleClassName}
          style={{ background: circleBackground }}
        >
          <span
            className={[
              "rt-display text-4xl tabular-nums",
              state === "completed" ? "text-white" : "text-[var(--ink)]",
            ].join(" ")}
          >
            {state === "completed" ? "done!" : formatCountdown(remaining)}
          </span>
        </div>
      )}
      <div className="flex flex-col items-center gap-2 sm:items-start">
        <div className="rt-body text-[var(--ink-2)]">{label}</div>
        <div className="rt-mono text-[var(--ink-3)]">
          {timerStatusLabel(state)}
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <CookModeTimerActions
            state={state}
            timerId={timerId}
            label={label}
            onStart={start}
          />
        </div>
      </div>
    </div>
  );
}
