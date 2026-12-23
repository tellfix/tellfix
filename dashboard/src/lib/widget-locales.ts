import type { WidgetCopyKey, WidgetCopyOverrides, WidgetLocale, WidgetLocaleSetting } from "@tellfix/shared";

export interface WidgetLocaleOption {
  value: WidgetLocaleSetting;
  label: string;
}

export const WIDGET_LOCALE_OPTIONS: readonly WidgetLocaleOption[] = [
  { value: "auto", label: "Auto-detect (browser)" },
  { value: "en", label: "English (en)" },
  { value: "es", label: "Español (es)" },
  { value: "fr", label: "Français (fr)" },
  { value: "de", label: "Deutsch (de)" },
  { value: "pt", label: "Português (pt)" },
  { value: "ja", label: "日本語 (ja)" },
  { value: "nl", label: "Nederlands (nl)" },
  { value: "it", label: "Italiano (it)" },
];

export interface WidgetCopyFieldMeta {
  key: WidgetCopyKey;
  label: string;
  maxLength: number;
}

export const WIDGET_COPY_FIELDS: readonly WidgetCopyFieldMeta[] = [
  { key: "panelTitle", label: "Panel title", maxLength: 60 },
  { key: "screenshotLabel", label: "Screenshot label", maxLength: 40 },
  { key: "submitLabel", label: "Submit button", maxLength: 30 },
  { key: "confirmationMessage", label: "Confirmation message", maxLength: 120 },
];

export interface WidgetPreviewStrings {
  panelTitle: string;
  screenshotLabel: string;
  screenshotDescription: string;
  recordLabel: string;
  recordDescription: string;
  commentLabel: string;
  commentDescription: string;
  featureLabel: string;
  featureDescription: string;
  submitLabel: string;
  confirmationMessage: string;
  poweredBy: string;
}

