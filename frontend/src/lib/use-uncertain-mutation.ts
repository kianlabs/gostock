import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { generateRequestKey, isInventoryConflict, isUncertainMutationError } from "../api/inventory.ts";
import {
  hasBlockingPendingMutation, markPendingActive, markPendingUncertain,
  PENDING_BLOCKED_MESSAGE, removePendingMutation, savePendingMutation,
  subscribePendingMutations, subscribePendingResolved,
} from "./uncertain-storage.ts";

export const UNCERTAIN_MESSAGE =
  "Hasil belum terkonfirmasi. Jangan ubah isian atau mencatat ulang; tekan Coba lagi agar permintaan yang sama dikirim ulang.";

export interface UncertainRequest<TPayload> {
  payload: TPayload;
  key: string;
}

// Mesin keadaan murni agar aturan retry bisa diuji tanpa layar:
// pending/retryOnly mengunci kiriman baru, error tegas membuang snapshot
// (kiriman berikut berkunci baru), sukses membuang snapshot.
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
// dan metadata opaq di localStorage (EXT006/PRIV/STORAGE/UX).
export function useUncertainMutation<TPayload, TResult>(options: {
  mutationFn: (request: UncertainRequest<TPayload>) => Promise<TResult>;
  onSuccess?: (result: TResult, payload: TPayload) => void | Promise<void>;
  invalidate?: QueryKey[];
  persist?: (request: UncertainRequest<TPayload>) => PersistDescriptor | undefined;
}) {
  const sending = useRef(false);
  const [preSendError, setPreSendError] = useState<Error>();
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
      if (descriptor) removePendingMutation(descriptor.scope, request.key);
      if (options.invalidate?.length) {
        await Promise.all(options.invalidate.map((queryKey) =>
          queryClient.invalidateQueries({ queryKey })));
      }
      await options.onSuccess?.(result, request.payload);
    },
    onError: (error, request) => {
      const descriptor = options.persist?.(request);
      if (!descriptor) return;
      if (isUncertainMutationError(error)) markPendingUncertain(request.key);
      else removePendingMutation(descriptor.scope, request.key);
    },
    onSettled: (_data, _error, request) => {
      sending.current = false;
      markPendingActive(request.key, false);
    },
  });

  // EXT006-UX: jika banner global sudah merekonsiliasi operasi ini, reset
  // hook yang masih terpasang agar layar tidak terkunci selamanya.
  const activeOpKey = mutation.variables?.key;
  useEffect(() => {
    if (!activeOpKey) return;
    return subscribePendingResolved((resolvedKey) => {
      if (resolvedKey === activeOpKey) {
        sending.current = false;
        setPreSendError(undefined);
        mutation.reset();
      }
    });
  }, [activeOpKey, mutation]);

  const retryOnly = isUncertainMutationError(mutation.error);
  const busy = mutation.isPending;
  const blockedByPending = !busy && !retryOnly && hasDurablePending;

  function submit(request: UncertainRequest<TPayload>, isRetry: boolean) {
    if (sending.current) return;
    if (!isRetry && options.persist?.(request) && hasBlockingPendingMutation()) {
      setPreSendError(new Error(PENDING_BLOCKED_MESSAGE));
      return;
    }
    const descriptor = options.persist?.(request);
    if (descriptor && !isRetry) {
      const saved = savePendingMutation({
        opId: request.key,
        scope: descriptor.scope,
        kindLabel: descriptor.kindLabel,
      });
      if (!saved.ok) {
        // EXT006-STORAGE: fail-safe — jangan kirim mutasi finansial bila
        // penanda pemulihan tidak dapat disimpan secara durable.
        setPreSendError(new Error(saved.error));
        return;
      }
    }
    setPreSendError(undefined);
    sending.current = true;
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
    // Input dan aksi lain dikunci selama hasil belum pasti atau ada operasi
    // durable yang belum direkonsiliasi (reload, new mount, tab lain).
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
