import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateInfo, UpdateProgress, Updates } from "../updates/api";
import { checkForUpdates, dismissUpdate, installUpdate, useUpdates } from "./updates";

// The real service talks to the app's Rust side; every test passes its own fake.
vi.mock("../updates/api", () => ({ updates: { canUpdate: false } }));

const INFO: UpdateInfo = { version: "1.1.0", currentVersion: "1.0.0", notes: "Faster." };

function fake(over: Partial<Updates> = {}): Updates {
  return {
    canUpdate: true,
    currentVersion: async () => "1.0.0",
    check: async () => INFO,
    install: async () => {},
    ...over,
  };
}

const status = () => useUpdates.getState().status;

beforeEach(() => useUpdates.setState({ status: { kind: "idle" }, later: [] }));

describe("checking", () => {
  it("offers a newer version", async () => {
    await checkForUpdates(false, fake());
    expect(status()).toEqual({ kind: "available", info: INFO });
  });

  it("stays quiet when up to date, unless asked", async () => {
    const api = fake({ check: async () => null });
    await checkForUpdates(false, api);
    expect(status().kind).toBe("idle");
    await checkForUpdates(true, api);
    expect(status()).toEqual({ kind: "latest", version: "1.0.0" });
  });

  it("only reports a failed check when asked", async () => {
    const api = fake({ check: async () => Promise.reject(new Error("offline")) });
    await checkForUpdates(false, api);
    expect(status().kind).toBe("idle");
    await checkForUpdates(true, api);
    expect(status()).toEqual({ kind: "error", message: "Couldn't check for updates: offline", info: null });
  });

  it("does nothing where the app can't update itself", async () => {
    const check = vi.fn(async () => INFO);
    await checkForUpdates(true, fake({ canUpdate: false, check }));
    expect(check).not.toHaveBeenCalled();
    expect(status().kind).toBe("idle");
  });

  it("doesn't re-offer a version put off with Later, unless asked", async () => {
    await checkForUpdates(false, fake());
    dismissUpdate();
    expect(useUpdates.getState().later).toEqual(["1.1.0"]);
    await checkForUpdates(false, fake());
    expect(status().kind).toBe("idle");
    await checkForUpdates(true, fake());
    expect(status().kind).toBe("available");
  });
});

describe("installing", () => {
  it("settles unsaved changes first, and stops if cancelled", async () => {
    const install = vi.fn(async () => {});
    await checkForUpdates(false, fake());
    await installUpdate(async () => false, fake({ install }));
    expect(install).not.toHaveBeenCalled();
    expect(status().kind).toBe("available");
  });

  it("shows download progress, then installing", async () => {
    const install = async (on: (p: UpdateProgress) => void) => {
      on({ kind: "downloading", downloaded: 50, total: 100 });
      on({ kind: "downloading", downloaded: 10, total: null });
      on({ kind: "installing" });
      // The real install restarts the app and never returns.
      await new Promise(() => {});
    };
    await checkForUpdates(false, fake());
    const seen: string[] = [];
    const unsubscribe = useUpdates.subscribe((s) => seen.push(s.status.kind === "downloading" ? `downloading ${s.status.fraction}` : s.status.kind));
    void installUpdate(async () => true, fake({ install }));
    await vi.waitFor(() => expect(status().kind).toBe("installing"));
    unsubscribe();
    expect(seen).toEqual(["downloading null", "downloading 0.5", "downloading null", "installing"]);
  });

  it("reports a failed install and can try again", async () => {
    await checkForUpdates(false, fake());
    await installUpdate(async () => true, fake({ install: async () => Promise.reject(new Error("bad signature")) }));
    expect(status()).toEqual({ kind: "error", message: "Couldn't install Crusty Loops 1.1.0: bad signature", info: INFO });
    const install = vi.fn(async () => {});
    await installUpdate(async () => true, fake({ install }));
    expect(install).toHaveBeenCalledOnce();
  });

  it("can't be dismissed mid-install", async () => {
    await checkForUpdates(false, fake());
    void installUpdate(async () => true, fake({ install: () => new Promise(() => {}) }));
    await vi.waitFor(() => expect(status().kind).toBe("downloading"));
    dismissUpdate();
    expect(status().kind).toBe("downloading");
  });
});
