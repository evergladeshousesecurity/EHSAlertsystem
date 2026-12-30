# QR Doorbell | Multi-location staff alerts

Visitors open a location’s QR or NFC link to ask for routine desk assistance. Officers receive a high-priority ntfy app notification showing the sign name. A single Cloudflare Worker and SQLite-backed Durable Object handle every location, account and shift. The visitor needs a browser, JavaScript and internet access. Only duty phones need ntfy.

**Open [START-HERE.html](START-HERE.html)** in the extracted folder. It has Windows launch instructions and a phone test checklist. Use sample data for the pilot. Keep the regular contact method available. This is a supplemental doorbell for routine requests. Keep emergency and security alarm procedures independent. Call 911 in an emergency.

## Deployment defaults

Designed for US properties. The sign and visitor screen show 911. The default time zone is America/New_York. Adapt the emergency guidance, time zone and local data policy before use in a different region. GitHub hosts the project source. Deploy your own private configuration on Cloudflare. Never commit deployment artifacts or actual property data. The demo credentials work only in the temporary local simulator.

## Quick start

Use the current Node.js LTS (at least 22.19). Extract the entire folder. On Windows, the two numbered command files run the local demo and cloud setup separately. In a terminal, use the commands below from this folder.

1. Copy `DOORS.example.txt` to `DOORS.txt` before the first deployment. Paste one distinct public location name per line. The example lines start with # and are ignored. Use names up to 40 characters that identify the exact destination. Twelve locations are tested. If the list is empty, setup prompts for comma-separated names and defaults to Security Desk.
2. Run a local demonstration if desired. All outbound messages in this mode go only to the terminal. Open the desk address shown, sign in with `TEST-2468-ABCD`, start a shift and open a location link in another tab. Stop with Ctrl+C. The sample code is valid only in the demo.

```sh
npm ci
npm run demo
```

3. To verify locally, run `npm test` and `npm run check`. The first runs the local Worker and SQLite tests. The second builds with disposable configuration and Wrangler’s dry-run flag. Neither publishes the Worker.
4. For real phones, use an approved Cloudflare Workers Free account with a workers.dev subdomain. Make sure the account has no unrelated Worker named `qr-doorbell`. Use the same account and Worker name for every update. Run `npm ci` first if you skipped the demo.

```sh
npx wrangler login
node setup.mjs
```

5. Enter the account owner’s name and an approved public backup number. The number will appear on printed signs and visitor pages. Skip the optional ntfy token for a simple test. A token, if used, is entered locally and sent only to Cloudflare and ntfy. Keep setup and its terminal private.
6. Open the generated **desk-access.html** privately and scan the staff sign-in QR with your usual phone browser. Keep the generated owner code private. Give each officer a separate code under **Officers**. This staff QR contains only the login URL.
7. Print **print-all.html** for one US Letter page per location, single-sided, or use individual **sign-*.html** files. Check each sign against its door before posting. The same QR works for English, Spanish and French. A visitor can change language mid-call. The staff desk uses English. Optional NFC tags take the exact URL from that location’s single sign file. Test each tag before locking it.

## Shift routine

