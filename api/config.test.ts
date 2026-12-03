import { afterEach, describe, expect, it } from "bun:test";
import handler, { signMapkitToken } from "./config";

const MAPKIT_VARS = ["MAPKIT_TOKEN", "MAPKIT_TEAM_ID", "MAPKIT_KEY_ID", "MAPKIT_PRIVATE_KEY"];
const originalMapkit = Object.fromEntries(MAPKIT_VARS.map((k) => [k, process.env[k]]));

const originalUpper = process.env.CARTO_API_KEY;
const originalLower = process.env.carto_api_key;

describe("/api/config", () => {
  afterEach(() => {
    if (originalUpper === undefined) delete process.env.CARTO_API_KEY;
    else process.env.CARTO_API_KEY = originalUpper;

    if (originalLower === undefined) delete process.env.carto_api_key;
    else process.env.carto_api_key = originalLower;

    for (const k of MAPKIT_VARS) {
      if (originalMapkit[k] === undefined) delete process.env[k];
      else process.env[k] = originalMapkit[k];
    }
  });

  it("returns CARTO_API_KEY when set", async () => {
    process.env.CARTO_API_KEY = "cb1_test_upper";
    process.env.carto_api_key = "cb1_test_lower";

    const response = await handler.fetch();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ cartoApiKey: "cb1_test_upper", mapkitToken: "" });
  });

  it("falls back to lowercase carto_api_key when CARTO_API_KEY is unset", async () => {
    delete process.env.CARTO_API_KEY;
    process.env.carto_api_key = "cb1_test_lower";

    const response = await handler.fetch();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ cartoApiKey: "cb1_test_lower", mapkitToken: "" });
  });

  it("returns an empty string when neither env var is set", async () => {
    delete process.env.CARTO_API_KEY;
    delete process.env.carto_api_key;

    const response = await handler.fetch();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ cartoApiKey: "", mapkitToken: "" });
  });

  it("passes a portal-issued MAPKIT_TOKEN straight through", async () => {
    for (const k of MAPKIT_VARS) delete process.env[k];
    process.env.MAPKIT_TOKEN = "portal.issued.token";
    const body = await (await handler.fetch()).json();
    expect(body.mapkitToken).toBe("portal.issued.token");
  });

  it("signs a verifiable ES256 MapKit token from a .p8 key", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----`;

    const token = await signMapkitToken("TEAM123", "KEY456", pem, 1_700_000_000_000);
    const [h, p, sig] = token.split(".");
    const decode = (part: string) => JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    expect(decode(h)).toEqual({ alg: "ES256", kid: "KEY456", typ: "JWT" });
    expect(decode(p)).toMatchObject({ iss: "TEAM123", iat: 1_700_000_000 });

    const raw = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (sig.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pair.publicKey,
      raw,
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(ok).toBe(true);

    for (const k of MAPKIT_VARS) delete process.env[k];
    process.env.MAPKIT_TEAM_ID = "TEAM123";
    process.env.MAPKIT_KEY_ID = "KEY456";
    process.env.MAPKIT_PRIVATE_KEY = pem;
    const body = await (await handler.fetch()).json();
    expect(body.mapkitToken.split(".")).toHaveLength(3);
  });
});
