import { argon2Verify, argon2id, setWASMModules } from "argon2-wasm-edge";
import argon2WASM from "argon2-wasm-edge/wasm/argon2.wasm";
import blake2bWASM from "argon2-wasm-edge/wasm/blake2b.wasm";

setWASMModules({ argon2WASM, blake2bWASM });

// Zipline's own parameters (argon2 default): argon2id, m=65536 KiB, t=3, p=4.
const PARAMS = { parallelism: 4, iterations: 3, memorySize: 65536, hashLength: 32 } as const;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return argon2id({ ...PARAMS, password, salt, outputType: "encoded" });
}

/** Verifies against any argon2 PHC string, including hashes made by Zipline. Never throws. */
export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  try {
    return await argon2Verify({ password, hash: phc });
  } catch {
    return false;
  }
}
