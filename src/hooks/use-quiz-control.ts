"use client";

import { useEffect, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase/client";
import type {
  LeaderboardMode,
  OptionId,
  PacingMode,
  RunState,
  ScoringMode,
} from "@/lib/quiz/schemas";

export interface QuizViewState {
  quizId: string;
  title: string;
  state: RunState;
  revision: number;
  questionIndex: number;
  questionCount: number;
  opensAtMs: number | null;
  closesAtMs: number | null;
  activeRoundId: string | null;
  leaderboardMode: LeaderboardMode;
  showCorrectness: "after_close" | "after_end";
  pacingMode: PacingMode;
  scoringMode: ScoringMode;
  teamNames: Record<string, string>;
}

export interface SanitizedQuestion {
  roundId: string;
  prompt: string;
  options: Array<{ id: OptionId; text: string }>;
  index: number;
  points: number;
  opensAtMs: number;
  closesAtMs: number;
  revision: number;
}

function toMs(val: unknown): number | null {
  if (typeof val === "number") return val;
  if (typeof val === "string") {
    const parsed = Date.parse(val);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function mapQuizViewRow(d: Record<string, unknown>): QuizViewState {
  const activeRoundId = (d.active_round_id as string | null) ?? null;
  return {
    quizId: d.quiz_id as string,
    title: d.title as string,
    state: d.state as RunState,
    revision: (d.revision as number) ?? 0,
    questionIndex: (d.question_index as number) ?? -1,
    questionCount: (d.question_count as number) ?? 0,
    opensAtMs: toMs(d.opens_at),
    closesAtMs: toMs(d.closes_at),
    activeRoundId,
    leaderboardMode: (d.leaderboard_mode as LeaderboardMode) ?? "hidden",
    showCorrectness:
      (d.show_correctness as "after_close" | "after_end") ?? "after_end",
    pacingMode:
      d.pacing_mode === "host_paced" || (!d.pacing_mode && activeRoundId)
        ? "host_paced"
        : "self_paced",
    scoringMode: d.scoring_mode === "fixed" ? "fixed" : "time_weighted",
    teamNames: (d.team_names as Record<string, string>) ?? {},
  };
}

function mapCurrentQuestionRow(d: Record<string, unknown>): SanitizedQuestion {
  return {
    roundId: d.round_id as string,
    prompt: d.prompt as string,
    options: (d.options as Array<{ id: OptionId; text: string }>) ?? [],
    index: d.question_index as number,
    points: d.points as number,
    opensAtMs: toMs(d.opens_at) ?? Date.now(),
    closesAtMs: toMs(d.closes_at) ?? Date.now(),
    revision: (d.revision as number) ?? 0,
  };
}

export function useQuizControl(runId: string, enabled: boolean) {
  const [view, setView] = useState<QuizViewState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!runId || !enabled) return;

    let cancelled = false;
    const supabase = getSupabaseClient();

    const fetchView = async () => {
      const { data, error: qErr } = await supabase
        .from("quiz_views")
        .select("*")
        .eq("run_id", runId)
        .maybeSingle();

      if (cancelled) return;
      if (qErr) {
        setError("Connection interrupted. Reconnecting...");
        setLoading(false);
        return;
      }
      setView(data ? mapQuizViewRow(data as Record<string, unknown>) : null);
      setError(null);
      setLoading(false);
    };

    void fetchView();

    const channel = supabase
      .channel(`quiz_view:${runId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "quiz_views",
          filter: `run_id=eq.${runId}`,
        },
        (payload) => {
          if (cancelled) return;
          if (payload.eventType === "DELETE") {
            setView(null);
          } else if (payload.new) {
            const next = mapQuizViewRow(payload.new as Record<string, unknown>);
            setView(next);
            if (next.state === "ended" || next.state === "cancelled") {
              void supabase.removeChannel(channel);
            }
          }
          setError(null);
          setLoading(false);
        },
      )
      .subscribe((status) => {
        if (cancelled) return;
        if (status === "SUBSCRIBED") {
          setError(null);
        }
      });

    // Jittered HTTP fallback poll in case WebSocket is blocked or hits cap
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchView();
      }
    }, 5500 + Math.floor(Math.random() * 1500));

    return () => {
      cancelled = true;
      clearInterval(poll);
      void supabase.removeChannel(channel);
    };
  }, [runId, enabled]);

  return { view, loading, error };
}

export function useCurrentQuestion(
  runId: string,
  state: RunState | undefined,
  enabled: boolean,
) {
  const [rawQuestion, setRawQuestion] = useState<SanitizedQuestion | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isQuestionOpen = Boolean(runId && enabled && state === "question_open");

  useEffect(() => {
    if (!isQuestionOpen) {
      return;
    }

    let cancelled = false;
    const supabase = getSupabaseClient();

    const fetchQuestion = async () => {
      const { data, error: qErr } = await supabase
        .from("quiz_current_questions")
        .select("*")
        .eq("run_id", runId)
        .maybeSingle();

      if (cancelled) return;
      if (qErr) {
        setRawQuestion(null);
        setError("Waiting for question sync...");
        return;
      }
      setRawQuestion(
        data ? mapCurrentQuestionRow(data as Record<string, unknown>) : null,
      );
      setError(null);
    };

    void fetchQuestion();

    const channel = supabase
      .channel(`quiz_current_q:${runId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "quiz_current_questions",
          filter: `run_id=eq.${runId}`,
        },
        (payload) => {
          if (cancelled) return;
          if (payload.eventType === "DELETE") {
            setRawQuestion(null);
          } else if (payload.new) {
            setRawQuestion(
              mapCurrentQuestionRow(payload.new as Record<string, unknown>),
            );
          }
          setError(null);
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, [runId, isQuestionOpen]);

  return {
    question: isQuestionOpen ? rawQuestion : null,
    error: isQuestionOpen ? error : null,
  };
}
