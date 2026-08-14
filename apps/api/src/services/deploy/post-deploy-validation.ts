/**
 * Validation for postDeploy SSH commands read from service.yaml.
 *
 * service.yaml files are trusted repo content, but at runtime we still
 * re-validate every command before executing it over SSH. This blocks
 * a compromised or malicious catalog entry from running arbitrary shell
 * on deployed VMs.
 */

const SAFE_PATH = /^~?(?:\/[a-zA-Z0-9._-]+)+$/;
const SAFE_SCRIPT_NAME = /^[a-zA-Z0-9_-]+\.sh$/;
const SAFE_ARG = /^[a-zA-Z0-9_-]+$/;
const SAFE_SAVE_AS = /^[a-zA-Z0-9_-]+$/;

// Exact commands that are permitted verbatim. These are the commands currently
// used by the built-in service catalog. New commands must be reviewed and
// added here; arbitrary shell is not allowed.
const ALLOWED_EXACT_COMMANDS = new Set([
  "echo '{\"apex_admin_password\": \"'$(cat /tmp/.apex-admin-pw 2>/dev/null || echo 'see-config')'\"}'",
]);

function isAllowedCatCommand(command: string): boolean {
  // cat <path>
  const catMatch = command.match(/^cat (.+)$/);
  if (catMatch && SAFE_PATH.test(catMatch[1]!)) return true;

  // sudo cat <path>
  const sudoCatMatch = command.match(/^sudo cat (.+)$/);
  if (sudoCatMatch && SAFE_PATH.test(sudoCatMatch[1]!)) return true;

  // sudo /opt/install/scripts/<script>.sh [args...]
  const parts = command.split(' ');
  if (parts.length >= 1 && parts[0] === 'sudo' && parts[1]?.startsWith('/opt/install/scripts/')) {
    const scriptName = parts[1].replace('/opt/install/scripts/', '');
    if (!SAFE_SCRIPT_NAME.test(scriptName)) return false;
    return parts.slice(2).every((arg) => SAFE_ARG.test(arg));
  }

  return false;
}

export function validatePostDeployCommand(command: string): void {
  if (ALLOWED_EXACT_COMMANDS.has(command)) return;
  if (isAllowedCatCommand(command)) return;
  throw new Error(`PostDeploy SSH command is not in the allowlist: ${command}`);
}

export function validatePostDeploySaveAs(saveAs: string): void {
  if (!SAFE_SAVE_AS.test(saveAs)) {
    throw new Error(`Invalid postDeploy saveAs name: ${saveAs}`);
  }
}
