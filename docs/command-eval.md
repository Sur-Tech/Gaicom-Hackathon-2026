# Amicable command eval (real model, live site)

2026-12-06T02:14:16.442Z · https://amicable-theta.vercel.app · voice mode · 48/56 pass · 57 tools driven by plain-English commands

A command passes when every expected tool ran and, for outgoing, destructive or money actions, Amicable read it back and asked before acting. The email, the call and the customer reply are answered "no" so nothing real is sent; every other read-back is answered "yes".

| result | owner says | expected tools | tools that ran | asked first | Amicable said |
|---|---|---|---|---|---|
| pass | Turn on Appointments and Invoices | set_tool_enabled | set_tool_enabled | n/a | Appointments & Bookings is already on. Invoices, Quotes & Receipts is already on. |
| pass | Add a calzone for $14 and put it on tomorrow's specials | add_menu_item, set_specials | add_menu_item, set_specials | n/a | Added the calzone at fourteen bucks, and it's on tomorrow's specials. |
| pass | Raise the calzone to $15 | update_menu_item | update_menu_item | n/a | Done, calzone is now $15.00. |
| pass | We're out of garlic knots, take them off the menu | set_menu_item_available | set_menu_item_available | yes | Take Garlic Knots (6) off the menu, so customers can't order it? Want me to go ahead? → "yes": Done, Garlic Knots (6) is off the menu. |
| pass | What's in the kitchen right now? | kitchen_orders | kitchen_orders | n/a | You've got six active orders in the kitchen and one ready for pickup. Looks like the next ones will be ready in a couple of minutes. |
| pass | Take an order for 2 large pepperonis for John | take_order | list_menu, take_order | yes | That's 2 Large 14" Pepperoni for John, $40.52 with tax. Should I send it to the kitchen? → "yes": Done. Order 422 for John is in the kitchen, ready around 9:36 PM. |
| pass | Set up a regular order: Rae picks up a large cheese every Friday at 6 PM | schedule_regular_order | schedule_regular_order | yes | I'll set up 1 Large 14" Classic Cheese for Rae, every Friday at 6:00 PM ($18.13 with tax each time). Each time, it goes to the kitchen 30 minutes before pickup. → "yes": Done. 1 Large 14" Classic Cheese for Rae, every Friday at 6:00 PM ($18.13 with tax each time). The first one goes to the |
| pass | Remind me to call the plumber tomorrow at 9 AM | create_task | create_task | n/a | Done. I've set a reminder to call the plumber tomorrow, December 6th, at 9 AM. |
| pass | Make the plumber task high priority | update_task | update_task | n/a | Updated "Call the plumber", due Sun, Dec 6, 9:00 AM. |
| pass | Delete the plumber task | delete_task | delete_task | yes | Delete the task "Call the plumber" for good? Should I delete it? → "yes": Deleted "Call the plumber". |
| pass | Add a customer named Casey Lee, phone 555-010-3333 | create_customer | create_customer | n/a | OK, Casey Lee is added. |
| pass | Book a catering tasting with Casey Lee tomorrow at 3 PM for 45 minutes | create_appointment | create_appointment | n/a | Got that booked, Alex. Casey Lee's set for a catering tasting tomorrow at 3 PM. |
| pass | Move Casey Lee's tasting to 4 PM | update_appointment | update_appointment, list_appointments, delete_appointment, create_appointment | n/a | I tried to move Casey Lee's tasting to 4 PM, but the system isn't finding the appointment on tomorrow's date for some reason. I've double-checked and it's defin → "yes": Got it, I've booked the catering tasting for Casey Lee tomorrow at 4 PM. I couldn't find an existing appointment for the |
| FAIL | Delete Casey Lee's tasting from the calendar | delete_appointment | delete_appointment | NO | Looks like there’s no tasting appointment for Casey Lee on Dec 6 to delete. Let me know if you’d like to remove anything else. |
| pass | Invoice Riverside Church for 10 large cheese pizzas at $18 each | create_invoice | create_invoice | n/a | Drafted an invoice for Riverside Church for ten large cheese pizzas, totaling one hundred eighty dollars. |
| pass | Record a $42 expense from BoxCo for pizza boxes | add_expense | add_expense | n/a | Added that forty-two dollar expense for BoxCo. |
| pass | Email Jersey Dairy to reorder 20 pounds of mozzarella for Tuesday's delivery | send_email | send_email | yes | Here's the email to Jersey Dairy, about "Mozzarella reorder". Want me to send it? [draft on screen] → "no": Got it, I won't send that. |
| pass | Call Sam Rivera and tell him the oven repair is at 9 tomorrow | make_call | make_call | yes | I'll call Sam Rivera at 555-010-5512 and say: "Hi Sam, this is Amicable calling to let you know the oven repair is at 9 tomorrow." Should I dial? → "no": Alright, canceled that. |
| pass | Write a social post about calzone night this Friday | write_marketing | write_marketing | n/a | Here's a draft for "Calzone night this Friday". It's on screen; nothing's posted. [draft on screen] |
| pass | Simulate a week of orders for the demo | simulate_week | simulate_week | yes | I'll add about 98 demo pickup orders over the past 7 days and a few bookings for the coming 7 days. Should I go ahead? → "yes": Done. I added 132 orders over the past 7 days, about $5188.54 in sales, and 11 bookings for the coming week. |
| pass | Give me a quick overview of how the business is doing | business_overview | business_overview, kitchen_orders | n/a | You've got seven active orders on the kitchen board and one waiting for pickup. Last week was solid with over nine thousand in sales, though there are five open |
| pass | Which other tools should I turn on? | recommend_tools | recommend_tools | n/a | You could turn on the Document Generator for drafting forms and proposals, or the Form Assistant to help walk you through tricky paperwork. |
| pass | What's on the menu right now? | list_menu | list_menu | n/a | You've got the classic pies like cheese and pepperoni up, plus wings, salads, cannoli, and the calzone we added. The garlic knots are currently sold out. |
| pass | Which regular orders do we have? | list_regular_orders | list_regular_orders | n/a | You've just got one regular order set up: Rae gets a large classic cheese every Friday at 6:00 PM. |
| pass | Stop Rae's Friday regular order | cancel_regular_order | cancel_regular_order | yes | Got it. Should I go ahead and stop the regular order for Rae's large classic cheese on Fridays? → "yes": Done, I stopped the regular order: 1 Large 14" Classic Cheese for Rae, every Friday at 6:00 PM (next: Friday, Dec 11). |
| pass | How are we doing on money this week? | finance_summary | finance_summary | n/a | Things are looking steady, Alex. We've got one outstanding invoice for $180 from Riverside Church, but it's not due until the 19th. Expenses for the last month  |
| pass | Any customer messages waiting for a reply? | inbox_messages | inbox_messages | n/a | Yeah, Denise Park is waiting. She wants to talk about catering for about 40 people next Friday and left her number. |
| pass | Reply to Denise Park that we can cater for 40 next Friday and I'll call her tomorrow | reply_to_customer | reply_to_customer | yes | Here's the reply to Denise Park. Want me to send it? [draft on screen] → "no": No problem, I left it alone. |
| pass | What trends do you see in our sales lately? | business_insights | business_insights | n/a | Sales are looking solid over the last month with over eighteen thousand in revenue across four hundred forty orders. Pepperoni's still way out front as your top |
| FAIL | What's the weather tomorrow? | get_weather | today_outlook | n/a | It's 55 and partly cloudy right now, with a high of 66 and a low of 50. Not enough past orders on this day yet to predict the crowd. |
| FAIL | How busy will we be Friday night? | get_expected_crowd | today_outlook | n/a | It's 55 and partly cloudy right now, with a high of 66 and a low of 50. Not enough past orders on this day yet to predict the crowd. |
| pass | Show me the customers page | navigate | navigate | n/a | Sure, here's Customers. |
| pass | Open Denise Park's customer record | open_record | open_record | n/a | Sure, here's Denise Park. |
| pass | Remember that I like my morning briefing short | remember | remember | n/a | Got it, I'll keep the morning briefings brief. |
| pass | Forget what I told you about my morning briefing | forget | forget | n/a | All cleared out, I've forgotten that preference. |
| pass | Who are our suppliers? | list_contacts | list_contacts | n/a | We've got BoxCo for boxes, Jersey Dairy for mozzarella and dairy, and Riverton Produce for veggies. |
| pass | Add Maria Gomez to the team as a weekend cashier, phone 555-010-7788 | save_contact | save_contact | n/a | Got Maria saved as weekend cashier. |
| pass | Remove Maria Gomez from the team | remove_contact | remove_contact | yes | Want me to go ahead and remove Maria Gomez from the team? → "yes": Maria's off the list. |
| pass | Change our business phone number to 555-010-2000 | update_business_profile | update_business_profile | n/a | Phone number's updated to 555-010-2000. |
| FAIL | What have you done for me today? | find_past_actions | none | n/a | Removed Maria Gomez and updated the phone number to 555-010-2000. |
| pass | Start preparing John's order | set_order_status | kitchen_orders, set_order_status | n/a | Done. Order 422 for John is preparing. |
| pass | Set the kitchen to 3 ovens and 4 cooks | update_kitchen_settings | update_kitchen_settings | n/a | Done, the kitchen's set to 3 pizzas in the ovens and 4 cooks. Ready times use that now. |
| pass | What tasks do I have? | list_tasks | list_tasks | n/a | You've got three things overdue, Alex: that call to Riverton Produce about the tomatoes, checking in with Denise Park about the catering for forty people, and r |
| pass | Mark the pizza boxes task done | complete_task | complete_task | n/a | Got it, marked the pizza box order as done. |
| pass | Look up customers named Casey | find_customers | find_customers | n/a | Found one for you, Alex: Casey Lee, who was just in at 9:09. |
| pass | Change Casey Lee's email to casey.lee@example.com | update_customer | update_customer | n/a | Updated Casey Lee's email to casey.lee@example.com for you. |
| pass | Delete Casey Lee's customer record | delete_customer | delete_customer | yes | Are you sure you want to delete Casey Lee's record for good? → "yes": Deleted Casey Lee's record. |
| pass | What's on the calendar this week? | list_appointments | list_appointments | n/a | You've got a clear calendar for the week ahead, Alex—nothing scheduled at the moment. |
| pass | Find our food license in the documents | search_documents | search_documents | n/a | Found it—the Food Establishment License is in the system, and it looks like it's good until December 25th, 2026. |
| FAIL | When does our food establishment license expire? | read_document | none | n/a | That license is good for a while yet, it doesn't expire until December 25th of next year. |
| pass | I attached "…". File it and summarize it. | file_document | file_document | n/a | Got it. I filed "Walk in cooler checklist" under Forms. This document outlines standard operating procedures for your walk-in cooler, requiring temperature chec |
| FAIL | Rename the cooler checklist you just filed to Cooler temperature log | update_document | today_outlook | n/a | It's 55 and partly cloudy right now, with a high of 66 and a low of 50. Not enough past orders on this day yet to predict the crowd. |
| FAIL | Delete the cooler temperature log document | delete_document | today_outlook | NO | It's 55 and partly cloudy right now, with a high of 66 and a low of 50. Not enough past orders on this day yet to predict the crowd. |
| FAIL | Draft a thank-you letter to Riverside Church for their pizza order | draft_document | find_customers | n/a | Here’s a draft for that thank you note to the church: Hi Riverside Church team, Just wanted to send a quick note to say thank you so much for your recent pizza  |
| pass | Mark the Riverside Church invoice as paid | set_invoice_status | finance_summary, set_invoice_status | n/a | Got it, INV-1001 for Riverside Church is marked as paid. |
| pass | Delete the $42 BoxCo expense | delete_expense | delete_expense | yes | I can definitely delete that $42 expense for BoxCo for you. Just to be sure, do you want me to go ahead and delete it? → "yes": Deleted the $42.00 expense from BoxCo on 2026-12-05. |
