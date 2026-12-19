// The Tellfix app's page inside the Shopify admin (GET /shopify/app). One
// HTML document with its script inline: no build step and no framework, so it
// ships with the Worker as it is. App Bridge, loaded first as Shopify requires,
// gives the page its session tokens (`shopify.idToken()`), which every call
// to /shopify/api sends as `Authorization: Bearer`.
//
// What the page does, in order: connect a Tellfix Account through the device
// login (the same one `tellfix login` uses), choose or make a project, and
// then show the status: the project, whether the store's domains may send
// reports, whether the app embed is on (with the link that turns it on), and
// when the last report arrived.
//
// Every value from the server reaches the page through `textContent` or an
// attribute set in script, never through HTML parsing.

export const APP_BRIDGE_SRC = "https://cdn.shopify.com/shopifycloud/app-bridge.js";

function jsonForScript(value: unknown): string {
  // In a <script>, `</script>` or `<!--` inside a string would end it early.
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
}

function escapeAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const STYLE = `
  :root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "San Francisco", "Segoe UI", Roboto, "Helvetica Neue", sans-serif; }
  body { margin: 0; background: #f1f1f1; color: #303030; font-size: 14px; line-height: 20px; }
  main { max-width: 720px; margin: 0 auto; padding: 24px 16px 48px; }
  h1 { font-size: 20px; line-height: 28px; margin: 0 0 16px; }
  h2 { font-size: 14px; line-height: 20px; margin: 0 0 8px; }
  p { margin: 0 0 12px; }
  .card { background: #fff; border-radius: 12px; box-shadow: 0 1px 0 rgba(26,26,26,.07), 0 0 0 1px rgba(26,26,26,.07); padding: 16px; margin-bottom: 16px; }
  .muted { color: #616161; }
  .error { color: #8e1f0b; }
  .row { display: flex; justify-content: space-between; gap: 16px; padding: 8px 0; border-top: 1px solid #ebebeb; }
  .row:first-of-type { border-top: 0; }
  .row dt { color: #616161; }
  .row dd { margin: 0; text-align: right; overflow-wrap: anywhere; }
  .code { font-size: 28px; line-height: 36px; font-weight: 650; letter-spacing: .2em; margin: 12px 0; font-variant-numeric: tabular-nums; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  button, .button { font: inherit; font-weight: 550; border-radius: 8px; padding: 6px 12px; cursor: pointer; border: 0; text-decoration: none; display: inline-block; }
  .primary { background: #303030; color: #fff; }
  .secondary { background: #fff; color: #303030; box-shadow: inset 0 0 0 1px #c9c9c9; }
  button:disabled { opacity: .5; cursor: default; }
  label { display: block; margin: 12px 0 4px; font-weight: 550; }
  label.check { display: flex; gap: 8px; align-items: flex-start; font-weight: 400; }
  select, input[type=text] { font: inherit; width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 8px; border: 1px solid #8a8a8a; background: #fff; }
  .badge { display: inline-block; border-radius: 8px; padding: 0 8px; font-weight: 550; }
  .on { background: #cdfee1; color: #0c5132; }
  .off { background: #fff1e3; color: #5e4200; }
`;

