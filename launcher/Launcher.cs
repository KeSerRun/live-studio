using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

class Program
{
    const string WindowTitle = "Live Studio 直播工作台";

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int MessageBox(IntPtr hWnd, string text, string caption, uint type);

    static int RunHidden(string arguments, string workingDir, int timeoutMs)
    {
        try
        {
            var psi = new ProcessStartInfo();
            psi.FileName = "cmd.exe";
            psi.Arguments = "/d /s /c \"" + arguments + "\"";
            psi.WorkingDirectory = workingDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            using (var proc = Process.Start(psi))
            {
                if (proc == null) return -1;
                if (!proc.WaitForExit(timeoutMs))
                {
                    try { proc.Kill(); } catch { }
                    return -2;
                }
                return proc.ExitCode;
            }
        }
        catch
        {
            return -3;
        }
    }

    static void StartElectron(string electron, string baseDir)
    {
        try
        {
            var psi = new ProcessStartInfo();
            psi.FileName = electron;
            psi.Arguments = "\"" + baseDir.TrimEnd('\\') + "\"";
            psi.WorkingDirectory = baseDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            Process.Start(psi);
        }
        catch (Exception ex)
        {
            MessageBox(IntPtr.Zero, "启动失败：" + ex.Message, "Live Studio", 0x10);
        }
    }

    static void Main()
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;

        IntPtr existing = FindWindow(null, WindowTitle);
        if (existing != IntPtr.Zero)
        {
            if (IsIconic(existing)) ShowWindow(existing, 9);
            ShowWindow(existing, 5);
            SetForegroundWindow(existing);
            return;
        }

        string electron = Path.Combine(baseDir, "node_modules", "electron", "dist", "electron.exe");
        if (File.Exists(electron))
        {
            StartElectron(electron, baseDir);
            return;
        }

        if (RunHidden("npm --version", baseDir, 15000) != 0)
        {
            MessageBox(
                IntPtr.Zero,
                "未检测到 Node.js / npm。\n\n请先安装 Node.js 18 或更高版本（https://nodejs.org），安装完成后再次双击本启动器即可。",
                "Live Studio",
                0x30
            );
            return;
        }

        int code = RunHidden("npm install --no-audit --no-fund", baseDir, 300000);
        if (!File.Exists(electron))
        {
            string reason = code == -2
                ? "安装超时（5 分钟），请检查网络后重试。"
                : "依赖安装失败，请检查网络连接。";
            MessageBox(
                IntPtr.Zero,
                "首次启动需要初始化运行环境，但" + reason + "\n\n也可以在软件目录双击 run.bat 查看详细日志，或手动执行 npm install。",
                "Live Studio",
                0x10
            );
            return;
        }

        StartElectron(electron, baseDir);
    }
}
