import type { WidgetCopyOverrides, WidgetLocale } from "@tellfix/shared";
import type { Position } from "../position.ts";
import { resolveLocale } from "./locale.ts";

/** What the launcher says, and the popover beside it while the widget's UI is
 *  loading or has failed to. */
export interface LauncherMessages {
  launcherLabel: string;
  /** `{corner}` placeholder is replaced with the localized corner label. */
  launcherMoved: string;
  corners: Readonly<Record<Position, string>>;
  opening: string;
  loadFailed: string;
  /** For a page that has already tried again: only a reload can help. */
  loadFailedReload: string;
  tryAgain: string;
  dismiss: string;
}

/** Every language's launcher words. The rest of each catalog (`locales.ts`)
 *  waits for `widget-app.js`; these are in `widget.js`, whose button is on the
 *  page before that is fetched. Keep this file small. */
export const LAUNCHER_MESSAGES: Readonly<Record<WidgetLocale, LauncherMessages>> = {
  en: {
    launcherLabel: "Send feedback",
    launcherMoved: "Feedback button moved to {corner}",
    corners: {
      "top-left": "Top left",
      "top-right": "Top right",
      "bottom-left": "Bottom left",
      "bottom-right": "Bottom right",
    },
    opening: "Opening...",
    loadFailed: "Couldn't load feedback widget.",
    loadFailedReload: "Couldn't load feedback widget. Reload the page to try again.",
    tryAgain: "Try again",
    dismiss: "Dismiss",
  },
  es: {
    launcherLabel: "Enviar comentarios",
    launcherMoved: "Botón de comentarios movido: {corner}",
    corners: {
      "top-left": "Arriba a la izquierda",
      "top-right": "Arriba a la derecha",
      "bottom-left": "Abajo a la izquierda",
      "bottom-right": "Abajo a la derecha",
    },
    opening: "Abriendo...",
    loadFailed: "No se pudo cargar el formulario de comentarios.",
    loadFailedReload: "No se pudo cargar el formulario de comentarios. Recarga la página para intentarlo de nuevo.",
    tryAgain: "Intentar de nuevo",
    dismiss: "Cerrar",
  },
  fr: {
    launcherLabel: "Envoyer un retour",
    launcherMoved: "Bouton de retour déplacé : {corner}",
    corners: {
      "top-left": "En haut à gauche",
      "top-right": "En haut à droite",
      "bottom-left": "En bas à gauche",
      "bottom-right": "En bas à droite",
    },
    opening: "Ouverture...",
    loadFailed: "Impossible de charger le formulaire de retour.",
    loadFailedReload: "Impossible de charger le formulaire de retour. Rechargez la page pour réessayer.",
    tryAgain: "Réessayer",
    dismiss: "Fermer",
  },
  de: {
    launcherLabel: "Feedback senden",
    launcherMoved: "Feedback-Button verschoben: {corner}",
    corners: {
      "top-left": "Oben links",
      "top-right": "Oben rechts",
      "bottom-left": "Unten links",
      "bottom-right": "Unten rechts",
    },
    opening: "Wird geöffnet...",
    loadFailed: "Feedback-Formular konnte nicht geladen werden.",
    loadFailedReload: "Feedback-Formular konnte nicht geladen werden. Lade die Seite neu, um es erneut zu versuchen.",
    tryAgain: "Erneut versuchen",
    dismiss: "Schließen",
  },
  pt: {
    launcherLabel: "Enviar feedback",
    launcherMoved: "Botão de feedback movido: {corner}",
    corners: {
      "top-left": "Superior esquerdo",
      "top-right": "Superior direito",
      "bottom-left": "Inferior esquerdo",
      "bottom-right": "Inferior direito",
    },
    opening: "Abrindo...",
    loadFailed: "Não foi possível carregar o formulário de feedback.",
    loadFailedReload: "Não foi possível carregar o formulário de feedback. Recarregue a página para tentar de novo.",
    tryAgain: "Tentar novamente",
    dismiss: "Dispensar",
  },
  ja: {
    launcherLabel: "フィードバックを送信",
    launcherMoved: "フィードバックボタンを{corner}に移動しました",
    corners: { "top-left": "左上", "top-right": "右上", "bottom-left": "左下", "bottom-right": "右下" },
    opening: "開いています...",
    loadFailed: "フィードバック画面を読み込めませんでした。",
    loadFailedReload: "フィードバック画面を読み込めませんでした。ページを再読み込みしてください。",
    tryAgain: "再試行",
    dismiss: "閉じる",
  },
  nl: {
    launcherLabel: "Feedback versturen",
    launcherMoved: "Feedbackknop verplaatst: {corner}",
    corners: {
      "top-left": "Linksboven",
      "top-right": "Rechtsboven",
      "bottom-left": "Linksonder",
      "bottom-right": "Rechtsonder",
    },
    opening: "Openen...",
    loadFailed: "Kon het feedbackformulier niet laden.",
    loadFailedReload: "Kon het feedbackformulier niet laden. Herlaad de pagina om het opnieuw te proberen.",
    tryAgain: "Opnieuw proberen",
    dismiss: "Sluiten",
  },
  it: {
    launcherLabel: "Invia feedback",
    launcherMoved: "Pulsante feedback spostato: {corner}",
    corners: {
      "top-left": "In alto a sinistra",
      "top-right": "In alto a destra",
      "bottom-left": "In basso a sinistra",
      "bottom-right": "In basso a destra",
    },
    opening: "Apertura...",
    loadFailed: "Impossibile caricare il modulo di feedback.",
    loadFailedReload: "Impossibile caricare il modulo di feedback. Ricarica la pagina per riprovare.",
    tryAgain: "Riprova",
    dismiss: "Chiudi",
  },
};

/** The launcher's words for a locale setting. A project's own panel title
 *  names the button too, as it does in the full catalog (`resolveMessages`). */
export function launcherMessages(setting?: string | null, copy?: WidgetCopyOverrides): LauncherMessages {
  const messages = LAUNCHER_MESSAGES[resolveLocale(setting)];
  const title = copy?.panelTitle?.trim();
  return title ? { ...messages, launcherLabel: title } : messages;
}
