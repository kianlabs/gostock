import { Button } from "@/components/ui/button";
import "./splash-screen.css";

type SplashScreenProps = {
  error?: boolean;
  onRetry?: () => void;
};

export function SplashScreen({ error = false, onRetry }: SplashScreenProps) {
  return (
    <main className="obsidian-splash" aria-label="GoStock Dans Label" aria-busy={!error}>
      <div className="obsidian-splash-spacer" aria-hidden="true" />
      <div className="obsidian-splash-brand">
        <h1 className="obsidian-splash-wordmark">gostock.</h1>
        <p className="obsidian-splash-label">DANS LABEL</p>
      </div>
      <div className="obsidian-splash-footer">
        {error ? (
          <>
            <p role="alert" className="obsidian-splash-tagline text-destructive">
              Koneksi ke GoStock belum berhasil. Periksa jaringan lalu coba lagi.
            </p>
            {onRetry && (
              <Button
                type="button"
                className="h-[52px] w-full rounded-[14px] text-[15px] font-semibold"
                onClick={onRetry}
              >
                Coba lagi
              </Button>
            )}
          </>
        ) : (
          <>
            <p className="obsidian-splash-tagline">
              Kelola stok, pesanan, dan operasional toko dalam satu tempat.
            </p>
            <span className="sr-only" role="status">Memeriksa sesi GoStock…</span>
          </>
        )}
      </div>
    </main>
  );
}
