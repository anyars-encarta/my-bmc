/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar as ShadcnSidebar,
  SidebarContent as ShadcnSidebarContent,
  SidebarHeader as ShadcnSidebarHeader,
  SidebarRail as ShadcnSidebarRail,
  SidebarTrigger as ShadcnSidebarTrigger,
  useSidebar as useShadcnSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { APP_NAME } from "@/constants/app";
import {
  useActiveAuthProvider,
  useGetIdentity,
  useLink,
  useLogout,
  useMenu,
  type TreeMenuItem,
} from "@refinedev/core";
import {
  Building2,
  ChevronRight,
  Coins,
  Fingerprint,
  Folder,
  HeartPulse,
  LayoutDashboard,
  ListIcon,
  LogOut,
  Users,
  type LucideIcon,
} from "lucide-react";
import React from "react";
import { useList } from "@refinedev/core";
import PageLoader from "@/components/PageLoader";
import { SetupRecord } from "@/types/domain";

export function Sidebar() {
  const { open } = useShadcnSidebar();
  const { menuItems, selectedKey } = useMenu();
  const { data: identity } = useGetIdentity<{ role?: string; roles?: string[] }>();
  const roles = new Set(identity?.roles ?? []);
  if (identity?.role) roles.add(identity.role);
  const visibleMenuItems = menuItems.filter((item) => {
    const allowedRoles = item.meta?.allowedRoles;
    return !Array.isArray(allowedRoles) ||
      allowedRoles.some((role: string) => roles.has(role));
  });
  const menuGroups = Array.from(
    visibleMenuItems.reduce((groups, item) => {
      const group = String(item.meta?.menuGroup ?? "Other");
      const items = groups.get(group) ?? [];
      items.push(item);
      groups.set(group, items);
      return groups;
    }, new Map<string, TreeMenuItem[]>()),
    ([label, items]) => ({
      label,
      icon: MENU_GROUP_ICONS[label] ?? Folder,
      items: items.sort((left, right) =>
        String(getDisplayName(left)).localeCompare(String(getDisplayName(right))),
      ),
    }),
  );

  return (
    <ShadcnSidebar
      collapsible="icon"
      className={cn(
        "border-none bg-linear-to-b from-cyan-500/10 via-transparent to-emerald-500/10",
      )}
    >
      <ShadcnSidebarRail />
      <SidebarHeader />
      <ShadcnSidebarContent
        className={cn(
          "transition-discrete",
          "duration-200",
          "flex",
          "flex-col",
          "gap-2",
          "pt-2",
          "pb-2",
          "border-r border-border/60",
          "backdrop-blur-sm",
          {
            "px-3": open,
            "px-1": !open,
          },
        )}
      >
        {menuGroups.map((group) => (
          <SidebarMenuGroup
            key={group.label}
            label={group.label}
            icon={group.icon}
            items={group.items}
            selectedKey={selectedKey}
          />
        ))}

        {/* Logout button pinned to bottom of sidebar */}
        <LogoutButton />
      </ShadcnSidebarContent>
    </ShadcnSidebar>
  );
}

const MENU_GROUP_ICONS: Record<string, LucideIcon> = {
  Administration: Building2,
  Attendance: Fingerprint,
  Finance: Coins,
  "Front Desk": HeartPulse,
  Overview: LayoutDashboard,
  Workforce: Users,
};

