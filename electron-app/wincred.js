const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { maskProxyUrl } = require('./accounts');

const CSHARP_WINCRED = `
using System;
using System.Text;
using System.Runtime.InteropServices;

public class WinCred {
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CredRead(string target, int type, int reservedFlag, out IntPtr credentialPtr);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CredWrite([In] ref CREDENTIAL userCredential, int flags);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CredDelete(string target, int type, int flags);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern void CredFree([In] IntPtr cred);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    public static string Read(string target) {
        IntPtr credPtr;
        if (!CredRead(target, 1, 0, out credPtr)) return null;
        try {
            CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
            byte[] bytes = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, bytes, 0, cred.CredentialBlobSize);
            string utf8 = Encoding.UTF8.GetString(bytes);
            if (utf8.StartsWith("go-keyring-base64:") || utf8.TrimStart().StartsWith("{")) return utf8;
            return Encoding.Unicode.GetString(bytes);
        } finally {
            CredFree(credPtr);
        }
    }

    public static bool Write(string target, string username, string secret) {
        secret = secret.TrimStart('\\uFEFF').Trim();
        byte[] bytes = Encoding.UTF8.GetBytes(secret);
        IntPtr secretPtr = Marshal.AllocHGlobal(bytes.Length);
        try {
            Marshal.Copy(bytes, 0, secretPtr, bytes.Length);
            CREDENTIAL cred = new CREDENTIAL();
            cred.Type = 1;
            cred.TargetName = target;
            cred.UserName = username;
            cred.CredentialBlob = secretPtr;
            cred.CredentialBlobSize = bytes.Length;
            cred.Persist = 2;
            return CredWrite(ref cred, 0);
        } finally {
            Marshal.FreeHGlobal(secretPtr);
        }
    }

    public static bool Delete(string target) {
        return CredDelete(target, 1, 0);
    }
}
`;

function runPowerShell(script, stdinText = null) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
      { windowsHide: true }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        reject(new Error(stderr.trim() || `PowerShell exited with code ${code}`));
      }
    });
    const fullScript = `[Console]::InputEncoding = [System.Text.Encoding]::UTF8\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n${script}\n`;
    if (stdinText !== null && stdinText !== undefined) {
      child.stdin.write(fullScript + '\n__STDIN_DATA__\n');
    }
    child.stdin.end(stdinText === null ? fullScript : undefined);
  });
}

function runWinCredScript(actionCode, stdinPayload = '') {
  return new Promise((resolve, reject) => {
    const encodedCmd = Buffer.from(
      `[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -TypeDefinition @'\n${CSHARP_WINCRED}\n'@ -Language CSharp; ${actionCode}`,
      'utf16le'
    ).toString('base64');

    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCmd],
      { windowsHide: true }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout.replace(/^\uFEFF/, '').trim());
      else reject(new Error(stderr.trim() || `WinCred failed (${code})`));
    });
    child.stdin.end(stdinPayload || '', 'utf8');
  });
}

async function readCurrentToken() {
  const out = await runWinCredScript('$t = [WinCred]::Read("gemini:antigravity"); if ($t) { Write-Output $t }');
  return out || null;
}

async function writeCurrentToken(tokenStr) {
  const clean = String(tokenStr || '').replace(/^\uFEFF/, '').trim();
  if (!clean) throw new Error('Empty token');
  const out = await runWinCredScript(
    '$secret = [Console]::In.ReadToEnd(); $ok = [WinCred]::Write("gemini:antigravity", "antigravity", $secret); if (-not $ok) { exit 1 }; Write-Output "OK"',
    clean
  );
  return out === 'OK';
}

async function deleteCurrentToken() {
  await runWinCredScript('[WinCred]::Delete("gemini:antigravity") | Out-Null; Write-Output "OK"');
  return true;
}

function getAntigravityProcessCount() {
  return new Promise((resolve) => {
    const ps = '@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq "Antigravity" -or $_.ProcessName -like "language_server_windows*" }).Count';
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(0);
        const n = parseInt(String(stdout || '').trim(), 10);
        resolve(Number.isFinite(n) ? n : 0);
      }
    );
  });
}

async function killAllAntigravityProcesses() {
  const ps = 'Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq "Antigravity" -or $_.ProcessName -like "language_server_windows*" } | Stop-Process -Force -ErrorAction SilentlyContinue';
  await new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { windowsHide: true },
      () => resolve()
    );
  });

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const count = await getAntigravityProcessCount();
    if (count === 0) break;
    await new Promise((r) => setTimeout(r, 250));
  }
}

function findAntigravityExe() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity', 'Antigravity.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'Antigravity.exe'),
    path.join(process.env.ProgramFiles || '', 'Antigravity', 'Antigravity.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Antigravity', 'Antigravity.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function launchAntigravity(settings) {
  const exe = findAntigravityExe();
  if (!exe) {
    throw new Error('找不到 Antigravity.exe');
  }
  const env = { ...process.env };
  const args = [];
  if (settings && settings.proxyEnabled && settings.proxyUrl) {
    const masked = maskProxyUrl(settings.proxyUrl);
    if (masked.valid) {
      env.HTTP_PROXY = settings.proxyUrl;
      env.HTTPS_PROXY = settings.proxyUrl;
      env.http_proxy = settings.proxyUrl;
      env.https_proxy = settings.proxyUrl;
      env.ALL_PROXY = '';
      env.all_proxy = '';
      env.NO_PROXY = 'localhost,127.0.0.1,::1';
      env.no_proxy = 'localhost,127.0.0.1,::1';
      args.push(`--proxy-server=${masked.plainProxyServer}`);
      args.push('--proxy-bypass-list=localhost;127.0.0.1;[::1]');
    }
  } else {
    delete env.HTTP_PROXY;
    delete env.HTTPS_PROXY;
    delete env.http_proxy;
    delete env.https_proxy;
  }

  const child = spawn(exe, args, {
    detached: true,
    stdio: 'ignore',
    env,
    windowsHide: false,
  });
  child.unref();
  return true;
}

module.exports = {
  readCurrentToken,
  writeCurrentToken,
  deleteCurrentToken,
  getAntigravityProcessCount,
  killAllAntigravityProcesses,
  findAntigravityExe,
  launchAntigravity,
};
