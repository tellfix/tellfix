// Minimal stylesheet for the 48x48px floating launcher button, shared by the
// thin `widget.js` loader and the lazy ES `<TellfixWidget />` wrapper so the
// launcher renders identically before the full Tailwind stylesheet arrives.
//
// Token values match `styles/tokens.css` and `styles/primitives.css` (Radix
// Colors) on both `:host` and `.dark`, so `[data-tellfix-host]::part(root)`
// overrides work identically before and after the full UI loads. Focus is an
// outline, like the focus-ring utility, so it shows in forced-colors mode too.

export const launcherCss = `:host,.dark{--bg-brand:#000000;--bg-brand-hover:rgba(0,0,0,0.9);--text-on-brand:#ffffff;--bg-elevated:#f9f9f9;--text-emphasis:#202020;--text-default:#646464;--text-muted:#6a6a6a;--text-error:#55000de8;--ring-focus:#00000072;--shadow-button:inset 0 1px 0 rgba(255,255,255,0.12),0 1px 2px rgba(0,0,0,0.6);--shadow-3xl:0 16px 48px -12px rgba(0,0,0,0.6);--font-sans:ui-sans-serif,system-ui,-apple-system,sans-serif}
.dark{--bg-brand:#ffffff;--bg-brand-hover:#eeeeee;--text-on-brand:#000000;--bg-elevated:#191919;--text-emphasis:#eeeeee;--text-default:#b4b4b4;--text-muted:#909090;--text-error:#ff9592;--ring-focus:#ffffff64}
.bb-root{direction:ltr;-webkit-tap-highlight-color:transparent}
[data-tellfix-launcher]{position:fixed;z-index:2147483647;display:flex;width:3rem;height:3rem;align-items:center;justify-content:center;border-radius:9999px;border:0;padding:0;margin:0;box-sizing:border-box;background-color:var(--bg-brand);color:var(--text-on-brand);box-shadow:var(--shadow-button);outline:none;cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;font-family:var(--font-sans);font-size:14px;font-weight:700;line-height:1;white-space:nowrap}
[data-tellfix-launcher][data-shape="pill"]{width:auto;letter-spacing:-0.011em;height:2.75rem;padding:0 1rem;gap:0.5rem;border-radius:9999px}
[data-tellfix-launcher][data-shape="tab"]{width:auto;letter-spacing:-0.011em;height:2.5rem;padding:0 0.875rem;gap:0.5rem}
[data-tellfix-launcher][data-shape="tab"][data-position$="-right"]{right:env(safe-area-inset-right,0px);border-radius:0.75rem 0 0 0.75rem}
[data-tellfix-launcher][data-shape="tab"][data-position$="-left"]{left:env(safe-area-inset-left,0px);border-radius:0 0.75rem 0.75rem 0}
@media (hover: hover) and (pointer: fine){[data-tellfix-launcher]:hover{background-color:var(--bg-brand-hover)}}
[data-tellfix-launcher]:active{background-color:var(--bg-brand-hover)}
[data-tellfix-launcher]:focus-visible{outline:3px solid var(--ring-focus);outline-offset:0}
[data-tellfix-launcher][data-draggable="true"]{touch-action:none}
[data-tellfix-launcher][data-dragging="true"]{cursor:grabbing}
[data-tellfix-launcher][data-position^="top-"]{top:calc(1.25rem + env(safe-area-inset-top,0px))}
[data-tellfix-launcher][data-position^="bottom-"]{bottom:calc(1.25rem + env(safe-area-inset-bottom,0px))}
[data-tellfix-launcher][data-position$="-left"]{left:calc(1.25rem + env(safe-area-inset-left,0px))}
[data-tellfix-launcher][data-position$="-right"]{right:calc(1.25rem + env(safe-area-inset-right,0px))}
[data-tellfix-launcher][data-shape="tab"][data-position$="-right"]{right:env(safe-area-inset-right,0px)}
[data-tellfix-launcher][data-shape="tab"][data-position$="-left"]{left:env(safe-area-inset-left,0px)}
[data-tellfix-launcher] svg{width:1.25rem;height:1.25rem;display:block;flex-shrink:0}
[data-tellfix-launcher][data-shape="pill"] svg,[data-tellfix-launcher][data-shape="tab"] svg{width:1rem;height:1rem}
[data-tellfix-status]{position:fixed;z-index:2147483647;width:18rem;max-width:calc(100% - 2.5rem - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px));box-sizing:border-box;border-radius:1rem;padding:1rem;background-color:var(--bg-elevated);color:var(--text-default);box-shadow:var(--shadow-3xl);font-family:var(--font-sans);font-size:14px;font-weight:400;line-height:1.5;letter-spacing:-0.011em;-webkit-font-smoothing:antialiased}
[data-tellfix-status][data-position^="top-"]{top:calc(1.25rem + env(safe-area-inset-top,0px))}
[data-tellfix-status][data-position^="bottom-"]{bottom:calc(1.25rem + env(safe-area-inset-bottom,0px))}
[data-tellfix-status][data-position$="-left"]{left:calc(1.25rem + env(safe-area-inset-left,0px))}
[data-tellfix-status][data-position$="-right"]{right:calc(1.25rem + env(safe-area-inset-right,0px))}
[data-tellfix-status][data-above-launcher="true"][data-position^="bottom-"]{margin-bottom:4rem}
[data-tellfix-status][data-above-launcher="true"][data-position^="top-"]{margin-top:4rem}
[data-tellfix-status] p{margin:0;font-size:14px;font-weight:400;overflow-wrap:anywhere}
[data-tellfix-status] [data-tellfix-status-error]{display:flex;align-items:flex-start;gap:0.5rem;color:var(--text-error)}
[data-tellfix-status] [data-tellfix-status-error] svg{width:1rem;height:1rem;margin-top:0.125rem;flex-shrink:0;display:block}
[data-tellfix-status] [data-tellfix-status-actions]{margin-top:0.75rem;display:flex;align-items:center;gap:1rem}
[data-tellfix-status] button{display:inline-flex;min-height:24px;min-width:24px;align-items:center;justify-content:center;padding:0;margin:0;border:0;border-radius:0.375rem;background:transparent;font-family:inherit;font-size:14px;font-weight:400;line-height:1.4;cursor:pointer;outline:none;touch-action:manipulation;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
[data-tellfix-status] button[data-tellfix-action="retry"]{font-weight:700;color:var(--text-emphasis)}
@media (hover: hover) and (pointer: fine){[data-tellfix-status] button[data-tellfix-action="retry"]:hover{color:var(--text-default)}}
[data-tellfix-status] button[data-tellfix-action="retry"]:active{color:var(--text-default)}
[data-tellfix-status] button[data-tellfix-action="dismiss"]{font-weight:400;color:var(--text-muted)}
@media (hover: hover) and (pointer: fine){[data-tellfix-status] button[data-tellfix-action="dismiss"]:hover{color:var(--text-emphasis)}}
[data-tellfix-status] button[data-tellfix-action="dismiss"]:active{color:var(--text-emphasis)}
[data-tellfix-status] button:focus-visible{outline:3px solid var(--ring-focus);outline-offset:0}
@media (forced-colors:active){[data-tellfix-launcher]:focus-visible,[data-tellfix-status] button:focus-visible{outline-color:Highlight}}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}`;
