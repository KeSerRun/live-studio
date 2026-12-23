using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

class Program
{
    const string WindowTitle = "Live Studio 直播工作台";
    const int InstallTimeoutSeconds = 300;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr hWnd);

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

    static int InstallWithProgress(string baseDir)
    {
        var form = new Form();
        form.Text = "Live Studio";
        form.ClientSize = new Size(430, 152);
        form.StartPosition = FormStartPosition.CenterScreen;
        form.FormBorderStyle = FormBorderStyle.FixedDialog;
        form.MaximizeBox = false;
        form.MinimizeBox = false;
        form.ControlBox = false;
        form.TopMost = true;
        form.BackColor = Color.White;
        form.Font = new Font("Microsoft YaHei UI", 9f);
        try { form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        var title = new Label();
        title.Text = "正在初始化运行环境";
        title.Location = new Point(24, 20);
        title.AutoSize = true;
        title.Font = new Font("Microsoft YaHei UI", 11f, FontStyle.Bold);
        title.ForeColor = Color.FromArgb(22, 32, 58);

        var status = new Label();
        status.Text = "正在下载依赖（需要联网，请稍候）…";
        status.Location = new Point(24, 54);
        status.Size = new Size(382, 22);
        status.ForeColor = Color.FromArgb(70, 84, 110);

        var bar = new ProgressBar();
        bar.Location = new Point(24, 84);
        bar.Size = new Size(382, 18);
        bar.Style = ProgressBarStyle.Marquee;
        bar.MarqueeAnimationSpeed = 25;

        var elapsed = new Label();
        elapsed.Text = "已用时 0 秒";
        elapsed.Location = new Point(24, 114);
        elapsed.AutoSize = true;
        elapsed.ForeColor = Color.FromArgb(107, 120, 147);

        form.Controls.AddRange(new Control[] { title, status, bar, elapsed });
        form.Show();
        form.Refresh();
        Application.DoEvents();

        var psi = new ProcessStartInfo();
        psi.FileName = "cmd.exe";
        psi.Arguments = "/d /s /c \"npm install --no-audit --no-fund\"";
        psi.WorkingDirectory = baseDir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;

        Process proc;
        try
        {
            proc = Process.Start(psi);
        }
        catch
        {
            proc = null;
        }
        if (proc == null)
        {
            form.Close();
            form.Dispose();
            return -3;
        }

        var sw = Stopwatch.StartNew();
        while (!proc.HasExited)
        {
            Application.DoEvents();
            int sec = (int)sw.Elapsed.TotalSeconds;
            elapsed.Text = "已用时 " + sec + " 秒";
            if (sec >= InstallTimeoutSeconds)
            {
                try { proc.Kill(); } catch { }
                form.Close();
                form.Dispose();
                return -2;
            }
            Thread.Sleep(80);
        }

        int code = proc.ExitCode;
        if (code == 0)
        {
            status.Text = "依赖安装完成，正在启动…";
            bar.Style = ProgressBarStyle.Continuous;
            bar.Value = 100;
            elapsed.Text = "总用时 " + (int)sw.Elapsed.TotalSeconds + " 秒";
            form.Refresh();
            Application.DoEvents();
            Thread.Sleep(400);
        }
        form.Close();
        form.Dispose();
        return code;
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
            MessageBox.Show("启动失败：" + ex.Message, "Live Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    [STAThread]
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
            MessageBox.Show(
                "未检测到 Node.js / npm。\n\n请先安装 Node.js 18 或更高版本（https://nodejs.org），安装完成后再次双击本启动器即可。",
                "Live Studio",
                MessageBoxButtons.OK,
                MessageBoxIcon.Warning
            );
            return;
        }

        int code = InstallWithProgress(baseDir);
        if (!File.Exists(electron))
        {
            string reason = code == -2
                ? "安装超时（5 分钟），请检查网络后重试。"
                : "依赖安装失败，请检查网络连接。";
            MessageBox.Show(
                "首次启动需要初始化运行环境，但" + reason + "\n\n也可以在软件目录双击 run.bat 查看详细日志，或手动执行 npm install。",
                "Live Studio",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return;
        }

        StartElectron(electron, baseDir);
    }
}
