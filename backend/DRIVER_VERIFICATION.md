# Driver verification in local development

Use a development database, mock payments and fictional records. The browser can generate sample images. Never submit real identity cards, licence images, bank details or UPI handles. No funds move and no external identity service is contacted.

## Walkthrough

1. Open `/connected/driver` while signed out. Choose **New driver · verify phone**. Use the local SMS code printed by the backend.
2. Apply with an unused test email, for example `rider@example.test`. Open **Verify driver email** and paste the mock verification link from the backend. Sign out and sign back in with the driver password.
3. Submit the generated samples. Cycles require a photo and identity proof. Vehicles requiring a licence also need a registration number and dated licence and registration samples. Submission takes the driver offline until a new review.
4. Select a fictional UPI or bank destination. Replacing it resets its verification.
5. Open `/connected/admin`. Operations or a super admin can inspect the samples, record a reason and approve or request changes. Refresh verification before viewing an image or making a decision. A rejected application stays pending for resubmission.
6. Finance or a super admin can simulate a successful or failed ₹1 check. Retry a failure or replace the fictional destination. A newly reviewed driver must have a verified test destination before a simulated settlement can be paid. Pre-existing demo drivers without an application or destination retain the original payout simulation.
7. Refresh the driver review. The app shows the decision, document alerts and payout check status. Submission and review use the web workspace. The native development build displays the results.

## Operating details

- Dates are inclusive in India time. Warnings begin 30 days before expiry. Expired documents block fresh dispatch. Resolve an assigned or in-progress trip before suspension or replacement.
- A suspended driver cannot sign in as a driver. Operations may reactivate a complete application with current documents or return it for resubmission. Drivers must go online again.
- Pending submissions are versioned. New submissions replace the previous demo images. The backend encrypts samples with a key derived from the local authentication pepper. Changing that pepper makes previous samples unreadable.
- Only mock environments expose this workflow. Production would need private document storage, key rotation and retention controls, appropriate identity checks and a real payout verification provider.
