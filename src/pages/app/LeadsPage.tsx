// Real-estate lead pipeline: a kanban of customers by stage.
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import { useBiz } from "../../session";
import { Badge, ErrorNote, Icon, Modal, PageHeader, Spinner, ago, useAction, useLoad } from "../../components/ui";
import { LEAD_STAGES, type LeadStage } from "../../../shared/platform";
import type { Customer } from "../../../shared/platformTypes";
import { CustomerForm } from "./CustomersPage";

const LABEL: Record<LeadStage, string> = { new: "New", contacted: "Contacted", showing: "Showing", offer: "Offer", closed: "Closed", lost: "Lost" };

export default function LeadsPage() {
  const { b } = useBiz();
  const { data, error, reload, setData } = useLoad<Customer[]>(b("/customers?leads=1"));
  const [adding, setAdding] = useState(false);
  const act = useAction();
  const move = async (c: Customer, stage: LeadStage) => {
    const r = await act.run(() => api<Customer>(b(`/customers/${c.id}`), { method: "PUT", body: { stage } }));
    if (r && data) setData(data.map((x) => (x.id === r.id ? r : x)));
  };
  return (
    <>
      <PageHeader title="Lead Pipeline" icon="KanbanSquare" subtitle="Leads from your website chat, AI receptionist and your own entries. Move them along as deals progress." actions={<button className="b b-primary" onClick={() => setAdding(true)}><Icon name="Plus" size={16} /> Add lead</button>} />
      <ErrorNote error={error ?? act.error} />
      {!data ? <Spinner /> : (
        <div className="kanban">
          {LEAD_STAGES.map((stage) => {
            const list = data.filter((c) => c.stage === stage);
            return (
              <section key={stage} className="kan-col" aria-label={LABEL[stage]}>
                <h3><span>{LABEL[stage]}</span><span>{list.length}</span></h3>
                {list.map((c) => {
                  const i = LEAD_STAGES.indexOf(stage);
                  return (
                    <div key={c.id} className="kan-card">
                      <Link to={`/app/customers/${c.id}`}><b>{c.name}</b></Link>
                      <div className="row" style={{ gap: 4 }}>{c.leadType && <Badge tone="blue">{c.leadType}</Badge>}<span className="tiny faint">{c.source} · {ago(c.lastActivityAt ?? c.updatedAt)}</span></div>
                      {c.notes && <div className="tiny muted" style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{c.notes}</div>}
                      <div className="row" style={{ gap: 4 }}>
                        <button className="b b-sm" disabled={i === 0 || act.busy} onClick={() => move(c, LEAD_STAGES[i - 1])} aria-label={`Move ${c.name} back`}><Icon name="ArrowLeft" size={14} /></button>
                        <select className="in" style={{ minHeight: 30, padding: "2px 6px", fontSize: "0.8rem" }} value={stage} onChange={(e) => move(c, e.target.value as LeadStage)} aria-label={`Stage for ${c.name}`}>
                          {LEAD_STAGES.map((s) => <option key={s} value={s}>{LABEL[s]}</option>)}
                        </select>
                        <button className="b b-sm" disabled={i === LEAD_STAGES.length - 1 || act.busy} onClick={() => move(c, LEAD_STAGES[i + 1])} aria-label={`Move ${c.name} forward`}><Icon name="ArrowRight" size={14} /></button>
                      </div>
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
      {adding && <Modal title="Add lead" onClose={() => setAdding(false)}><CustomerForm leads onCancel={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} /></Modal>}
    </>
  );
}
