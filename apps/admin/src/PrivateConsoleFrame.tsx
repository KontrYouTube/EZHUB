/** EZHUB adaptation of Shadcn Dashboard's FullLayout and vertical Sidebar (MIT). */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { DownloadIcon, EllipsisIcon, LogOutIcon, MessageSquareIcon } from 'lucide-react';
import { useInstall } from '@/pwa';
import { AudioUnlockChip, CallsBell, CallsRinger } from '@/calls';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset,
  SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar,
} from '@/components/ui/sidebar';
import { ThemeButton, type EzHubTheme } from '@/ezhub/theme';
import { AdminAmbientBackdrop } from '@/ezhub/AdminAmbientBackdrop';

export interface PrivateSection<T extends string> { id: T; title: string; icon: ReactNode; count?: number }
export interface PrivateGroup<T extends string> { title: string; items: PrivateSection<T>[] }

interface FrameProps<T extends string> {
  groups: PrivateGroup<T>[];
  current: T;
  go: (id: T) => void;
  club: string;
  logo: string | null;
  staffName: string;
  staffRole?: 'admin' | 'cashier';
  signOut: () => void;
  supportChat?: { count: number; onOpen: () => void };
  theme: EzHubTheme;
  connection: 'loading' | 'online' | 'offline';
  children: ReactNode;
}

function Navigation<T extends string>({ groups, current, go, logo, club, staffName, staffRole, signOut }: FrameProps<T>) {
  const { setOpenMobile } = useSidebar();
  return (
    <Sidebar collapsible="icon" variant="inset" className="ez-sidebar">
      <SidebarHeader className="border-b border-sidebar-border px-3 py-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="ez-brand-mark">
            {logo ? <img src={logo} alt="" className="size-7 rounded object-contain" /> : <span aria-hidden="true">EZ</span>}
          </span>
          <div className="min-w-0 group-data-[collapsible=icon]:hidden">
            <div className="text-base font-semibold tracking-tight">EZHUB</div>
            <div className="truncate text-xs text-muted-foreground">{club}</div>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Разделы">
          {groups.map(group => (
            <SidebarGroup key={group.title} className="px-2.5 py-2">
              <SidebarGroupLabel>{group.title}</SidebarGroupLabel>
              <SidebarMenu className="gap-1">
                {group.items.map(item => (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      type="button" aria-label={item.title} aria-current={item.id === current ? 'page' : undefined}
                      isActive={item.id === current} tooltip={item.title}
                      onClick={() => { go(item.id); setOpenMobile(false); }}
                    >
                      {item.icon}
                      <span>{item.title}</span>
                      {!!item.count && <span className="ml-auto rounded bg-primary/10 px-1.5 text-xs text-primary">{item.count}</span>}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        <DropdownMenu>
          <DropdownMenuTrigger
            type="button" aria-label="Меню аккаунта" data-sidebar="menu-button"
            className="ez-account-trigger flex h-12 w-full min-w-0 items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[popup-open]:bg-sidebar-accent"
          >
            <span className="ez-account-mark">{staffName.slice(0, 2).toUpperCase()}</span>
            <span className="grid min-w-0 flex-1 text-left group-data-[collapsible=icon]:hidden">
              <span className="truncate font-medium">{staffName}</span>
              <span className="truncate text-xs text-muted-foreground">{staffRole === 'cashier' ? 'Кассир' : 'Администратор'}</span>
            </span>
            <EllipsisIcon className="group-data-[collapsible=icon]:hidden" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="min-w-40">
            <DropdownMenuItem onClick={signOut}><LogOutIcon /> Выйти</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return <time className="hidden tabular-nums text-muted-foreground sm:block" dateTime={now.toISOString()}>
    {now.toLocaleTimeString('ru-RU', { timeZone: 'Asia/Almaty', hour: '2-digit', minute: '2-digit' })}
  </time>;
}

const connectionLabels = { loading: 'Подключение…', online: 'Сервер на связи', offline: 'Нет связи' };

export function PrivateConsoleFrame<T extends string>(props: FrameProps<T>): JSX.Element {
  const { children, groups, current, theme, connection } = props;
  const install = useInstall();
  const title = groups.flatMap(group => group.items).find(item => item.id === current)?.title;
  return (
    <TooltipProvider>
      <SidebarProvider
        style={{ '--sidebar-width': '16rem', '--sidebar-width-icon': '3rem' } as CSSProperties}
        className="ez-frame"
      >
        <AdminAmbientBackdrop />
        <Navigation {...props} />
        <SidebarInset className="ez-inset min-w-0">
          <header className="ez-toolbar">
            <SidebarTrigger className="ez-menu-trigger" />
            <span className="ez-toolbar-divider" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
            <Clock />
            <Badge
              variant={connection === 'offline' ? 'destructive' : 'outline'}
              className="whitespace-nowrap"
              title={connectionLabels[connection]}
            >
              <span aria-hidden="true" className={connection === 'online' ? 'size-1.5 rounded-full bg-success' : 'size-1.5 rounded-full bg-current'} />
              <span className="sr-only md:not-sr-only">{connectionLabels[connection]}</span>
            </Badge>
            <AudioUnlockChip variant="header" />
            <CallsBell variant="compact" showWhenEmpty />
            {props.supportChat && <Button variant="ghost" size="icon" type="button"
              className="relative" aria-label={'Чаты с гостями, непрочитано: '+props.supportChat.count}
              title="Чаты с гостями" onClick={props.supportChat.onOpen}>
              <MessageSquareIcon/>
              {props.supportChat.count > 0 && <span aria-hidden="true"
                className="absolute -right-1 -top-1 rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">{props.supportChat.count}</span>}
            </Button>}
            {install.canInstall && <Button variant="ghost" size="icon" type="button" aria-label="Установить EZHUB"
              title="Установить EZHUB" onClick={() => void install.install()}><DownloadIcon/></Button>}
            <ThemeButton {...theme} />
          </header>
          <div key={current} data-ez-route={current} className="ez-page">{children}</div>
        </SidebarInset>
        <CallsRinger />
      </SidebarProvider>
    </TooltipProvider>
  );
}
