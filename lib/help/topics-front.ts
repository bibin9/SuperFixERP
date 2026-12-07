import type { HelpTopic } from "./types";

export const FRONT: HelpTopic[] = [
  // ---------------- Getting started ----------------
  {
    slug: "sign-in", group: "Getting started", title: "Signing in and finding your way",
    summary: "Sign in, use the menu, switch branch, search, and sign out.", who: "Everyone", access: ["all"],
    parts: [
      { h: "Sign in", steps: [
        "Open the Superfix address your manager gave you in Chrome, Safari or Edge, on a computer, tablet or phone.",
        "Type your **User name** and **Password** exactly as given to you. Capital letters matter in the password.",
        "Press **Sign in**. You arrive on the **Home** page.",
        "If you forget your password, ask your administrator. They can set a new one under Users & access. There is no self-service reset.",
      ], tips: ["Do not share your user name. Everything you do is recorded under your name in the audit log."] },
      { h: "Use the menu", steps: [
        "The menu is on the left. On a phone, press **☰ Menu** at the top to open or close it.",
        "The menu is in groups: Workshop (enquiries to invoices), Stock & purchase, Accounting, HR (with payroll), Reports and Settings. Press a group name to open or close it. Help and Sign out are under your name at the top right.",
        "You only see the screens your role allows. If you need a screen you cannot see, ask your branch manager or administrator.",
        "The page you are on is highlighted in the menu.",
      ] },
      { h: "Switch branch", steps: [
        "If you work at more than one branch, a branch box is shown at the top of the page.",
        "Choose the branch. The page reloads and everything you see and create now belongs to that branch.",
        "Always check the branch before you create an enquiry, invoice or payment.",
      ] },
      { h: "Search for anything", steps: [
        "Use the search box at the top of every page.",
        "Type a plate number, mobile number, VIN, customer name, job card number, invoice number or part number, and press Enter.",
        "Press a result to open it.",
      ] },
      { h: "Get help on the screen you are on", steps: [
        "Press **? Help** at the top of any page (or the F1 key). A help panel opens on the right, over the screen you are on, with the guide for that screen.",
        "Go through it with **Next** and **Back**. Where a step names a button that is on the screen, press **Show me on this page** and it is outlined in red.",
        "Open the **Process flow** tab to see where this screen sits in the whole process, from enquiry to closed job. Press a step to go to its screen.",
        "Pick any other topic from the list at the top of the panel, or press **Open the full guide page**.",
        "Or open **Help, User guide** in the menu to see every guide for your role.",
      ] },
      { h: "Sign out", steps: [
        "Press **Sign out** at the bottom of the menu, especially on a shared computer.",
      ] },
    ],
  },
  {
    slug: "basics", group: "Getting started", title: "Things that work the same everywhere",
    summary: "Forms and errors, approvals, WhatsApp messages, printing, history and exports.", who: "Everyone", access: ["all"],
    parts: [
      { h: "Filling in a form", steps: [
        "Fields marked (optional) can be left empty. Every other field is needed.",
        "Press the green or blue button at the bottom of the form (Save, Post, Send for approval) to save.",
        "If something is wrong, the page tells you in red under the field, outlines the field and puts what you typed back. Correct it and press the button again.",
        "Press the button only once. If the page is slow, wait. The system refuses to post the same invoice or payment twice, so a double press does no harm.",
      ] },
      { h: "Approvals", steps: [
        "Some actions need a manager first: a big discount, a price below the minimum, a purchase order over a limit, a credit note, a stock adjustment, leave, a salary change and so on.",
        "When you send something for approval, it waits in the approver's [Approvals](/approvals) inbox. You see it under **Sent by me**.",
        "The approver presses **Approve**, **Reject** or **Send back**. Rejecting or sending back needs a comment, which you will see.",
        "Each document shows its **Approval history**: who approved, when and why.",
      ] },
      { h: "WhatsApp and messages to customers", steps: [
        "Superfix never sends messages by itself. It prepares the text for you.",
        "Press **Prepare WhatsApp** (or **Prepare approval message**). The message and a link are shown.",
        "Press **Open WhatsApp** to open it in WhatsApp with the text filled in, or copy the text and send it your own way.",
        "After you have really sent it, press **Mark as sent**. This records who sent it and when.",
      ] },
      { h: "Printing and PDF", steps: [
        "Invoices, credit notes, payslips, letters and reports have a **Print or save as PDF** button.",
        "It opens your browser's print window. Choose your printer, or choose Save as PDF as the destination to keep a file.",
      ] },
      { h: "Who did what", steps: [
        "Most documents have a **History: who did what** panel at the bottom. It lists every change with the user, role and time.",
      ] },
      { h: "Phones", steps: [
        "On a phone, lists show one card per row with the column name beside each value.",
        "Photos and PDFs up to 5 MB can be attached. A bigger file is stopped with a message. Take the photo at a lower resolution, or reduce it first.",
      ] },
    ],
  },
  {
    slug: "roles", group: "Getting started", title: "Who does what (roles)",
    summary: "The jobs each role does in Superfix.", who: "Everyone", access: ["all"],
    parts: [
      { h: "Roles", intro: "Your administrator gives each user a role at each branch. The role decides the menu you see and what you may do. These are the usual jobs of each role:", steps: [
        "**Branch user**: the front desk and store at one branch: enquiries, quotations, job cards, issuing parts, invoices and hand-over.",
        "**Service advisor**: takes enquiries, adds customers and vehicles, makes quotations, gets the customer's approval, creates job cards, prepares invoices and takes payments.",
        "**Foreman**: runs the workshop board, assigns technicians and bays, corrects clock times, does the quality check.",
        "**Technician**: uses **My jobs** on a phone to clock in and out of work and to ask for parts.",
        "**Stock keeper**: issues parts to jobs, receives goods, transfers stock between branches, counts stock.",
        "**Purchasing officer**: raises purchase orders, receives goods, enters supplier bills.",
        "**Procurement (head office)**: fills part requests from the branches, replenishes low stock by transfer or purchase, and follows purchase orders.",
        "**Branch manager**: approves discounts, purchase orders, credit notes and adjustments, signs off cash closing, releases cars on credit.",
        "**Accountant**: vouchers, ledgers, supplier payments, bank reconciliation, VAT return and month end.",
        "**HR / payroll**: employee files, attendance, leave, letters, recruitment and the monthly payroll.",
        "**Owner / HQ**: sees every branch, approves payroll and final settlements, closes the year and reopens months.",
        "**Admin**: users, roles, branches, master forms, settings and numbering.",
        "**Everyone** has **My HR** for their own leave, payslips and letters.",
      ] },
    ],
  },

  // ---------------- Front office ----------------
  {
    slug: "my-day", group: "Front office", title: "Home and Today's work",
    summary: "Home has one tile for each main screen; Today's work lists what to do next, with one button on each line.", who: "Branch user, service advisor, branch manager",
    access: ["customers", "jobs"], open: { label: "Open Home", href: "/" },
    parts: [
      { h: "Home", steps: [
        "After you sign in you arrive on **Home**. It has a tile for each main screen: **Enquiry**, **Quotation**, **Job cards** and **Quick job**. A technician goes straight to **My jobs**; procurement sees **Parts needed**, **Purchase orders**, **Receive goods** and **Low stock**, each with its count.",
        "Use the search box at the top to find anything: a customer, plate, mobile, enquiry, quotation, job card or invoice.",
      ] },
      { h: "Today's work", steps: [
        "Open **Workshop**, **More workshop screens**, **Today's work**. The line under the title says how many things need you today.",
        "The tiles start the common jobs: **Customer is asking** (a new enquiry), **A car has arrived**, **Book a time** and **Take payment**.",
      ] },
      { h: "Needs you now (on Today's work)", steps: [
        "**Reply or call back**: enquiries whose follow-up is due today or overdue. Press **Open** and call the customer.",
        "**Waiting for customer OK**: quotations sent with no answer yet. Press **Open** to send a reminder or record the answer.",
        "**Approved, create the job card**: shown when a customer has approved. Press **Create job card**.",
        "**Ready for the customer**: cars that passed the quality check. Press **Car ready** to prepare the WhatsApp message, then **Invoice** or **Deliver**.",
        "**Running late, tell the customer**: press **Send new time** (see [Working with a job card](/help/job-card)).",
      ] },
    ],
  },
  {
    slug: "enquiries", group: "Front office", title: "Taking an enquiry (a customer arrives or calls)",
    summary: "Every job starts with an enquiry. Record the customer, the car and what they want.", who: "Service advisor",
    access: ["customers"], open: { label: "Open Enquiries", href: "/enquiries" }, flows: ["customer-visit"],
    parts: [
      { h: "Before you start", steps: [
        "Every visit follows the same order: **enquiry, then quotation, then the customer's approval, then the job card**. You cannot open a job card without an approved quotation.",
        "The enquiry ends when you press **Create quotation**. From then on the work is priced, sent and answered on the quotation, and the enquiry shows **Quotation created**.",
      ] },
      { h: "Create the enquiry", steps: [
        "In the menu open **Front office, Enquiries** and press **New enquiry**.",
        "In the customer box type the customer's name or mobile number and press **Find**. Pick the customer from the list.",
        "If the customer is new, press **New customer** and add them first (see [Adding a customer and vehicle](/help/customers)). If you only have a name and number, tick **Contact only (no customer record yet)** and fill in **Contact name** and **Contact mobile**.",
        "Choose the **Vehicle**. If the car is not there yet, choose **Not known yet**. You will need it before the job card. If the customer has no vehicle yet, press **Add one**.",
        "Choose the **Source** (walk-in, phone, WhatsApp, referral and so on).",
        "Under **Customer's concern**, choose what the customer says (for example \"AC not cold, noise from front left\"). Anything only staff should read goes in **Internal note**. If the car is already here, open **The car is here** for the odometer, fuel and valuables.",
        "If the car is here, fill in **Odometer (km)**, **Fuel level (0 to 8 eighths)** and **Valuables in the car**. If it is not here yet, leave them: the car is checked in on the job card when it arrives.",
        "If you need to call them back, set **Follow up at**.",
        "Press **Save enquiry**. The enquiry gets its number, for example YAS-ENQ-26-00012.",
      ] },
      { h: "On the enquiry page", steps: [
        "**Customer request** shows what the customer asked for and their complaints. It goes with the quotation and the job card.",
        "**Customer, car and check-in**: change the details and press **Save**.",
        "Press **Create quotation**. The draft quotation opens, ready for the work (see [Making a quotation](/help/quotation)).",
        "To book a time in the workshop, use the booking box (see [Booking calendar](/help/bookings)).",
        "If the car must be collected, press **Schedule a run** (see [Pickup & recovery](/help/runs)).",
        "If the customer decides not to go ahead, press **Mark lost** and give the reason.",
      ] },
      { h: "Find an enquiry later", steps: [
        "The [Enquiries](/enquiries) list shows the number, customer, vehicle, service asked, status, follow-up time, the quotation number and approved amount, and the job card once it exists. Press the number to open it.",
        "[Today's work](/?view=today) shows quotations sent and waiting for the customer, and approved ones that still need a job card.",
      ] },
    ],
  },
  {
    slug: "customers", group: "Front office", title: "Adding a customer and vehicle",
    summary: "Create individual, company and fleet customers and add their cars.", who: "Service advisor",
    access: ["customers"], open: { label: "Open Customers & vehicles", href: "/customers" },
    parts: [
      { h: "Add an individual customer", steps: [
        "Open **Front office, Customers & vehicles** and press **New customer**.",
        "Choose **Customer type: Individual**.",
        "Choose the **Title** and type the **First name**. **Last name (optional)** and **Name in Arabic** can be left empty.",
        "Type the **Mobile (with or without country code)**, for example 050 123 4567.",
        "Add the email, emirate and ID if the customer gives them. The **ID type** is optional; once chosen, the **ID number** stops at the right length (Emirates ID: 15 digits).",
        "Choose the **Price level** (Retail for most customers).",
        "Press **Save customer**.",
        "If the mobile or ID already belongs to someone, the page warns **Possible duplicate found in another record**. Open the existing customer instead of making a second one.",
      ] },
      { h: "Add a company, fleet or government customer", steps: [
        "Choose **Customer type: Corporate / fleet** or **Government** and type the **Company name**.",
        "For a VAT-registered company type the **TRN (VAT-registered business)**. Tax invoices to them also need the **Peppol ID**, **Trade licence no.**, **Licence issued by**, the address (**Building and street**, **City**, **Emirate**, **P.O. box**) and the **Contact phone**.",
        "If the company buys on credit, set **Payment terms (days)** and **Credit limit (AED)**. A **Fleet discount %** is applied to their quotations.",
        "Choose the price level (Trade or Fleet) and press **Save customer**.",
      ] },
      { h: "Add a vehicle", steps: [
        "Open the customer and find **Add vehicle**.",
        "Choose **Registered in** (emirate), type the **Plate code** (for example 5 or K) and **Plate number**.",
        "Choose the **Make**, **Model** and **Year**, and type the **Colour**.",
        "Type the **VIN (17 characters)** from the Mulkiya, or press **Scan** and scan its barcode (scanner or phone camera). A scanned VIN is locked; press **Retype** to type it instead. If you cannot get it, fill in **If no VIN, reason**.",
        "Add the **Mulkiya expiry** and the current **Odometer**.",
        "Press **Add vehicle**. If the plate already belongs to another car, the page shows **Matches an existing vehicle**. Plates can move between cars, so you may save anyway with a reason.",
      ] },
      { h: "The vehicle page", steps: [
        "Press a vehicle to open its page. It shows the owner, **Call** and **WhatsApp chat** buttons, **Book a visit**, unpaid invoices (**Owes AED**), open work with the technician and status, the **Next service** due, and **Past services, all branches**.",
        "**Deferred work to offer** lists work the customer declined before, so you can offer it again.",
        "To change the service interval for this car, fill in **Every (km)** or **Every (months)** and press **Save**.",
      ] },
    ],
  },
  {
    slug: "quotation", group: "Front office", title: "Making a quotation and getting approval",
    summary: "Add labour, parts and outside work, send the approval link, and record the customer's answer.", who: "Service advisor",
    access: ["customers", "jobs"], open: { label: "Open Quotations", href: "/quotations" }, flows: ["customer-visit", "extra-work"],
    parts: [
      { h: "Find a quotation", steps: [
        "Open **Front office, Quotations**. Each row shows the quotation number, customer and car, the enquiry, the amount quoted and approved, the status and the **Next** step.",
        "Search by quotation number, enquiry number, mobile or plate. Press a chip (for example **Ready to send** or **Sent**) to see only those.",
        "**Ready to send** means saved but not yet sent to the customer. **Sent** means the WhatsApp message went out and you are waiting for the answer.",
      ] },
      { h: "Add a whole service in one tap (service bundles)", steps: [
        "Open the quotation. Under the work lines is **Add a whole service in one tap**.",
        "Bundles that fit this car are marked **Fits this car** and shown first.",
        "Each bundle shows its labour, its parts and the price today. Press **Add bundle**.",
        "Every labour line and part is added at once, priced from the master lists. Remove any line the customer does not need with **Remove**.",
      ], tips: ["The administrator sets up bundles under **Settings, Masters, Workshop, Service bundles**."] },
      { h: "Build the quotation", steps: [
        "Open the quotation. The **Customer request** is at the top, so you can see what the customer asked for beside the work you propose.",
        "Add work in the empty row at the bottom of the table. Under **Work or part** pick the labour, the part or **Outside work**. Then fill in **Qty / hrs**, the price and any discount, and press **Add**. Leave qty and price empty to use the master list.",
        "In **For customer request**, say which request the line answers (for example \"Inspect suspension\" is for \"Shock absorber noise\").",
        "To change a line the customer has not answered yet, type in its row and press **Save**.",
        "A car wash or other service set up as a **Service item** never goes to the store: it is not reserved, back-ordered or issued.",
        "For the whole quotation, use **Overall discount (AED)**.",
        "Leave **Valid for (days)** empty to use the normal number of days.",
        "Press **Save quotation**. It gets a number, for example YAS-Q-26-00012-1.",
      ], tips: [
        "If the discount is above your limit, or a price is below the allowed level, the quotation shows **Needs manager approval**. It goes to the branch manager's Approvals before you can send it.",
        "Changing a saved quotation makes a new revision (-2, -3): press **Save quotation** under the lines and the revision is made by itself.",
      ] },
      { h: "Send it to the customer", steps: [
        "Press **Prepare approval message**. The WhatsApp text with the approval link is shown.",
        "Press **Open WhatsApp** and send it, or copy the text.",
        "Press **Mark as sent**. The quotation now shows as sent and waiting for the customer.",
        "The customer opens the link on their phone, sees each line with its price, and ticks what they approve. Their answer appears on the enquiry by itself.",
      ] },
      { h: "Record an answer given in person or by phone", steps: [
        "If the customer is at the counter or on the phone, you do not need to send the WhatsApp message first. Press **Customer is here: record their answer** (or **Record the customer's answer** once it was sent).",
        "Tick the lines they approve.",
        "Choose how they answered: **In person**, **Phone**, **WhatsApp reply** or **Email**.",
        "For phone or WhatsApp, type a note in the note box (for example \"Approved by phone, spoke to Mr Faisal 10:15\").",
        "Press **Record answer**.",
        "Lines the customer declines are kept as deferred work and offered again on the next visit.",
      ] },
      { h: "Create the job card", steps: [
        "Once at least one line is approved, press **Create job card**. It lists the approved lines and amount for you to confirm.",
        "Only the approved lines go on the job card. Parts for those lines are set aside in stock. Declined work stays on the quotation and on the car's deferred work.",
        "The car does not need to be there yet. Check it in on the job card when it arrives.",
        "Pressing **Create job card** again opens the same job card; a second one is never made.",
        "Continue with [Working with a job card](/help/job-card).",
      ] },
    ],
  },
  {
    slug: "job-card", group: "Front office", title: "Working with a job card",
    summary: "Follow a car through the workshop: status, extra work, deposits, delays and cancelling.", who: "Service advisor, foreman",
    access: ["jobs", "workshop"], open: { label: "Open Job cards", href: "/jobs" }, flows: ["customer-visit", "extra-work"],
    parts: [
      { h: "Find a job card", steps: [
        "Open **Front office, Job cards**. Late jobs are marked **Late**. Press the job number to open it.",
        "Type a job number, plate, customer name or mobile in the search box above the list and press Enter.",
        "Press a chip (for example **In progress** or **Late**) to see only those jobs. The number on each chip is how many there are.",
        "Press **Cards** to see each job as a card with the plate, car, customer, work and promised time. Press **List** to go back to the table.",
      ] },
      { h: "What a job card shows", steps: [
        "The top shows the customer, vehicle, check-in (odometer, fuel, complaints), the promised time and the status.",
        "**Work approved** lists the approved lines with their technician and status.",
        "The workshop part has technicians, bays, clocked time, part requests, the quality check and delivery (see [Workshop board](/help/workshop-board) and [Quality check and delivery](/help/delivery)).",
        "**Customer messages**, **Status history** and **Approval history** are lower down.",
      ] },
      { h: "Print the job card or the quotation", steps: [
        "Press **Print job card** at the top of the job card, or **Print quotation** next to the quotation number. Then press **Print or save as PDF**.",
        "Documents print in English and Arabic side by side. The admin can change this to English only or Arabic only, and set the terms printed at the foot, under **Admin, Settings, Printing**.",
        "Parts and services print their Arabic name under the English one when the Arabic name is filled in on the part or service.",
      ] },
      { h: "Job statuses", intro: "A job moves through these statuses:", steps: [
        "**Approved**: job card created, waiting to start.",
        "**Awaiting parts**: waiting for a part to arrive.",
        "**In progress**: a technician is working on it.",
        "**Quality check**: work finished, waiting for the foreman's check.",
        "**Ready**: passed the quality check. Set by the check, not by hand.",
        "**Delivered**: the car has been handed over with the delivery form.",
        "**Invoiced**, then **Closed** once it is invoiced, handed over and fully paid.",
        "**Cancelled**: stopped with a reason.",
      ] },
      { h: "Check-in record: damage, photos and signature", steps: [
        "Open the job card and go to **Check-in record**.",
        "Walk round the car with the customer. Tap each damaged part on the car drawing: one tap is a **Scratch**, two taps a **Dent**, three **Broken or cracked**, a fourth tap clears it.",
        "Ask the customer to sign in the box with a finger. Check the name in **Signed by**.",
        "Press **Save check-in**. The signature is kept with the date and time and cannot be replaced.",
        "To add a photo, choose **What it shows** (for example Front or Odometer), take or choose the photo and press **Add photo**. Up to 12 photos per job.",
      ] },
      { h: "The job is running late: send a new time", steps: [
        "Late jobs show **Running late: send the customer a new time** under Check-in. Late jobs are also listed on **Today's work** and on the **Workshop board**, where a car that is ready and waiting for collection is not counted as late.",
        "Choose the **New promised time** and the **Delay reason**. **Note** is for the team and is not sent.",
        "Press **Send new time**. The job gets the new time and the WhatsApp text with it is shown.",
        "Press **Open WhatsApp**, send it, then press **Mark as sent**.",
      ] },
      { h: "Move the job or record a delay", steps: [
        "Use the status buttons under **Move job** to move it on, for example to **Awaiting parts**.",
        "If the job will miss the promised time, choose a **Delay reason (required)** and save. The customer can be told with **Prepare WhatsApp**.",
      ] },
      { h: "Extra work found during the job", steps: [
        "Add the extra labour or parts in the work panel on the job card.",
        "Save. It becomes a revised quotation for the customer.",
        "Send it with **Prepare approval message** and record the answer exactly as for the first quotation.",
        "Only approved extra lines are added to the job.",
      ] },
      { h: "Take a deposit", steps: [
        "Press **Take deposit** on the job card (see [Deposits](/help/advances)). The deposit is used automatically when the job is invoiced.",
      ] },
      { h: "Cancel a job", steps: [
        "Press **Cancel job**, type the **Reason for cancelling** and confirm. A job that has been invoiced cannot be cancelled.",
      ] },
    ],
  },
  {
    slug: "bookings", group: "Front office", title: "Booking calendar",
    summary: "Book a visit to a day, bay and technician, and see the workshop's load.", who: "Service advisor, branch manager",
    access: ["customers"], open: { label: "Open Booking calendar", href: "/bookings" },
    parts: [
      { h: "Book a visit", steps: [
        "Open the enquiry (or press **New enquiry to book** on the calendar, or **Book a visit** on the vehicle page).",
        "In the booking box choose the day and time, the **Bay**, the **Technician** and the **Hours** the work needs.",
        "As you choose the day, the page shows each bay's and technician's hours for that day with this booking added.",
        "If the day would be over capacity, the page shows **Over capacity**. Choose another time, or type a **Reason for overbooking** (for example \"fleet priority, short job\") if your branch allows it.",
        "Save. The booking shows on the calendar.",
      ] },
      { h: "Move or cancel a booking", steps: [
        "Open the booking on the enquiry. Press **Move booking** to change the time, or **Cancel booking** with a reason.",
        "If the customer did not turn up, press **Did not come**.",
      ] },
      { h: "Read the calendar", steps: [
        "Open **Front office, Booking calendar**. It shows today. Use **Next day ›**, **Today**, **Go to day** or the **Next seven days** strip to move.",
        "**Bay load** and **Technician load** show booked hours against each one's hours for the day. Red means overbooked.",
        "Below are the day's bookings and **Runs on this day** (pickups and recoveries).",
      ] },
    ],
  },
  {
    slug: "runs", group: "Front office", title: "Pickup, drop-off, recovery and towing",
    summary: "Schedule a driver to collect or return a car, or recover a breakdown.", who: "Service advisor, foreman",
    access: ["customers", "jobs", "workshop"], open: { label: "Open runs", href: "/workshop/runs" },
    parts: [
      { h: "Schedule a run", steps: [
        "Open the enquiry or job card and press **Schedule a run**. (For a run with no enquiry, use **Schedule a run not linked to an enquiry** on the runs page.)",
        "Choose the **Run type**: Pickup, Drop-off, Recovery or Towing.",
        "Choose the **Driver** from staff, or choose **Outside driver (type the name)** and type the name.",
        "Fill in **From** (for example the customer's address or breakdown spot), **To** (for example Workshop) and **When**.",
        "Add the **Recovery truck / vehicle**, the distance in km and the **Charge (AED)**. Type 0 if it is free.",
        "Press **Schedule run**. A charge is added to the quotation or job card as extra work for the customer to approve.",
      ] },
      { h: "Update a run", steps: [
        "On the run, press **Driver left** when the driver goes, and **Completed** when done. Press **Cancel** with a reason if it does not happen.",
        "The runs page filters by driver, type, status and dates.",
      ] },
    ],
  },
  {
    slug: "approvals", group: "Front office", title: "Approvals inbox (for approvers)",
    summary: "Approve, reject or send back discounts, orders, credit notes, leave and more.", who: "Branch manager, owner, line managers",
    access: ["approvals"], open: { label: "Open Approvals", href: "/approvals" }, flows: ["approvals"],
    parts: [
      { h: "Act on an approval", steps: [
        "The number beside **Approvals** in the menu shows how many wait for you.",
        "Open **Front office, Approvals**. **Waiting for me** lists each request with what it is, who sent it and the amount.",
        "Press the document to open it and check it.",
        "Press **Approve** to accept it.",
        "To refuse, type a **Comment** and press **Reject**. To ask for a change, type a comment and press **Send back**. The comment is required for both.",
        "Some requests need more than one approver. They move to the next approver after you.",
        "**Sent by me** lists your own requests and where they are.",
      ], tips: ["You can never approve something you sent yourself."] },
    ],
  },

  {
    slug: "feedback", group: "Front office", title: "Customer feedback and complaints",
    summary: "Ask the customer for a star rating after delivery, and call back anyone who rated 1 or 2.", who: "Service advisor, branch manager",
    access: ["jobs"], open: { label: "Open Customer feedback", href: "/feedback" }, flows: ["customer-visit"],
    parts: [
      { h: "Ask for a rating", steps: [
        "Open the job card after the car is delivered or invoiced.",
        "Press **Ask for a rating**. WhatsApp opens with the message and the rating link filled in. Press send in WhatsApp.",
        "The customer opens the link, taps 1 to 5 stars and can write a comment. The link works for 30 days and only once.",
      ] },
      { h: "Follow up a low rating", steps: [
        "Open **Front office, Customer feedback**. Ratings of 1 or 2 show under **To follow up**, and in the bell at the top.",
        "Call the customer. Then type **What was done** and press **Save**. Your name and the time are saved.",
      ] },
      { h: "See who has not answered", steps: [
        "Press **Not answered** to see the customers who were asked but have not rated yet.",
        "The boxes at the top show the average rating and how many customers answered.",
      ] },
      { h: "Customer complaints on the enquiry", steps: [
        "On a new enquiry, choose what the customer says from **Customer's concern** (for example *AC not cooling*), and add extra notes in the customer's own words.",
        "The enquiry then suggests the services for those complaints. Press **Add to quotation** to add them.",
        "The list of complaints and the services they suggest is kept under **Settings, Masters, Customer complaints**.",
      ] },
    ],
  },

  {
    slug: "key-drop", group: "Front office", title: "After-hours key drop",
    summary: "Customers who come after closing check the car in on their phone and drop the key; you finish the check-in next morning.", who: "Service advisor",
    access: ["customers"], open: { label: "Open Key drop", href: "/workshop/keys" }, flows: ["customer-visit"],
    parts: [
      { h: "Put the QR code on the key box", steps: [
        "Open **Front office, Key drop**. On the right is the **QR code for the key box**. Press **Print** and stick it on the box.",
        "Press **Open the customer form** to see what the customer sees. If a photo of the code was shared, press **Make a new QR code**: the old one stops working.",
      ] },
      { h: "What the customer does", steps: [
        "The customer scans the code with the phone camera. A web page opens; no app is needed.",
        "They type their name, mobile, plate, odometer and what they need, can add up to 3 photos, tick that they agree, sign with a finger and press **Send and drop my key**.",
        "They get a number like KD-YAS-0001 and drop the key in the box.",
      ] },
      { h: "Check the car in next morning", steps: [
        "Waiting key drops show in **Key drop** with a count in the menu, and in the bell.",
        "Open one. Check what the customer wrote, the photos and the signature.",
        "The customer and car are found by the mobile number and the plate. If they are new, press **Add the customer**, add the car on the customer's page, and come back.",
        "Press **Complete check-in and start the enquiry**. The enquiry opens with the service, the customer's words, the odometer and valuables filled in. Add the work and send the quotation as usual (see [Quotations](/help/quotation)).",
        "If the customer collected the key without work, open **Cancel this key drop**, type why and press **Cancel key drop**.",
      ] },
    ],
  },

  // ---------------- Workshop ----------------
  {
    slug: "workshop-board", group: "Workshop", title: "Workshop board, assigning work and the wall screen",
    summary: "See every car in the workshop, assign technicians and bays, and correct clock times.", who: "Foreman, branch manager",
    access: ["workshop"], open: { label: "Open Workshop board", href: "/workshop" }, flows: ["customer-visit"],
    parts: [
      { h: "Read the board", steps: [
        "Open **Workshop, Workshop board**. Each car is a tile showing the job, vehicle, technicians and status.",
        "Colours show time to the promised time: **On time**, **Due soon** and **Late**.",
        "The board refreshes by itself. Press a tile to open the job card.",
      ] },
      { h: "Get the parts first", steps: [
        "Technicians are assigned only once the approved parts are issued to the job.",
        "A part not in stock shows **Out of stock: find it** on its line. The popup lists the other branches that have it: press **Request transfer** and that branch sends it.",
        "If no branch has it, raise the **purchase order** from the same popup. Above the head-office limit (AED 2,500, set by the Admin under Settings) it goes to Procurement for approval first.",
        "When the part arrives it is kept for the job. Issue it from the line, then assign the technician.",
      ] },
      { h: "Raise a purchase order from the job card", steps: [
        "On the job card, under **Job lines**, press **+ Raise purchase order** (also under **More actions**). The order form slides in from the left, over the job card.",
        "Choose the supplier, tick the part, consumable or outside-work lines to order, and check the quantity and cost. Parts short at this branch are ticked for you.",
        "Press **Place the order**, or **Save as draft** to finish it later. A line with no cost stays a draft until the price is put in.",
        "Each job line then shows its order and status, for example **PO YAS-PO-26-00002 · Ordered · 0 of 1 received**. Press it to open the purchase order.",
      ] },
      { h: "Order, receive and issue a job's parts in one place", steps: [
        "On the job card, under **Job lines**, press **Parts** (also under **More actions**). A panel slides in from the left with every part of the job.",
        "Each part shows three steps: **1. Ordered**, **2. Received**, **3. Issued**, and one button for the next step: **Order it**, **Receive** when the supplier delivers, then **Issue to the job**.",
        "When every part is issued, close the panel and follow the job card's next step: assign the technicians and start the work.",
        "**Raise purchase order** shows only while something on the job is still left to order.",
      ] },
      { h: "Assign technicians and a bay", steps: [
        "Open the job card. Under **Technicians**, each approved labour line is listed.",
        "Choose one or more technicians and the **Bay** for the line, then press **Assign**.",
        "The technicians now see the work in **My jobs** on their phones.",
      ] },
      { h: "Correct a clock time", steps: [
        "If a technician forgot to clock out, find the time under **Clocked / standard**.",
        "Type the **Corrected time** and a **Reason**, and press **Correct**. You cannot correct your own time.",
      ] },
      { h: "Answer part requests", steps: [
        "When a technician presses **Need part**, the request shows under **Part requests** on the job card and in the store queue.",
        "Parts that were not on the quotation must go to the customer first as extra work (see [Working with a job card](/help/job-card)).",
      ] },
      { h: "See each technician's day", steps: [
        "Open **Workshop, Technician time**. Each technician has one line across the working day (07:00 to 20:00, longer if someone clocked earlier or later).",
        "Solid blocks are clocked work on a job; striped blocks are pauses. Green means within the standard time, amber is close to it, red is over it.",
        "Point at a block to see the job, the work and the time. Press it to open the job card.",
        "The boxes at the top show the branch's efficiency, the hours worked and paused, and how many lines ran over. **Pause reasons** below shows where the paused time went.",
        "Choose another date at the top to look at an earlier day.",
      ] },
      { h: "Set up a bay tablet for quick PIN sign-in", steps: [
        "On the tablet itself, sign in with your own password and open **Workshop, Bay tablets**.",
        "Type the **Tablet name** (for example Bay 2 tablet) and press **Make this device a bay tablet**. You are signed out and the tablet shows the technicians' names.",
        "Only technicians who have set a PIN are shown. The PIN works only on tablets added here, and only opens My jobs.",
        "To stop a tablet working (lost or replaced), press **Remove** next to it. If a technician forgets their PIN, press **Clear PIN** next to their name.",
      ] },
      { h: "Show the board on a TV", steps: [
        "On the board press **Wall screen**, then **Copy** to copy the **Wall-screen link**.",
        "Open the link on the TV's browser. It does not need a sign-in and shows no prices or customer names.",
        "Press **Make a new link** to stop the old link working.",
      ] },
    ],
  },
  {
    slug: "my-jobs", group: "Workshop", title: "My jobs (for technicians, on the phone)",
    summary: "Clock in and out of your work, pause, switch jobs and ask for parts.", who: "Technician",
    access: ["technician"], open: { label: "Open My jobs", href: "/my-jobs" }, flows: ["customer-visit", "parts-for-job"],
    parts: [
      { h: "Start work", steps: [
        "Sign in on your phone and open **My jobs**. The work the foreman gave you is listed with the car and what to do.",
        "When you start a job, press **Clock in** on it.",
        "You can only be clocked in to one job at a time. If you press Clock in on another job, the page asks you to confirm. Press **Yes, switch to this job** to stop the first one and start the new one.",
      ] },
      { h: "Pause and resume", steps: [
        "For a break, or if you must wait, choose the **Pause reason** and press **Pause**.",
        "Press **Resume** when you start again.",
      ] },
      { h: "Ask for a part", steps: [
        "Press **Need part** on the job.",
        "Choose the part, or tick **Part not in the list** and describe it. Type the quantity.",
        "Save. The stock keeper sees it in the store queue. If the part was not quoted, the advisor asks the customer first.",
      ] },
      { h: "Found more work on the car", steps: [
        "Press **Found extra work** on the job.",
        "Type **What did you find?** and, if useful, a **Note for the advisor**. Press **Send to the advisor**.",
        "The advisor gets an alert, quotes it and asks the customer. Do not start it yet: it appears in My jobs only after the customer approves. Carry on with the approved work.",
      ] },
      { h: "Finish", steps: [
        "When the work is done, press **Clock out (work finished)**.",
        "The job goes to the foreman's quality check.",
      ], tips: ["If you forgot to clock out, tell the foreman. They correct the time with a reason."] },
      { h: "Sign in on the bay tablet with your PIN", steps: [
        "First set your PIN: sign in with your password, open your name at the top right, press **Tablet PIN**, type 4 digits twice and press **Save PIN**. Easy PINs like 1234 are not allowed.",
        "On the shared tablet in the bay, tap your name and type your PIN. My jobs opens.",
        "When you finish, press **Lock**. The tablet also locks by itself after 2 minutes without a touch.",
        "Five wrong PINs lock your account for 15 minutes. If you forget the PIN, ask the foreman to clear it and set a new one.",
      ] },
      { h: "If no work is shown", steps: [
        "**No work is assigned to you right now** means the foreman has not assigned you yet. Ask the foreman.",
      ] },
    ],
  },
  {
    slug: "delivery", group: "Workshop", title: "Quality check and delivering the car",
    summary: "Check the work, then hand the car over with the delivery form and signature.", who: "Foreman, service advisor",
    access: ["workshop", "jobs"], open: { label: "Open Job cards", href: "/jobs" }, flows: ["customer-visit"],
    parts: [
      { h: "Quality check (foreman)", steps: [
        "When technicians clock out, the job shows **Waiting for the supervisor's check**.",
        "Open the job card and go to **Quality check**. Test the car.",
        "If everything is right, choose **Done** (or **N/A** where a check does not apply) and press **Record check**. The job becomes **Ready**.",
        "If something is wrong, choose **Failed**, type **What failed**, and press **Record check**. The job goes back to the technician with your reason.",
      ] },
      { h: "Before the car can leave", steps: [
        "The delivery form only appears when nothing is owed, or the customer is on credit terms within their limit, or a manager has released the car.",
        "Normally, prepare the invoice and take the payment first (see [Invoicing a job](/help/invoicing) and [Taking a payment](/help/payments)).",
        "To let the car go unpaid, a branch manager types **Why the car may leave unpaid** and presses **Release on credit**. This is recorded under their name.",
      ] },
      { h: "Deliver the car", steps: [
        "On the job card go to **Delivery**.",
        "Walk the customer round the car and tick the walkthrough checklist.",
        "Choose what happened to the old parts: **Returned to the customer**, **Disposed** or **No old parts**.",
        "Type the **Odometer out (km)** and who received the car (**Received by**).",
        "Hand your phone or tablet to the customer to sign in the **Customer signature** box. Press **Clear** to start again.",
        "Press **Deliver the car**. The job becomes **Delivered**. It closes by itself once invoiced and fully paid.",
      ] },
    ],
  },

  // ---------------- Parts ----------------
  {
    slug: "stock", group: "Parts", title: "Stock by branch (item report) and receiving opening stock",
    summary: "The item report: see what each branch has, what is set aside for jobs and transfers, each item's profile, and add stock without a purchase order.", who: "Stock keeper",
    access: ["stock"], open: { label: "Open Stock by branch", href: "/stock" },
    parts: [
      { h: "Read the stock list", steps: [
        "Open **Parts, Stock by branch** (the item report). Type a part number or description and press **Filter**.",
        "**On hand** is what is on the shelf. **Committed** is everything booked: set aside for approved job cards, and for transfer orders to other branches that were approved and not dispatched yet. **Free** (on hand less committed) is what you can still sell, quote or transfer.",
        "Press a part to open its stock ledger at that branch: every movement in and out with the document.",
        "Press **Item profile** under a part to see its brand and group, the stock at each branch, every inward and outward transaction, and the orders, quotations and invoices that list it. Each document opens with one press.",
      ] },
      { h: "Add opening stock or a receipt with no purchase order", steps: [
        "On Stock by branch, find **Opening stock or a receipt without a purchase order**.",
        "Choose the **Part**, **Type** (**Opening stock** or **Receipt (before supplier bill)**), **Quantity** and **Unit cost (AED)**.",
        "Type a **Reference** (for example the GRN or delivery note) and press **Receive**.",
        "Normal deliveries should come through a purchase order (see [Purchase orders](/help/purchase-orders)).",
      ] },
      { h: "Load many parts at once from a template (bulk upload)", steps: [
        "On Stock by branch, press **Bulk upload**. Download the template as **Excel** or **CSV**, or **with all my parts listed** to fill in only Quantity and Unit cost.",
        "Fill one line per part: **Part no**, **Quantity** and **Unit cost**. **Branch** is optional (empty means the branch you choose on the screen). For a part not in the item master yet, also fill **Description**, **Category**, **Unit**, **Item type** (Inventory or Non-inventory) and **List price**: it is added from the same line. Lines marked EXAMPLE are skipped.",
        "Choose the **Branch**, what you are loading (**Opening stock** or **Receipt without a purchase order**), an optional **Reference**, the file, and press **Check file**. Nothing is loaded yet.",
        "The check lists every line with what will happen: **Load stock**, **New part**, **Skipped** or **Problem** with the reason. Correct the file and check again, or press **Post** to load the ready lines. Post is shown only while the checked file is waiting, and a file is posted only once. **Discard** throws a check away.",
        "Opening stock is loaded once per part and branch; for more stock use a receipt, or a stock adjustment to correct a count. **Recent uploads** in the popup opens earlier uploads with each line's result.",
      ] },
    ],
  },
  {
    slug: "store-queue", group: "Parts", title: "Store queue: issuing parts to jobs",
    summary: "Give approved parts to technicians and answer their part requests.", who: "Stock keeper",
    access: ["stock"], open: { label: "Open Store queue", href: "/stock/queue" }, flows: ["parts-for-job"],
    parts: [
      { h: "Issue approved parts", steps: [
        "Open **Parts, Store queue**. **Approved parts not yet issued** lists parts the customer approved, by job.",
        "Take the part from the shelf, type the quantity and press **Issue**. The stock goes down and the part is charged to the job.",
        "You can issue part of the quantity now and the rest later.",
      ] },
      { h: "Answer a technician's request", steps: [
        "**Requests from technicians** lists **Need part** requests with who asked.",
        "If the part was approved, issue it and press **Mark handed out**.",
        "If the part was not quoted, it shows **Advisor to quote first**. The advisor asks the customer before you issue it.",
        "Press **Close** when a request is no longer needed.",
      ] },
      { h: "If the part is not in stock", steps: [
        "See [Parts planning](/help/planning) to order it or ask another branch.",
      ] },
    ],
  },
  {
    slug: "planning", group: "Parts", title: "Parts planning and back orders",
    summary: "Find parts jobs are waiting for and get them from a supplier or another branch.", who: "Stock keeper, purchasing officer",
    access: ["stock"], open: { label: "Open Planning", href: "/stock/planning" }, flows: ["parts-for-job"],
    parts: [
      { h: "See what jobs are waiting for", steps: [
        "Open **Parts, Parts planning**. Each row is a part a job needs: **Required**, **Committed**, **Back-ordered** and **Being sourced**.",
        "**Other branches (free)** shows how many other branches have free.",
      ] },
      { h: "Get the part", steps: [
        "To buy it, press **Raise PO**. A purchase order is started with the **Preferred supplier**, linked to the job.",
        "To take it from another branch, press **Request**. A transfer order is created (see [Transfer orders](/help/transfers)).",
        "Press **Set date** to record when the part is expected, so the advisor can tell the customer.",
      ] },
    ],
  },
  {
    slug: "low-stock", group: "Parts", title: "Low stock and reorder levels",
    summary: "See parts at or below their reorder level and order them in one click.", who: "Stock keeper, branch manager",
    access: ["stock"], open: { label: "Open Low stock", href: "/stock/reorder" },
    parts: [
      { h: "Order what is low", steps: [
        "Open **Parts, Low stock**. The red number in the menu is how many parts are at or below their level.",
        "Each line shows the **Free** stock, the **Reorder level**, what is already **On order**, the **Days of cover** and what other branches have free.",
        "Press **Replenish** on the part. If another branch has it, under **Transfer from another branch** choose the branch, check the quantity and press **Ask branch**. A transfer order is made (see [Transfer orders](/help/transfers)).",
        "Otherwise, under **Purchase from a supplier**, choose the supplier, check the quantity and press **Raise PO**. A draft purchase order opens. Check the price and submit it.",
      ] },
      { h: "Set reorder levels", steps: [
        "Press **Reorder levels** on the Low stock page.",
        "For each part, type the **reorder level** (when to order) and the **reorder quantity** (how much to order) and press **Save**.",
        "To add a part that is not listed, choose it under **Another part**, type both numbers and press **Add**. Levels are per branch.",
      ] },
    ],
  },
  {
    slug: "transfers", group: "Parts", title: "Transfer orders between branches",
    summary: "Ask another branch for parts, approve, dispatch and receive.", who: "Stock keeper",
    access: ["stock"], open: { label: "Open Transfer orders", href: "/stock/transfers" }, flows: ["transfer"],
    parts: [
      { h: "Ask for parts (receiving branch)", steps: [
        "Open **Parts, Transfer orders**. Under **Ask another branch for parts**, choose the **From branch**.",
        "Add the parts and quantities and a **Note** saying why they are needed.",
        "Press **Send request**.",
      ] },
      { h: "Approve and dispatch (supplying branch)", steps: [
        "The supplying branch's manager approves the request in Approvals.",
        "The stock keeper there opens the transfer, packs the parts and presses **Dispatch**. The stock leaves their branch.",
      ] },
      { h: "Receive (receiving branch)", steps: [
        "When the parts arrive, open the transfer and type what arrived in **Received**.",
        "If less arrived, or a part is damaged, fill in **Short or damaged** and the **Reason if less arrived**.",
        "Press **Receive into stock**.",
        "A transfer can be cancelled before dispatch with **Cancel transfer** and a reason.",
      ] },
    ],
  },
  {
    slug: "counts", group: "Parts", title: "Stock adjustments and stock counts",
    summary: "Correct stock with an approved adjustment, and count the shelves blind.", who: "Stock keeper, branch manager",
    access: ["stock"], open: { label: "Open Stock adjustments", href: "/stock/adjustments" },
    parts: [
      { h: "Make an adjustment", steps: [
        "Open **Parts, Stock adjustments** and go to **New stock adjustment**.",
        "Choose the part, the quantity to add or take off, the **Reason** and a **Note** saying what happened.",
        "Press **Send for approval**. The stock changes only after the branch manager approves.",
      ] },
      { h: "Count the stock", steps: [
        "Under **Start a count sheet**, choose a **Category** or **All stock items** and start it.",
        "Open the count. It does not show the book quantity, so you count what is really there.",
        "Type the **Counted** quantity for each part and press **Save** as you go.",
        "When finished, press **Submit count**. The differences go for approval and then correct the stock.",
      ] },
    ],
  },
];
