import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { generateRequestKey, isInventoryConflict, isUncertainMutationError } from "../api/inventory.ts";
import { getDeviceId } from "./device-id.ts";
import {
  markPendingActive, markPendingUncertain, removePendingMutation, savePendingMutation,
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

export interface PersistDescriptor {
  scope: string;
  label: string;
  path: string;
  method: "POST";
  body: unknown;
}

// Mutasi berkunci idempotensi dengan snapshot payload+kunci asli.
// Timeout/putus bukan bukti gagal: hanya retry payload yang sama yang aman.
export function useUncertainMutation<TPayload, TResult>(options: {
  mutationFn: (request: UncertainRequest<TPayload>) => Promise<TResult>;
  onSuccess?: (result: TResult, payload: TPayload) => void | Promise<void>;
  invalidate?: QueryKey[];
  persist?: (request: UncertainRequest<TPayload>) => PersistDescriptor | undefined;
}) {
  const sending = useRef(false);
  const queryClient = useQueryClient();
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
  const retryOnly = isUncertainMutationError(mutation.error);
  const busy = mutation.isPending;
  function submit(request: UncertainRequest<TPayload>) {
    if (sending.current) return;
    sending.current = true;
    const descriptor = options.persist?.(request);
    if (descriptor) {
      savePendingMutation({
        ...descriptor,
        key: request.key,
        deviceId: getDeviceId(),
        createdAt: Date.now(),
      });
    }
    markPendingActive(request.key, true);
    mutation.mutate(request);
  }
  return {
    send(payload: TPayload) {
      if (retryOnly) return;
      submit({ payload, key: generateRequestKey() });
    },
    retry() {
      if (retryOnly && mutation.variables) submit(mutation.variables);
    },
    busy,
    retryOnly,
    // Input dan aksi lain dikunci selama hasil belum pasti.
    locked: busy || retryOnly,
    error: mutation.error,
    reset() {
      if (!retryOnly) mutation.reset();
    },
  };
}

export type UncertainMutation<TPayload, TResult> = ReturnType<typeof useUncertainMutation<TPayload, TResult>>;

// Snapshot retry hidup di komponen anak (kartu, formulir, panel). Anak
// melaporkan kuncinya ke induk, lalu induk mengunci tab/filter/rekap yang
// bisa melepas anak itu sebelum hasil kiriman diketahui. Tanpa ini tombol
// Coba lagi ikut hilang dan pengguna tergoda mencatat ulang.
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

// Laporkan kunci milik sendiri saja, bukan kunci gabungan dari induk,
// agar tidak saling mengunci selamanya. Lepas laporan saat komponen
// benar-benar dilepas (mis. keluar layar setelah konfirmasi buang draft)
// supaya induk tidak terkunci oleh komponen yang sudah tidak ada.
export function useReportUncertainLock(
  source: string, locked: boolean, onLockedChange?: UncertainLockReporter,
) {
  useEffect(() => {
    if (!onLockedChange) return;
    onLockedChange(source, locked);
    return () => onLockedChange(source, false);
  }, [source, locked, onLockedChange]);
}

// Kiriman baru ditahan selama hasil belum pasti (retry payload asli) dan
// selama konflik 409 belum ditinjau ulang: revisi/total di formulir sudah
// basi, jadi kiriman berikutnya wajib menunggu reset + data terbaru.
export function sendBlockedUntilReview(error: unknown): boolean {
  return isUncertainMutationError(error) || isInventoryConflict(error);
}
