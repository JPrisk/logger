import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

// Keep the parameters in the format so profiles can be upgraded independently.
const prefix = "scrypt$32768$8$3";
function derive(password: string, salt: Buffer) {
  return scryptSync(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

export function hashPassword(password: string) {
  const salt = randomBytes(16);
  return [prefix, salt.toString("hex"), derive(password, salt).toString("hex")].join("$");
}

export function checkPassword(password: string, stored?: string) {
  const match = stored?.match(/^scrypt\$32768\$8\$3\$([a-f0-9]{32})\$([a-f0-9]{64})$/);
  // Do the same expensive work when the user doesn't exist or is disabled.
  const salt = Buffer.from(match?.[1] ?? "00".repeat(16), "hex");
  const expected = Buffer.from(match?.[2] ?? "00".repeat(32), "hex");
  return timingSafeEqual(derive(password, salt), expected) && !!match;
}
