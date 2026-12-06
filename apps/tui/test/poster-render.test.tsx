import { expect, test } from "bun:test";
import { useState } from "react";
import { useKeyboard } from "@opentui/react";
import { testRender } from "@opentui/react/test-utils";
import type { ImageService } from "../src/services/images";
import { Poster } from "../src/ui/poster";

const stub = (ensure: (url: string) => Promise<Uint8Array | null>) =>
  ({ ensure }) as unknown as ImageService;

const WEBP = Uint8Array.from(atob("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"), (c) => c.charCodeAt(0));

test("null url renders the placeholder label", async () => {
  const setup = await testRender(
    <Poster service={stub(async () => WEBP)} url={null} width={12} height={6} protocol="auto" label="No poster" />,
    { width: 40, height: 10 },
  );
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("No poster");
  } finally {
    setup.renderer.destroy();
  }
});

test("protocol null (images off) renders placeholder and never fetches", async () => {
  let calls = 0;
  const service = stub(async () => {
    calls++;
    return WEBP;
  });
  const setup = await testRender(
    <Poster service={service} url="https://img.example/x" width={12} height={6} protocol={null} label="Images off" />,
    { width: 40, height: 10 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 30));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Images off");
    expect(calls).toBe(0);
  } finally {
    setup.renderer.destroy();
  }
});

test("pending load shows loading placeholder; failure shows the label", async () => {
  let release!: (v: Uint8Array | null) => void;
  const gate = new Promise<Uint8Array | null>((r) => {
    release = r;
  });
  const setup = await testRender(
    <Poster service={stub(() => gate)} url="https://img.example/slow" width={12} height={6} protocol="auto" label="Gone" />,
    { width: 40, height: 10 },
  );
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▒");
    release(null);
    await new Promise((r) => setTimeout(r, 30));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Gone");
  } finally {
    setup.renderer.destroy();
  }
});

test("ready bytes replace the placeholder with the image (no crash)", async () => {
  const setup = await testRender(
    <Poster service={stub(async () => WEBP)} url="https://img.example/ok" width={12} height={6} protocol="auto" label="Nope" />,
    { width: 40, height: 10 },
  );
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("▒");
    expect(frame).not.toContain("Nope");
  } finally {
    setup.renderer.destroy();
  }
});

test("url swap A→B never paints A's bytes under B (loading placeholder while B loads)", async () => {
  let releaseB!: (v: Uint8Array | null) => void;
  const gateB = new Promise<Uint8Array | null>((r) => {
    releaseB = r;
  });
  const service = stub(async (url) => (url.endsWith("/A") ? WEBP : gateB));

  function Harness() {
    const [u, setU] = useState("https://img.example/A");
    useKeyboard((key) => {
      if (key.name === "n") setU("https://img.example/B");
    });
    return <Poster service={service} url={u} width={12} height={6} protocol="auto" label="No poster" />;
  }

  const setup = await testRender(<Harness />, { width: 40, height: 10 });
  try {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("▒"); // A ready

    setup.mockInput.pressKey("n"); // switch to B (still loading)
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("▒"); // must NOT keep painting A

    releaseB(WEBP);
    await new Promise((r) => setTimeout(r, 50));
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("▒"); // B ready
  } finally {
    setup.renderer.destroy();
  }
});
