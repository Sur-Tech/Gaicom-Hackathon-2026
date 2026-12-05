import { useState, type FormEvent } from "react";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Markdown } from "../../components/Markdown";
import { AiOffNote, Badge, Card, Empty, ErrorNote, Field, Icon, Modal, PageHeader, Spinner, copyText, money, useAction, useLoad } from "../../components/ui";
import type { Listing } from "../../../shared/platformTypes";

const STATUS: Record<Listing["status"], string> = { coming_soon: "Coming soon", active: "Active", pending: "Pending", sold: "Sold", off_market: "Off market" };

function ListingForm({ initial, onDone, onCancel }: { initial?: Listing; onDone: () => void; onCancel: () => void }) {
  const { b } = useBiz();
  const [f, setF] = useState({
    address: initial?.address ?? "", price: initial?.priceCents != null ? String(initial.priceCents / 100) : "", beds: initial?.beds?.toString() ?? "", baths: initial?.baths?.toString() ?? "",
    sqft: initial?.sqft?.toString() ?? "", features: initial?.features ?? "", description: initial?.description ?? "", status: initial?.status ?? "active",
  });
  const { busy, error, run } = useAction();
  const num = (v: string) => (v.trim() === "" ? null : Number(v));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      address: f.address, priceCents: f.price.trim() ? Math.round(Number(f.price) * 100) : null, beds: num(f.beds), baths: num(f.baths), sqft: f.sqft.trim() ? Math.round(Number(f.sqft)) : null,
      features: f.features || null, description: f.description || null, status: f.status,
    };
    if (await run(() => api(initial ? b(`/listings/${initial.id}`) : b("/listings"), { method: initial ? "PUT" : "POST", body }))) onDone();
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Address" required><input className="in" required value={f.address} onChange={set("address")} /></Field>
      <div className="form-grid">
        <Field label="Price ($)"><input className="in" type="number" min={0} step="1" value={f.price} onChange={set("price")} /></Field>
        <Field label="Beds"><input className="in" type="number" min={0} step="1" value={f.beds} onChange={set("beds")} /></Field>
        <Field label="Baths"><input className="in" type="number" min={0} step="0.5" value={f.baths} onChange={set("baths")} /></Field>
        <Field label="Sq ft"><input className="in" type="number" min={0} step="1" value={f.sqft} onChange={set("sqft")} /></Field>
        <Field label="Status"><select className="in" value={f.status} onChange={set("status")}>{Object.entries(STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      </div>
      <Field label="Features" help="Facts only — the AI description uses exactly these."><textarea className="in" rows={3} value={f.features} onChange={set("features")} /></Field>
      <Field label="Description"><textarea className="in" rows={5} value={f.description} onChange={set("description")} /></Field>
      <ErrorNote error={error} />
      <div className="row"><button className="b b-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button><button type="button" className="b" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export default function ListingsPage() {
  const { b, aiAvailable } = useBiz();
  const { data, error, reload } = useLoad<Listing[]>(b("/listings"));
  const [editing, setEditing] = useState<Listing | "new" | null>(null);
  const [desc, setDesc] = useState<{ listing: Listing; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const act = useAction();
  const describe = async (l: Listing) => {
    const r = await act.run(() => api<{ text: string }>(b(`/listings/${l.id}/describe`), { body: {} }));
    if (r) setDesc({ listing: l, text: r.text });
  };
  const useDesc = async () => {
    if (!desc) return;
    if (await act.run(() => api(b(`/listings/${desc.listing.id}`), { method: "PUT", body: { description: desc.text } }))) { setDesc(null); reload(); }
  };
  return (
    <>
      <PageHeader title="Listings" icon="House" subtitle="Your properties. The AI can write listing descriptions from the facts you enter." actions={<button className="b b-primary" onClick={() => setEditing("new")}><Icon name="Plus" size={16} /> Add listing</button>} />
      <AiOffNote available={aiAvailable} />
      <ErrorNote error={error ?? act.error} />
      {!data ? <Spinner /> : data.length === 0 ? <Card><Empty icon="House" title="No listings yet" /></Card> : (
        <div className="grid-2">
          {data.map((l) => (
            <Card key={l.id} title={l.address} actions={<Badge tone={l.status === "active" ? "green" : l.status === "pending" ? "amber" : "gray"}>{STATUS[l.status]}</Badge>}>
              <div className="stack-sm">
                <div className="row small"><b style={{ fontSize: "1.15rem" }}>{money(l.priceCents)}</b><span className="muted">{[l.beds != null && `${l.beds} bd`, l.baths != null && `${l.baths} ba`, l.sqft != null && `${l.sqft.toLocaleString()} sq ft`].filter(Boolean).join(" · ")}</span></div>
                {l.features && <p className="small muted">{l.features}</p>}
                {l.description && <p className="small" style={{ display: "-webkit-box", WebkitLineClamp: 4, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{l.description}</p>}
                <div className="row">
                  <button className="b b-sm" onClick={() => setEditing(l)}>Edit</button>
                  <button className="b b-sm" disabled={act.busy || !aiAvailable} onClick={() => describe(l)}><Icon name="Sparkles" size={14} /> {act.busy ? "Writing…" : "Write description"}</button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      {editing && <Modal title={editing === "new" ? "Add listing" : "Edit listing"} onClose={() => setEditing(null)} wide><ListingForm initial={editing === "new" ? undefined : editing} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); reload(); }} /></Modal>}
      {desc && (
        <Modal title={`Description · ${desc.listing.address}`} onClose={() => setDesc(null)} wide>
          <Markdown text={desc.text} />
          <p className="tiny faint">Written from the facts you entered. Check it before publishing.</p>
          <div className="row">
            <button className="b b-primary" onClick={useDesc} disabled={act.busy}>Use as listing description</button>
            <button className="b" onClick={async () => { setCopied(await copyText(desc.text)); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy"}</button>
          </div>
        </Modal>
      )}
    </>
  );
}
