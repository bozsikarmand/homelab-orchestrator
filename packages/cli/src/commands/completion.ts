import { Command } from 'commander';

const BASH_COMPLETION = `#!/usr/bin/env bash
_homelab_cli_complete() {
  local cur prev words cword
  _init_completion || return

  local commands="backup job service completion help"
  local backup_subcommands="list trigger restore"
  local job_subcommands="list logs"
  local service_subcommands="list deploy destroy restart start stop status"
  local completion_subcommands="bash zsh"

  if [ "\${cword}" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "\${commands}" -- "\${cur}") )
    return 0
  fi

  case "\${words[1]}" in
    backup)
      if [ "\${cword}" -eq 2 ]; then
        COMPREPLY=( $(compgen -W "\${backup_subcommands}" -- "\${cur}") )
      elif [ "\${words[2]}" = "trigger" ] && [ "\${cword}" -eq 3 ]; then
        COMPREPLY=( $(compgen -W "POSTGRES_DUMP POSTGRES_BASEBACKUP TF_STATE OPENBAO_SNAPSHOT VM_SNAPSHOT CONFIG_FILES SERVICE_DATA ORACLE_EXPDB APEX_EXPORT" -- "\${cur}") )
      fi
      ;;
    job)
      if [ "\${cword}" -eq 2 ]; then
        COMPREPLY=( $(compgen -W "\${job_subcommands}" -- "\${cur}") )
      fi
      ;;
    service)
      if [ "\${cword}" -eq 2 ]; then
        COMPREPLY=( $(compgen -W "\${service_subcommands}" -- "\${cur}") )
      fi
      ;;
    completion)
      if [ "\${cword}" -eq 2 ]; then
        COMPREPLY=( $(compgen -W "\${completion_subcommands}" -- "\${cur}") )
      fi
      ;;
  esac
}
complete -F _homelab_cli_complete homelab-cli
`;

const ZSH_COMPLETION = `#compdef homelab-cli
_homelab_cli() {
  local curcontext="\${curcontext}" state line
  typeset -A opt_args

  _arguments -C \\
    '(-d --database-url)'{-d,--database-url}'[PostgreSQL connection string]:url:' \\
    '(-r --redis-url)'{-r,--redis-url}'[Redis connection string]:url:' \\
    '1: :->command' \\
    '*:: :->args'

  case "\${state}" in
    command)
      _values 'command' \\
        'backup[Manage orchestrator backups]' \\
        'job[Inspect orchestrator jobs]' \\
        'service[Manage orchestrator services]' \\
        'completion[Output shell completion script]' \\
        'help[Display help]'
      ;;
    args)
      case "\${line[1]}" in
        backup)
          _values 'backup subcommand' \\
            'list[List recent backups]' \\
            'trigger[Trigger a backup job]' \\
            'restore[Trigger a restore job]'
          ;;
        job)
          _values 'job subcommand' \\
            'list[List recent jobs]' \\
            'logs[Show logs for a job]'
          ;;
        service)
          _values 'service subcommand' \\
            'list[List services]' \\
            'deploy[Trigger a deploy job]' \\
            'destroy[Trigger a destroy job]' \\
            'restart[Trigger a restart job]' \\
            'start[Trigger a start job]' \\
            'stop[Trigger a stop job]' \\
            'status[Show service status]'
          ;;
        completion)
          _values 'completion shell' 'bash' 'zsh'
          ;;
      esac
      ;;
  esac
}

_homelab_cli "$@"
`;

export const completionCommand = new Command('completion')
  .description('Output shell completion script')
  .argument('<shell>', 'Shell: bash or zsh')
  .action((shell: string) => {
    if (shell === 'bash') {
      console.log(BASH_COMPLETION);
    } else if (shell === 'zsh') {
      console.log(ZSH_COMPLETION);
    } else {
      console.error(`Unsupported shell: ${shell}. Use bash or zsh.`);
      process.exit(1);
    }
  });
