import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK, type JWTVerifyGetKey } from "jose";

export type Claims = {
  iss: string; aud: string; sub: string; email: string; email_verified: boolean; name: string;
  groups: string[]; nonce: string; iat: number; exp: number;
};

type SignOptions = { key?: CryptoKey; alg?: string; expiresIn?: string | number; kid?: string };

/** Local ES256 issuer for tests and for the dev server: nothing here talks to a real `auth`. */
export async function makeFakeIssuer(opts: { issuer?: string; clientId?: string } = {}) {
  const issuer = opts.issuer ?? "https://auth.marcopisco.com";
  const clientId = opts.clientId ?? "ss";
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  const other = await generateKeyPair("ES256", { extractable: true });
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "ES256", use: "sig" };
  const getKey: JWTVerifyGetKey = createLocalJWKSet({ keys: [publicJwk] });

  async function sign(claims: Partial<Claims> = {}, o: SignOptions = {}): Promise<string> {
    const { exp, iat, ...rest } = claims;
    const payload = {
      iss: issuer, aud: clientId, sub: "usr_01TEST0000000000000000000A", email: "marco@example.test",
      email_verified: true, name: "Marco", groups: ["ss"], nonce: "nonce-1", ...rest,
    };
    const jwt = new SignJWT(payload as unknown as Record<string, unknown>)
      .setProtectedHeader({ alg: o.alg ?? "ES256", kid: o.kid ?? "test-key" })
      .setIssuedAt(iat)
      .setExpirationTime(exp ?? o.expiresIn ?? "1h");
    return jwt.sign(o.key ?? privateKey);
  }

  return { issuer, clientId, getKey, publicJwk, sign, otherKey: other.privateKey };
}
