import { useEffect } from "react";
import { isDesktopApp } from "@/lib/desktop";

export function ReactGrab() {
  useEffect(() => {
    if (import.meta.env.DEV && !isDesktopApp()) {
      void import("react-grab");
    }
  }, []);

  return null;
}
