// One reading of the whole PC, as a line of JSON.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

namespace PortalMonitor
{
    class Reader : IDisposable
    {
        class Seen { public long Created, Cpu; public string Path; public bool Critical, Admin, Locked; public int Tick; }

        readonly Dictionary<int, Seen> seen = new Dictionary<int, Seen>();
        readonly Native.Counters counters = new Native.Counters();
        readonly Hardware hardware = new Hardware();
        readonly bool admin = new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
        readonly Traces traces;
        readonly Stopwatch watch = Stopwatch.StartNew();
        double last;
        readonly double baseMhz = BaseMhz();
        long idle, kernel, user, netIn = -1, netOut;
        IntPtr buffer = Marshal.AllocHGlobal(1 << 20);
        int size = 1 << 20, tick;

        public Reader()
        {
            if (admin) traces = new Traces();
            counters.Add("idle", @"\PhysicalDisk(*)\% Idle Time");
            counters.Add("read", @"\PhysicalDisk(_Total)\Disk Read Bytes/sec");
            counters.Add("write", @"\PhysicalDisk(_Total)\Disk Write Bytes/sec");
            counters.Add("gpu", @"\GPU Engine(*)\Utilization Percentage");
            counters.Add("speed", @"\Processor Information(_Total)\% Processor Performance");
            counters.Collect();
            Native.GetSystemTimes(out idle, out kernel, out user);
        }

