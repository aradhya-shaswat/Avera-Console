"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Heart,
  Moon,
  Zap,
  Activity,
  Bluetooth,
} from "lucide-react";
import { cn } from "@/lib/utils";

const mobileNavItems = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/vitals", label: "Vitals", icon: Activity },
  { href: "/recovery", label: "Recovery", icon: Heart },
  { href: "/sleep", label: "Sleep", icon: Moon },
  { href: "/activity", label: "Activity", icon: Zap },
  { href: "/devices", label: "Devices", icon: Bluetooth },
];

export function MobileNav() {
  const pathname = usePathname();

  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-surface/95 backdrop-blur-md border-t border-border-subtle flex items-center justify-around px-2 h-14 pb-[env(safe-area-inset-bottom)] select-none"
      aria-label="Mobile Navigation"
    >
      {mobileNavItems.map(({ href, label, icon: Icon }) => {
        const isActive = href === "/" ? pathname === "/" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            prefetch={true}
            className={cn(
              "flex items-center justify-center flex-1 h-full rounded-lg transition-colors touch-manipulation",
              isActive
                ? "text-foreground"
                : "text-muted/50 hover:text-foreground/80 active:text-foreground"
            )}
            aria-label={label}
            title={label}
          >
            <Icon
              className={cn(
                "h-5 w-5 transition-transform",
                isActive ? "stroke-[2.25px] scale-110 text-foreground" : "stroke-[1.5px]"
              )}
            />
          </Link>
        );
      })}
    </nav>
  );
}
