// The platform's catalog: business categories and the AI tool library.
// Shared by server (authorization, activation rules) and browser (library UI).
// Adding an industry or a tool means adding an entry here, plus its module if it is built.

export type IconName = string; // a lucide-react icon name

export interface BusinessCategory {
  id: string;
  label: string;
  icon: IconName;
  description: string;
  /** Tools pre-selected for this category during onboarding. */
  recommended: string[];
}

export const BUSINESS_CATEGORIES: BusinessCategory[] = [
  {
    id: "restaurant", label: "Restaurant & Food Service", icon: "UtensilsCrossed",
    description: "Restaurants, pizza shops, cafes, food trucks and caterers.",
    recommended: ["menu", "online_ordering", "kitchen_display", "ai_receptionist", "web_chat", "customers", "insights", "marketing", "upsell"],
  },
  {
    id: "retail", label: "Retail & E-commerce", icon: "ShoppingBag",
    description: "Shops, boutiques and online stores.",
    recommended: ["web_chat", "customers", "marketing", "upsell", "invoices", "expenses", "insights"],
  },
  {
    id: "real_estate", label: "Real Estate", icon: "House",
    description: "Agents, brokerages and property managers.",
    recommended: ["re_leads", "re_listings", "appointments", "email_assistant", "documents", "web_chat", "tasks"],
  },
  {
    id: "construction", label: "Construction & Contractors", icon: "HardHat",
    description: "General contractors, trades, remodelers and handymen.",
    recommended: ["invoices", "doc_generator", "appointments", "customers", "documents", "tasks", "email_assistant"],
  },
  {
    id: "cleaning", label: "Cleaning & Maintenance", icon: "Sparkles",
    description: "Cleaning services, landscaping, pest control and upkeep.",
    recommended: ["appointments", "invoices", "customers", "ai_receptionist", "tasks", "email_assistant"],
  },
  {
    id: "beauty", label: "Beauty & Personal Care", icon: "Scissors",
    description: "Salons, barbershops, spas and studios.",
    recommended: ["appointments", "customers", "ai_receptionist", "web_chat", "marketing", "email_assistant"],
  },
  {
    id: "automotive", label: "Automotive Services", icon: "Car",
    description: "Repair shops, detailing and tire services.",
    recommended: ["appointments", "invoices", "customers", "ai_receptionist", "tasks", "documents"],
  },
  {
    id: "professional", label: "Professional Services", icon: "Briefcase",
    description: "Consultants, agencies, accountants and freelancers.",
    recommended: ["doc_generator", "invoices", "email_assistant", "documents", "customers", "tasks", "appointments"],
  },
  {
    id: "other", label: "Other / Custom Business", icon: "Store",
    description: "Anything else — pick the tools that fit.",
    recommended: ["documents", "email_assistant", "tasks", "customers"],
  },
];

export const TOOL_CATEGORIES = [
  { id: "paperwork", label: "Paperwork & Documents", icon: "FileText" },
  { id: "customer_service", label: "AI Customer Service", icon: "MessageCircle" },
  { id: "operations", label: "Business Operations", icon: "ClipboardList" },
  { id: "growth", label: "Sales & Growth", icon: "TrendingUp" },
  { id: "finance", label: "Finance & Admin", icon: "Wallet" },
  { id: "industry", label: "Industry Tools", icon: "Wrench" },
] as const;
export type ToolCategoryId = (typeof TOOL_CATEGORIES)[number]["id"];

export type Requirement = "ai" | "twilio" | "email_provider" | "sms_provider" | "payments";
export const REQUIREMENT_LABEL: Record<Requirement, string> = {
  ai: "Uses AI (Anthropic API key on the server)",
  twilio: "A real phone number needs a Twilio account (paid)",
  email_provider: "Needs an email provider connection",
  sms_provider: "Needs an SMS provider (paid)",
  payments: "Needs a payment processor (paid)",
};

export interface SetupField {
  key: string;
  label: string;
  type: "text" | "textarea" | "number" | "boolean" | "select";
  help?: string;
  options?: { value: string; label: string }[];
  required?: boolean;
  default?: string | number | boolean;
  min?: number;
  max?: number;
}

export interface ToolDef {
  id: string;
  name: string;
  icon: IconName;
  category: ToolCategoryId;
  /** "all" or the business category ids it is offered to. */
  industries: "all" | string[];
  summary: string;
  problem: string;
  example: string;
  /** built = works now; coming_soon = not built; integration = needs a paid third-party connection we have not built. */
  availability: "built" | "coming_soon" | "integration";
  requires: Requirement[];
  /** Requirements that block the tool entirely when missing (others only limit it). */
  hardRequires?: Requirement[];
  setup: SetupField[];
  setupHelp?: string;
  /** Where the tool lives in the app once active. */
  route?: string;
}

