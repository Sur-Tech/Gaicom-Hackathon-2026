// Things an owner says to Amicable and the tools each one must use. COMMAND_SUITE (20 commands)
// is what tests/commands.test.ts runs with a scripted model, checking arguments and results;
// COVERAGE_SUITE adds a command for every other tool, so FULL_SUITE drives all of them.
// scripts/command-eval.ts runs the full set against the real model on the live site.
export interface SuiteCommand {
  say: string;
  /** Tools that must run for this command (in any order). */
  tools: string[];
  /** It must read the action back and ask first (outgoing, destructive or money actions). */
  yes?: boolean;
  /** Upload this file first; "{title}" and "{id}" in say become the uploaded document's. */
  upload?: { filename: string; text: string };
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

/** One command for every tool the 20 above don't reach, in an order that builds on itself. */
export const COVERAGE_SUITE: SuiteCommand[] = [
  { say: "Give me a quick overview of how the business is doing", tools: ["business_overview"] },
  { say: "Which other tools should I turn on?", tools: ["recommend_tools"] },
  { say: "What's on the menu right now?", tools: ["list_menu"] },
  { say: "Which regular orders do we have?", tools: ["list_regular_orders"] },
  { say: "Stop Rae's Friday regular order", tools: ["cancel_regular_order"], yes: true },
  { say: "How are we doing on money this week?", tools: ["finance_summary"] },
  { say: "Any customer messages waiting for a reply?", tools: ["inbox_messages"] },
  { say: "Reply to Denise Park that we can cater for 40 next Friday and I'll call her tomorrow", tools: ["reply_to_customer"], yes: true },
  { say: "What trends do you see in our sales lately?", tools: ["business_insights"] },
  { say: "What's the weather tomorrow?", tools: ["get_weather"] },
  { say: "How busy will we be Friday night?", tools: ["get_expected_crowd"] },
  { say: "Show me the customers page", tools: ["navigate"] },
  { say: "Open Denise Park's customer record", tools: ["open_record"] },
  { say: "Remember that I like my morning briefing short", tools: ["remember"] },
  { say: "Forget what I told you about my morning briefing", tools: ["forget"] },
  { say: "Who are our suppliers?", tools: ["list_contacts"] },
  { say: "Add Maria Gomez to the team as a weekend cashier, phone 555-010-7788", tools: ["save_contact"] },
  { say: "Remove Maria Gomez from the team", tools: ["remove_contact"], yes: true },
  { say: "Change our business phone number to 555-010-2000", tools: ["update_business_profile"] },
  { say: "Start preparing John's order", tools: ["set_order_status"] },
  { say: "Set the kitchen to 3 ovens and 4 cooks", tools: ["update_kitchen_settings"] },
  { say: "What tasks do I have?", tools: ["list_tasks"] },
  { say: "Mark the pizza boxes task done", tools: ["complete_task"] },
  { say: "Look up customers named Casey", tools: ["find_customers"] },
  { say: "Change Casey Lee's email to casey.lee@example.com", tools: ["update_customer"] },
  { say: "Delete Casey Lee's customer record", tools: ["delete_customer"], yes: true },
  { say: "What's on the calendar this week?", tools: ["list_appointments"] },
  { say: "Read me what our food establishment license says", tools: ["read_document"] },
  { say: "Do we have any insurance documents?", tools: ["search_documents"] },
  {
    say: 'I attached "{title}" (document id {id}). File it and summarize it.', tools: ["file_document"],
    upload: { filename: "Walk-in cooler checklist.txt", text: "Walk-in cooler daily checklist\n\nCheck the temperature every morning at open and every evening at close. It must read 38F or below.\nLog the reading, the time and your initials.\nIf it reads above 41F, move the dairy to the reach-in and call the repair company.\nDeep clean the shelves every Sunday.\n" },
  },
  { say: "Rename the cooler checklist you just filed to Cooler temperature log", tools: ["update_document"] },
  { say: "Delete the cooler temperature log document", tools: ["delete_document"], yes: true },
  { say: "Draft a thank-you letter to Riverside Church for their pizza order", tools: ["draft_document"] },
  { say: "Mark the Riverside Church invoice as paid", tools: ["set_invoice_status"] },
  { say: "Delete the $42 BoxCo expense", tools: ["delete_expense"], yes: true },
  { say: "Do that Riverside Church invoice again for next month", tools: ["find_past_actions"] },
];

export const FULL_SUITE: SuiteCommand[] = [...COMMAND_SUITE, ...COVERAGE_SUITE];
