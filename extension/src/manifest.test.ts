import { describe, expect, it } from "vitest";
import { EXTENSION_COMMANDS, FIREFOX_DATA_COLLECTION, GECKO_ID, manifest } from "./manifest.ts";

describe("manifest", () => {
  const options = { version: "0.1.0", apiUrl: "https://app.tellfix.app" };

  it("asks for the same few permissions in every browser, and one host: Tellfix", () => {
    for (const browser of ["chrome", "firefox", "safari"] as const) {
      const m = manifest({ browser, ...options });
      expect(m.manifest_version).toBe(3);
      expect(m.permissions).toEqual(["activeTab", "scripting", "storage"]);
      expect(m.host_permissions).toEqual(["https://app.tellfix.app/*"]);
      expect(m.optional_host_permissions).toEqual(["https://*/*", "http://*/*"]);
      expect(JSON.stringify(m)).not.toContain("<all_urls>");
    }
  });

  it("declares global keyboard commands for chooser, screenshot, and recording in both browsers", () => {
    for (const browser of ["chrome", "firefox"] as const) {
      const m = manifest({ browser, ...options }) as {
        commands: Record<string, { suggested_key: { default: string; mac: string }; description: string }>;
      };
      expect(Object.keys(m.commands)).toEqual([
        EXTENSION_COMMANDS.openChooser,
        EXTENSION_COMMANDS.startScreenshot,
        EXTENSION_COMMANDS.startRecording,
      ]);
      for (const cmd of Object.values(m.commands)) {
        expect(cmd.suggested_key.default).toBeTruthy();
        expect(cmd.suggested_key.mac).toBeTruthy();
        expect(cmd.description).toBeTruthy();
      }
    }
  });

  it("follows the API it is built for, so a self-hosted build reaches only its own", () => {
    const m = manifest({ browser: "chrome", version: "1.0.0", apiUrl: "https://tellfix.example.com/api" });
    expect(m.host_permissions).toEqual(["https://tellfix.example.com/*"]);
  });

  it("runs the background as Chrome's service worker, and as Firefox's event page", () => {
    expect(manifest({ browser: "chrome", ...options }).background).toEqual({ service_worker: "background.js" });
    expect(manifest({ browser: "firefox", ...options }).background).toEqual({ scripts: ["background.js"] });
  });

  it("uses a Safari service worker without Chrome or Firefox settings", () => {
    const m = manifest({ browser: "safari", ...options, apiUrl: "https://feedback.test/api" });
    expect(m.background).toEqual({ service_worker: "background.js" });
    expect(m.host_permissions).toEqual(["https://feedback.test/*"]);
    expect(m).not.toHaveProperty("browser_specific_settings");
    expect(m).not.toHaveProperty("minimum_chrome_version");
  });

  it("gives Firefox its add-on id and says what data a report sends", () => {
    const m = manifest({ browser: "firefox", ...options }) as {
      browser_specific_settings: { gecko: { id: string; data_collection_permissions: { required: string[] } } };
    };
    expect(m.browser_specific_settings.gecko.id).toBe(GECKO_ID);
    expect(m.browser_specific_settings.gecko.data_collection_permissions.required).toEqual([
      ...FIREFOX_DATA_COLLECTION,
    ]);
    expect(m.browser_specific_settings.gecko.data_collection_permissions.required).toContain("websiteContent");
    expect(manifest({ browser: "chrome", ...options })).not.toHaveProperty("browser_specific_settings");
  });

  it("adds the browser test's hosts only when asked", () => {
    const m = manifest({ browser: "chrome", ...options, extraHosts: ["<all_urls>"] });
    expect(m.host_permissions).toEqual(["https://app.tellfix.app/*", "<all_urls>"]);
  });
});
