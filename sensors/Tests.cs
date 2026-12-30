// The tests, run by a second copy of this program that the app starts and talks to over a private pipe.
// It reads drives and works the processor and memory. It has nothing that writes to a drive, and it
// only understands the few commands below. When the app closes the pipe, it ends at once.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace PortalMonitor
{
    static class Tests
    {
        static StreamWriter output;
        static readonly object writing = new object();
        static Process child;

        public static int Run(string pipeName)
        {
            if (!pipeName.StartsWith("PortalMonitorTest-", StringComparison.Ordinal)) return 1;
            var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous,
                // Whoever holds the other end must not be able to act as this (possibly admin) process.
                TokenImpersonationLevel.Identification);
            pipe.Connect(15000);
            output = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true };
            var commands = new BlockingCollection<string>();
            new Thread(() =>
            {
                try
                {
                    var input = new StreamReader(pipe);
                    string line;
                    while ((line = input.ReadLine()) != null) commands.Add(line);
                }
                catch (Exception) { }
                try { child?.Kill(); } catch (Exception) { }
                Environment.Exit(0);
            }) { IsBackground = true }.Start();
            // So the app and the temperature readings still get a turn while the processor is flat out.
            Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal;
            foreach (var command in commands.GetConsumingEnumerable())
            {
                var parts = command.Split(' ');
                try
                {
                    switch (parts[0])
                    {
                        case "cpu": Cpu(int.Parse(parts[1])); break;
                        case "ram": Ram(int.Parse(parts[1]), int.Parse(parts[2])); break;
                        case "read": Read(int.Parse(parts[1]), long.Parse(parts[2])); break;
                        case "files": Files(); break;
                        case "health": Health(); break;
                        case "dumps": Dumps(); break;
                        default: Send("{\"error\":\"Unknown test\"}"); break;
                    }
                }
                catch (Exception e)
                {
                    var b = new StringBuilder("{\"error\":");
                    Json.Text(b, e.Message);
                    Send(b.Append('}').ToString());
                }
            }
            return 0;
        }

        static void Send(string line) { lock (writing) output.WriteLine(line); }

        static void Progress(double done, double? left)
        {
            var b = new StringBuilder("{\"progress\":");
            Json.Number(b, Math.Round(Math.Min(1, done) * 100, 1));
            b.Append(",\"left\":"); Json.Number(b, left);
            Send(b.Append('}').ToString());
        }

        // ---------- processor: the same sums again and again, which must always give the same answer ----------
        [DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
        [DllImport("kernel32.dll")] static extern UIntPtr SetThreadAffinityMask(IntPtr thread, UIntPtr mask);

        static ulong Work(int seed)
        {
            var random = new Random(seed);
            var block = new byte[64 * 1024];
            random.NextBytes(block);
            const int n = 96;
            var a = new double[n * n];
            var b = new double[n * n];
            for (var i = 0; i < n * n; i++) { a[i] = random.NextDouble(); b[i] = Math.Sqrt(random.NextDouble() + i); }
            var total = 0UL;
            for (var i = 0; i < n; i++)
                for (var j = 0; j < n; j++)
                {
                    var sum = 0.0;
                    for (var k = 0; k < n; k++) sum += a[i * n + k] * b[k * n + j];
                    total = unchecked(total * 31 + (ulong)BitConverter.DoubleToInt64Bits(sum));
                }
            using (var sha = SHA256.Create()) total ^= BitConverter.ToUInt64(sha.ComputeHash(block), 0);
            return total;
        }

        static void Cpu(int seconds)
        {
            var expected = Enumerable.Range(0, 16).Select(Work).ToArray();
            long errors = 0, rounds = 0;
            var clock = Stopwatch.StartNew();
            var failed = new ConcurrentDictionary<int, bool>();
            var threads = Enumerable.Range(0, Environment.ProcessorCount).Select(t => new Thread(() =>
            {
                // Each thread stays on its own processor, so a wrong answer names it.
                var pinned = t < 64 && SetThreadAffinityMask(GetCurrentThread(), (UIntPtr)(1UL << t)) != UIntPtr.Zero;
                for (var i = t; clock.Elapsed.TotalSeconds < seconds; i++)
                {
                    bool wrong;
                    try { wrong = Work(i % 16) != expected[i % 16]; }
                    catch (Exception) { wrong = true; }
                    if (wrong) { Interlocked.Increment(ref errors); if (pinned) failed[t] = true; }
                    Interlocked.Increment(ref rounds);
                }
            }) { IsBackground = true }).ToList();
            threads.ForEach(t => t.Start());
            while (clock.Elapsed.TotalSeconds < seconds)
            {
                Thread.Sleep(500);
                Progress(clock.Elapsed.TotalSeconds / seconds, Math.Max(0, seconds - clock.Elapsed.TotalSeconds));
            }
            threads.ForEach(t => t.Join());
            Send("{\"done\":true,\"errors\":" + errors + ",\"rounds\":" + rounds + ",\"threads\":" + threads.Count + ",\"cores\":[" + string.Join(",", failed.Keys.OrderBy(k => k)) + "]}");
        }

        // ---------- memory: patterns written to as much free memory as is safe to take, then read back ----------
        [StructLayout(LayoutKind.Sequential)]
        class MemoryStatus
        {
            public uint Length = (uint)Marshal.SizeOf(typeof(MemoryStatus));
            public uint Load;
            public ulong Total, Available, TotalPage, AvailablePage, TotalVirtual, AvailableVirtual, AvailableExtended;
        }
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool GlobalMemoryStatusEx([In, Out] MemoryStatus status);

        static readonly string[] Patterns = { "all zeros", "all ones", "alternating bits", "alternating bits reversed", "own address", "random data", "one moving bit", "one moving gap" };

        static ulong Pattern(int kind, long at, int pass)
        {
            switch (kind)
            {
                case 0: return 0;
                case 1: return ulong.MaxValue;
                case 2: return 0x5555555555555555;
                case 3: return 0xAAAAAAAAAAAAAAAA;
                // Each place holds its own address, which catches two places answering as one.
                case 4: return (ulong)at;
                // Different numbers on every pass.
                case 5:
                    var x = unchecked(((ulong)at + (ulong)pass * 0x632BE59BD9B4E019) * 0x9E3779B97F4A7C15);
                    x ^= x >> 29;
                    return unchecked(x * 0xBF58476D1CE4E5B9);
                case 6: return 1UL << (int)((at + pass) & 63);
                default: return ~(1UL << (int)((at + pass) & 63));
            }
        }

        // limit is in megabytes (0 for all that is safe); passes of every pattern.
        static void Ram(int limit, int passes)
        {
            var status = new MemoryStatus();
            GlobalMemoryStatusEx(status);
            // Leave Windows room to carry on.
            var keep = (long)Math.Max(2UL << 30, status.Total / 8);
            var target = Math.Max(256L << 20, (long)status.Available - keep);
            if (limit > 0) target = Math.Min(target, (long)limit << 20);
            const int words = 1 << 23;   // 64 MB
            var blocks = new List<ulong[]>();
            try { while ((long)(blocks.Count + 1) * words * 8 <= target) blocks.Add(new ulong[words]); }
            catch (OutOfMemoryException) { }
            if (blocks.Count == 0) throw new InvalidOperationException("Not enough free memory");
            long errors = 0;
            ulong flipped = 0;
            var found = new SortedSet<int>();
            var guard = new object();
            var steps = passes * Patterns.Length * 2;
            var step = 0;
            var clock = Stopwatch.StartNew();
            var options = new ParallelOptions { MaxDegreeOfParallelism = Math.Max(1, Environment.ProcessorCount) };
            for (var pass = 0; pass < passes; pass++)
                for (var kind = 0; kind < Patterns.Length; kind++)
                    for (var check = 0; check < 2; check++)
                    {
                        var reading = check == 1;
                        var k = kind;
                        var p = pass;
                        // On the last pass of a long test, leave one pattern sitting to catch cells that fade.
                        if (reading && passes > 1 && pass == passes - 1 && kind == 3)
                            for (var second = 0; second < 60; second++) { Thread.Sleep(1000); Progress((double)step / steps, null); }
                        Parallel.For(0, blocks.Count, options, i =>
                        {
                            var block = blocks[i];
                            var start = (long)i * words;
                            if (!reading) { for (var j = 0; j < block.Length; j++) block[j] = Pattern(k, start + j, p); return; }
                            for (var j = 0; j < block.Length; j++)
                            {
                                var difference = block[j] ^ Pattern(k, start + j, p);
                                if (difference == 0) continue;
                                lock (guard) { errors++; flipped |= difference; found.Add(k); }
                            }
                        });
                        step++;
                        Progress((double)step / steps, clock.Elapsed.TotalSeconds / step * (steps - step));
                    }
            var bits = 0;
            for (; flipped != 0; flipped >>= 1) bits += (int)(flipped & 1);
            var b = new StringBuilder("{\"done\":true,\"errors\":" + errors + ",\"tested\":" + (long)blocks.Count * words * 8 + ",\"total\":" + status.Total + ",\"bits\":" + bits + ",\"patterns\":[");
            var first = true;
            foreach (var k in found) { if (!first) b.Append(','); first = false; Json.Text(b, Patterns[k]); }
            Send(b.Append("]}").ToString());
        }

        // ---------- drives: every block read, nothing written ----------
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(SafeFileHandle file, IntPtr buffer, int count, out int read, IntPtr overlapped);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetFilePointerEx(SafeFileHandle file, long distance, IntPtr moved, uint method);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool DeviceIoControl(SafeFileHandle device, uint code, IntPtr input, int inputSize, out long output, int outputSize, out int returned, IntPtr overlapped);
        [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr VirtualAlloc(IntPtr address, IntPtr size, uint type, uint protect);
        [DllImport("kernel32.dll")] static extern bool VirtualFree(IntPtr address, IntPtr size, uint type);

        static void Read(int drive, long limitMb)
        {
            if (drive < 0 || drive > 63) throw new ArgumentException("No such drive");
            // Opened for reading only (GENERIC_READ), past Windows' cache.
            using (var file = CreateFile(@"\\.\PhysicalDrive" + drive, 0x80000000, 3, IntPtr.Zero, 3, 0x28000000, IntPtr.Zero))
            {
                if (file.IsInvalid) throw new IOException("Windows did not open the drive");
                if (!DeviceIoControl(file, 0x0007405C, IntPtr.Zero, 0, out var length, 8, out _, IntPtr.Zero)) throw new IOException("Could not size the drive");
                var end = limitMb > 0 ? Math.Min(length, limitMb << 20) : length;
                const int size = 4 << 20;
                var buffer = VirtualAlloc(IntPtr.Zero, (IntPtr)size, 0x3000, 4);
                var bad = 0;
                var slow = 0;
                var where = new List<long>();
                var one = new Stopwatch();
                long at = 0;
                var clock = Stopwatch.StartNew();
                var told = 0.0;
                try
                {
                    while (at < end && bad < 100)
                    {
                        var want = (int)Math.Min(size, end - at);
                        one.Restart();
                        var ok = ReadFile(file, buffer, want, out var got, IntPtr.Zero) && got != 0;
                        // Four megabytes taking over a second means the drive is struggling.
                        if (ok && one.ElapsedMilliseconds > 1000) slow++;
                        if (!ok)
                        {
                            bad++;
                            if (where.Count < 5) where.Add(at >> 30);
                            SetFilePointerEx(file, at + want, IntPtr.Zero, 0);
                            got = want;
                        }
                        at += got;
                        if (clock.Elapsed.TotalSeconds - told >= 1)
                        {
                            told = clock.Elapsed.TotalSeconds;
                            Progress((double)at / end, told / at * (end - at));
                        }
                    }
                }
                finally { VirtualFree(buffer, IntPtr.Zero, 0x8000); }
                Send("{\"done\":true,\"errors\":" + bad + ",\"read\":" + at + ",\"total\":" + length + ",\"slow\":" + slow + ",\"at\":[" + string.Join(",", where) + "]}");
            }
        }

        // ---------- what Windows itself can tell, with fixed questions ----------
        static string PowerShell(string script)
        {
            var exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
            var info = new ProcessStartInfo(exe, "-NoProfile -NonInteractive -EncodedCommand " + Convert.ToBase64String(Encoding.Unicode.GetBytes("$ProgressPreference='SilentlyContinue'\n" + script)))
            { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
            // A newer PowerShell's module list, if inherited, stops the built-in one loading its own.
            info.EnvironmentVariables.Remove("PSModulePath");
            using (child = Process.Start(info))
            {
                var text = child.StandardOutput.ReadToEnd();
                child.WaitForExit();
                return text.Trim();
            }
        }

        // A read-only scan of the system drive's records. Nothing is repaired.
        static void Files()
        {
            Progress(0, null);
            var letter = Environment.GetFolderPath(Environment.SpecialFolder.Windows).Substring(0, 1);
            var result = PowerShell("Repair-Volume -DriveLetter " + letter + " -Scan");
            var b = new StringBuilder("{\"done\":true,\"result\":");
            Json.Text(b, result);
            Send(b.Append('}').ToString());
        }

        static void Health()
        {
            var json = PowerShell(@"$d = @(Get-PhysicalDisk | ForEach-Object { $r = $_ | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue
  [pscustomobject]@{ id = [int]$_.DeviceId; health = ""$($_.HealthStatus)""; wear = $r.Wear; temp = $r.Temperature; readErrors = $r.ReadErrorsUncorrected; writeErrors = $r.WriteErrorsUncorrected; hours = $r.PowerOnHours } })
ConvertTo-Json -InputObject $d -Compress");
            Send("{\"done\":true,\"drives\":" + (json.StartsWith("[") ? json.Replace("\r", "").Replace("\n", "") : "[]") + "}");
        }

        // The stop code at the front of each blue screen dump.
        static void Dumps()
        {
            var b = new StringBuilder("{\"done\":true,\"dumps\":[");
            var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Minidump");
            var first = true;
            if (Directory.Exists(folder))
                foreach (var file in new DirectoryInfo(folder).GetFiles("*.dmp").OrderByDescending(f => f.LastWriteTimeUtc).Take(20))
                {
                    var head = new byte[0x60];
                    using (var stream = file.OpenRead()) if (stream.Read(head, 0, head.Length) < head.Length) continue;
                    if (Encoding.ASCII.GetString(head, 0, 8) != "PAGEDU64") continue;
                    if (!first) b.Append(',');
                    first = false;
                    b.Append("{\"time\":").Append(new DateTimeOffset(file.LastWriteTimeUtc).ToUnixTimeMilliseconds())
                     .Append(",\"code\":").Append(BitConverter.ToUInt32(head, 0x38)).Append(",\"file\":");
                    Json.Text(b, file.Name);
                    b.Append('}');
                }
            Send(b.Append("]}").ToString());
        }
    }
}
