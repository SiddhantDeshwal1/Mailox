import { create } from "zustand";
import { clearAllClientCaches } from "@/lib/cache";
import type {
  ComposerMode,
  EmailAddress,
  MailAccount,
  MailCategory,
  MailClassification,
  MailFolder,
  MailFolderCounts,
  MailPreferences,
  MailSseEvent,
  MailThreadDetail,
  MailThreadSummary,
} from "@/lib/mail/types";

export function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export const DEFAULT_MAIL_PREFERENCES: MailPreferences = {
  timezone: "UTC",
  block_remote_images: true,
  ai_consent_granted: false,
  ai_auto_classify: true,
  ai_auto_summarize: false,
  ai_confidence_threshold: 0.75,
  signature: null,
  density: "comfortable",
};

export interface ComposerOpenOptions {
  mode?: ComposerMode;
  accountId?: string | null;
  draftId?: string | null;
  threadId?: string | null;
  inReplyToMessageId?: string | null;
  initialTo?: EmailAddress[];
  initialCc?: EmailAddress[];
  initialBcc?: EmailAddress[];
  initialSubject?: string;
  initialBodyText?: string;
  initialBodyHtml?: string;
}

export interface ComposerStoreState extends ComposerOpenOptions {
  isOpen: boolean;
  mode: ComposerMode;
}

export type MailSortOrder = "default" | "newest" | "oldest";

export interface MailStoreState {
  accounts: MailAccount[];
  accountsLoading: boolean;
  activeAccountId: string | "all";
  activeFolder: MailFolder;
  activeCategory: MailCategory;
  searchQuery: string;
  unreadOnly: boolean;
  sortOrder: MailSortOrder;

  threads: MailThreadSummary[];
  threadsLoading: boolean;
  threadsError: string | null;
  nextCursor: string | number | null;
  selectedThreadId: string | null;
  selectedThreadIds: string[];

  threadDetailsById: Record<string, MailThreadDetail>;
  threadDetailLoading: boolean;
  threadDetailError: string | null;

  counts: MailFolderCounts;
  preferences: MailPreferences;
  preferencesLoaded: boolean;

  sseStatus: "disconnected" | "connecting" | "open" | "reconnecting";
  composer: ComposerStoreState;
  aiConsentModalOpen: boolean;

  setAccounts: (accounts: MailAccount[]) => void;
  setAccountsLoading: (loading: boolean) => void;
  setActiveAccountId: (accountId: string | "all") => void;
  setActiveFolder: (folder: MailFolder) => void;
  setActiveCategory: (category: MailCategory) => void;
  setSearchQuery: (query: string) => void;
  setUnreadOnly: (unreadOnly: boolean) => void;
  setSortOrder: (sortOrder: MailSortOrder) => void;

  setThreads: (
    threads: MailThreadSummary[],
    nextCursor?: string | number | null
  ) => void;
  appendThreads: (
    threads: MailThreadSummary[],
    nextCursor?: string | number | null
  ) => void;
  upsertThread: (thread: MailThreadSummary) => void;
  removeThreads: (threadIds: string[]) => void;
  setThreadsLoading: (loading: boolean) => void;
  setThreadsError: (error: string | null) => void;

  setSelectedThreadId: (threadId: string | null) => void;
  toggleThreadSelection: (threadId: string) => void;
  selectAllThreads: () => void;
  clearThreadSelection: () => void;

  setThreadDetail: (detail: MailThreadDetail) => void;
  setThreadDetailLoading: (loading: boolean) => void;
  setThreadDetailError: (error: string | null) => void;
  updateThreadClassification: (
    threadId: string,
    classification: MailClassification
  ) => void;
  updateThreadAiSummary: (threadId: string, aiSummary: string) => void;

  setCounts: (counts: MailFolderCounts) => void;
  setPreferences: (preferences: Partial<MailPreferences>) => void;
  setPreferencesLoaded: (loaded: boolean) => void;
  setSseStatus: (
    status: "disconnected" | "connecting" | "open" | "reconnecting"
  ) => void;

  openComposer: (options?: ComposerOpenOptions) => void;
  closeComposer: () => void;
  setAiConsentModalOpen: (open: boolean) => void;

  applySseEvent: (event: MailSseEvent) => void;
  reset: () => void;
}

