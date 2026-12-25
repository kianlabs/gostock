import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { generateRequestKey, isInventoryConflict, isUncertainMutationError } from "../api/inventory.ts";
import {
  hasBlockingPendingMutation, markPendingActive, markPendingUncertain,
  changePendingStorage, removePendingMutation, reservePendingMutation,
  subscribePendingMutations, subscribePendingResolved,
} from "./uncertain-storage.ts";

export const UNCERTAIN_MESSAGE =
  "Hasil belum terkonfirmasi. Jangan ubah isian atau mencatat ulang; tekan Coba lagi atau Periksa status server di banner pemulihan.";

export interface UncertainRequest<TPayload> {
  payload: TPayload;
  key: string;
}

export type UncertainPhase = "idle" | "pending" | "retryOnly" | "failed";
export interface UncertainState<TPayload> {
  phase: UncertainPhase;
  request?: UncertainRequest<TPayload>;
}

export function uncertainSend<TPayload>(
  state: UncertainState<TPayload>, payload: TPayload, key: string,
): UncertainState<TPayload> {
  if (state.phase === "pending" || state.phase === "retryOnly") return state;
  return { phase: "pending", request: { payload, key } };
}

export function uncertainRetry<TPayload>(state: UncertainState<TPayload>): UncertainState<TPayload> {
  if (state.phase !== "retryOnly" || !state.request) return state;
  return { phase: "pending", request: state.request };
}

export function uncertainSettle<TPayload>(
  state: UncertainState<TPayload>, error?: unknown,
): UncertainState<TPayload> {
  if (!error) return { phase: "idle" };
  if (isUncertainMutationError(error)) return { phase: "retryOnly", request: state.request };
  return { phase: "failed" };
}

// Hanya metadata opaq tanpa payload pribadi (EXT006-PRIV).
export interface PersistDescriptor {
  scope: string;
  kindLabel: string;
}

