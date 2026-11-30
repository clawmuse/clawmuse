# Product

<!-- impeccable:product-schema 1 -->

> Note: Created via Impeccable `init` after the user delegated choices to repository evidence ("不要让我选择，你做你认为最好的"). Facts below are grounded in repository documentation (`docs/product.md`, `branding/brand.json`, `docs/clawmuse-*.md`, `docs/voice-assistant.md`, `docs/design.md`) and marked where inferred; upstream `docs/product.md` is left untouched.

## Platform

adaptive

## Users

- **Primary users (inferred from repo docs):** Developers and independent product builders who run local AI coding agents on their own machines (Mac, Linux, Windows) and want to keep projects moving when away from their desk—reviewing work, approving permissions, directing agents, and accepting outcomes from mobile, desktop, web, or CLI (`docs/product.md`, `docs/clawmuse-commercialization.md`).
- **Secondary users (inferred from repo docs):** Self-hosters and technical power users running headless daemons on home servers or cloud workspaces, or extending the platform with custom plugins, providers, and SDK integrations (`docs/product.md`, `docs/plugins.md`).

## Product Purpose

ClawMuse (built on the open-source Paseo core) is a cross-device environment for running, monitoring, and directing AI coding agents across iOS, Android, Electron desktop, web, and CLI (`docs/product.md`, `branding/brand.json`). Success means a user can delegate work to coding agents on their own host, step away from the keyboard, receive clear actionable results or decisions on their phone, and keep work advancing without losing control of their code or environment (`docs/clawmuse-commercialization.md`).

## Positioning

- **Local-first execution, pocket-ready control (inferred from repo docs):** Code, credentials, and agent execution stay on the user's own machine by default; clients connect directly or through an end-to-end encrypted relay (`Noise NK`) without requiring a VPN or forcing code onto third-party servers (`docs/product.md`, `docs/relay-endpoint-security.md`).
- **Multi-agent & extensible core:** One coherent workflow across Claude Code, Codex, GitHub Copilot, OpenCode, Pi, Antigravity, and Muse Code, extended through local plugins (`packages/plugin`, `plugins/`) and WebSocket/MCP APIs (`AGENTS.md`, `docs/plugins.md`).
- **Continuous mobile handoff:** Combines unattended round-budgeted **Goals** (`docs/clawmuse-goals.md`), real-time **Voice Assistant** (`docs/voice-assistant.md`), iOS **Live Activity / Dynamic Island** status & quota widgets (`docs/clawmuse-status.md`), and optional **ClawMuse Cloud** spaces (`docs/clawmuse-cloud.md`).

## Operating Context

- **Core loop:** Give an agent or Goal a task on a connected host -> monitor progress across devices -> handle permission prompts, decisions, or review diffs -> approve, rework, merge, or archive (`docs/product.md`, `docs/clawmuse-goals.md`).
- **Devices & surfaces:** iOS (`com.clawmuse`, including Live Activity & quota widget extensions), Android, Electron desktop (`packages/desktop`), web (`app.clawmuse.com` / local bundled daemon UI), and CLI (`clawmuse` / `cm` / `paseo`) (`branding/brand.json`, `docs/clawmuse-status.md`).
- **Multi-host setups:** Users connect one or more personal machines (via Hub account directory sync or direct pairing) and optionally platform-hosted cloud spaces (`docs/clawmuse-accounts.md`, `docs/clawmuse-cloud.md`).
- **Physical reality:** Local hosts sleep when machines sleep; remote control or Pro features do not override offline hardware (`docs/clawmuse-commercialization.md`).

## Capabilities and Constraints

- **Confirmed capabilities:** Multi-provider coding agent sessions, file explorer, diffs, embedded terminals, schedules, plugin system (server + cross-platform React Native client surfaces), local and hosted Goals, real-time voice assistant, iOS Live Activity/APNs status, and E2EE relay (`AGENTS.md`, `docs/`).
- **Privacy & billing boundaries:**
  - No forced account for core self-hosted Paseo flows; ClawMuse Hub accounts bind devices via device keys and never store plaintext passwords on daemons (`docs/clawmuse-accounts.md`).
  - Official voice and cloud trial allowances are currently non-billing (`trial` mode, no checkout, no automatic charges, no retroactive billing on trial overages) (`docs/clawmuse-commercialization.md`, `docs/clawmuse-cloud.md`).
  - Official upstream model/voice API keys remain strictly on core servers and are never shipped to clients or user daemons (`docs/clawmuse-commercialization.md`).
