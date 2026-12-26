import {
  ChevronRight, ClipboardList, FileText, Handshake, KeyRound, Landmark, LockKeyhole,
  LogOut, MessageCircle, Moon, Phone, Sun, Users, Wallet,
} from "lucide-react";
import { useContext, useRef, useState } from "react";
import { AuthError, endAdminSession } from "@/api/auth";
import { AdminContext } from "@/components/auth/auth-context";
import { NotificationToggle } from "@/components/auth/notification-toggle";
import { useNotificationToggle } from "@/components/auth/use-notification-toggle";
import { AppLayout } from "@/components/layout/app-layout";
import { InsetGroup, SectionLabel, SegmentedControl } from "@/components/layout/inset-ui";
import { ScreenHeader } from "@/components/layout/mvp-ui";
import { useTheme } from "@/lib/theme";
import { confirmDiscardDraft } from "@/lib/use-draft-guard";
import { cn } from "@/lib/utils";

const operationalLinks = [
  { label: "Rekap Harian", detail: "Totalan penjualan & kas ke WA", href: "#/rekap", icon: FileText },
  { label: "Sinergi Toko", detail: "Ambil, retur, setoran & toko", href: "#/sinergi", icon: Handshake },
  { label: "Siapkan Barang", detail: "Stok sendiri & ambil Sinergi", href: "#/siapkan", icon: ClipboardList },
  { label: "Buku Kas", detail: "Pemasukan, pengeluaran & selisih", href: "#/kas", icon: Wallet },
  { label: "Bagikan ke WhatsApp", detail: "Foto stok ready & teks harga", href: "#/bagikan", icon: MessageCircle },
  { label: "Pelanggan", detail: "Daftar pelanggan & riwayat", href: "#/pelanggan", icon: Users },
] as const;

export function MenuScreen() {
  const admin = useContext(AdminContext);
  const [theme, setTheme] = useTheme();
  const notifications = useNotificationToggle();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const sending = useRef(false);

  async function end(action: "lock" | "logout") {
    if (!admin || sending.current || !(await confirmDiscardDraft())) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await endAdminSession(action);
      admin.endLocalSession(action === "lock" ? "locked" : "logout");
    } catch (caught) {
      if (caught instanceof AuthError && caught.code === "session") admin.endLocalSession("expired");
      else setError(caught instanceof Error ? caught.message : "Sesi belum ditutup.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <AppLayout navigation={{ activeTab: "menu" }} mainClassName="md:max-w-3xl xl:max-w-3xl">
      <ScreenHeader title="Menu" subtitle="Dans Label · GoStock" />

      <div className="grid gap-6">
        <section>
          <SectionLabel>Operasional</SectionLabel>
          <InsetGroup as="ul" ariaLabel="Menu operasional">
            {operationalLinks.map(({ label, detail, href, icon: Icon }) => (
              <li key={href}>
                <a
                  href={href}
                  className="app-control flex min-h-[58px] items-center gap-3.5 px-4 py-3 text-left"
                >
                  <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium text-foreground">{label}</span>
                    <span className="block text-[13px] text-muted-foreground">{detail}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                </a>
              </li>
            ))}
          </InsetGroup>
        </section>

        <section>
          <SectionLabel>Pengaturan Toko</SectionLabel>
          <InsetGroup>
            <a
              href="#/rekening"
              className="app-control flex min-h-[56px] items-center gap-3.5 px-4 py-3 text-left"
            >
              <Landmark aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium text-foreground">Rekening pembayaran</span>
                <span className="block text-[13px] text-muted-foreground">Kas tunai &amp; rekening transfer</span>
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            </a>
            <a
              href="#/rekap?atur=wa"
              className="app-control flex min-h-[56px] items-center gap-3.5 px-4 py-3 text-left"
            >
              <Phone aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium text-foreground">Nomor WhatsApp Mamah</span>
                <span className="block text-[13px] text-muted-foreground">Tujuan kirim Rekap Harian</span>
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            </a>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3.5">
                {theme === "dark"
                  ? <Moon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  : <Sun aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />}
                <div className="min-w-0">
                  <p className="text-[15px] font-medium text-foreground">Tampilan</p>
                  <p className="text-[13px] text-muted-foreground">Gelap atau terang</p>
                </div>
              </div>
              <SegmentedControl
                label="Pilih tampilan tema"
                value={theme}
                onChange={setTheme}
                className="w-[140px] shrink-0"
                options={[
                  { id: "dark", label: "Gelap" },
                  { id: "light", label: "Terang" },
                ]}
              />
            </div>
          </InsetGroup>
        </section>

        <section>
          <SectionLabel>Notifikasi &amp; Keamanan</SectionLabel>
          <InsetGroup>
            <NotificationToggle
              embedded
              status={notifications.status}
              serverStatus={notifications.serverStatus}
              busy={notifications.busy}
              testing={notifications.testing}
              message={notifications.message}
              error={notifications.error}
              testMessage={notifications.testMessage}
              testError={notifications.testError}
              onToggle={notifications.toggle}
              onSendTest={notifications.sendTest}
            />
            {admin && (
              <>
                <MenuActionRow
                  label="Ganti PIN"
                  icon={KeyRound}
                  disabled={busy}
                  onClick={() => {
                    void confirmDiscardDraft().then((ok) => { if (ok) admin.openPINChange(); });
                  }}
                />
                <MenuActionRow
                  label="Kunci aplikasi"
                  icon={LockKeyhole}
                  disabled={busy}
                  onClick={() => { void end("lock"); }}
                />
                <MenuActionRow
                  label="Keluar"
                  icon={LogOut}
                  disabled={busy}
                  destructive
                  onClick={() => { void end("logout"); }}
                />
              </>
            )}
          </InsetGroup>
          {error && <p role="alert" className="mt-2 px-1 text-sm text-destructive">{error}</p>}
        </section>
      </div>
    </AppLayout>
  );
}

function MenuActionRow({
  label,
  icon: Icon,
  onClick,
  disabled,
  destructive,
}: {
  label: string;
  icon: typeof KeyRound;
  onClick: () => void;
  disabled: boolean;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "app-control flex min-h-[56px] w-full items-center gap-3.5 px-4 py-3 text-left disabled:opacity-50",
        destructive ? "text-destructive" : "text-foreground",
      )}
    >
      <Icon aria-hidden="true" className={cn("size-5 shrink-0", !destructive && "text-muted-foreground")} strokeWidth={1.75} />
      <span className="flex-1 text-[15px] font-medium">{label}</span>
      {!destructive && <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />}
    </button>
  );
}