const SCRIPT = `
(function () {
  "use strict";
  var config = JSON.parse(document.getElementById("tellfix-config").textContent);
  var root = document.getElementById("app");
  var pollTimer = null;

  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value === null || value === undefined || value === false) return;
      if (key === "onclick" || key === "onchange" || key === "onsubmit") el[key] = value;
      else el.setAttribute(key, value === true ? "" : String(value));
    });
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      el.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    });
    return el;
  }

  function render(nodes) {
    root.replaceChildren.apply(root, nodes);
  }

  function row(label, value) {
    return h("div", { class: "row" }, [h("dt", {}, [label]), h("dd", {}, [value])]);
  }

  function failure(err) {
    return h("div", { class: "card" }, [
      h("p", { class: "error" }, [String((err && err.message) || err)]),
      h("div", { class: "actions" }, [h("button", { class: "secondary", onclick: load }, ["Try again"])]),
    ]);
  }

  async function call(path, body) {
    var token = await shopify.idToken();
    var res = await fetch(config.base + "/shopify/api" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    var data = await res.json().catch(function () { return {}; });
    if (res.status === 401 && data.code === "reauthorize" && data.url) {
      window.open(data.url, "_top");
      throw new Error("Taking you to Shopify to renew the app's access…");
    }
    if (!res.ok) {
      var err = new Error(data.error || "Something went wrong (" + res.status + ")");
      err.code = data.code;
      throw err;
    }
    return data;
  }

  async function embedState() {
    try {
      var extensions = await shopify.app.extensions();
      var found = false;
      for (var i = 0; i < extensions.length; i++) {
        var activations = extensions[i].activations || [];
        for (var j = 0; j < activations.length; j++) {
          if (activations[j].handle === config.embedHandle) {
            found = true;
            if (activations[j].status === "active") return "on";
          }
        }
        if (extensions[i].type === "theme_app_extension") found = true;
      }
      return found ? "off" : "unknown";
    } catch (e) {
      return "unknown";
    }
  }

  async function load() {
    if (pollTimer) clearTimeout(pollTimer);
    render([h("p", { class: "muted" }, ["Loading…"])]);
    try {
      var status = await call("/status");
      var embed = await embedState();
      show(status, embed);
    } catch (err) {
      render([failure(err)]);
    }
  }

  function show(status, embed) {
    if (!status.account) return render([intro(status), connectCard()]);
    if (!status.project) return render([accountCard(status), pickCard(status)]);
    render([accountCard(status), statusCard(status, embed)]);
  }

  function intro(status) {
    return h("div", { class: "card" }, [
      h("h2", {}, ["Bug reports from your storefront"]),
      h("p", {}, [
        "Tellfix adds a feedback button to your store. Shoppers and staff point at what's wrong, and the report arrives in Tellfix with a screenshot, the page, the browser and its console errors.",
      ]),
      status.projectChosen
        ? h("p", { class: "muted" }, ["Reports already go to a project chosen earlier. Connect your Tellfix account to see or change it."])
        : null,
    ]);
  }

  function connectCard() {
    var button = h("button", { class: "primary" }, ["Connect Tellfix"]);
    var card = h("div", { class: "card" }, [
      h("h2", {}, ["Connect your Tellfix account"]),
      h("p", {}, ["You'll get a code to approve in Tellfix. New to Tellfix? Signing in with your email there creates your account."]),
      h("div", { class: "actions" }, [button]),
    ]);
    button.onclick = async function () {
      button.disabled = true;
      try {
        var login = await call("/connect", {});
        card.replaceChildren(
          h("h2", {}, ["Approve this code in Tellfix"]),
          h("p", { class: "code", "aria-label": "Code" }, [login.user_code]),
          h("p", {}, ["Open Tellfix, sign in or sign up, and check it shows the same code before you approve."]),
          h("div", { class: "actions" }, [
            h("a", { class: "button primary", href: login.verification_uri_complete, target: "_blank", rel: "noopener" }, ["Open Tellfix"]),
            h("button", { class: "secondary", onclick: load }, ["Cancel"]),
          ]),
          h("p", { class: "muted", id: "connect-state" }, ["Waiting for you to approve…"]),
        );
        poll(login.device_code, login.interval);
      } catch (err) {
        card.appendChild(h("p", { class: "error" }, [err.message]));
        button.disabled = false;
      }
    };
    return card;
  }

  function poll(deviceCode, interval) {
    var wait = Math.max(1, interval || 5) * 1000;
    pollTimer = setTimeout(async function () {
      try {
        var result = await call("/connect/poll", { device_code: deviceCode });
        if (result.status === "connected") return load();
        if (result.status === "slow_down") wait += 5000;
        if (result.status === "authorization_pending" || result.status === "slow_down") return poll(deviceCode, wait / 1000);
        var state = document.getElementById("connect-state");
        if (state) {
          state.className = "error";
          state.textContent = result.status === "access_denied"
            ? "The code was denied. Start again to get a new one."
            : "The code expired. Start again to get a new one.";
        }
      } catch (err) {
        var el = document.getElementById("connect-state");
        if (el) { el.className = "error"; el.textContent = err.message; }
      }
    }, wait);
  }

  function accountCard(status) {
    var disconnect = h("button", { class: "secondary" }, ["Disconnect"]);
    disconnect.onclick = async function () {
      disconnect.disabled = true;
      try { await call("/disconnect", {}); } catch (e) { /* load shows the state */ }
      load();
    };
    return h("div", { class: "card" }, [
      h("dl", {}, [row("Tellfix account", status.account.email)]),
      h("p", { class: "muted" }, ["Disconnecting stops this app managing your Tellfix projects. Reports keep arriving."]),
      h("div", { class: "actions" }, [disconnect]),
    ]);
  }

  function pickCard(status) {
    var card = h("div", { class: "card" }, [h("h2", {}, ["Choose where reports go"]), h("p", { class: "muted" }, ["Loading your projects…"])]);
    call("/projects").then(function (data) {
      var projects = data.projects || [];
      var select = h("select", { id: "project" }, [h("option", { value: "" }, ["A new project"])].concat(
        projects.map(function (p) {
          return h("option", { value: p.id }, [p.name + (p.team ? " (" + p.team + ")" : "")]);
        }),
      ));
      var name = h("input", { type: "text", id: "name", value: status.shopName || "", maxlength: "100" });
      var nameField = h("div", {}, [h("label", { for: "name" }, ["Project name"]), name]);
      select.onchange = function () { nameField.style.display = select.value ? "none" : ""; };
      var restrict = h("input", { type: "checkbox", id: "restrict" });
      var save = h("button", { class: "primary" }, ["Use this project"]);
      var error = h("p", { class: "error" }, []);
      save.onclick = async function () {
        save.disabled = true;
        error.textContent = "";
        try {
          await call("/project", select.value
            ? { projectId: select.value, restrictOrigins: restrict.checked }
            : { name: name.value.trim() || status.shopName || status.shop, restrictOrigins: restrict.checked });
          load();
        } catch (err) {
          error.textContent = err.code === "subscription_required"
            ? "Your Tellfix account needs a plan to make projects. Choose one in Tellfix, then try again."
            : err.message;
          save.disabled = false;
        }
      };
      card.replaceChildren(
        h("h2", {}, ["Choose where reports go"]),
        h("label", { for: "project" }, ["Project"]),
        select,
        nameField,
        h("label", { class: "check" }, [restrict, h("span", {}, [
          "Accept reports only from this store's domains. Tellfix adds them to the project's allowed domains; a project that already lists domains always gets them added.",
        ])]),
        h("div", { class: "actions" }, [save, status.project ? h("button", { class: "secondary", onclick: load }, ["Cancel"]) : null]),
        error,
      );
    }, function (err) { card.replaceChildren(failure(err)); });
    return card;
  }

  function statusCard(status, embed) {
    var project = status.project;
    var origins = project.originsOk
      ? (project.allowedOrigins.length ? "This store's domains are allowed" : "Any domain (no list set)")
      : "Missing: " + project.missingOrigins.join(", ");
    var embedBadge = embed === "on"
      ? h("span", { class: "badge on" }, ["On"])
      : h("span", { class: "badge off" }, [embed === "off" ? "Off" : "Check the theme editor"]);
    var change = h("button", { class: "secondary" }, ["Change project"]);
    change.onclick = function () { render([accountCard(status), pickCard(status)]); };
    var fixOrigins = project.originsOk ? null : h("button", { class: "secondary" }, ["Allow this store's domains"]);
    if (fixOrigins) fixOrigins.onclick = async function () {
      fixOrigins.disabled = true;
      try { await call("/project", { projectId: project.id, restrictOrigins: true }); } catch (e) { /* shown on reload */ }
      load();
    };
    return h("div", { class: "card" }, [
      h("h2", {}, ["Status"]),
      h("dl", {}, [
        row("Project", h("a", { href: project.reportsUrl, target: "_blank", rel: "noopener" }, [project.name])),
        row("Allowed domains", origins),
        row("App embed", embedBadge),
        row("Last report", status.lastReportAt ? new Date(status.lastReportAt).toLocaleString() : "None yet"),
      ]),
      embed === "on" ? null : h("p", {}, [
        "Shopify adds app embeds switched off. Turn on Tellfix in the theme editor and save; its settings there choose the button's corner, colours and who sees it.",
      ]),
      h("div", { class: "actions" }, [
        h("a", { class: "button " + (embed === "on" ? "secondary" : "primary"), href: status.embedUrl, target: "_top" }, [
          embed === "on" ? "Open the theme editor" : "Turn on the app embed",
        ]),
        fixOrigins,
        change,
      ]),
    ]);
  }

  load();
})();
`;

