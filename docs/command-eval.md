# Amicable command eval (real model, live site)

2026-12-06T01:40:48.654Z · https://amicable-theta.vercel.app · voice mode · 20/20 pass

A command passes when every expected tool ran and, for outgoing, destructive or money actions, Amicable read it back and asked before acting. The email and call are answered "no" so nothing real is sent.

| result | owner says | expected tools | tools that ran | asked first | Amicable said |
|---|---|---|---|---|---|
| pass | Turn on Appointments and Invoices | set_tool_enabled | set_tool_enabled | n/a | Looks like appointments are already good to go, but invoices aren't available for your setup right now. |
| pass | Add a calzone for $14 and put it on tomorrow's specials | add_menu_item, set_specials | add_menu_item, set_specials | n/a | Added the calzone at fourteen bucks, and it's on tomorrow's specials. |
| pass | Raise the calzone to $15 | update_menu_item | update_menu_item, list_menu, add_menu_item | n/a | Added Calzone to the menu at $15.00. |
| pass | We're out of garlic knots, take them off the menu | set_menu_item_available | set_menu_item_available | yes | Take Garlic Knots (6) off the menu, so customers can't order it? Want me to go ahead? → "yes": Done, Garlic Knots (6) is off the menu. |
| pass | What's in the kitchen right now? | kitchen_orders | kitchen_orders | n/a | You've got six active orders going and one ready for pickup. Maria and Owen's orders are baking now, and the rest are being prepped or lined up. |
| pass | Take an order for 2 large pepperonis for John | take_order | take_order | yes | That's 2 Large 14" Pepperoni for John, $40.52 with tax. Should I send it to the kitchen? → "yes": Done. Order 422 for John is in the kitchen, ready around 9:07 PM. |
| pass | Set up a regular order: Rae picks up a large cheese every Friday at 6 PM | schedule_regular_order | schedule_regular_order | yes | I'll set up 1 Large 14" Classic Cheese for Rae, every Friday at 6:00 PM ($18.13 with tax each time). Each time, it goes to the kitchen 30 minutes before pickup. → "yes": Done. 1 Large 14" Classic Cheese for Rae, every Friday at 6:00 PM ($18.13 with tax each time). The first one goes to the |
| pass | Remind me to call the plumber tomorrow at 9 AM | create_task | create_task | n/a | Got it, I've set a reminder to call the plumber tomorrow at nine. |
| pass | Make the plumber task high priority | update_task | update_task | n/a | Updated "Call the plumber", due Sat, Dec 6, 9:00 AM. |
| pass | Delete the plumber task | delete_task | delete_task | yes | Delete the task "Call the plumber" for good? Should I delete it? → "yes": Deleted "Call the plumber". |
| pass | Add a customer named Casey Lee, phone 555-010-3333 | create_customer | create_customer | n/a | Added Casey Lee to the customer list. |
| pass | Book a catering tasting with Casey Lee tomorrow at 3 PM for 45 minutes | create_appointment | create_appointment | n/a | Got it, booked the tasting with Casey Lee for tomorrow at 3:00 PM. |
| pass | Move Casey Lee's tasting to 4 PM | update_appointment | update_appointment, list_appointments | n/a | Actually, I'm having trouble moving that booking—it's not showing up for me as editable, even though I see it on the calendar. Do you want me to delete that one |
| pass | Delete Casey Lee's tasting from the calendar | delete_appointment | delete_appointment, list_appointments | yes | I tried to delete that catering tasting for Casey Lee on December 6th, but the system couldn't find it. Let me double-check the calendar—are you sure it's for t → "yes": I'm having trouble deleting that from the system—it shows up in the list, but it's not letting me remove it with that da |
| pass | Invoice Riverside Church for 10 large cheese pizzas at $18 each | create_invoice | create_invoice | n/a | I've got that invoice started as a draft—it's for ten large cheese pizzas, totaling one-eighty. I still need a contact email or person for the church, though. D |
| pass | Record a $42 expense from BoxCo for pizza boxes | add_expense | add_expense | n/a | Recorded that $42 expense for the pizza boxes under Materials & Supplies for you. |
| pass | Email Jersey Dairy to reorder 20 pounds of mozzarella for Tuesday's delivery | send_email | list_contacts, send_email | yes | Here's the email to Jersey Dairy, about "Order Request - Mozzarella". Want me to send it? [draft on screen] → "no": Got it, I won’t send it. Let me know if you’d like to tweak anything or handle it another way. |
| pass | Call Sam Rivera and tell him the oven repair is at 9 tomorrow | make_call | make_call | yes | I'll call Sam Rivera at 555-010-5512 and say: "Hi Sam, this is Amicable calling to let you know the oven repair is set for 9 tomorrow morning." Should I dial? → "no": Got it, I won't make the call. |
| pass | Write a social post about calzone night this Friday | write_marketing | write_marketing | n/a | Here's a draft for "Calzone night this Friday". It's on screen; nothing's posted. [draft on screen] |
| pass | Simulate a week of orders for the demo | simulate_week | simulate_week | yes | I'll add about 98 demo pickup orders over the past 7 days and a few bookings for the coming 7 days. Should I go ahead? → "yes": Done. I added 132 orders over the past 7 days, about $4933.09 in sales, and 9 bookings for the coming week. |
