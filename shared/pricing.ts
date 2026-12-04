// Single source of truth for cart validation, pricing and kitchen-work expansion.
// The server always re-runs this; the browser only uses it for display.
import {
  CRUSTS, MAX_LINES_PER_ORDER, MAX_QTY_PER_LINE, MAX_TOPPINGS_PER_PIZZA, SIZES,
  type Crust, type Menu, type MenuItem, type Size,
} from "./menu";

export interface CartLineInput {
  itemId: string;
  size?: Size | null;
  crust?: Crust | null;
  extraToppings?: string[];
  quantity: number;
  notes?: string | null;
}

export interface PricedLine {
  itemId: string;
  name: string;
  kind: MenuItem["kind"];
  size: Size | null;
  crust: Crust | null;
  /** Default + extra toppings, de-duplicated. */
  toppings: string[];
  extraToppings: string[];
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
  notes: string | null;
  /** Human-readable one-liner, e.g. 'Large Pepperoni, thin crust, + mushrooms'. */
  label: string;
}

export type PriceResult =
  | { ok: true; lines: PricedLine[]; subtotalCents: number; taxCents: number; totalCents: number }
  | { ok: false; errors: string[] };

export function cleanText(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  // Strip control characters, collapse whitespace.
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function priceCart(menu: Menu, lines: CartLineInput[]): PriceResult {
  const errors: string[] = [];
  if (!Array.isArray(lines) || lines.length === 0) return { ok: false, errors: ["The order has no items."] };
  if (lines.length > MAX_LINES_PER_ORDER) return { ok: false, errors: [`At most ${MAX_LINES_PER_ORDER} lines per order.`] };

  const priced: PricedLine[] = [];
  lines.forEach((line, i) => {
    const where = `Item ${i + 1}`;
    const item = menu.items.find((m) => m.id === line.itemId);
    if (!item) {
      errors.push(`${where}: "${line.itemId}" is not on the menu.`);
      return;
    }
    const qty = line.quantity;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_LINE) {
      errors.push(`${where} (${item.name}): quantity must be a whole number from 1 to ${MAX_QTY_PER_LINE}.`);
      return;
    }
    const notes = cleanText(line.notes);

    if (item.kind !== "pizza") {
      if (line.size || line.crust || (line.extraToppings && line.extraToppings.length)) {
        errors.push(`${where} (${item.name}): sizes, crusts and toppings only apply to pizzas.`);
        return;
      }
      priced.push({
        itemId: item.id, name: item.name, kind: item.kind, size: null, crust: null,
        toppings: [], extraToppings: [], quantity: qty,
        unitPriceCents: item.priceCents, lineTotalCents: item.priceCents * qty, notes,
        label: item.name,
      });
      return;
    }

    const size = line.size;
    if (!size || !SIZES.includes(size)) {
      errors.push(`${where} (${item.name}): choose a size (${SIZES.join(", ")}).`);
      return;
    }
    const crustId: Crust = line.crust ?? "hand_tossed";
    const crust = menu.crusts.find((c) => c.id === crustId);
    if (!crust || !CRUSTS.includes(crustId)) {
      errors.push(`${where} (${item.name}): unknown crust "${crustId}".`);
      return;
    }
    if (!crust.sizes.includes(size)) {
      const sizeLabels = crust.sizes.map((s) => menu.sizes.find((x) => x.id === s)?.label ?? s).join(" or ");
      errors.push(`${where} (${item.name}): ${crust.label} crust only comes in ${sizeLabels}.`);
      return;
    }
    const extras = [...new Set(line.extraToppings ?? [])];
    const unknown = extras.filter((t) => !menu.toppings.some((x) => x.id === t));
    if (unknown.length) {
      errors.push(`${where} (${item.name}): unknown topping(s): ${unknown.join(", ")}.`);
      return;
    }
    const alreadyOn = extras.filter((t) => item.defaultToppings.includes(t));
    if (alreadyOn.length) {
      errors.push(`${where} (${item.name}): ${alreadyOn.join(", ")} already come on this pizza.`);
      return;
    }
    const toppings = [...item.defaultToppings, ...extras];
    if (toppings.length > MAX_TOPPINGS_PER_PIZZA) {
      errors.push(`${where} (${item.name}): at most ${MAX_TOPPINGS_PER_PIZZA} toppings per pizza.`);
      return;
    }
    const unit = item.priceCents[size] + crust.surchargeCents + extras.length * menu.toppingPriceCents[size];
    const sizeLabel = menu.sizes.find((s) => s.id === size)!.label;
    const extraLabel = extras.length
      ? ` + ${extras.map((t) => menu.toppings.find((x) => x.id === t)!.label.toLowerCase()).join(", ")}`
      : "";
    const crustLabel = crustId === "hand_tossed" ? "" : `, ${crust.label.toLowerCase()} crust`;
    priced.push({
      itemId: item.id, name: item.name, kind: "pizza", size, crust: crustId,
      toppings, extraToppings: extras, quantity: qty,
      unitPriceCents: unit, lineTotalCents: unit * qty, notes,
      label: `${sizeLabel} ${item.name}${crustLabel}${extraLabel}`,
    });
  });

  if (errors.length) return { ok: false, errors };
  const subtotalCents = priced.reduce((s, l) => s + l.lineTotalCents, 0);
  const taxCents = Math.round(subtotalCents * menu.taxRate);
  return { ok: true, lines: priced, subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

/** One physical thing the kitchen makes (quantity is already expanded). */
export interface WorkUnit {
  /** Identical units share a signature — used for batching identical pizzas. */
  sig: string;
  label: string;
  prepMin: number;
  /** 0 = no oven needed. */
  bakeMin: number;
}

export function expandUnits(menu: Menu, lines: Pick<PricedLine, "itemId" | "size" | "crust" | "toppings" | "quantity" | "label">[]): WorkUnit[] {
  const units: WorkUnit[] = [];
  for (const line of lines) {
    const item = menu.items.find((m) => m.id === line.itemId);
    if (!item) continue;
    let prepMin: number;
    let bakeMin: number;
    let sig: string;
    if (item.kind === "pizza" && line.size) {
      const crust = menu.crusts.find((c) => c.id === (line.crust ?? "hand_tossed"))!;
      prepMin = menu.pizzaPrepMin[line.size] + crust.prepExtraMin + line.toppings.length * menu.toppingPrepMin;
      bakeMin = menu.pizzaBakeMin[line.size] + crust.bakeExtraMin;
      sig = `pizza|${line.size}|${crust.id}|${[...line.toppings].sort().join("+")}`;
    } else if (item.kind !== "pizza") {
      prepMin = item.prepMin;
      bakeMin = item.bakeMin;
      sig = `item|${item.id}`;
    } else {
      continue;
    }
    for (let i = 0; i < line.quantity; i++) units.push({ sig, label: line.label, prepMin, bakeMin });
  }
  return units;
}
