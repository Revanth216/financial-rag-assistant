"use client";

import { useEffect, useRef, useState } from "react";
import {
  FOLLOW_UP_SUGGESTIONS,
  formatApiError,
  SUGGESTED_QUESTIONS,
  trimHistoryForRequest,
  type FormattedApiError,
  type HealthPayload,
} from "@/lib/chatUiHelpers";
import type { ChatResponse } from "@/lib/types";
import { MessageBubble, type UiChatMessage } from "./MessageBubble";
import { StatusBanner } from "./StatusBanner";

const QUICK_QUESTION_LABELS: Record<string, { category: string; prompt: string }> = {
  T1: { category: "Company results", prompt: "What were AGEL's total assets in FY25?" },
  T2: { category: "Scanned reports", prompt: "How much revenue did AGEL report in FY25?" },
  T3: { category: "Compare years", prompt: "Compare Waaree's assets in FY23 and FY24." },
  T4: { category: "Identify a report", prompt: "What period and currencies does ReNew FY24 cover?" },
  T5: { category: "Missing information", prompt: "What was Innovate Inc.'s net income in 2023?" },
};

export function ChatInterface() {
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [apiError, setApiError] = useState<FormattedApiError | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(
    null
  );
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);

  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: HealthPayload | null) => {
        if (active) setHealth(data);
      })
      .catch(() => {
        if (active) setHealth(null);
      })
      .finally(() => {
        if (active) setHealthLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading, apiError]);

  async function sendQuestion(rawText: string) {
    const question = rawText.trim();
    if (!question || isLoading) return;

    setApiError(null);
    setLastFailedQuestion(null);

    const history = trimHistoryForRequest(messages, 10);
    const userMsg: UiChatMessage = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: "user",
      content: question,
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setIsLoading(true);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, history }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setApiError(formatApiError(response.status, payload));
        setLastFailedQuestion(question);
        return;
      }

      const data = payload as ChatResponse;
      const assistantMsg: UiChatMessage = {
        id: `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: "assistant",
        content: data.answer,
        sources: data.sources,
        grounded: data.grounded,
        model: data.model,
        resolvedQuestion: data.resolvedQuestion,
        indexMode: data.indexMode,
        responseType: data.responseType,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch {
      setApiError(formatApiError(0));
      setLastFailedQuestion(question);
    } finally {
      setIsLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void sendQuestion(input);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendQuestion(input);
    }
  }

  function handleNewChat() {
    if (isLoading) return;
    setMessages([]);
    setApiError(null);
    setLastFailedQuestion(null);
  }

  const lastMessage = messages[messages.length - 1];
  const showFollowUps =
    !isLoading &&
    messages.length > 0 &&
    lastMessage?.role === "assistant" &&
    lastMessage.grounded === true;

  return (
    <div className="flex min-h-screen flex-col bg-[#f7f8fa]">
      {/* Top Navigation */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div>
            <h1 className="text-base font-bold tracking-tight text-slate-950 sm:text-lg">
              Financial reports assistant
            </h1>
            <p className="text-xs text-slate-500">
              Ask about AGEL, ReNew, or Waaree
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={handleNewChat}
                disabled={isLoading}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50"
              >
                New Chat
              </button>
            )}
          </div>
        </div>
        <StatusBanner health={health} healthLoading={healthLoading} />
      </header>

      {/* Main Chat Feed */}
        <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-4 py-6 sm:px-6 sm:py-8">
        {messages.length === 0 ? (
          <div className="my-auto py-4">
            <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-[0_16px_50px_-36px_rgba(15,23,42,0.3)] sm:p-9">
              <span className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-100">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                Answers with report sources
              </span>
              <h2 className="mt-5 max-w-2xl text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">
                What would you like to know?
              </h2>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600 sm:text-base">
                Ask about company results, compare reporting years, or identify a report. Answers include page references so you can check the source.
              </p>

              <div className="mt-8">
                <h3 className="mb-3 text-sm font-semibold text-slate-800">
                  Try an example
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {SUGGESTED_QUESTIONS.filter((sq) => sq.id !== "T5").map((sq) => (
                    <button
                      key={sq.id}
                      type="button"
                      data-testid={`suggested-question-${sq.id}`}
                      onClick={() => void sendQuestion(sq.question)}
                      disabled={isLoading}
                      className="group flex min-h-24 flex-col items-start justify-center rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-slate-400 hover:bg-slate-50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:opacity-50"
                    >
                      <div className="flex w-full items-center justify-between gap-3">
                        <span className="text-xs font-medium text-slate-500">
                          {QUICK_QUESTION_LABELS[sq.id]?.category ?? sq.category}
                        </span>
                        <span aria-hidden="true" className="text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-slate-700">
                          →
                        </span>
                      </div>
                      <p className="mt-2 text-sm font-semibold leading-snug text-slate-900">
                        {QUICK_QUESTION_LABELS[sq.id]?.prompt ?? sq.question}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-6 sm:space-y-8">
            {messages.map((msg, idx) => {
              const prevUser =
                msg.role === "assistant" && idx > 0 && messages[idx - 1].role === "user"
                  ? messages[idx - 1].content
                  : undefined;
              return (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  rawQuestion={prevUser}
                  documentLinksEnabled={Boolean(health?.config?.documentLinksEnabled)}
                />
              );
            })}

            {isLoading && (
              <div data-testid="loading-indicator" className="flex justify-start">
                <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm">
                  <span className="inline-block h-2.5 w-2.5 animate-spin rounded-full border-2 border-slate-300 border-t-slate-800" />
                  <span>Checking the reports…</span>
                </div>
              </div>
            )}

            {apiError && (
              <div
                data-testid="api-error-banner"
                role="alert"
                className={
                  apiError.kind === "index_not_ready"
                    ? "rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
                    : "rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900"
                }
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold">{apiError.title}</p>
                    <p className="mt-1 text-xs leading-relaxed opacity-90">
                      {apiError.detail}
                    </p>
                  </div>
                  {lastFailedQuestion && (
                    <button
                      type="button"
                      onClick={() => void sendQuestion(lastFailedQuestion)}
                      className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 shadow-sm ring-1 ring-slate-300 hover:bg-slate-50"
                    >
                      Retry
                    </button>
                  )}
                </div>
              </div>
            )}

            {showFollowUps && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-xs font-medium text-slate-500">
                  Follow-up:
                </span>
                {FOLLOW_UP_SUGGESTIONS.map((fq) => (
                  <button
                    key={fq}
                    type="button"
                    onClick={() => void sendQuestion(fq)}
                    className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-700 transition hover:border-slate-400 hover:bg-slate-100"
                  >
                    {fq}
                  </button>
                ))}
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        )}
      </main>

      {/* Bottom Input Bar */}
      <footer className="sticky bottom-0 z-20 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur sm:px-6">
        <form
          onSubmit={handleSubmit}
          className="mx-auto flex max-w-4xl items-end gap-2.5"
        >
          <div className="flex-1">
            <label htmlFor="chat-question-input" className="sr-only">
              Ask a question about the financial documents
            </label>
            <textarea
              id="chat-question-input"
              rows={1}
              maxLength={2000}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isLoading}
              placeholder="Ask a question about the reports…"
              className="max-h-36 min-h-12 w-full resize-none rounded-2xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-200 disabled:bg-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={isLoading || !input.trim()}
            className="h-12 shrink-0 rounded-2xl bg-slate-900 px-5 text-sm font-semibold text-white transition hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isLoading ? "Sending..." : "Ask"}
          </button>
        </form>
        <div className="mx-auto mt-1.5 flex max-w-4xl items-center justify-between px-1 text-[11px] text-slate-400">
          <span>Enter to send · Shift+Enter for new line</span>
          {input.length > 1700 && <span>{input.length}/2000</span>}
        </div>
      </footer>
    </div>
  );
}
