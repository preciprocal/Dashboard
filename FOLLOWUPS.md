# Follow-ups

Deferred work and known issues that are decided-but-not-done, so they do not
get lost between sessions. Each entry says what it is, why it was deferred, and
what unblocks it.

Not a general backlog. Things land here when they were found during other work
and consciously left alone, rather than being forgotten.

---

## 1. RESOLVED - one price catalog, and a check that it stays complete

The duplicated maps are gone; both callers read lib/config/stripe-prices.ts and
their differing fallbacks are deliberate and documented (activate keeps a payer
paid, the webhook does not grant off an unaccountable price).

`npm run verify:price-catalog` enforces completeness, which is what makes the
divergence safe: 9/9. It also confirms no live subscription sits on a price the
catalog cannot resolve.

Annual was removed as a product. Four prices belonging to already-archived
products are listed as tidy-up, not failures - an archived product cannot be
sold. Original note below.

**Severity: high. Predates the quota work, surfaced by it.**

The same unmapped price id produces opposite results depending on which code
path runs:

- `app/api/webhooks/stripe/route.ts` (`getPlanFromPriceId`) defaults to `free`
- `app/api/subscription/activate/route.ts` (`PRICE_TO_PLAN`) defaults to `pro`

A price id absent from those maps (a new Stripe product, a test price, a
renamed one) silently grants Pro on one path and downgrades to free on the
other. Whichever fires first wins.

There are **five** copies of plan pricing data in total:

| Location | Shape |
| --- | --- |
| `app/api/webhooks/stripe/route.ts` | price id to plan, unknown to `free` |
| `app/api/subscription/activate/route.ts` | price id to plan, unknown to `pro` |
| `app/(root)/pricing/page.tsx` | price ids + hardcoded display strings |
| `components/StripePaymentForm.tsx` | dead code, never imported |
| `lib/config/plan-prices.ts` | plan to amount (added for refund proration) |

**Deferred because** consolidating them touches the live billing path and
deserves its own change with its own review, rather than riding along with
quota or refund work. Owner to schedule.

**Unblocked by** nothing. Can be done any time.

---

## 2. RESOLVED - refunds are requested in Settings > Plan & Billing > Refunds

components/billing/RefundPanel.tsx calls /api/refund/request (preview, then
take it), with the amount, the fees deducted, the deadline and the reason when
nothing is available. Checkout is back on. Original note below.

**Severity: low while checkout is paused.**

`app/api/refund/request` (GET preview, POST submit) and `app/api/refund/policy`
are complete and tested, but nothing in the app calls them. There is no button
anywhere that starts a refund. This was also true before the refund work.

Needs: preview call, amount display, confirm step, the ineligibility
explanation, and the `quote_stale` retry path.

**Deferred because** checkout is paused (`app/(root)/pricing/page.tsx` renders
`PaymentPausedModal` and never mounts the Stripe form), so no one can subscribe
and therefore no one can qualify for a refund. It also needs copy decisions
about presenting a policy that denies zero-usage refunds, which belongs with
whoever owns pricing-page copy.

**Unblocked by** restoring checkout. Build it in that same pass.

---

## 3. `jobTracker` has no server-side metering

**Severity: medium. Blocks a product decision, not a bug.**

`checkAndIncrementUsage(_, 'jobTracker')` is called nowhere. `job_tracker_used`
is permanently 0 and the limit is enforced only by display logic in
`app/(root)/job-tracker/page.tsx`.

The `+20 tracked jobs` grant was removed from the Application Boost pack
because of this, and `assertGrantsAreEnforceable()` in `lib/config/packs.ts`
now throws if anyone re-adds a grant in an unmetered category.

**Needs a product decision first.** `usage_counters` is per-period and resets
every 30 days, but "8 tracked jobs" in the UI and "+20 tracked jobs" in the
pack copy both read as a *total capacity cap*. Those are different products,
and metering before settling it bakes in the wrong one.

When it happens, two write paths need the guard (`app/api/job-tracker/route.ts`
and `app/api/extension/track-job/route.ts`), and the extension's offline retry
queue needs handling for a quota rejection rather than retrying forever.

---

## 4. RESOLVED - analyze-resume uses the shared rate limiter

The premise was half wrong. The route was not unprotected: it had its own
`checkRateLimit`, a Redis fixed-window counter at 10 per 60s that failed open -
functionally the same as `applyRateLimit`. So this was a duplicated idea, not a
missing guard.

Now calls `applyRateLimit(request, userId, 'heavy')`. The caller gets
`Retry-After` and `X-RateLimit-*` headers instead of a bare 429, and the limit
moves with every other heavy route rather than needing its own edit. 'heavy' is
10 per 120s, so slightly stricter than before - the right direction for the most
expensive endpoint in the product.

Original note below.

**Severity: low.**

It is the primary resume endpoint and the only quota-consuming route with no
`applyRateLimit` call. Every other resume route uses `heavy` or `medium`.

The hourly cap added in `lib/ai/hourly-quota-limit.ts` now covers it on the
quota-abuse axis, so this is about short bursts only. Three-line fix, left out
because it changes a route's behaviour outside the approved scope at the time.

---

## 5. `0029_phone_verification.sql` is unapplied

Still true on 2026-10-11 (profiles.verified_phone does not exist), and still
harmless: production answers /api/phone/send-code with "not configured", so
Twilio is off. Apply 0029 before adding any Twilio variable.

**Severity: none today. Becomes blocking the moment Twilio is configured.**

Phone verification is fully built but dormant: `PHONE_VERIFICATION_ENABLED` is
derived from Twilio credential presence, and no Twilio vars are set, so
`requirePhoneVerification()` in `lib/ai/usage-guard.ts` returns early and
nothing is gated.

**Ordering matters when Twilio is added.** Apply `0029` FIRST, then set the
credentials. Setting credentials first turns the gate on and sends users to a
verify flow whose success path writes `profiles.verified_phone` - a column that
does not exist until `0029` runs. Since the write fails, `phone_verified` never
becomes true either, so every Free account created in that window is blocked
from consuming any quota with no way to clear it.

Note the blast radius is now smaller than it was. The gate used to live in
`middleware.ts` and blocked the entire app including `/pricing` and checkout;
since `1b854f0` it blocks only quota consumption on Free accounts, so an
affected user can still browse, pay, and manage their account.

---

## 6. `consume_pack_credit(p_field)` is a misleading parameter name

**Severity: cosmetic.**

It takes a `GatedFeature` key (`resumes`), not a `usage_counters` column name
(`resumes_used`). Passing the column name silently returns no credit, which is
how the bug fixed in `cf231d8` happened.

Postgres cannot rename a parameter in place, so correcting it needs a `DROP`
and `CREATE`. Not worth a migration on its own. **Fold it in whenever a later
migration next touches that function for another reason.**

---

## 7. PARTLY RESOLVED - quota numbers on the pricing page

The in-app half is done. `app/(root)/pricing/page.tsx` no longer hardcodes quota
strings; it calls `planFeatureLines()` from `lib/config/plan-features.ts`, which
derives them from `USAGE_LIMITS`. The credit pack cards use `featureLabel()`
from the same file.

**Still open: the landing page is a separate codebase and still has its own
copy.** Task 0 item 4 calls for serving quota data from one place across both.
`app/api/refund/policy` establishes the pattern for that kind of cross-repo
contract.

---

## 8. RESOLVED - session eviction now has a database backstop

`components/SessionHeartbeat.tsx` reads the response body it was already
receiving and signs the user out when `revoked` is true, so the cap no longer
depends solely on Redis. Two guards came with it: no redirect when already on
`/sign-in`, matching middleware's own loop guard, and `keepalive` removed from
the fetch, since a browser may discard a keepalive response body and the body
now matters.

Original diagnosis below.

**Severity: high for the control it is meant to provide.**

The concurrent-session cap is enforced in exactly one place, and that place has
a single point of failure with nothing behind it.

`middleware.ts` gates the revocation check on `sessionId && redis && !onSignIn
&& isDocumentNavigation(request)`. If Redis is unconfigured or down, **the
`redis &&` short-circuits and revocation is never enforced at all** - silently,
with no error path. `lib/session/registry.ts` only logs a publish failure.

There is a second, independent check that would have covered this, and it is
thrown away. `lib/session/registry.ts:60` computes `{ revoked: true }` from the
database, and `app/api/session/heartbeat/route.ts:64` returns it to the client:

