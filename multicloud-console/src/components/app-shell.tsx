"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { apiFetch, hardNavigate } from "@/lib/client-api";
import {
  IconBell,
  IconCloud,
  IconCost,
  IconDashboard,
  IconFolder,
  IconLogout,
  IconMenu,
  IconRefresh,
  IconServer,
  IconSettings,
  IconShield,
  IconUsers,
  IconWallet,
} from "./icons";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number;
}

export interface ShellProps {
  user: { name: string; email: string; roleLabel: string };
  isAdmin: boolean;
  openAlerts: number;
  workerOnline: boolean;
  children: React.ReactNode;
}

export function AppShell({ user, isAdmin, openAlerts, workerOnline, children }: ShellProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  const sections: { title?: string; items: NavItem[] }[] = [
    {
      items: [
        { href: "/", label: "대시보드", icon: IconDashboard },
        { href: "/inventory", label: "인벤토리", icon: IconServer },
        { href: "/costs", label: "비용 분석", icon: IconCost },
        { href: "/budgets", label: "예산", icon: IconWallet },
        { href: "/alerts", label: "알림", icon: IconBell, badge: openAlerts },
      ],
    },
    {
      title: "구성",
      items: [
        { href: "/accounts", label: "클라우드 계정", icon: IconCloud },
        { href: "/projects", label: "프로젝트", icon: IconFolder },
        { href: "/jobs", label: "수집 작업", icon: IconRefresh },
      ],
    },
    ...(isAdmin
      ? [
          {
            title: "관리",
            items: [
              { href: "/users", label: "사용자", icon: IconUsers },
              { href: "/audit", label: "감사 로그", icon: IconShield },
            ],
          },
        ]
      : []),
    { items: [{ href: "/settings", label: "설정", icon: IconSettings }] },
  ];

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

  async function logout() {
    await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    hardNavigate("/login");
  }

  const nav = (
    <nav className="flex h-full flex-col">
      <Link href="/" className="flex items-center gap-2.5 px-5 py-5" onClick={() => setOpen(false)}>
        <span className="flex items-end gap-0.5" aria-hidden="true">
          <span className="block h-3 w-1.5 rounded-sm bg-[#f47230]" />
          <span className="block h-4.5 w-1.5 rounded-sm bg-[#257de0]" />
          <span className="block h-3.5 w-1.5 rounded-sm bg-[#00b894]" />
        </span>
        <span className="text-[15px] font-semibold tracking-tight text-white">멀티클라우드 콘솔</span>
      </Link>
      <div className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        {sections.map((s, i) => (
          <div key={i}>
            {s.title && <div className="px-3 pb-1.5 text-[11px] font-medium tracking-wide text-slate-400 uppercase">{s.title}</div>}
            <ul className="space-y-0.5">
              {s.items.map((item) => {
                const active = isActive(item.href);
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={() => setOpen(false)}
                      aria-current={active ? "page" : undefined}
                      className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
                        active ? "bg-white/10 font-medium text-white" : "text-slate-300 hover:bg-white/5 hover:text-white"
                      }`}
                    >
                      <Icon className="size-[18px]" />
                      <span className="flex-1">{item.label}</span>
                      {item.badge ? (
                        <span className="rounded-full bg-red-500 px-1.5 py-px text-[11px] font-semibold text-white tabular">{item.badge > 99 ? "99+" : item.badge}</span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-white/10 px-5 py-4">
        <div className="flex items-center gap-2 text-xs text-slate-300" title="수집 worker 상태">
          <span className={`size-2 rounded-full ${workerOnline ? "bg-emerald-400" : "bg-red-400"}`} aria-hidden="true" />
          수집 worker {workerOnline ? "실행 중" : "중지됨"}
        </div>
      </div>
    </nav>
  );

  return (
    <div className="min-h-dvh lg:pl-60">
      {/* 데스크톱 사이드바 */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 bg-slate-900 lg:block">{nav}</aside>
      {/* 모바일 사이드바 */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button type="button" className="absolute inset-0 bg-slate-900/50" aria-label="메뉴 닫기" onClick={() => setOpen(false)} />
          <aside className="animate-fade-in absolute inset-y-0 left-0 w-64 bg-slate-900">{nav}</aside>
        </div>
      )}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-black/10 bg-white/90 px-4 backdrop-blur lg:px-8">
        <button type="button" className="btn-ghost -ml-2 px-2 lg:hidden" onClick={() => setOpen(true)} aria-label="메뉴 열기">
          <IconMenu />
        </button>
        <div className="flex-1" />
        {!workerOnline && (
          <Link href="/settings" className="hidden items-center gap-1.5 rounded-full bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 sm:flex">
            <span className="size-1.5 rounded-full bg-red-500" aria-hidden="true" />
            수집 worker 중지됨
          </Link>
        )}
        <div className="text-right leading-tight">
          <div className="text-sm font-medium text-ink">{user.name}</div>
          <div className="text-xs text-ink-2">{user.roleLabel}</div>
        </div>
        <button type="button" className="btn-ghost px-2" onClick={logout} aria-label="로그아웃" title="로그아웃">
          <IconLogout />
        </button>
      </header>
      <main className="mx-auto max-w-[1440px] px-4 py-6 lg:px-8">{children}</main>
    </div>
  );
}
