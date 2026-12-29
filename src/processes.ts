import { spawn } from 'node:child_process';

export interface ShellOptions {
  directory: string;
  output: number;
  timeoutSeconds?: number;
  signal: AbortSignal;
}

export interface Exit {
  /** null if killed, for example by the time limit. */
  code: number | null;
  timedOut: boolean;
  seconds: number;
}

export function runShell(command: string, options: ShellOptions): Promise<Exit> {
  const { directory, output, timeoutSeconds, signal } = options;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const start = performance.now();
    // own process group, so that children are killed too
    const child = spawn(command, {
      cwd: directory,
      shell: true,
      detached: true,
      stdio: ['ignore', output, output],
    });
    const killGroup = () => {
      try {
        process.kill(-(child.pid as number), 'SIGKILL');
      } catch {
        // already gone
      }
    };
    let timedOut = false;
    const timer =
      timeoutSeconds === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            killGroup();
          }, timeoutSeconds * 1000);
    signal.addEventListener('abort', killGroup);
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', killGroup);
      // stop servers that the test left running
      killGroup();
      if (signal.aborted) reject(signal.reason);
      else resolve({ code, timedOut, seconds: (performance.now() - start) / 1000 });
    });
  });
}

export function git(repository: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // detached: Ctrl-C must not interrupt git
    const child = spawn('git', ['-C', repository, ...args], {
      detached: true,
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text) => {
      stdout += text;
    });
    child.stderr.setEncoding('utf8').on('data', (text) => {
      stderr += text;
    });
    child.on('error', (error) => reject(new Error(`git could not be started: ${error.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve(stdout.trimEnd());
      else reject(new Error(`git ${args[0]} failed: ${stderr.trim() || `exit code ${code}`}`));
    });
  });
}
