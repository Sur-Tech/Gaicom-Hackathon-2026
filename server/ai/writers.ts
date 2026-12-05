// AI writing tools. Each one is grounded in the business's own profile (and, where useful,
// its recorded data) and is told never to invent facts about the business.
import { AI } from "./client";
import { AI_DRAFT_NOTICE, BUSINESS_CATEGORIES, EXPENSE_CATEGORIES, WEEKDAYS } from "../../shared/platform";
import type { BusinessProfile } from "../../shared/platformTypes";

const DAY_NAME: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/** A plain-text description of the business for prompts. */
export function businessContext(b: BusinessProfile, extra: string[] = []): string {
  const cats = b.categories.map((c) => BUSINESS_CATEGORIES.find((x) => x.id === c)?.label ?? c).join(", ") || "not specified";
  const hours = WEEKDAYS.map((d) => `${DAY_NAME[d]} ${b.hours[d] ? `${b.hours[d]!.open}–${b.hours[d]!.close}` : "closed"}`).join(", ");
  const lines = [
    `Business name: ${b.name}`,
    `Type: ${cats}`,
    b.description ? `About: ${b.description}` : null,
    b.services ? `Services / products: ${b.services}` : null,
    b.address || b.city ? `Location: ${[b.address, b.city].filter(Boolean).join(", ")}` : null,
    b.phone ? `Phone: ${b.phone}` : null,
    b.email ? `Email: ${b.email}` : null,
    b.website ? `Website: ${b.website}` : null,
    `Hours (${b.timezone}): ${hours}`,
    ...extra,
  ];
  return lines.filter(Boolean).join("\n");
}

const GROUNDING = `Rules:
- Use only facts given here about the business. Never invent prices, credentials, awards, reviews, statistics, guarantees, policies or customer names. If something needed is missing, use a clear [placeholder in brackets].
- Write in plain, natural American English unless asked otherwise.`;

export type WriteKind = "email" | "marketing" | "upsell";

export const EMAIL_PURPOSES = ["reply to a customer", "follow-up", "new customer welcome", "payment reminder", "apology / service recovery", "rewrite my text professionally", "other"] as const;
export const MARKETING_FORMATS = ["social media posts", "promotion idea", "advertisement", "marketing email", "product or service descriptions"] as const;

export async function writeEmail(ai: AI, b: BusinessProfile, input: { purpose: string; context: string; tone: string; recipient?: string | null }): Promise<string> {
  return ai.write(
    b.id, "email_writer",
    `You draft emails and customer messages for a small business owner. ${GROUNDING}
- Output only the message: a "Subject:" line, a blank line, then the body. No commentary before or after.
- Tone: ${input.tone}. Keep it as short as the situation allows.

The business:
${businessContext(b)}`,
    `Purpose: ${input.purpose}\n${input.recipient ? `Recipient: ${input.recipient}\n` : ""}Details / the message I'm responding to:\n${input.context}`,
    2000,
  );
}

export async function writeMarketing(ai: AI, b: BusinessProfile, input: { format: string; goal: string; channel?: string | null }, dataNotes: string[]): Promise<string> {
  return ai.write(
    b.id, "marketing",
    `You are a marketing assistant for a small local business. ${GROUNDING}
- Don't promise discounts or offers the owner didn't mention; you may SUGGEST offers, clearly labeled as suggestions.
- For social posts, give 3 options, each ready to paste, with at most 3 relevant hashtags.
- Use simple Markdown headings for each option.

The business:
${businessContext(b, dataNotes)}`,
    `Format: ${input.format}\n${input.channel ? `Channel: ${input.channel}\n` : ""}Goal / details: ${input.goal}`,
    2500,
  );
}

export async function writeUpsell(ai: AI, b: BusinessProfile, input: { focus: string }, catalog: string, salesNotes: string[]): Promise<string> {
  return ai.write(
    b.id, "upsell",
    `You help a small business increase average order value with relevant add-ons and bundles. ${GROUNDING}
- Base suggestions on the catalog and the sales data provided. If there is little or no sales data, say so and keep suggestions general.
- Give 3–5 concrete suggestions. For each: the offer, when to make it (e.g. at checkout, on the phone), suggested script wording, and why it should work.
- Never present a guess as a fact from the data. Use simple Markdown.

The business:
${businessContext(b)}

Catalog / services:
${catalog || "(no catalog recorded — use the services description above)"}

Recorded sales data:
${salesNotes.length ? salesNotes.join("\n") : "(no sales data recorded yet)"}`,
    `Focus: ${input.focus || "overall"}`,
    2500,
  );
}

