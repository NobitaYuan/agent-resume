import { createFileRoute, Outlet } from "@tanstack/react-router";
import DashboardLayout from "@/app/app/dashboard/client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useLocale } from "@/i18n/compat/client";
import { Button } from "@/components/ui/button";
import { migrateDesktopResumes, startDesktopResumes, useDesktopResumes } from "@/lib/desktopResumes";
import { isDesktopApp } from "@/lib/desktop";
import { preloadRichTextEditor } from "@/lib/loadRichTextEditor";

export const Route = createFileRoute("/app/dashboard")({
  head: () => ({
    meta: [{ name: "robots", content: "noindex,nofollow" }]
  }),
  ssr: false,
  loader: () => startDesktopResumes(),
  component: DashboardRouteLayout
});

function DashboardRouteLayout() {
  useEffect(() => {
    preloadRichTextEditor();
  }, []);

  return (
    <DashboardLayout>
      {isDesktopApp() && <LegacyResumes />}
      <Outlet />
    </DashboardLayout>
  );
}

function LegacyResumes() {
  const zh = useLocale() === "zh";
  const { legacyCount, error } = useDesktopResumes();
  const [busy, setBusy] = useState(false);
  if (error) return <p role="alert" className="mx-6 text-destructive">{error}</p>;
  if (!legacyCount) return null;
  return (
    <div className="mx-6 flex items-center justify-between gap-4 rounded-lg border bg-card px-4 py-3 text-sm">
      <span>{zh
        ? `旧版中有 ${legacyCount} 份简历。迁移到 ~/AgentResume/ 后可直接编辑文件，旧版数据会保留。`
        : `Copy ${legacyCount} older resumes to ~/AgentResume/ to edit them as files. The originals will be kept.`}</span>
      <Button size="sm" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await migrateDesktopResumes(); }
        catch (error) { toast.error((error as Error).message); }
        finally { setBusy(false); }
      }}>{zh ? "迁移简历" : "Migrate resumes"}</Button>
    </div>
  );
}
