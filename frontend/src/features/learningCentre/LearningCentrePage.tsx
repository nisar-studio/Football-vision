import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  GraduationCap,
  HelpCircle,
  Loader2,
  MapPin,
  RotateCcw,
  Scale,
  XCircle,
} from "lucide-react";
import { Link } from "react-router-dom";
import {
  getLearningModules,
  getLearningQuizzes,
  getRulesCatalog,
} from "../../services/apiClient";
import type {
  LearningModule,
  LearningQuizQuestion,
} from "../../types/learning";
import type { IFABLaw, ScenarioDescriptor } from "../../types/matchContract";

type LearningTab = "laws" | "quiz";

const LAW_SCENARIO_LINKS: Record<
  string,
  Array<{ scenarioId: string; label: string }>
> = {
  LAW_11: [{ scenarioId: "marginal_offside_trap", label: "Offside Trap (3D)" }],
  LAW_12: [
    { scenarioId: "penalty_box_slide_tackle", label: "Penalty Slide Tackle" },
    { scenarioId: "dogso_red_card", label: "DOGSO Red Card" },
    { scenarioId: "penalty_area_handball", label: "Penalty Handball" },
  ],
  LAW_13: [{ scenarioId: "dogso_red_card", label: "Free Kick / DOGSO" }],
  LAW_14: [
    { scenarioId: "penalty_box_slide_tackle", label: "Penalty Slide Tackle" },
    { scenarioId: "penalty_area_handball", label: "Penalty Handball" },
  ],
};

