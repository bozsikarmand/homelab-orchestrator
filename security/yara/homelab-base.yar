// Homelab YARA-X ruleset — malware gate (CI: malware-scan job).
// High-signal only: every rule here fails the pipeline on match, so keep the
// false-positive rate at zero. Extend via the yara-rule-authoring skill.
// Scanned by scripts/malware-scan.py (yara-x Python API).

rule pipe_to_shell {
  meta:
    description = "curl/wget piped directly into a shell"
    severity = "high"
  strings:
    $curl_sh = /curl [^|\n]{0,200}\|\s*(sudo\s+)?(ba)?sh/
    $wget_sh = /wget [^|\n]{0,200}\|\s*(sudo\s+)?(ba)?sh/
  condition:
    any of them
}

rule reverse_shell_dev_tcp {
  meta:
    description = "bash reverse shell via /dev/tcp"
    severity = "high"
  strings:
    $devtcp = "/dev/tcp/"
    $shell_i = /(ba)?sh -i/
  condition:
    all of them
}

rule aws_access_key_id {
  meta:
    description = "AWS access key id literal"
    severity = "high"
  strings:
    $akia = /AKIA[0-9A-Z]{16}/
  condition:
    any of them
}

rule php_webshell_eval_request {
  meta:
    description = "PHP eval/assert/system fed by request superglobals"
    severity = "high"
  strings:
    $php = "<?php"
    $sink = /(eval|assert|system|shell_exec|passthru)\s*\(/
    $req = /__(REQUEST|POST|GET)\[/
  condition:
    $php and $sink and $req
}

rule encoded_payload_exec {
  meta:
    description = "base64-decoded payload piped into a shell"
    severity = "medium"
  strings:
    $b64_sh = /base64\s+(-d|--decode)[^|\n]{0,120}\|\s*(sudo\s+)?(ba)?sh/
  condition:
    any of them
}
