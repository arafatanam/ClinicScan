// Checks the login token Cloudflare Access adds to every request (Cf-Access-Jwt-Assertion).

const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const decode = (s) => JSON.parse(new TextDecoder().decode(b64u(s)));

/** Returns the token's claims, or throws. jwks = the team's public keys ({keys: [...]}). */
export async function verifyAccessJwt(token, jwks, { aud, iss, now = Date.now() / 1000 }) {
  const [h, p, s] = String(token ?? "").split(".");
  if (!h || !p || !s) throw new Error("missing or malformed token");
  const header = decode(h);
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (header.alg !== "RS256" || !jwk) throw new Error("unknown signing key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(s), new TextEncoder().encode(`${h}.${p}`)))) throw new Error("bad signature");
  const claims = decode(p);
  if (![claims.aud].flat().includes(aud)) throw new Error("wrong audience");
  if (claims.iss !== iss) throw new Error("wrong issuer");
  if (!(claims.exp > now)) throw new Error("expired");
  return claims;
}
