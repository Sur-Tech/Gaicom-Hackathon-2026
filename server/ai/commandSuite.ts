// Twenty things an owner says to Amicable, covering every tool, and the tools each one must use.
// tests/commands.test.ts runs them with a scripted model and checks the arguments and results;
// scripts/command-eval.ts runs them against the real model on the live site.
export interface SuiteCommand {
  say: string;
  /** Tools that must run for this command (in any order). */
  tools: string[];
  /** Answer the read-back with "yes" (outgoing, destructive or money actions). */
  yes?: boolean;
}

export const COMMAND_SUITE: SuiteCommand[] = [
  { say: "Turn on Appointments and Invoices", tools: ["set_tool_enabled"] },
  { say: "Add a calzone for $14 and put it on tomorrow's specials", tools: ["add_menu_item", "set_specials"] },
  { say: "Raise the calzone to $15", tools: ["update_menu_item"] },
  { say: "We're out of garlic knots, take them off the menu", tools: ["set_menu_item_available"], yes: true },
  { say: "What's in the kitchen right now?", tools: ["kitchen_orders"] },
  { say: "Take an order for 2 large pepperonis for John", tools: ["take_order"], yes: true },
  { say: "Set up a regular order: Rae picks up a large cheese every Friday at 6 PM", tools: ["schedule_regular_order"], yes: true },
  { say: "Remind me to call the plumber tomorrow at 9 AM", tools: ["create_task"] },
  { say: "Make the plumber task high priority", tools: ["update_task"] },
  { say: "Delete the plumber task", tools: ["delete_task"], yes: true },
  { say: "Add a customer named Casey Lee, phone 555-010-3333", tools: ["create_customer"] },
  { say: "Book a catering tasting with Casey Lee tomorrow at 3 PM for 45 minutes", tools: ["create_appointment"] },
  { say: "Move Casey Lee's tasting to 4 PM", tools: ["update_appointment"] },
  { say: "Delete Casey Lee's tasting from the calendar", tools: ["delete_appointment"], yes: true },
  { say: "Invoice Riverside Church for 10 large cheese pizzas at $18 each", tools: ["create_invoice"] },
  { say: "Record a $42 expense from BoxCo for pizza boxes", tools: ["add_expense"] },
  { say: "Email Jersey Dairy to reorder 20 pounds of mozzarella for Tuesday's delivery", tools: ["send_email"], yes: true },
  { say: "Call Sam Rivera and tell him the oven repair is at 9 tomorrow", tools: ["make_call"], yes: true },
  { say: "Write a social post about calzone night this Friday", tools: ["write_marketing"] },
  { say: "Simulate a week of orders for the demo", tools: ["simulate_week"], yes: true },
];
