import { useRef, useState } from "react";
import { toast } from "sonner";
import { useLocale } from "@/i18n/compat/client";
import { useRouter } from "@/lib/navigation";

// Folder dialogs and disk writes can outlive a click. Only navigate once the
// main process has returned the binding ID for the completed operation.
export function useDesktopAction() {
  const router = useRouter();
  const locale = useLocale();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>, errorTitle?: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      const message = error instanceof Error ? error.message :
        locale === "zh" ? "操作失败，请重试" : "Could not complete this action. Please try again.";
      if (errorTitle) toast.error(errorTitle, { description: message });
      else toast.error(message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function edit(id: string) {
    return router.push({ to: "/app/workbench/$id", params: { id } });
  }

  return { busy, run, edit };
}
