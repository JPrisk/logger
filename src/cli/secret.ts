import { password } from "@inquirer/prompts";

export async function readPassword(stdin: boolean, canPrompt: boolean) {
  if (stdin) {
    let line = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      line += chunk;
      if (line.includes("\n") || line.length > 1024) break;
    }
    line = line.split("\n", 1)[0]!.replace(/\r$/, "");
    if (!line) throw new Error("password cannot be empty");
    if (Buffer.byteLength(line) > 72) throw new Error("password cannot exceed 72 bytes");
    return line;
  }
  if (!canPrompt) throw new Error("use a terminal for the hidden password prompt or pipe a password with --password-stdin");
  return password({ message: "Password", validate: value => !!value || "Password cannot be empty" },
    { output: process.stderr });
}

export function cancelled(error: unknown) {
  return error instanceof Error && (error.name === "ExitPromptError" || error.name === "AbortPromptError");
}