export const TOOLS: ToolDef[] = [
  // ---------- paperwork ----------
  {
    id: "documents", name: "Document Assistant", icon: "FileText", category: "paperwork", industries: "all",
    summary: "Upload documents to store, search and organize them, and get a plain-English summary, key details, missing information and expiry reminders.",
    problem: "Paperwork piles up and important details — dates, amounts, deadlines — get missed.",
    example: "Upload a supplier contract → \"12-month term, $480/month, auto-renews March 1, cancel with 30 days' notice. Missing: signature date.\"",
    availability: "built", requires: ["ai"], route: "/app/documents", setup: [],
    setupHelp: "Nothing to configure. Storage, search and reminders work without AI; summaries need the AI key.",
  },
  {
    id: "doc_generator", name: "Document Generator", icon: "FilePlus2", category: "paperwork", industries: "all",
    summary: "Draft letters, proposals, service agreements and business forms from a short description.",
    problem: "Writing professional documents from scratch takes hours.",
    example: "\"Proposal for a 3-month office cleaning contract, twice weekly, $1,200/month\" → a complete, editable proposal.",
    availability: "built", requires: ["ai"], hardRequires: ["ai"], route: "/app/documents/new",
    setup: [{ key: "signature", label: "Sign-off name and title", type: "text", help: "Used at the end of letters, e.g. \"Dana Lee, Owner\"." }],
  },
  {
    id: "form_assistant", name: "Form Assistant", icon: "ClipboardList", category: "paperwork", industries: "all",
    summary: "Upload a confusing form and get each section explained, plus what's still incomplete.",
    problem: "Government and insurance forms are hard to understand and easy to get wrong.",
    example: "Upload a permit application → what each field needs, which documents to attach, and which sections are blank.",
    availability: "built", requires: ["ai"], hardRequires: ["ai"], route: "/app/documents?upload=form", setup: [],
  },
  {
    id: "email_assistant", name: "Email & Message Writer", icon: "Mail", category: "paperwork", industries: "all",
    summary: "Draft professional emails, customer replies and follow-ups, or rewrite your text in a professional tone.",
    problem: "Replying to customers well takes time you don't have.",
    example: "Paste an unhappy review → a calm, professional reply that offers a fix.",
    availability: "built", requires: ["ai"], hardRequires: ["ai"], route: "/app/write/email",
    setup: [{ key: "tone", label: "Default tone", type: "select", default: "friendly", options: [
      { value: "friendly", label: "Friendly" }, { value: "formal", label: "Formal" }, { value: "concise", label: "Short and direct" },
    ] }],
  },

  // ---------- customer service ----------
  {
    id: "ai_receptionist", name: "AI Phone Receptionist", icon: "Phone", category: "customer_service", industries: "all",
    summary: "Answers calls, handles common questions, books appointments or takes orders, and passes anything complex to you.",
    problem: "Missed calls are missed customers, and you can't answer the phone while you work.",
    example: "Caller: \"Anything Saturday morning?\" → checks your calendar, books 10:00, and logs the call.",
    availability: "built", requires: ["ai", "twilio"], hardRequires: ["ai"], route: "/app/receptionist",
    setup: [
      { key: "greeting", label: "Greeting", type: "text", required: true, help: "The first thing callers hear." },
      { key: "faq", label: "Common questions and your answers", type: "textarea", help: "Parking, policies, price ranges… The AI only answers from this and your business profile." },
      { key: "allowBooking", label: "Let callers book appointments", type: "boolean", default: true, help: "Needs Appointments & Bookings." },
      { key: "takeOrders", label: "Let callers place orders", type: "boolean", default: true, help: "Restaurants with Online Ordering only." },
    ],
    setupHelp: "Works now in the browser call simulator. A real phone number needs a Twilio account (paid) — see the README.",
  },
  {
    id: "web_chat", name: "Website Chat Assistant", icon: "MessageCircle", category: "customer_service", industries: "all",
    summary: "A chat assistant on your public page that answers questions, explains services, books appointments and collects inquiries.",
    problem: "Customers have questions at 11 pm and leave if nobody answers.",
    example: "Visitor: \"Do you do move-out cleans?\" → explains, gives your price range, and collects their details for you.",
    availability: "built", requires: ["ai"], hardRequires: ["ai"], route: "/app/inbox",
    setup: [
      { key: "welcome", label: "Welcome message", type: "text", required: true },
      { key: "faq", label: "Common questions and your answers", type: "textarea", help: "The assistant only answers from this and your business profile." },
    ],
  },
  {
    id: "inbox", name: "Customer Inbox", icon: "Inbox", category: "customer_service", industries: "all",
    summary: "Every chat, call and message in one place, with what still needs a reply and AI-drafted responses.",
    problem: "Customer messages get lost between the phone, the website and your notes.",
    example: "See that 3 inquiries are waiting, open one, and get a reply drafted for you to send.",
    availability: "built", requires: [], route: "/app/inbox", setup: [],
  },
  {
    id: "email_inbox", name: "Email Inbox Connection", icon: "Mail", category: "customer_service", industries: "all",
    summary: "Connect Gmail or Outlook to sort incoming email and draft replies.",
    problem: "Inquiries arrive by email too.", example: "New email → tagged \"quote request\" with a reply drafted.",
    availability: "integration", requires: ["email_provider"], setup: [],
  },

  // ---------- operations ----------
  {
    id: "tasks", name: "Tasks & Reminders", icon: "CheckSquare", category: "operations", industries: "all",
    summary: "Your to-do list with due dates, priorities and overdue alerts. The AI assistant can add tasks for you.",
    problem: "Things fall through the cracks when it's all in your head.",
    example: "\"Remind me to renew the business license next Friday\" → a task due Friday, on your dashboard.",
    availability: "built", requires: [], route: "/app/tasks", setup: [],
  },
  {
    id: "appointments", name: "Appointments & Bookings", icon: "CalendarDays", category: "operations", industries: "all",
    summary: "A booking calendar shared by you, your AI receptionist and your website chat.",
    problem: "Double bookings and back-and-forth scheduling calls.",
    example: "See this week's showings or haircuts; the AI only offers open times within your hours.",
    availability: "built", requires: [], route: "/app/appointments",
    setup: [
      { key: "services", label: "Services customers can book (one per line)", type: "textarea", required: true, help: "e.g. \"Haircut\" or \"Property showing\"." },
      { key: "durationMin", label: "Default length (minutes)", type: "number", default: 60, min: 15, max: 480, required: true },
    ],
  },
  {
    id: "customers", name: "Customer Records", icon: "Users", category: "operations", industries: "all",
    summary: "One record per customer with contact details, notes, history and marketing consent.",
    problem: "Customer details are scattered across phones, notebooks and inboxes.",
    example: "Open a customer to see their orders, appointments, conversations and notes together.",
    availability: "built", requires: [], route: "/app/customers", setup: [],
  },
  {
    id: "daily_briefing", name: "Daily Briefing", icon: "Sun", category: "operations", industries: "all",
    summary: "A short AI summary of today: appointments, overdue tasks, waiting customers and expiring documents.",
    problem: "Starting the day without knowing what needs attention.",
    example: "\"3 appointments today, 2 overdue tasks, 1 customer waiting since yesterday, insurance expires in 9 days.\"",
    availability: "built", requires: ["ai"], hardRequires: ["ai"], route: "/app", setup: [],
  },
  {
    id: "staff_schedule", name: "Staff Schedules", icon: "Clock", category: "operations", industries: "all",
    summary: "Shift planning and staff availability.", problem: "Scheduling staff by text message.", example: "A weekly shift grid staff can see.",
    availability: "coming_soon", requires: [], setup: [],
  },
  {
    id: "inventory", name: "Inventory Tracking", icon: "Package", category: "operations", industries: ["restaurant", "retail", "automotive"],
    summary: "Stock levels with low-stock alerts.", problem: "Running out of best sellers.", example: "Alert when mozzarella drops below 2 cases.",
    availability: "coming_soon", requires: [], setup: [],
  },
  {
    id: "automations", name: "Workflow Automation", icon: "Workflow", category: "operations", industries: "all",
    summary: "\"When this happens, do that\" rules across your tools.", problem: "Repeating the same steps by hand.",
    example: "New lead → follow-up task for tomorrow.", availability: "coming_soon", requires: [], setup: [],
  },

  // ---------- growth ----------
  {
    id: "marketing", name: "Marketing Assistant", icon: "Megaphone", category: "growth", industries: "all",
    summary: "Social posts, promotions, ads and marketing emails written for your business.",
    problem: "No time or budget for a marketer.",
    example: "\"Tuesday nights are slow\" → three social posts and a promotion idea.",
    availability: "built", requires: ["ai"], hardRequires: ["ai"], route: "/app/write/marketing", setup: [],
  },
  {
    id: "upsell", name: "Upselling Assistant", icon: "TrendingUp", category: "growth", industries: "all",
    summary: "Bundle and add-on ideas based on what you sell and what customers actually buy.",
    problem: "Leaving money on the table on every sale.",
    example: "\"Large-pizza orders rarely include a drink — offer a 2-liter for $2 with any large.\"",
    availability: "built", requires: ["ai"], hardRequires: ["ai"], route: "/app/write/upsell", setup: [],
  },
  {
    id: "insights", name: "Business Insights", icon: "BarChart3", category: "growth", industries: "all",
    summary: "Busy and slow times, top products and services, and customer activity — from your recorded data only.",
    problem: "Running the business on gut feeling.",
    example: "Fridays 6–8 pm are your peak; Tuesdays are much slower; pepperoni leads pizza sales.",
    availability: "built", requires: [], route: "/app/insights", setup: [],
  },
  {
    id: "campaigns", name: "Promotional Messaging", icon: "Send", category: "growth", industries: "all",
    summary: "Send approved promotions to customers who opted in, with automatic opt-out handling.",
    problem: "Reaching past customers without spamming them.",
    example: "Text 84 opted-in customers; STOP replies are honored automatically.",
    availability: "integration", requires: ["sms_provider", "email_provider"], setup: [],
  },

  // ---------- finance ----------
  {
    id: "invoices", name: "Invoices, Quotes & Receipts", icon: "Receipt", category: "finance", industries: "all",
    summary: "Create invoices, quotes and receipts with correct totals, and track what's been paid.",
    problem: "Chasing payments and building quotes in spreadsheets.",
    example: "Quote → accepted → invoice → marked paid, with totals and tax calculated for you.",
    availability: "built", requires: [], route: "/app/finance",
    setup: [
      { key: "taxRatePct", label: "Default tax rate (%)", type: "number", default: 0, min: 0, max: 25 },
      { key: "paymentTermsDays", label: "Payment due after (days)", type: "number", default: 14, min: 0, max: 120 },
      { key: "paymentInstructions", label: "How customers pay you", type: "textarea", help: "Printed on invoices, e.g. \"Check payable to… or Zelle to…\"" },
    ],
  },
  {
    id: "expenses", name: "Expense Tracker", icon: "Wallet", category: "finance", industries: "all",
    summary: "Record expenses, get them categorized, and see revenue vs. expenses by month.",
    problem: "A shoebox of receipts at tax time.",
    example: "\"$86.40 Home Depot — drywall screws\" → Materials & Supplies.",
    availability: "built", requires: [], route: "/app/finance", setup: [],
  },
  {
    id: "payments", name: "Online Payments", icon: "CreditCard", category: "finance", industries: "all",
    summary: "Let customers pay invoices and orders online.", problem: "Waiting for checks.", example: "A pay-now link on every invoice.",
    availability: "integration", requires: ["payments"], setup: [],
  },

  // ---------- industry: restaurant ----------
  {
    id: "menu", name: "Menu Manager", icon: "UtensilsCrossed", category: "industry", industries: ["restaurant"],
    summary: "Your menu and prices — used by online ordering, the phone receptionist and the kitchen.",
    problem: "Menus out of date in three different places.",
    example: "Change a price once; the website, the phone and the kitchen all use it.",
    availability: "built", requires: [], route: "/app/menu", setup: [],
    setupHelp: "Start from the pizzeria starter menu and edit it.",
  },
  {
    id: "online_ordering", name: "Online Ordering", icon: "ShoppingBag", category: "industry", industries: ["restaurant"],
    summary: "Pickup ordering on your public page with live ready-time estimates from your kitchen's real schedule.",
    problem: "Delivery apps take a big cut and quote made-up wait times.",
    example: "A customer builds a pizza, sees \"ready 6:42 PM\", checks out and tracks it live.",
    availability: "built", requires: [], route: "/app/kitchen", setup: [],
    setupHelp: "Needs the Menu Manager with a menu, and the Kitchen Display for ready-time estimates.",
  },
  {
    id: "kitchen_display", name: "Kitchen Display & Scheduling", icon: "ChefHat", category: "industry", industries: ["restaurant"],
    summary: "One live queue for web and phone orders, planned around your cooks and oven — not first-in-first-out.",
    problem: "Paper tickets, a jammed oven and guessed wait times.",
    example: "\"Start #214 next — batch it with #216\", with honest ready times for every customer.",
    availability: "built", requires: [], route: "/app/kitchen",
    setup: [
      { key: "workers", label: "Cooks on the line", type: "number", default: 2, min: 1, max: 12, required: true },
      { key: "ovenSlots", label: "Oven capacity (pizzas at once)", type: "number", default: 6, min: 1, max: 24, required: true },
    ],
  },

  // ---------- industry: real estate ----------
  {
    id: "re_leads", name: "Lead Pipeline", icon: "KanbanSquare", category: "industry", industries: ["real_estate"],
    summary: "Track buyers and sellers from first contact to closing, with follow-up reminders and drafted messages.",
    problem: "Leads go cold because follow-ups slip.",
    example: "Move a lead from \"Showing\" to \"Offer\" and get a follow-up email drafted in one click.",
    availability: "built", requires: [], route: "/app/leads", setup: [],
  },
  {
    id: "re_listings", name: "Listings & Descriptions", icon: "Building2", category: "industry", industries: ["real_estate"],
    summary: "Keep your listings in one place and generate polished, fair-housing-aware descriptions.",
    problem: "Writing listing copy for every property.",
    example: "3 bd / 2 ba, 1,640 sq ft, renovated kitchen → a ready-to-post description.",
    availability: "built", requires: ["ai"], route: "/app/listings", setup: [],
  },

  // ---------- industry: construction / field services ----------
  {
    id: "job_tracker", name: "Job & Project Tracker", icon: "Hammer", category: "industry", industries: ["construction", "cleaning", "automotive"],
    summary: "Track jobs from estimate to completion with customer updates.", problem: "Jobs tracked on a whiteboard.",
    example: "Kitchen remodel: demo done, cabinets Thursday, customer notified.",
    availability: "coming_soon", requires: [], setup: [],
  },
];