/** Preview copy for each built-in widget locale, matching `widget/src/lib/i18n`. */
export const WIDGET_PREVIEW_STRINGS: Readonly<Record<WidgetLocale, WidgetPreviewStrings>> = {
  en: {
    panelTitle: "Send feedback",
    screenshotLabel: "Screenshot",
    screenshotDescription: "Mark up the page, then tell us",
    recordLabel: "Record",
    recordDescription: "Capture your actions · voice optional",
    commentLabel: "Comment",
    commentDescription: "Point at something on the page",
    featureLabel: "Suggest a feature",
    featureDescription: "Tell us what you wish it did",
    submitLabel: "Send",
    confirmationMessage: "Thanks! Feedback sent.",
    poweredBy: "Powered by Tellfix",
  },
  es: {
    panelTitle: "Enviar comentarios",
    screenshotLabel: "Captura de pantalla",
    screenshotDescription: "Marca la página y explícalo",
    recordLabel: "Grabar",
    recordDescription: "Captura tus acciones · voz opcional",
    commentLabel: "Comentar",
    commentDescription: "Señala algo en la página",
    featureLabel: "Sugerir una mejora",
    featureDescription: "Cuéntanos qué te gustaría",
    submitLabel: "Enviar",
    confirmationMessage: "¡Gracias! Comentarios enviados.",
    poweredBy: "Powered by Tellfix",
  },
  fr: {
    panelTitle: "Envoyer un retour",
    screenshotLabel: "Capture d'écran",
    screenshotDescription: "Annotez la page, puis expliquez",
    recordLabel: "Enregistrer",
    recordDescription: "Capturez vos actions · voix en option",
    commentLabel: "Commenter",
    commentDescription: "Désignez un élément sur la page",
    featureLabel: "Suggérer une fonctionnalité",
    featureDescription: "Dites-nous ce qui vous manque",
    submitLabel: "Envoyer",
    confirmationMessage: "Merci ! Retour envoyé.",
    poweredBy: "Powered by Tellfix",
  },
  de: {
    panelTitle: "Feedback senden",
    screenshotLabel: "Screenshot",
    screenshotDescription: "Seite markieren und kurz erklären",
    recordLabel: "Aufnehmen",
    recordDescription: "Aktionen aufzeichnen · Sprache optional",
    commentLabel: "Kommentieren",
    commentDescription: "Auf etwas auf der Seite zeigen",
    featureLabel: "Funktion vorschlagen",
    featureDescription: "Sag uns, was du dir wünschst",
    submitLabel: "Senden",
    confirmationMessage: "Danke! Feedback gesendet.",
    poweredBy: "Powered by Tellfix",
  },
  pt: {
    panelTitle: "Enviar feedback",
    screenshotLabel: "Captura de tela",
    screenshotDescription: "Marque a página e explique o problema",
    recordLabel: "Gravar",
    recordDescription: "Capture suas ações · voz opcional",
    commentLabel: "Comentar",
    commentDescription: "Aponte algo na página",
    featureLabel: "Sugerir recurso",
    featureDescription: "Conte o que você gostaria de ver",
    submitLabel: "Enviar",
    confirmationMessage: "Obrigado! Feedback enviado.",
    poweredBy: "Powered by Tellfix",
  },
  ja: {
    panelTitle: "フィードバックを送信",
    screenshotLabel: "スクリーンショット",
    screenshotDescription: "ページに印をつけて説明",
    recordLabel: "録画",
    recordDescription: "操作を記録・音声は任意",
    commentLabel: "コメント",
    commentDescription: "ページ上の要素を指定",
    featureLabel: "機能を提案",
    featureDescription: "欲しい機能を教えてください",
    submitLabel: "送信",
    confirmationMessage: "ありがとうございます。送信しました。",
    poweredBy: "Powered by Tellfix",
  },
  nl: {
    panelTitle: "Feedback versturen",
    screenshotLabel: "Schermafbeelding",
    screenshotDescription: "Markeer de pagina en licht het toe",
    recordLabel: "Opnemen",
    recordDescription: "Leg je acties vast · spraak optioneel",
    commentLabel: "Opmerking",
    commentDescription: "Wijs iets op de pagina aan",
    featureLabel: "Functie voorstellen",
    featureDescription: "Vertel ons wat je graag zou zien",
    submitLabel: "Versturen",
    confirmationMessage: "Bedankt! Feedback verstuurd.",
    poweredBy: "Powered by Tellfix",
  },
  it: {
    panelTitle: "Invia feedback",
    screenshotLabel: "Screenshot",
    screenshotDescription: "Evidenzia la pagina e spiegaci",
    recordLabel: "Registra",
    recordDescription: "Cattura le azioni · voce opzionale",
    commentLabel: "Commenta",
    commentDescription: "Indica qualcosa sulla pagina",
    featureLabel: "Suggerisci una funzione",
    featureDescription: "Dicci cosa vorresti vedere",
    submitLabel: "Invia",
    confirmationMessage: "Grazie! Feedback inviato.",
    poweredBy: "Powered by Tellfix",
  },
};

const SUPPORTED_SET = new Set<string>(Object.keys(WIDGET_PREVIEW_STRINGS));

/** Resolve `"auto"` to the dashboard user's browser locale when supported, else `"en"`. */
export function resolvePreviewLocale(setting: WidgetLocaleSetting): WidgetLocale {
  if (setting !== "auto") return setting;
  if (typeof navigator !== "undefined") {
    const candidates = navigator.languages?.length
      ? navigator.languages
      : navigator.language
        ? [navigator.language]
        : [];
    for (const raw of candidates) {
      const base = raw.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
      if (base && SUPPORTED_SET.has(base)) return base as WidgetLocale;
    }
  }
  return "en";
}

/** Normalize copy overrides: strip control whitespace, trim, and omit blank keys. */
export function normalizeWidgetCopy(copy: WidgetCopyOverrides | undefined): WidgetCopyOverrides {
  const out: WidgetCopyOverrides = {};
  if (!copy) return out;
  for (const field of WIDGET_COPY_FIELDS) {
    const raw = copy[field.key];
    if (typeof raw !== "string") continue;
    const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
    if (cleaned) out[field.key] = cleaned;
  }
  return out;
}

export function widgetCopyEqual(a: WidgetCopyOverrides, b: WidgetCopyOverrides): boolean {
  return WIDGET_COPY_FIELDS.every((f) => (a[f.key] ?? "") === (b[f.key] ?? ""));
}
