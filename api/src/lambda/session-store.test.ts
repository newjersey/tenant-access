import { beforeEach, describe, expect, it, vi } from "vitest";
import { handler, type SessionStoreRequest } from "./session-store.js";

const { startSessionMock, endSessionMock } = vi.hoisted(() => ({
  startSessionMock: vi.fn(),
  endSessionMock: vi.fn(),
}));

vi.mock("./property-manager-sessions.js", () => ({
  startSession: startSessionMock,
  endSession: endSessionMock,
}));

const claims = {
  residentId: "00000000-0000-4000-8000-000000000001",
  email: "pat@example.com",
  phoneNumber: "+16095550100",
};

describe("session-store handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("starts a session and returns its token", async () => {
    startSessionMock.mockResolvedValue("token-1");

    const result = await handler({
      action: "start",
      claims,
      expiresAt: "2026-11-30T13:00:00.000Z",
    });

    expect(result).toEqual({ token: "token-1" });
    expect(startSessionMock).toHaveBeenCalledWith(claims, new Date("2026-11-30T13:00:00.000Z"));
  });

  it("ends a session", async () => {
    expect(await handler({ action: "end", token: "token-1" })).toEqual({});
    expect(endSessionMock).toHaveBeenCalledWith("token-1");
  });

  it("rejects anything else", async () => {
    await expect(handler({ action: "drop" } as unknown as SessionStoreRequest)).rejects.toThrow(
      "Unknown session store action",
    );
    expect(startSessionMock).not.toHaveBeenCalled();
    expect(endSessionMock).not.toHaveBeenCalled();
  });
});