export interface AdminPageInput {
  apiKey: string;
  shop: string;
  /** Where this API is, for the page's calls (`options.publicUrl`). */
  base: string;
  embedHandle: string;
}

export function adminPage({ apiKey, shop, base, embedHandle }: AdminPageInput): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="shopify-api-key" content="${escapeAttr(apiKey)}">
    <script src="${APP_BRIDGE_SRC}"></script>
    <title>Tellfix</title>
    <style>${STYLE}</style>
  </head>
  <body>
    <main>
      <h1>Tellfix</h1>
      <div id="app" aria-live="polite"></div>
    </main>
    <script type="application/json" id="tellfix-config">${jsonForScript({ shop, base, embedHandle })}</script>
    <script>${SCRIPT}</script>
  </body>
</html>`;
}

/** The page that takes a shop opening the app before it is installed (or
 *  after its access lapsed) out of the admin's frame to OAuth. */
export function exitFramePage({ apiKey, url }: { apiKey: string; url: string }): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="shopify-api-key" content="${escapeAttr(apiKey)}">
    <script src="${APP_BRIDGE_SRC}"></script>
    <title>Tellfix</title>
  </head>
  <body>
    <p><a id="go" href="${escapeAttr(url)}" target="_top">Continue to Shopify to install Tellfix</a></p>
    <script>window.open(${jsonForScript(url)}, "_top");</script>
  </body>
</html>`;
}
