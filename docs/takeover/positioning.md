# Positioning and pilot playbook (takeover §20)

No customers, pilots, interviews, partnerships or demand data exist for Shortpaid. Nothing below is evidence of
demand.

**Who it is for (hypothesis).** Teams that receive Stellar payments for orders, such as payment providers, anchors and
merchants on SEP-24 or SEP-31 flows, and that reconcile by callback or webhook.

**Wedge.** Observe mode needs no key and no write access. It can run against an export (import adapter) or an anchor's
SEP-24 records and produce exception reports. Resolution is only for providers that expose an atomic claim.

**Pilot playbook (to run only with the owner's authorization; contacting providers needs it).**

1. Pick one provider with a SEP-24 or export workflow on testnet. Run Observe for two weeks.
2. Measure:
   - exceptions found per 1,000 payments
   - false positives (findings the provider disputes)
   - the provider's actual callback latency, to calibrate `DetectionPolicy` with at least 3 samples
3. Success criteria, set before the pilot: at least one true missed-payment finding, and zero findings that a correct
   provider record contradicts.
4. Only then discuss a resolution port (claim and acknowledgement) with that provider.
