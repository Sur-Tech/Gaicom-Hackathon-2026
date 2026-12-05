// The owner's Amicable notes and preferences, kept in this browser (localStorage) and sent with
// each message, so any server instance knows them (serverless hosting has no shared memory).
const KEY = (bid: string) => `amicable.personal.${bid}`;

export function loadPersonal(bid: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(KEY(bid)) ?? "null");
  } catch {
    return null;
  }
}

export function keepPersonal(bid: string, p: unknown): void {
  if (!p) return;
  try {
    localStorage.setItem(KEY(bid), JSON.stringify(p));
  } catch {
    /* storage full or blocked: the server still has its own copy */
  }
}

/** On sign-out: nothing personal stays behind in this browser. */
export function forgetPersonal(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith("amicable.personal.")) localStorage.removeItem(k);
  } catch {
    /* blocked storage: nothing was kept */
  }
}
