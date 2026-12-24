import { Feedback } from "@/components/layout/mvp-ui";
import { Button } from "@/components/ui/button";
import { UNCERTAIN_MESSAGE } from "@/lib/use-uncertain-mutation";

// Error tegas tampil apa adanya; hasil belum pasti menawarkan retry
// permintaan asli, bukan kiriman baru.
export function UncertainFeedback({ error, busy, retryOnly, onRetry }: {
  error: unknown;
  busy?: boolean;
  retryOnly: boolean;
  onRetry: () => void;
}) {
  if (busy) return <Feedback error={null} pending />;
  if (!error) return null;
  if (!retryOnly) return <Feedback error={error} />;
  return <div className="grid gap-2 rounded-search bg-destructive/10 p-3 text-sm text-destructive">
    <p role="alert">{UNCERTAIN_MESSAGE}</p>
    <Button type="button" variant="secondary" className="h-11 justify-self-start rounded-full px-4"
      onClick={onRetry}>
      Coba lagi
    </Button>
  </div>;
}
