# Product

<!-- impeccable:product-schema 1 -->

> Note: Created via Impeccable `init` after the user delegated choices to repository evidence ("不要让我选择，你做你认为最好的"). Covers the standalone marketing and documentation website in `packages/website` (`clawmuse.com`); facts are grounded in `branding/brand.json`, `packages/website/clawmuse/`, and `docs/website-i18n.md`.

## Platform

web

## Users

- **Primary users (inferred from repo docs):** Cold organic search visitors and developers evaluating ClawMuse (and its supported coding agents, plugins, desktop/mobile apps, and Linux daemon setup) before downloading or installing (`packages/website/clawmuse/content.ts`, `docs/website-i18n.md`).
- **Secondary users (inferred from repo docs):** Existing users visiting release notes (`/changelog`), installation guides (`/download`, `/docs/linux`), security architecture (`/security`), or support/legal pages (`/support`, `/privacy`, `/terms`, `/account-deletion`).

## Product Purpose

The ClawMuse website (`https://clawmuse.com`) introduces the product, demonstrates the multi-device coding-agent workflow interactively, provides verified downloads and installation docs across macOS/Windows/Linux/iOS/Android, and hosts localized guides, plugin catalogs, and agent pages (`packages/website/clawmuse/content.ts`, `branding/brand.json`).

## Positioning

- **Show the real workflow, not vague AI claims (inferred from repo docs):** Pairs an interactive browser product demo (`product-demo.tsx`) with concrete setup guides for local daemons, E2EE relay security, supported coding agents (`/agents`), and plugins (`/plugins`).
- **Self-hosted privacy & multi-agent neutrality:** Clearly communicates that code stays on the user's machine and works across multiple coding agents rather than locking users into a single cloud IDE (`docs/product.md`, `packages/website/clawmuse/content.ts`).

## Operating Context

- **Routes & locales:** Prerendered static/SSR web pages (`/`, `/product`, `/download`, `/docs`, `/docs/linux`, `/security`, `/pricing`, `/plugins`, `/agents`, `/learn`, `/blog`, `/changelog`, `/about`, `/brand`, `/support`, `/privacy`, `/terms`, `/account-deletion`) with localized URL prefixes (`packages/website/clawmuse/content.ts`, `docs/website-i18n.md`).
- **Device mix:** Visited on both desktop browsers (developers ready to download/install) and mobile browsers (reading guides, checking iOS/Android links, or opening from social/search shares).

## Capabilities and Constraints

- **Technical stack (already established):** Vite + React 19 + TanStack Router/Start + Tailwind CSS + prerender pipeline (`packages/website/package.json`, `packages/website/clawmuse/build.mjs`).
- **Distribution constraints:** Desktop and iOS builds may be in private beta / specific release channels — never substitute upstream Paseo downloads or invent unavailable store links (`docs/clawmuse-accounts.md`, `packages/website/clawmuse/releases.json`).
- **Pricing & commercial constraints:** No live payment checkout or fabricated paid plans; pricing page copy must stay consistent with current non-billing / trial status (`docs/clawmuse-commercialization.md`).
- **SEO & localization constraints:** Maintain clean brand isolation (`ClawMuse` only, never upstream/legacy brand leaks), accurate localized metadata, and idiomatic Chinese/English copy (`docs/website-i18n.md`).

## Brand Commitments

- **Identity:** **ClawMuse** (`https://clawmuse.com`), using the canonical `C` / `M` symbol and wordmark in `packages/website/clawmuse/identity.json` and release metadata in `packages/website/clawmuse/releases.json` & `changelog.json`.
- **Voice:** Clear, grounded, technical yet readable; zero template fluff, zero fabricated social proof.

## Evidence on Hand

- **Live site assets & data:** `packages/website/clawmuse/identity.json`, `releases.json`, `beta-releases.json`, `changelog.json`, `downloads.ts`, `product-demo.tsx`, `agents-content.ts`, `plugins-content.ts`, `editorial-content.ts`.
- **Absences future work must NOT fabricate:** No customer logos, no user testimonials, no unverified benchmark charts, and no finalized paid subscription pricing (`docs/clawmuse-commercialization.md`).

## Product Principles

1. **Interactive truth over marketing slogans (inferred from repo docs):** Let visitors see real workflows, real commands, and real release artifacts immediately.
2. **Accurate, up-to-date downloads and docs (inferred from repo docs):** Release metadata, changelog entries, and platform instructions stay synced with actual shipped artifacts.
3. **Strict brand and locale separation (inferred from repo docs):** Every localized route reads natively in its language and cleanly represents ClawMuse without leaking legacy or upstream branding.

## Accessibility & Inclusion

- **Multilingual support:** Localized routes and translated editorial/agent/plugin copy across supported locales (`docs/website-i18n.md`, `packages/website/clawmuse/i18n/`).
- **Open gap:** No formal WCAG certification target has been recorded yet.