// Mutasi berkunci idempotensi dengan snapshot payload+kunci asli di memori
// dan metadata opaq di localStorage (EXT006-A/B/C/PRIV/STORAGE/UX).
export function useUncertainMutation<TPayload, TResult>(options: {
  mutationFn: (request: UncertainRequest<TPayload>) => Promise<TResult>;
  onSuccess?: (result: TResult, payload: TPayload) => void | Promise<void>;
  // EXT006-B: dijalankan saat rekonsiliasi global mengonfirmasi operasi
  // yang dikirim layar ini sudah COMMIT di server (tanpa reload). Draft
  // wajib dibersihkan / diterminalkan agar tidak terkirim ulang sebagai baru.
  onRecoveredCommit?: () => void | Promise<void>;
  invalidate?: QueryKey[];
  persist?: (request: UncertainRequest<TPayload>) => PersistDescriptor | undefined;
}) {
  const sending = useRef(false);
  const activeRequest = useRef<string | undefined>(undefined);
  const reconciledInFlight = useRef(new Set<string>());
  const [reserving, setReserving] = useState(false);
  const [preSendError, setPreSendError] = useState<Error>();
  const onRecoveredCommitRef = useRef(options.onRecoveredCommit);
  const invalidateRef = useRef(options.invalidate);
  useEffect(() => {
    onRecoveredCommitRef.current = options.onRecoveredCommit;
    invalidateRef.current = options.invalidate;
  });
  const queryClient = useQueryClient();
  const hasDurablePending = useSyncExternalStore(
    subscribePendingMutations,
    () => hasBlockingPendingMutation(),
    () => false,
  );
  const mutation = useMutation({
    mutationFn: options.mutationFn,
    retry: false,
    networkMode: "always",
    onSuccess: async (result, request) => {
      const descriptor = options.persist?.(request);
      if (descriptor) await changePendingStorage(() => removePendingMutation(descriptor.scope, request.key));
      if (reconciledInFlight.current.has(request.key)) return;
      if (options.invalidate?.length) {
        await Promise.all(options.invalidate.map((queryKey) =>
          queryClient.invalidateQueries({ queryKey })));
      }
      await options.onSuccess?.(result, request.payload);
    },
    onError: async (error, request) => {
      const descriptor = options.persist?.(request);
      if (!descriptor || reconciledInFlight.current.has(request.key)) return;
      await changePendingStorage(() => {
        if (isUncertainMutationError(error)) markPendingUncertain(request.key);
        else removePendingMutation(descriptor.scope, request.key);
      });
    },
    onSettled: (_data, _error, request) => {
      if (activeRequest.current === request.key) {
        sending.current = false;
        activeRequest.current = undefined;
      }
      reconciledInFlight.current.delete(request.key);
      markPendingActive(request.key, false);
    },
  });

  // EXT006-B & EXT006-UX: saat banner global menyelesaikan operasi ini secara
  // terminal (committed atau aborted), reset kunci lokal. Jika committed,
  // jalankan cleanup draft ekuivalen dengan submit normal; jika aborted,
  // pertahankan draft agar pengguna dapat mengirim ulang secara sadar.
  const mutationRef = useRef(mutation);
  useEffect(() => { mutationRef.current = mutation; });
  useEffect(() => {
    return subscribePendingResolved(({ opId, outcome }) => {
      const current = mutationRef.current;
      if (opId !== current.variables?.key) return;
      if (current.isPending) reconciledInFlight.current.add(opId);
      activeRequest.current = undefined;
      sending.current = false;
      setPreSendError(undefined);
      current.reset();
      if (outcome === "committed") {
        if (invalidateRef.current?.length) {
          void Promise.all(invalidateRef.current.map((queryKey) =>
            queryClient.invalidateQueries({ queryKey })));
        }
        void onRecoveredCommitRef.current?.();
      }
    });
  }, [queryClient]);

  const retryOnly = isUncertainMutationError(mutation.error);
  const busy = mutation.isPending || reserving;
  const blockedByPending = !busy && !retryOnly && hasDurablePending;

  async function submit(request: UncertainRequest<TPayload>, isRetry: boolean) {
    if (sending.current) return;
    sending.current = true;
    const descriptor = options.persist?.(request);
    if (descriptor && !isRetry) {
      setReserving(true);
      const saved = await reservePendingMutation({
        opId: request.key,
        scope: descriptor.scope,
        kindLabel: descriptor.kindLabel,
      });
      setReserving(false);
      if (!saved.ok) {
        sending.current = false;
        setPreSendError(new Error(saved.error));
        return;
      }
    }
    setPreSendError(undefined);
    activeRequest.current = request.key;
    markPendingActive(request.key, true);
    mutation.mutate(request);
  }
  return {
    send(payload: TPayload) {
      if (retryOnly) return;
      submit({ payload, key: generateRequestKey() }, false);
    },
    retry() {
      if (retryOnly && mutation.variables) submit(mutation.variables, true);
    },
    busy,
    retryOnly,
    blockedByPending,
    locked: busy || retryOnly || blockedByPending,
    error: preSendError ?? mutation.error,
    reset() {
      if (!retryOnly) {
        setPreSendError(undefined);
        mutation.reset();
      }
    },
  };
}

export type UncertainMutation<TPayload, TResult> = ReturnType<typeof useUncertainMutation<TPayload, TResult>>;

export type UncertainLockReporter = (source: string, locked: boolean) => void;

export function updateUncertainLocks(
  locks: ReadonlySet<string>, source: string, locked: boolean,
): ReadonlySet<string> {
  if (locks.has(source) === locked) return locks;
  const next = new Set(locks);
  if (locked) next.add(source);
  else next.delete(source);
  return next;
}

export function useReportUncertainLock(
  source: string, locked: boolean, onLockedChange?: UncertainLockReporter,
) {
  useEffect(() => {
    if (!onLockedChange) return;
    onLockedChange(source, locked);
    return () => onLockedChange(source, false);
  }, [source, locked, onLockedChange]);
}

export function sendBlockedUntilReview(error: unknown): boolean {
  return isUncertainMutationError(error) || isInventoryConflict(error);
}
