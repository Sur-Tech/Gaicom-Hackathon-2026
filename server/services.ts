// Wires the platform's services together. Routes, agents and the seed script get
// everything through one Services object, and per-business services are always created
// for an explicit business id.
import { EventEmitter } from "node:events";
import type { DB } from "./db";
import { Auth } from "./auth";
import { Platform } from "./platform";
import { Workspace } from "./workspace";
import { DocumentStore } from "./documents";
import { AI } from "./ai/client";
import { MemoryStore } from "./ai/memory";
import { VoiceService } from "./ai/tts";
import { OrderService } from "./restaurant/orders";
import { StandingOrders } from "./restaurant/standing";
import { WeatherService } from "./weather";
import { Contacts } from "./contacts";
import { OutboundLog } from "./outbound";
import { Mailer } from "./mailer";
import { Caller } from "./caller";
import { Learning } from "./ai/learning";
import { getSetting } from "./db";

export interface ServicesOptions {
  db: DB;
  ai: AI;
  uploadsDir: string;
  clock?: () => number;
  /** Amicable's speaking voice (defaults to the keys in the environment). */
  voice?: VoiceService;
  /** Weather lookups (defaults to Open-Meteo over the network). */
  weatherFetch?: typeof fetch;
  /** Outgoing email (defaults to SMTP settings in the environment; unconfigured = drafts only). */
  mailer?: Mailer;
  /** Outbound calls (defaults to Twilio keys in the environment; unconfigured = no calls). */
  caller?: Caller;
}

export class Services {
  readonly db: DB;
  readonly ai: AI;
  readonly auth: Auth;
  readonly platform: Platform;
  readonly docs: DocumentStore;
  /** What the AI assistant remembers about each person, per business. */
  readonly memory: MemoryStore;
  readonly voice: VoiceService;
  /** Weather and the expected-crowd forecast (Open-Meteo, no key needed). */
  readonly weather: WeatherService;
  readonly mailer: Mailer;
  /** Team & suppliers (not customers): who Amicable can email or call by name or role. */
  readonly contacts: Contacts;
  /** Every email Amicable sent and call it placed (full text and latest status). */
  readonly outbound: OutboundLog;
  /** What Amicable learns from the owner's habits and the business data. */
  readonly learning: Learning;
  readonly caller: Caller;
  /** Regular pickup orders ("every Friday at 6 PM") that place themselves. */
  readonly standing: StandingOrders;
  readonly clock: () => number;
  /** "orders" (businessId, orderIds) whenever any restaurant's orders or plan change. */
  readonly events = new EventEmitter();
  private orderServices = new Map<string, OrderService>();

  constructor(opts: ServicesOptions) {
    this.db = opts.db;
    this.ai = opts.ai;
    this.clock = opts.clock ?? Date.now;
    this.events.setMaxListeners(0);
    this.auth = new Auth(this.db, this.clock);
    this.platform = new Platform(this.db, this.clock, () => this.ai.available);
    this.docs = new DocumentStore(this.db, opts.uploadsDir, this.ai, this.clock);
    this.memory = new MemoryStore(this.db, this.ai, this.clock);
    this.learning = new Learning(this.db, this.memory, this.clock);
    this.voice = opts.voice ?? VoiceService.fromEnv(this.db, fetch, this.clock);
    this.mailer = opts.mailer ?? Mailer.fromEnv();
    this.contacts = new Contacts(this.db, this.clock);
    this.outbound = new OutboundLog(this.db, this.clock);
    this.caller = opts.caller ?? Caller.fromEnv();
    this.standing = new StandingOrders(this.db, (bid) => this.orders(bid), (bid, summary) => this.platform.logActivity(bid, "Amicable", "order", summary, "/app/kitchen"), this.clock);
    this.weather = new WeatherService(this.db, this.platform, opts.weatherFetch ?? fetch, this.clock);
    this.platform.hooks = {
      toolIssues: (bid, toolId) => {
        if (toolId === "online_ordering" || toolId === "menu") {
          if (!getSetting(this.db, bid, "menu")) return ["Set up your menu in the Menu Manager (you can start from the pizzeria template)."];
        }
        if (toolId === "online_ordering" && !this.platform.isEnabled(bid, "kitchen_display")) {
          return ["Turn on Kitchen Display & Scheduling — it calculates the ready times customers see."];
        }
        if (toolId === "ai_receptionist" || toolId === "web_chat") {
          const cfg = this.platform.toolConfig(bid, "appointments");
          if (this.platform.isEnabled(bid, "appointments") && !String(cfg.services ?? "").trim()) {
            return ["List your bookable services in Appointments & Bookings so the AI can book them."];
          }
        }
        return [];
      },
      onToolConfigured: (bid, toolId, config) => {
        if (toolId === "kitchen_display") {
          const workers = Number(config.workers);
          const ovenSlots = Number(config.ovenSlots);
          if (Number.isInteger(workers) && Number.isInteger(ovenSlots)) this.orders(bid).setKitchenConfig({ workers, ovenSlots });
        }
      },
    };
  }

  workspace(businessId: string): Workspace {
    return new Workspace(this.db, businessId, this.clock);
  }

  /** The restaurant order service for one business (cached; emits on the shared bus). */
  orders(businessId: string): OrderService {
    let s = this.orderServices.get(businessId);
    if (!s) {
      s = new OrderService(this.db, businessId, this.clock);
      s.events.on("changed", (ids: string[]) => this.events.emit("orders", businessId, ids));
      this.orderServices.set(businessId, s);
    }
    return s;
  }

  /** Drop cached per-business state after the business's rows were replaced (cloud sync). */
  forgetBusiness(businessId: string): void {
    this.orderServices.delete(businessId);
  }

  /**
   * Place due regular orders, then re-plan every restaurant with an active kitchen (time passing
   * changes the plan). placeStanding picks the businesses whose regular orders this tick places.
   */
  tickKitchens(placeStanding: (bid: string) => boolean = () => true): void {
    for (const bid of this.standing.businessesWithStanding().filter(placeStanding)) {
      try {
        this.standing.placeDue(bid);
      } catch (err) {
        console.error(`[scheduler] regular orders failed for ${bid.slice(0, 8)}:`, err);
      }
    }
    const rows = this.db
      .prepare("SELECT DISTINCT business_id FROM orders WHERE status IN ('confirmed','scheduled','preparing','baking')")
      .all() as { business_id: string }[];
    for (const r of rows) {
      try {
        this.orders(r.business_id).recompute("tick");
      } catch (err) {
        console.error(`[scheduler] recompute failed for ${r.business_id.slice(0, 8)}:`, err);
      }
    }
  }
}
