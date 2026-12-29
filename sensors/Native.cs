using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace PortalMonitor
{
    static class Native
    {
        [DllImport("ntdll.dll")] public static extern int NtQuerySystemInformation(int what, IntPtr buffer, int length, out int needed);
        [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref int size);
        [DllImport("kernel32.dll")] public static extern bool IsProcessCritical(IntPtr process, out bool critical);
        [DllImport("advapi32.dll")] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr token, int what, out int value, int length, out int needed);
        [DllImport("kernel32.dll")] public static extern bool GetSystemTimes(out long idle, out long kernel, out long user);

        [StructLayout(LayoutKind.Sequential)]
        public class Memory
        {
            public int Length = Marshal.SizeOf(typeof(Memory));
            public int Load;
            public ulong Total, Available, PageTotal, PageAvailable, VirtualTotal, VirtualAvailable, Extended;
        }
        [DllImport("kernel32.dll")] public static extern bool GlobalMemoryStatusEx([In, Out] Memory status);

        [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhOpenQuery(string source, IntPtr user, out IntPtr query);
        [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhAddEnglishCounter(IntPtr query, string path, IntPtr user, out IntPtr counter);
        [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
        [DllImport("pdh.dll", CharSet = CharSet.Unicode)] static extern uint PdhGetFormattedCounterArray(IntPtr counter, uint format, ref int size, out int count, IntPtr buffer);
        [DllImport("pdh.dll")] static extern uint PdhCloseQuery(IntPtr query);

        // Windows' own performance counters: disk and graphics card use, with no admin needed.
        public class Counters : IDisposable
        {
            IntPtr query;
            readonly Dictionary<string, IntPtr> counters = new Dictionary<string, IntPtr>();

            public Counters() { PdhOpenQuery(null, IntPtr.Zero, out query); }
            public void Add(string key, string path) { if (PdhAddEnglishCounter(query, path, IntPtr.Zero, out var c) == 0) counters[key] = c; }
            public void Collect() { PdhCollectQueryData(query); }

            public List<KeyValuePair<string, double>> Read(string key, bool over100 = false)
            {
                var result = new List<KeyValuePair<string, double>>();
                if (!counters.TryGetValue(key, out var counter)) return result;
                int size = 0;
                // Percentages are cut off at 100 unless asked otherwise; a boosting processor goes past it.
                uint format = over100 ? 0x8200u : 0x200u;
                PdhGetFormattedCounterArray(counter, format, ref size, out _, IntPtr.Zero);
                if (size <= 0) return result;
                var buffer = Marshal.AllocHGlobal(size);
                try
                {
                    if (PdhGetFormattedCounterArray(counter, format, ref size, out var count, buffer) != 0) return result;
                    // Each entry: name pointer, status (padded to 8), value.
                    for (int i = 0; i < count; i++)
                    {
                        var item = buffer + i * 24;
                        var status = (uint)Marshal.ReadInt32(item, 8);
                        if (status > 1) continue;
                        result.Add(new KeyValuePair<string, double>(Marshal.PtrToStringUni(Marshal.ReadIntPtr(item)), BitConverter.Int64BitsToDouble(Marshal.ReadInt64(item, 16))));
                    }
                }
                finally { Marshal.FreeHGlobal(buffer); }
                return result;
            }

            public void Dispose() { if (query != IntPtr.Zero) PdhCloseQuery(query); query = IntPtr.Zero; }
        }
    }
}