function SidebarMenuGroup({
  label,
  icon: Icon,
  items,
  selectedKey,
}: {
  label: string;
  icon: LucideIcon;
  items: TreeMenuItem[];
  selectedKey?: string;
}) {
  const { open } = useShadcnSidebar();

  if (!open) {
    return (
      <div className="flex flex-col">
        {items.map((item) => (
          <SidebarItem key={item.key || item.name} item={item} selectedKey={selectedKey} />
        ))}
      </div>
    );
  }

  return (
    <Collapsible defaultOpen className="border-t border-sidebar-border pt-2">
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          className="group flex h-9 w-full items-center justify-start gap-2 px-3 text-xs font-semibold uppercase text-muted-foreground hover:bg-cyan-500/10"
        >
          <Icon className="h-4 w-4 shrink-0" />
          <span className="flex-1 text-left">{label}</span>
          <ChevronRight className="h-4 w-4 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-90" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-1">
        {items.map((item) => (
          <SidebarItem key={item.key || item.name} item={item} selectedKey={selectedKey} />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function LogoutButton() {
  const { mutate: logout } = useLogout();
  const authProvider = useActiveAuthProvider();

  if (!authProvider?.getIdentity) return null;

  const item: any = {
    name: "logout",
    label: "Logout",
    meta: { icon: <LogOut /> },
  };

  return (
    <div className={cn("mt-auto", "pt-2", "border-t", "border-sidebar-border")}>
      <SidebarButton item={item} onClick={() => logout()} />
    </div>
  );
}

type MenuItemProps = {
  item: TreeMenuItem;
  selectedKey?: string;
};

function SidebarItem({ item, selectedKey }: MenuItemProps) {
  const { open } = useShadcnSidebar();

  if (item.meta?.group) {
    return <SidebarItemGroup item={item} selectedKey={selectedKey} />;
  }

  if (item.children && item.children.length > 0) {
    if (open) {
      return <SidebarItemCollapsible item={item} selectedKey={selectedKey} />;
    }
    return <SidebarItemDropdown item={item} selectedKey={selectedKey} />;
  }

  return <SidebarItemLink item={item} selectedKey={selectedKey} />;
}

function SidebarItemGroup({ item, selectedKey }: MenuItemProps) {
  const { children } = item;
  const { open } = useShadcnSidebar();

  return (
    <div className={cn("border-t", "border-sidebar-border", "pt-4")}>
      <span
        className={cn(
          "ml-3",
          "block",
          "text-xs",
          "font-semibold",
          "uppercase",
          "text-muted-foreground",
          "transition-all",
          "duration-200",
          {
            "h-8": open,
            "h-0": !open,
            "opacity-0": !open,
            "opacity-100": open,
            "pointer-events-none": !open,
            "pointer-events-auto": open,
          },
        )}
      >
        {getDisplayName(item)}
      </span>
      {children && children.length > 0 && (
        <div className={cn("flex", "flex-col")}>
          {children.map((child: TreeMenuItem) => (
            <SidebarItem
              key={child.key || child.name}
              item={child}
              selectedKey={selectedKey}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SidebarItemCollapsible({ item, selectedKey }: MenuItemProps) {
  const { name, children } = item;

  const chevronIcon = (
    <ChevronRight
      className={cn(
        "h-4",
        "w-4",
        "shrink-0",
        "text-muted-foreground",
        "transition-transform",
        "duration-200",
        "group-data-[state=open]:rotate-90",
      )}
    />
  );

  return (
    <Collapsible key={`collapsible-${name}`} className={cn("w-full", "group")}>
      <CollapsibleTrigger asChild>
        <SidebarButton item={item} rightIcon={chevronIcon} />
      </CollapsibleTrigger>
      <CollapsibleContent className={cn("ml-6", "flex", "flex-col", "gap-2")}>
        {children?.map((child: TreeMenuItem) => (
          <SidebarItem
            key={child.key || child.name}
            item={child}
            selectedKey={selectedKey}
          />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function SidebarItemDropdown({ item, selectedKey }: MenuItemProps) {
  const { children } = item;
  const Link = useLink();
  const { isMobile, setOpenMobile } = useShadcnSidebar();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarButton item={item} />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start">
        {children?.map((child: TreeMenuItem) => {
          const { key: childKey } = child;
          const isSelected = childKey === selectedKey;

          return (
            <DropdownMenuItem key={childKey || child.name} asChild>
              <Link
                to={child.route || ""}
                onClick={() => {
                  if (isMobile) setOpenMobile(false);
                }}
                className={cn("flex w-full items-center gap-2", {
                  "bg-accent text-accent-foreground": isSelected,
                })}
              >
                <ItemIcon
                  icon={child.meta?.icon ?? child.icon}
                  isSelected={isSelected}
                />
                <span>{getDisplayName(child)}</span>
              </Link>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SidebarItemLink({ item, selectedKey }: MenuItemProps) {
  const isSelected = item.key === selectedKey;

  return <SidebarButton item={item} isSelected={isSelected} asLink={true} />;
}

function SidebarHeader() {
  const { open, isMobile } = useShadcnSidebar();

  const { result, query } = useList<SetupRecord>({
    resource: "setup",
    pagination: { pageSize: 1 },
  });

  const isLoading = query.isLoading;
  const record = result?.data?.[0];

  if (isLoading) {
    return <PageLoader />;
  }

  const appTitle = record?.facilityName?.trim() || APP_NAME;
  const appIcon = record?.logoUrl ? (
    <img
      src={record.logoUrl}
      alt={record.facilityName ?? appTitle}
      className="h-8 w-8 rounded-md object-contain border border-border bg-white p-1"
    />
  ) : (
    <div className="flex h-8 w-8 items-center justify-center rounded-md border border-dashed border-border bg-muted">
      <Building2 className="h-6 w-6 text-muted-foreground" />
    </div>
  );

  return (
    <ShadcnSidebarHeader
      className={cn(
        "p-0",
        "min-h-16",
        "py-2",
        "border-b",
        "border-border",
        "flex-row",
        "items-center",
        "justify-between",
      )}
    >
      <div
        className={cn(
          "flex",
          "flex-row",
          "h-auto",
          "items-center",
          "justify-start",
          "gap-2",
          "transition-discrete",
          "duration-200",
          {
            "pl-3": !open,
            "pl-5": open,
          },
        )}
      >
        <div>{appIcon}</div>
        <h2
          title={appTitle}
          className={cn(
            "text-sm",
            "font-bold",
            "max-w-[13rem]",
            "whitespace-normal",
            "break-words",
            "leading-tight",
            "transition-opacity",
            "duration-200",
            {
              "w-0 max-w-0 overflow-hidden": !open && !isMobile,
              "w-auto": open || isMobile,
              "opacity-0": !open,
              "opacity-100": open,
            },
          )}
        >
          {appTitle}
        </h2>
      </div>

      <ShadcnSidebarTrigger
        className={cn("text-muted-foreground", "mr-1.5", {
          "opacity-0": !open,
          "opacity-100": open || isMobile,
          "pointer-events-auto": open || isMobile,
          "pointer-events-none": !open && !isMobile,
        })}
      />
    </ShadcnSidebarHeader>
  );
}

function getDisplayName(item: TreeMenuItem) {
  return item.meta?.label ?? item.label ?? item.name;
}

type IconProps = {
  icon: React.ReactNode;
  isSelected?: boolean;
};

function ItemIcon({ icon, isSelected }: IconProps) {
  return (
    <div
      className={cn("w-4", {
        "text-muted-foreground": !isSelected,
        "text-sidebar-primary-foreground": isSelected,
      })}
    >
      {icon ?? <ListIcon />}
    </div>
  );
}

type SidebarButtonProps = React.ComponentProps<typeof Button> & {
  item: TreeMenuItem;
  isSelected?: boolean;
  rightIcon?: React.ReactNode;
  asLink?: boolean;
  onClick?: () => void;
};

function SidebarButton({
  item,
  isSelected = false,
  rightIcon,
  asLink = false,
  className,
  onClick,
  ...props
}: SidebarButtonProps) {
  const Link = useLink();
  const { isMobile, setOpenMobile } = useShadcnSidebar();

  const handleClick = () => {
    onClick?.();
    if (isMobile && item.route) {
      setOpenMobile(false);
    }
  };

  const buttonContent = (
    <>
      <ItemIcon icon={item.meta?.icon ?? item.icon} isSelected={isSelected} />
      <span
        className={cn("tracking-[-0.00875rem]", {
          "flex-1": rightIcon,
          "text-left": rightIcon,
          "line-clamp-1": !rightIcon,
          truncate: !rightIcon,
          "font-normal": !isSelected,
          "font-semibold": isSelected,
          "text-sidebar-primary-foreground": isSelected,
          "text-foreground": !isSelected,
        })}
      >
        {getDisplayName(item)}
      </span>
      {rightIcon}
    </>
  );

  return (
    <Button
      asChild={!!(asLink && item.route)}
      variant="ghost"
      size="lg"
      className={cn(
        "flex w-full items-center justify-start gap-2 py-2 px-3! text-sm",
        "transition-all duration-200 hover:-translate-y-px",
        {
          "bg-sidebar-primary": isSelected,
          "hover:bg-sidebar-primary/90!": isSelected,
          "text-sidebar-primary-foreground": isSelected,
          "hover:text-sidebar-primary-foreground": isSelected,
          "hover:bg-cyan-500/10": !isSelected,
        },
        className,
      )}
      onClick={handleClick}
      {...props}
    >
      {asLink && item.route ? (
        <Link to={item.route} className={cn("flex w-full items-center gap-2")}>
          {buttonContent}
        </Link>
      ) : (
        buttonContent
      )}
    </Button>
  );
}

Sidebar.displayName = "Sidebar";