- Open **Set up or test this phone**. Install [ntfy for iPhone or Android](https://docs.ntfy.sh/subscribe/phone/) and allow notifications and sound. Paste the private topic into the app once. Use the same browser on a shared property phone. Different browser profiles and cleared cookies generate different topics. Never subscribe an unintended phone to that topic.
- Run **Test in 10 seconds**, lock the screen and confirm a prompt audible alert. Android users should enable Instant delivery where available. Check iPhone Focus, notification delivery schedules and sound. Repeat on cellular and Wi-Fi and wherever coverage may be weak. A successful publish alone cannot establish that a particular phone rang.
- Press **Start shift** on the tested phone. **Work alongside** keeps other phones on duty. **Take over** ends all other shifts. Only one officer is assigned to a given browser topic at a time. **Move here** transfers your own alerts to another device. A shift lasts up to 12 hours. A supervisor can create up to 60 accounts including the owner, with up to six duty phones at once.
- A request starts as soon as the visitor opens the link in a visible tab. Names, units and companies are optional, self-reported and unverified. The visitor can choose Resident, Visitor, Contractor or Delivery. Location comes from the sign link. Someone with a copied link can ring remotely. Verify the person and location through normal procedures.
- Tap the alert and answer on the signed-in desk. If the app opens another browser, open the saved staff page in your usual browser and select the matching reference. The first reply is preserved. The visitor page must stay open or be reopened within 15 minutes. The desk checks for updates every seven seconds while visible. Outbound push starts independently of this refresh.
- Each initial call with officers on duty gets one reminder scheduled after 30 seconds if still open and unanswered. It goes to the current duty phones. An active network request can still complete after handoff. A transient publish failure is retried once and may produce a duplicate with the same reference. At about 45 seconds without an answer, the visitor can ring again or use the configured number. The number appears immediately on a confirmed service failure or when off duty. No officers on duty means no push. Those calls remain in the log.
- Under **Timeline & actions**, record your arrival, add a note or enter a disposition and close the call. Closing without replying does not count as acknowledgment. Check outstanding requests before relief. **End shift** stops new calls. **Sign out** also ends the shift and invalidates that officer’s logins on all devices. Sign out on shared devices. For a lost phone, reset the officer’s code immediately. Test the replacement device and remove any obsolete subscriptions.

## Free operation and limits

Choose Cloudflare Workers Free and the free ntfy service. The app does not buy a domain, provision SMS, use Discord, request payment details or switch plans. The phone uses internet data. Any carrier data, voice calls to a backup number, printing and NFC tags are separate.

- [Cloudflare Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) describe free account quotas. Each browser refresh and reply check consumes requests. On free plans, requests may fail when quotas are reached.
- [ntfy publishing limits](https://docs.ntfy.sh/publish/#limitations) list 250 messages per day on ntfy.sh. One request to two duty phones normally uses two publishes, or four with a reminder. Test pushes and retries also use capacity. Twelve signs use the same service. Anonymous rate limits may be shared through the hosting network. A free ntfy account token can identify the publisher. It does not reserve or protect a topic.
- [ntfy terms](https://docs.ntfy.sh/terms/) exclude using the service as the sole or primary means for emergency or security alarms. Keep a separate reliable means of contacting staff. If an alert is missing, use the usual backup procedure immediately and check the desk timeline and service limits.
- The app permits 16 requests per internet connection in five minutes and six per sign per minute, with 40 per sign per hour. Shared Wi-Fi counts as one connection. Unopened scans, failed requests that never reach the Worker, invalid links and rate-limited attempts are outside the activity log.

## Records and privacy

The private supervisor desk shows matching calls, times in Eastern time, location, duty officers and shift IDs, alert attempts and outcomes, first acknowledgment, response time, arrival, notes and closure. Search by name, unit, sign, call ID or shift ID. Supervisors can inspect **Shift history**. Regular officers on duty can see recent open calls and records involving their current shift within the previous 12 hours. A service acceptance is separate from an officer acknowledgment. An arrival is manually recorded.

Routine calls expire after **90 days** by default. Shift history uses the same interval after the shift ends. Change `RETENTION_DAYS` in `wrangler.jsonc` to an approved value from 1 to 365, then redeploy. Shortening the period can purge older records. Supervisors can preserve a call and its timeline until release. Releasing a record older than the retention window can expire it immediately. Cleanup runs in batches on a timer. Held calls retain their own assignment details even after separate shift history expires. The app has no manual call-delete control. Cloud administrators still control the database.

A supervisor can export all matching pages as CSV. Use **Shift history** for a separate shift file. Save only to a restricted folder in an approved Drive account. This is a manual export. **Copy for BuildingLink** prepares text for manual submission. There is no automatic Google, email or BuildingLink transfer. External copies have their own retention and permissions.

The notification contains the sign label, a reference and a login-protected desk link. It omits visitor identity, apartment, staff credentials and reply authority. Free ntfy topics are unreserved. Anyone who learns a topic could subscribe or publish false alerts. Use only your bookmarked staff address for entering codes. Restrict access to account codes, topics, local configuration and exports. The Worker stores a short-lived keyed network marker for rate limits. If a visitor chooses to remember details, the browser saves them locally for review before resubmission.

## Updates and recovery

Keep the generated `doorbell-secrets.json` in the original setup folder and back it up privately. It contains working codes and keys. Never publish your deployment folder, pending configuration, staff or sign files, CSVs or real location list. A lost or leaked code should be rotated. Keep a separate clean source copy for sharing.

| Task | Command |
| --- | --- |
| Update code with existing settings | `node setup.mjs` |
| Add new names in DOORS.txt and keep existing signs | `node setup.mjs --add-list` |
| Add one location | `node setup.mjs --add "East Garage"` |
| Remove a location | `node setup.mjs --remove "East Garage"` |
| Replace one QR and NFC link | `node setup.mjs --new-code "East Garage"` |
| Change owner code and sign owner out | `node setup.mjs --new-my-code` |
| Rotate all phone topics and end shifts | `node setup.mjs --new-channel` |
| Change public backup number | `node setup.mjs --backup "NUMBER"` |

If deployment fails, keep `doorbell-pending.json` private. Correct the error and run `node setup.mjs` without flags to retry the exact same change. Confirm the printed URL and test each changed sign. Reprint signs after changing the number or codes. A locked NFC tag must be replaced when its URL changes.

For an earlier version, back up its settings and records, keep the same Worker name and Cloudflare account and copy the existing secrets file into the updated folder before setup. The migration keeps existing records and marks unavailable historical dispatch data as unknown. Phone routing changes to per-browser topics. Re-pair and test every phone, then restart shifts.

## Included components

The QR code generator is by Kazuhiko Arase. The embedded typeface is Barlow Semi Condensed. Their license notices are in [notices](notices). The local demo uses the Cloudflare runtime with an intercepted outbound service. It cannot verify real phone delivery or an account’s quotas.

## License

The project code is available under the [MIT License](LICENSE). Keep the copyright and permission notice in copies and substantial portions. The bundled QR generator and embedded Barlow typeface retain their own notices in [notices](notices).
