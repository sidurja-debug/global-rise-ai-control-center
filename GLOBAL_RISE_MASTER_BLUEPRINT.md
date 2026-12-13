# Global Rise AI — Master Product Blueprint

This document consolidates the requirements previously defined for Global Rise Media, Global Rise Play, and the Global Rise AI control center. It is the source of truth for expanding the existing app. It does not claim that integrations or features listed as planned are already implemented.

## Product goal
One secure control center for the user's media and digital-services work. The dashboard should coordinate work across the user's brands and channels rather than requiring separate manual workflows.

## Brands and properties
- **Global Rise Media** — international media and content brand.
- **Global Rise Play** — planned OTT/video destination under the Global Rise Media umbrella.
- **Global Rise AI** — internal production and business operations control center.
- Preserve the existing YouTube channel: Global Rise Media, @globalrisemedia, channel ID UCEy2tK7GXel0M6zHEGGW_2g. Never create or switch to a new channel without explicit instruction.

## Six-agent operating model
1. **AI Manager** — intake, planning, task routing, approvals, job status, and handoffs.
2. **Global Research** — topic discovery, source collection, fact checks, trend context, and source log.
3. **Script & Localization** — scripts, hooks, titles, descriptions, captions, tags, translations, and market-specific adaptations.
4. **Voice Studio** — narration generation, voice selection, language pronunciation checks, and audio cleanup.
5. **Video Studio** — licensed footage, image/video scenes, editing, subtitles, music rights checks, thumbnails, aspect ratios, and MP4 export.
6. **Publishing & Growth Desk** — platform-specific drafts, owner approval, scheduling/publishing where authorized, analytics, comments, and performance reports.

The six agents are one coordinated workflow in the app, not six independent services unless separately implemented.

## International audience and language plan
Target regions: USA, UK, Canada, Australia, Europe, Middle East, India, Africa, and Latin America.
Languages to support progressively: English, Hindi, Spanish (including Latin America), Arabic, French, Portuguese, and additional regional languages based on audience demand.
Default content workflow: create a fact-checked master package, then localize per market. Do not merely machine-translate titles; adapt wording, examples, units, and cultural references.

## Media workflow
1. Choose a topic or enter a brief.
2. Research sources and record citations/claims.
3. Prepare script, title, description, tags, chapters, and localized variants.
4. Generate narration and validate language/voice quality.
5. Select footage only when its license and attribution are recorded; otherwise use original/generated visuals or clearly mark the asset as needing review.
6. Render 16:9 long-form and 9:16 short-form outputs, captions, thumbnail, and preview.
7. Run quality checks: factual review, audio/video sync, subtitle timing, branding, copyright/licensing, and metadata.
8. Show the exact final asset and metadata to the owner.
9. Publish only after explicit approval for the exact channel/platform, asset, metadata, and visibility setting.
10. Record the published URL and collect analytics.

## Channel and distribution scope
Plan integrations/modules for YouTube, Facebook, Instagram, and other platforms only where official API access and permissions are available. Provide a per-platform content calendar, draft queue, approval queue, and analytics. Do not imply that one platform's connection authorizes another.

## Global Rise Play (OTT)
Planned module: content catalogue, categories, search, watch pages/player, user accounts, subscriptions/payments, admin content management, rights/territory windows, and analytics. This is a separate product surface and requires a rights-cleared content library, hosting/CDN, secure authentication, payment provider, and legal/privacy review. Do not launch paid streaming until these are implemented and tested.

## Websites and digital services business
Consolidate the user's earlier service ideas into a modular services marketplace, not a single unverified mega-portal:
- Shubh Rishta marriage biodata service (₹49 price idea; payment confirmation and refund terms must be verified).
- Resume/CV builder for Indian and international job seekers.
- Affiliate shopping and services directory with transparent disclosures and tracked partner links.
- Travel discovery/referrals: hotels, flights, tourism information; actual bookings only through authorized providers.
- Passport/government service guidance and links to official portals; never claim government affiliation.
- Insurance referrals only through authorized/licensed partners and compliant disclosures.
- Local shop tools: billing, inventory, payment links, and basic business listings.
- Digital Seva Studio services and partner integrations.
Each service needs its own scope, eligibility, pricing, partner/API access, terms, privacy handling, and support process. Do not collect sensitive documents or payments until security and compliance are in place.

