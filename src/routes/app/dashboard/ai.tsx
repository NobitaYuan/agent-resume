import { createFileRoute, redirect } from "@tanstack/react-router";
import { isDesktopApp } from "@/lib/desktop";
import { AI_PROVIDERS } from "@/config/ai-models";
import AISettingsPage from "@/app/app/dashboard/ai/page";

export const Route = createFileRoute("/app/dashboard/ai")({
  beforeLoad: () => {
    if (isDesktopApp()) {
      throw redirect({ to: "/app/dashboard/resumes", replace: true });
    }
  },
  validateSearch: (search: Record<string, unknown>) => ({
    provider: AI_PROVIDERS.find((provider) => provider === search.provider),
  }),
  component: AISettingsPage
});
