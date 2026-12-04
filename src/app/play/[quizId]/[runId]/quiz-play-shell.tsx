"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import {
  useCurrentQuestion,
  useQuizControl,
  type SanitizedQuestion,
} from "@/hooks/use-quiz-control";
import { AppHeader } from "@/components/app-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { QuestionView } from "@/components/quiz/question-view";
import type { OptionId, PacingMode, ScoringMode } from "@/lib/quiz/schemas";

interface MeResponse {
  student: {
    publicStudentId: string;
    displayName: string;
    teamNumber: number;
    teamName: string;
  };
  state: {
    quizId: string;
    title: string;
    state: string;
    revision: number;
    questionIndex: number;
    questionCount: number;
    opensAtMs: number | null;
    closesAtMs: number | null;
    activeRoundId: string | null;
    leaderboardMode: string;
    showCorrectness: string;
    pacingMode: PacingMode;
    scoringMode: ScoringMode;
  };
  receipt: {
    roundId: string;
    receiptId: string;
    selectedOptionId: OptionId;
    receivedAt: string;
  } | null;
  selfPacedCompleted?: boolean;
  selfPacedQuestion?: SanitizedQuestion | null;
  hostPacedQuestion?: SanitizedQuestion | null;
}

export function QuizPlayShell({
  quizId,
  runId,
}: {
  quizId: string;
  runId: string;
}) {
  const { getIdToken, loading: authLoading } = useAuth(runId);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [receipt, setReceipt] = useState<MeResponse["receipt"]>(null);
  const [selfPacedQuestion, setSelfPacedQuestion] =
    useState<SanitizedQuestion | null>(null);
  const [selfPacedCompleted, setSelfPacedCompleted] = useState(false);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadMe = useCallback(async () => {
    const idToken = await getIdToken();
    const headers: Record<string, string> = {};
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }

    for (let attempt = 0; attempt <= 3; attempt++) {
      try {
        const res = await fetch(`/api/quiz/${quizId}/${runId}/me`, {
          headers,
          cache: "no-store",
        });
        if (!isMountedRef.current) return;

        if (!res.ok) {
          if (res.status >= 500 && attempt < 3) {
            await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
            continue;
          }
          const body = (await res.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          setSessionError(
            body?.error?.message || "You are not enrolled in this quiz run.",
          );
          setCheckingSession(false);
          return;
        }

        const data = (await res.json()) as MeResponse;
        if (!isMountedRef.current) return;
        setMe(data);
        setReceipt(data.receipt);
        setSelfPacedQuestion(data.selfPacedQuestion ?? null);
        setSelfPacedCompleted(Boolean(data.selfPacedCompleted));
        setSessionError(null);
        setCheckingSession(false);
        return;
      } catch {
        if (!isMountedRef.current) return;
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
          continue;
        }
        setSessionError("Could not connect to quiz session.");
        setCheckingSession(false);
        return;
      }
    }
  }, [getIdToken, quizId, runId]);

  useEffect(() => {
    if (!authLoading) {
      void loadMe();
    }
  }, [authLoading, loadMe]);

  const enrolled = Boolean(me && !sessionError);
  const { view, error: viewError } = useQuizControl(runId, enrolled);
  const currentState =
    view?.state ??
    (me?.state.state as
      | (typeof view extends null ? never : NonNullable<typeof view>["state"])
      | undefined);
  const pacingMode: PacingMode =
    view?.pacingMode ?? me?.state.pacingMode ?? "self_paced";
  const scoringMode: ScoringMode =
    view?.scoringMode ?? me?.state.scoringMode ?? "time_weighted";
  const isSelfPaced = pacingMode === "self_paced";

  const { question: hostPacedQuestion } = useCurrentQuestion(
    runId,
    currentState,
    enrolled && !isSelfPaced,
  );

  const activeRoundId = view?.activeRoundId ?? me?.state.activeRoundId ?? null;
  const currentReceipt =
    !isSelfPaced && receipt && activeRoundId && receipt.roundId === activeRoundId
      ? receipt
      : null;

  // In host_paced mode, refresh receipt on round changes
  useEffect(() => {
    if (
      !isSelfPaced &&
      enrolled &&
      activeRoundId &&
      currentReceipt?.roundId !== activeRoundId
    ) {
      void loadMe();
    }
  }, [isSelfPaced, enrolled, activeRoundId, currentReceipt?.roundId, loadMe]);

  // In self_paced mode, when quiz starts (lobby -> question_open), fetch initial
  // shuffled question with tiny jitter to smooth 100+ simultaneous start bursts.
  useEffect(() => {
    if (
      isSelfPaced &&
      enrolled &&
      currentState === "question_open" &&
      !selfPacedQuestion &&
      !selfPacedCompleted
    ) {
      const delayMs = Math.floor(Math.random() * 500);
      const timer = setTimeout(() => {
        void loadMe();
      }, delayMs);
      return () => clearTimeout(timer);
    }
  }, [
    isSelfPaced,
    enrolled,
    currentState,
    selfPacedQuestion,
    selfPacedCompleted,
    loadMe,
  ]);

  if (authLoading || checkingSession) {
    return (
      <div className="min-h-dvh bg-background flex items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">
          Connecting to quiz session...
        </p>
      </div>
    );
  }

  if (sessionError || !me) {
    return (
      <div className="min-h-dvh bg-background flex items-center justify-center p-6">
        <Card className="max-w-sm w-full">
          <CardContent className="pt-6 text-center space-y-4">
            <h1 className="text-lg font-bold">Session Unavailable</h1>
            <p className="text-sm text-muted-foreground">
              {sessionError || "Please re-scan the quiz QR code to join."}
            </p>
            <Link href="/">
              <Button variant="outline" className="cursor-pointer">
                Go Home
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const title = view?.title ?? me.state.title;
  const qIndex = view?.questionIndex ?? me.state.questionIndex;
  const qCount = view?.questionCount ?? me.state.questionCount;
  const leaderboardMode = view?.leaderboardMode ?? me.state.leaderboardMode;
  const showCorrectness = view?.showCorrectness ?? me.state.showCorrectness;
  const activeQuestion = isSelfPaced
    ? selfPacedQuestion
    : (hostPacedQuestion ??
      (me.hostPacedQuestion && me.hostPacedQuestion.roundId === activeRoundId
        ? me.hostPacedQuestion
        : null));

  return (
    <div className="min-h-dvh bg-background flex flex-col">
      <AppHeader
        title={title}
        subtitle={`${me.student.displayName} · ${me.student.teamName}`}
        rightAction={
          leaderboardMode !== "hidden" ? (
            <Link href={`/quiz/${quizId}/leaderboard/${runId}`}>
              <Button size="sm" variant="outline" className="text-xs h-8">
                Rankings
              </Button>
            </Link>
          ) : null
        }
      />

      {viewError && (
        <div
          className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900 text-center"
          role="status"
        >
          {viewError}
        </div>
      )}

      <main className="flex-1 p-5 max-w-xl mx-auto w-full flex flex-col justify-center">
        {currentState === "lobby" && (
          <Card>
            <CardContent className="py-10 text-center space-y-4">
              <Badge variant="secondary">Waiting Lobby</Badge>
              <h2 className="text-2xl font-bold">You&apos;re in!</h2>
              <p className="text-sm text-muted-foreground">
                Joined as <strong>{me.student.displayName}</strong> on{" "}
                <strong>{me.student.teamName}</strong>. Waiting for the host to
                start Question 1...
              </p>
            </CardContent>
          </Card>
        )}

        {currentState === "question_open" &&
          isSelfPaced &&
          selfPacedCompleted && (
            <Card>
              <CardContent className="py-10 text-center space-y-4">
                <Badge>All Questions Completed</Badge>
                <h2 className="text-2xl font-bold">Great job!</h2>
                <p className="text-sm text-muted-foreground">
                  You have finished all {qCount} questions.{" "}
                  {showCorrectness === "after_close"
                    ? "Your personal breakdown is ready below."
                    : "Results will unlock once the host ends the quiz."}
                </p>
                <div className="flex flex-col sm:flex-row gap-2 justify-center pt-2">
                  {showCorrectness === "after_close" && (
                    <Link href={`/play/${quizId}/${runId}/results`}>
                      <Button className="w-full sm:w-auto cursor-pointer">
                        View My Results
                      </Button>
                    </Link>
                  )}
                  {leaderboardMode !== "hidden" && (
                    <Link href={`/quiz/${quizId}/leaderboard/${runId}`}>
                      <Button
                        variant="outline"
                        className="w-full sm:w-auto cursor-pointer"
                      >
                        View Live Leaderboard
                      </Button>
                    </Link>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

        {currentState === "question_open" &&
          !(isSelfPaced && selfPacedCompleted) &&
          activeQuestion && (
            <QuestionView
              quizId={quizId}
              runId={runId}
              question={activeQuestion}
              totalQuestions={qCount}
              existingReceipt={currentReceipt}
              onReceipt={(nextReceipt) => setReceipt(nextReceipt)}
              pacingMode={pacingMode}
              scoringMode={scoringMode}
              onSelfPacedAdvance={(nextQ, done) => {
                setReceipt(null);
                setSelfPacedQuestion(nextQ);
                setSelfPacedCompleted(done);
              }}
            />
          )}

        {currentState === "question_open" &&
          !(isSelfPaced && selfPacedCompleted) &&
          !activeQuestion && (
            <Card>
              <CardContent className="py-10 text-center space-y-2">
                <p className="text-sm text-muted-foreground">
                  {isSelfPaced
                    ? "Loading your next shuffled question..."
                    : `Loading Question ${Math.max(1, qIndex + 1)}...`}
                </p>
              </CardContent>
            </Card>
          )}

        {currentState === "question_closed" && (
          <Card>
            <CardContent className="py-10 text-center space-y-4">
              <Badge variant="outline">
                Question {qIndex + 1} of {qCount} Closed
              </Badge>
              <h2 className="text-xl font-bold">Answers Locked</h2>
              <p className="text-sm text-muted-foreground">
                {currentReceipt
                  ? `Your answer (${currentReceipt.selectedOptionId}) was recorded.`
                  : "This question has closed. Waiting for the host to open the next question."}
              </p>
              {leaderboardMode !== "hidden" && (
                <Link href={`/quiz/${quizId}/leaderboard/${runId}`}>
                  <Button variant="outline" className="cursor-pointer">
                    View Live Leaderboard
                  </Button>
                </Link>
              )}
            </CardContent>
          </Card>
        )}

        {currentState === "ended" && (
          <Card>
            <CardContent className="py-10 text-center space-y-4">
              <Badge>Quiz Completed</Badge>
              <h2 className="text-2xl font-bold">Thanks for playing!</h2>
              <p className="text-sm text-muted-foreground">
                The host has ended this quiz run.
              </p>
              <div className="flex flex-col sm:flex-row gap-2 justify-center pt-2">
                <Link href={`/play/${quizId}/${runId}/results`}>
                  <Button className="w-full sm:w-auto cursor-pointer">
                    View My Results
                  </Button>
                </Link>
                {leaderboardMode !== "hidden" && (
                  <Link href={`/quiz/${quizId}/leaderboard/${runId}`}>
                    <Button
                      variant="outline"
                      className="w-full sm:w-auto cursor-pointer"
                    >
                      View Final Leaderboard
                    </Button>
                  </Link>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {currentState === "cancelled" && (
          <Card>
            <CardContent className="py-10 text-center space-y-3">
              <Badge variant="destructive">Cancelled</Badge>
              <h2 className="text-xl font-bold">Quiz Run Cancelled</h2>
              <p className="text-sm text-muted-foreground">
                The organizer cancelled this lobby before starting.
              </p>
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
