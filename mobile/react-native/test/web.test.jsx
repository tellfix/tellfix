import { expect, it, mock } from "bun:test";
import { act, create } from "react-test-renderer";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function missing() {
  throw new Error("Cannot find native module 'Tellfix'");
}
mock.module("expo", () => ({ requireNativeModule: missing, requireNativeView: missing }));
// Platform.constants has no React Native version on the web.
mock.module("react-native", () => ({ Platform: { OS: "web", constants: {} }, View: "View" }));
const { Tellfix, TellfixProvider, TellfixMask } = await import("../src/index.tsx");

it("loads on the web, where it renders the app and does nothing else", async () => {
  const original = console.error;
  let root;
  await act(() => {
    root = create(
      <TellfixProvider projectKey="pk_demo" identity={{ id: "42" }}>
        <TellfixMask>secret</TellfixMask>
      </TellfixProvider>,
    );
  });
  expect(root.toJSON().type).toBe("View");
  expect(root.toJSON().children).toEqual(["secret"]);
  expect(console.error).toBe(original);
  expect(await Tellfix.start({ projectKey: "pk_demo" })).toBe(false);
  expect(await Tellfix.open()).toBe(false);
  await act(() => {
    root.unmount();
  });
});
