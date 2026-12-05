// The signed-in workspace: sidebar navigation built from the tools this business has
// turned on, a business switcher, and the routed pages.
import { lazy, Suspense, useEffect, useState } from "react";
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Menu as MenuIcon } from "lucide-react";
import { api } from "../api";
import { BizProvider, rememberBusiness, useBiz, useSession } from "../session";
import { Icon, Spinner } from "./ui";
import { BrandLogo } from "./BrandLogo";
import { AmicableVoice } from "./AmicableVoice";
import { Notifier } from "./Notifier";
import { CommandBar } from "./CommandBar";
import "../styles/workspace.css";

const Dashboard = lazy(() => import("../pages/app/DashboardPage"));
const Assistant = lazy(() => import("../pages/app/AssistantPage"));
const Tools = lazy(() => import("../pages/app/ToolsPage"));
const Documents = lazy(() => import("../pages/app/DocumentsPage"));
const DocumentDetail = lazy(() => import("../pages/app/DocumentDetailPage"));
const DocumentNew = lazy(() => import("../pages/app/DocumentNewPage"));
const Write = lazy(() => import("../pages/app/WritePage"));
const Customers = lazy(() => import("../pages/app/CustomersPage"));
const CustomerDetail = lazy(() => import("../pages/app/CustomerDetailPage"));
const Leads = lazy(() => import("../pages/app/LeadsPage"));
const Listings = lazy(() => import("../pages/app/ListingsPage"));
const Tasks = lazy(() => import("../pages/app/TasksPage"));
const Appointments = lazy(() => import("../pages/app/AppointmentsPage"));
const Inbox = lazy(() => import("../pages/app/InboxPage"));
const Receptionist = lazy(() => import("../pages/app/ReceptionistPage"));
const Finance = lazy(() => import("../pages/app/FinancePage"));
const InvoiceDetail = lazy(() => import("../pages/app/InvoiceDetailPage"));
const Insights = lazy(() => import("../pages/app/InsightsPage"));
const Overview = lazy(() => import("../pages/app/overview/OverviewPage"));
const MenuManager = lazy(() => import("../pages/app/MenuPage"));
const Kitchen = lazy(() => import("../pages/KitchenPage"));
const Settings = lazy(() => import("../pages/app/SettingsPage"));

// Browser-tab titles for each workspace section (the first path segment after /app).
const PAGE_TITLES: Record<string, string> = {
  "": "Dashboard", overview: "Overview", assistant: "Amicable", tools: "AI Tools", inbox: "Inbox", receptionist: "AI Receptionist", leads: "Lead Pipeline",
  customers: "Customers", appointments: "Appointments", kitchen: "Kitchen Display", menu: "Menu", listings: "Listings", tasks: "Tasks & Reminders",
  documents: "Documents", write: "AI Writer", finance: "Finance", insights: "Analytics", settings: "My Business",
};

interface NavItem { to: string; label: string; icon: string; show: boolean; count?: number; end?: boolean }