```ts
return NextResponse.json({ ok: true, tracked: true, revoked: result.revoked });
```

But `components/SessionHeartbeat.tsx:24-30` awaits the `fetch` and never reads
the body. The DB-backed signal is computed, transmitted, and discarded.

**So eviction depends entirely on Redis, despite a working database check
already existing and being one `.json()` call away from being usable.** This is
not a cosmetic bug: it is the difference between the device cap having a
backstop and having none.

Two further limits on enforcement, both by design and documented in
`0026_user_sessions.sql:10-15`:

- Revocation is **advisory**. It cannot kill the GoTrue session; middleware
  signs the user out on their next page load.
- Only **document navigations** are checked (`Accept: text/html`). API calls
  and server-action fetches from an evicted session keep working indefinitely,
  so a session that never does a full navigation is never signed out.

Fixing the discarded flag is small: read the response in `SessionHeartbeat.tsx`
and sign out when `revoked` is true. That alone gives the cap a path that works
when Redis does not.

---

## 9. PARTLY FIXED - signup copy corrected, OAuth fingerprint gap remains

The error copy no longer claims "one free account per person", a rule the code
does not enforce (the IP limit is 3, so that sentence appeared on the fourth
attempt). Both copies reworded.

**Still open:** OAuth passes null for the fingerprint when checking and when
recording, so a Google signup is invisible to the device limit. Needs the
fingerprint at a point in the OAuth flow where it is not currently available.
Original audit below.

**Severity: medium. Audited, not fixed.**

| Control | Spec | Actual |
| --- | --- | --- |
| Per device | max 1 / 30d | 1 ✓ (`abuse-guard.ts:14`) |
| Per IP | max 1 / 30d | **3** (`abuse-guard.ts:38`) |
| OAuth fingerprint | required | **not passed** (`auth.action.ts:384,412`) |
| Window | last 30 days | fixed from first signup, not sliding |

The IP limit was knowingly raised from 1 to 3, with a documented reason: on the
OAuth path `exchangeCodeForSession` has already created the auth user by the
time the guard runs, so a block *deletes* that account. At 1, a second genuine
student on campus wifi would have their Google account created and destroyed.

The compounding problem is that OAuth passes `null` for the fingerprint both
when checking and when recording, so a Google signup is invisible to the device
limit entirely. **Net effect on the Google path: 3 accounts per IP per 30 days,
with no per-device limit at all.**

The error copy still says "Preciprocal allows one free account per person",
which is shown after the fourth IP attempt and misstates the enforced rule.

Also note `signup-limiter.ts:41` fails open when Redis is absent.

---

## 10. PARTLY FIXED - main case now flagged, still exact-match

The `involved.length >= 2` threshold is gone. A Free account uploading a CV a
paid account already holds is now flagged, which is the common shape and was
the case the rule was written for. `paidCounterparts` is recorded so a reviewer
can tell a free ring from a shared template.

**Still open:** it is exact SHA-256 equality, not near-duplicate. One changed
character defeats it. Needs simhash/minhash and a threshold. Original audit
below.

**Severity: medium. Audited, not fixed.**

Two gaps against the spec:

**It flags nobody when the counterpart is a paying account.**
`lib/abuse/resume-hash.ts:94-103` filters matches down to Free accounts, then
requires `involved.length >= 2`. If a Free account uploads a resume a Pro or
Premium account already holds, `involved` has length 1 and the function returns
**without flagging either account** - including the Free uploader, which is the
account the rule exists to catch.

**It is exact-match, not near-duplicate.** The spec asks for near-duplicate
detection. After normalisation it is a plain SHA-256 equality test, so one
changed character anywhere defeats it. The author documents this at
`resume-hash.ts:12-17`: real near-duplicate matching needs simhash/minhash and
a similarity threshold.

Minor: `.limit(25)` at `resume-hash.ts:80` silently truncates a large ring, and
uploads with no extracted text or under 400 characters are skipped with no
hash stored.

Correctly log-only with no blocking, and both write paths are covered.

---

## 11. RESOLVED - device spread is re-checked on heartbeats

`checkDeviceSpread` now runs on the existing-session path too, so an account
that crosses the threshold through activity on already-registered sessions is
re-evaluated without needing a fresh login.

`enforceSessionCap` deliberately still runs only on new sessions: it evicts the
oldest, and running it per heartbeat would let two tabs take turns evicting
each other. Original note below.

**Severity: low.**

`lib/session/registry.ts:85-86` - both `enforceSessionCap` and
`checkDeviceSpread` run only on the new-session branch. The existing-session
path returns at `registry.ts:69` first. An account that crosses the 3-device or
3-location threshold through activity on already-registered sessions is not
re-evaluated until the next fresh login.

---

## 12. RESOLVED - geolocation is only overwritten when present

`ip`, `geo_country` and `geo_city` are now written only when the incoming value
is non-null, so a headerless heartbeat no longer erases a location recorded at
session creation. Original note below.

**Severity: low.**

`lib/session/registry.ts:67` updates `geo_country` and `geo_city`
unconditionally on every heartbeat:

```ts
.update({ last_seen_at: now, ip: ctx.ip, geo_country: ctx.geoCountry, geo_city: ctx.geoCity })
```

The values come from Vercel edge headers (`x-vercel-ip-country`,
`x-vercel-ip-city`), which are absent off-Vercel and on local requests. A
session that recorded good geolocation at creation loses it on the first
heartbeat that arrives without those headers, so `checkDeviceSpread`'s location
set degrades toward empty and the geography half of the rule quietly stops
firing. Fix is to only overwrite when the incoming value is non-null.

---

## 13. MOSTLY RESOLVED - mock interview caps and cost logging are live

**Was: built but never deployed, no audio ever through it. Now deployed and
confirmed by real calls.** Two items remain, at the end of this entry.

### Done

**1. `0033_interview_call_costs.sql` applied.** Table and the
`interview_cost_summary` view both verified present.

**2. `VAPI_WEBHOOK_SECRET` set locally.**

**3. `serverUrl` attached to all 12 assistants.** Verified 12/12, scoped to
`end-of-call-report` only.

Note on verifying the secret: Vapi's `GET /assistant` never returns
`server.secret`. A probe value written and read back came back absent,
confirming it is write-only rather than unset. The readable signal is a
separate boolean, `isServerUrlSecretSet`, which reads true on all 12. Use that
flag, not the absence of `secret`, when checking this in future.

### Also done

**4. Env vars pushed to Vercel and deployed.** `/api/interview/session` and
`/api/vapi/webhook` both serve in production.

**5. Confirmed live by real calls.** `interview_call_costs` holds 3 rows with
real durations and costs, which is only possible if the assistant resolution,
the webhook secret and the report handler all work. The cost table was rebuilt
from that data: `VAPI_COST_PER_MINUTE` is now 0.107, measured, replacing the
0.15 back-solved from an estimate.

### STILL OPEN

**6. Rotate `VAPI_WEBHOOK_SECRET`.** The value was pasted into a chat transcript
during setup.

**7. A mixed interview has still never been checked for TWO cost rows summing
to the tier budget.** Seven interviews now exist with `type = 'mixed'`, so they
are being created - the claim in entry 16 that none were is out of date - but
nobody has confirmed that phase two stays inside its 40% share. If it overruns,
a mixed interview costs more than a solo one on the same quota unit. This is the
real test of the pre-split design and the only part of Task 6 still unproven.

**8. Re-check the cost estimate once there is a spread.** 0.107 is measured from
a single call, and Interview Boost is priced at a 52.9% margin on it with almost
no headroom. Compare `avg_cost_usd` in `interview_cost_summary` once more rows
land. If actual cost runs higher, that is a pricing conversation, not a reason
to quietly tighten limits.

### Known weaknesses, accepted

- **The wrap-up is client-side and bypassable.** It is a courtesy, not the cap.
  Stripping it out gets a call that terminates on `endCallMessage` instead of
  winding down gracefully - a worse interview, not a longer one.
- **A Free user who learns a Premium assistant id could use it.** The ids never
  reach the browser (`/api/interview/session` resolves them server-side), so
  this needs the id from somewhere else. Bounded overage: 4 extra minutes.
- **Squads were not used.** One call with two voices and one shared budget
  would be strictly better, but there is an open report that squad calls ignore
  `max_duration_seconds`, and proving otherwise needs a real call running past
  the cap. Worth revisiting if Vapi confirms a fix.

---

## 14. RESOLVED - the generate branch is gone

