using Microsoft.Win32.SafeHandles;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace Clark.JobServer;

public interface ISolverRunner
{
    Task<int> RunAsync(JobRecord job, CancellationToken token);
}

public sealed class SolverRunner(SolverDiscovery discovery, JobWorkspace workspace) : ISolverRunner
{
    public Task<int> RunAsync(JobRecord job, CancellationToken token) =>
        Task.Run(() => Run(job, token), token);

    private int Run(JobRecord job, CancellationToken token)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        var directory = workspace.DirectoryFor(job);
        var list = Path.Combine(directory, "tasks.txt");
        if (!Path.IsPathFullyQualified(directory) || directory.IndexOfAny(['\r', '\n', '"', '%']) >= 0)
            throw new InvalidDataException("Недопустимый путь задания.");
        if (!Directory.Exists(Path.Combine(directory, "input3XX")))
            throw new DirectoryNotFoundException("Отсутствует input3XX.");
        // Recheck the selected model after waiting in the FIFO. Never run a
        // different launcher when the model or the OM tools have disappeared.
        OmCalculation.ValidateInput(directory, job.CalculationType, discovery);
        var launcher = job.CalculationType == "modelica" ? discovery.OmLauncher : discovery.Launcher;

        // В TXT попадает только путь, сформированный сервером. Повторный запуск
        // в том же каталоге запрещён, даже если предыдущий не успел завершиться.
        using (var stream = new FileStream(list, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
            writer.WriteLine(directory);

        return RunPowerShell(launcher, $"-TaskListPath \"{list}\"", job.Id,
            Path.Combine(directory, "calculation.log"), token);
    }

    // The installer places the probe alongside the worker binaries, never in the writable queue.
    // Publish a complete log for this service process only after closing the child's handles.
    public int CheckPowerShell(string probe, CancellationToken token)
    {
        var log = Path.Combine(workspace.Root, "worker-powershell.log");
        var temp = $"{log}.{Guid.NewGuid():N}.tmp";
        try
        {
            int code = RunPowerShell(probe, $"-LauncherPath \"{discovery.Launcher}\"", null, temp, token);
            File.AppendAllText(temp, $"\r\nCLARK {Environment.ProcessId} {code}\r\n");
            File.Move(temp, log, overwrite: true);
            return code;
        }
        finally { File.Delete(temp); }
    }

    private int RunPowerShell(string launcher, string arguments, string? runId, string logPath,
        CancellationToken token)
    {
        var executable = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        var commandLine = new StringBuilder(
            $"\"{executable}\" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File \"{launcher}\" {arguments}");
        var environment = Environment.GetEnvironmentVariables();
        // When .NET is launched from pwsh, inherited PS7 modules can shadow Windows
        // PowerShell 5.1's own modules. Let powershell.exe build its native search path.
        foreach (var key in environment.Keys.Cast<string>().ToArray())
            if (key.StartsWith("CLARK_", StringComparison.OrdinalIgnoreCase) ||
                key.Equals("PSModulePath", StringComparison.OrdinalIgnoreCase)) environment.Remove(key);
        if (runId != null) environment["CLARK_RESULT_RUN_ID"] = runId;
        environment["CLARK_NO_PAUSE"] = "1";
        var block = string.Join('\0', environment.Keys.Cast<string>().Order(StringComparer.OrdinalIgnoreCase)
            .Select(k => $"{k}={environment[k]}")) + "\0\0";

        token.ThrowIfCancellationRequested();
        using var log = File.OpenHandle(logPath, FileMode.CreateNew,
            FileAccess.Write, FileShare.Read | FileShare.Inheritable);
        using var scope = Native.CreateJobObjectW(0, null);
        Check(!scope.IsInvalid);
        var limits = new Native.ExtendedLimits { Basic = new() { Flags = Native.KillOnJobClose } };
        Check(Native.SetInformationJobObject(scope, Native.ExtendedLimitInformation, ref limits,
            (uint)Marshal.SizeOf<Native.ExtendedLimits>()));
        using var process = Launch(scope, log, executable, commandLine, Encoding.Unicode.GetBytes(block), discovery.AppRoot);

        // Дескриптор Job Object хранит только служба. При аварии закрытие
        // останавливает всю группу, включая запущенные через PowerShell процессы.
        while (true)
        {
            var wait = Native.WaitForSingleObject(process, 250);
            if (wait == Native.WaitObject) break;
            Check(wait == Native.WaitTimeout);
            if (!token.IsCancellationRequested) continue;
            Check(Native.TerminateJobObject(scope, 1));
            Check(Native.WaitForSingleObject(process, Native.Infinite) == Native.WaitObject);
            token.ThrowIfCancellationRequested();
        }
        Check(Native.GetExitCodeProcess(process, out uint exitCode));
        return unchecked((int)exitCode);
    }

    private static void Check(bool success)
    {
        if (!success) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    private static SafeFileHandle Launch(SafeFileHandle scope, SafeFileHandle log, string executable,
        StringBuilder commandLine, byte[] environment, string workingDirectory)
    {
        var security = new Native.SecurityAttributes { Size = Marshal.SizeOf<Native.SecurityAttributes>(), Inherit = 1 };
        using var input = Native.CreateFileW("NUL", Native.GenericRead, 3, ref security, Native.OpenExisting, 0, 0);
        Check(!input.IsInvalid);

        // Назначаем группу при создании процесса. Отдельный AssignProcessToJobObject
        // оставил бы окно между запуском PowerShell и началом наблюдения.
        nuint bytes = 0;
        Native.InitializeProcThreadAttributeList(0, 2, 0, ref bytes);
        Check(bytes != 0);
        var list = Marshal.AllocHGlobal(checked((nint)bytes));
        var handles = Marshal.AllocHGlobal(3 * IntPtr.Size);
        var initialized = false;
        try
        {
            initialized = Native.InitializeProcThreadAttributeList(list, 2, 0, ref bytes);
            Check(initialized);
            Marshal.WriteIntPtr(handles, input.DangerousGetHandle());
            Marshal.WriteIntPtr(handles, IntPtr.Size, log.DangerousGetHandle());
            Marshal.WriteIntPtr(handles, 2 * IntPtr.Size, scope.DangerousGetHandle());
            Check(Native.UpdateProcThreadAttribute(list, 0, Native.HandleList, handles,
                (nuint)(2 * IntPtr.Size), 0, 0));
            Check(Native.UpdateProcThreadAttribute(list, 0, Native.JobList, handles + 2 * IntPtr.Size,
                (nuint)IntPtr.Size, 0, 0));
            var startup = new Native.StartupInfoEx
            {
                Size = Marshal.SizeOf<Native.StartupInfoEx>(), Flags = Native.UseStdHandles,
                StdIn = input.DangerousGetHandle(), StdOut = log.DangerousGetHandle(),
                StdErr = log.DangerousGetHandle(), Attributes = list
            };
            Check(Native.CreateProcessW(executable, commandLine, 0, 0, true,
                Native.ExtendedStartup | Native.NoWindow | Native.UnicodeEnvironment,
                environment, workingDirectory, ref startup, out var info));
            using var thread = new SafeFileHandle(info.Thread, true);
            return new SafeFileHandle(info.Process, true);
        }
        finally
        {
            if (initialized) Native.DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(handles);
            Marshal.FreeHGlobal(list);
            GC.KeepAlive(log);
            GC.KeepAlive(scope);
        }
    }

    private static class Native
    {
        internal const int ExtendedLimitInformation = 9, KillOnJobClose = 0x2000, UseStdHandles = 0x100;
        internal const nuint HandleList = 0x20002, JobList = 0x2000D;
        internal const uint ExtendedStartup = 0x80000, NoWindow = 0x08000000, UnicodeEnvironment = 0x400;
        internal const uint WaitObject = 0, WaitTimeout = 258, Infinite = 0xFFFFFFFF;
        internal const uint GenericRead = 0x80000000, OpenExisting = 3;

        [StructLayout(LayoutKind.Sequential)]
        internal struct SecurityAttributes { public int Size; public nint Descriptor; public int Inherit; }
        [StructLayout(LayoutKind.Sequential)]
        internal struct BasicLimits
        {
            public long ProcessTime, JobTime;
            public int Flags;
            public nuint MinimumWorkingSet, MaximumWorkingSet;
            public uint ProcessLimit;
            public nuint Affinity;
            public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)]
        internal struct ExtendedLimits
        {
            public BasicLimits Basic;
            public ulong Reads, Writes, Other, ReadBytes, WriteBytes, OtherBytes;
            public nuint ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }
        [StructLayout(LayoutKind.Sequential)]
        internal struct StartupInfoEx
        {
            public int Size;
            public nint Reserved, Desktop, Title;
            public int X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
            public short ShowWindow, ReservedSize;
            public nint Reserved2, StdIn, StdOut, StdErr, Attributes;
        }
        [StructLayout(LayoutKind.Sequential)]
        internal struct ProcessInfo { public nint Process, Thread; public uint ProcessId, ThreadId; }

        private const string Kernel = "kernel32.dll";
        [DllImport(Kernel, SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        internal static extern SafeFileHandle CreateJobObjectW(nint attrs, string? name);
        [DllImport(Kernel, SetLastError = true)]
        internal static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref ExtendedLimits value, uint size);
        [DllImport(Kernel, SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        internal static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
            ref SecurityAttributes security, uint creation, uint flags, nint template);
        [DllImport(Kernel, SetLastError = true)]
        internal static extern bool InitializeProcThreadAttributeList(nint list, int count, int flags, ref nuint bytes);
        [DllImport(Kernel, SetLastError = true)]
        internal static extern bool UpdateProcThreadAttribute(nint list, int flags, nuint attribute, nint value,
            nuint size, nint previous, nint returned);
        [DllImport(Kernel)]
        internal static extern void DeleteProcThreadAttributeList(nint list);
        [DllImport(Kernel, SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        internal static extern bool CreateProcessW(string executable, StringBuilder args, nint processAttributes,
            nint threadAttributes, bool inherit, uint flags, byte[] environment, string workingDirectory,
            ref StartupInfoEx startup, out ProcessInfo process);
        [DllImport(Kernel, SetLastError = true)]
        internal static extern uint WaitForSingleObject(SafeFileHandle process, uint milliseconds);
        [DllImport(Kernel, SetLastError = true)]
        internal static extern bool GetExitCodeProcess(SafeFileHandle process, out uint exitCode);
        [DllImport(Kernel, SetLastError = true)]
        internal static extern bool TerminateJobObject(SafeFileHandle scope, uint code);
    }
}
