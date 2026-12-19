import { createContext } from "react";

export const AdminContext = createContext<{
  openPINChange: () => void;
  endLocalSession: (reason: "locked" | "logout" | "expired") => void;
} | null>(null);