The `type` prop and both branches are removed. It was not inert: one dialled a
Vapi workflow id that is no longer configured, and the other pushed the user to
"/" on call end - the same silent redirect removed from the real path for
losing sessions. Original note below.

**Severity: none today. Unreachable. Logged so it is not capped by mistake, and
not reintroduced by accident.**

`startInterview()` in `app/(root)/interview/[id]/FullScreenInterviewpanel.tsx`
has a branch for `type === "generate"` that calls
`vapi.start(NEXT_PUBLIC_VAPI_WORKFLOW_ID, ...)`. That path does NOT go through
`/api/interview/session`, so it would bypass the tiered duration cap entirely
and run to Vapi's 600s default.

**It cannot be triggered.** Three independent reasons, any one sufficient:

1. `NEXT_PUBLIC_VAPI_ASSISTANT_ID` has **zero code references** anywhere in
   `app/`, `lib/`, `components/` or `constants/`. It exists only in the env
   file.
2. The only render site of `FullScreenInterviewPanel` is
   `app/(root)/interview/[id]/InterviewPageClient.tsx`, and it hardcodes
   `type="interview"`. No caller passes `"generate"`.
3. `NEXT_PUBLIC_VAPI_WORKFLOW_ID` is not set, so the branch would throw before
   dialling anything.

**If that branch is ever revived, it needs a cap before it ships.** Either
route it through `/api/interview/session` like every other call, or provision a
capped assistant for it. Do not simply set `NEXT_PUBLIC_VAPI_WORKFLOW_ID` and
pass `type="generate"` - that produces uncapped calls with no error.

Cleanest resolution is deleting the branch and the two unused env vars, but
that is a behaviour-adjacent edit to a file that was just rewired, so it was
left alone rather than folded into the Vapi work.

---

## 15. MOSTLY RESOLVED - 65 local advisories down to 4, none critical or high

Removed five packages nothing imported (nodemailer, @heygen/streaming-avatar,
@ai-sdk/google, ai, firebase-functions), then upgraded jspdf, puppeteer and
firebase-admin one at a time with a build between each, then pinned
lodash.merge to close the last high.

**The 4 that remain are moderate and unreachable from this codebase:** a JSZip
path traversal in `loadAsync` (we only ever generate a docx) and a uuid buffer
check in v3/v5/v6 (not called). Overrides for both were tried and reverted -
the patched versions are majors inside firebase-admin's tree, and forcing them
to close something unreachable is the worse trade.

html-docx-js is unmaintained with no fix available. Replacing it means a real
HTML-to-docx rewrite. Original note below.

**Severity: unknown until triaged. Needs its own pass.**

Reported by GitHub when `main` was pushed at `5f466b0`:

```
222 vulnerabilities: 8 critical, 106 high, 93 moderate, 15 low
```

https://github.com/preciprocal/Dashboard/security/dependabot

Entirely pre-existing and unrelated to the quota, refund or Vapi work - it
became visible because that push was the first change to the default branch in
a while.