function Sidebar({ onNavigate, needsReply }: { onNavigate: () => void; needsReply: number }) {
  const { business, on, role } = useBiz();
  const { me, setMe } = useSession();
  const navigate = useNavigate();
  const any = (...ids: string[]) => ids.some(on);
  const restaurant = any("menu", "kitchen_display", "online_ordering");
  // Real-estate pages aren't useful to a restaurant, even if those tools were turned on.
  const isRestaurant = business.categories.includes("restaurant");
  const sections: { title: string | null; items: NavItem[] }[] = [
    {
      title: null,
      items: [
        { to: "/app", label: "Dashboard", icon: "LayoutDashboard", show: true, end: true },
        { to: "/app/overview", label: "Overview", icon: "TrendingUp", show: true },
        { to: "/app/assistant", label: "Amicable", icon: "Sparkles", show: true },
        { to: "/app/tools", label: "AI Tools", icon: "Grid3x3", show: true },
      ],
    },
    {
      title: "Customers",
      items: [
        { to: "/app/inbox", label: "Inbox", icon: "Inbox", show: any("inbox", "web_chat", "ai_receptionist"), count: needsReply },
        { to: "/app/receptionist", label: "AI Receptionist", icon: "Phone", show: any("ai_receptionist", "web_chat") },
        { to: "/app/leads", label: "Lead Pipeline", icon: "KanbanSquare", show: on("re_leads") && !isRestaurant },
        { to: "/app/customers", label: "Customers", icon: "Users", show: any("customers", "re_leads") },
        { to: "/app/appointments", label: "Appointments", icon: "CalendarDays", show: on("appointments") },
      ],
    },
    {
      title: restaurant ? "Restaurant" : null,
      items: [
        { to: "/app/kitchen", label: "Kitchen Display", icon: "ChefHat", show: on("kitchen_display") },
        { to: "/app/menu", label: "Menu", icon: "UtensilsCrossed", show: on("menu") },
      ],
    },
    {
      title: "Work",
      items: [
        { to: "/app/listings", label: "Listings", icon: "House", show: on("re_listings") && !isRestaurant },
        { to: "/app/tasks", label: "Tasks & Reminders", icon: "CheckSquare", show: on("tasks") },
        { to: "/app/documents", label: "Documents", icon: "FileText", show: any("documents", "doc_generator", "form_assistant") },
        { to: "/app/write", label: "AI Writer", icon: "Mail", show: any("email_assistant", "marketing", "upsell") },
        { to: "/app/finance", label: "Finance", icon: "Wallet", show: any("invoices", "expenses") },
        { to: "/app/insights", label: "Analytics", icon: "BarChart3", show: on("insights") },
      ],
    },
  ];

  const switchTo = (id: string) => {
    if (id === "__new") return navigate("/onboarding/new");
    rememberBusiness(id);
    const b = me?.businesses.find((x) => x.id === id);
    window.location.assign(b && b.onboarding !== "done" ? `/onboarding/${id}` : "/app");
  };

  const logout = async () => {
    const m = await api<typeof me>("/api/auth/logout", { method: "POST" }).catch(() => null);
    if (m) setMe(m);
    navigate("/");
  };

  return (
    <aside className="sidebar" aria-label="Workspace navigation">
      <a className="sb-brand" href="/app"><BrandLogo className="on-dark" /></a>
      <div className="biz-switch">
        <label className="sr-only" htmlFor="biz-switch">Business</label>
        <select id="biz-switch" value={business.id} onChange={(e) => switchTo(e.target.value)}>
          {me?.businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          <option value="__new">+ Add a business</option>
        </select>
      </div>
      <nav className="sb-nav" onClick={onNavigate}>
        {sections.map((s, i) => {
          const items = s.items.filter((x) => x.show);
          if (!items.length) return null;
          return (
            <div key={i}>
              {s.title && <div className="sb-section">{s.title}</div>}
              {items.map((it) => (
                <NavLink key={it.to} to={it.to} end={it.end} className={({ isActive }) => `sb-link${isActive ? " active" : ""}`}>
                  <Icon name={it.icon} size={17} /> {it.label}
                  {!!it.count && <span className="count">{it.count}</span>}
                </NavLink>
              ))}
            </div>
          );
        })}
        <div className="sb-section">Business</div>
        <NavLink to="/app/settings" className={({ isActive }) => `sb-link${isActive ? " active" : ""}`}><Icon name="Settings" size={17} /> My Business</NavLink>
        <a className="sb-link" href={`/b/${business.slug}`} target="_blank" rel="noreferrer"><Icon name="Store" size={17} /> Public page ↗</a>
      </nav>
      <div className="sb-foot">
        <div className="sb-user">
          <span className="avatar">{(me?.user?.name ?? "?").split(" ").map((p) => p[0]).join("").slice(0, 2)}</span>
          <div className="grow"><b>{me?.user?.name}</b><span>{role}</span></div>
          <button className="icon-btn" onClick={logout} aria-label="Sign out" title="Sign out"><Icon name="LogOut" size={17} /></button>
        </div>
      </div>
    </aside>
  );
}

function Shell() {
  const { business, on, b } = useBiz();
  const [open, setOpen] = useState(false);
  const [needsReply, setNeedsReply] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!["inbox", "web_chat", "ai_receptionist"].some(on)) return;
    const load = () => api<unknown[]>(b("/conversations?status=needs_reply")).then((x) => setNeedsReply(x.length)).catch(() => undefined);
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [b, on, loc.pathname]);
  useEffect(() => {
    const section = loc.pathname.split("/")[2] ?? "";
    const page = PAGE_TITLES[section];
    document.title = page ? `${page} · ${business.name}` : `${business.name} · Amicable`;
  }, [business.name, loc.pathname]);
  const gate = (tool: string | string[], el: React.ReactNode) => ((Array.isArray(tool) ? tool : [tool]).some(on) ? el : <Navigate to="/app/tools" replace />);
  return (
    <div className={`shell${open ? " nav-open" : ""}`}>
      <Sidebar onNavigate={() => setOpen(false)} needsReply={needsReply} />
      <div className="main-col">
        <div className="topline">
          <button className="icon-btn" onClick={() => setOpen(true)} aria-label="Open navigation"><MenuIcon size={20} /></button>
          <b>{business.name}</b>
        </div>
        {business.isDemo && <div className="demo-strip">Demo workspace · sample data · nothing real is sent</div>}
        <main className="content" id="main">
          <Suspense fallback={<Spinner />}>
            <Routes key={refresh}>
              <Route index element={<Dashboard />} />
              <Route path="overview" element={<Overview />} />
              <Route path="assistant" element={<Assistant />} />
              <Route path="tools" element={<Tools />} />
              <Route path="documents" element={gate(["documents", "doc_generator", "form_assistant"], <Documents />)} />
              <Route path="documents/new" element={gate("doc_generator", <DocumentNew />)} />
              <Route path="documents/:id" element={gate(["documents", "doc_generator", "form_assistant"], <DocumentDetail />)} />
              <Route path="write" element={gate(["email_assistant", "marketing", "upsell"], <Write />)} />
              <Route path="write/:kind" element={gate(["email_assistant", "marketing", "upsell"], <Write />)} />
              <Route path="customers" element={gate(["customers", "re_leads"], <Customers />)} />
              <Route path="customers/:id" element={gate(["customers", "re_leads"], <CustomerDetail />)} />
              <Route path="leads" element={gate("re_leads", <Leads />)} />
              <Route path="listings" element={gate("re_listings", <Listings />)} />
              <Route path="tasks" element={gate("tasks", <Tasks />)} />
              <Route path="appointments" element={gate("appointments", <Appointments />)} />
              <Route path="inbox" element={gate(["inbox", "web_chat", "ai_receptionist"], <Inbox />)} />
              <Route path="receptionist" element={gate(["ai_receptionist", "web_chat"], <Receptionist />)} />
              <Route path="finance" element={gate(["invoices", "expenses"], <Finance />)} />
              <Route path="finance/:id" element={gate("invoices", <InvoiceDetail />)} />
              <Route path="insights" element={gate("insights", <Insights />)} />
              <Route path="menu" element={gate("menu", <MenuManager />)} />
              <Route path="kitchen" element={gate("kitchen_display", <Kitchen />)} />
              <Route path="settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/app" replace />} />
            </Routes>
          </Suspense>
        </main>
      </div>
      <AmicableVoice onChanged={() => setRefresh((n) => n + 1)} />
      <Notifier />
      <CommandBar />
    </div>
  );
}

export default function AppShell({ bid }: { bid: string }) {
  return (
    <BizProvider bid={bid} fallback={<Spinner label="Opening your workspace…" />}>
      <Shell />
    </BizProvider>
  );
}
