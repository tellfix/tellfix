import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chooser } from "../../components/Chooser.tsx";
import { Composer } from "../../components/Composer.tsx";
import { FeatureComposer } from "../../components/FeatureComposer.tsx";
import { FixedNotice } from "../../components/FixedNotice.tsx";
import { Result } from "../../components/Result.tsx";
import { WidgetI18nProvider } from "./provider.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function render(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

describe("WidgetI18nProvider localized rendering", () => {
  it("renders Chooser, Composer, FeatureComposer, Result, and FixedNotice in Spanish with overrides", () => {
    const host = render(
      <WidgetI18nProvider
        locale="es"
        copy={{
          panelTitle: "Ayuda rápida",
          screenshotLabel: "Tomar captura",
          submitLabel: "Enviar ahora",
          confirmationMessage: "¡Recibido!",
        }}
      >
        <Chooser
          position="bottom-right"
          canRecord
          onScreenshot={vi.fn()}
          onRecord={vi.fn()}
          onFeature={vi.fn()}
          onComment={vi.fn()}
          onCancel={vi.fn()}
        />
        <Composer position="bottom-right" onCancel={vi.fn()} onSubmit={vi.fn()} emailMode="required" showName />
        <FeatureComposer
          position="bottom-right"
          onScreenshot={vi.fn()}
          onRemoveScreenshot={vi.fn()}
          onCancel={vi.fn()}
          onSubmit={vi.fn()}
        />
        <Result kind="success" id="TF-1" position="bottom-right" onClose={vi.fn()} />
        <FixedNotice count={1} message={null} position="bottom-right" aboveLauncher={false} onClose={vi.fn()} />
      </WidgetI18nProvider>,
    );

    const text = host.textContent ?? "";
    expect(text).toContain("Ayuda rápida");
    expect(text).toContain("Tomar captura");
    expect(text).toContain("Grabar");
    expect(text).toContain("Comentar");
    expect(text).toContain("Sugerir una mejora");
    expect(text).toContain("Enviar ahora");
    expect(text).toContain("Tu correo electrónico (obligatorio)");
    expect(text).toContain("Tu nombre (opcional)");
    expect(text).toContain("¡Recibido!");
    expect(text).toContain("Corregido desde que lo reportaste");
    expect(text).toContain("Gracias por reportarlo. El equipo lo ha corregido.");
  });

  it("renders Japanese locale and preserves custom FixedNotice message", () => {
    const host = render(
      <WidgetI18nProvider locale="ja">
        <Chooser
          position="bottom-right"
          canRecord={false}
          onScreenshot={vi.fn()}
          onRecord={vi.fn()}
          onCancel={vi.fn()}
        />
        <FixedNotice
          count={2}
          message="Custom release note"
          position="bottom-right"
          aboveLauncher={false}
          onClose={vi.fn()}
        />
      </WidgetI18nProvider>,
    );

    const text = host.textContent ?? "";
    expect(text).toContain("フィードバックを送信");
    expect(text).toContain("スクリーンショット");
    expect(text).toContain("ご報告いただいた2件の問題を修正しました");
    expect(text).toContain("Custom release note");
  });
});