export async function writeListingDescription(ai: AI, b: BusinessProfile, l: { address: string; priceCents: number | null; beds: number | null; baths: number | null; sqft: number | null; features: string | null }, style: string): Promise<string> {
  return ai.write(
    b.id, "listing_description",
    `You write real estate listing descriptions. ${GROUNDING}
- Follow U.S. fair housing guidelines: describe the property, never the kind of people who should live there (no references to race, religion, familial status, disability, national origin, sex, or phrases like "perfect for families", "walking distance to church", "exclusive neighborhood").
- 120–200 words, then one line of 3–5 short highlight bullets. No headings. Don't invent features that aren't listed.`,
    `Address: ${l.address}\nPrice: ${l.priceCents ? `$${(l.priceCents / 100).toLocaleString("en-US")}` : "[price]"}\nBeds: ${l.beds ?? "[beds]"} Baths: ${l.baths ?? "[baths]"} Sq ft: ${l.sqft ?? "[sq ft]"}\nFeatures: ${l.features || "(none listed)"}\nStyle: ${style}\nListing agent / brokerage: ${b.name}`,
    1500,
  );
}

export const DOC_TYPES = {
  letter: { label: "Business letter", category: "Letters & Proposals" },
  proposal: { label: "Proposal", category: "Letters & Proposals" },
  agreement: { label: "Service agreement (draft)", category: "Contracts" },
  form: { label: "Business form", category: "Forms" },
  policy: { label: "Policy or procedure", category: "HR & Staff" },
  other: { label: "Other document", category: "Other" },
} as const;
export type DocType = keyof typeof DOC_TYPES;

export async function generateDocument(ai: AI, b: BusinessProfile, input: { docType: DocType; instructions: string; signature?: string | null }): Promise<{ title: string; content: string }> {
  const kind = DOC_TYPES[input.docType];
  const out = await ai.extract<{ title: string; content_markdown: string }>(
    b.id, "doc_generator",
    `You draft professional business documents for a small business. ${GROUNDING}
- Produce a complete, well-structured ${kind.label} in Markdown (headings, lists and tables where helpful).
- For agreements and contracts: write a clear plain-English DRAFT, include standard sections (parties, scope, payment, term, termination, liability, signatures) with [placeholders] for anything not given, and never state or imply that it is legally reviewed, enforceable or compliant.
- For forms: include labeled blank fields like "Name: ________".
- Do not include any disclaimer yourself; the app adds one.
${input.signature ? `- Sign off as: ${input.signature}` : ""}

The business:
${businessContext(b)}`,
    `Write this ${kind.label}:\n${input.instructions}`,
    { name: "save_document", description: "Return the finished document.", schema: {
      type: "object", additionalProperties: false, required: ["title", "content_markdown"],
      properties: { title: { type: "string", description: "Short document title." }, content_markdown: { type: "string" } },
    } },
    8000,
  );
  return { title: out.title.slice(0, 160), content: `> ⚠️ ${AI_DRAFT_NOTICE}\n\n${out.content_markdown}` };
}

export async function suggestExpenseCategory(ai: AI, businessId: string, text: string): Promise<{ category: string; vendor: string | null; amountCents: number | null; description: string | null }> {
  const out = await ai.extract<{ category: string; vendor: string | null; amount: number | null; description: string | null }>(
    businessId, "expense_categorize",
    "You categorize small-business expenses for bookkeeping (not tax advice). Pick the single best category. Extract the vendor, amount in dollars and a short description if present; use null when not stated.",
    text,
    { name: "categorize", description: "Return the categorized expense.", schema: {
      type: "object", additionalProperties: false, required: ["category", "vendor", "amount", "description"],
      properties: {
        category: { type: "string", enum: EXPENSE_CATEGORIES },
        vendor: { type: ["string", "null"] }, amount: { type: ["number", "null"] }, description: { type: ["string", "null"] },
      },
    } },
    500,
  );
  return { category: out.category, vendor: out.vendor, amountCents: out.amount != null && out.amount > 0 ? Math.round(out.amount * 100) : null, description: out.description };
}

export async function writeBriefing(ai: AI, b: BusinessProfile, facts: string): Promise<string> {
  return ai.write(
    b.id, "daily_briefing",
    `You write a short morning briefing for a small business owner from the facts provided. ${GROUNDING}
- 3–6 short bullet points, most important first, then one suggested first action. Mention only what's in the facts. If there's little going on, say so briefly.`,
    `Today's facts for ${b.name}:\n${facts}`,
    800,
  );
}

export async function writeInsightAdvice(ai: AI, b: BusinessProfile, facts: string): Promise<string> {
  return ai.write(
    b.id, "insights_advice",
    `You are a practical small-business advisor. ${GROUNDING}
- Give 3–5 specific, actionable suggestions based ONLY on the recorded data provided. Reference the numbers you use. If the data is thin, say what to start tracking instead of guessing.
- This is general business guidance, not financial, tax or legal advice. Use simple Markdown.`,
    `Recorded data for ${b.name}:\n${facts}`,
    1500,
  );
}