## Business growth and monetization
- Initial operating budget target: ₹0; prefer free tiers and existing subscriptions, but disclose limits and avoid promising free production where a paid API is required.
- Long-term income goal previously stated: ₹1,00,000/month. This is a goal, not a guaranteed outcome.
- Revenue candidates: biodata fees, resume-builder plans, affiliate commissions, authorized service referrals, media sponsorships, and OTT subscriptions after launch readiness.
- Dashboard should track leads, conversion, revenue, partner status, expenses, and payout reconciliation.

## Control center modules to build
1. Home dashboard and task inbox.
2. Six-agent workflow monitor and run history.
3. Research and editorial calendar.
4. Script/localization workspace.
5. Voice and audio workspace.
6. Video editor/render queue and asset licensing ledger.
7. Thumbnail/brand asset library.
8. Publishing approval queue and platform connections.
9. Channel analytics and growth reports.
10. Global Rise Play OTT admin.
11. Websites/services marketplace admin.
12. Affiliate/partner CRM and email follow-up.
13. Revenue, expenses, and payout dashboard.
14. Settings, credentials status, access controls, audit log, and data export.

## Existing verified implementation at the time this blueprint was added
- Railway-hosted Global Rise AI app and Studio page exist.
- Existing backend includes a six-agent workflow job path and status retrieval.
- Existing Studio includes topic ideas, script editing/download, voice generation path, browser-based video rendering and MP4 conversion, and a YouTube upload UI.
- Existing YouTube channel is connected to ChatGPT's vidIQ integration and reports publish capability.
- Railway app does not currently have YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, or YOUTUBE_REFRESH_TOKEN configured; direct YouTube upload from the Railway app is therefore not enabled.
- Current Studio contains duplicate HTML id="youtubeUpload" on an anchor and a button; fix before relying on its upload control.
- Current front end has an older stock-footage search path; update to the license-aware stock search and show required attribution before publication.
- ElevenLabs TTS permission has not been verified; do not label it working until a live test passes.
- Runway connected workspace was previously found to have no available video generation models on its Free plan; do not promise Runway generation on that plan.
- Descript and Runway connections in ChatGPT are not automatically shared with the Railway app.
- Existing YouTube uploads remain on the user's original channel. No new public video may be posted without approval of the exact finished video and metadata.

## Build sequence
### Phase 1 — Stabilize existing media workflow
Fix duplicate IDs, licensed-footage flow and attribution, TTS permission/error handling, render compatibility, job persistence, and clear truthful integration status. Add end-to-end tests for research → script → narration → render → download. Keep publishing approval-gated.

### Phase 2 — Make the control center modular
Create a unified dashboard shell with navigation, shared job/task database, asset library, user auth, audit log, and integration settings. Bring existing Studio into the shell without breaking the live URL.

### Phase 3 — Add channel operations
Build editorial calendar, localization, draft queues, platform-specific metadata, authorized publishing adapters, and analytics. Each platform requires its own verified authorization.

### Phase 4 — Add business services
Implement service modules one by one, beginning with the smallest verifiable revenue path. Add partner tracking, payments, customer support, and compliance checks.

### Phase 5 — Global Rise Play
Build OTT catalogue and playback only after content rights, hosting, authentication, subscription/payment, and privacy controls are ready.

## Security and operating rules
- Never place secrets in frontend code, source control, chat messages, or logs.
- Keep API keys in server-side secret storage.
- Use least-privilege OAuth scopes and per-platform authorization.
- Require explicit owner approval before publishing, spending credits, charging customers, or changing public-facing content.
- Maintain attribution, rights, and source records.
- Clearly label planned, connected, tested, and production-ready states separately.
- Prefer reversible changes, backups, tests, and staged deployments.
