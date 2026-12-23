import { useEffect, useState } from "react";
import type { VoiceNotePhase } from "../components/VoiceNote.tsx";

export interface UseComposerDraftOptions {
  hasContent: boolean;
  hasStandaloneContent: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onCancel: () => void;
  confirmDiscard?: boolean;
  onKeepEditing?: () => void;
  onConfirmDiscard?: () => void;
}

export interface ComposerDraftState {
  voiceKey: number;
  voiceBusy: boolean;
  setVoicePhase: (phase: VoiceNotePhase) => void;
  dropMicRequest: () => void;
  showConfirm: boolean;
  requestClose: () => void;
  keepEditing: () => void;
  handleConfirmDiscard: () => void;
}

export function useComposerDraftState({
  hasContent,
  hasStandaloneContent,
  onDirtyChange,
  onCancel,
  confirmDiscard,
  onKeepEditing,
  onConfirmDiscard,
}: UseComposerDraftOptions): ComposerDraftState {
  // Held while a voice note is recording or handing over its clip: sending
  // then would leave out what the user is in the middle of saying. Not while
  // the mic prompt is up - that can wait forever - and Send then gives up on
  // the prompt by remounting the voice note.
  const [voicePhase, setVoicePhase] = useState<VoiceNotePhase>("idle");
  const [voiceKey, setVoiceKey] = useState(0);
  const voiceBusy = voicePhase === "recording" || voicePhase === "stopping";
  const dropMicRequest = () => {
    if (voicePhase === "requesting") setVoiceKey((k) => k + 1);
  };

  const dirty = hasContent || voiceBusy;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const [localConfirm, setLocalConfirm] = useState(false);
  const controlledConfirm = confirmDiscard !== undefined;
  const standaloneDirty = dirty || hasStandaloneContent;
  const showConfirm = controlledConfirm ? confirmDiscard : localConfirm && standaloneDirty;

  const requestClose = () => {
    if (controlledConfirm) {
      onCancel();
      return;
    }
    if (standaloneDirty) setLocalConfirm(true);
    else onCancel();
  };

  const keepEditing = () => {
    if (controlledConfirm) onKeepEditing?.();
    else setLocalConfirm(false);
  };

  const handleConfirmDiscard = () => {
    if (controlledConfirm) {
      (onConfirmDiscard ?? onCancel)();
    } else {
      setLocalConfirm(false);
      onCancel();
    }
  };

  return {
    voiceKey,
    voiceBusy,
    setVoicePhase,
    dropMicRequest,
    showConfirm,
    requestClose,
    keepEditing,
    handleConfirmDiscard,
  };
}
