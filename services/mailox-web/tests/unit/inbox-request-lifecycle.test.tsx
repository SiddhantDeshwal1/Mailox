import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useInboxThreads } from "@/features/inbox/useInboxThreads";
import {
  apiFetch,
  listMailThreads,
  listScheduledMessages,
} from "@/lib/apiClient";
import type {
  MailThreadListResponse,
  MailThreadSummary,
  ScheduledMessage,
} from "@/lib/mail/types";
import { useAuthStore } from "@/stores/authStore";
import { useMailStore } from "@/stores/mailStore";

vi.mock("@/lib/apiClient", () => ({
  apiFetch: vi.fn(),
  listMailThreads: vi.fn(),
  listScheduledMessages: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const view = {
  enabled: true,
  accountId: "account-a",
  folder: "inbox" as const,
  category: "All" as const,
  label: null,
  query: "",
  searchMode: "cached" as const,
  unreadOnly: false,
};
const page = (
  id: string,
  cursor: string | null = null
): MailThreadListResponse => ({
  items: [{ id, subject: id } as MailThreadSummary],
  next_cursor: cursor,
});

beforeEach(() => {
  vi.resetAllMocks();
  useAuthStore.setState({
    user: { id: "user", email: "user@example.com" },
    status: "authenticated",
  });
  useMailStore.getState().reset();
});
afterEach(cleanup);

it("rejects a slow response from the previous account and cancels its request", async () => {
  const old = deferred<MailThreadListResponse>();
  const current = deferred<MailThreadListResponse>();
  vi.mocked(listMailThreads)
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(current.promise);
  const { rerender } = renderHook((props) => useInboxThreads(props), {
    initialProps: view,
  });
  const signal = vi.mocked(listMailThreads).mock.calls[0][1];
  rerender({ ...view, accountId: "account-b" });
  expect(signal?.aborted).toBe(true);
  await act(async () => current.resolve(page("new")));
  await act(async () => old.resolve(page("old", "stale-cursor")));
  expect(useMailStore.getState().threads.map((thread) => thread.id)).toEqual([
    "new",
  ]);
  expect(useMailStore.getState().nextCursor).toBeNull();
  expect(useMailStore.getState().selectedThreadId).toBe("new");
});

it("does not append an old page after the search changes", async () => {
  const extra = deferred<MailThreadListResponse>();
  vi.mocked(listMailThreads)
    .mockResolvedValueOnce(page("first", "page-2"))
    .mockReturnValueOnce(extra.promise)
    .mockResolvedValueOnce(page("search-result"));
  const { result, rerender } = renderHook((props) => useInboxThreads(props), {
    initialProps: view,
  });
  await waitFor(() =>
    expect(useMailStore.getState().nextCursor).toBe("page-2")
  );
  act(() => {
    void result.current.fetchThreads({ append: true, cursor: "page-2" });
  });
  rerender({ ...view, query: "new query" });
  await waitFor(() =>
    expect(useMailStore.getState().threads[0]?.id).toBe("search-result")
  );
  await act(async () => extra.resolve(page("obsolete-page")));
  expect(useMailStore.getState().threads).toHaveLength(1);
});

it("uses the same generation checks for overlapping SSE refreshes and errors", async () => {
  const old = deferred<MailThreadListResponse>();
  const fresh = deferred<MailThreadListResponse>();
  vi.mocked(listMailThreads)
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise);
  const { result } = renderHook(() => useInboxThreads(view));
  act(() => {
    void result.current.fetchThreads();
  });
  await act(async () => old.reject(new Error("obsolete failure")));
  expect(useMailStore.getState().threadsError).toBeNull();
  expect(useMailStore.getState().threadsLoading).toBe(true);
  await act(async () => fresh.resolve(page("fresh")));
  expect(useMailStore.getState().threadsLoading).toBe(false);
});

it("invalidates synchronously on logout and prevents late data from repopulating the store", async () => {
  const pending = deferred<MailThreadListResponse>();
  vi.mocked(listMailThreads).mockReturnValue(pending.promise);
  renderHook(() => useInboxThreads(view));
  act(() => useAuthStore.getState().clearAuth());
  await act(async () => pending.resolve(page("private-message")));
  expect(useMailStore.getState().threads).toEqual([]);
  expect(useMailStore.getState().threadsLoading).toBe(false);
});

it("ignores scheduled-message responses from an obsolete view", async () => {
  const pending = deferred<ScheduledMessage[]>();
  vi.mocked(listScheduledMessages).mockReturnValue(pending.promise);
  vi.mocked(listMailThreads).mockResolvedValue(page("inbox"));
  const initialProps = {
    ...view,
    folder: "scheduled" as "scheduled" | "inbox",
  };
  const { result, rerender } = renderHook((props) => useInboxThreads(props), {
    initialProps,
  });
  rerender({ ...initialProps, folder: "inbox" });
  await act(async () =>
    pending.resolve([{ id: "old-job" } as ScheduledMessage])
  );
  expect(result.current.scheduledMessages).toEqual([]);
  expect(result.current.scheduledLoading).toBe(false);
});

it("cancels remote search on unmount without publishing results", async () => {
  const pending = deferred<Response>();
  vi.mocked(apiFetch).mockReturnValue(pending.promise);
  const { unmount } = renderHook(() =>
    useInboxThreads({ ...view, query: "invoice", searchMode: "gmail" })
  );
  const signal = vi.mocked(apiFetch).mock.calls[0][1]?.signal;
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    pending.resolve(new Response(JSON.stringify(page("private-search"))))
  );
  expect(useMailStore.getState().threads).toEqual([]);
});
