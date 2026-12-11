"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiFetch,
  listMailThreads,
  listScheduledMessages,
} from "@/lib/apiClient";
import type {
  MailCategory,
  MailFolder,
  MailThreadListResponse,
  ScheduledMessage,
} from "@/lib/mail/types";
import { useAuthStore } from "@/stores/authStore";
import { useMailStore } from "@/stores/mailStore";

interface InboxView {
  enabled: boolean;
  accountId: string;
  folder: MailFolder;
  category: MailCategory;
  label: string | null;
  query: string;
  searchMode: "cached" | "gmail";
  unreadOnly: boolean;
}

/** Owns every list request, including SSE refreshes and pagination. */
export function useInboxThreads(view: InboxView) {
  const [loadingMore, setLoadingMore] = useState(false);
  const [scheduledMessages, setScheduledMessages] = useState<
    ScheduledMessage[]
  >([]);
  const [scheduledLoading, setScheduledLoading] = useState(false);
  const authStatus = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const viewKey = JSON.stringify([view, authStatus, user?.id]);
  const latestKey = useRef(viewKey);
  latestKey.current = viewKey;
  const latestView = useRef(view);
  latestView.current = view;
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  const invalidate = useCallback(() => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = null;
  }, []);

  const fetchThreads = useCallback(
    async (
      options: { cursor?: string | number | null; append?: boolean } = {}
    ) => {
      const currentView = latestView.current;
      if (
        !mounted.current ||
        !currentView.enabled ||
        useAuthStore.getState().status === "unauthenticated"
      )
        return;
      const store = useMailStore.getState();
      if (
        options.append &&
        (!options.cursor || options.cursor !== store.nextCursor)
      )
        return;
      invalidate();
      const requestGeneration = generation.current;
      const key = latestKey.current;
      const abort = new AbortController();
      controller.current = abort;
      const isCurrent = () =>
        mounted.current &&
        !abort.signal.aborted &&
        generation.current === requestGeneration &&
        latestKey.current === key &&
        useAuthStore.getState().status !== "unauthenticated";
      setLoadingMore(Boolean(options.append));
      store.setThreadsLoading(
        !options.append && currentView.folder !== "scheduled"
      );
      store.setThreadsError(null);
      setScheduledLoading(currentView.folder === "scheduled");
      try {
        if (currentView.folder === "scheduled") {
          const jobs = await listScheduledMessages(
            currentView.accountId,
            abort.signal
          );
          if (isCurrent()) setScheduledMessages(jobs);
          return;
        }
        let result: MailThreadListResponse;
        if (currentView.query.trim() && currentView.searchMode === "gmail") {
          const params = new URLSearchParams({
            q: currentView.query.trim(),
            mode: "gmail",
            remote: "true",
          });
          if (currentView.accountId !== "all")
            params.set("account_id", currentView.accountId);
          if (options.cursor != null)
            params.set("cursor", String(options.cursor));
          const response = await apiFetch(`/api/v1/mail/search?${params}`, {
            method: "GET",
            cache: "no-store",
            signal: abort.signal,
          });
          if (!response.ok)
            throw new Error("Live Gmail search failed. Try Cached search.");
          const payload = await response.json();
          result = {
            items: payload.items ?? payload.threads ?? [],
            next_cursor: payload.next_cursor ?? null,
          };
        } else {
          result = await listMailThreads(
            {
              folder: currentView.folder,
              category:
                currentView.category !== "All"
                  ? currentView.category
                  : undefined,
              label: currentView.label ?? undefined,
              account_id:
                currentView.accountId !== "all"
                  ? currentView.accountId
                  : undefined,
              q: currentView.query.trim() || undefined,
              unread_only: currentView.unreadOnly || undefined,
              cursor: options.cursor ?? undefined,
              limit: 50,
            },
            abort.signal
          );
        }
        if (!isCurrent()) return;
        const current = useMailStore.getState();
        if (options.append) {
          current.appendThreads(result.items, result.next_cursor ?? null);
        } else {
          current.setThreads(result.items, result.next_cursor ?? null);
          if (
            !result.items.some(
              (thread) => thread.id === current.selectedThreadId
            )
          ) {
            current.setSelectedThreadId(result.items[0]?.id ?? null);
          }
        }
      } catch (error) {
        if (isCurrent())
          useMailStore
            .getState()
            .setThreadsError(
              error instanceof Error
                ? error.message
                : "Unable to load conversations."
            );
      } finally {
        if (isCurrent()) {
          useMailStore.getState().setThreadsLoading(false);
          setLoadingMore(false);
          setScheduledLoading(false);
        }
      }
    },
    [invalidate]
  );

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = useAuthStore.subscribe((state, previous) => {
      if (
        state.status === "unauthenticated" ||
        state.user?.id !== previous.user?.id
      ) {
        invalidate();
        useMailStore.getState().reset();
        setScheduledMessages([]);
        setScheduledLoading(false);
        setLoadingMore(false);
      }
    });
    return () => {
      mounted.current = false;
      invalidate();
      unsubscribe();
    };
  }, [invalidate]);

  useEffect(() => {
    invalidate();
    const store = useMailStore.getState();
    store.setThreads([], null);
    store.setSelectedThreadId(null);
    store.clearThreadSelection();
    store.setThreadsLoading(false);
    store.setThreadsError(null);
    setLoadingMore(false);
    setScheduledLoading(false);
    setScheduledMessages([]);
    void fetchThreads();
    return invalidate;
  }, [viewKey, fetchThreads, invalidate]);

  return {
    fetchThreads,
    loadingMore,
    scheduledMessages,
    scheduledLoading,
    setScheduledMessages,
  };
}
