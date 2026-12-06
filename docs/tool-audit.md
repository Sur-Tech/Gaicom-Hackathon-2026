# Amicable tool audit

Local run: 2026-12-06T01:43:21.208Z · Vercel run: 2026-12-06T01:43:30.940Z · business: Amicable

Each tool is called the way Amicable calls it (same code and yes-gates) with a correct input, a missing input and a bad input, on a throwaway copy of a freshly seeded demo database. Email and calls are captured, never sent. Actions that send, delete or spend must ask for a yes first; the correct case answers yes.

| tool | works locally | works on Vercel | error message | needs env key | voice-usable |
|---|---|---|---|---|---|
| business_overview | yes | yes |  | none | yes |
| recommend_tools | yes | yes |  | none | yes |
| kitchen_orders | yes | yes |  | none | yes |
| list_menu | yes | yes |  | none | yes |
| list_regular_orders | yes | yes |  | none | yes |
| finance_summary | yes | yes |  | none | yes |
| inbox_messages | yes | yes |  | none | yes |
| business_insights | yes | yes |  | none | yes |
| get_weather | yes | yes |  | none | yes |
| get_expected_crowd | yes | yes |  | none | yes |
| navigate | yes | yes |  | none | yes |
| open_record | yes | yes |  | none | yes |
| remember | yes | yes |  | none | yes |
| forget | yes | yes |  | none | yes |
| list_contacts | yes | yes |  | none | yes |
| save_contact | yes | yes |  | none | yes |
| remove_contact | yes | yes |  | none | yes |
| update_business_profile | yes | yes |  | none | yes |
| find_past_actions | yes | yes |  | none | yes |
| take_order | yes | yes |  | none | yes |
| set_order_status | yes | yes |  | none | yes |
| schedule_regular_order | yes | yes |  | none | yes |
| cancel_regular_order | yes | yes |  | none | yes |
| add_menu_item | yes | yes |  | none | yes |
| update_menu_item | yes | yes |  | none | yes |
| set_menu_item_available | yes | yes |  | none | yes |
| set_specials | yes | yes |  | none | yes |
| update_kitchen_settings | yes | yes |  | none | yes |
| list_tasks | yes | yes |  | none | yes |
| create_task | yes | yes |  | none | yes |
| update_task | yes | yes |  | none | yes |
| complete_task | yes | yes |  | none | yes |
| delete_task | yes | yes |  | none | yes |
| find_customers | yes | yes |  | none | yes |
| create_customer | yes | yes |  | none | yes |
| update_customer | yes | yes |  | none | yes |
| delete_customer | yes | yes |  | none | yes |
| list_appointments | yes | yes |  | none | yes |
| create_appointment | yes | yes |  | none | yes |
| update_appointment | yes | yes |  | none | yes |
| delete_appointment | yes | yes |  | none | yes |
| search_documents | yes | yes |  | none | yes |
| read_document | yes | yes |  | none | yes |
| file_document | yes | yes |  | GEMINI_API_KEY or GROQ_API_KEY | yes |
| update_document | yes | yes |  | none | yes |
| delete_document | yes | yes |  | none | yes |
| draft_document | yes | yes |  | GEMINI_API_KEY or GROQ_API_KEY | yes |
| create_invoice | yes | yes |  | none | yes |
| set_invoice_status | yes | yes |  | none | yes |
| add_expense | yes | yes |  | none | yes |
| delete_expense | yes | yes |  | none | yes |
| reply_to_customer | yes | yes |  | none | yes |
| write_marketing | yes | yes |  | GEMINI_API_KEY or GROQ_API_KEY | yes |
| set_tool_enabled | yes | yes |  | none | yes |
| send_email | yes | yes |  | SMTP_HOST, SMTP_USER, SMTP_PASS | yes |
| make_call | yes | yes |  | TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER (+ an approved Twilio account) | yes |
| simulate_week | yes | yes |  | none | yes |

## UI actions and the tool that does each

