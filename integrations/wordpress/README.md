# Tellfix WordPress plugin

The plugin for the WordPress.org directory, slug `tellfix`. It prints the
widget's script tag (`https://app.tellfix.app/widget.js`) from a settings
page, and ships none of the widget's code. Its own files are GPL-2.0-or-later
(`LICENSE` in this folder); that covers this folder only.

| File | What it is |
| --- | --- |
| `tellfix.php` | The main file: plugin header, loads the classes |
| `includes/class-tellfix-settings.php` | The `tellfix_settings` option: defaults, sanitising |
| `includes/class-tellfix-output.php` | The tag and the identify line in `wp_footer` / `admin_footer`, and the visibility rules |
| `includes/class-tellfix-admin.php` | Settings > Tellfix, on the Settings API, with no scripts or styles of its own |
| `uninstall.php` | Deletes the option when the plugin is deleted |
| `readme.txt` | The directory listing, with the "External services" section the guidelines ask for |

Keep the PHP plain and readable: WordPress.org reviews the source, and
minified or obfuscated code is refused.

## Tests

PHP tests use PHPUnit with [Brain Monkey](https://github.com/Brain-WP/BrainMonkey)
standing in for WordPress (`tests/TestCase.php`):

```sh
composer install
composer lint   # php -l on every PHP file
composer test   # PHPUnit
```

CI runs them on PHP 7.4 and 8.4 (the `wordpress` job in
`.github/workflows/ci.yml`). Two TypeScript tests hold the plugin to the rest
of the repo: `widget/src/wordpress-plugin.test.ts` (the attributes it prints
are the ones `readConfig()` reads) and the site's test of the zip it builds
(the zip ships the plugin and none of its development files).

## The zip and releases

- The site's build writes the plugin as `tellfix.app/downloads/tellfix-wordpress.zip`,
  which the install guide links to until the plugin is on WordPress.org.
- `.distignore` lists what stays out of both the zip and SVN.
- To release to WordPress.org, bump `Version:` in `tellfix.php`,
  `TELLFIX_VERSION`, `Stable tag:` in `readme.txt`, add a changelog entry,
  merge, then tag main: `git tag wordpress-v1.0.1 && git push origin wordpress-v1.0.1`.
  `.github/workflows/wordpress.yml` commits trunk and `tags/<version>` to SVN.
- That job attests each file it ships, so a file from WordPress.org can be
  checked: `gh attestation verify tellfix.php --repo tellfix/tellfix`. The zip
  itself has no attestation, since WordPress.org builds it.
- Directory art (`icon-256x256.png`, `banner-772x250.png`,
  `banner-1544x500.png`, `screenshot-1.png`...) goes in `.wordpress-org/`,
  which the release job syncs to SVN's `assets/`.