export function LearningCentrePage() {
  const [activeTab, setActiveTab] = useState<LearningTab>("laws");
  const [laws, setLaws] = useState<IFABLaw[]>([]);
  const [scenarios, setScenarios] = useState<ScenarioDescriptor[]>([]);
  const [modules, setModules] = useState<LearningModule[]>([]);
  const [quizzes, setQuizzes] = useState<LearningQuizQuestion[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Quiz state: keyed by question.id -> selected option index
  const [currentIdx, setCurrentIdx] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState<
    Record<string, number>
  >({});

  const loadCatalogs = useCallback(async (signal?: AbortSignal) => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const [rulesRes, modulesRes, quizzesRes] = await Promise.all([
        getRulesCatalog(signal),
        getLearningModules(signal),
        getLearningQuizzes(signal),
      ]);
      if (signal?.aborted) return;
      setLaws(rulesRes.laws);
      setScenarios(rulesRes.scenarios);
      setModules(modulesRes.modules);
      setQuizzes(quizzesRes.quizzes);
      setIsLoading(false);
    } catch (error) {
      if (signal?.aborted) return;
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Unable to load IFAB learning catalog and quizzes."
      );
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadCatalogs(controller.signal);
    return () => controller.abort();
  }, [loadCatalogs]);

  const moduleByLawId = useMemo(() => {
    const map = new Map<string, LearningModule>();
    for (const mod of modules) {
      for (const lid of mod.law_ids) {
        if (!map.has(lid)) {
          map.set(lid, mod);
        }
      }
    }
    return map;
  }, [modules]);

  const scenarioById = useMemo(() => {
    const map = new Map<string, ScenarioDescriptor>();
    for (const s of scenarios) {
      map.set(s.id, s);
    }
    return map;
  }, [scenarios]);

  const answeredCount = Object.keys(selectedAnswers).length;
  const correctCount = useMemo(() => {
    let score = 0;
    for (const q of quizzes) {
      if (selectedAnswers[q.id] === q.correct_index) {
        score += 1;
      }
    }
    return score;
  }, [quizzes, selectedAnswers]);

  const currentQuestion: LearningQuizQuestion | undefined = quizzes[currentIdx];
  const currentSelected = currentQuestion
    ? selectedAnswers[currentQuestion.id]
    : undefined;
  const hasAnsweredCurrent = currentSelected !== undefined;
  const isCurrentCorrect =
    hasAnsweredCurrent &&
    currentQuestion !== undefined &&
    currentSelected === currentQuestion.correct_index;

  const handleSelectOption = (questionId: string, optionIndex: number) => {
    setSelectedAnswers((prev) => {
      if (prev[questionId] !== undefined) return prev;
      return { ...prev, [questionId]: optionIndex };
    });
  };

  const handleResetQuiz = () => {
    setSelectedAnswers({});
    setCurrentIdx(0);
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-1.5">
          <p className="fv-telemetry text-[11px] uppercase text-[#00A3FF]">
            Route: /learn · IFAB Laws &amp; Referee Academy
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Football Learning Centre
          </h1>
          <p className="max-w-2xl text-sm text-zinc-400">
            Study official IFAB officiating rules visually, jump straight into
            interactive 3D Rule Vision replays, and test decision-making across
            match-realistic referee scenarios.
          </p>
        </div>

        {/* Accessible Tab Switcher */}
        <div
          role="tablist"
          aria-label="Learning Centre modes"
          className="inline-flex self-start rounded-xl border border-white/12 bg-[#0E0E10] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "laws"}
            data-testid="learning-tab-laws"
            onClick={() => setActiveTab("laws")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors ${
              activeTab === "laws"
                ? "bg-[#00A3FF]/20 text-white shadow-[inset_0_0_0_1px_rgba(0,163,255,0.45)]"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <BookOpen className="h-3.5 w-3.5 text-[#00A3FF]" />
            <span>Interactive IFAB Laws Guide</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "quiz"}
            data-testid="learning-tab-quiz"
            onClick={() => setActiveTab("quiz")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors ${
              activeTab === "quiz"
                ? "bg-[#22C55E]/20 text-white shadow-[inset_0_0_0_1px_rgba(34,197,94,0.45)]"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <GraduationCap className="h-3.5 w-3.5 text-[#22C55E]" />
            <span>Referee Decision Quiz</span>
            {quizzes.length > 0 ? (
              <span className="fv-telemetry rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[10px] text-zinc-200">
                {quizzes.length}
              </span>
            ) : null}
          </button>
        </div>
      </div>

      {/* Error State */}
      {errorMessage ? (
        <div
          role="alert"
          data-testid="learning-error-banner"
          className="flex items-start justify-between gap-3 rounded-xl border border-red-500/35 bg-red-500/10 p-4 text-xs text-red-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <div>
              <p className="font-semibold text-red-100">
                Failed to Load Learning Curriculum
              </p>
              <p className="mt-0.5 text-red-200/85">{errorMessage}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadCatalogs()}
            className="shrink-0 rounded-md border border-red-400/35 bg-red-500/15 px-2.5 py-1 text-[11px] font-medium hover:bg-red-500/25"
          >
            Retry
          </button>
        </div>
      ) : null}

      {/* Loading State */}
      {isLoading ? (
        <div
          data-testid="learning-loading"
          className="flex items-center justify-center gap-2.5 rounded-2xl border border-white/10 bg-[#0E0E10]/80 py-16 text-xs text-zinc-400"
        >
          <Loader2 className="h-4 w-4 animate-spin text-[#00A3FF]" />
          <span>Loading IFAB Laws &amp; Interactive Referee Modules...</span>
        </div>
      ) : activeTab === "laws" ? (
        /* TAB 1: Interactive IFAB Laws Guide (Laws 9 - 14) */
        <section
          aria-label="IFAB Laws of the Game interactive guides"
          data-testid="learning-laws-grid"
          className="grid grid-cols-1 gap-5 md:grid-cols-2"
        >
          {laws.map((law) => {
            const linkedModule = moduleByLawId.get(law.law_id);
            const mappedScenarios = LAW_SCENARIO_LINKS[law.law_id] ?? [];
            const primaryScenario = mappedScenarios[0] ?? null;

            return (
              <article
                key={law.law_id}
                data-testid={`ifab-law-guide-${law.law_id}`}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-white/12 bg-[#0E0E10]/90 p-5 shadow-[0_14px_38px_rgba(0,0,0,0.55)]"
              >
                <div className="space-y-3">
                  {/* Top Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="fv-telemetry inline-flex items-center gap-1.5 rounded-full border border-[#00A3FF]/35 bg-[#00A3FF]/12 px-2.5 py-0.5 text-[10px] font-semibold uppercase text-[#7DD3FC]">
                      <Scale className="h-3 w-3 text-[#00A3FF]" />
                      <span>Law {law.law_number}</span>
                    </span>

                    {law.official_source_url?.startsWith("https://") ? (
                      <a
                        href={law.official_source_url}
                        target="_blank"
                        rel="noreferrer"
                        className="fv-telemetry inline-flex items-center gap-1 text-[10px] text-zinc-400 transition-colors hover:text-[#7DD3FC]"
                      >
                        <span>Official IFAB Source</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                  </div>

                  <h2 className="text-base font-semibold tracking-tight text-white">
                    {law.title}
                  </h2>

                  <p className="text-xs leading-relaxed text-zinc-300">
                    {law.summary}
                  </p>

                  {/* Key Officiating Criteria */}
                  <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-[#070709] p-3.5">
                    <p className="fv-telemetry text-[10px] uppercase text-zinc-400">
                      Key Officiating Criteria
                    </p>
                    <ul className="space-y-1.5 text-xs leading-relaxed text-zinc-300">
                      {law.key_criteria.map((criterion) => (
                        <li key={criterion} className="flex items-start gap-2">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#00A3FF]" />
                          <span>{criterion}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {linkedModule ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
                      <span>{linkedModule.pitch_landmark}</span>
                    </div>
                  ) : null}
                </div>

                {/* Action Footer */}
                <div className="space-y-2 border-t border-white/[0.08] pt-3">
                  {primaryScenario ? (
                    <div className="space-y-2">
                      <Link
                        to={`/arena?scenario=${encodeURIComponent(primaryScenario.scenarioId)}`}
                        data-testid={`inspect-3d-${law.law_id}`}
                        className="inline-flex w-full items-center justify-between gap-2 rounded-xl border border-[#00A3FF]/50 bg-[#00A3FF]/18 px-3.5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#00A3FF]/28"
                      >
                        <span>Inspect in 3D Rule Vision →</span>
                        <span className="fv-telemetry text-[10px] text-[#7DD3FC]">
                          {scenarioById.get(primaryScenario.scenarioId)?.title ??
                            primaryScenario.label}
                        </span>
                      </Link>

                      {mappedScenarios.length > 1 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {mappedScenarios.slice(1).map((extra) => (
                            <Link
                              key={extra.scenarioId}
                              to={`/arena?scenario=${encodeURIComponent(extra.scenarioId)}`}
                              data-testid={`inspect-3d-${law.law_id}-${extra.scenarioId}`}
                              className="fv-telemetry inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.03] px-2.5 py-1 text-[10.5px] text-zinc-300 transition-colors hover:border-[#00A3FF]/45 hover:text-white"
                            >
                              <span>{extra.label} →</span>
                            </Link>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <Link
                      to="/arena"
                      data-testid={`open-arena-${law.law_id}`}
                      className="inline-flex w-full items-center justify-between gap-2 rounded-xl border border-white/14 bg-white/[0.04] px-3.5 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-[#00A3FF]/45 hover:text-white"
                    >
                      <span>Verify Boundary Physics in 3D Arena</span>
                      <ArrowRight className="h-3.5 w-3.5 text-[#00A3FF]" />
                    </Link>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      ) : (
        /* TAB 2: Interactive Referee Decision Quiz */
        <section
          aria-label="Referee decision quiz"
          data-testid="learning-quiz-panel"
          className="space-y-5"
        >
          {/* Scoreboard & Progress Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/12 bg-[#0E0E10]/90 px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <span
                data-testid="quiz-score-badge"
                className="fv-telemetry inline-flex items-center gap-1.5 rounded-full border border-[#22C55E]/40 bg-[#22C55E]/15 px-3 py-1 text-xs font-semibold text-[#86EFAC]"
              >
                Score: {correctCount} / {quizzes.length}
              </span>
              <span
                data-testid="quiz-progress-text"
                className="fv-telemetry text-xs text-zinc-400"
              >
                {answeredCount} of {quizzes.length} answered · Question{" "}
                {Math.min(currentIdx + 1, quizzes.length)} / {quizzes.length}
              </span>
            </div>

            <button
              type="button"
              data-testid="quiz-reset-btn"
              onClick={handleResetQuiz}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-[#070709] px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-white/25 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5 text-[#00A3FF]" />
              <span>Reset Quiz</span>
            </button>
          </div>

          {/* Question Navigator Pills */}
          <div
            aria-label="Quiz question numbers"
            className="flex flex-wrap gap-1.5"
          >
            {quizzes.map((q, idx) => {
              const ans = selectedAnswers[q.id];
              const answered = ans !== undefined;
              const right = answered && ans === q.correct_index;
              const active = idx === currentIdx;

              return (
                <button
                  key={q.id}
                  type="button"
                  data-testid={`quiz-step-${idx}`}
                  onClick={() => setCurrentIdx(idx)}
                  className={`fv-telemetry h-8 w-8 rounded-lg border text-xs font-semibold transition-colors ${
                    active
                      ? "border-[#00A3FF] bg-[#00A3FF]/25 text-white"
                      : right
                        ? "border-[#22C55E]/45 bg-[#22C55E]/15 text-[#86EFAC]"
                        : answered
                          ? "border-red-500/45 bg-red-500/15 text-red-200"
                          : "border-white/10 bg-[#0E0E10] text-zinc-400 hover:border-white/25 hover:text-zinc-200"
                  }`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          {/* Active Question Card */}
          {currentQuestion ? (
            <div
              data-testid="quiz-question-card"
              className="space-y-5 rounded-2xl border border-white/12 bg-[#0E0E10]/92 p-6 shadow-[0_16px_44px_rgba(0,0,0,0.65)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="fv-telemetry inline-flex items-center gap-1.5 rounded-full border border-[#00A3FF]/35 bg-[#00A3FF]/12 px-2.5 py-0.5 text-[10px] font-semibold uppercase text-[#7DD3FC]">
                  <HelpCircle className="h-3 w-3" />
                  <span>{currentQuestion.law_id.replace("_", " ")}</span>
                </span>
                <span className="fv-telemetry text-[10px] uppercase text-zinc-500">
                  Referee Case {currentIdx + 1} of {quizzes.length}
                </span>
              </div>

              <h2
                data-testid="quiz-question-prompt"
                className="text-base font-semibold leading-relaxed text-white sm:text-lg"
              >
                {currentQuestion.question}
              </h2>

              {/* Answer Options */}
              <div className="space-y-2.5">
                {currentQuestion.options.map((optionText, optIdx) => {
                  const isSelected = currentSelected === optIdx;
                  const isCorrectOption =
                    optIdx === currentQuestion.correct_index;

                  let styleClass =
                    "border-white/12 bg-[#070709] text-zinc-200 hover:border-[#00A3FF]/50 hover:bg-[#00A3FF]/[0.06]";
                  if (hasAnsweredCurrent) {
                    if (isCorrectOption) {
                      styleClass =
                        "border-[#22C55E]/60 bg-[#22C55E]/15 text-white";
                    } else if (isSelected) {
                      styleClass =
                        "border-red-500/60 bg-red-500/15 text-red-100";
                    } else {
                      styleClass =
                        "border-white/[0.06] bg-[#070709]/60 text-zinc-500";
                    }
                  }

                  return (
                    <button
                      key={optionText}
                      type="button"
                      disabled={hasAnsweredCurrent}
                      data-testid={`quiz-option-${optIdx}`}
                      onClick={() =>
                        handleSelectOption(currentQuestion.id, optIdx)
                      }
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left text-xs font-medium leading-relaxed transition-colors sm:text-sm ${styleClass} disabled:cursor-default`}
                    >
                      <span className="flex items-start gap-3">
                        <span className="fv-telemetry mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-white/15 bg-white/[0.04] text-[10px]">
                          {String.fromCharCode(65 + optIdx)}
                        </span>
                        <span>{optionText}</span>
                      </span>

                      {hasAnsweredCurrent && isCorrectOption ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[#22C55E]" />
                      ) : hasAnsweredCurrent && isSelected ? (
                        <XCircle className="h-4 w-4 shrink-0 text-red-400" />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {/* Instant IFAB Feedback & 3D Scenario Jump */}
              {hasAnsweredCurrent ? (
                <div
                  data-testid="quiz-feedback-panel"
                  className={`space-y-3 rounded-xl border p-4 ${
                    isCurrentCorrect
                      ? "border-[#22C55E]/40 bg-[#22C55E]/10"
                      : "border-amber-500/40 bg-amber-500/10"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      data-testid="quiz-verdict-label"
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                        isCurrentCorrect ? "text-[#86EFAC]" : "text-amber-200"
                      }`}
                    >
                      {isCurrentCorrect ? (
                        <CheckCircle2 className="h-4 w-4 text-[#22C55E]" />
                      ) : (
                        <XCircle className="h-4 w-4 text-red-400" />
                      )}
                      <span>
                        {isCurrentCorrect
                          ? "Correct Referee Call"
                          : "Incorrect Decision"}
                      </span>
                    </span>

                    <span className="fv-telemetry text-[10px] uppercase text-zinc-300">
                      Official IFAB Basis ·{" "}
                      {currentQuestion.law_id.replace("_", " ")}
                    </span>
                  </div>

                  <p
                    data-testid="quiz-explanation-text"
                    className="text-xs leading-relaxed text-zinc-200"
                  >
                    {currentQuestion.explanation}
                  </p>

                  {currentQuestion.linked_scenario_id ? (
                    <div className="pt-1">
                      <Link
                        to={`/arena?scenario=${encodeURIComponent(currentQuestion.linked_scenario_id)}`}
                        data-testid="quiz-similar-scenario-btn"
                        className="inline-flex items-center gap-2 rounded-lg border border-[#00A3FF]/45 bg-[#00A3FF]/18 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#00A3FF]/28"
                      >
                        <span>See Similar 3D Scenario</span>
                        <ArrowRight className="h-3.5 w-3.5 text-[#7DD3FC]" />
                      </Link>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Previous / Next Navigation */}
              <div className="flex items-center justify-between border-t border-white/[0.08] pt-4">
                <button
                  type="button"
                  disabled={currentIdx === 0}
                  data-testid="quiz-prev-btn"
                  onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/12 bg-[#070709] px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-white/25 hover:text-white disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Previous</span>
                </button>

                <button
                  type="button"
                  disabled={currentIdx >= quizzes.length - 1}
                  data-testid="quiz-next-btn"
                  onClick={() =>
                    setCurrentIdx((i) => Math.min(quizzes.length - 1, i + 1))
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#00A3FF]/45 bg-[#00A3FF]/18 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#00A3FF]/28 disabled:opacity-40"
                >
                  <span>Next Question</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : null}

          {/* Complete Summary Card */}
          {quizzes.length > 0 && answeredCount === quizzes.length ? (
            <div
              data-testid="quiz-complete-summary"
              className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-[#22C55E]/35 bg-[#22C55E]/[0.07] p-5 sm:flex-row sm:items-center"
            >
              <div>
                <p className="fv-telemetry text-[10px] uppercase text-[#86EFAC]">
                  Assessment Complete
                </p>
                <p className="mt-0.5 text-sm font-semibold text-white">
                  Final Referee Score: {correctCount} / {quizzes.length} (
                  {Math.round((correctCount / quizzes.length) * 100)}%)
                </p>
              </div>
              <button
                type="button"
                onClick={handleResetQuiz}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#22C55E]/45 bg-[#22C55E]/20 px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#22C55E]/30"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Retake Referee Quiz</span>
              </button>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
