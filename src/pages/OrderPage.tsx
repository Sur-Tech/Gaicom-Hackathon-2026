import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useDialog } from "../components/useDialog";
import { clock, money, newKey } from "../format";
import type { Crust, Menu, MenuItem, PizzaItem, Size } from "../../shared/menu";
import { priceCart, type CartLineInput } from "../../shared/pricing";
import type { PublicOrder, QuoteInfo, QuoteResponse } from "../../shared/types";

interface CartLine extends CartLineInput {
  key: string;
}

const cartKey = (slug: string) => `stormdesk.cart.v2.${slug}`;

function loadCart(slug: string): CartLine[] {
  try {
    const raw = localStorage.getItem(cartKey(slug));
    return raw ? (JSON.parse(raw) as CartLine[]) : [];
  } catch {
    return [];
  }
}

function PizzaBuilder({ menu, item, initial, onClose, onSave }: {
  menu: Menu;
  item: PizzaItem;
  initial?: CartLine;
  onClose: () => void;
  onSave: (line: CartLine) => void;
}) {
  const [size, setSize] = useState<Size>(initial?.size ?? "large");
  const [crust, setCrust] = useState<Crust>(initial?.crust ?? "hand_tossed");
  const [extras, setExtras] = useState<string[]>(initial?.extraToppings ?? []);
  const [qty, setQty] = useState(initial?.quantity ?? 1);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const crustInfo = menu.crusts.find((c) => c.id === crust)!;
  const crustOk = crustInfo.sizes.includes(size);

  const line: CartLine = { key: initial?.key ?? newKey(), itemId: item.id, size, crust, extraToppings: extras, quantity: qty, notes: notes || null };
  const priced = priceCart(menu, [line]);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialog(dialogRef, onClose);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card modal" role="dialog" aria-modal="true" aria-labelledby="builder-title" onClick={(e) => e.stopPropagation()} ref={dialogRef}>
        <header>
          <div>
            <h2 id="builder-title">{item.name}</h2>
            <p className="muted small" style={{ marginTop: 4 }}>{item.description}</p>
          </div>
          <button className="btn-link" onClick={onClose} aria-label="Close">Close</button>
        </header>

        <div className="field">
          <label>Size</label>
          <div className="seg">
            {menu.sizes.map((s) => (
              <button key={s.id} type="button" aria-pressed={size === s.id} onClick={() => setSize(s.id)}>
                {s.label}
                <small>{money(item.priceCents[s.id])}</small>
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label>Crust</label>
          <div className="seg">
            {menu.crusts.map((c) => (
              <button key={c.id} type="button" aria-pressed={crust === c.id} disabled={!c.sizes.includes(size)} onClick={() => setCrust(c.id)}
                title={!c.sizes.includes(size) ? `Only in ${c.sizes.join(" / ")}` : undefined}>
                {c.label}
                <small>{c.surchargeCents ? `+${money(c.surchargeCents)}` : "included"}</small>
              </button>
            ))}
          </div>
          {!crustOk && <p className="small" style={{ color: "var(--red-dark)" }}>{crustInfo.label} isn't available in this size — pick another crust.</p>}
        </div>

        <div className="field">
          <label>
            Extra toppings <span className="faint small">· {money(menu.toppingPriceCents[size])} each</span>
          </label>
          {item.defaultToppings.length > 0 && (
            <p className="small muted">Comes with {item.defaultToppings.map((t) => menu.toppings.find((x) => x.id === t)?.label.toLowerCase()).join(", ")}.</p>
          )}
          <div className="toppings">
            {menu.toppings
              .filter((t) => !item.defaultToppings.includes(t.id))
              .map((t) => {
                const on = extras.includes(t.id);
                return (
                  <label key={t.id} className={on ? "on" : ""}>
                    <input type="checkbox" checked={on} onChange={() => setExtras(on ? extras.filter((x) => x !== t.id) : [...extras, t.id])} />
                    {t.label}
                  </label>
                );
              })}
          </div>
        </div>

        <div className="field">
          <label htmlFor="item-notes">Special instructions</label>
          <textarea id="item-notes" className="textarea" maxLength={200} placeholder="e.g. well done, light sauce, no onions"
            value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>

        {!priced.ok && crustOk && <div className="alert alert-error">{priced.errors.join(" ")}</div>}

        <div style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
          <div className="stepper" aria-label="Quantity">
            <button type="button" onClick={() => setQty(Math.max(1, qty - 1))} aria-label="One fewer">−</button>
            <span className="tabular">{qty}</span>
            <button type="button" onClick={() => setQty(Math.min(20, qty + 1))} aria-label="One more">+</button>
          </div>
          <button className="btn btn-primary btn-lg" disabled={!priced.ok} onClick={() => onSave(line)}>
            {initial ? "Update" : "Add to order"} · {priced.ok ? money(priced.subtotalCents) : "—"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function OrderPage() {
  const navigate = useNavigate();
  const { slug = "" } = useParams();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>(() => loadCart(slug));
  const [editing, setEditing] = useState<{ item: PizzaItem; line?: CartLine } | null>(null);
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [smsOptIn, setSmsOptIn] = useState(false);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; details?: string[] } | null>(null);
  const submission = useRef<{ key: string; payload: string } | null>(null);

  useEffect(() => {
    api<Menu>(`/api/public/${slug}/menu`)
      .then((m) => { setMenu(m); document.title = `Order · ${m.restaurant}`; })
      .catch((e: Error) => setMenuError(e.message));
  }, []);

  useEffect(() => {
    localStorage.setItem(cartKey(slug), JSON.stringify(cart));
  }, [cart]);

  // Live server-side price + ready-time quote for the current cart.
  const cartLines = useMemo(() => cart.map(({ key: _k, ...l }) => l), [cart]);
  const cartJson = JSON.stringify(cartLines);
  useEffect(() => {
    if (!cartLines.length) {
      setQuote(null);
      return;
    }
    const ctrl = new AbortController();
    let stop = false;
    const run = () => {
      setQuoteLoading(true);
      api<QuoteResponse>(`/api/public/${slug}/quote`, { body: { lines: cartLines }, signal: ctrl.signal })
        .then((q) => !stop && setQuote(q))
        .catch((e) => {
          if ((e as Error).name !== "AbortError" && !stop) setQuote({ ok: false, errors: [(e as Error).message] });
        })
        .finally(() => !stop && setQuoteLoading(false));
    };
    const first = setTimeout(run, 250);
    const refresh = setInterval(run, 20_000); // the kitchen keeps moving
    return () => {
      stop = true;
      ctrl.abort();
      clearTimeout(first);
      clearInterval(refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartJson]);

  const add = (item: MenuItem) => {
    if (item.kind === "pizza") {
      setEditing({ item });
      return;
    }
    const existing = cart.find((l) => l.itemId === item.id && !l.notes);
    if (existing) setCart(cart.map((l) => (l === existing ? { ...l, quantity: Math.min(20, l.quantity + 1) } : l)));
    else setCart([...cart, { key: newKey(), itemId: item.id, quantity: 1 }]);
  };

  const setQty = (key: string, q: number) =>
    setCart(q <= 0 ? cart.filter((l) => l.key !== key) : cart.map((l) => (l.key === key ? { ...l, quantity: Math.min(20, q) } : l)));

  const submit = async () => {
    setSubmitError(null);
    if (!name.trim()) {
      setSubmitError({ message: "Please add a name for the order." });
      return;
    }
    const body = { customerName: name.trim(), phone: phone.trim() || null, notes: notes.trim() || null, lines: cartLines, smsOptIn: smsOptIn && !!phone.trim() };
    const payload = JSON.stringify(body);
    // Same payload → same idempotency key, so a retry after a timeout can't double-order.
    if (!submission.current || submission.current.payload !== payload) submission.current = { key: newKey(), payload };
    setSubmitting(true);
    try {
      const res = await api<{ order: PublicOrder; token: string; quote: QuoteInfo }>(`/api/public/${slug}/orders`, {
        body: { ...body, idempotencyKey: submission.current.key },
      });
      setCart([]);
      localStorage.removeItem(cartKey(slug));
      submission.current = null;
      navigate(`/b/${slug}/order/${res.order.id}?t=${encodeURIComponent(res.token)}`);
    } catch (e) {
      const err = e as ApiError;
      setSubmitError({ message: err.message, details: err.details });
    } finally {
      setSubmitting(false);
    }
  };

  if (menuError) return <main className="page"><div className="alert alert-error">{menuError}</div></main>;
  if (!menu) return <main className="page"><p className="muted">Loading menu…</p></main>;

  const sections: { title: string; kinds: MenuItem["kind"][] }[] = [
    { title: "Pizzas", kinds: ["pizza"] },
    { title: "Sides", kinds: ["side"] },
    { title: "Desserts & drinks", kinds: ["dessert", "drink"] },
  ];
  const itemOf = (id: string) => menu.items.find((i) => i.id === id)!;
  const hasPizza = cart.some((l) => itemOf(l.itemId)?.kind === "pizza");
  const hasSide = cart.some((l) => itemOf(l.itemId)?.kind === "side");
  const hasDrink = cart.some((l) => itemOf(l.itemId)?.kind === "drink");
  const upsell = hasPizza && !hasSide ? itemOf("garlic_knots") : hasPizza && !hasDrink ? itemOf("soda_2l") : null;
  const q = quote?.ok ? quote.quote : null;
  const itemCount = cart.reduce((s, l) => s + l.quantity, 0);

  return (
    <main className="page">
      <div className="order-layout">
        <div>
          <Link to={`/b/${slug}`} className="small">← {menu?.restaurant ?? "Back"}</Link>
          <h1 style={{ fontSize: "1.9rem", marginBottom: 6 }}>Order for pickup</h1>
          <p className="muted" style={{ marginBottom: 24 }}>Ready times come straight from the kitchen's live schedule.</p>
          {sections.map((sec) => (
            <section key={sec.title} className="menu-section">
              <h2>{sec.title}</h2>
              <div className="menu-grid">
                {menu.items
                  .filter((i) => sec.kinds.includes(i.kind))
                  .map((item) => (
                    <article key={item.id} className="card menu-item">
                      <h3>{item.name}</h3>
                      <p className="muted small">{item.description}</p>
                      <div className="row">
                        <span className="price">{item.kind === "pizza" ? `from ${money(item.priceCents.small)}` : money(item.priceCents)}</span>
                        <button className="btn btn-ghost" onClick={() => add(item)}>{item.kind === "pizza" ? "Customize" : "Add"}</button>
                      </div>
                    </article>
                  ))}
              </div>
            </section>
          ))}
        </div>

        <aside className="card cart" aria-label="Your order">
          <h2>
            Your order <span className="faint small">{itemCount} {itemCount === 1 ? "item" : "items"}</span>
          </h2>

          {cart.length === 0 ? (
            <div className="empty">Your cart is empty. Pick a pizza to get started.</div>
          ) : (
            <div className="cart-lines">
              {cart.map((l) => {
                const p = priceCart(menu, [l]);
                const item = itemOf(l.itemId);
                return (
                  <div key={l.key} className="cart-line">
                    <div>
                      <div style={{ fontWeight: 650 }}>{p.ok ? p.lines[0].label : item?.name}</div>
                      {item?.kind === "pizza" && (
                        <button className="btn-link small" onClick={() => setEditing({ item: item as PizzaItem, line: l })}>Edit</button>
                      )}
                    </div>
                    <div style={{ textAlign: "right", display: "grid", gap: 6, justifyItems: "end" }}>
                      <span className="tabular">{p.ok ? money(p.subtotalCents) : ""}</span>
                      <div className="stepper">
                        <button onClick={() => setQty(l.key, l.quantity - 1)} aria-label="One fewer">−</button>
                        <span className="tabular">{l.quantity}</span>
                        <button onClick={() => setQty(l.key, l.quantity + 1)} aria-label="One more">+</button>
                      </div>
                    </div>
                    {l.notes && <div className="note">“{l.notes}”</div>}
                  </div>
                );
              })}
            </div>
          )}

          {upsell && (
            <div className="upsell">
              <span>Add {upsell.name.toLowerCase()}? <b>{money(upsell.kind !== "pizza" ? upsell.priceCents : 0)}</b></span>
              <button className="btn btn-ghost" style={{ minHeight: 36 }} onClick={() => add(upsell)}>Add</button>
            </div>
          )}

          {cart.length > 0 && quote && !quote.ok && <div className="alert alert-error">{quote.errors.join(" ")}</div>}

          {cart.length > 0 && q && (
            q.ok ? (
              <div className={`eta ${q.confidence === "busy" ? "busy" : ""}`} aria-live="polite">
                <div>
                  <div className="small">{q.confidence === "busy" ? "Busy right now — estimated ready" : "Estimated ready"}</div>
                  <strong className="tabular">
                    {clock(q.promisedAt)}
                    {q.rangeMaxAt ? `–${clock(q.rangeMaxAt)}` : ""}
                  </strong>
                </div>
                <div className="small" style={{ marginLeft: "auto", textAlign: "right" }}>
                  about <b className="tabular">{q.waitMin}</b> min
                  <br />
                  <span className="faint">{quoteLoading ? "updating…" : "live"}</span>
                </div>
              </div>
            ) : (
              <div className="alert alert-warn">{q.reason} We can't promise a time right now.</div>
            )
          )}

          {quote?.ok && (
            <div className="totals tabular">
              <div><span>Subtotal</span><span>{money(quote.subtotalCents)}</span></div>
              <div><span>Tax</span><span>{money(quote.taxCents)}</span></div>
              <div className="grand"><span>Total (pay at pickup)</span><span>{money(quote.totalCents)}</span></div>
            </div>
          )}

          {cart.length > 0 && (
            <form
              style={{ display: "grid", gap: 12 }}
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <div className="field">
                <label htmlFor="name">Name for the order</label>
                <input id="name" className="input" autoComplete="given-name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="phone">Phone <span className="faint small">(optional)</span></label>
                <input id="phone" className="input" type="tel" autoComplete="tel" maxLength={20} value={phone} onChange={(e) => setPhone(e.target.value)} />
              </div>
              <label className="check">
                <input type="checkbox" checked={smsOptIn} disabled={!phone.trim()} onChange={(e) => setSmsOptIn(e.target.checked)} />
                <span>Text me occasional deals from {menu?.restaurant ?? "this restaurant"}. Up to 4 msgs/month. Reply STOP to opt out. Not required to order.</span>
              </label>
              <div className="field">
                <label htmlFor="notes">Order notes <span className="faint small">(optional)</span></label>
                <input id="notes" className="input" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. extra napkins" />
              </div>
              {submitError && (
                <div className="alert alert-error" role="alert">
                  {submitError.message}
                  {submitError.details && <ul>{submitError.details.map((d) => <li key={d}>{d}</li>)}</ul>}
                </div>
              )}
              <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={submitting || !quote?.ok || (q ? !q.ok : true)}>
                {submitting ? "Placing order…" : `Place order${quote?.ok ? ` · ${money(quote.totalCents)}` : ""}`}
              </button>
            </form>
          )}
        </aside>
      </div>

      {editing && (
        <PizzaBuilder
          menu={menu}
          item={editing.item}
          initial={editing.line}
          onClose={() => setEditing(null)}
          onSave={(line) => {
            setCart(editing.line ? cart.map((l) => (l.key === line.key ? line : l)) : [...cart, line]);
            setEditing(null);
          }}
        />
      )}
    </main>
  );
}