Worth knowing before triage: this repo still carries `firebase`,
`firebase-admin`, `firebase-functions`, `firebase-scrypt` and
`react-firebase-hooks` despite the Supabase migration. Exactly one runtime
import of `@/firebase/*` remains (`lib/auth/verify-request.ts`, for the Chrome
extension's legacy Firebase token during the dual-auth grace window), plus
`firebase-scrypt` for legacy password migration. Retiring those once extension
token telemetry shows the Firebase path at zero would likely remove a
meaningful share of the tree in one step, which is a better first move than
bumping individual packages.

Also `nodemailer` and `@types/nodemailer` are installed with zero imports -
dead since the switch to Resend.

---

## 16. FIXED, ONE VERIFICATION OUTSTANDING

Both bugs are fixed. Behavioural routing maps rather than casts. The mixed
question split now uses the generator's own technical/behavioural arrays out of
`interviews.metadata` instead of halving the flat list by position -
`verify:mixed-split` proves it against production rows, and asserts the result
DIFFERS from the old halving so the test fails if the fix is a no-op.

**Still unverified:** that a mixed interview's two calls produce two cost rows
summing to the tier budget. Needs one real mixed interview. Original note below.

**The spelling half is fixed and deployed.** `toPanelType()` in
`InterviewPageClient.tsx` now maps British `behavioural` to the panel's
American `behavioral` instead of casting, so a behavioural interview gets the
behavioural interviewer. The 5 sessions described below ran before that.

**Still open: the mixed question split**, described under "The unverified half"
at the end of this entry. It is positional rather than semantic, and no mixed
interview has been checked for two cost rows summing to the tier budget.

Original diagnosis kept below, since it is the record of how the routing bug
was found.

This entry previously said no interview was ever created with `type = 'mixed'`
and that the spelling mismatch below was a suspicion worth checking. Both parts
were out of date. The current `interviews` table:

```
technical     14
mixed          7      <- they ARE being created
behavioural    5      <- every one of these ran with the wrong interviewer
```

### The confirmed half

`interviews.type` stores **`behavioural`** (British). The panel prop type is
`"technical" | "behavioral" | "mixed" | "system-design"` (American), and
`InterviewPageClient.tsx:342` bridges them with a **cast, not a map**:

```ts
const normalizedType = interview.type.toLowerCase() as "technical" | "behavioral" | "mixed";
```

`toLowerCase()` leaves `"behavioural"` unchanged, and the cast silences the
compiler. In `startInterview()` it then matches none of the branches and falls
to the `else` at line 357, which assigns the generic/technical interviewer and
leaves `resolvedPhase` null. Two lines later:

```ts
: resolvedPhase === "behavioral" ? "behavioural" : "technical"
```

so `sessionPhase` resolves to `"technical"` and the server hands back the
technical assistant.

**Net effect:** a user who books a behavioural interview is interviewed by the
technical persona, using the technical assistant, with the behavioural question
list. The duration cap still applies at the correct tier, so there is no cost or
safety impact - it is purely the wrong interview. It is invisible in the cost
data, which is why it went unnoticed across 5 sessions.

**Fix:** map rather than cast in `InterviewPageClient.tsx`. Note the Vapi env
var names use `BEHAVIOURAL` deliberately to match `InterviewPhase`, so pick one
spelling per layer and document which, rather than adding a third convention.

### The unverified half

Mixed interviews now exist, so the pre-split design does execute. What is still
unconfirmed is that two calls against one interview sum to the tier budget
(432s + 288s = 720s on premium). See entry 13, item 7.

Separately, the split is **positional, not semantic**: `phaseQuestions` halves
the single `questions` array, since `behavioralQuestions` is always undefined in
practice. If a mixed interview's questions are all technical, phase one asks
technical questions in the HR voice. That matches the symptom reported after the
first mixed run and is a second, independent bug from the spelling one.

---

## 17. RESOLVED - Networking Pack price divergence

Kept as a record of what the guard is for, since it is the only time it has
fired on a real mismatch.

The Networking Pack Stripe Price was $5.99 while `lib/config/packs.ts` said
$4.99. The purchase route's price check caught it before anything shipped and
refused to sell with 503 `PRICE_MISMATCH`, so no one could have been charged
the advertised price plus a dollar.

Resolved by updating the amount in Stripe. The Price id
(`price_1UHs6MQSkS83MGF9w7xmyW0T`) did not change, so no env var moved.
`npm run verify:pack-purchase` is now 31/31.

Worth keeping in mind that this only fires at purchase time. A divergence
introduced after a pack goes on sale is caught on the next attempted purchase,
not proactively - running the verify script in CI would close that gap.

## 18. RESOLVED - the UI can now buy a pack

`components/pricing/CreditPacks.tsx` renders the four packs on the pricing page,
POSTs the pack key to `app/api/packs/purchase` and follows the returned Checkout
URL. The page handles the `?pack=&status=` return from Stripe.

Still gated: `PACKS_CHECKOUT_ENABLED` is unset, so the route answers 503 and the
section shows a notice. See 21 for what else has to be true before flipping it.

## 19. RESOLVED - app/api/packs/refund

GET lists every pack with an eligibility verdict and a reason when refused.
POST voids the credits before calling Stripe, so a failure between the two
leaves the buyer briefly with neither rather than with both, and restores them
if Stripe rejects. Compare-and-set on `refunded_at is null` stops two
concurrent requests both reaching stripe.refunds.create.

`npm run verify:pack-refund`, 18 assertions. Original note below.

`pack_refund_eligible(p_pack_id, p_window_days)` exists in migration 0030 and
has zero callers. `app/api/refund/request` is subscription-only and never looks
at `credit_packs`.

The ledger is already shaped for it - `first_used_at` stays null until the first
credit is drawn, and FIFO consumption is oldest-first specifically to preserve
refund eligibility on the newest purchase. What is missing is the route that
reads that, calls `stripe.refunds.create`, and stamps `refunded_at`.

Until then a pack refund is a manual Stripe dashboard action, and whoever does
it must also set `refunded_at` by hand, or the credits stay spendable after the
money is returned.

## 20. RESOLVED - migration 0035 applied (stripe_events exists, checked 2026-10-11)

`lib/stripe/event-ledger.ts` claims the event id before the switch and confirms
after, releasing the claim if the handler throws so Stripe's retry is not
skipped. A ledger failure processes the event anyway - see the file for why
that is the right trade.

**Run migration 0035 to activate it.** Until then it logs a warning and behaves
exactly as before. `verify:pack-webhook` has a section that skips while the
table is absent and starts asserting once it exists.

Ordering is still unsolved and is the harder half. Original note below.

Adding `checkout.session.completed` did not change this, but it is worth
recording where the protection actually comes from.

Pack grants are safe: `credit_packs_payment_intent_key` is a unique index, so a
redelivered event hits a 23505 and returns `duplicate`. That is enforced by the
database.

The five subscription handlers are not protected that way. They are written to
be naturally idempotent - read, then write the same fields - which holds for
redelivery of the SAME event but not for out-of-order delivery of two different
ones. Stripe does not guarantee ordering. A `stripe_events` table keyed on
`event.id` would close it properly.

## 21. RESOLVED - Stripe webhook now receives the checkout events

Both `checkout.session.completed` and
`checkout.session.async_payment_succeeded` are subscribed on the enabled
endpoint, and `npm run verify:pack-webhook` passes 22/22 against production
with genuinely signed events.

Kept as a record because it was the single thing that would have taken money
and granted nothing, and because nothing in the app can detect it: a purchase
that is never reported is indistinguishable from one that never happened. If
pack grants ever go quiet, check this list first.

The endpoint as it was:

```
https://app.preciprocal.com/api/webhooks/stripe   (enabled)
  customer.subscription.created
  customer.subscription.deleted
  customer.subscription.updated
  invoice.payment_failed
  invoice.payment_succeeded
```

`checkout.session.completed` and `checkout.session.async_payment_succeeded` are
both absent. The handler for them exists and is tested, but Stripe would never
deliver them, so a customer would pay and receive nothing, with no error on
either side. Nothing in the app can detect this: from our side a purchase that
is never reported is indistinguishable from one that never happened.

Add both events to the endpoint before setting `PACKS_CHECKOUT_ENABLED=true`.
The checked list at the time of writing is test mode; live mode needs its own
endpoint, its own `STRIPE_WEBHOOK_SECRET`, and its own Products and Prices,
since none of the ids in `.env.local` exist in live mode.

## 22. No pack purchase has ever been paid for with a real card

Three suites cover this path and all pass:

```
npm run verify:pack-purchase    31/31   config, grant, idempotency, consume
npm run verify:pack-webhook     22/22   signed events at the real route
npm run verify:pack-checkout    35/35   authenticated route, both switch states
```

`verify:pack-webhook` signs its events with the real `STRIPE_WEBHOOK_SECRET` via
`stripe.webhooks.generateTestHeaderString`, so `constructEvent` validates them
exactly as it would a genuine delivery. Nothing is stubbed.

What that still does not prove: that Stripe's hosted Checkout page, an actual
card charge, and Stripe's own delivery infrastructure produce an event shaped
the way the harness assumes. The event bodies are hand-built from the API
documentation, so a field that differs in practice would pass here and fail in
production.

Closing it needs one test-mode purchase with card 4242 4242 4242 4242 against a
publicly reachable webhook URL, then confirming a `credit_packs` row appears.
That is the last unverified link.
## 23. RESOLVED - components/Agent.tsx deleted

Deleted, 680 lines. Confirmed unreferenced first: no static import, no dynamic
import by string, and typecheck clean afterwards.

Original note below.

Nothing imports it. The live interview UI is
`app/(root)/interview/[id]/FullScreenInterviewpanel.tsx`.

It mattered because it held a third copy of the interview panel-name logic, and
that copy had already drifted ("Sarah Mitchell" where the other two said
"Savannah Mitchell") while still carrying the two-Jennifers collision. It now
reads `panelFor()` from `lib/config/interview-personas.ts` like the other two,
so it cannot drift further or be revived with the bug in it.

That is a holding action. It should be deleted, which needs a check that no
route renders it dynamically and that nothing in the feedback flow
(`createFeedback`) depends on it being the caller. Left alone because deleting a
file is not something to fold into an unrelated fix.

## 24. The avatar videos referenced by the interview panel do not exist

`videoSources` in the panel points at `/videos/hr-female-avatar.mp4`,
`/videos/junior-<role>-avatar.mp4` and similar. `public/` contains no video
files at all, so every one of those is a 404 and the tiles fall back to initials
on a gradient.

Harmless today, and arguably better than a looping stock video. Worth knowing
because the fallback is what every candidate actually sees, so the initials in
`interview-personas.ts` are the real avatar and not a rarely-used backup.

If videos are ever added, they have to match the personas: the names are Indian
and gendered to match the Azure en-IN voices, so a generic stock face would
reintroduce the mismatch that entry was written to fix.

## 25. RESOLVED - .animate-fade-in-up breaks position:fixed; no other file affected

The eight files flagged below were checked individually. **None of them has the
bug.** In every case the `fixed inset-0` overlay is a sibling of the animated
element or lives in a different component, never a descendant - the animations
sit on cards, exactly as suspected. The interview waiting room was the only real
instance, because the class was on the page root wrapping everything including
the modals.

Also tried and rejected a stylesheet-level fix: ending the keyframes on
`transform: none` rather than `translateY(0)`. It looks like it should work,
since `none` does not create a containing block. Measured in Chrome, it does
not - an element with a transform animation keeps the containing block even
after filling to none:

```
inside .animate-fade-in-up  ->  x=240, y=40     (expected 0,0)
inside .animate-scale-in    ->  x=240, y=118
inside a plain div          ->  x=0,   y=0
```

The keyframes are therefore unchanged and `globals.css` carries the warning plus
those numbers, so nobody repeats the attempt.

Original note below.

Fixed on the interview waiting room, where it was a live bug: the device
settings dropdowns rendered offset from their triggers and the modal backdrop
stopped covering the viewport.

Cause: `.animate-fade-in-up` is `animation: fadeInUp .22s ease-out both`. The
`both` fill mode keeps the final keyframe after the animation ends, and
fadeInUp ends on `transform: translateY(0)`. A transform other than `none`
makes an element the containing block for every `position: fixed` descendant,
permanently. Anything positioned from `getBoundingClientRect()` - which returns
viewport coordinates - then lands offset by that element's own origin.

Measured rather than assumed: a fixed child at `top:0,left:0` rendered at
`x=240,y=76` inside the class, against `x=0,y=0` in a plain div.

`globals.css` now carries the warning next to the class.

**Not yet checked:** eight other files use both `animate-fade-in-up` and a
`fixed inset-0` overlay:

```
app/(root)/cover-letter/page.tsx
app/(root)/job-tracker/page.tsx
app/(root)/resume/upload/page.tsx
components/LayoutClient.tsx
components/resume/ResumeCard.tsx
components/ServiceModal/index.tsx
components/ui/confirm-dialog.tsx
```

Co-occurrence is NOT the bug. It only bites when the animated element is an
ANCESTOR of the fixed one, and in most of these the animation is likely on a
sibling card. Each needs a look at the actual nesting before being called
broken. The symptom to look for is an overlay that does not cover the whole
screen, or a popover landing away from its trigger.

The durable fix, if this recurs, is rendering overlays through a portal to
`document.body` so no ancestor transform can reach them.

---

## 26. RESOLVED - "Unlimited" was shown on capped paid plans, and admins were locked out of the job tracker

Found during a link/UI audit of the whole app.

Six pages derived "is this feature uncapped?" from the plan *name* rather than
from the quota table:

```ts
const isUnlimitedPlan = usageData?.plan === 'pro' || usageData?.plan === 'premium';
```

Only `jobTracker` is actually `-1` for pro and premium. Everything else is
capped, so five of the six pages told paying users "Unlimited" while
`canUseFeature()` - which reads the real limit - blocked them at the cap.
On `/resume/upload` the badge read "Unlimited" directly above an
`<UpgradeGate used={20} limit={20} />`.

The same expression also missed `admin`, whose limits are all `-1`. On
`/job-tracker` that made `canAddJob = apps.length < -1`, permanently false:
an admin could not add a single job, and the badge read "0 jobs left".

All six now read `isUnlimited(getLimit(feature))` from
`lib/config/usage-limits.ts`, which is the same table `lib/ai/usage-guard.ts`
gates on. Checked exhaustively: the old expression disagreed with gating on
31 of 50 (plan, feature) pairs, the new one on 0.

`/job-tracker` also now waits on `loadingUsage` before rendering. `getLimit()`
returns 0 until the usage fetch resolves, so a user with zero tracked jobs
briefly rendered the "limit reached" upgrade gate instead of their list.

**Not done:** `app/(root)/settings/page.tsx:741` still prints "Unlimited
interviews and advanced analytics" for any non-free tier, directly above a
meter showing the real `0 / 2`. Same class of bug, different shape - it keys
off `tier` rather than a feature limit, and the surrounding card would need
reworking rather than a one-line swap. `usagePct(used, -1)` on that page also
yields a negative bar width and an `0 / -1` label for admins.

---

## 27. RESOLVED - a mock interview could end with no analysis, and the page pretended otherwise

The AI analysis is part of the interview, not a separate thing the user
requests - but it was only ever produced once, inline, from a transcript that
existed nowhere but the browser (`allMessagesRef` in
`FullScreenInterviewpanel.tsx`). `createFeedback()` took the transcript as an
argument, stored only the derived analysis, and let the raw turns go out of
scope.

So if the OpenAI call errored, the tab was closed mid-generation, or the
network dropped between the call ending and the write landing, no analysis
could ever be produced for that interview again.

What the user saw: `app/(root)/interview/[id]/feedback` rendered
"AI Analysis in Progress" behind a spinner - on a server component, with no
polling and nothing running. It never resolved. `components/profile/Overview.tsx`
links *every* interview to that page with no guard on whether feedback exists
(`score` is optional there and explicitly guarded at render), so the dead
state was reachable from the profile.

Fixed in three parts:

- `0038_interview_transcript.sql` adds `interviews.transcript jsonb`.
- `createFeedback()` writes the transcript *before* the model call, so
  everything that can fail after that point is a retry rather than a loss.
- `ensureInterviewFeedback()` produces the analysis from the stored transcript
  when the page loads without one, and the page calls it. The fake spinner is
  replaced by an honest state for the cases that genuinely cannot be analysed
  (no transcript: abandoned sessions, and interviews taken before 0038).

**MIGRATION 0038 NOT APPLIED.** Like every migration here it needs running by
hand in the Supabase SQL editor. The code degrades safely without it - the
transcript write and the `select transcript` are both wrapped, so an absent
column means the honest "no analysis available" state rather than a crash -
but no interview will gain a recoverable transcript until it is applied.

**Not verified end to end.** Typecheck, lint and route compilation pass, but
the authenticated path (finish an interview, kill generation, reload the
feedback page) was not exercised - it needs a real session and a Vapi call.

---

## 28. RESOLVED - open email relays under app/api/firebase/emails

The unused reply route was deleted. Its sibling, the "ticket received" sender,
turned out to be a second relay (it emailed whatever address the request body
named) and moved to app/api/support/ticket-created, which now requires a
session, reads the ticket from the database, checks it belongs to the caller,
and refuses tickets older than ten minutes. Original note below.


**Severity: high. Found while adding unsubscribe links, not fixed with them.**

`POST /api/firebase/emails/reply` has no auth check and takes `to`, `subject`
and `replyMessage` straight from the request body, then sends through Resend
as `Preciprocal Support <support@preciprocal.com>`. Anyone can use it to send
arbitrary mail from our domain to any address, which is a phishing vector and
a fast way to burn the Resend quota and sender reputation.

Nothing in the codebase calls it any more: staff replies arrive through
`app/api/support/inbound-email`, which is where the support-reply unsubscribe
link was added.

**Deferred because** deleting a route is a separate decision from the
unsubscribe change. Unblocked by: confirming nothing outside this repo (an
admin tool, a Zap) still posts to it, then deleting the route.

---

## 29. RESOLVED - audit of 2026-10-11

Found by a full audit on 2026-10-11; the high-severity items were fixed the
same day, and the rest of the list in the days after:

- Records and alerts: disputes stored and kept current (migration 0052,
  `payment_disputes`), an invoice reminder two days before an emailed
  invoice is due, refund reasons stored, failed refunds alerted, Stripe
  dashboard refunds written to `refund_requests`, password and email
  changes recorded (`account_events`) and emailed, confirmed email changes
  synced to `profiles.email` and Stripe, failed sign-ins recorded with a
  hashed address, hard bounces opted out, data exports and closure
  requests recorded, support alerts sent with keepalive.
- Half-built: the resume editor imports PDFs for new uploads; unused
  components with fake content deleted; the product-updates setting says
  what it covers.
- Security found on the way: `/api/resume/proxy-pdf` served any user's
  files without a login; now signed-in and owner-only.
- Raw error text removed from about 16 API routes.
- UI: Templates paginates, names come from one place, the extension
  sign-in page, job application placeholder, Settings tabs on mobile,
  cover letter button, upload zone and Solutions colours.
- ERP: Operations panel (disputes, webhook health, deliverability,
  failed sign-ins), security history per user, logs paging, uncapped
  analytics, undo scheduled cancellation, coupon load errors, student
  labels, Teams admin check, no sample meetings, Firebase removed.
- Landing: AI interview analysis limits shown on the plan cards.

The two cosmetic leftovers are done too: `FirebaseService` is now
`ResumeService` (lib/services/resume-service.ts), the dead Firebase error
branches are gone, and Settings only saves notification preferences.

**Needs a Stripe setting:** add `charge.dispute.updated` and
`charge.dispute.closed` to the live webhook so dispute statuses update.

## 30. RESOLVED - server actions in lib/actions/general.action.ts trusted the user id they were given

Found 2026-10-11 while fixing the sign-in loop. Every export of a
`"use server"` file is a public endpoint, and these read and wrote with the
service role for whatever user id the caller sent: anyone could read another
user's interviews and feedback, or run a paid analysis on their interview and
overwrite it. `/api/feedback/batch` took `userId` from the request body too.

**Fixed:** each export checks the signed-in session (`callerOwns`) and only
acts for the caller; `getInterviewById` returns only the caller's own
interview; `createFeedback` also checks the interview is theirs; the batch
route takes the user from the session; the unused `getLatestInterviews`
(other users' interviews) is gone. Verified by replaying the dashboard's
server action call as another account and with no session (both refused),
and the interview pages as owner (load) and as another account (404).

---

## 31. OPEN - apply migrations 0055 and 0056, and update the privacy policy and Terms of Service

**Severity: medium. Blocks pooled company odds from showing, nothing else.**

The extension's job signals (ghost-job risk, reply odds) shipped in the
1.6.0 extension. Posting-based signals work without the migration; pooled
company reply rates and "you applied here before" need
`supabase/migrations/0055_job_signals.sql`. Until it is applied those two
degrade to nothing and track-job saves without the posting columns.

Pooled reply rates use other users' application outcomes in aggregate. The
privacy policy on preciprocal.com (separate site) should say so before the
first company crosses the threshold. Suggested wording:

> **Aggregated job insights.** When you track applications, we combine their
> outcomes (for example, whether and how quickly a company replied) with those
> of other Preciprocal users to show reply rates for employers. These figures
> are counts across many people. We only show a company's figures once at least
> ten different users have applied there, we never show what happened to any
> one person's application, and we never share your individual applications
> with employers or anyone else.

Also apply `supabase/migrations/0056_application_job_description.sql`.
Without it, "Practise this interview" still works from the role, company and
stage, but not from the saved posting, and descriptions typed into the
tracker form are dropped (logged, never a failed save).

The Terms of Service on preciprocal.com should cover the new features too.
Suggested wording (check it against the current Terms first):

> **Job insights.** Reply rates, ghost-job warnings, funnel diagnoses and
> similar insights are estimates based on job postings and on the combined,
> anonymous results of Preciprocal users. They are for information only. They
> are not a guarantee of how any employer will respond, and you decide where
> and whether to apply.
>
> **Autofill and applications.** Preciprocal fills application forms from the
> profile you provide. You are responsible for reviewing every application and
> submitting it yourself; we never submit an application for you. We do not
> answer demographic, work-authorization, citizenship, criminal-record or
> certification questions unless you have saved an answer, and you are
> responsible for making sure every answer you submit is true.
>
> **AI-generated content.** Cover letters, resume suggestions and other text we
> generate are drafts. We design them to use only the information you give us,
> but you are responsible for checking them for accuracy before you use them.
>
> **Forwarded emails.** If you forward emails to your Preciprocal address, you
> authorize us to read them in order to update your job tracker. Only forward
> emails about your own job applications. We keep the subject line and what we
> found in it, not the email itself. You can change your address at any time,
> which stops us accepting mail sent to the old one.
>
> **Interview practice.** Mock interviews are for preparation before an
> interview. Do not use Preciprocal to get help during a live interview or
> assessment where the employer has not allowed it.

**Unblocked by** the owner applying 0055 and 0056 and publishing both the
privacy and the Terms wording.

---

## 32. OPEN - turn on "Update from email" (inbound recruiter emails)

**Severity: medium. The feature is built and hidden until these are done.**

Users forward recruiter emails to a private address and the tracker updates
itself (lib/inbound/process.ts). The tracker panel renders nothing until:

1. Migration `supabase/migrations/0057_inbound_application_email.sql` is
   applied (it needs 0055 first).
2. DNS: the MX record Resend shows for receiving, on a subdomain such as
   `in.preciprocal.com`, so mail for the main domain is untouched.
3. Resend: verify that subdomain for receiving, then add a webhook for the
   `email.received` event pointing at
   `https://app.preciprocal.com/api/webhooks/inbound-email`.
4. Env: `INBOUND_EMAIL_DOMAIN=in.preciprocal.com` and
   `RESEND_INBOUND_WEBHOOK_SECRET=<that webhook's whsec_ secret>`.

Then forward a real rejection to your own address from the tracker panel and
check it appears with an Undo button.

**Related, found while building this:** `app/api/support/inbound-email/route.ts`
reads `from`, `subject` and `text` straight off the webhook body. Resend's
current `email.received` event carries only metadata (`data.email_id`, `to`,
`from`, `subject`); the body has to be fetched with
`resend.emails.receiving.get(id)`. Worth checking that support replies still
arrive with their text. Not changed here because it writes into live support
threads and deserves its own test.

**Unblocked by** the owner doing steps 1 to 4.

---

## 33. MOSTLY DONE - E-Verify badge in the job tracker

**Severity: low. The list is live; two steps left to make the sync daily.**

Each tracked application gets an E-Verify badge (enrolled, enrolled until a
date, ended, or not found), because STEM OPT needs an E-Verify employer. The
data is the public E-Verify Employer Search
(https://www.e-verify.gov/e-verify-employer-search), copied every day.

Stored in Supabase Storage, not a table: the full list is ~1.28 million
employers (the dashboard defaults to the current enrolment year, about
91,000; the sync widens its "Date Enrolled" filter to every year). As rows
that is ~530 MB, peaking near 930 MB during a swap, over the free plan's
500 MB. In bucket `everify` it is ~1,300 gzipped JSON shards keyed by the
first two characters of the normalised name, plus `current.json` naming the
live version (`lib/jobs/everify-store.ts`).

- `scripts/everify/sync.mjs`: one normal page load, the "Employer List"
  worksheet read through the Tableau Embedding API, 10,000 rows a page with
  pauses. Uploads a full new version, then switches `current.json`, then
  deletes versions older than the previous one. Refuses a read under 500,000
  employers or under 98% of the reported count. `DRY_RUN=1` writes nothing.
- `.github/workflows/everify-sync.yml`: daily at 09:30 UTC, after USCIS's
  ~2 a.m. ET refresh. A failure leaves yesterday's list live, is logged in
  `everify_sync_runs`, and makes GitHub email the repo owner.
- `lib/jobs/everify.ts`, `app/api/job-tracker/everify/route.ts`: reads only
  the shards it needs, cached per server instance; only the user's own
  tracked companies. `npm run verify:everify` pins the matching rules.
- Badge in `app/(root)/job-tracker/page.tsx`, linking to the official
  search, with "employer-reported" and the check date in its tooltip.

Only `everify_sync_runs` from 0058 is still used. The `everify_employers`
tables and the swap and lookup functions (0058, 0060) can be dropped in a
later migration.

H-1B history sits next to it: `scripts/everify/h1b-sync.mjs` copies the
USCIS H-1B Employer Data Hub (the "Employer Information" sheet of its
"H1B Public" dashboard, same Tableau server) for the latest three fiscal
years into bucket `h1b`, same shard layout, monthly via
`.github/workflows/h1b-sync.yml` (USCIS updates it quarterly). Per employer:
new-employment approvals, all approvals and all denials per year, in
workers. `lib/jobs/h1b.ts` reads it; the tracker shows an "H-1B" badge
beside E-Verify. Counts are past petitions, never a promise to sponsor, and
the tooltip says so. The landing site's free employer check
(/opt/e-verify-employer-search) reads both buckets with the same keys.

Left to do:

1. Add repository secrets `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`
   (Settings > Secrets and variables > Actions).
2. Merge to the default branch (scheduled workflows only run from it).
3. Submit extension 1.7.0 (extension.zip) to the Chrome Web Store. It shows
   the same status as a chip while applying: in the LinkedIn banner and in
   the sidebar on application portals (/api/extension/everify). On portals
   it only appears when the company name is read off the page, never when
   it is guessed from the web address.

The source is sometimes down (on 2026-11-10 the embedded dashboard returned
HTTP 404 for most of the day); a run then fails safely and the next one
catches up. The badge stays hidden until the first successful sync, so "not
found" is never shown without a list. Matching is on the normalised legal name or
the doing-business-as name; a company enrolled under a different legal name
shows "not found", and the badge links to the official search for that case.

## 34. OPEN - apply migration 0059 (annotated transcript cache, journal link)

**Severity: low. Everything works without it; this makes it cheaper and tidier.**

`supabase/migrations/0059_transcript_review_journal_link.sql` adds two
nullable columns:

1. `interview_feedback.transcript_review` (jsonb): where the annotated
   transcript on the interview results page is cached. Until it exists the
   review is cached in Redis for 30 days instead
   (lib/interview/transcript-review.ts), so after that a revisit pays for one
   more Claude call, and without Redis every visit does.
2. `interview_debriefs.source_interview_id` (uuid) plus a unique index: which
   mock interview a "Save to Interview Journal" entry came from. Until it
   exists, entries are found again by the results link written into their
   notes (lib/interview/journal-sync.ts), which works but is not protected
   against a double click from two tabs at once.

Check after applying: open a mock interview's results, let the annotated
transcript load, and confirm `transcript_review` is filled on its
`interview_feedback` row; then press "Save to Interview Journal" and confirm
the new `interview_debriefs` row has `source_interview_id` set.

**Unblocked by** the owner applying the migration in the Supabase SQL editor.

---

## 35. OPEN - apply migration 0062 (contacts and networking tracker)

**Severity: low. The Contacts page ships before its tables.**

`supabase/migrations/0062_contacts.sql` adds `contacts` and
`contact_interactions` (owner-only RLS, same model as `job_applications`;
the app reads and writes through `app/api/contacts` with the service role).
Until it is applied, `GET /api/contacts` answers `setupRequired: true` with an
empty list, the Contacts page shows "Contacts are not set up yet" with Add
disabled, writes answer 503 `CONTACTS_NOT_SET_UP`, and "Save to contacts" in
the job tracker's Find Contacts shows that message as a toast.

Check after applying: add a contact on /contacts, log an email with "In 1
week", and confirm the row's `status` moved to `contacted`, `last_contacted_at`
is set and `next_follow_up_at` is a week out at local noon. Then press "Save to
contacts" on a Find Contacts result twice and confirm one row with
`source = 'find_contacts'` and `application_id` set.

Deliberately not done:

1. **Due contacts in the weekly digest.** `lib/email/weekly-digest.ts` is built
   around application follow-ups (`DigestData.followUps`, its subject line and
   "nudged" bookkeeping in the cron). Adding contacts means a second list in
   that email and its own nudge tracking, which is a design change to the
   digest rather than a hook. `GET /api/contacts/due` already gives the counts.
2. **A due-count badge on the Contacts nav item.** It would add a request on
   every page load for every user; the count is shown in the Contacts page
   header instead. If wanted, `navBadge` in `components/LayoutClient.tsx` is
   the place, fed from `/api/contacts/due`.
3. **Saving from Cold Outreach.** The `outreach` source value exists, but the
   Cold Outreach result has no recipient email or LinkedIn to save, so no
   button was added there.

**Unblocked by** the owner applying the migration in the Supabase SQL editor.
## 36. OPEN - turn on Google Calendar (interview times from the job tracker)

**Severity: low. Ships hidden; nothing changes for users until this is done.**

Interview-stage cards in the job tracker get "Add to calendar". It saves the
time on the card, shows the next 14 days in an "Upcoming interviews" strip with
a Prepare link, and offers an .ics download. With Google Calendar connected
(Settings > Integrations) it also writes a real event with reminders and
follows changes made in Google. Calendar only: there is no Gmail scope, and
email stays on the forwarding address (item 32).

What the owner needs to do:

1. **Google Cloud OAuth client** (a new one, separate from the Supabase Google
   sign-in client so the consent screens and tokens stay independent):
   - APIs & Services > Library: enable **Google Calendar API**.
   - OAuth consent screen: app name, support email, the privacy policy and
     terms links, authorised domain `preciprocal.com`.
   - Scopes, exactly these three:
     - `openid`
     - `.../auth/userinfo.email` (shows as `email`)
     - `https://www.googleapis.com/auth/calendar.events.owned` (sensitive)
   - Credentials > Create OAuth client ID > Web application. Authorised
     redirect URIs:
     - `http://localhost:3000/api/integrations/google-calendar/callback`
     - `https://app.preciprocal.com/api/integrations/google-calendar/callback`
       (whatever `NEXT_PUBLIC_APP_URL` is in production, plus this path; it
       must match character for character).
2. **Env vars** (Vercel and `.env.local`):
   - `GOOGLE_CALENDAR_CLIENT_ID`
   - `GOOGLE_CALENDAR_CLIENT_SECRET`
   - `TOKEN_ENCRYPTION_KEY`: 32 random bytes, base64. Generate with
     `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
     Keep it stable: changing it makes every stored Google token unreadable and
     each user has to reconnect (the app detects this and asks them to).
   - `NEXT_PUBLIC_APP_URL` already exists; the redirect URI is derived from it.
3. **Apply `supabase/migrations/0063_google_calendar.sql`** in the SQL editor
   (two service-role-only tables: `google_calendar_connections`,
   `interview_schedules`).
4. **Google verification.** `calendar.events.owned` is a *sensitive* scope (not
   restricted, so no security assessment). While the consent screen is in
   "Testing", only listed test users can connect, and Google expires their
   refresh tokens after 7 days (the app shows "Reconnect needed" when that
   happens). To open it to everyone, publish the app and submit it for
   verification: a scope justification ("creates interview events the user
   schedules and reads back only those events") and a short screen recording
   of the connect flow and the event being created.
5. **Privacy policy**: add a line saying Google Calendar access is optional,
   used only to create, update, delete and read back the interview events the
   user adds, and that tokens are encrypted and revoked on disconnect. Google's
   reviewers check for this.

What hides until then: without the env vars or the migration, the Integrations
tab and every "Connect Google Calendar" button are hidden. "Add to calendar"
still works as an .ics download; saving the time on the card needs 0063.

Check after setup: connect from Settings > Integrations, add a time to an
interview-stage card, confirm the event in Google Calendar (title "Interview:
<Role> at <Company>", description links back), drag it to another time in
Google, reload the tracker after two minutes and confirm the card moved. Then
disconnect and confirm the app is gone from https://myaccount.google.com/permissions.

`npm run verify:google-calendar` covers the OAuth URL, state signing, token
encryption, refresh and revocation handling (mocked Google), timezones, the
event payload and the .ics output.

**Unblocked by** the owner creating the OAuth client, setting the env vars and
applying 0063.
## 37. OPEN - apply migration 0065 and re-provision the Vapi assistants (interview code editor, on-camera feedback)

**Severity: low. Everything works without either; these make it durable and consistent.**

1. `supabase/migrations/0065_interview_code_and_camera.sql` adds nullable
   `interviews.code_submission`, `interview_feedback.code_review` and
   `interview_feedback.camera_metrics` (jsonb). Until it is applied, the
   report is still saved (the upsert in lib/actions/general.action.ts retries
   without the new columns), but "Your code" and "On camera" on the results
   page only show while the 7-day Redis copy of the feedback lives, and the
   recovery path cannot regrade the code.
2. The technical interviewer's prompt in constants/index.ts now includes the
   shared-code instructions (lib/interview/code-submission.ts
   CODE_INTERVIEW_INSTRUCTIONS). The panel also sends them as a system message
   at the start of every technical round, so this works today, but the saved
   assistants should match the repo: run
   `npx tsx --env-file=.env.local scripts/provision-vapi-assistants.ts --dry-run`
   then without `--dry-run`. Until then `scripts/export-vapi-assistants.ts
   --check` will report prompt drift on the technical assistants.

Check after applying: finish a technical mock interview with code shared in
the editor, then confirm `code_submission` is set on the `interviews` row and
`code_review` on the `interview_feedback` row, and that "Your code" shows on
the results page. Then take one with "On-camera feedback" switched on in the
waiting room and confirm `camera_metrics` holds only numbers.

Privacy policy: on-camera feedback processes the camera feed in the browser
only and stores aggregate numbers. Worth one line in the privacy policy so
the claim in the product is also in the policy (see item 31).

**Unblocked by** the owner applying the migration and running the provision
script.
## 38. OPEN - apply migration 0064 and load the BLS salary tables (Market Pay)

**Severity: low. The Market Pay page and its links work without it; they show
"Market pay data is not available yet" instead of numbers.**

The Market Pay page (/salary, linked from the sidebar, the offer negotiation
templates and Offer cards in the job tracker) reads BLS OEWS wage percentiles
from four tables created by `supabase/migrations/0064_salary_benchmarks.sql`.
Until the migration is applied and loaded, `salary_lookup()` does not exist
or returns nothing, and lib/salary/lookup.ts reports `unavailable`.

1. Apply `supabase/migrations/0064_salary_benchmarks.sql` in the Supabase SQL
   editor.
2. Load the data once, from the repo root, with the service role key:
   `cd scripts/salary && npm install && SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node --max-old-space-size=4096 ingest.mjs`.
   It downloads the national, state and metro OEWS files from bls.gov
   (May 2025 is the latest at the time of writing: ~176k occupation x area
   rows, 448 areas, 825 occupations) and swaps them in. `OUT_DIR=/tmp/x`
   does a dry run to JSON without touching the database.
3. Check: open /salary?title=Software%20Engineer&location=Boston%2C%20MA and
   confirm a percentile band with "Source: US Bureau of Labor Statistics,
   OEWS May 2025".
4. Add repository secrets SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY if not
   already set (the E-Verify sync uses the same two). The yearly workflow
   `.github/workflows/salary-ingest.yml` then reloads each release (runs
   15 May and 15 June; BLS publishes around late April).

After a new release, also rerun with `EMIT_LIB=1` once and commit the
regenerated `lib/salary/oews-data.ts` (occupation titles and metro names used
by the matchers), in case BLS renamed an occupation or changed metro
delineations; `npm run verify:salary` catches a metro the location aliases
can no longer find.

**Unblocked by** the owner applying the migration and running the ingest.

## 39. OPEN - resume benchmark: bring back a percentile from real outcomes

The benchmark (app/api/resume/benchmark) no longer shows a percentile, peer
medians, "hired" scores or sources, because none of them had data behind them.
lib/ai/outcome-tracking.ts already records real outcomes and can compute a
score distribution once there are 100 or more. When that is reached, show the
percentile from that data alone (not blended with an AI guess, as
calibratePercentile() does today), labelled with the number of outcomes.

**Unblocked by** 100+ real outcomes recorded.

## 40. OPEN - turn on Outlook calendar (Microsoft 365, Outlook.com, school accounts)

**Severity: low. Ships hidden; nothing changes for users until this is done.**

Outlook works like Google Calendar (item 36): Settings > Integrations shows an
Outlook Calendar row beside Google, and the job tracker's "Add to calendar"
writes an Outlook event with a reminder 30 minutes before, and follows changes
made in Outlook. A user has one calendar connected at a time: connecting one
replaces the other. Without either, "Add to calendar" is an .ics download.

What the owner needs to do:

1. **Azure app registration** (portal.azure.com > Microsoft Entra ID > App
   registrations > New registration):
   - Name: Preciprocal.
   - Supported account types: **Accounts in any organizational directory and
     personal Microsoft accounts** (this is the `common` tenant the code uses).
   - Redirect URI, platform **Web**:
     - `https://app.preciprocal.com/api/integrations/microsoft-calendar/callback`
     - add `http://localhost:3000/api/integrations/microsoft-calendar/callback`
       under Authentication for local development.
     (`NEXT_PUBLIC_APP_URL` plus this path; it must match exactly.)
2. **Client secret**: Certificates & secrets > New client secret. Copy the
   **Value** (not the Secret ID). Secrets expire (Azure offers up to 24
   months); write the expiry date here, because Outlook stops working for
   everyone on that day until a new secret is set.
   - Expiry: (fill in)
3. **API permissions** > Add a permission > Microsoft Graph > Delegated:
   `openid`, `email`, `offline_access`, `User.Read`, `Calendars.ReadWrite`.
   None of these need admin consent in a personal account; some school
   tenants require an admin to approve any outside app, and those students
   see "Need admin approval" (the app shows "Outlook was not connected").
4. **Publisher verification** (Branding & properties > Publisher domain, then
   verify with a Microsoft Partner Network ID). Without it, the consent screen
   shows the app as "unverified" and many school tenants block user consent
   to unverified multi-tenant apps. Works for personal accounts without it.
5. **Env vars** (Vercel Production and `.env.local`):
   - `MICROSOFT_CALENDAR_CLIENT_ID` (Application (client) ID on the Overview page)
   - `MICROSOFT_CALENDAR_CLIENT_SECRET` (the secret Value from step 2)
   - `TOKEN_ENCRYPTION_KEY` is shared with Google (item 36); set it once.
6. **Apply `supabase/migrations/0070_microsoft_calendar.sql`** in the SQL
   editor (new `microsoft_calendar_connections` table, and a
   `microsoft_event_id` column on `interview_schedules`). Additive; Google
   rows are untouched.
7. **Privacy policy**: DONE 2026-11-18 (Calendar Connections in the policy). Was: add that Outlook calendar access is optional, used only
   to create, update, delete and read back the interview events the user adds,
   that tokens are encrypted, and that disconnecting deletes them (Microsoft
   has no per-app revoke call; users can remove the app from their Microsoft
   account's apps and services page).

What hides until then: without the two env vars, TOKEN_ENCRYPTION_KEY, or
migration 0070, the Outlook row and every "Connect Outlook" button are hidden.
Google keeps working either way.

Check after setup: connect from Settings > Integrations with a personal
Outlook.com account and with a school account, add a time to an
interview-stage card, confirm the event in Outlook (title "Interview: <Role> at
<Company>", reminder 30 minutes before, description links back), move it in
Outlook, reload the tracker after two minutes and confirm the card moved. Then
connect Google and confirm Outlook shows as not connected.

`npx tsx --tsconfig tsconfig.json scripts/verify-microsoft-calendar.ts` runs
the offline checks (authorize URL, token requests, event payload, read-back).

## 41. OPEN - after the Chrome Web Store approves the new extension

The store serves 1.13.0 (approved 2026-11-19); 1.15.0 went live 2026-11-20 without the Easy Apply fix; 1.16.0 carries it and went live 2026-11-20 (downloaded and matched to main). Checked
on 2026-11-19 that the server still works with 1.13.0: every route it calls
exists, and every change since is additive (telemetry, optional
x-extension-* headers, track-job's optional 'saved' status, job-fit accepting
a company with no description). Nothing in the app waits on this, and the app
must keep working with 1.13.0 until most installs have updated. Once 1.15.0 is
live:

1. DONE 2026-11-20: the "what's new" email (lib/email/product-update.ts,
   campaign product_update_2026_11) went to all 16 accounts, 16 sent, 0
   failed, after product updates became opt-out. It includes the Save to
   Wishlist note, so item 2 is covered. Next campaign: new id in that file,
   then /api/cron/product-update (dry run, then ?mode=send). Update the
   privacy policy on the landing site: it may still call product updates
   opt-in.
   Old note: Send the "what's new" email to users. The draft (LinkedIn fit, E-Verify and
   H-1B on cards, Applied/Saved tags, Job setup, Approve all, Find Contacts,
   Easy Apply fixed for LinkedIn's new layout, "Did you apply?" before a job
   is added to the tracker, skill match split into on-your-resume and missing,
   unlimited tracking and journal, group packs, sending credits) went out once
   as a test to the owner on 2026-11-18. Leave calendar sync out until #40 and
   the Google keys are live.
2. Saves made with 1.12.0 or 1.13.0 are stored as Applied (the Save fix is in
   1.15.0; the server cannot tell those saves from applications, since
   neither sends a status); tell users who saved jobs to move them back to
   Wishlist. Easy Apply also does nothing on LinkedIn's current layout in
   1.13.0, fixed in 1.15.0.
3. Upload the store images in Downloads\Preciprocal Chrome Store images: they
   show 1.15.0's banner (no bolt on Auto Apply, two-row skill match).
4. Bump the version only for major changes, and zip with
   `C:/Windows/System32/tar.exe -a -cf`, never PowerShell Compress-Archive.

## 42. OPEN - gaps the privacy policy review found (2026-11-18)

The policy and terms now only promise what the code does. These would let them
promise more:

1. No way to delete a mock interview (transcript and feedback) in the app; the
   policy says to email support. Add a delete action.
2. Account deletion (DELETE /api/profile) removes the profile, files, usage and
   subscription, but not the Supabase Auth user or other tables (interviews,
   resumes, job tracker, contacts...). Complete it.
3. Landing site: `web_analytics_prune` exists but is not scheduled, so old
   analytics are never deleted. Schedule it, then the policy can state a period.
4. Terms: price increases promise 30 days' notice in one place and 14 days in
   another. Pick one.

## 43. OPEN - friend invites: work outside this repo (2026-12-23)

Friend invites (lib/referrals/friend.ts, migration 0078) shipped in the app.
What is left:

1. DONE 2026-12-23: `supabase/migrations/0078_friend_referrals.sql` applied
   and the flow tested end to end against the live database.
2. Landing site privacy policy (`Landing-Page/app/privacy/page.tsx`): say that
   an invite link records who invited whom, and that the device id of both
   sides is compared to stop self-invites.
3. Landing site pricing (`lib/pricing.ts`, `lib/faqs.ts`) does not mention the
   invite bonus. Optional; if added, describe it as the code does: up to 3
   friends, credited after the friend's first feature use.
4. The ERP lists credit_packs rows. Rows with pack_key `referral_bonus` and
   `referral_welcome` are $0 and have no payment intent; check it labels them
   sensibly and never offers a money refund on them.
5. `referral_abuse` is a new flagged_accounts reason. A flagged sharer has
   every later invite held until the flag is resolved or dismissed.

## 44. OPEN - turn on reply capture for Francesca's emails (2026-12-23)

Replies to her emails can be saved for the ERP's Sent emails tab and then
forwarded to her inbox (lib/email/replies.ts, migration 0079). Off until:

1. Apply `supabase/migrations/0079_email_replies.sql`.
2. Resend receiving on a subdomain, if not done for job-email forwarding
   already: verify `in.preciprocal.com` for receiving in Resend, add the MX
   record it shows, and add the webhook
   `https://app.preciprocal.com/api/webhooks/inbound-email` (event
   email.received) with its secret in `RESEND_INBOUND_WEBHOOK_SECRET`.
3. Set `EMAIL_REPLY_CAPTURE_ADDRESS=replies@in.preciprocal.com` in Vercel and
   redeploy. From then on her emails carry that Reply-To; the signature still
   shows francesca@preciprocal.com.
4. Send yourself one email, reply to it, and check that the reply reaches the
   Outlook inbox and that answering it there goes to the user, not to
   replies@preciprocal.com. The forward is Resend's passthrough forward.
5. Only her first reply in a thread is captured: once she answers from
   Outlook, the user's next reply goes to her directly.
6. Privacy: the policy should say replies to our emails are stored, and
   Settings > Export data should include email_replies.
