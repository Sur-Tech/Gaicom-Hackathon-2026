// Restaurant menu manager: load the starter template, edit names, prices and availability.
import { useState } from "react";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, Card, Empty, ErrorNote, Icon, Modal, Note, PageHeader, Spinner, money, useAction, useLoad } from "../../components/ui";
import { SIZES, type Menu, type MenuItem } from "../../../shared/menu";

function ItemEditor({ item, onClose, onSaved }: { item: MenuItem; onClose: () => void; onSaved: (i: MenuItem) => void }) {
  const { b } = useBiz();
  const [name, setName] = useState(item.name);
  const [description, setDescription] = useState(item.description);
  const [prices, setPrices] = useState<Record<string, string>>(
    item.kind === "pizza" ? Object.fromEntries(SIZES.map((s) => [s, (item.priceCents[s] / 100).toFixed(2)])) : { one: (item.priceCents / 100).toFixed(2) },
  );
  const { busy, error, run } = useAction();
  const save = async () => {
    const c = (v: string) => Math.round(Number(v) * 100);
    const priceCents = item.kind === "pizza" ? Object.fromEntries(SIZES.map((s) => [s, c(prices[s])])) : c(prices.one);
    const r = await run(() => api<MenuItem>(b(`/menu/items/${item.id}`), { method: "PUT", body: { name, description, priceCents } }));
    if (r) { onSaved(r); onClose(); }
  };
  return (
    <Modal title={`Edit ${item.name}`} onClose={onClose}>
      <label className="ui-field"><span className="ui-label">Name</span><input className="in" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></label>
      <label className="ui-field"><span className="ui-label">Description</span><textarea className="in" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} /></label>
      <div className="form-grid">
        {Object.keys(prices).map((k) => (
          <label key={k} className="ui-field"><span className="ui-label">{k === "one" ? "Price ($)" : `${k[0].toUpperCase()}${k.slice(1)} ($)`}</span>
            <input className="in" type="number" min={0} step="0.01" value={prices[k]} onChange={(e) => setPrices({ ...prices, [k]: e.target.value })} /></label>
        ))}
      </div>
      <ErrorNote error={error} />
      <div className="row"><button className="b b-primary" disabled={busy} onClick={save}>Save</button><button className="b" onClick={onClose}>Cancel</button></div>
    </Modal>
  );
}

export default function MenuPage() {
  const { b, can } = useBiz();
  const { data, error, setData } = useLoad<{ menu: Menu | null; template: number; today?: string; specials?: { date: string; itemIds: string[]; note: string | null }[] }>(b("/menu"));
  const [editing, setEditing] = useState<MenuItem | null>(null);
  const act = useAction();
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Spinner />;
  const menu = data.menu;
  const loadTemplate = async (replace: boolean) => {
    if (replace && !confirm("Replace your whole menu with the starter template? Your current names and prices will be lost.")) return;
    const r = await act.run(() => api<{ menu: Menu }>(b("/menu/template"), { body: { replace } }));
    if (r) setData({ ...data, menu: r.menu });
  };
  const replaceItem = (i: MenuItem) => menu && setData({ ...data, menu: { ...menu, items: menu.items.map((x) => (x.id === i.id ? i : x)) } });
  const toggle = async (item: MenuItem) => {
    const r = await act.run(() => api<MenuItem>(b(`/menu/items/${item.id}`), { method: "PUT", body: { available: item.available === false } }));
    if (r) replaceItem(r);
  };
  const groups: [string, MenuItem[]][] = menu ? [["Pizzas", menu.items.filter((i) => i.kind === "pizza")], ["Sides", menu.items.filter((i) => i.kind === "side")], ["Drinks", menu.items.filter((i) => i.kind === "drink")], ["Desserts", menu.items.filter((i) => i.kind === "dessert")]] : [];
  return (
    <>
      <PageHeader title="Menu" icon="UtensilsCrossed" subtitle="What online ordering, the phone receptionist and chat can sell. Turn items off when you run out." actions={menu && can("owner") ? <button className="b b-danger" onClick={() => loadTemplate(true)} disabled={act.busy}>Reset to template</button> : undefined} />
      <ErrorNote error={act.error} />
      {!menu ? (
        <Card><Empty icon="UtensilsCrossed" title="No menu yet">
          <p className="small">Start from the pizzeria template ({data.template} items) and edit names and prices.</p>
          {can("manager") && <button className="b b-primary" style={{ marginTop: 8 }} onClick={() => loadTemplate(false)} disabled={act.busy}>Load starter menu</button>}
        </Empty></Card>
      ) : (
        <>
          {menu.isDemoData && <Note tone="info">Starter prices are examples — update them to your real prices before taking orders.</Note>}
          {!!data.specials?.length && (
            <Card title="Specials">
              <div className="list">
                {data.specials.map((sp) => (
                  <div key={sp.date} className="list-item">
                    <div className="main">
                      <b>{sp.date === data.today ? "Today" : new Date(`${sp.date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" })}</b>
                      <span>{sp.itemIds.map((id) => menu.items.find((m) => m.id === id)?.name ?? id).join(", ")}{sp.note ? ` · ${sp.note}` : ""}</span>
                    </div>
                    <Badge tone="violet">Special</Badge>
                  </div>
                ))}
              </div>
            </Card>
          )}
          {groups.filter(([, l]) => l.length).map(([label, list]) => (
            <Card key={label} title={label} pad={false}>
              <div className="list">
                {list.map((it) => (
                  <div key={it.id} className="list-item" style={{ opacity: it.available === false ? 0.55 : 1 }}>
                    <div className="main"><b>{it.name}</b><span>{it.description}</span></div>
                    <span className="small tabular nowrap">{it.kind === "pizza" ? `${money(it.priceCents.small)}–${money(it.priceCents.xlarge)}` : money(it.priceCents)}</span>
                    {it.available === false && <Badge tone="amber">Sold out</Badge>}
                    {can("manager") && (
                      <>
                        <button className="b b-sm" disabled={act.busy} onClick={() => toggle(it)}>{it.available === false ? "Back in stock" : "Mark sold out"}</button>
                        <button className="icon-btn" onClick={() => setEditing(it)} aria-label={`Edit ${it.name}`}><Icon name="Pencil" size={16} /></button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </Card>
          ))}
        </>
      )}
      {editing && <ItemEditor item={editing} onClose={() => setEditing(null)} onSaved={replaceItem} />}
    </>
  );
}
