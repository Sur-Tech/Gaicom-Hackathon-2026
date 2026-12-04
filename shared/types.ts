// Types shared by the API, the kitchen display, the website and the phone agent.
import type { Crust, Size } from "./menu";
import type { CartLineInput } from "./pricing";

/**
 * Order lifecycle. Every channel uses the same states.
 *   confirmed  – accepted and persisted (the customer confirmed it)
 *   scheduled  – the engine has planned it and promised a ready time
 *   preparing  – a cook has started assembling it
 *   baking     – in the oven
 *   ready      – on the pickup shelf
 *   completed  – picked up
 *   cancelled  – cancelled by staff
 * (A phone order that is still being discussed is a draft inside the call; it is never
 *  written to the orders table until the caller confirms it.)
 */
export const ORDER_STATUSES = ["confirmed", "scheduled", "preparing", "baking", "ready", "completed", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const ACTIVE_STATUSES: OrderStatus[] = ["confirmed", "scheduled", "preparing", "baking"];

export type OrderSource = "web" | "phone";

export interface OrderLine {
  itemId: string;
  name: string;
  kind: string;
  size: Size | null;
  crust: Crust | null;
  toppings: string[];
  extraToppings: string[];
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
  notes: string | null;
  label: string;
}

export interface QuoteInfo {
  ok: true;
  waitMin: number;
  promisedAt: number;
  confidence: "normal" | "busy";
  rangeMaxAt: number | null;
  mode: "fast_track" | "queued";
}
export type QuoteResponse =
  | { ok: true; subtotalCents: number; taxCents: number; totalCents: number; lines: OrderLine[]; quote: QuoteInfo | { ok: false; reason: string } }
  | { ok: false; errors: string[] };

/** What a customer may see about their own order. */
export interface PublicOrder {
  id: string;
  number: number;
  source: OrderSource;
  status: OrderStatus;
  customerName: string;
  lines: OrderLine[];
  notes: string | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  createdAt: number;
  /** The time promised when the order was placed. */
  promisedAt: number | null;
  /** The current customer-facing ready time (changes only for meaningful shifts). */
  quotedAt: number | null;
  readyAt: number | null;
  completedAt: number | null;
  cancelledAt: number | null;
  /** Ready-time revisions, newest last. */
  etaRevisions: { at: number; from: number; to: number }[];
}

export interface KitchenOrder extends PublicOrder {
  phone: string | null;
  version: number;
  startedAt: number | null;
  bakeStartedAt: number | null;
  plan: {
    sequence: number;
    worker: number;
    prepStartAt: number;
    prepEndAt: number;
    ovenInAt: number | null;
    ovenOutAt: number | null;
    readyAt: number;
    lateByMin: number;
    batchedWith: string | null;
    batchedWithNumber: number | null;
  } | null;
  usesOven: boolean;
}

export interface KitchenConfigDTO {
  workers: number;
  ovenSlots: number;
  finishMin: number;
  promiseBufferMin: number;
}

export interface KitchenBoard {
  now: number;
  config: KitchenConfigDTO;
  paceFactor: number;
  paceSamples: number;
  /** Active orders in recommended start sequence. */
  active: KitchenOrder[];
  /** Ready, waiting for pickup. */
  ready: KitchenOrder[];
  /** Recently completed or cancelled (most recent first). */
  recent: KitchenOrder[];
  oven: { slot: number; start: number; end: number; orderId: string; number: number; label: string }[];
  prep: { worker: number; start: number; end: number; orderId: string; number: number }[];
  /** Quote a new single large pizza would get right now (for the header). */
  currentWaitMin: number | null;
}

export interface CreateOrderInput {
  source: OrderSource;
  customerName: string;
  phone?: string | null;
  notes?: string | null;
  lines: CartLineInput[];
  idempotencyKey: string;
  smsOptIn?: boolean;
  callId?: string | null;
}