| page | action | Amicable tool |
|---|---|---|
| Dashboard | See today's snapshot | business_overview |
| Dashboard | Weather & expected crowd | get_expected_crowd |
| Kitchen | See live orders | kitchen_orders |
| Kitchen | Move an order (start, oven, ready, picked up) | set_order_status |
| Kitchen | Cancel an order | set_order_status |
| Kitchen | Take a phone order | take_order |
| Kitchen | Regular (repeating) pickup orders | schedule_regular_order |
| Kitchen | Change ovens / staff settings | update_kitchen_settings |
| Menu | Add a menu item with a price | add_menu_item |
| Menu | Edit an item's name, price or description | update_menu_item |
| Menu | 86 an item / put it back | set_menu_item_available |
| Menu | Set a day's specials | set_specials |
| Customers | Find a customer | find_customers |
| Customers | Add a customer | create_customer |
| Customers | Edit a customer | update_customer |
| Customers | Delete a customer | delete_customer |
| Appointments | See the calendar | list_appointments |
| Appointments | Book an appointment / event | create_appointment |
| Appointments | Move or edit an appointment | update_appointment |
| Appointments | Delete an appointment | delete_appointment |
| Inbox | Read customer conversations | inbox_messages |
| Inbox | Reply to a customer | reply_to_customer |
| Tasks | See tasks | list_tasks |
| Tasks | Add a task | create_task |
| Tasks | Edit a task | update_task |
| Tasks | Mark a task done | complete_task |
| Tasks | Delete a task | delete_task |
| Documents | Upload a document (file + summary) | file_document |
| Documents | Search / read a document | search_documents |
| Documents | Rename, re-file, set expiry | update_document |
| Documents | Delete a document | delete_document |
| Documents | Write a new document | draft_document |
| Finance | Create an invoice / quote / receipt | create_invoice |
| Finance | Mark an invoice sent / paid / void | set_invoice_status |
| Finance | Record an expense | add_expense |
| Finance | Delete an expense | delete_expense |
| Finance | Money summary | finance_summary |
| Insights | Busy times, top items, revenue | business_insights |
| Write | Write a marketing post | write_marketing |
| Settings | Business details | update_business_profile |
| Settings | Team & suppliers | save_contact |
| Settings | Remove a contact | remove_contact |
| AI Tools | Turn a tool on / off | set_tool_enabled |
| Email | Send an email (incl. supplier reorders) | send_email |
| Calls | Place a call | make_call |
| Weather / crowd | Weather | get_weather |
| Demo | Fill a realistic week of orders and bookings | simulate_week |

## Server settings

| setting | what it's for | set locally | set on Vercel |
|---|---|---|---|
| GEMINI_API_KEY | Amicable's brain (or GROQ_API_KEY) | yes | yes |
| GROQ_API_KEY | backup brain + backup voice | yes | yes |
| ELEVENLABS_API_KEY | Amicable's main voice | yes | yes |
| SMTP_HOST | sending email | yes | yes |
| SMTP_USER | sending email | yes | yes |
| SMTP_PASS | sending email | yes | yes |
| TWILIO_ACCOUNT_SID | phone calls | yes | yes |
| TWILIO_AUTH_TOKEN | phone calls | yes | yes |
| TWILIO_FROM_NUMBER | phone calls | yes | yes |
| PUBLIC_URL | calls in Amicable's voice + call status | yes | yes |
| SUPABASE_URL | saving accounts across servers | yes | yes |
| SUPABASE_SERVICE_ROLE_KEY | saving accounts across servers | yes | yes |
| GOOGLE_CLIENT_ID | Google sign-in | yes | yes |
| GOOGLE_CLIENT_SECRET | Google sign-in | yes | yes |
| SESSION_SECRET | conversations that continue across servers | no | yes |

Missing on Vercel: none.

## Following directions

tests/commands.test.ts runs 20 commands that cover every tool with a scripted model and checks the arguments and results; scripts/command-eval.ts runs the same 20 against the real model on the live site (results in docs/command-eval.md).

## Still shaky: avoid in the demo

- **Real phone calls.** Twilio refuses every call until the account's identity check (Trust Hub / KYC) is approved. Amicable reads the call back, and if you say yes it says in one sentence that Twilio is blocking it. Show the read-back and say "no".
- **Follow-ups that depend on something you just changed, on the demo login.** Vercel runs several copies of the server and the demo restaurant isn't shared between them (on purpose, so visitors can't break each other's demo). Now and then a follow-up ("move that booking") lands on a copy that never saw the first step. Put multi-step requests in one sentence, or sign up a real business: real businesses are saved in Supabase and work across copies.
- **Rapid-fire requests.** The free AI tiers allow only so many words a minute. Leave a few seconds between commands; if it's swamped Amicable says so and you can repeat. Switching providers mid-task now works.
- **Wake word outside Chrome/Edge.** It uses the browser's speech service (Chrome, Edge, Safari; not Firefox), and the page needs one click before Amicable can talk. In a loud room it can't pick out one voice.
- **Emailing made-up addresses.** Email really sends from the connected Gmail; demo suppliers use .example addresses that bounce. Email yourself for the demo.
- **Simulate a week** only works on the demo restaurant and fills the server copy that ran it.
