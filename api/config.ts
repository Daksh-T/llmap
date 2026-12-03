/**
 * Public runtime config for the browser.
 *
 *  - cartoApiKey: optional CARTO basemaps key.
 *  - mapkitToken: optional Apple MapKit JS token. When present, Apple devices
 *    render the map with Apple Maps. Provide either
 *      MAPKIT_TOKEN       — a domain-restricted token made in the Apple
 *                           Developer portal (Maps IDs → MapKit JS token), or
 *      MAPKIT_TEAM_ID + MAPKIT_KEY_ID + MAPKIT_PRIVATE_KEY (a .p8 key, PEM)
 *                         — this endpoint then signs a short-lived token itself.
 */

const TOKEN_TTL_SECONDS = 60 * 60 * 12;

let signedCache: { token: string; expiresAt: number; fingerprint: string } | null = null;

function env(name: string) {
  return process.env[name]?.trim() || process.env[name.toLowerCase()]?.trim() || "";
}

function base64url(input: ArrayBuffer | Uint8Array | string) {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input as ArrayBuffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToPkcs8(pem: string) {
  const body = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}

export async function signMapkitToken(teamId: string, keyId: string, privateKeyPem: string, now = Date.now()) {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(privateKeyPem),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const iat = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iss: teamId, iat, exp: iat + TOKEN_TTL_SECONDS }));
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64url(signature)}`;
}

async function resolveMapkitToken() {
  const direct = env("MAPKIT_TOKEN");
  if (direct) return direct;

  const teamId = env("MAPKIT_TEAM_ID");
  const keyId = env("MAPKIT_KEY_ID");
  const privateKey = env("MAPKIT_PRIVATE_KEY");
  if (!teamId || !keyId || !privateKey) return "";

  const fingerprint = `${teamId}:${keyId}:${privateKey.length}`;
  // Reuse a signed token until it is within an hour of expiring
  if (signedCache && signedCache.fingerprint === fingerprint && signedCache.expiresAt - Date.now() > 3_600_000) {
    return signedCache.token;
  }
  try {
    const token = await signMapkitToken(teamId, keyId, privateKey);
    signedCache = { token, fingerprint, expiresAt: Date.now() + TOKEN_TTL_SECONDS * 1000 };
    return token;
  } catch (error) {
    console.error("[config] could not sign MapKit token:", error);
    return "";
  }
}

export default {
  async fetch() {
    const cartoApiKey = env("CARTO_API_KEY");
    const mapkitToken = await resolveMapkitToken();

    return Response.json(
      { cartoApiKey, mapkitToken },
      {
        headers: {
          "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
        },
      },
    );
  },
};
