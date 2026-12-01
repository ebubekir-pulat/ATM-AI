import { describe, expect, it } from "vitest";
import { broadcastSessionChanged } from "../../src/client/realtime";

describe("session-changed broadcast", () => {
  it("delivers session-changed to the other tabs on the atm-session channel", async () => {
    const other = new BroadcastChannel("atm-session");
    const received: unknown[] = [];
    other.onmessage = (event) => received.push(event.data);

    broadcastSessionChanged();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(received).toEqual(["session-changed"]);
    other.close();
  });
});
