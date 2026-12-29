import type { DesktopBridge, DesktopPdf } from "../../desktop/bridge.cjs";

declare global {
  interface Window {
    agentResume?: DesktopBridge;
  }
}

export function isDesktopApp(): boolean {
  return typeof window !== "undefined" && Boolean(window.agentResume);
}

export function exportDesktopPdf(payload: DesktopPdf) {
  if (!window.agentResume) throw new Error("Desktop PDF export unavailable");
  return window.agentResume.exportPdf(payload);
}