export const TOOL_BY_ID = new Map(TOOLS.map((t) => [t.id, t]));

/** Tools offered to a business with these categories (industry tools filtered out otherwise). */
export function toolsForCategories(categories: string[]): ToolDef[] {
  return TOOLS.filter((t) => t.industries === "all" || t.industries.some((i) => categories.includes(i)));
}

export function recommendedTools(categories: string[]): string[] {
  const ids = new Set<string>();
  for (const c of categories) for (const id of BUSINESS_CATEGORIES.find((b) => b.id === c)?.recommended ?? []) ids.add(id);
  if (!ids.size) ["documents", "email_assistant", "tasks", "customers"].forEach((i) => ids.add(i));
  return [...ids].filter((id) => TOOL_BY_ID.get(id)?.availability === "built");
}

/** Default config values for a tool's setup fields. */
export function defaultToolConfig(tool: ToolDef): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of tool.setup) if (f.default !== undefined) out[f.key] = f.default;
  return out;
}

export const ROLES = ["owner", "manager", "staff"] as const;
export type Role = (typeof ROLES)[number];

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
/** Opening hours: "HH:MM" 24h, or null when closed. */
export type Hours = Record<Weekday, { open: string; close: string } | null>;

export const DEFAULT_HOURS: Hours = {
  mon: { open: "09:00", close: "17:00" }, tue: { open: "09:00", close: "17:00" }, wed: { open: "09:00", close: "17:00" },
  thu: { open: "09:00", close: "17:00" }, fri: { open: "09:00", close: "17:00" }, sat: null, sun: null,
};

export const TIMEZONES = [
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles",
  "America/Anchorage", "Pacific/Honolulu", "America/Puerto_Rico", "Europe/London", "UTC",
];

export const BUSINESS_SIZES = ["Just me", "2–5 people", "6–20 people", "21–50 people", "50+ people"];

export const DOC_CATEGORIES = ["Contracts", "Invoices & Receipts", "Licenses & Permits", "Insurance", "Tax", "HR & Staff", "Customers", "Marketing", "Forms", "Letters & Proposals", "Other"];
export const EXPENSE_CATEGORIES = [
  "Materials & Supplies", "Inventory / Cost of Goods", "Rent & Utilities", "Payroll", "Equipment", "Vehicle & Fuel",
  "Marketing & Advertising", "Software & Subscriptions", "Insurance", "Professional Fees", "Meals & Travel", "Taxes & Licenses", "Other",
];
export const LEAD_STAGES = ["new", "contacted", "showing", "offer", "closed", "lost"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const AI_DRAFT_NOTICE =
  "AI-generated draft — review and edit before use. Not legal, tax or accounting advice, and not reviewed by a professional.";
