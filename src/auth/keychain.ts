import { execFileSync } from "node:child_process";

export function readGenericPassword(service: string, account: string): string | null {
  try {
    const output = execFileSync(
      "security", ["find-generic-password", "-s", service, "-a", account, "-w"],
      { encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }
    );
    return output.trim();
  } catch {
    return null;
  }
}

export function writeGenericPassword(service: string, account: string, secret: string): void {
  execFileSync(
    "security", ["add-generic-password", "-s", service, "-a", account, "-U", "-w", secret],
    { stdio: ["pipe", "pipe", "ignore"] }
  );
}

export function deleteGenericPassword(service: string, account: string): boolean {
  try {
    execFileSync(
      "security", ["delete-generic-password", "-s", service, "-a", account],
      { stdio: ["pipe", "pipe", "ignore"] }
    );
    return true;
  } catch {
    return false;
  }
}
