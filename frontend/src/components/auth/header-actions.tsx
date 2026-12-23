import { AdminMenu } from "./admin-menu";
import { NotificationBell } from "./notification-bell";

// Dipakai header mobile dan sidebar desktop agar posisinya konsisten.
export function HeaderActions() {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <NotificationBell />
      <AdminMenu />
    </div>
  );
}
