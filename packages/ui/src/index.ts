export const PACKAGE_ID = "ui" as const;

export { cn, isSafeEmail, mailtoHref } from "./lib/utils";

export { Alert, AlertDescription, AlertTitle, alertVariants, type AlertProps } from "./components/alert";
export { Badge, badgeVariants, type BadgeProps } from "./components/badge";
export { Button, buttonVariants, type ButtonProps } from "./components/button";
export { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "./components/card";
export { Input, type InputProps } from "./components/input";
export { Label, type LabelProps } from "./components/label";

export { BOOK_BALANCE_LABEL, BookBalance, BookBalanceLabel, type BookBalanceProps } from "./components/book-balance";
export { EmptyState, type EmptyStateProps } from "./components/empty-state";
export { ErrorBanner, type ErrorBannerProps } from "./components/error-banner";
export { ErrorState, type ErrorStateProps } from "./components/error-state";
export { KpiCard, type KpiCardProps, type KpiStatus } from "./components/kpi-card";
export { LaneChip, type LaneChipProps } from "./components/lane-chip";
export { FreshnessBadge, SourceChip, type Freshness, type SourceChipProps } from "./components/source-chip";

export { AppShell, GROUP_MENU_NOTE, type AppShellProps, type ShellBrand } from "./components/app-shell";
export { LaneSwitcher, type LaneSwitcherProps, type ShellGroupEntry, type ShellLane, type ShellLink } from "./components/lane-switcher";
export { PageHeader, type PageHeaderProps } from "./components/page-header";
export { PageSection, type PageSectionProps } from "./components/page-section";
export { SlimCard, type SlimCardProps } from "./components/slim-card";
export { PERIODS, type PeriodKey } from "./lib/periods";
export { PeriodToggle, type PeriodToggleProps } from "./components/period-toggle";
export { TabIcon } from "./components/tab-icon";
export {
  activeKey,
  activeKeyFor,
  activeKeyIn,
  coveredByTab,
  GROUP_BASE,
  GROUP_FIXED_PAGES,
  GROUP_MENU_PAGES,
  GROUP_MESSAGES_LABEL,
  GROUP_PAGES,
  GROUP_SIDE_MENU,
  groupMenuKey,
  groupPagePaths,
  groupScope,
  groupPathAllowed,
  groupSegments,
  homeHeading,
  laneHref,
  MENU_GROUPS,
  menuEntries,
  menuGroupOf,
  MOBILE_TABS,
  menuKeyFor,
  MORE_ITEMS,
  NAV_ITEMS,
  SETTINGS_PAGES,
  SIDE_MENU,
  navItem,
  pageHeading,
  scopeHref,
  type MenuEntry,
  type MenuGroup,
  type MenuGroupId,
  type MobileTab,
  type NavItem,
  type NavScope,
  type NavKey,
  type TabIconName,
} from "./lib/nav";
export { applyTheme, readTheme, THEME_INIT, THEME_KEY, THEMES, type Theme } from "./lib/theme";