const INITIAL_COUNTS: MailFolderCounts = {
  folders: {},
  categories: {},
};

const INITIAL_COMPOSER: ComposerStoreState = {
  isOpen: false,
  mode: "new",
};

export const useMailStore = create<MailStoreState>((set) => ({
  accounts: [],
  accountsLoading: false,
  activeAccountId: "all",
  activeFolder: "inbox",
  activeCategory: "All",
  searchQuery: "",
  unreadOnly: false,
  sortOrder: "default",

  threads: [],
  threadsLoading: false,
  threadsError: null,
  nextCursor: null,
  selectedThreadId: null,
  selectedThreadIds: [],

  threadDetailsById: {},
  threadDetailLoading: false,
  threadDetailError: null,

  counts: INITIAL_COUNTS,
  preferences: {
    ...DEFAULT_MAIL_PREFERENCES,
    timezone: getBrowserTimezone(),
  },
  preferencesLoaded: false,

  sseStatus: "disconnected",
  composer: INITIAL_COMPOSER,
  aiConsentModalOpen: false,

  setAccounts: (accounts) => set({ accounts }),
  setAccountsLoading: (accountsLoading) => set({ accountsLoading }),
  setActiveAccountId: (activeAccountId) => set({ activeAccountId }),
  setActiveFolder: (activeFolder) =>
    set({ activeFolder, selectedThreadIds: [] }),
  setActiveCategory: (activeCategory) =>
    set({ activeCategory, selectedThreadIds: [] }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setUnreadOnly: (unreadOnly) => set({ unreadOnly }),
  setSortOrder: (sortOrder) => set({ sortOrder }),

  setThreads: (threads, nextCursor = null) =>
    set({ threads, nextCursor, threadsError: null }),

  appendThreads: (incoming, nextCursor = null) =>
    set((state) => {
      const existingIds = new Set(state.threads.map((t) => t.id));
      const merged = [
        ...state.threads,
        ...incoming.filter((t) => !existingIds.has(t.id)),
      ];
      return { threads: merged, nextCursor };
    }),

  upsertThread: (thread) =>
    set((state) => {
      const idx = state.threads.findIndex((t) => t.id === thread.id);
      const nextThreads =
        idx === -1
          ? [thread, ...state.threads]
          : state.threads.map((t, i) => (i === idx ? { ...t, ...thread } : t));

      const existingDetail = state.threadDetailsById[thread.id];
      const nextDetails = existingDetail
        ? {
            ...state.threadDetailsById,
            [thread.id]: { ...existingDetail, ...thread },
          }
        : state.threadDetailsById;

      return { threads: nextThreads, threadDetailsById: nextDetails };
    }),

  removeThreads: (threadIds) =>
    set((state) => {
      const idSet = new Set(threadIds);
      const nextThreads = state.threads.filter((t) => !idSet.has(t.id));
      const nextSelectedIds = state.selectedThreadIds.filter(
        (id) => !idSet.has(id)
      );
      const nextSelectedId =
        state.selectedThreadId && idSet.has(state.selectedThreadId)
          ? (nextThreads[0]?.id ?? null)
          : state.selectedThreadId;

      return {
        threads: nextThreads,
        selectedThreadIds: nextSelectedIds,
        selectedThreadId: nextSelectedId,
      };
    }),

  setThreadsLoading: (threadsLoading) => set({ threadsLoading }),
  setThreadsError: (threadsError) => set({ threadsError }),

  setSelectedThreadId: (selectedThreadId) =>
    set({ selectedThreadId, threadDetailError: null }),

  toggleThreadSelection: (threadId) =>
    set((state) => {
      const exists = state.selectedThreadIds.includes(threadId);
      return {
        selectedThreadIds: exists
          ? state.selectedThreadIds.filter((id) => id !== threadId)
          : [...state.selectedThreadIds, threadId],
      };
    }),

  selectAllThreads: () =>
    set((state) => ({
      selectedThreadIds: state.threads.map((t) => t.id),
    })),

  clearThreadSelection: () => set({ selectedThreadIds: [] }),

  setThreadDetail: (detail) =>
    set((state) => ({
      threadDetailsById: {
        ...state.threadDetailsById,
        [detail.id]: detail,
      },
      threadDetailError: null,
    })),

  setThreadDetailLoading: (threadDetailLoading) => set({ threadDetailLoading }),
  setThreadDetailError: (threadDetailError) => set({ threadDetailError }),

  updateThreadClassification: (threadId, classification) =>
    set((state) => {
      const nextThreads = state.threads.map((t) =>
        t.id === threadId ? { ...t, classification } : t
      );
      const detail = state.threadDetailsById[threadId];
      const nextDetails = detail
        ? {
            ...state.threadDetailsById,
            [threadId]: { ...detail, classification },
          }
        : state.threadDetailsById;

      return { threads: nextThreads, threadDetailsById: nextDetails };
    }),

  updateThreadAiSummary: (threadId, aiSummary) =>
    set((state) => {
      const nextThreads = state.threads.map((t) =>
        t.id === threadId ? { ...t, ai_summary: aiSummary } : t
      );
      const detail = state.threadDetailsById[threadId];
      const nextDetails = detail
        ? {
            ...state.threadDetailsById,
            [threadId]: { ...detail, ai_summary: aiSummary },
          }
        : state.threadDetailsById;

      return { threads: nextThreads, threadDetailsById: nextDetails };
    }),

  setCounts: (counts) => set({ counts }),

  setPreferences: (patch) =>
    set((state) => ({
      preferences: {
        ...state.preferences,
        ...patch,
      },
    })),

  setPreferencesLoaded: (preferencesLoaded) => set({ preferencesLoaded }),
  setSseStatus: (sseStatus) => set({ sseStatus }),

  openComposer: (options = {}) =>
    set({
      composer: {
        ...options,
        isOpen: true,
        mode: options.mode ?? "new",
      },
    }),

  closeComposer: () => set({ composer: INITIAL_COMPOSER }),

  setAiConsentModalOpen: (aiConsentModalOpen) => set({ aiConsentModalOpen }),

  applySseEvent: (event) =>
    set((state) => {
      if (event.type === "sync.started" && event.account_id) {
        return {
          accounts: state.accounts.map((acc) =>
            acc.id === event.account_id
              ? { ...acc, status: "syncing", sync_status: "syncing" }
              : acc
          ),
        };
      }

      if (event.type === "sync.completed" && event.account_id) {
        return {
          accounts: state.accounts.map((acc) =>
            acc.id === event.account_id
              ? {
                  ...acc,
                  status: "connected",
                  sync_status: "idle",
                  last_synced_at: event.timestamp ?? new Date().toISOString(),
                  error_message: null,
                }
              : acc
          ),
        };
      }

      if (event.type === "sync.error" && event.account_id) {
        const msg =
          typeof event.data?.message === "string"
            ? event.data.message
            : "Sync error";
        return {
          accounts: state.accounts.map((acc) =>
            acc.id === event.account_id
              ? {
                  ...acc,
                  status: "error",
                  sync_status: "error",
                  error_message: msg,
                }
              : acc
          ),
        };
      }

      if (
        event.type === "classification.updated" &&
        event.thread_id &&
        event.data?.classification
      ) {
        const classification = event.data.classification as MailClassification;
        const nextThreads = state.threads.map((t) =>
          t.id === event.thread_id ? { ...t, classification } : t
        );
        const detail = state.threadDetailsById[event.thread_id];
        const nextDetails = detail
          ? {
              ...state.threadDetailsById,
              [event.thread_id]: { ...detail, classification },
            }
          : state.threadDetailsById;

        return { threads: nextThreads, threadDetailsById: nextDetails };
      }

      return state;
    }),

  reset: () => {
    clearAllClientCaches();
    set({
      accounts: [],
      accountsLoading: false,
      activeAccountId: "all",
      activeFolder: "inbox",
      activeCategory: "All",
      searchQuery: "",
      unreadOnly: false,
      sortOrder: "default",
      threads: [],
      threadsLoading: false,
      threadsError: null,
      nextCursor: null,
      selectedThreadId: null,
      selectedThreadIds: [],
      threadDetailsById: {},
      threadDetailLoading: false,
      threadDetailError: null,
      counts: INITIAL_COUNTS,
      preferences: {
        ...DEFAULT_MAIL_PREFERENCES,
        timezone: getBrowserTimezone(),
      },
      preferencesLoaded: false,
      sseStatus: "disconnected",
      composer: INITIAL_COMPOSER,
      aiConsentModalOpen: false,
    });
  },
}));
