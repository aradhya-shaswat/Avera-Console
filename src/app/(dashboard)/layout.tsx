import { Sidebar } from "@/components/layout/sidebar";
import { MobileHeader } from "@/components/layout/mobile-header";
import { MobileNav } from "@/components/layout/mobile-nav";
import { AuthGuard } from "@/components/auth/auth-guard";
import { SyncProvider } from "@/components/sync/sync-provider";
import { RouteWarmer } from "@/components/layout/route-warmer";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AuthGuard>
      <SyncProvider>
        <RouteWarmer />
        <div className="flex h-[100dvh] w-screen overflow-hidden bg-background">
          <Sidebar />
          <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden">
            <MobileHeader />
            <main className="flex-1 overflow-y-auto md:overflow-hidden min-h-0">
              {children}
            </main>
            <MobileNav />
          </div>
        </div>
      </SyncProvider>
    </AuthGuard>
  );
}