        static double BaseMhz()
        {
            using (var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0"))
                return key?.GetValue("~MHz") is int mhz ? mhz : 0;
        }

        public string Read()
        {
            tick++;
            var now = watch.Elapsed.TotalSeconds;
            var seconds = Math.Max(0.05, now - last);
            var first = last == 0;
            last = now;
            counters.Collect();

            var gpuByProcess = new Dictionary<int, Dictionary<string, double>>();
            var gpuByEngine = new Dictionary<string, double>();
            foreach (var item in counters.Read("gpu"))
            {
                // pid_1234_luid_..._phys_0_eng_3_engtype_3D
                var parts = item.Key.Split(new[] { '_' }, 3);
                if (parts.Length < 3 || !int.TryParse(parts[1], out var pid)) continue;
                var engine = parts[2];
                gpuByEngine.TryGetValue(engine, out var total);
                gpuByEngine[engine] = total + item.Value;
                var type = engine.Substring(engine.LastIndexOf("engtype", StringComparison.Ordinal) < 0 ? 0 : engine.LastIndexOf("engtype", StringComparison.Ordinal));
                if (!gpuByProcess.TryGetValue(pid, out var types)) gpuByProcess[pid] = types = new Dictionary<string, double>();
                types.TryGetValue(type, out var had);
                types[type] = had + item.Value;
            }

            var b = new StringBuilder(64 * 1024);
            b.Append("{\"t\":").Append(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            b.Append(",\"admin\":").Append(admin ? "true" : "false");
            b.Append(",\"driver\":").Append(Hardware.DriverPresent() ? "true" : "false");

            var totals = traces?.Take();
            b.Append(",\"procs\":");
            Processes(b, seconds, first, gpuByProcess, totals);

            Native.GetSystemTimes(out var i, out var k, out var u);
            var busy = (k - kernel) + (u - user);
            var cpu = busy > 0 ? 100.0 * (busy - (i - idle)) / busy : 0;
            idle = i; kernel = k; user = u;
            var memory = new Native.Memory();
            Native.GlobalMemoryStatusEx(memory);

            long received = 0, sent = 0;
            foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
            {
                try
                {
                    // Only adapters that lead somewhere, so virtual ones are not counted twice.
                    if (adapter.OperationalStatus != OperationalStatus.Up || adapter.NetworkInterfaceType == NetworkInterfaceType.Loopback || adapter.GetIPProperties().GatewayAddresses.Count == 0) continue;
                    var stats = adapter.GetIPStatistics();
                    received += stats.BytesReceived;
                    sent += stats.BytesSent;
                }
                catch (NetworkInformationException) { }
            }
            var down = netIn < 0 ? 0 : Math.Max(0, received - netIn) / seconds;
            var up = netIn < 0 ? 0 : Math.Max(0, sent - netOut) / seconds;
            netIn = received; netOut = sent;

            var disks = counters.Read("idle").Where(x => x.Key != "_Total").Select(x => Math.Max(0, Math.Min(100, 100 - x.Value))).ToList();
            var gpu = gpuByEngine.Count == 0 ? (double?)null : Math.Min(100, gpuByEngine.Values.Max());

            b.Append(",\"sys\":{\"cpu\":"); Json.Number(b, Math.Max(0, Math.Min(100, cpu)));
            b.Append(",\"ramUsed\":").Append(memory.Total - memory.Available).Append(",\"ramTotal\":").Append(memory.Total);
            var performance = counters.Read("speed", true).Select(x => x.Value).FirstOrDefault();
            b.Append(",\"cpuMhz\":"); Json.Number(b, performance > 0 && baseMhz > 0 ? baseMhz * performance / 100 : (double?)null);
            b.Append(",\"gpu\":"); Json.Number(b, gpu);
            b.Append(",\"disk\":"); Json.Number(b, disks.Count == 0 ? (double?)null : disks.Max());
            b.Append(",\"diskRead\":"); Json.Number(b, counters.Read("read").Select(x => x.Value).FirstOrDefault());
            b.Append(",\"diskWrite\":"); Json.Number(b, counters.Read("write").Select(x => x.Value).FirstOrDefault());
            b.Append(",\"netDown\":"); Json.Number(b, down);
            b.Append(",\"netUp\":"); Json.Number(b, up);
            b.Append("},\"sensors\":");
            hardware.Write(b);

            b.Append(",\"fps\":{");
            if (totals != null)
            {
                var comma = false;
                foreach (var f in totals.Frames)
                {
                    if (comma) b.Append(',');
                    comma = true;
                    b.Append('"').Append(f.Key).Append("\":");
                    Json.Number(b, f.Value / seconds);
                }
            }
            b.Append("},\"fpsLow\":{");
            if (traces != null)
            {
                var comma = false;
                foreach (var f in traces.Lows())
                {
                    if (comma) b.Append(',');
                    comma = true;
                    b.Append('"').Append(f.Key).Append("\":");
                    Json.Number(b, f.Value);
                }
            }
            b.Append("}}");
            return b.ToString();
        }

        void Processes(StringBuilder b, double seconds, bool first, Dictionary<int, Dictionary<string, double>> gpu, Traces.Totals totals)
        {
            int status, needed;
            while ((status = Native.NtQuerySystemInformation(5, buffer, size, out needed)) == unchecked((int)0xC0000004))
            {
                size = Math.Max(needed, size) + (1 << 18);
                buffer = Marshal.ReAllocHGlobal(buffer, (IntPtr)size);
            }
            b.Append('[');
            if (status == 0)
            {
                var offset = 0;
                var comma = false;
                while (true)
                {
                    var at = buffer + offset;
                    var pid = (int)Marshal.ReadInt64(at, 80);
                    if (pid != 0)
                    {
                        var parent = (int)Marshal.ReadInt64(at, 88);
                        var created = Marshal.ReadInt64(at, 32);
                        var time = Marshal.ReadInt64(at, 40) + Marshal.ReadInt64(at, 48);
                        var memory = Marshal.ReadInt64(at, 8);
                        var length = Marshal.ReadInt16(at, 56) / 2;
                        var text = Marshal.ReadIntPtr(at, 64);
                        var name = text == IntPtr.Zero ? (pid == 4 ? "System" : "") : Marshal.PtrToStringUni(text, length);

                        if (!seen.TryGetValue(pid, out var p) || p.Created != created) seen[pid] = p = Look(pid, created, time);
                        var cpu = first ? 0 : 100.0 * (time - p.Cpu) / 1e7 / seconds / Environment.ProcessorCount;
                        p.Cpu = time;
                        p.Tick = tick;

                        if (comma) b.Append(',');
                        comma = true;
                        b.Append("{\"pid\":").Append(pid).Append(",\"parent\":").Append(parent).Append(",\"name\":");
                        Json.Text(b, name);
                        b.Append(",\"path\":");
                        Json.Text(b, p.Path);
                        b.Append(",\"cpu\":"); Json.Number(b, Math.Max(0, Math.Min(100, cpu)));
                        b.Append(",\"mem\":").Append(memory);
                        b.Append(",\"gpu\":"); Json.Number(b, gpu.TryGetValue(pid, out var types) ? Math.Min(100, types.Values.Max()) : 0);
                        b.Append(",\"disk\":"); Json.Number(b, Rate(totals, totals?.Disk, pid, seconds));
                        b.Append(",\"net\":"); Json.Number(b, Rate(totals, totals?.Net, pid, seconds));
                        if (p.Critical) b.Append(",\"critical\":true");
                        if (p.Admin) b.Append(",\"admin\":true");
                        if (p.Locked) b.Append(",\"locked\":true");
                        b.Append('}');
                    }
                    var next = Marshal.ReadInt32(at, 0);
                    if (next == 0) break;
                    offset += next;
                }
            }
            b.Append(']');
            foreach (var gone in seen.Where(x => x.Value.Tick != tick).Select(x => x.Key).ToList()) seen.Remove(gone);
        }

        // No figure at all, rather than a zero, when Windows will not say.
        double? Rate(Traces.Totals totals, Dictionary<int, long> from, int pid, double seconds)
        {
            if (totals == null || !traces.Kernel) return null;
            return from.TryGetValue(pid, out var amount) ? amount / seconds : 0;
        }

        // Things that do not change while a program runs, looked up once.
        static Seen Look(int pid, long created, long cpu)
        {
            var p = new Seen { Created = created, Cpu = cpu, Path = "" };
            // 0x1000 asks only for limited information: nothing inside the program can be read or changed.
            var handle = Native.OpenProcess(0x1000, false, pid);
            if (handle == IntPtr.Zero) { p.Locked = true; return p; }
            var name = new StringBuilder(1024);
            var length = name.Capacity;
            if (Native.QueryFullProcessImageName(handle, 0, name, ref length)) p.Path = name.ToString();
            if (Native.IsProcessCritical(handle, out var critical)) p.Critical = critical;
            if (Native.OpenProcessToken(handle, 8, out var token))
            {
                if (Native.GetTokenInformation(token, 20, out var elevated, 4, out _)) p.Admin = elevated != 0;
                Native.CloseHandle(token);
            }
            else p.Admin = true;
            Native.CloseHandle(handle);
            return p;
        }

        public void Dispose()
        {
            traces?.Dispose();
            hardware.Dispose();
            counters.Dispose();
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            buffer = IntPtr.Zero;
        }
    }
}
