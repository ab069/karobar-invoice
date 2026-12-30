import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/noto-nastaliq-urdu/arabic-400.css";
import "@fontsource/noto-nastaliq-urdu/arabic-700.css";
import "karobar-core/ui/styles.css";
import "./invoice.css";
import { ActivityScreen, App, DrawerScreen, ItemsScreen, type Page, StaffScreen } from "karobar-core/ui";
import { createRoot } from "react-dom/client";
import { CustomersPage } from "./customers.tsx";
import { InvoicesScreen, QuotesScreen } from "./documents.tsx";
import { RepeatsScreen, ReportsPage, SettingsPage } from "./setup.tsx";
import { TodayScreen } from "./today.tsx";
import { labels, urdu } from "./urdu.ts";

const pages: Page[] = [
  { id: "today", label: "Today", needs: "invoices.read", screen: TodayScreen },
  { id: "quotes", label: "Quotes", needs: "invoices.read", screen: QuotesScreen },
  { id: "invoices", label: "Invoices", needs: "invoices.read", screen: InvoicesScreen },
  { id: "customers", label: "Customers", needs: "invoices.read", screen: CustomersPage },
  { id: "items", label: "Items", needs: "items.write", screen: ItemsScreen },
  { id: "repeating", label: "Repeating", needs: "invoices.write", screen: RepeatsScreen },
  { id: "drawer", label: "Drawer", needs: "shift.use", screen: DrawerScreen },
  { id: "reports", label: "Reports", needs: "reports.read", screen: ReportsPage },
  { id: "activity", label: "Activity", needs: "audit.read", screen: ActivityScreen },
  { id: "staff", label: "Staff", needs: "staff.write", screen: StaffScreen },
  { id: "settings", label: "Settings", needs: "settings.write", screen: SettingsPage },
];

createRoot(document.getElementById("root")!).render(<App product="Karobar Invoice" pages={pages} phrases={urdu} labels={labels} />);
