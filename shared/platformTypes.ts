// API data shapes shared by server and browser.
import type { Hours, LeadStage, Role } from "./platform";

export interface MeResponse {
  user: { id: string; email: string; name: string } | null;
  businesses: BusinessSummary[];
  /** The business this user last switched to (saved on the server, so it follows them to any browser). */
  lastBusinessId: string | null;
  aiAvailable: boolean;
  /** "Sign in with Google" is configured on this server. */
  googleSignIn: boolean;
}

export interface BusinessSummary {
  id: string;
  name: string;
  slug: string;
  role: Role;
  categories: string[];
  onboarding: OnboardingStep;
}

export type OnboardingStep = "categories" | "tools" | "setup" | "done";

export interface BusinessProfile {
  id: string;
  slug: string;
  name: string;
  categories: string[];
  size: string | null;
  description: string | null;
  services: string | null;
  address: string | null;
  city: string | null;
  timezone: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  hours: Hours;
  onboarding: OnboardingStep;
  isDemo: boolean;
  createdAt: number;
}

export type ToolState = "active" | "needs_setup" | "available" | "coming_soon" | "integration";

export interface ToolStatus {
  id: string;
  state: ToolState;
  enabled: boolean;
  config: Record<string, unknown>;
  position: number;
  /** Plain-English reasons the tool can't fully work yet. */
  issues: string[];
  /** Offered to this business's industries (false = enabled earlier but no longer matched). */
  relevant: boolean;
}

export interface Customer {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  tags: string[];
  source: string;
  stage: LeadStage | null;
  leadType: string | null;
  marketingOptIn: boolean;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number | null;
}

export interface Task {
  id: string;
  title: string;
  notes: string | null;
  dueAt: number | null;
  priority: "low" | "normal" | "high";
  status: "open" | "done";
  customerId: string | null;
  customerName: string | null;
  source: string;
  createdAt: number;
  completedAt: number | null;
}

export interface Appointment {
  id: string;
  customerId: string | null;
  customerName: string;
  contact: string | null;
  service: string;
  startsAt: number;
  endsAt: number;
  status: "booked" | "completed" | "cancelled" | "no_show";
  notes: string | null;
  source: string;
  createdAt: number;
}

export interface Conversation {
  id: string;
  channel: "chat" | "phone" | "message";
  customerId: string | null;
  customerName: string | null;
  contact: string | null;
  status: "open" | "needs_reply" | "resolved";
  summary: string | null;
  createdAt: number;
  updatedAt: number;
  lastMessage: string | null;
  messages?: { role: "customer" | "assistant" | "staff" | "system"; content: string; createdAt: number }[];
}

export interface DocumentDetails {
  keyDetails: { label: string; value: string }[];
  missing: string[];
  actionItems: string[];
  dates: { label: string; date: string }[];
  formSections?: { section: string; explanation: string; status: "complete" | "incomplete" | "unclear" }[];
}

export interface DocumentRecord {
  id: string;
  title: string;
  category: string;
  source: "upload" | "generated";
  docType: string | null;
  mime: string | null;
  sizeBytes: number | null;
  hasFile: boolean;
  summary: string | null;
  details: DocumentDetails | null;
  analysisStatus: "none" | "done" | "failed" | "unavailable";
  expiresAt: number | null;
  aiDraft: boolean;
  createdAt: number;
  updatedAt: number;
  content?: string | null;
}

export interface InvoiceItem {
  description: string;
  quantity: number;
  unitCents: number;
}

export interface Invoice {
  id: string;
  kind: "invoice" | "quote" | "receipt";
  number: string;
  customerId: string | null;
  customerName: string;
  customerContact: string | null;
  items: InvoiceItem[];
  subtotalCents: number;
  taxRatePct: number;
  taxCents: number;
  totalCents: number;
  status: "draft" | "sent" | "paid" | "void" | "accepted" | "declined";
  issuedAt: number;
  dueAt: number | null;
  paidAt: number | null;
  notes: string | null;
  overdue: boolean;
}

export interface Expense {
  id: string;
  spentAt: number;
  amountCents: number;
  vendor: string | null;
  description: string | null;
  category: string;
}

export interface Listing {
  id: string;
  address: string;
  priceCents: number | null;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  features: string | null;
  description: string | null;
  status: "coming_soon" | "active" | "pending" | "sold" | "off_market";
  createdAt: number;
  updatedAt: number;
}

export interface ActivityItem {
  id: number;
  actor: string | null;
  kind: string;
  summary: string;
  link: string | null;
  createdAt: number;
}

export interface NotificationItem {
  id: number;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  createdAt: number;
}

export interface Dashboard {
  business: BusinessProfile;
  greetingName: string;
  tasks: { open: number; overdue: Task[]; dueToday: Task[] };
  appointments: { today: Appointment[]; upcomingCount: number };
  conversations: { needsReply: Conversation[] };
  documents: { expiringSoon: DocumentRecord[]; needsAttention: DocumentRecord[] };
  activity: ActivityItem[];
  notifications: NotificationItem[];
  stats: { label: string; value: string; hint?: string }[];
  kitchen: { activeOrders: number; readyForPickup: number; currentWaitMin: number | null } | null;
  invoices: { outstandingCents: number; overdueCount: number } | null;
  leads: Record<string, number> | null;
}

export interface Insights {
  rangeDays: number;
  hasData: boolean;
  byHour: { hour: number; count: number }[];
  byWeekday: { day: string; count: number }[];
  daily: { date: string; count: number; revenueCents: number }[];
  topItems: { name: string; count: number; revenueCents: number }[];
  totals: { label: string; value: string }[];
  sources: string[];
}