- **Platform & protocol constraints:**
  - App UI is cross-platform React Native + Expo (`packages/app`, `packages/plugin`); platform gating uses `@/constants/platform` (`isWeb`, `isNative`, `getIsElectron()`, `useIsCompactFormFactor()`).
  - WebSocket protocol stays backward-compatible across client/daemon version drift (`docs/protocol-compatibility.md`).
  - Status/Goals native features vary by platform (iOS Live Activity is iOS-only; Android/browser coverage gaps are tracked in `docs/clawmuse-commercialization.md`).
- **Undecided product facts:** Final public Pro pricing, free allowance amounts/cadence, and commercial launch timing remain explicitly undecided (`docs/clawmuse-commercialization.md`).

## Brand Commitments

- **Product & brand identity:** **ClawMuse** (`clawmuse.com`, `app.clawmuse.com`, `ClawMuse Hub`, CLI `clawmuse` / `cm`, iOS bundle `com.clawmuse`) (`branding/brand.json`). Keep brand isolation clean — never leak legacy names (`Orca`, `EndToAI`) into ClawMuse UI copy (`docs/clawmuse-status.md`).
- **Voice & language (inferred from repo docs):** Direct, plain, calm, and jargon-free; supports Simplified Chinese (`zh-Hans`) and English (`en`), with Chinese-first ergonomics for voice assistant and Chinese-facing plugin/product flows (`docs/voice-assistant.md`, `docs/clawmuse-status.md`).
- **Assets on hand:** Vector brand symbol & wordmark definitions in `packages/website/clawmuse/identity.json` and brand config in `branding/brand.json`.
- **Upstream preservation:** Keep Paseo core documentation (`docs/product.md`) and Apache-2.0 open-source snapshot boundaries intact (`docs/open-source-release.md`).

## Evidence on Hand

- **Real product & architecture docs:** `docs/product.md`, `docs/architecture.md`, `docs/design.md`, `docs/clawmuse-accounts.md`, `docs/clawmuse-status.md`, `docs/clawmuse-goals.md`, `docs/clawmuse-cloud.md`, `docs/voice-assistant.md`, `docs/clawmuse-commercialization.md`.
- **Interactive web demo & brand data:** `packages/website/clawmuse/` (`identity.json`, `releases.json`, `beta-releases.json`, `changelog.json`, `product-demo.tsx`).
- **Absences future work must NOT fabricate:** No validated customer interviews, no published testimonials, no verified paid conversion/retention metrics, no finalized commercial pricing tiers, and no unverified benchmark numbers (`docs/clawmuse-commercialization.md`).

## Product Principles

1. **Agents and user decisions are the focus (inferred from repo docs):** Every surface should serve acting on work or understanding agent state—never decorative chrome (`docs/product.md`, `docs/design.md`).
2. **Low floor, high ceiling (inferred from repo docs):** Default flows must be immediately understandable without VPNs, server knowledge, or plugin expertise, while preserving full power for self-hosters and plugin authors (`docs/product.md`).
3. **Human ownership over execution and acceptance (inferred from repo docs):** Code stays on the user's machine by default, and neither a finished process nor an agent summary auto-accepts work on the owner's behalf (`docs/clawmuse-goals.md`, `docs/voice-assistant.md`).
4. **Lean core, composable plugins (inferred from repo docs):** Keep core surfaces calm and minimal; incubate specialized workflows as optional, removable plugins (`docs/product.md`, `docs/plugins.md`).
5. **Honest boundaries over hype (inferred from repo docs):** State platform limits, offline host behavior, and trial/billing boundaries plainly; never fabricate proof or claim unverified capabilities (`docs/clawmuse-commercialization.md`).

## Accessibility & Inclusion

- **Touch & readability baselines (from `docs/design.md`):** Touch controls meet 44pt minimum hit regions on mobile; users can scale **Interface size**, **Content size**, and **Code size** independently; built-in and plugin palettes are checked against contrast floors (`packages/app/src/styles/theme-contrast.test.ts`).
- **Localization:** Ship Simplified Chinese (`zh-Hans`) and English (`en`) copy without mixed-language leakage (`docs/clawmuse-status.md`, `docs/website-i18n.md`).
- **Open gap:** No formal WCAG certification target has been recorded yet.
