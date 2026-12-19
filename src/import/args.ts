export type ImportArgs = { exportDir: string; owner: string; remote: boolean; dryRun: boolean };

const OWNER_ID = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;

export function parseArgs(argv: string[]): ImportArgs {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const exportDir = value("--export");
  const owner = value("--owner");
  if (!exportDir) throw new Error("missing --export <dir>");
  if (!owner) throw new Error("missing --owner <authUserId>");
  if (!OWNER_ID.test(owner)) throw new Error("--owner must look like usr_ plus 26 Crockford base32 characters");
  return { exportDir, owner, remote: argv.includes("--remote"), dryRun: argv.includes("--dry-run") };
}
