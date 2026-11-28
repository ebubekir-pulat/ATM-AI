import { AppState } from "../state.js";
import { ViewModel } from "../ui/display.js";

let onContinue: () => void = () => {};

export function setMessageCallbacks(callbacks: { onContinue: () => void }): void {
  onContinue = callbacks.onContinue;
}

export function messageView(state: AppState): ViewModel {
  return {
    title: state.message?.title || "",
    lines: state.message?.body ? state.message.body.split("\n") : [],
    actions: [{ label: "Continue", onClick: onContinue, disabled: state.busy }],
  };
}
