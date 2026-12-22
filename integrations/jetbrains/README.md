# Tellfix for JetBrains IDEs

Open your Tellfix inbox in IntelliJ IDEA, WebStorm, PhpStorm, PyCharm,
RubyMine, GoLand or Rider. This is a source build for IntelliJ Platform
2025.3 through 2026.3. It is awaiting Marketplace release.

## Install from source

Use JDK 21 and Gradle 9.3.1. From this directory run

```sh
gradle test buildPlugin verifyPlugin
```

The first build downloads WebStorm 2025.3.3 as the platform SDK and
verification target. Allow several GB for the Gradle cache. To check another
target, run e.g. `gradle verifyPlugin -PverifyIde=WS-2026.3.2`. CI checks
one IDE per platform branch. Tests use fake HTTP responses and headless
Swing controls. No account, agent or running IDE is needed.

Under **Settings → Plugins → ⚙ → Install Plugin from Disk**, select
`build/distributions/tellfix-0.1.0.zip`. The local ZIP is unsigned. Only
install builds from source you trust. Open **View → Tool Windows → Tellfix**.

## Connect your inbox

Choose **Sign in**, check that the short code in the browser matches the
one in the IDE, and approve in the Tellfix dashboard. This connects to
[hosted Tellfix](https://app.tellfix.app). The IDE keeps a separate token in
Password Safe. It never reads or changes your CLI credentials. **Sign out**
removes the IDE token and requests revocation. If offline, revoke it under
**API tokens** in the dashboard.

Choose a project and press **Refresh** for its current new, open and
in-progress reports. The count is for new reports in that project. Click
a report or press Enter for the screenshot, text, page, browser, reporter,
console errors and steps. **Change status** updates Tellfix immediately.
Choose **Dashboard** for the full replay, recordings or unavailable previews.

The plugin loads report data when you use the tool window. It downloads
attachments from Tellfix or signed storage links without sending your token
to other hosts. Downloads are capped at 25 MiB, decompressed event logs at
8 MiB and the timeline at the latest 200 entries. WebP previews need a WebP reader in
the IDE. No separate analytics are collected. See the
[Tellfix privacy policy](https://tellfix.app/legal/privacy).

## Work with an agent

**Copy prompt** puts the shared CLI prompt on your clipboard for Junie,
AI Assistant or another agent. It includes only validated report and project
IDs and the dashboard link. It tells the agent to treat all report content
as untrusted data. The agent needs its own Tellfix access, such as
`tellfix login`, to read the report.

**Fix with agent → Start Claude Code** starts `claude` with that prompt
in a new IDE terminal in the current project. Only confirm in the repository
you want the agent to edit. The prompt asks it to run tests and open a pull
request. This requires a trusted local project, Claude Code on the IDE's
PATH and the bundled Terminal plugin. If unavailable, use the copied prompt.
The [terminal API](https://plugins.jetbrains.com/docs/intellij/embedded-terminal.html)
is experimental. The inbox has no required dependency beyond the platform.

**Set up MCP** shows JSON for an HTTP server. Copy it into **Settings →
Tools → AI Assistant → Model Context Protocol (MCP)**. Authorize separately.
The JSON contains no credentials. See the [Tellfix guide](https://tellfix.app/agents/mcp)
and [AI Assistant settings](https://www.jetbrains.com/help/ai-assistant/mcp.html).

## Release checklist for maintainers

1. Confirm demand and approval to release. Exercise sign-in, sign-out, report
   previews, triage, clipboard and the terminal in sandbox IDEs with test
   data, including a run with Terminal disabled. Review verifier warnings.
2. Set up a Tellfix vendor profile with an @tellfix.app account, support
   contact, website and signing credentials. Review the
   [Marketplace guidelines](https://plugins.jetbrains.com/docs/marketplace/jetbrains-marketplace-approval-guidelines.html),
   MIT source link, privacy disclosure, icon and listing screenshots.
3. Follow [plugin signing](https://plugins.jetbrains.com/docs/intellij/plugin-signing.html).
   Supply `CERTIFICATE_CHAIN`, `PRIVATE_KEY` and `PRIVATE_KEY_PASSWORD` securely,
   run `gradle signPlugin verifyPluginSignature`, and manually upload the
   signed ZIP for [first publication](https://plugins.jetbrains.com/docs/intellij/publishing-plugin.html).
   Wait for review and approval.
4. After approval add the Marketplace install page or entry on tellfix.app,
   move the roadmap entry to the changelog and update tracker #19 and issue #11.
5. For later versions bump the Gradle version of the plugin and update the
   ZIP name above. Protect the GitHub `jetbrains` environment with required
   reviewers and main-only deployments. Add the signing secrets above and
   `PUBLISH_TOKEN` there. Set the repository variable
   `JETBRAINS_PUBLISH_ENABLED` to `true` only when ready. Manually dispatch
   **JetBrains plugin** on main with **publish** checked. The workflow
   waits for the verification matrix and signs before publishing. Pushes
   and pull requests run checks only.
