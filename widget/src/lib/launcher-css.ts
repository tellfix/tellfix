// Minimal stylesheet for the 48x48px floating launcher button, shared by the
// thin `widget.js` loader and the lazy ES `<TellfixWidget />` wrapper so the
// launcher renders identically before the full Tailwind stylesheet arrives.
//
// Token values match `styles/tokens.css` and `styles/primitives.css` (Radix
// Colors) on both `:host` and `.dark`, so `[data-tellfix-host]::part(root)`
// overrides work identically before and after the full UI loads. Focus is an
// outline, like the focus-ring utility, so it shows in forced-colors mode too.

export const launcherCss = `:host,.dark{--bg-brand:#000000;--bg-brand-hover:rgba(0,0,0,0.9);--text-on-brand:#ffffff;--ring-focus:#00000072;--shadow-button:inset 0 1px 0 rgba(255,255,255,0.12),0 1px 2px rgba(0,0,0,0.6)}
.dark{--bg-brand:#ffffff;--bg-brand-hover:#eeeeee;--text-on-brand:#000000;--ring-focus:#ffffff64}
.bb-root{direction:ltr;-webkit-tap-highlight-color:transparent}
[data-tellfix-launcher]{position:fixed;z-index:2147483647;display:flex;width:3rem;height:3rem;align-items:center;justify-content:center;border-radius:9999px;border:0;padding:0;margin:0;box-sizing:border-box;background-color:var(--bg-brand);color:var(--text-on-brand);box-shadow:var(--shadow-button);outline:none;cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
[data-tellfix-launcher]:hover{background-color:var(--bg-brand-hover)}
[data-tellfix-launcher]:focus-visible{outline:3px solid var(--ring-focus);outline-offset:0}
@media (forced-colors:active){[data-tellfix-launcher]:focus-visible{outline-color:Highlight}}
[data-tellfix-launcher][data-draggable="true"]{touch-action:none}
[data-tellfix-launcher][data-dragging="true"]{cursor:grabbing}
[data-tellfix-launcher][data-position^="top-"]{top:calc(1.25rem + env(safe-area-inset-top,0px))}
[data-tellfix-launcher][data-position^="bottom-"]{bottom:calc(1.25rem + env(safe-area-inset-bottom,0px))}
[data-tellfix-launcher][data-position$="-left"]{left:calc(1.25rem + env(safe-area-inset-left,0px))}
[data-tellfix-launcher][data-position$="-right"]{right:calc(1.25rem + env(safe-area-inset-right,0px))}
[data-tellfix-launcher] svg{width:1.25rem;height:1.25rem;display:block}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}`;
