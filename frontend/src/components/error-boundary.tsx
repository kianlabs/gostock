import { Component, type ReactNode } from "react";

export class ErrorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;

    return (
      <main className="mx-auto max-w-md px-5 pt-[max(32px,env(safe-area-inset-top))]">
        <h1 role="alert" className="text-xl font-semibold">Halaman tidak dapat ditampilkan</h1>
        <p className="my-4">
          Muat ulang aplikasi. Jika tadi sedang menyimpan, periksa hasilnya sebelum mengulang transaksi.
        </p>
        <button type="button" className="min-h-11 rounded-full bg-primary px-5 text-primary-foreground"
          onClick={() => window.location.reload()}>
          Muat ulang
        </button>
      </main>
    );
  }
}
