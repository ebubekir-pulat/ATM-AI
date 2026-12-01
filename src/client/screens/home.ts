import { AppState } from "../state.js";
import { MSG_CHECKING_ACCOUNT } from "../messages.js";
import { ViewModel, ActionViewModel } from "../ui/display.js";
import { formatCents } from "../ui/money.js";

// main.ts registers these once; the view stays pure.

let onWithdraw: () => void = () => {};
let onDeposit: () => void = () => {};
let onSignOut: () => void = () => {};

export function setHomeCallbacks(callbacks: { onWithdraw: () => void; onDeposit: () => void; onSignOut: () => void }) {
  onWithdraw = callbacks.onWithdraw;
  onDeposit = callbacks.onDeposit;
  onSignOut = callbacks.onSignOut;
}

export function homeView(state: AppState): ViewModel {
  const actions: ActionViewModel[] = [
    {
      label: "Withdraw",
      onClick: onWithdraw,
      disabled: state.busy,
      className: "atm__action--withdraw",
    },
    {
      label: "Deposit",
      onClick: onDeposit,
      disabled: state.busy,
      className: "atm__action--deposit",
    },
    {
      label: "Sign out",
      onClick: onSignOut,
      disabled: state.busy,
      className: "atm__action--signout",
    },
  ];

  const lockBanner = state.lock?.locked
    ? state.lock.isMine
      ? "You have the account for this transaction."
      : `${state.lock.ownerName ?? ""} is transacting…`
    : null;

  return {
    title: `WELCOME, ${state.userName || ""}`,
    lines: ["Balance", formatCents(state.balanceCents)],
    banner: state.banner ?? lockBanner,
    status: state.banner && state.banner !== MSG_CHECKING_ACCOUNT ? "error" : "info",
    connection: state.connection,
    actions,
  };
}
