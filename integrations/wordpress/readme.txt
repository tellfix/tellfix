=== Tellfix ===
Contributors: tellfix
Tags: bug report, feedback, screenshot, user feedback, feature requests
Requires at least: 6.0
Tested up to: 6.9
Requires PHP: 7.4
Stable tag: 1.0.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Let visitors report bugs from any page. You get a screenshot or recording, the browser, and the console errors, in your Tellfix project.

== Description ==

Tellfix adds a small feedback widget to your site. A visitor who finds something broken clicks it, marks the problem on a screenshot or records what they did, and adds a few words. The report arrives in your Tellfix project with the page address, the browser and window size, and the console errors and network requests from that page, so you can see what went wrong without asking.

Visitors can also suggest features, if you leave that on.

This plugin connects your site to the Tellfix service at tellfix.app. You need a Tellfix account and a project; the plugin asks for that project's key. The widget itself is loaded from app.tellfix.app, so it stays up to date without plugin updates.

= What you can set =

* The project key, from your project's Settings in the Tellfix dashboard.
* Which corner the button sits in, and a dark, light or automatic theme.
* Our floating button, or your own: give a CSS selector, or add a `data-tellfix` attribute to any link or button.
* Whether visitors can suggest features.
* Who sees the widget: everyone, signed-in users only, or chosen roles, for example clients reviewing a staging site.
* Where it loads: the site, the admin area, or both.
* Pages it never loads on, by post ID or path.
* Whether reports carry the signed-in user's name and email. This is off unless you turn it on.

Nothing is printed on your pages until a valid project key is saved. The plugin adds no link or credit to your site.

= External services =

This plugin relies on Tellfix, a third-party service run by Tellfix at https://tellfix.app. It is needed for the plugin to do anything: the widget and the reports both live there.

What is loaded, and when: once a project key is saved, every page the widget is set to appear on loads the widget's script from https://app.tellfix.app/widget.js. Loading it sends the request your visitor's browser makes for any script: their IP address, browser user agent, and the page address as the referrer.

What is sent, and when: only when a visitor sends a report, the widget sends it to https://app.tellfix.app/ingest. A report holds what the visitor typed, the screenshot or screen recording they made (with their voice, if they choose to record it; typed values such as passwords are masked in recordings), the page address and title, the browser's user agent, language, time zone and window size, the page's recent console errors and warnings, and the address, method and status of the network requests the page made (never what they sent or received). If you turn on "Send the signed-in user's name and email", reports from signed-in users also carry their user ID, name and email address.

Tellfix's terms of service: https://tellfix.app/legal/terms
Tellfix's privacy policy: https://tellfix.app/legal/privacy

== Installation ==

1. Install the plugin from Plugins > Add New, or upload the `tellfix` folder to `wp-content/plugins/`, and activate it.
2. In the Tellfix dashboard (https://app.tellfix.app), open your project's Settings and copy the project key. It starts with `pk_`.
3. In WordPress, go to Settings > Tellfix, paste the key and save.
4. The settings page shows this site's origin. If your project lists any domains under Settings > Domains in the dashboard, add that origin there, or reports from this site are refused.

== Frequently Asked Questions ==

= Do I need a Tellfix account? =

Yes. The plugin loads the Tellfix widget and sends reports to your Tellfix project, so it needs a project key from https://app.tellfix.app.

= Does it work with page caching? =

Yes for the widget itself. Take care with "Send the signed-in user's name and email": that adds a line to each page saying who is signed in. A page cache that served one signed-in user's page to another would hand over that line too, and their reports would carry the wrong name. Most caching plugins skip signed-in users by default; check that yours does before you turn it on.

= Can I use my own "Report a bug" button? =

Yes. Choose "My own button" and give its CSS selector, or add `data-tellfix` to any link or button: `data-tellfix="screenshot"` starts a screenshot, `data-tellfix="record"` a recording and `data-tellfix="feature"` a feature request.

= Reports from my site are refused. Why? =

Your project probably lists allowed domains, and this site's origin is not one of them. Settings > Tellfix shows the origin to add under Settings > Domains in the Tellfix dashboard.

== Changelog ==

= 1.0.0 =
* First release: project key, position, theme, own button, feature requests, signed-in user details, and who sees the widget and where.
