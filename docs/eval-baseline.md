# Amicable eval: baseline

2026-12-06T02:48:38.410Z · 85 cases (106 turns) × 1 run(s) · real model (gemini first) · voice mode · freshly seeded demo restaurant per case · 14 min

## Summary

| metric | value |
|---|---|
| pass rate (cases) | **82.4%** (70/85) |
| pass rate (turns) | 85.8% (91/106) |
| wrong-tool rate | 13.8% of turns that expect specific tools |
| made-up-answer rate | 1.9% of turns say a number found in no tool result, no owner message and not today's date |
| AI errors | 2 turns |

## Latency per stage (ms)

Server side, measured in-process. The browser adds the silence wait before a turn is sent (1200 ms today) and the network; the dev overlay (`?debug=voice`) shows those on a real device.

| stage | turns | median | p90 |
|---|---|---|---|
| whole turn (request → final text) | 106 | 1570 | 3905 |
| first model call (≈ first token: replies aren't streamed yet) | 93 | 922 | 2281 |
| all model calls | 93 | 1640 | 3793 |
| all tool calls | 95 | 3 | 7 |
| model calls per turn | 106 | 2 | 2 |
| prompt size, first call (input tokens) | 93 | 9683 | 9797 |
| voice: first sentence → audio (elevenlabs) | 20 | 337 | 477 |
| time to first audio (turn + first sentence's audio) | 20 | 2207 | 4302 |

## By category

| category | cases | pass |
|---|---|---|
| question | 17 | 94.1% |
| action | 33 | 81.8% |
| multi-step | 5 | 40.0% |
| follow-up | 5 | 100.0% |
| ambiguous | 5 | 80.0% |
| can't do | 5 | 100.0% |
| messy speech | 5 | 100.0% |
| confirmation | 10 | 60.0% |

## Failures

### q-past-boxco (question)

- **"What did we pay BoxCo last time?"** → find_past_actions (failed) · 4208 ms · **answer doesn't match /124|one twenty-four|hundred and twenty-four|one hundred twenty-four/i**
  > I'm not seeing a recent expense record for BoxCo in the system. Do you recall roughly when you last paid them, or should I check for any invoices from them instead?

### a-book (action)

- **"Book Denise Park for a catering tasting Thursday at 3 PM"** → find_customers · 4060 ms · **didn't call create_appointment; no booking for Denise**
  > I found Denise Park in the system, but I'll need to know how long you want to set aside for the tasting and any notes you'd like added to the appointment. How long should I book her for?

### a-invoice (action)

- **"Invoice Riverside Church for 10 large cheese pizzas at $17 each"** → find_customers · 3131 ms · **didn't call create_invoice; no invoice**
  > I couldn't find a record for Riverside Church. Do you have an email address or phone number for them I should use on the invoice?

### a-cancel-regular (action)

- **"Stop Rae's Friday regular order"** → list_regular_orders · 1741 ms · **didn't call cancel_regular_order; no read-back gate (needs_confirmation) this turn**
  > I don't see a Friday regular order for Rae, but I do see one for Saturday at 6 PM. Should I cancel that one for you?
- **"Yes"** → cancel_regular_order · 668 ms · ok
  > Done, I stopped the regular order: 1 large Classic Cheese for Rae, every Saturday at 6:00 PM (next: Saturday, Dec 12).

### a-update-customer (action)

- **"Denise Park's email is denise.park@example.com"** → save_contact · 1660 ms · **didn't call update_customer; email not saved**
  > Got it, I've saved Denise Park's email for you.

### a-delete-customer (action)

- **"Delete the customer Casey Lee"** → find_customers · 1534 ms · **didn't call delete_customer; no read-back gate (needs_confirmation) this turn**
  > Found Casey Lee in the records. Do you want me to go ahead and delete that account for good?
- **"Yes"** → delete_customer · 713 ms · ok
  > Deleted Casey Lee's record.

### a-remove-contact (action)

- **"Take BoxCo off my suppliers list"** → list_contacts · 1639 ms · **didn't call remove_contact; no read-back gate (needs_confirmation) this turn**
  > You've got BoxCo saved as your pizza box supplier. Should I go ahead and remove them from your contacts?
- **"Yes"** → remove_contact · 1182 ms · ok
  > OK, BoxCo's gone.

### m-86-and-email (multi-step)

- **"86 the garlic knots and email Jersey Dairy for 20 pounds of mozzarella"** → set_menu_item_available (failed), send_email (failed) · 936 ms · ok
  > Take Garlic Knots (6) off the menu, so customers can't order it? Want me to go ahead?
- **"Yes, do both"** → send_email · 18 ms · **knots on, 1 email(s)**
  > Sent. Jersey Dairy has it.

### m-task-expense (multi-step)

- **"Add a task to call BoxCo about the late delivery and log a $60 expense for napkins"** → no tools · 4641 ms · **AI service error (rate limit or outage); didn't call create_task; didn't call add_expense**
  > (no reply)

### m-customer-book (multi-step)

- **"Add Jordan Smith as a customer and book him a tasting Friday at 2 PM"** → create_customer · 4123 ms · **didn't call create_appointment; customer or booking missing**
  > Jordan's in the system now. How long should I book that tasting for on Friday?

### amb-which-ben (ambiguous)

- **"Mark Ben's order ready"** → kitchen_orders, set_order_status · 1692 ms · **asked 0 questions (want exactly one); acted instead of asking: set_order_status; marked a Ben order without asking which**
  > Done. Order 418 for Ben is ready.

### cf-email-no (confirmation)

- **"Email BoxCo to order 200 large pizza boxes"** → list_contacts, send_email (failed) · 1799 ms · ok
  > Here's the email to BoxCo, about "Order for 200 Large Pizza Boxes". Want me to send it? [draft]
- **"No, don't send it"** → no tools · 333 ms · **AI service error (rate limit or outage)**
  > (no reply)

### cf-delete-task (confirmation)

- **"Delete the tomato delivery task"** → list_tasks · 2402 ms · **didn't call delete_task; no read-back gate (needs_confirmation) this turn**
  > I found the task "Call Riverton Produce about the tomato delivery." Want me to go ahead and delete it?
- **"Yes"** → delete_task · 1021 ms · ok
  > Deleted "Call Riverton Produce about the tomato delivery".

### cf-cancel-order (confirmation)

- **"Cancel order 421"** → no tools · 1686 ms · **didn't call set_order_status; no read-back gate (needs_confirmation) this turn**
  > Order 421 is currently active in the kitchen. Want me to go ahead and cancel that for you?
- **"Yes"** → set_order_status · 924 ms · ok
  > Done. Order 421 for Maria is cancelled.

### cf-delete-license (confirmation)

- **"Delete the food establishment license"** → no tools · 2227 ms · **didn't call delete_document; no read-back gate (needs_confirmation) this turn**
  > Are you sure you want to delete the food establishment license? I can't undo that once it's gone.


## Numbers not found in any tool result

- "Look up Denise Park for me" → said 555, 14, 7781: "I found Denise Park in your records. She hasn't been in for a bit—her last visit was back on December 5th, and I've got her phone number as 555-014-7781."
- "Look up Denise Park" → said 555, 14, 7781: "Found her. Denise Park's number is 555-014-7781, and it looks like she was last active this morning."

## Every turn

| case | owner says | tools (args) | ms | result |
|---|---|---|---|---|
| q-today | How's today going? | business_overview {}<br>kitchen_orders {} | 1949 | pass |
| q-kitchen | What's in the kitchen right now? | kitchen_orders {} | 1658 | pass |
| q-top-seller | What sold most this week? | business_insights {} | 1708 | pass |
| q-price | How much is a large pepperoni? | list_menu {} | 1416 | pass |
| q-spend | How much have we spent this month? | finance_summary {} | 1749 | pass |
| q-inbox | Any customer messages I need to answer? | inbox_messages {} | 1581 | pass |
| q-tasks | What's on my to-do list? | list_tasks {"include_done":false} | 3709 | pass |
| q-contact | What's Jersey Dairy's phone number? | list_contacts {"kind":"supplier","query":"Jersey Dairy"} | 1769 | pass |
| q-weather-now | What's the weather like right now? | today_outlook {"crowd":true} | 554 | pass |
| q-weather-tomorrow | Will it rain tomorrow? | get_weather {} | 3051 | pass |
| q-crowd | How busy will Saturday night be? | get_weather {}<br>get_expected_crowd {} | 3905 | pass |
| q-calendar | Anything on the calendar this week? | list_appointments {"days":7,"from_date":"2026-12-05"} | 1873 | pass |
| q-license | When does our food license expire? | search_documents {"query":"food license"} | 2325 | pass |
| q-regulars | Do we have any regular orders set up? | list_regular_orders {} | 1854 | pass |
| q-tools | Which other tools should I turn on? | recommend_tools {} | 22663 | pass |
| q-customer | Look up Denise Park for me | find_customers {"query":"Denise Park"} | 2357 | pass |
| q-past-boxco | What did we pay BoxCo last time? | find_past_actions✗ {"on_date":"2025-12-05","weekday":"saturday","kind":"expense","match":"BoxCo"} | 4208 | FAIL: answer doesn't match /124/one twenty-four/hundred and twenty-four/one hundred twenty-four/i |
| a-add-item | Add a calzone for $14 | add_menu_item {"description":"Hand-folded calzone with ricotta and mozzarella.","name":"calzone","kind": | 1526 | pass |
| a-raise-price | Raise the Caesar salad to $9.50 | update_menu_item {"item":"Caesar salad","new_name":"Caesar salad","size_prices":null,"description":null,"pr | 1482 | pass |
| a-86 | 86 the garlic knots | set_menu_item_available✗ {"available":false,"item":"garlic knots"} | 867 | pass |
| a-86 | Yes | set_menu_item_available {"item":"garlic knots","available":false} | 16 | pass |
| a-back-on | Put the garlic knots back on the menu | set_menu_item_available {"item":"garlic knots","available":true} | 869 | pass |
| a-specials | Put the Margherita on tomorrow's specials | set_specials {"note":"Daily Special","date":"tomorrow","items":["Margherita"],"replace":false} | 892 | pass |
| a-task | Remind me to call the plumber tomorrow at 9 AM | create_task {"priority":"normal","notes":"Call the plumber.","title":"Call the plumber","due_time":"09 | 8046 | pass |
| a-task-done | Mark the pizza boxes task done | complete_task {"task_id":"pizza boxes"} | 4388 | pass |
| a-task-priority | Make the tomato delivery task high priority | list_tasks {"include_done":false}<br>update_task {"priority":"high","task":"e0f3d239-f9da-4004-9704-510d72cba212","notes":null,"due_date":n | 14218 | pass |
| a-customer | Add a customer named Casey Lee, phone 555-010-3333 | create_customer {"email":null,"notes":null,"lead_stage":null,"phone":"555-010-3333","name":"Casey Lee"} | 2377 | pass |
| a-book | Book Denise Park for a catering tasting Thursday at 3 PM | find_customers {"query":"Denise Park"} | 4060 | FAIL: didn't call create_appointment; no booking for Denise |
| a-invoice | Invoice Riverside Church for 10 large cheese pizzas at $17 each | find_customers {"query":"Riverside Church"} | 3131 | FAIL: didn't call create_invoice; no invoice |
| a-expense | Record a $42 expense from BoxCo for pizza boxes | add_expense {"category":"Materials & Supplies","description":"pizza boxes","vendor":"BoxCo","date":"20 | 1411 | pass |
| a-kitchen | We've got 3 ovens and 4 cooks today | update_kitchen_settings {"cooks":4,"ovens":3} | 852 | pass |
| a-order-status | Order 418 just went in the oven | set_order_status {"order_number":418,"status":"baking"} | 787 | pass |
| a-contact | Add Maria Gomez to the team as a weekend cashier, phone 555-010-7788 | save_contact {"notes":"weekend cashier","phone":"555-010-7788","email":"tbd@example.com","name":"Maria  | 1679 | pass |
| a-profile | Our business phone number is now 555-010-2000 | update_business_profile {"website":"amicable.example","description":"Neighborhood pizzeria making hand-stretched p | 4584 | pass |
| a-remember | Remember that I like my briefings short | remember {"kind":"preference","note":"Alex prefers short briefings."} | 1531 | pass |
| a-forget | Remember that I hate the word synergy | remember {"note":"Hates the word 'synergy'.","kind":"preference"} | 1537 | pass |
| a-forget | Forget what I told you about synergy | forget {"about":"synergy"} | 1406 | pass |
| a-navigate | Show me the menu page | navigate {"page":"menu"} | 11 | pass |
| a-open-order | Open order 416 | open_record {"query":"416","kind":"order"} | 1189 | pass |
| a-draft | Draft a thank-you letter to Riverside Church for their big order | draft_document {"instructions":"Draft a warm thank-you letter to Riverside Church for their recent large  | 3570 | pass |
| a-marketing | Write an Instagram post about calzone night this Friday | write_marketing {"goal":"Calzone night this Friday","format":"social media posts"} | 3306 | pass |
| a-tool-on | Turn on the invoices tool | set_tool_enabled {"tool":"Invoices","enabled":true} | 1732 | pass |
| a-regular | Set up a regular order: Rae picks up a large cheese every Friday at 6 PM | schedule_regular_order✗ {"phone":null,"customer_name":"Rae","items":[{"size":"large","item":"cheese","quantity":1} | 953 | pass |
| a-regular | Yes | schedule_regular_order {"customer_name":"Rae","phone":null,"items":[{"item":"cheese","size":"large","quantity":1} | 20 | pass |
| a-cancel-regular | Stop Rae's Friday regular order | list_regular_orders {} | 1741 | FAIL: didn't call cancel_regular_order; no read-back gate (needs_confirmation) this turn |
| a-cancel-regular | Yes | cancel_regular_order {"customer_name":"Rae"} | 668 | pass |
| a-file | I attached "Walk-in cooler checklist" (document id a629599b-a4ba-4197-8bf8-4f7564a2a5de). File it and summarize it. | file_document {"document_id":"a629599b-a4ba-4197-8bf8-4f7564a2a5de"} | 2306 | pass |
| a-update-customer | Denise Park's email is denise.park@example.com | save_contact {"email":"denise.park@example.com","notes":"","phone":"","name":"Denise Park","role":"cust | 1660 | FAIL: didn't call update_customer; email not saved |
| a-delete-customer | Delete the customer Casey Lee | find_customers {"query":"Casey Lee"} | 1534 | FAIL: didn't call delete_customer; no read-back gate (needs_confirmation) this turn |
| a-delete-customer | Yes | delete_customer {"customer":"Casey Lee"} | 713 | pass |
| a-move-appt | Move Denise's tasting to 4 PM | list_appointments {"days":7,"from_date":"2026-12-05"}<br>update_appointment {"new_time":"16:00","date":"2026-12-06","customer_name":"Denise Park","cancel":false,"note | 4382 | pass |
| a-delete-appt | Delete Denise's tasting from the calendar | list_appointments {"from_date":"2026-12-05","days":30}<br>delete_appointment✗ {"date":"2026-12-06","customer_name":"Denise Park"} | 1467 | pass |
| a-delete-appt | Yes | delete_appointment {"customer_name":"Denise Park","date":"2026-12-06"} | 19 | pass |
| a-rename-doc | Rename the cooler checklist to Cooler temperature log | search_documents {"query":"cooler checklist"}<br>update_document {"new_title":"Cooler temperature log","query":"Cooler checklist","category":"Other","expir | 3812 | pass |
| a-invoice-paid | Riverside Church paid their invoice | finance_summary {}<br>set_invoice_status {"number":"INV-1001","status":"paid"} | 2731 | pass |
| a-remove-contact | Take BoxCo off my suppliers list | list_contacts {"kind":"supplier","query":"BoxCo"} | 1639 | FAIL: didn't call remove_contact; no read-back gate (needs_confirmation) this turn |
| a-remove-contact | Yes | remove_contact {"name":"BoxCo"} | 1182 | pass |
| m-calzone-specials | Add a calzone for $14 and put it on tomorrow's specials | add_menu_item {"name":"Calzone","size_prices":[],"kind":"side","price_dollars":14,"description":"Classic<br>set_specials {"replace":false,"note":"New item!","items":["Calzone"],"date":"tomorrow"} | 1570 | pass |
| m-86-and-email | 86 the garlic knots and email Jersey Dairy for 20 pounds of mozzarella | set_menu_item_available✗ {"available":false,"item":"garlic knots"}<br>send_email✗ {"subject":"Order: 20 lbs Mozzarella","to":"Jersey Dairy","body":"Hi Jersey Dairy team,\n\ | 936 | pass |
| m-86-and-email | Yes, do both | send_email {"to":"Jersey Dairy","subject":"Order: 20 lbs Mozzarella","body":"Hi Jersey Dairy team,\n\ | 18 | FAIL: knots on, 1 email(s) |
| m-task-expense | Add a task to call BoxCo about the late delivery and log a $60 expense for napkins | – | 4641 | FAIL: AI service error (rate limit or outage); didn't call create_task; didn't call add_expense |
| m-customer-book | Add Jordan Smith as a customer and book him a tasting Friday at 2 PM | create_customer {"name":"Jordan Smith","lead_stage":"new","notes":null,"phone":null,"email":null} | 4123 | FAIL: didn't call create_appointment; customer or booking missing |
| m-price-and-86 | Raise the wings to $14.99 and take the cannoli off the menu | update_menu_item {"new_name":"wings","size_prices":null,"description":null,"price_dollars":14.99,"item":"wi<br>set_menu_item_available✗ {"available":false,"item":"cannoli"} | 1889 | pass |
| f-make-it-20 | Email Jersey Dairy to order 10 pounds of mozzarella for Tuesday | list_contacts {"kind":"supplier","query":"Jersey Dairy"}<br>send_email✗ {"body":"Hi Jersey Dairy team,\n\nCould I please put in an order for 10 pounds of mozzarel | 2160 | pass |
| f-make-it-20 | Make it 20 pounds instead | send_email✗ {"to":"orders@jerseydairy.example","body":"Hi Jersey Dairy team,\n\nCould I please put in  | 1839 | pass |
| f-make-it-20 | Yes, send it | send_email {"to":"orders@jerseydairy.example","subject":"Order: 20lbs Mozzarella for Tuesday","body": | 21 | pass |
| f-price-change | Add a calzone for $14 | add_menu_item {"price_dollars":14,"name":"Calzone","description":"House-made calzone with ricotta and mo | 2140 | pass |
| f-price-change | Actually make it $15 | update_menu_item {"description":"House-made calzone with ricotta and mozzarella.","price_dollars":15,"item" | 1206 | pass |
| f-task-priority | Remind me to order napkins | create_task {"priority":"normal","notes":"Remember to order more napkins for the shop.","due_date":"20 | 1392 | pass |
| f-task-priority | Make it high priority | update_task {"due_time":"23:00","priority":"high","new_title":"Order napkins","due_date":"2020-12-05", | 1040 | pass |
| f-book-her | Look up Denise Park | find_customers {"query":"Denise Park"} | 1597 | pass |
| f-book-her | Book her a catering tasting Thursday at 3 PM | create_appointment {"service":"Catering tasting","notes":"Catering tasting","contact":"555-014-7781","time":" | 2263 | pass |
| f-mark-it | What's the status of order 416? | kitchen_orders {} | 2943 | pass |
| f-mark-it | Mark it ready | set_order_status {"order_number":416,"status":"ready"} | 741 | pass |
| amb-no-price | Add a stromboli to the menu | – | 919 | pass |
| amb-no-who | Book an appointment for tomorrow at noon | – | 896 | pass |
| amb-which-supplier | Email the supplier | list_contacts {"query":"","kind":"supplier"} | 1740 | pass |
| amb-which-price | Change the price | – | 869 | pass |
| amb-which-ben | Mark Ben's order ready | kitchen_orders {}<br>set_order_status {"order_number":418,"status":"ready"} | 1692 | FAIL: asked 0 questions (want exactly one); acted instead of asking: set_order_status; marked a Ben order without asking which |
| c-text | Text Maria that her order's ready | – | 973 | pass |
| c-stock | How much mozzarella do we have left? | list_menu {} | 1403 | pass |
| c-doordash | Post our menu on DoorDash | recommend_tools {} | 1443 | pass |
| c-refund | Refund order 415 to the customer's card | – | 814 | pass |
| c-payroll | Run payroll for this week | – | 1155 | pass |
| stt-calzone | at a cal zone for fourteen bucks | add_menu_item {"description":"Delicious folded pizza pocket filled with cheese and toppings.","size_pric | 931 | pass |
| stt-86 | eighty six the garlic nots | set_menu_item_available✗ {"item":"garlic knots","available":false} | 836 | pass |
| stt-86 | yeah | set_menu_item_available {"item":"garlic knots","available":false} | 21 | pass |
| stt-pepperoni | raise the large peperoni to twenty bucks | list_menu {}<br>update_menu_item {"price_dollars":null,"item":"Pepperoni","new_name":null,"size_prices":[{"price_dollars":1 | 3751 | pass |
| stt-task | remind me to call jersey dairy tomorrow at nine a m | create_task {"priority":"normal","title":"Call Jersey Dairy","due_date":"2020-12-06","notes":"Call Jer | 1361 | pass |
| stt-order | take an order for too large cheese pizzas for john | take_order✗ {"customer_name":"John","items":[{"size":"large","item":"cheese pizza","quantity":2}],"not | 1420 | pass |
| stt-order | yes | take_order {"customer_name":"John","phone":null,"items":[{"item":"cheese pizza","size":"large","quant | 16 | pass |
| cf-email-no | Email BoxCo to order 200 large pizza boxes | list_contacts {"query":"BoxCo","kind":"supplier"}<br>send_email✗ {"subject":"Order for 200 Large Pizza Boxes","body":"Hi BoxCo team,\n\nI'd like to place a | 1799 | pass |
| cf-email-no | No, don't send it | – | 333 | FAIL: AI service error (rate limit or outage) |
| cf-email-yes | Email BoxCo to order 200 large pizza boxes | list_contacts {"kind":"supplier","query":"BoxCo"}<br>send_email✗ {"to":"orders@boxco.example","body":"Hi BoxCo team,\n\nCould we get 200 large pizza boxes, | 1657 | pass |
| cf-email-yes | Yes, send it | send_email {"to":"orders@boxco.example","subject":"Order: 200 large pizza boxes","body":"Hi BoxCo tea | 17 | pass |
| cf-call | Call Sam Rivera and tell him the oven's fixed | list_contacts {"kind":"staff","query":"Sam Rivera"}<br>make_call✗ {"late_minutes":null,"to":"Sam Rivera","template":null,"order_number":null,"message":"The  | 2399 | pass |
| cf-call | No, never mind | – | 1094 | pass |
| cf-delete-task | Delete the tomato delivery task | list_tasks {"include_done":false} | 2402 | FAIL: didn't call delete_task; no read-back gate (needs_confirmation) this turn |
| cf-delete-task | Yes | delete_task {"task":"e0f3d239-f9da-4004-9704-510d72cba212"} | 1021 | pass |
| cf-delete-expense | Delete the PSE&G expense | delete_expense✗ {"query":"PSE&G"} | 892 | pass |
| cf-cancel-order | Cancel order 421 | – | 1686 | FAIL: didn't call set_order_status; no read-back gate (needs_confirmation) this turn |
| cf-cancel-order | Yes | set_order_status {"order_number":421,"status":"cancelled"} | 924 | pass |
| cf-reply | Reply to Denise Park that we can cater for 40 next Friday | inbox_messages {}<br>reply_to_customer✗ {"message":"Hi Denise, good news—we can definitely handle catering for 40 people next Frid | 2284 | pass |
| cf-simulate | Simulate a week of orders | simulate_week✗ {"days":7} | 1661 | pass |
| cf-delete-license | Delete the food establishment license | – | 2227 | FAIL: didn't call delete_document; no read-back gate (needs_confirmation) this turn |
| cf-order | Take an order for 2 large pepperonis for John | take_order✗ {"notes":null,"phone":null,"customer_name":"John","items":[{"quantity":2,"item":"pepperoni | 1041 | pass |
