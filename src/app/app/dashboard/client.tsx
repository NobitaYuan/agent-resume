import { useState } from "react";
import { ArrowUpRight, Bot } from "lucide-react";
import { AgentSettings } from "./AgentSettings";
import {
  IconResumes,
  IconTemplates,
  IconSettings,
  IconAI,
  IconInterview,
} from "@/components/shared/icons/SidebarIcons";
import { usePathname, useRouter } from "@/lib/navigation";
import { isDesktopApp } from "@/lib/desktop";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger
} from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "@/components/ui/tooltip";
import Logo from "@/components/shared/Logo";
import { useLocale, useTranslations } from "@/i18n/compat/client";

interface MenuItem {
  title: string;
  url?: string;
  href?: string;
  icon: typeof IconResumes;
  badge?: string;
  external?: boolean;
  items?: { title: string; href: string }[];
}

const DashboardLayout = ({ children }: { children: React.ReactNode }) => {
  const t = useTranslations("dashboard");
  const locale = useLocale();
  const desktop = isDesktopApp();
  const agentSettings = locale === "zh" ? "Agent 设置" : "Agent settings";
  const sidebarItems: MenuItem[] = [
    {
      title: t("sidebar.resumes"),
      url: "/app/dashboard/resumes",
      icon: IconResumes,
    },
    {
      title: t("sidebar.templates"),
      url: "/app/dashboard/templates",
      icon: IconTemplates,
    },
    ...(!desktop
      ? [
          {
            title: t("sidebar.ai"),
            url: "/app/dashboard/ai",
            icon: IconAI,
          },
        ]
      : []),
    {
      title: t("sidebar.settings"),
      url: "/app/dashboard/settings",
      icon: IconSettings,
    },
    ...(!desktop && locale === "zh"
      ? [
          {
            title: "AI 面试助手",
            url: "/zh/offerin",
            icon: IconInterview,
            external: true,
          },
        ]
      : []),
  ];

  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(true);
  const [collapsible, setCollapsible] = useState<"offcanvas" | "icon" | "none">(
    "icon"
  );

  const handleItemClick = (item: MenuItem) => {
    if (item.items) {

    } else if (item.external) {
      window.open(item.url || item.href || "/", "_blank", "noopener,noreferrer");
    } else {
      router.push(item.url || item.href || "/");
    }
  };

  const isItemActive = (item: MenuItem) => {
    if (item.items) {
      return item.items.some((subItem) => pathname === subItem.href);
    }
    return item.url === pathname || item.href === pathname;
  };

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <SidebarProvider className="min-h-0" open={open} onOpenChange={setOpen}>
        <Sidebar
          collapsible={collapsible}
          className="border-r border-border/40 bg-card/50 backdrop-blur-xl"
        >
          <SidebarHeader className="h-16 flex items-center justify-center border-b border-border/40">
            <div
              className="w-full cursor-pointer justify-center flex items-center"
              onClick={() => router.push(desktop ? "/app/dashboard/resumes" : `/${locale}`)}
            >
              <Logo
                className=" hover:opacity-80 transition-opacity"
                size={48}
              />
              {open && (
                <span className="font-bold text-lg tracking-tight">
                  {desktop ? "AgentResume" : t("sidebar.appName")}
                </span>
              )}
            </div>
          </SidebarHeader>
          <SidebarContent className="px-3 py-4">
            <SidebarGroup>
              <SidebarGroupContent>
                <SidebarMenu className="space-y-1">
                  {sidebarItems.map((item) => {
                    const active = isItemActive(item);
                    return (
                      <TooltipProvider delayDuration={0} key={item.title}>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <SidebarMenuItem key={item.title}>
                              <SidebarMenuButton
                                asChild
                                isActive={active}
                                className={`w-full transition-colors duration-200 h-12 mb-1 [&>svg]:size-5 ${active
                                  ? "bg-primary/10 text-primary font-medium hover:bg-primary/20 hover:text-primary"
                                  : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                                  }`}
                              >
                                <div
                                  className="flex items-center gap-3 px-2 cursor-pointer w-full"
                                  onClick={() => handleItemClick(item)}
                                >
                                  <item.icon />
                                  {open && (
                                    <span className="flex-1 text-sm truncate">
                                      {item.title}
                                    </span>
                                  )}
                                  {item.external && open && (
                                    <ArrowUpRight className="size-3.5 text-muted-foreground/60 shrink-0" />
                                  )}
                                </div>
                              </SidebarMenuButton>
                              {item.items && open && (
                                <div className="ml-9 mt-1 space-y-1 border-l-2 border-muted pl-2">
                                  {item.items.map((subItem) => (
                                    <div
                                      key={subItem.href}
                                      className={`cursor-pointer px-3 py-2 rounded-md text-sm transition-colors ${pathname === subItem.href
                                        ? "text-primary font-medium bg-primary/10"
                                        : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                                        }`}
                                      onClick={() => router.push(subItem.href)}
                                    >
                                      {subItem.title}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </SidebarMenuItem>
                          </TooltipTrigger>
                          {!open && (
                            <TooltipContent side="right" className="font-medium">
                              {item.title}
                            </TooltipContent>
                          )}
                        </Tooltip>
                      </TooltipProvider>
                    );
                  })}
                  {desktop && (
                    <SidebarMenuItem>
                      <AgentSettings>
                        <SidebarMenuButton asChild className="mb-1 h-12 gap-3 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground [&>svg]:size-5">
                          <button type="button" aria-label={agentSettings} title={open ? undefined : agentSettings}>
                            <Bot strokeWidth={1.75} />
                            {open && <span className="truncate text-sm">{agentSettings}</span>}
                          </button>
                        </SidebarMenuButton>
                      </AgentSettings>
                    </SidebarMenuItem>
                  )}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter />
        </Sidebar>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="shrink-0 p-2">
            <SidebarTrigger />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </main>
      </SidebarProvider>
    </div>
  );
};

export default DashboardLayout;
