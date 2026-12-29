export interface DesktopPdf {
  title: string;
  content: string;
  styles: string;
  margin: number;
}

export interface DesktopBridge {
  exportPdf(payload: DesktopPdf): Promise<"saved" | "cancelled">;
}
